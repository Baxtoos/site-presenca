import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  type CloseSubjectBody,
  ClosureErrorCode,
  type ClosurePreview,
  type Subject,
  saveGradingBodySchema,
  suapGradesSchema,
} from "@presenca/contracts";
import { schema, type Tx } from "@presenca/db";
import {
  ClosureInputError,
  type EvaluationItem,
  evaluateSubjectClosure,
  summarizeGrades,
} from "@presenca/engine";
import { and, eq } from "drizzle-orm";
import { ClockService } from "../common/clock";
import { assertVersioned } from "../common/versioning";
import { DbService } from "../database/db.service";
import { closureFromRow } from "./mappers";
import { SubjectsService } from "./subjects.service";
import { loadSummary, type SubjectRow } from "./summary";

const { subjects, gradingSchemes, evaluationItems } = schema;

type Inputs = ClosurePreview & { row: SubjectRow };

@Injectable()
export class SubjectClosureService {
  constructor(
    private readonly db: DbService,
    private readonly subjectsService: SubjectsService,
    private readonly clock: ClockService,
  ) {}

  preview(id: string): Promise<ClosurePreview> {
    return this.db.tx(async (tx) => {
      const { row: _row, ...preview } = await this.inputs(tx, id);
      return preview;
    });
  }

  close(id: string, expectedVersion: number, body: CloseSubjectBody): Promise<Subject> {
    return this.db.tx(async (tx) => {
      const p = await this.inputs(tx, id);
      if (p.grading.source === "scheme" && body.average !== undefined) {
        throw new UnprocessableEntityException({
          code: ClosureErrorCode.averageNotAllowed,
          detail: "Esta matéria calcula a média pelas avaliações cadastradas.",
        });
      }
      const average =
        p.grading.source === "scheme" ? p.grading.average : (body.average ?? p.row.closureAverage);
      const examScore = body.examScore !== undefined ? body.examScore : p.grading.examScore;
      let result;
      try {
        result = evaluateSubjectClosure({
          attendance: { exceededBy: p.attendance.exceededBy, risk: p.attendance.risk },
          scale: p.grading.scale,
          average,
          examScore,
          rules: p.grading.rules,
        });
      } catch (error) {
        if (!(error instanceof ClosureInputError)) throw error;
        throw new UnprocessableEntityException({
          code: error.code === "missing_average" ? ClosureErrorCode.averageRequired : undefined,
          detail: error.message,
        });
      }
      const rows = await tx
        .update(subjects)
        .set({
          closedAt: this.clock.now(),
          closureOutcome: result.outcome,
          closureReason: result.reason,
          closureScale: result.scale,
          closureAverage: result.average,
          closureExamScore: result.examScore,
          closureFinalScore: result.finalScore,
          closureNeededOnExam: result.neededOnExam,
        })
        .where(and(eq(subjects.id, id), eq(subjects.version, expectedVersion)))
        .returning({ id: subjects.id });
      await assertVersioned(rows, async () => true, "Matéria não encontrada.");
      return this.subjectsService.load(tx, id);
    });
  }

  reopen(id: string, expectedVersion: number): Promise<Subject> {
    return this.db.tx(async (tx) => {
      const [row] = await tx
        .select({ closedAt: subjects.closedAt })
        .from(subjects)
        .where(eq(subjects.id, id));
      if (!row) throw new NotFoundException({ detail: "Matéria não encontrada." });
      if (!row.closedAt) {
        throw new ConflictException({
          code: ClosureErrorCode.notClosed,
          detail: "Esta matéria não está encerrada.",
        });
      }
      const rows = await tx
        .update(subjects)
        .set({
          closedAt: null,
          closureOutcome: null,
          closureReason: null,
          closureScale: null,
          closureAverage: null,
          closureExamScore: null,
          closureFinalScore: null,
          closureNeededOnExam: null,
        })
        .where(and(eq(subjects.id, id), eq(subjects.version, expectedVersion)))
        .returning({ id: subjects.id });
      await assertVersioned(rows, async () => true, "Matéria não encontrada.");
      return this.subjectsService.load(tx, id);
    });
  }

  private async inputs(tx: Tx, id: string): Promise<Inputs> {
    const [row] = await tx.select().from(subjects).where(eq(subjects.id, id));
    if (!row) throw new NotFoundException({ detail: "Matéria não encontrada." });
    const summary = await loadSummary(tx, row);

    const [scheme] = await tx
      .select({ rules: gradingSchemes.rules })
      .from(gradingSchemes)
      .where(eq(gradingSchemes.subjectId, id));
    const rules = scheme ? saveGradingBodySchema.shape.rules.safeParse(scheme.rules) : null;
    const items = rules?.success
      ? await tx.select().from(evaluationItems).where(eq(evaluationItems.subjectId, id))
      : [];
    const regular = items.filter((i) => i.role === "regular");

    const official = suapGradesSchema.safeParse(row.suapGrades);
    const suapValue = official.success ? (official.data.finalGrade ?? official.data.average) : null;
    const suapSuggestion =
      suapValue !== null && suapValue >= 0 && suapValue <= 10 ? Math.round(suapValue * 100) : null;

    let grading: ClosurePreview["grading"];
    if (rules?.success && regular.length > 0) {
      const engineItems: EvaluationItem[] = items.map((i) => ({
        key: i.key,
        name: i.name,
        maxScore: i.maxScore,
        group: i.groupKey,
        role: i.role as EvaluationItem["role"],
        score: i.score,
      }));
      const exam = items.find((i) => i.role === "exam");
      grading = {
        source: "scheme",
        scale: rules.data.scale,
        average: summarizeGrades(rules.data, engineItems).guaranteed,
        missing: regular.filter((i) => i.score === null).map((i) => ({ key: i.key, name: i.name })),
        examScore: exam?.score ?? row.closureExamScore,
        rules: {
          passing: rules.data.passing,
          roundingStep: rules.data.roundingStep,
          exam: rules.data.exam,
        },
        suapSuggestion,
      };
    } else {
      grading = {
        source: "manual",
        scale: 10,
        average: row.closureScale === 10 ? row.closureAverage : null,
        missing: [],
        examScore: row.closureScale === 10 ? row.closureExamScore : null,
        rules: null,
        suapSuggestion,
      };
    }

    return {
      row,
      subjectId: row.id,
      version: row.version,
      attendance: {
        exceededBy: summary.exceededBy,
        risk: summary.risk,
        absentUnits: summary.absentUnits,
        maxAbsenceUnits: summary.maxAbsenceUnits,
        presencePct: summary.projectedPresencePct ?? summary.presenceSoFarPct,
        minAttendanceBp: row.countingMode === "manual" ? null : row.minAttendanceBp,
      },
      grading,
      closure: closureFromRow(row),
    };
  }
}
