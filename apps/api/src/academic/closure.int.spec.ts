import { randomUUID } from "node:crypto";
import {
  closurePreviewSchema,
  gradesOverviewSchema,
  meResponseSchema,
  problemSchema,
  subjectGradingSchema,
  subjectSchema,
  subjectsResponseSchema,
  todayResponseSchema,
} from "@presenca/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type AuthTestEnv,
  Browser,
  registerAndConfirm,
  startAuthTestEnv,
} from "../test/auth-harness";

let env: AuthTestEnv;
beforeAll(async () => {
  env = await startAuthTestEnv();
});
afterAll(async () => {
  await env?.stop();
});

let seq = 0;
const problem = (res: { json: () => unknown }) => problemSchema.parse(res.json());
const ifMatch = (v: number) => ({ headers: { "if-match": `"${v}"` } });

async function setup() {
  const b = new Browser(env.app);
  const reg = await registerAndConfirm(env, b, {
    email: `encerra.${Date.now()}.${++seq}@exemplo.com`,
    password: "senha-forte-do-encerramento-1",
    fullName: "Aluna Encerramento",
  });
  expect(reg.statusCode).toBe(200);
  const userId = meResponseSchema.parse(reg.json()).id;
  const sem = await b.request("POST", "/v1/semesters", {
    label: `2026.${++seq}`,
    startsOn: "2026-08-03",
    endsOn: "2026-12-18",
    isCurrent: true,
  });
  const semesterId = sem.json<{ id: string }>().id;
  const sub = await b.request("POST", `/v1/semesters/${semesterId}/subjects`, {
    name: "Física I",
    countingMode: "class_count",
    totalClasses: 20,
    unitsPerClass: 2,
    minAttendanceBp: 7500,
    schedules: [{ weekday: 3, startsAt: "19:00", endsAt: "20:40", units: 2 }],
  });
  expect(sub.statusCode).toBe(201);
  return { b, userId, semesterId, subject: subjectSchema.parse(sub.json()) };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

const preview = async (c: Ctx) =>
  closurePreviewSchema.parse(
    (await c.b.request("GET", `/v1/subjects/${c.subject.id}/closure`)).json(),
  );
const close = (c: Ctx, version: number, body: Record<string, unknown> = {}) =>
  c.b.request("POST", `/v1/subjects/${c.subject.id}/close`, body, ifMatch(version));
const closed = async (c: Ctx, version: number, body: Record<string, unknown> = {}) => {
  const res = await close(c, version, body);
  expect(res.statusCode, res.body).toBe(200);
  expect(res.headers.etag).toBeDefined();
  return subjectSchema.parse(res.json());
};
const todayIds = async (c: Ctx) =>
  todayResponseSchema
    .parse((await c.b.request("GET", "/v1/today")).json())
    .classes.map((k) => k.subject.id);

describe("encerramento de matéria", () => {
  it("sem avaliações pede a média; aprova, sai de Hoje, continua no semestre e nas notas, e reabre", async () => {
    const c = await setup();
    const p = await preview(c);
    expect(p.grading).toMatchObject({ source: "manual", scale: 10, average: null, missing: [] });
    expect(p.attendance).toMatchObject({ exceededBy: 0, maxAbsenceUnits: 10 });
    expect(await todayIds(c)).toEqual([c.subject.id]);

    const missing = await close(c, c.subject.version);
    expect(missing.statusCode).toBe(422);
    expect(problem(missing).code).toBe("CLOSURE_AVERAGE_REQUIRED");
    const noVersion = await c.b.request("POST", `/v1/subjects/${c.subject.id}/close`, {
      average: 750,
    });
    expect(noVersion.statusCode).toBe(428);
    const stale = await close(c, c.subject.version + 5, { average: 750 });
    expect(stale.statusCode).toBe(412);
    expect(problem(stale).code).toBe("VERSION_MISMATCH");
    const outOfScale = await close(c, c.subject.version, { average: 1050 });
    expect(outOfScale.statusCode).toBe(422);

    const done = await closed(c, c.subject.version, { average: 750 });
    expect(done.closure).toMatchObject({
      outcome: "aprovado",
      reason: null,
      scale: 10,
      average: 750,
      finalScore: 750,
    });
    expect(await todayIds(c)).toEqual([]);

    const list = subjectsResponseSchema.parse(
      (await c.b.request("GET", `/v1/semesters/${c.semesterId}/subjects`)).json(),
    );
    expect(list.subjects.find((s) => s.id === c.subject.id)?.closure?.outcome).toBe("aprovado");
    const overview = gradesOverviewSchema.parse((await c.b.request("GET", "/v1/grades")).json());
    expect(overview.subjects.find((s) => s.subjectId === c.subject.id)?.closure?.outcome).toBe(
      "aprovado",
    );

    const reopened = await c.b.request(
      "POST",
      `/v1/subjects/${c.subject.id}/reopen`,
      undefined,
      ifMatch(done.version),
    );
    expect(reopened.statusCode).toBe(200);
    const open = subjectSchema.parse(reopened.json());
    expect(open.closure).toBeNull();
    expect(open.schedules).toHaveLength(1);
    expect(await todayIds(c)).toEqual([c.subject.id]);

    const again = await c.b.request(
      "POST",
      `/v1/subjects/${c.subject.id}/reopen`,
      undefined,
      ifMatch(open.version),
    );
    expect(again.statusCode).toBe(409);
    expect(problem(again).code).toBe("SUBJECT_NOT_CLOSED");
  });

  it("em recuperação diz quanto falta no exame; a nota da recuperação conclui aprovado ou reprovado", async () => {
    const c = await setup();
    const rec = await closed(c, c.subject.version, { average: 500 });
    expect(rec.closure).toMatchObject({
      outcome: "recuperacao",
      neededOnExam: 700,
      examScore: null,
    });

    const failed = await closed(c, rec.version, { examScore: 650 });
    expect(failed.closure).toMatchObject({
      outcome: "reprovado",
      reason: "grade",
      average: 500,
      examScore: 650,
      finalScore: 575,
    });
    const passed = await closed(c, failed.version, { examScore: 700 });
    expect(passed.closure).toMatchObject({ outcome: "aprovado", finalScore: 600, examScore: 700 });
  });

  it("falta acima do limite reprova mesmo com média 9", async () => {
    const c = await setup();
    for (const classDate of [
      "2026-08-05",
      "2026-08-12",
      "2026-08-19",
      "2026-08-26",
      "2026-09-02",
      "2026-09-09",
    ]) {
      const res = await c.b.request(
        "POST",
        "/v1/attendance",
        { subjectId: c.subject.id, classDate, status: "absent" },
        { headers: { "idempotency-key": randomUUID() } },
      );
      expect(res.statusCode, res.body).toBe(201);
    }
    const p = await preview(c);
    expect(p.attendance.exceededBy).toBe(2);
    const current = subjectSchema.parse(
      (await c.b.request("GET", `/v1/subjects/${c.subject.id}`)).json(),
    );
    const done = await closed(c, current.version, { average: 900 });
    expect(done.closure).toMatchObject({
      outcome: "reprovado",
      reason: "attendance",
      average: 900,
    });
  });

  it("com avaliações a média vem delas (em branco contam como 0) e não aceita média digitada", async () => {
    const c = await setup();
    const saved = subjectGradingSchema.parse(
      (
        await c.b.request("PUT", `/v1/subjects/${c.subject.id}/grading`, {
          rules: { scale: 10, passing: 600, formula: "media(P1, P2)" },
          items: [
            { key: "P1", name: "Prova 1", maxScore: 1000 },
            { key: "P2", name: "Prova 2", maxScore: 1000 },
          ],
          source: "manual",
        })
      ).json(),
    );
    const p1 = saved.items.find((i) => i.key === "P1")!;
    await c.b.request(
      "PATCH",
      `/v1/evaluation-items/${p1.id}`,
      { score: 800 },
      { headers: { "if-match": `"${p1.version}"` } },
    );
    const p = await preview(c);
    expect(p.grading).toMatchObject({
      source: "scheme",
      average: 400,
      missing: [{ key: "P2", name: "Prova 2" }],
      rules: { passing: 600, exam: null },
    });
    const typed = await close(c, c.subject.version, { average: 900 });
    expect(typed.statusCode).toBe(422);
    expect(problem(typed).code).toBe("CLOSURE_AVERAGE_NOT_ALLOWED");
    const done = await closed(c, c.subject.version);
    expect(done.closure).toMatchObject({ outcome: "recuperacao", average: 400, neededOnExam: 800 });
  });

  it("matéria de outra pessoa: prévia, encerrar e reabrir dão 404", async () => {
    const owner = await setup();
    const other = await setup();
    const id = owner.subject.id;
    expect((await other.b.request("GET", `/v1/subjects/${id}/closure`)).statusCode).toBe(404);
    expect(
      (await other.b.request("POST", `/v1/subjects/${id}/close`, { average: 800 }, ifMatch(1)))
        .statusCode,
    ).toBe(404);
    expect(
      (await other.b.request("POST", `/v1/subjects/${id}/reopen`, undefined, ifMatch(1)))
        .statusCode,
    ).toBe(404);
    expect((await preview(owner)).closure).toBeNull();
  });

  it("o banco recusa encerramento incompleto ou fora da escala", async () => {
    const c = await setup();
    const attempt = (set: string) =>
      env.db.admin
        .query(`update app.subjects set ${set} where id = $1`, [c.subject.id])
        .then(() => "aceito")
        .catch((e: Error) => e.message);
    expect(await attempt("closed_at = now()")).toMatch(/subjects_closure_chk/);
    expect(
      await attempt(
        "closed_at = now(), closure_outcome = 'aprovado', closure_scale = 10, closure_average = 1100",
      ),
    ).toMatch(/subjects_closure_chk/);
    expect(
      await attempt(
        "closed_at = now(), closure_outcome = 'reprovado', closure_scale = 10, closure_average = 300",
      ),
    ).toMatch(/subjects_closure_chk/);
    expect(
      await attempt(
        "closed_at = now(), closure_outcome = 'reprovado', closure_reason = 'attendance', closure_scale = 10",
      ),
    ).toBe("aceito");
  });
});
