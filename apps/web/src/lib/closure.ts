import type { ClosureOutcomeDto, SubjectClosure } from "@presenca/contracts";
import { formatGrade } from "@presenca/engine";

export const CLOSURE_LABEL: Record<ClosureOutcomeDto, string> = {
  aprovado: "Aprovado",
  recuperacao: "Em recuperação",
  reprovado: "Reprovado",
};

export const CLOSURE_STYLE: Record<
  ClosureOutcomeDto,
  { badge: string; box: string; text: string }
> = {
  aprovado: { badge: "bg-ok-soft text-ok", box: "border-ok/40 bg-ok-soft", text: "text-ok" },
  recuperacao: {
    badge: "bg-warn-soft text-warn",
    box: "border-warn/40 bg-warn-soft",
    text: "text-warn",
  },
  reprovado: {
    badge: "bg-fail-soft text-fail",
    box: "border-fail/40 bg-fail-soft",
    text: "text-fail",
  },
};

const minRecoveryLabel = (scale: 10 | 100) => (scale === 100 ? "40" : "4,0");

export function closureReasonText(c: Pick<SubjectClosure, "reason" | "scale">): string {
  if (c.reason === "attendance") return "Reprovado por falta: presença abaixo do mínimo exigido.";
  if (c.reason === "both") {
    return `Reprovado por falta e por nota: presença abaixo do mínimo e média abaixo de ${minRecoveryLabel(c.scale)}.`;
  }
  return "Reprovado por nota: a média não alcançou o mínimo para passar.";
}

/** Uma linha curta para cards e listas. */
export function closureSummary(c: SubjectClosure): string {
  const grade = c.finalScore === null ? null : formatGrade(c.finalScore);
  if (c.outcome === "aprovado") return grade ? `Média final ${grade}.` : "Matéria concluída.";
  if (c.outcome === "recuperacao") {
    return c.neededOnExam === null
      ? `Média ${grade}: precisa da recuperação.`
      : `Média ${grade}: precisa de ${formatGrade(c.neededOnExam)} na recuperação.`;
  }
  return closureReasonText(c);
}

export const CELEBRATE_KEY = (subjectId: string) => `presenca:celebrar:${subjectId}`;
