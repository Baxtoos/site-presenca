import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createDb, type DbHandle } from "@presenca/db";
import { inTx, startTestDb, type TestDb } from "@presenca/db/testing";
import {
  applyMoodleGrades,
  mappedCourses,
  reconcileDeadlines,
  sealSecret,
  secretAad,
} from "@presenca/integrations";
import { CaptureMailer } from "@presenca/emails/transport";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cleanupExpired } from "./cleanup";
import { didWork, runCycle } from "./cycle";
import { processOutbox } from "./delivery";
import { OutboxListener } from "./listener";
import type { PushMessage, PushOutcome, PushSender, PushTarget } from "./push";
import { enqueueReminders } from "./reminders";
import { enqueueTaskReminders } from "./task-reminders";
import { enqueueGradeChecks } from "./grade-check";
import { syncMoodleConnections } from "./moodle-sync";
import { MAX_ATTEMPTS } from "./time";

let db: TestDb;
let worker: Pool;
beforeAll(async () => {
  db = await startTestDb();
  worker = db.pools.app_worker;
});
afterAll(async () => {
  await db?.stop();
});

class FakePush implements PushSender {
  configured = true;
  readonly sent: { endpoint: string; message: PushMessage; urgent: boolean }[] = [];
  behavior = new Map<string, "ok" | "gone" | "error">();

  async send(target: PushTarget, message: PushMessage, urgent: boolean): Promise<PushOutcome> {
    const b = this.behavior.get(target.endpoint) ?? "ok";
    if (b === "gone") return { ok: false, gone: true, error: "push 410" };
    if (b === "error") return { ok: false, gone: false, error: "push 500: falhou" };
    this.sent.push({ endpoint: target.endpoint, message, urgent });
    return { ok: true };
  }
}

let mail: CaptureMailer;
let push: FakePush;
beforeEach(() => {
  mail = new CaptureMailer();
  push = new FakePush();
});

const deps = (now?: Date) => ({
  pool: worker,
  mailer: mail,
  push,
  appUrl: "https://app.exemplo",
  ...(now ? { now: () => now } : {}),
});

interface Student {
  userId: string;
  email: string;
  subjectId: string;
  scheduleId: string;
}

async function student(
  opts: {
    verified?: boolean;
    timezone?: string;
    prefs?: Record<string, unknown>;
    pushEndpoints?: string[];
  } = {},
): Promise<Student> {
  const userId = randomUUID();
  const email = `worker.${userId.slice(0, 8)}@exemplo.com`;
  return inTx(db.pools.app_api, { userId }, async (c) => {
    await c.query(
      `insert into users (id, email, full_name, timezone, email_verified_at)
       values ($1, $2, 'Ana Souza', $3, $4)`,
      [
        userId,
        email,
        opts.timezone ?? "America/Sao_Paulo",
        opts.verified === false ? null : new Date(),
      ],
    );
    const semesterId = (
      await c.query<{ id: string }>(
        `insert into semesters (user_id, label, starts_on, ends_on, is_current)
         values ($1, '2026.2', '2026-08-03', '2026-12-18', true) returning id`,
        [userId],
      )
    ).rows[0]!.id;
    const subjectId = (
      await c.query<{ id: string }>(
        `insert into subjects (user_id, semester_id, name, counting_mode, manual_max_units)
         values ($1, $2, 'Física I', 'manual', 10) returning id`,
        [userId, semesterId],
      )
    ).rows[0]!.id;
    const scheduleId = (
      await c.query<{ id: string }>(
        `insert into subject_schedules (user_id, subject_id, weekday, starts_at, ends_at, units)
         values ($1, $2, 3, '19:00', '20:40', 2) returning id`,
        [userId, subjectId],
      )
    ).rows[0]!.id;
    const prefs = { email_enabled: true, push_enabled: false, ...opts.prefs };
    const cols = Object.keys(prefs);
    await c.query(
      `insert into notification_preferences (user_id, ${cols.join(", ")})
       values ($1, ${cols.map((_, i) => `$${i + 2}`).join(", ")})`,
      [userId, ...Object.values(prefs)],
    );
    for (const endpoint of opts.pushEndpoints ?? []) {
      await c.query(
        `insert into push_subscriptions (user_id, endpoint, p256dh, auth) values ($1, $2, 'chave', 'segredo')`,
        [userId, endpoint],
      );
    }
    return { userId, email, subjectId, scheduleId };
  });
}

async function thresholdAlert(s: Student, channels: ("email" | "push")[] = ["email"]) {
  const dedupe = `threshold:${s.subjectId}:75:1`;
  const payload = {
    subjectName: "Física I",
    thresholdPct: 75,
    absentUnits: 8,
    maxUnits: 10,
    remainingUnits: 2,
    remainingClasses: 2,
  };
  const ids: Record<string, string> = {};
  await inTx(db.pools.app_api, { userId: s.userId }, async (c) => {
    for (const channel of channels) {
      ids[channel] = (
        await c.query<{ id: string }>(
          `insert into notification_logs
             (user_id, subject_id, kind, channel, threshold_pct, cycle, dedupe_key, status, payload)
           values ($1, $2, 'threshold', $3, 75, 1, $4, 'pending', $5) returning id`,
          [s.userId, s.subjectId, channel, dedupe, JSON.stringify(payload)],
        )
      ).rows[0]!.id;
    }
  });
  return ids;
}

const row = async (id: string) =>
  (
    await db.admin.query<{
      status: string;
      attempts: number;
      last_error: string | null;
      sent_at: Date | null;
      scheduled_for: Date;
    }>(
      "select status, attempts, last_error, sent_at, scheduled_for from app.notification_logs where id = $1",
      [id],
    )
  ).rows[0]!;

describe("entrega de e-mail", () => {
  it("envia com o texto do aviso, link do app e o id como chave de idempotência", async () => {
    const s = await student();
    const { email } = await thresholdAlert(s);
    const stats = await processOutbox(deps());
    expect(stats.sent).toBeGreaterThanOrEqual(1);
    const sent = mail.lastTo(s.email)!;
    expect(sent.subject).toBe("Física I: 75% do limite de faltas");
    expect(sent.text).toContain("Olá, Ana.");
    expect(sent.text).toContain("Você tem 8 de 10 faltas. Ainda pode faltar 2 aulas.");
    expect(sent.text).toContain(`https://app.exemplo/materias/${s.subjectId}`);
    expect(sent.idempotencyKey).toBe(email);
    expect(await row(email!)).toMatchObject({ status: "sent", attempts: 1, last_error: null });
    expect((await row(email!)).sent_at).not.toBeNull();
  });

  it("decide na hora do envio: e-mail desconfirmado ou desligado depois do alerta → pulado", async () => {
    const s = await student();
    const { email } = await thresholdAlert(s);
    await db.admin.query("update app.users set email_verified_at = null where id = $1", [s.userId]);
    await processOutbox(deps());
    expect(await row(email!)).toMatchObject({
      status: "skipped",
      last_error: "e-mail não confirmado",
    });
    expect(mail.lastTo(s.email)).toBeUndefined();
  });

  it("falha do provedor: fica como falha, com espera crescente, e tenta de novo depois", async () => {
    const s = await student();
    const { email } = await thresholdAlert(s);
    const broken = { send: async () => Promise.reject(new Error("SMTP fora do ar")) };
    await processOutbox({ ...deps(), mailer: broken });
    const failed = await row(email!);
    expect(failed).toMatchObject({ status: "failed", attempts: 1, last_error: "SMTP fora do ar" });
    expect(failed.scheduled_for.getTime()).toBeGreaterThan(Date.now() + 30_000);

    await processOutbox(deps());
    expect(mail.lastTo(s.email)).toBeUndefined();
    await db.admin.query("update app.notification_logs set scheduled_for = now() where id = $1", [
      email,
    ]);
    await processOutbox(deps());
    expect(await row(email!)).toMatchObject({ status: "sent", attempts: 2 });
  });

  it("depois de esgotar as tentativas, desiste (não fica tentando para sempre)", async () => {
    const s = await student();
    const { email } = await thresholdAlert(s);
    await db.admin.query(
      "update app.notification_logs set attempts = $2, status = 'failed' where id = $1",
      [email, MAX_ATTEMPTS],
    );
    await processOutbox(deps());
    expect(await row(email!)).toMatchObject({ status: "failed", attempts: MAX_ATTEMPTS });
    expect(mail.lastTo(s.email)).toBeUndefined();
  });

  it("reserva vencida (worker que morreu no meio) volta para a fila", async () => {
    const s = await student();
    const { email } = await thresholdAlert(s);
    await db.admin.query(
      "update app.notification_logs set status = 'sending', attempts = 1, scheduled_for = now() - interval '1 minute' where id = $1",
      [email],
    );
    await processOutbox(deps());
    expect(await row(email!)).toMatchObject({ status: "sent", attempts: 2 });
  });

  it("dois workers ao mesmo tempo: cada aviso sai uma vez só", async () => {
    const students = await Promise.all([1, 2, 3, 4, 5, 6].map(() => student()));
    for (const s of students) await thresholdAlert(s);
    await Promise.all([processOutbox(deps(), 2), processOutbox(deps(), 2)]);
    const delivered = mail.sent.filter((m) => students.some((s) => s.email === m.to));
    expect(delivered).toHaveLength(6);
    expect(new Set(delivered.map((m) => m.idempotencyKey)).size).toBe(6);
  });
});

describe("horário silencioso", () => {
  it("dentro da janela: adia para o fim dela sem gastar tentativa", async () => {
    const s = await student({ prefs: { quiet_start: "22:00", quiet_end: "07:00" } });
    const { email } = await thresholdAlert(s);
    await processOutbox(deps(new Date("2026-11-19T02:30:00Z")));
    const r = await row(email!);
    expect(r).toMatchObject({ status: "pending", attempts: 0 });
    expect(r.scheduled_for.toISOString()).toBe("2026-11-19T10:00:00.000Z");
    expect(mail.lastTo(s.email)).toBeUndefined();
  });

  it("fora da janela: envia normalmente", async () => {
    const s = await student({ prefs: { quiet_start: "22:00", quiet_end: "07:00" } });
    const { email } = await thresholdAlert(s);
    await processOutbox(deps(new Date("2026-11-18T15:00:00Z")));
    expect(await row(email!)).toMatchObject({ status: "sent" });
  });
});

describe("entrega de push", () => {
  it("manda para todos os aparelhos, marcado como urgente; atualiza o último sucesso", async () => {
    const a = `https://push.exemplo/${randomUUID()}`;
    const b = `https://push.exemplo/${randomUUID()}`;
    const s = await student({ prefs: { push_enabled: true }, pushEndpoints: [a, b] });
    const { push: id } = await thresholdAlert(s, ["push"]);
    await processOutbox(deps());
    expect(push.sent.map((p) => p.endpoint).sort()).toEqual([a, b].sort());
    expect(push.sent[0]).toMatchObject({
      urgent: true,
      message: {
        title: "Física I: 75% do limite de faltas",
        url: `/materias/${s.subjectId}`,
        tag: `threshold:${s.subjectId}:75:1`,
      },
    });
    expect(await row(id!)).toMatchObject({ status: "sent" });
    const subs = await db.admin.query(
      "select last_success_at from app.push_subscriptions where user_id = $1",
      [s.userId],
    );
    expect(subs.rows.every((r) => r.last_success_at !== null)).toBe(true);
  });

  it("aparelho que cancelou (410) é apagado; se era o único, o envio fica pulado", async () => {
    const gone = `https://push.exemplo/${randomUUID()}`;
    const s = await student({ prefs: { push_enabled: true }, pushEndpoints: [gone] });
    push.behavior.set(gone, "gone");
    const { push: id } = await thresholdAlert(s, ["push"]);
    await processOutbox(deps());
    expect(await row(id!)).toMatchObject({
      status: "skipped",
      last_error: "aparelhos com push expirados",
    });
    const left = await db.admin.query("select 1 from app.push_subscriptions where endpoint = $1", [
      gone,
    ]);
    expect(left.rowCount).toBe(0);
  });

  it("um aparelho falhando e outro ok: conta como enviado", async () => {
    const ok = `https://push.exemplo/${randomUUID()}`;
    const bad = `https://push.exemplo/${randomUUID()}`;
    const s = await student({ prefs: { push_enabled: true }, pushEndpoints: [ok, bad] });
    push.behavior.set(bad, "error");
    const { push: id } = await thresholdAlert(s, ["push"]);
    await processOutbox(deps());
    expect(await row(id!)).toMatchObject({ status: "sent" });
    const failures = await db.admin.query(
      "select failure_count from app.push_subscriptions where endpoint = $1",
      [bad],
    );
    expect(failures.rows[0]).toEqual({ failure_count: 1 });
  });

  it("servidor sem chaves VAPID: pushes pulados, sem erro", async () => {
    const s = await student({
      prefs: { push_enabled: true },
      pushEndpoints: [`https://push.exemplo/${randomUUID()}`],
    });
    push.configured = false;
    const { push: id } = await thresholdAlert(s, ["push"]);
    await processOutbox(deps());
    expect(await row(id!)).toMatchObject({
      status: "skipped",
      last_error: "push não configurado no servidor",
    });
  });
});

async function closeSubject(s: Student) {
  await inTx(db.pools.app_api, { userId: s.userId }, (c) =>
    c.query(
      `update subjects set closed_at = now(), closure_outcome = 'aprovado', closure_scale = 10,
              closure_average = 800, closure_final_score = 800 where id = $1`,
      [s.subjectId],
    ),
  );
}

describe("lembrete de chamada", () => {
  const WED_2110 = new Date("2026-11-19T00:10:00Z");

  const reminderLogs = async (userId: string) =>
    (
      await db.admin.query<{ channel: string; status: string; payload: unknown }>(
        `select channel, status, payload from app.notification_logs
          where user_id = $1 and kind = 'checkin_reminder' order by channel::text`,
        [userId],
      )
    ).rows;

  it("diário: aula de hoje sem registro → central + push; só uma vez por dia", async () => {
    const s = await student({
      prefs: { checkin_reminder: "daily", checkin_time: "21:00", push_enabled: true },
    });
    expect(await enqueueReminders(worker, WED_2110)).toBeGreaterThanOrEqual(1);
    const classes = [
      {
        subjectId: s.subjectId,
        scheduleId: s.scheduleId,
        classDate: "2026-11-18",
        name: "Física I",
      },
    ];
    expect(await reminderLogs(s.userId)).toEqual([
      { channel: "in_app", status: "sent", payload: { count: 1, scope: "today", classes } },
      { channel: "push", status: "pending", payload: { count: 1, scope: "today", classes } },
    ]);
    await enqueueReminders(worker, new Date(WED_2110.getTime() + 30 * 60_000));
    expect(await reminderLogs(s.userId)).toHaveLength(2);
  });

  it("semestre desativado não entra no lembrete de chamada", async () => {
    const s = await student({ prefs: { checkin_reminder: "daily", checkin_time: "21:00" } });
    await inTx(db.pools.app_api, { userId: s.userId }, (c) =>
      c.query(
        `update semesters set is_current = false
          where id = (select semester_id from subjects where id = $1)`,
        [s.subjectId],
      ),
    );
    await enqueueReminders(worker, WED_2110);
    expect(await reminderLogs(s.userId)).toEqual([
      { channel: "in_app", status: "skipped", payload: {} },
    ]);
  });

  it("matéria encerrada não entra no lembrete de chamada", async () => {
    const s = await student({ prefs: { checkin_reminder: "daily", checkin_time: "21:00" } });
    await closeSubject(s);
    await enqueueReminders(worker, WED_2110);
    expect(await reminderLogs(s.userId)).toEqual([
      { channel: "in_app", status: "skipped", payload: {} },
    ]);
  });

  it("sem push, o lembrete vai por e-mail; antes do horário, nada", async () => {
    const s = await student({ prefs: { checkin_reminder: "daily", checkin_time: "21:00" } });
    await enqueueReminders(worker, new Date("2026-11-18T23:50:00Z"));
    expect(await reminderLogs(s.userId)).toEqual([]);
    await enqueueReminders(worker, WED_2110);
    expect((await reminderLogs(s.userId)).map((r) => r.channel)).toEqual(["email", "in_app"]);
  });

  it("aula já registrada: não lembra (e não reconta a cada ciclo)", async () => {
    const s = await student({ prefs: { checkin_reminder: "daily", checkin_time: "21:00" } });
    await inTx(db.pools.app_api, { userId: s.userId }, (c) =>
      c.query(
        `insert into attendance_logs (user_id, subject_id, schedule_id, class_date, status, units_scheduled, units_missed)
         values ($1, $2, $3, '2026-11-18', 'present', 2, 0)`,
        [s.userId, s.subjectId, s.scheduleId],
      ),
    );
    await enqueueReminders(worker, WED_2110);
    expect(await reminderLogs(s.userId)).toEqual([
      { channel: "in_app", status: "skipped", payload: {} },
    ]);
  });

  it("feriado: a aula não conta como pendente", async () => {
    const s = await student({ prefs: { checkin_reminder: "daily", checkin_time: "21:00" } });
    await db.admin.query(
      `insert into app.calendar_exceptions (user_id, semester_id, starts_on, ends_on, kind, label)
       select user_id, semester_id, '2026-11-18', '2026-11-18', 'holiday', 'Feriado' from app.subjects where id = $1`,
      [s.subjectId],
    );
    await enqueueReminders(worker, WED_2110);
    expect((await reminderLogs(s.userId))[0]).toMatchObject({ status: "skipped" });
  });

  it("semanal: só no dia escolhido, contando os últimos 7 dias", async () => {
    const s = await student({
      prefs: { checkin_reminder: "weekly", checkin_time: "21:00", checkin_weekday: 3 },
    });
    await enqueueReminders(worker, new Date("2026-11-18T00:10:00Z"));
    expect(await reminderLogs(s.userId)).toEqual([]);
    await enqueueReminders(worker, WED_2110);
    const [inApp] = (await reminderLogs(s.userId)).filter((r) => r.channel === "in_app");
    expect(inApp).toMatchObject({ status: "sent", payload: { count: 1, scope: "week" } });
  });

  it("respeita o fuso de cada aluno", async () => {
    const tokyo = await student({
      timezone: "Asia/Tokyo",
      prefs: { checkin_reminder: "daily", checkin_time: "21:00" },
    });
    await enqueueReminders(worker, WED_2110);
    expect(await reminderLogs(tokyo.userId)).toEqual([]);
  });

  it("o lembrete entregue usa o texto do contrato", async () => {
    const s = await student({ prefs: { checkin_reminder: "daily", checkin_time: "21:00" } });
    await enqueueReminders(worker, WED_2110);
    await processOutbox(deps(WED_2110));
    expect(mail.lastTo(s.email)?.subject).toBe("Já marcou as aulas de hoje?");
    expect(mail.lastTo(s.email)?.text).toContain("Física I: a aula de hoje está sem registro.");
  });

  it("push do lembrete leva as aulas para os botões Fui / Faltei", async () => {
    const endpoint = `https://fcm.googleapis.com/fcm/send/lembrete-${randomUUID()}`;
    const s = await student({
      prefs: { checkin_reminder: "daily", checkin_time: "21:00", push_enabled: true },
      pushEndpoints: [endpoint],
    });
    await enqueueReminders(worker, WED_2110);
    await processOutbox(deps(WED_2110));
    const sent = push.sent.find((p) => p.endpoint === endpoint);
    expect(sent?.message).toMatchObject({
      title: "Já marcou as aulas de hoje?",
      url: "/hoje",
      tag: "checkin_reminder",
      classes: [
        {
          subjectId: s.subjectId,
          scheduleId: s.scheduleId,
          classDate: "2026-11-18",
          name: "Física I",
        },
      ],
    });
  });

  it("semanal não leva aulas para botões (são vários dias)", async () => {
    const s = await student({
      prefs: { checkin_reminder: "weekly", checkin_time: "21:00", checkin_weekday: 3 },
    });
    await enqueueReminders(worker, WED_2110);
    const [inApp] = (await reminderLogs(s.userId)).filter((r) => r.channel === "in_app");
    expect(inApp?.payload).toEqual({ count: 1, scope: "week" });
  });
});

describe("despertador e limpeza", () => {
  it("o NOTIFY do commit acorda o worker na hora", async () => {
    let woke = 0;
    const listener = new OutboxListener(
      db.urls.app_worker,
      () => woke++,
      () => undefined,
    );
    await listener.start();
    const before = woke;
    const s = await student();
    await thresholdAlert(s);
    await expect.poll(() => woke, { timeout: 5_000 }).toBeGreaterThan(before);
    await listener.stop();
  });

  it("transação desfeita não acorda ninguém (o NOTIFY só sai no commit)", async () => {
    let woke = 0;
    const listener = new OutboxListener(
      db.urls.app_worker,
      () => woke++,
      () => undefined,
    );
    await listener.start();
    const s = await student();
    const before = woke;
    await expect(
      inTx(db.pools.app_api, { userId: s.userId }, async (c) => {
        await c.query(
          `insert into notification_logs (user_id, kind, channel, dedupe_key, payload)
           values ($1, 'system', 'email', $2, '{}')`,
          [s.userId, `rollback:${randomUUID()}`],
        );
        throw new Error("desfaz");
      }),
    ).rejects.toThrow("desfaz");
    await new Promise((r) => setTimeout(r, 500));
    expect(woke).toBe(before);
    await listener.stop();
  });

  it("apaga chaves de idempotência com mais de 24 h e sessões vencidas há uma semana", async () => {
    const s = await student();
    await db.admin.query(
      `insert into app.idempotency_keys (user_id, key, request_hash, status_code, created_at)
       values ($1, 'velha-123456', '\\x00', 201, now() - interval '25 hours'),
              ($1, 'nova-1234567', '\\x00', 201, now())`,
      [s.userId],
    );
    await db.admin.query(
      `insert into app.sessions (user_id, token_hash, created_at, last_seen_at, expires_at)
       values ($1, decode(repeat('01', 32), 'hex'), now() - interval '40 days', now() - interval '40 days', now() - interval '8 days'),
              ($1, decode(repeat('02', 32), 'hex'), now(), now(), now() + interval '1 day')`,
      [s.userId],
    );
    const stats = await cleanupExpired(worker);
    expect(stats.idempotencyKeys).toBeGreaterThanOrEqual(1);
    expect(stats.sessions).toBeGreaterThanOrEqual(1);
    const keys = await db.admin.query("select key from app.idempotency_keys where user_id = $1", [
      s.userId,
    ]);
    expect(keys.rows).toEqual([{ key: "nova-1234567" }]);
    const sessions = await db.admin.query(
      "select count(*)::int as n from app.sessions where user_id = $1",
      [s.userId],
    );
    expect(sessions.rows[0]).toEqual({ n: 1 });
  });
});

describe("ciclo único (modo once)", () => {
  it("um disparo entrega o que está na fila e limpa o que expirou; o seguinte não repete nada", async () => {
    const s = await student();
    const { email } = await thresholdAlert(s);
    await db.admin.query(
      `insert into app.idempotency_keys (user_id, key, request_hash, status_code, created_at)
       values ($1, 'expirada-once-1', '\\x00', 201, now() - interval '30 hours')`,
      [s.userId],
    );

    const first = await runCycle(deps(), { cleanup: true });
    expect(didWork(first)).toBe(true);
    expect(first.delivery.sent).toBeGreaterThanOrEqual(1);
    expect(first.cleanup?.idempotencyKeys).toBeGreaterThanOrEqual(1);
    expect(mail.lastTo(s.email)?.subject).toBe("Física I: 75% do limite de faltas");
    expect(await row(email!)).toMatchObject({ status: "sent", attempts: 1 });

    const sentBefore = mail.sent.length;
    const second = await runCycle(deps(), { cleanup: false });
    expect(second.cleanup).toBeNull();
    expect(second.delivery.sent).toBe(0);
    expect(mail.sent).toHaveLength(sentBefore);
  });
});

describe("aviso de tarefa (task_due)", () => {
  const NOW = new Date("2026-11-18T15:00:00Z");
  const hours = (h: number) => new Date(NOW.getTime() + h * 3_600_000);

  async function task(
    s: Student,
    opts: { title?: string; dueAt: Date; remind?: number | null; withSubject?: boolean },
  ): Promise<string> {
    return inTx(db.pools.app_api, { userId: s.userId }, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `insert into tasks (user_id, subject_id, title, due_at, remind_before_minutes)
         values ($1, $2, $3, $4, $5) returning id`,
        [
          s.userId,
          opts.withSubject === false ? null : s.subjectId,
          opts.title ?? "Lista 3",
          opts.dueAt,
          opts.remind === undefined ? 1440 : opts.remind,
        ],
      );
      return rows[0]!.id;
    });
  }

  const logsOf = async (taskId: string) =>
    (
      await db.admin.query<{
        channel: string;
        status: string;
        dedupe_key: string;
        payload: unknown;
      }>(
        `select channel, status, dedupe_key, payload from app.notification_logs
          where task_id = $1`,
        [taskId],
      )
    ).rows.sort(
      (a, b) => a.channel.localeCompare(b.channel) || a.dedupe_key.localeCompare(b.dedupe_key),
    );

  it("entra na janela: sino, push e e-mail juntos (não é um ou outro)", async () => {
    const s = await student({
      prefs: { push_enabled: true },
      pushEndpoints: ["https://push.exemplo/tarefa-1"],
    });
    const id = await task(s, { dueAt: hours(10) });
    expect(await enqueueTaskReminders(worker, NOW)).toBeGreaterThanOrEqual(1);

    const logs = await logsOf(id);
    expect(logs.map((l) => [l.channel, l.status])).toEqual([
      ["email", "pending"],
      ["in_app", "sent"],
      ["push", "pending"],
    ]);
    const key = `task_due:${id}:${Math.floor(hours(10).getTime() / 60_000)}:1440`;
    expect(logs.every((l) => l.dedupe_key === key)).toBe(true);
    expect(logs[0]!.payload).toMatchObject({
      taskId: id,
      title: "Lista 3",
      subjectName: "Física I",
      dueLabel: "qua., 18/11 às 22:00",
      remindBeforeMinutes: 1440,
    });

    await processOutbox(deps(NOW));
    const sent = mail.lastTo(s.email)!;
    expect(sent.subject).toBe("Entrega em 24 h: Lista 3");
    expect(sent.text).toContain("Prazo: qua., 18/11 às 22:00");
    expect(sent.text).toContain("Matéria: Física I");
    expect(sent.text).toContain("https://app.exemplo/calendario");
    const pushed = push.sent.find((p) => p.endpoint === "https://push.exemplo/tarefa-1")!;
    expect(pushed.message).toMatchObject({
      title: "Entrega em 24 h: Lista 3",
      url: "/calendario",
      tag: `task:${id}`,
    });
  });

  it("antes da janela nada; dentro dela, uma vez só, mesmo com ciclos repetidos", async () => {
    const s = await student();
    const id = await task(s, { dueAt: hours(30) });
    await enqueueTaskReminders(worker, NOW);
    expect(await logsOf(id)).toEqual([]);

    await enqueueTaskReminders(worker, hours(7));
    await enqueueTaskReminders(worker, hours(8));
    await runCycle(deps(hours(9)), { cleanup: false });
    const logs = await logsOf(id);
    expect(logs.map((l) => l.channel)).toEqual(["email", "in_app"]);
    expect(mail.sent.filter((m) => m.to === s.email)).toHaveLength(1);
  });

  it("worker pontual atrasado ainda avisa antes do prazo; depois do prazo, nada", async () => {
    const s = await student();
    const late = await task(s, { title: "Atrasado", dueAt: hours(1), remind: 180 });
    const gone = await task(s, { title: "Passou", dueAt: hours(-1), remind: 180 });
    await enqueueTaskReminders(worker, NOW);
    expect((await logsOf(late)).length).toBeGreaterThan(0);
    expect(await logsOf(gone)).toEqual([]);
  });

  it("respeita as preferências: sem push e e-mail desligado → só o sino; e-mail não confirmado → sem e-mail", async () => {
    const quiet = await student({ prefs: { email_enabled: false, push_enabled: false } });
    const q = await task(quiet, { dueAt: hours(5) });
    const unverified = await student({ verified: false, prefs: { push_enabled: true } });
    const u = await task(unverified, { dueAt: hours(5) });
    await enqueueTaskReminders(worker, NOW);
    expect((await logsOf(q)).map((l) => l.channel)).toEqual(["in_app"]);
    expect((await logsOf(u)).map((l) => l.channel)).toEqual(["in_app", "push"]);
  });

  it("tarefa sem aviso (antecedência nula) nunca gera aviso", async () => {
    const s = await student({ prefs: { push_enabled: true } });
    const id = await task(s, { title: "Sem aviso", dueAt: hours(2), remind: null });
    await enqueueTaskReminders(worker, NOW);
    await enqueueTaskReminders(worker, hours(1.5));
    expect(await logsOf(id)).toEqual([]);
  });

  it("horário silencioso adia push/e-mail (o sino recebe na hora); se o adiamento passar do prazo, pula", async () => {
    const s = await student({ prefs: { quiet_start: "22:00", quiet_end: "07:00" } });
    const night = new Date("2026-11-19T02:30:00Z");
    const morning = await task(s, {
      title: "Lista da manhã",
      dueAt: new Date("2026-11-19T13:00:00Z"),
    });
    const early = await task(s, {
      title: "Madrugada",
      dueAt: new Date("2026-11-19T04:00:00Z"),
      remind: 180,
    });
    await enqueueTaskReminders(worker, night);
    await processOutbox(deps(night));
    const email = async (id: string) =>
      (
        await db.admin.query<{
          status: string;
          attempts: number;
          scheduled_for: Date;
          last_error: string | null;
        }>(
          `select status, attempts, scheduled_for, last_error from app.notification_logs
            where task_id = $1 and channel = 'email'`,
          [id],
        )
      ).rows[0]!;
    for (const id of [morning, early]) {
      expect(await email(id)).toMatchObject({ status: "pending", attempts: 0 });
      expect((await email(id)).scheduled_for.toISOString()).toBe("2026-11-19T10:00:00.000Z");
      expect((await logsOf(id)).find((l) => l.channel === "in_app")?.status).toBe("sent");
    }
    expect(mail.lastTo(s.email)).toBeUndefined();

    await processOutbox(deps(new Date("2026-11-19T10:00:30Z")));
    expect(await email(morning)).toMatchObject({ status: "sent" });
    expect(await email(early)).toMatchObject({
      status: "skipped",
      last_error: "o prazo já passou",
    });
    expect(mail.lastTo(s.email)?.subject).toBe("Entrega em 24 h: Lista da manhã");
  });

  it("aluno marcou ou mudou o prazo depois do aviso entrar na fila: o envio é pulado", async () => {
    const s = await student();
    const done = await task(s, { title: "Concluída", dueAt: hours(5) });
    const moved = await task(s, { title: "Adiada", dueAt: hours(6) });
    const muted = await task(s, { title: "Silenciada", dueAt: hours(7) });
    await enqueueTaskReminders(worker, NOW);
    await inTx(db.pools.app_api, { userId: s.userId }, async (c) => {
      await c.query(`update tasks set status = 'completed', resolved_at = now() where id = $1`, [
        done,
      ]);
      await c.query(`update tasks set due_at = $2 where id = $1`, [moved, hours(40)]);
      await c.query(`update tasks set remind_before_minutes = null where id = $1`, [muted]);
    });
    await processOutbox(deps(NOW));
    const reasons = async (id: string) =>
      (
        await db.admin.query<{ status: string; last_error: string | null }>(
          `select status, last_error from app.notification_logs where task_id = $1 and channel = 'email'`,
          [id],
        )
      ).rows;
    expect(await reasons(done)).toEqual([
      { status: "skipped", last_error: "tarefa já marcada pelo aluno" },
    ]);
    expect(await reasons(moved)).toEqual([
      { status: "skipped", last_error: "prazo ou antecedência mudaram" },
    ]);
    expect(await reasons(muted)).toEqual([
      { status: "skipped", last_error: "aviso desligado pelo aluno" },
    ]);
    expect(mail.lastTo(s.email)).toBeUndefined();

    await enqueueTaskReminders(worker, hours(20));
    expect((await logsOf(moved)).filter((l) => l.channel === "in_app")).toHaveLength(2);
  });
});

describe("sincronização com o Moodle", () => {
  const NOW = new Date("2026-11-24T15:00:00Z");
  const key = randomBytes(32);
  const fetchOptions = { allowHttp: true, allowPrivate: true };
  let server: Server;
  let base: string;
  let feed = "";
  let status = 200;
  let workerDb: DbHandle;

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url?.startsWith("/calendar/export_execute.php")) {
        res.writeHead(status, { "content-type": "text/calendar" }).end(feed);
      } else res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    workerDb = createDb({ connectionString: db.urls.app_worker, applicationName: "teste-moodle" });
  });
  afterAll(async () => {
    server.close();
    await workerDb?.close();
  });

  const ics = (events: { uid: string; summary: string; due: string; course?: string }[]) =>
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      ...events.flatMap((e) => [
        "BEGIN:VEVENT",
        `UID:${e.uid}`,
        `SUMMARY:${e.summary}`,
        `DTSTART:${e.due}`,
        `DTEND:${e.due}`,
        ...(e.course ? [`CATEGORIES:${e.course}`] : []),
        "END:VEVENT",
      ]),
      "END:VCALENDAR",
    ].join("\r\n");

  async function connect(s: Student, opts: { enabled?: boolean } = {}) {
    await db.admin.query("update app.subjects set code = 'FIS1' where id = $1", [s.subjectId]);
    const sealed = sealSecret(
      `${base}/calendar/export_execute.php?userid=1&authtoken=segredo`,
      key,
      secretAad(s.userId, "ics_url"),
    );
    await db.admin.query(
      `insert into app.moodle_connections (user_id, ics_host, ics_url_enc, sync_enabled, next_sync_at)
       values ($1, '127.0.0.1', $2, $3, $4)`,
      [s.userId, sealed, opts.enabled ?? true, NOW],
    );
  }
  const sync = (now: Date) =>
    syncMoodleConnections({ pool: worker, db: workerDb.db, key, now, fetchOptions });
  const tasksOf = async (userId: string) =>
    (
      await db.admin.query<{
        id: string;
        title: string;
        due_at: Date;
        status: string;
        status_source: string;
        source: string;
        subject_id: string | null;
        external_course_key: string | null;
      }>(
        `select id, title, due_at, status, status_source, source, subject_id, external_course_key
           from app.tasks where user_id = $1 and source <> 'manual' order by due_at`,
        [userId],
      )
    ).rows;
  const connection = async (userId: string) =>
    (
      await db.admin.query<{
        last_sync_at: Date | null;
        last_sync_error: string | null;
        next_sync_at: Date;
      }>(
        "select last_sync_at, last_sync_error, next_sync_at from app.moodle_connections where user_id = $1",
        [userId],
      )
    ).rows[0]!;

  it("importa os prazos futuros, casa a turma pelo código e agenda a próxima rodada", async () => {
    const s = await student();
    await connect(s);
    feed = ics([
      {
        uid: "1@moodle",
        summary: "Lista 3 está para ser entregue",
        due: "20261125T025900Z",
        course: "FIS1 - 2026-2",
      },
      {
        uid: "2@moodle",
        summary: "Questionário 2 abre",
        due: "20261125T120000Z",
        course: "FIS1 - 2026-2",
      },
      {
        uid: "3@moodle",
        summary: "Relatório antigo está para ser entregue",
        due: "20261101T025900Z",
        course: "FIS1 - 2026-2",
      },
      {
        uid: "4@moodle",
        summary: "Seminário is due",
        due: "20261210T025900Z",
        course: "OUTRA - 2026-2",
      },
    ]);
    status = 200;
    expect(await sync(NOW)).toBeGreaterThanOrEqual(1);

    const imported = await tasksOf(s.userId);
    expect(imported.map((t) => [t.title, t.subject_id, t.status, t.source])).toEqual([
      ["Lista 3", s.subjectId, "pending", "moodle_ics"],
      ["Seminário", null, "pending", "moodle_ics"],
    ]);
    const mappings = await db.admin.query<{ course_key: string; subject_id: string | null }>(
      "select course_key, subject_id from app.moodle_course_mappings where user_id = $1 order by course_key",
      [s.userId],
    );
    expect(mappings.rows).toEqual([
      { course_key: "FIS1 - 2026-2", subject_id: s.subjectId },
      { course_key: "OUTRA - 2026-2", subject_id: null },
    ]);
    const conn = await connection(s.userId);
    expect(conn.last_sync_error).toBeNull();
    expect(conn.last_sync_at?.toISOString()).toBe(NOW.toISOString());
    const wait = (conn.next_sync_at.getTime() - NOW.getTime()) / 60_000;
    expect(wait).toBeGreaterThanOrEqual(45);
    expect(wait).toBeLessThanOrEqual(55);

    expect(await sync(new Date(NOW.getTime() + 60_000))).toBe(0);

    await enqueueTaskReminders(worker, NOW);
    const due = await db.admin.query<{ channel: string }>(
      "select channel from app.notification_logs where task_id = $1 order by channel",
      [imported[0]!.id],
    );
    expect(due.rows.map((r) => r.channel)).toEqual(["email", "in_app"]);
  });

  it("professor adiou: o prazo muda e o aviso pendente do prazo antigo é cancelado", async () => {
    const s = await student();
    await connect(s);
    feed = ics([
      {
        uid: "10@moodle",
        summary: "Trabalho está para ser entregue",
        due: "20261125T025900Z",
        course: "FIS1 - 2026-2",
      },
    ]);
    await sync(NOW);
    const [task] = await tasksOf(s.userId);
    await enqueueTaskReminders(worker, NOW);

    feed = ics([
      {
        uid: "10@moodle",
        summary: "Trabalho está para ser entregue",
        due: "20261202T025900Z",
        course: "FIS1 - 2026-2",
      },
    ]);
    const later = new Date(NOW.getTime() + 2 * 3_600_000);
    expect(await sync(later)).toBeGreaterThanOrEqual(1);
    const [moved] = await tasksOf(s.userId);
    expect(moved!.id).toBe(task!.id);
    expect(moved!.due_at.toISOString()).toBe("2026-12-02T02:59:00.000Z");
    const email = await db.admin.query(
      "select status, last_error from app.notification_logs where task_id = $1 and channel = 'email'",
      [task!.id],
    );
    expect(email.rows).toEqual([{ status: "skipped", last_error: "prazo alterado no Moodle" }]);
  });

  it("turma ignorada não importa; conexão desligada não sincroniza; link recusado vira erro legível", async () => {
    const s = await student();
    await connect(s);
    await db.admin.query(
      `insert into app.moodle_course_mappings (user_id, course_key, ignored) values ($1, 'IGNORADA', true)`,
      [s.userId],
    );
    feed = ics([
      {
        uid: "20@moodle",
        summary: "Ignorar está para ser entregue",
        due: "20261201T025900Z",
        course: "IGNORADA",
      },
    ]);
    await sync(NOW);
    expect(await tasksOf(s.userId)).toEqual([]);

    const off = await student();
    await connect(off, { enabled: false });
    await sync(NOW);
    expect((await connection(off.userId)).last_sync_at).toBeNull();

    status = 404;
    const later = new Date(NOW.getTime() + 2 * 3_600_000);
    await sync(later);
    status = 200;
    const failed = await connection(s.userId);
    expect(failed.last_sync_error).toBe(
      "O Moodle recusou o link. Gere um novo link do calendário e cole de novo.",
    );
    expect((failed.next_sync_at.getTime() - later.getTime()) / 60_000).toBe(90);
  });

  it("entrega vista no Moodle conclui a tarefa, mas nunca desfaz o que o aluno marcou", async () => {
    const s = await student();
    await connect(s);
    const deadline = (uid: string, submitted: boolean) => ({
      source: "moodle_ics" as const,
      externalUid: uid,
      title: uid,
      dueAt: new Date("2026-12-01T02:59:00Z"),
      courseKey: "FIS1 - 2026-2",
      url: "https://moodle.exemplo.edu.br/mod/assign/view.php?id=9",
      submitted,
    });
    const run = (deadlines: ReturnType<typeof deadline>[]) =>
      workerDb.db.transaction((tx) =>
        reconcileDeadlines(tx, { userId: s.userId, deadlines, now: NOW }),
      );
    await run([deadline("a", false), deadline("b", false)]);
    await db.admin.query(
      "update app.tasks set status = 'not_completed', resolved_at = now(), status_source = 'user' where user_id = $1 and external_uid = 'b'",
      [s.userId],
    );
    const result = await run([deadline("a", true), deadline("b", true)]);
    expect(result.completed).toBe(1);
    const rows = await db.admin.query<{
      external_uid: string;
      status: string;
      status_source: string;
    }>(
      "select external_uid, status, status_source from app.tasks where user_id = $1 and source <> 'manual' order by external_uid",
      [s.userId],
    );
    expect(rows.rows).toEqual([
      { external_uid: "a", status: "completed", status_source: "sync" },
      { external_uid: "b", status: "not_completed", status_source: "user" },
    ]);
  });

  it("notas do Moodle: importa só nas avaliações ligadas que seguem o Moodle e avisa uma vez", async () => {
    const s = await student();
    await connect(s);
    await db.admin.query(
      "insert into app.moodle_course_mappings (user_id, course_key, subject_id) values ($1, 'FIS1 - 2026-2', $2)",
      [s.userId, s.subjectId],
    );
    await db.admin.query(
      "insert into app.notification_preferences (user_id, push_enabled, email_enabled) values ($1, true, false) on conflict (user_id) do update set push_enabled = true, email_enabled = false",
      [s.userId],
    );
    const item = async (
      key: string,
      external: string | null,
      source: string,
      score: number | null,
    ) =>
      (
        await db.admin.query<{ id: string }>(
          `insert into app.evaluation_items
             (user_id, subject_id, key, name, max_score, external_grade_item_id, score_source, score, scored_at)
           values ($1, $2, $3, $3, 1000, $4, $5, $6, case when $6::int is null then null else now() end)
           returning id`,
          [s.userId, s.subjectId, key, external, source, score],
        )
      ).rows[0]!.id;
    const p1 = await item("P1", "gi:900", "moodle", null);
    const p2 = await item("P2", "gi:901", "user", 300);
    const p3 = await item("P3", null, "moodle", null);
    const courses = await workerDb.db.transaction((tx) => mappedCourses(tx, s.userId));
    expect([...courses.entries()]).toEqual([["FIS1 - 2026-2", s.subjectId]]);
    const grades = new Map([
      [
        "FIS1 - 2026-2",
        [
          { id: 900, name: "Prova 1", grade: 7.5, max: 10 },
          { id: 901, name: "Prova 2", grade: 9, max: 10 },
        ],
      ],
    ]);
    const apply = () =>
      workerDb.db.transaction((tx) => applyMoodleGrades(tx, { userId: s.userId, grades, courses }));
    expect(await apply()).toEqual({ updated: 1, posted: 1 });
    expect(await apply()).toEqual({ updated: 0, posted: 0 });

    const scores = await db.admin.query<{ id: string; score: number | null; score_source: string }>(
      "select id, score, score_source from app.evaluation_items where user_id = $1",
      [s.userId],
    );
    const byId = new Map(scores.rows.map((r) => [r.id, r]));
    expect(byId.get(p1)).toMatchObject({ score: 750, score_source: "moodle" });
    expect(byId.get(p2)).toMatchObject({ score: 300, score_source: "user" });
    expect(byId.get(p3)?.score).toBeNull();
    const logs = await db.admin.query<{ channel: string; status: string; payload: unknown }>(
      "select channel, status, payload from app.notification_logs where user_id = $1 and kind = 'grade_posted' order by channel",
      [s.userId],
    );
    expect(logs.rows.map((r) => [r.channel, r.status]).sort()).toEqual([
      ["in_app", "sent"],
      ["push", "pending"],
    ]);
    expect(logs.rows.find((r) => r.channel === "in_app")!.payload).toMatchObject({
      itemName: "P1",
      score: 750,
      maxScore: 1000,
    });
  });
});

describe("lembrete de nota do SUAP (grade_check)", () => {
  const NOW = new Date("2026-11-18T15:00:00Z");
  const days = (d: number) => new Date(NOW.getTime() + d * 86_400_000);

  async function suap(
    s: Student,
    syncedAt: Date,
    assessments: { code: string; date: string | null; score: number | null; stage?: string }[],
  ) {
    await inTx(db.pools.app_api, { userId: s.userId }, (c) =>
      c.query(`update subjects set suap_grades = $1, suap_grades_at = $2 where id = $3`, [
        JSON.stringify({
          stages: [],
          average: null,
          finalExam: null,
          finalGrade: null,
          concept: null,
          status: "Cursando",
          assessments: assessments.map((a) => ({
            stage: a.stage ?? "Etapa 1",
            method: "Média Aritmética",
            code: a.code,
            kind: "Prova",
            description: null,
            date: a.date,
            weight: null,
            score: a.score,
          })),
        }),
        syncedAt,
        s.subjectId,
      ]),
    );
  }

  const logsOf = async (s: Student) =>
    (
      await db.admin.query<{ channel: string; dedupe_key: string; payload: unknown }>(
        `select channel, dedupe_key, payload from app.notification_logs
          where subject_id = $1 and kind = 'grade_check'`,
        [s.subjectId],
      )
    ).rows.sort(
      (a, b) => a.dedupe_key.localeCompare(b.dedupe_key) || a.channel.localeCompare(b.channel),
    );

  it("3 dias depois da avaliação sem nota: sino e push, uma vez só", async () => {
    const s = await student({
      prefs: { push_enabled: true },
      pushEndpoints: ["https://push.exemplo/nota-1"],
    });
    await suap(s, new Date("2026-11-14T12:00:00Z"), [
      { code: "A1", date: "15/11/2026", score: 9.1 },
      { code: "A2", date: "15/11/2026", score: null },
      { code: "NAF", date: "15/11/2026", score: null, stage: "Etapa Final" },
      { code: "T1", date: null, score: null },
    ]);
    expect(await enqueueGradeChecks(worker, NOW)).toBeGreaterThanOrEqual(1);
    const logs = await logsOf(s);
    expect(logs.map((l) => [l.channel, l.dedupe_key])).toEqual([
      ["in_app", `grade_check:${s.subjectId}:2026-11-15:3`],
      ["push", `grade_check:${s.subjectId}:2026-11-15:3`],
    ]);
    expect(logs[0]!.payload).toEqual({
      subjectName: "Física I",
      codes: ["A2"],
      dateLabel: "15/11",
      days: 3,
    });

    await enqueueGradeChecks(worker, new Date(NOW.getTime() + 3_600_000));
    expect(await logsOf(s)).toHaveLength(2);

    await processOutbox(deps(NOW));
    const sent = push.sent.find((p) => p.endpoint === "https://push.exemplo/nota-1")!;
    expect(sent.message.title).toBe("Já saiu a nota de A2 em Física I?");
    expect(sent.message.url).toContain("/semestres/suap");
  });

  it("atualizou pelo SUAP depois do 3º dia: só lembra de novo no 10º; sem push, vai por e-mail", async () => {
    const s = await student();
    await suap(s, new Date("2026-11-18T13:00:00Z"), [
      { code: "A2", date: "15/11/2026", score: null },
    ]);
    await enqueueGradeChecks(worker, NOW);
    expect(await logsOf(s)).toEqual([]);

    await enqueueGradeChecks(worker, days(7));
    expect((await logsOf(s)).map((l) => [l.channel, l.dedupe_key])).toEqual([
      ["email", `grade_check:${s.subjectId}:2026-11-15:10`],
      ["in_app", `grade_check:${s.subjectId}:2026-11-15:10`],
    ]);
  });

  it("matéria encerrada não recebe lembrete de nota", async () => {
    const s = await student();
    await suap(s, new Date("2026-11-14T12:00:00Z"), [
      { code: "A2", date: "15/11/2026", score: null },
    ]);
    await closeSubject(s);
    await enqueueGradeChecks(worker, NOW);
    expect(await logsOf(s)).toEqual([]);
  });

  it("de madrugada não lembra; nota que já veio, avaliação antiga ou futura também não", async () => {
    const s = await student();
    await suap(s, new Date("2026-10-01T12:00:00Z"), [
      { code: "A2", date: "15/11/2026", score: null },
      { code: "A3", date: "01/10/2026", score: null },
      { code: "A4", date: "30/11/2026", score: null },
      { code: "A5", date: "15/11/2026", score: 7 },
    ]);
    await enqueueGradeChecks(worker, new Date("2026-11-18T05:00:00Z"));
    expect(await logsOf(s)).toEqual([]);
    await enqueueGradeChecks(worker, NOW);
    expect(
      (await logsOf(s))
        .filter((l) => l.channel === "in_app")
        .map((l) => (l.payload as { codes: string[] }).codes),
    ).toEqual([["A2"]]);
  });
});
