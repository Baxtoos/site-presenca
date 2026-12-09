import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  smallint,
  text,
  time,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { app, createdAt, ownerId, pk, updatedAt, version } from "./_shared";
import { countingMode, exceptionKind, excusedPolicy, semesterStatus } from "./enums";
import { users } from "./identity";

export const semesters = app.table(
  "semesters",
  {
    id: pk(),
    userId: ownerId().references(() => users.id, { onDelete: "cascade" }),
    label: text().notNull(),
    startsOn: date().notNull(),
    endsOn: date().notNull(),
    status: semesterStatus().notNull().default("active"),
    isCurrent: boolean().notNull().default(false),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("semesters_id_user_key").on(t.id, t.userId),
    unique("semesters_user_label_key").on(t.userId, t.label),
    uniqueIndex("semesters_one_current_idx")
      .on(t.userId)
      .where(sql`${t.isCurrent}`),
    check("semesters_dates_chk", sql`${t.endsOn} > ${t.startsOn}`),
    check("semesters_label_chk", sql`char_length(${t.label}) between 1 and 20`),
    check("semesters_current_status_chk", sql`(${t.status} = 'active') = ${t.isCurrent}`),
  ],
);

export const subjects = app.table(
  "subjects",
  {
    id: pk(),
    userId: ownerId().references(() => users.id, { onDelete: "cascade" }),
    semesterId: uuid().notNull(),
    name: text().notNull(),
    code: text(),
    professor: text(),
    color: text(),
    countingMode: countingMode().notNull(),
    totalClasses: smallint(),
    unitsPerClass: smallint().notNull().default(1),
    workloadHours: numeric({ precision: 6, scale: 2 }),
    workloadHourMinutes: smallint(),
    unitMinutes: smallint(),
    minAttendanceBp: smallint().notNull().default(7500),
    manualMaxUnits: smallint(),
    excusedPolicy: excusedPolicy().notNull().default("track_only"),
    /** Referência informativa ao modelo importado (FK criada na migration de segurança). */
    sourceTemplateId: uuid(),
    archivedAt: timestamp({ withTimezone: true }),
    suapGrades: jsonb(),
    suapGradesAt: timestamp({ withTimezone: true }),
    closedAt: timestamp({ withTimezone: true }),
    closureOutcome: text(),
    closureReason: text(),
    closureScale: smallint(),
    closureAverage: integer(),
    closureExamScore: integer(),
    closureFinalScore: integer(),
    closureNeededOnExam: integer(),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("subjects_id_user_key").on(t.id, t.userId),
    check(
      "subjects_suap_grades_chk",
      sql`${t.suapGrades} is null or (jsonb_typeof(${t.suapGrades}) = 'object' and pg_column_size(${t.suapGrades}) <= 16000)`,
    ),
    foreignKey({
      name: "subjects_semester_owner_fk",
      columns: [t.semesterId, t.userId],
      foreignColumns: [semesters.id, semesters.userId],
    }).onDelete("cascade"),
    index("subjects_user_semester_idx").on(t.userId, t.semesterId),
    check("subjects_name_chk", sql`char_length(${t.name}) between 1 and 120`),
    check("subjects_units_per_class_chk", sql`${t.unitsPerClass} between 1 and 6`),
    check("subjects_min_attendance_chk", sql`${t.minAttendanceBp} between 0 and 10000`),
    check(
      "subjects_mode_fields_chk",
      sql`coalesce(case ${t.countingMode}
        when 'class_count' then ${t.totalClasses} > 0
        when 'workload' then ${t.workloadHours} > 0 and ${t.workloadHourMinutes} in (45, 50, 60)
                             and ${t.unitMinutes} between 10 and 240
        when 'manual' then ${t.manualMaxUnits} >= 0
      end, false)`,
    ),
    check("subjects_total_classes_chk", sql`${t.totalClasses} is null or ${t.totalClasses} > 0`),
    check(
      "subjects_closure_chk",
      sql`coalesce(case when ${t.closedAt} is null then
        ${t.closureOutcome} is null and ${t.closureReason} is null and ${t.closureScale} is null
        and ${t.closureAverage} is null and ${t.closureExamScore} is null and ${t.closureFinalScore} is null
        and ${t.closureNeededOnExam} is null
      else
        ${t.closureOutcome} in ('aprovado', 'recuperacao', 'reprovado')
        and ${t.closureScale} in (10, 100)
        and (${t.closureReason} is null) = (${t.closureOutcome} <> 'reprovado')
        and coalesce(${t.closureReason} in ('attendance', 'grade', 'both'), true)
        and (${t.closureAverage} is not null or ${t.closureReason} in ('attendance', 'both'))
        and coalesce(${t.closureAverage} between 0 and ${t.closureScale} * 100, true)
        and coalesce(${t.closureExamScore} between 0 and ${t.closureScale} * 100, true)
        and coalesce(${t.closureFinalScore} between 0 and ${t.closureScale} * 100, true)
        and (${t.closureNeededOnExam} is null or (${t.closureOutcome} = 'recuperacao'
             and ${t.closureNeededOnExam} between 0 and ${t.closureScale} * 100))
      end, false)`,
    ),
  ],
);

export const subjectSchedules = app.table(
  "subject_schedules",
  {
    id: pk(),
    userId: ownerId(),
    subjectId: uuid().notNull(),
    weekday: smallint().notNull(),
    startsAt: time().notNull(),
    endsAt: time().notNull(),
    units: smallint().notNull().default(1),
    room: text(),
    building: text(),
    professor: text(),
    validFrom: date(),
    validUntil: date(),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("subject_schedules_id_subject_key").on(t.id, t.subjectId),
    foreignKey({
      name: "subject_schedules_subject_owner_fk",
      columns: [t.subjectId, t.userId],
      foreignColumns: [subjects.id, subjects.userId],
    }).onDelete("cascade"),
    index("subject_schedules_user_weekday_idx").on(t.userId, t.weekday),
    index("subject_schedules_subject_idx").on(t.subjectId),
    check("subject_schedules_weekday_chk", sql`${t.weekday} between 1 and 7`),
    check("subject_schedules_time_chk", sql`${t.endsAt} > ${t.startsAt}`),
    check("subject_schedules_units_chk", sql`${t.units} between 1 and 6`),
    check(
      "subject_schedules_validity_chk",
      sql`${t.validFrom} is null or ${t.validUntil} is null or ${t.validUntil} >= ${t.validFrom}`,
    ),
  ],
);

export const calendarExceptions = app.table(
  "calendar_exceptions",
  {
    id: pk(),
    userId: ownerId(),
    semesterId: uuid().notNull(),
    startsOn: date().notNull(),
    endsOn: date().notNull(),
    kind: exceptionKind().notNull(),
    /** Null = vale para todas as matérias. FK composta criada na migration de segurança. */
    subjectId: uuid(),
    label: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: "calendar_exceptions_semester_owner_fk",
      columns: [t.semesterId, t.userId],
      foreignColumns: [semesters.id, semesters.userId],
    }).onDelete("cascade"),
    index("calendar_exceptions_semester_idx").on(t.semesterId, t.startsOn),
    check("calendar_exceptions_dates_chk", sql`${t.endsOn} >= ${t.startsOn}`),
    check("calendar_exceptions_label_chk", sql`char_length(${t.label}) between 1 and 120`),
  ],
);
