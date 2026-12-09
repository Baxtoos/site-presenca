import type { GradeCheckPayload } from "@presenca/contracts";
import type { Pool } from "pg";
import { addDaysIso, localParts } from "./time";

export const GRADE_CHECK_DAYS = [3, 10] as const;
const WINDOW_DAYS = 4;
const FROM_MINUTES = 9 * 60;
const UNTIL_MINUTES = 21 * 60;

interface Row {
  id: string;
  userId: string;
  name: string;
  grades: {
    assessments?: { stage?: string; code?: string; date?: string | null; score?: unknown }[];
  };
  syncedAt: Date | null;
  timezone: string;
  pushOn: boolean;
  emailOk: boolean;
}

const isoOf = (date: string | null | undefined) => {
  const m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(date ?? "");
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);

/**
 * Lembrete de conferir a nota: alguns dias depois de cada avaliação com data no SUAP, se a nota
 * ainda não veio na última atualização pelo favorito. Uma vez por avaliação e por etapa do
 * lembrete; atualizar pelo SUAP depois desse dia já conta como conferido.
 */
export async function enqueueGradeChecks(pool: Pool, now: Date): Promise<number> {
  const { rows } = await pool.query<Row>(
    `select s.id, s.user_id as "userId", s.name, s.suap_grades as grades,
            s.suap_grades_at as "syncedAt", u.timezone,
            coalesce(p.push_enabled, false) as "pushOn",
            (coalesce(p.email_enabled, true) and u.email_verified_at is not null) as "emailOk"
       from app.subjects s
       join app.semesters se on se.id = s.semester_id and se.is_current
       join app.users u on u.id = s.user_id and u.status = 'active'
       left join app.notification_preferences p on p.user_id = s.user_id
      where s.suap_grades is not null and s.closed_at is null
      limit 5000`,
  );

  let created = 0;
  for (const s of rows) {
    const local = localParts(now, s.timezone);
    if (local.minutes < FROM_MINUTES || local.minutes >= UNTIL_MINUTES) continue;
    const synced = s.syncedAt ? localParts(s.syncedAt, s.timezone).date : null;
    const due = new Map<string, { date: string; step: number; days: number; codes: string[] }>();
    for (const a of s.grades.assessments ?? []) {
      const date = isoOf(a.date);
      if (!date || !a.code || a.score !== null || /final/i.test(a.stage ?? "")) continue;
      const days = daysBetween(date, local.date);
      for (const step of GRADE_CHECK_DAYS) {
        if (days < step || days > step + WINDOW_DAYS) continue;
        if (synced && synced >= addDaysIso(date, step)) continue;
        const key = `grade_check:${s.id}:${date}:${step}`;
        const entry = due.get(key) ?? { date, step, days, codes: [] };
        if (!entry.codes.includes(a.code)) entry.codes.push(a.code);
        due.set(key, entry);
      }
    }
    for (const [dedupeKey, d] of due) {
      const payload: GradeCheckPayload = {
        subjectName: s.name,
        codes: d.codes,
        dateLabel: `${d.date.slice(8, 10)}/${d.date.slice(5, 7)}`,
        days: d.days,
      };
      type Channel = ["in_app" | "push" | "email", "sent" | "pending"];
      const channels: Channel[] = [["in_app", "sent"]];
      if (s.pushOn) channels.push(["push", "pending"]);
      else if (s.emailOk) channels.push(["email", "pending"]);
      const client = await pool.connect();
      try {
        await client.query("begin");
        let first = true;
        for (const [channel, status] of channels) {
          const { rowCount } = await client.query(
            `insert into app.notification_logs
               (user_id, subject_id, kind, channel, dedupe_key, status, payload, sent_at)
             values ($1, $2, 'grade_check', $3, $4, $5, $6, case when $7 then now() end)
             on conflict (dedupe_key, channel) do nothing`,
            [
              s.userId,
              s.id,
              channel,
              dedupeKey,
              status,
              JSON.stringify(payload),
              status === "sent",
            ],
          );
          if (first && (rowCount ?? 0) > 0) created++;
          if (first && (rowCount ?? 0) === 0) break;
          first = false;
        }
        await client.query("commit");
      } catch (error) {
        await client.query("rollback").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    }
  }
  return created;
}
