import { z } from "zod";

const centi = z.number().int().min(0).max(10_000);

export const closureOutcomeSchema = z.enum(["aprovado", "recuperacao", "reprovado"]);
export type ClosureOutcomeDto = z.infer<typeof closureOutcomeSchema>;
export const closureReasonSchema = z.enum(["attendance", "grade", "both"]);
export type ClosureReasonDto = z.infer<typeof closureReasonSchema>;

export const subjectClosureSchema = z.object({
  closedAt: z.iso.datetime({ offset: true }),
  outcome: closureOutcomeSchema,
  reason: closureReasonSchema.nullable(),
  scale: z.union([z.literal(10), z.literal(100)]),
  average: centi.nullable(),
  examScore: centi.nullable(),
  finalScore: centi.nullable(),
  neededOnExam: centi.nullable(),
});
export type SubjectClosure = z.infer<typeof subjectClosureSchema>;

/**
 * Encerrar (ou concluir depois da recuperação). `average` só vale para matéria sem avaliações
 * cadastradas (escala 0 a 10, em centésimos); com avaliações, a média vem delas.
 */
export const closeSubjectBodySchema = z.object({
  average: centi.max(1_000, { error: "A média vai de 0 a 10." }).optional(),
  examScore: centi.nullable().optional(),
});
export type CloseSubjectBody = z.infer<typeof closeSubjectBodySchema>;

export const closurePreviewSchema = z.object({
  subjectId: z.uuid(),
  version: z.number().int(),
  attendance: z.object({
    exceededBy: z.number().int(),
    risk: z.enum(["safe", "warning", "critical", "limit", "failed"]),
    absentUnits: z.number().int(),
    maxAbsenceUnits: z.number().int(),
    presencePct: z.number().nullable(),
    minAttendanceBp: z.number().int().nullable(),
  }),
  grading: z.object({
    source: z.enum(["scheme", "manual"]),
    scale: z.union([z.literal(10), z.literal(100)]),
    average: centi.nullable(),
    missing: z.array(z.object({ key: z.string(), name: z.string() })),
    examScore: centi.nullable(),
    rules: z
      .object({
        passing: centi,
        roundingStep: z.number().int(),
        exam: z.object({ minToTake: centi, formula: z.string(), passing: centi }).nullable(),
      })
      .nullable(),
    suapSuggestion: centi.nullable(),
  }),
  closure: subjectClosureSchema.nullable(),
});
export type ClosurePreview = z.infer<typeof closurePreviewSchema>;

export const ClosureErrorCode = {
  averageRequired: "CLOSURE_AVERAGE_REQUIRED",
  averageNotAllowed: "CLOSURE_AVERAGE_NOT_ALLOWED",
  notClosed: "SUBJECT_NOT_CLOSED",
} as const;
