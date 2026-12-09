import { examGrade } from "./grades/grading";
import type { Risk } from "./risk";

export type ClosureOutcome = "aprovado" | "recuperacao" | "reprovado";
export type ClosureReason = "attendance" | "grade" | "both";

export const DEFAULT_EXAM_FORMULA = "(media + exame) / 2";

export interface ClosureRules {
  passing: number;
  exam: { minToTake: number; formula: string; passing: number } | null;
  roundingStep: number;
}

export interface ClosureInput {
  attendance: { exceededBy: number; risk: Risk };
  scale: 10 | 100;
  /** Média em centésimos de ponto, na escala informada. */
  average: number | null;
  /** Nota da recuperação/exame em centésimos, quando já lançada. */
  examScore?: number | null;
  rules?: ClosureRules | null;
}

export interface ClosureResult {
  outcome: ClosureOutcome;
  reason: ClosureReason | null;
  scale: 10 | 100;
  passing: number;
  minRecovery: number;
  examPassing: number;
  average: number | null;
  examScore: number | null;
  finalScore: number | null;
  neededOnExam: number | null;
}

export class ClosureInputError extends Error {
  constructor(
    readonly code: "missing_average" | "invalid_score" | "invalid_scale",
    message: string,
  ) {
    super(message);
    this.name = "ClosureInputError";
  }
}

function checkScore(name: string, value: number | null | undefined, max: number) {
  if (value === null || value === undefined) return;
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new ClosureInputError("invalid_score", `${name} precisa ficar entre 0 e ${max / 100}.`);
  }
}

/**
 * Resultado final de uma matéria encerrada, nesta ordem: frequência primeiro (faltas acima do limite
 * reprovam, seja qual for a média), depois a média (abaixo do mínimo da recuperação reprova; entre a
 * recuperação e a aprovação fica em recuperação até a nota do exame; da nota de aprovação para cima,
 * aprova). Presença exatamente no limite (faltas iguais ao máximo) não reprova.
 */
export function evaluateSubjectClosure(input: ClosureInput): ClosureResult {
  const { scale } = input;
  if (scale !== 10 && scale !== 100) {
    throw new ClosureInputError("invalid_scale", "A escala precisa ser 10 ou 100.");
  }
  const max = scale * 100;
  checkScore("A média", input.average, max);
  checkScore("A nota da recuperação", input.examScore, max);

  const passing = input.rules?.passing ?? scale * 60;
  const exam = input.rules?.exam ?? null;
  const defaultRecovery = Math.min(scale * 40, passing);
  const minRecovery =
    exam && exam.minToTake >= 0 && exam.minToTake < passing ? exam.minToTake : defaultRecovery;
  const examPassing = exam?.passing ?? passing;
  const formula = exam?.formula ?? DEFAULT_EXAM_FORMULA;
  const step = input.rules?.roundingStep ?? 1;
  const average = input.average ?? null;
  const examScore = input.examScore ?? null;
  const base = { scale, passing, minRecovery, examPassing, average };

  if (input.attendance.exceededBy > 0 || input.attendance.risk === "failed") {
    return {
      ...base,
      outcome: "reprovado",
      reason: average !== null && average < minRecovery ? "both" : "attendance",
      examScore: null,
      finalScore: average,
      neededOnExam: null,
    };
  }
  if (average === null) {
    throw new ClosureInputError("missing_average", "Informe a média final para encerrar.");
  }
  if (average < minRecovery) {
    return {
      ...base,
      outcome: "reprovado",
      reason: "grade",
      examScore: null,
      finalScore: average,
      neededOnExam: null,
    };
  }
  if (average >= passing) {
    return {
      ...base,
      outcome: "aprovado",
      reason: null,
      examScore: null,
      finalScore: average,
      neededOnExam: null,
    };
  }
  if (examScore !== null) {
    const after = examGrade(formula, average, examScore, scale, step);
    const approved = after >= examPassing;
    return {
      ...base,
      outcome: approved ? "aprovado" : "reprovado",
      reason: approved ? null : "grade",
      examScore,
      finalScore: after,
      neededOnExam: null,
    };
  }
  let neededOnExam: number | null = null;
  if (examGrade(formula, average, max, scale, step) >= examPassing) {
    let lo = 0;
    let hi = max;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (examGrade(formula, average, mid, scale, step) >= examPassing) hi = mid;
      else lo = mid + 1;
    }
    neededOnExam = lo;
  }
  return {
    ...base,
    outcome: "recuperacao",
    reason: null,
    examScore: null,
    finalScore: average,
    neededOnExam,
  };
}
