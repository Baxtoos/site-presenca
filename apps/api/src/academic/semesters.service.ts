import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  AcademicErrorCode,
  type CreateSemesterBody,
  type Semester,
  type UpdateSemesterBody,
} from "@presenca/contracts";
import { schema, type Tx } from "@presenca/db";
import { and, count, desc, eq, gt, lt, ne, or, sql } from "drizzle-orm";
import { isUniqueViolation } from "../auth/user-mapper";
import { assertVersioned } from "../common/versioning";
import { DbService } from "../database/db.service";
import { toSemester } from "./mappers";

const { semesters, subjects, calendarExceptions, attendanceLogs } = schema;

const brDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

const labelTaken = () =>
  new ConflictException({
    code: AcademicErrorCode.semesterLabelTaken,
    detail: "Você já tem um semestre com esse nome.",
  });

@Injectable()
export class SemestersService {
  constructor(private readonly db: DbService) {}

  list(): Promise<Semester[]> {
    return this.db.tx(async (tx) => {
      const rows = await tx
        .select({ semester: semesters, subjectsCount: count(subjects.id) })
        .from(semesters)
        .leftJoin(subjects, eq(subjects.semesterId, semesters.id))
        .groupBy(semesters.id)
        .orderBy(desc(semesters.isCurrent), desc(semesters.startsOn));
      return rows.map((r) => toSemester(r.semester, r.subjectsCount));
    });
  }

  get(id: string): Promise<Semester> {
    return this.db.tx((tx) => this.load(tx, id));
  }

  async create(body: CreateSemesterBody): Promise<Semester> {
    try {
      return await this.db.tx(async (tx) => {
        if (body.isCurrent) await this.unsetCurrent(tx);
        const [row] = await tx
          .insert(semesters)
          .values({
            userId: sql`app.current_user_id()`,
            label: body.label,
            startsOn: body.startsOn,
            endsOn: body.endsOn,
            isCurrent: body.isCurrent,
            status: body.isCurrent ? "active" : "archived",
          })
          .returning();
        return toSemester(row!, 0);
      });
    } catch (error) {
      if (isUniqueViolation(error, "semesters_user_label_key")) throw labelTaken();
      throw error;
    }
  }

  /**
   * Edita nome, datas e situação. Ativar torna o semestre o atual e desativa o atual anterior na
   * mesma transação; desativar tira o "atual". O status segue o is_current (gatilho no banco).
   */
  async update(id: string, expectedVersion: number, body: UpdateSemesterBody): Promise<Semester> {
    const activate = body.isCurrent === true || body.status === "active";
    const deactivate = body.isCurrent === false || body.status === "archived";
    if (activate && deactivate) {
      throw new UnprocessableEntityException({
        code: AcademicErrorCode.semesterStatusConflict,
        detail: "Escolha ativar ou desativar o semestre, não os dois.",
      });
    }
    try {
      return await this.db.tx(async (tx) => {
        const current = await this.load(tx, id);
        const startsOn = body.startsOn ?? current.startsOn;
        const endsOn = body.endsOn ?? current.endsOn;
        if (endsOn <= startsOn) {
          throw new UnprocessableEntityException({
            errors: [{ path: "endsOn", message: "O fim precisa ser depois do início." }],
          });
        }
        if (startsOn !== current.startsOn || endsOn !== current.endsOn) {
          await this.assertNothingOutside(tx, id, startsOn, endsOn);
        }

        const patch: Partial<typeof semesters.$inferInsert> = {};
        if (body.label !== undefined) patch.label = body.label;
        if (body.startsOn !== undefined) patch.startsOn = body.startsOn;
        if (body.endsOn !== undefined) patch.endsOn = body.endsOn;
        if (activate) {
          patch.isCurrent = true;
          patch.status = "active";
          await this.unsetCurrent(tx, id);
        }
        if (deactivate) {
          patch.isCurrent = false;
          patch.status = "archived";
        }

        const rows = await tx
          .update(semesters)
          .set(patch)
          .where(and(eq(semesters.id, id), eq(semesters.version, expectedVersion)))
          .returning();
        const row = await assertVersioned(rows, async () => true);
        return toSemester(row, current.subjectsCount);
      });
    } catch (error) {
      if (isUniqueViolation(error, "semesters_user_label_key")) throw labelTaken();
      throw error;
    }
  }

  /** Feriados e registros de aula precisam caber no período novo; nada fica órfão. */
  private async assertNothingOutside(
    tx: Tx,
    id: string,
    startsOn: string,
    endsOn: string,
  ): Promise<void> {
    const [exceptions, logs] = [
      await tx
        .select({ startsOn: calendarExceptions.startsOn, endsOn: calendarExceptions.endsOn })
        .from(calendarExceptions)
        .where(
          and(
            eq(calendarExceptions.semesterId, id),
            or(lt(calendarExceptions.startsOn, startsOn), gt(calendarExceptions.endsOn, endsOn)),
          ),
        )
        .orderBy(calendarExceptions.startsOn),
      await tx
        .select({ classDate: attendanceLogs.classDate })
        .from(attendanceLogs)
        .innerJoin(subjects, eq(subjects.id, attendanceLogs.subjectId))
        .where(
          and(
            eq(subjects.semesterId, id),
            or(lt(attendanceLogs.classDate, startsOn), gt(attendanceLogs.classDate, endsOn)),
          ),
        )
        .orderBy(attendanceLogs.classDate),
    ];
    if (exceptions.length === 0 && logs.length === 0) return;
    const dates = [
      ...logs.map((l) => l.classDate),
      ...exceptions.flatMap((e) => [e.startsOn, e.endsOn]),
    ]
      .filter((d) => d < startsOn || d > endsOn)
      .sort();
    const parts = [
      logs.length > 0
        ? `${logs.length} ${logs.length === 1 ? "registro de aula" : "registros de aula"}`
        : null,
      exceptions.length > 0
        ? `${exceptions.length} ${exceptions.length === 1 ? "feriado ou dia sem aula" : "feriados ou dias sem aula"}`
        : null,
    ].filter(Boolean);
    const first = dates[0]!;
    const last = dates[dates.length - 1]!;
    throw new UnprocessableEntityException({
      code: AcademicErrorCode.semesterDatesConflict,
      detail: `O período novo deixaria de fora ${parts.join(" e ")} (de ${brDate(first)} a ${brDate(last)}). Ajuste as datas ou apague esses itens antes.`,
      errors: [
        ...(dates.some((d) => d < startsOn)
          ? [
              {
                path: "startsOn",
                message: `Há itens antes desta data (o primeiro em ${brDate(first)}).`,
              },
            ]
          : []),
        ...(dates.some((d) => d > endsOn)
          ? [
              {
                path: "endsOn",
                message: `Há itens depois desta data (o último em ${brDate(last)}).`,
              },
            ]
          : []),
      ],
    });
  }

  async remove(id: string, expectedVersion: number): Promise<void> {
    await this.db.tx(async (tx) => {
      const rows = await tx
        .delete(semesters)
        .where(and(eq(semesters.id, id), eq(semesters.version, expectedVersion)))
        .returning({ id: semesters.id });
      await assertVersioned(rows, () => this.exists(tx, id), "Semestre não encontrado.");
    });
  }

  async load(tx: Tx, id: string): Promise<Semester> {
    const [row] = await tx
      .select({ semester: semesters, subjectsCount: count(subjects.id) })
      .from(semesters)
      .leftJoin(subjects, eq(subjects.semesterId, semesters.id))
      .where(eq(semesters.id, id))
      .groupBy(semesters.id);
    if (!row) throw new NotFoundException({ detail: "Semestre não encontrado." });
    return toSemester(row.semester, row.subjectsCount);
  }

  private async exists(tx: Tx, id: string): Promise<boolean> {
    const [row] = await tx.select({ id: semesters.id }).from(semesters).where(eq(semesters.id, id));
    return row !== undefined;
  }

  /** O atual anterior deixa de ser atual e fica desativado, com tudo o que tem. */
  private async unsetCurrent(tx: Tx, exceptId?: string): Promise<void> {
    await tx
      .update(semesters)
      .set({ isCurrent: false, status: "archived" })
      .where(
        exceptId
          ? and(eq(semesters.isCurrent, true), ne(semesters.id, exceptId))
          : eq(semesters.isCurrent, true),
      );
  }
}
