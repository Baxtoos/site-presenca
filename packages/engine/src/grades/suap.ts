import type { EvaluationItem, GradingRules } from "./grading";

export interface SuapAssessment {
  stage: string;
  method: string | null;
  code: string;
  kind: string | null;
  description: string | null;
  weight: number | null;
  score: number | null;
}

export interface SuapBoletim {
  average: number | null;
  finalExam: number | null;
  finalGrade: number | null;
  assessments: SuapAssessment[];
}

export type SuapItem = Omit<EvaluationItem, "score">;

export interface SuapProposal {
  rules: GradingRules;
  items: SuapItem[];
}

export const SUAP_EXAM_KEY = "NAF";

const isFinal = (stage: string) => /final/i.test(stage);

function keyOf(code: string, n: number, used: Set<string>): string {
  const base =
    code
      .normalize("NFD")
      .replace(/[^A-Za-z0-9_]/g, "")
      .slice(0, 20) || `A${n + 1}`;
  const start = /^[A-Za-z_]/.test(base) ? base : `A${base}`;
  let key = start;
  for (let i = 2; used.has(key.toLowerCase()); i++) key = `${start.slice(0, 18)}_${i}`;
  used.add(key.toLowerCase());
  return key;
}

const num = (v: number) => String(Math.round(v * 1000) / 1000);

/**
 * Regra do exame (NAF). O SUAP mostra só o resultado, não a fórmula: quando o boletim já tem
 * média, NAF e média final, descobre qual conta bate; antes disso, usa a do IFSP.
 */
function examFormula(b: SuapBoletim): string {
  const { average: md, finalExam: naf, finalGrade: mfd } = b;
  if (md !== null && naf !== null && mfd !== null) {
    const close = (x: number) => Math.abs(x - mfd) < 0.051;
    if (close(naf) && !close((md + naf) / 2)) return "exame";
    if (close(Math.max(md, naf)) && !close((md + naf) / 2)) return "max(media, exame)";
  }
  return "(media + exame) / 2";
}

/**
 * Regra de cálculo montada só com o "Detalhar" do SUAP: as avaliações de cada etapa, a forma de
 * cálculo (média aritmética, ponderada pelos pesos ou soma) e a média das etapas. Null enquanto o
 * professor não cadastrou nenhuma avaliação.
 */
export function suapGradingProposal(b: SuapBoletim): SuapProposal | null {
  const regular = b.assessments.filter((a) => !isFinal(a.stage));
  if (regular.length === 0) return null;
  const all = [b.average, b.finalExam, b.finalGrade, ...b.assessments.map((a) => a.score)];
  const scale: 10 | 100 = all.some((v) => v !== null && v > 10) ? 100 : 10;
  const max = scale * 100;
  const used = new Set<string>([SUAP_EXAM_KEY.toLowerCase()]);
  const items = regular.map((a, n) => ({
    a,
    item: {
      key: keyOf(a.code, n, used),
      name: (a.description && a.description !== a.code
        ? a.description
        : `${a.kind ?? "Avaliação"} ${a.code}`
      ).slice(0, 120),
      maxScore: max,
      group: null,
      role: "regular" as const,
    },
  }));
  const stages = [...new Set(items.map((x) => x.a.stage))];
  const formulaOf = (stage: string) => {
    const xs = items.filter((x) => x.a.stage === stage);
    const method = (xs[0]?.a.method ?? "").toLowerCase();
    if (method.includes("soma")) return xs.map((x) => x.item.key).join(" + ");
    const weighted =
      xs.every((x) => x.a.weight !== null && x.a.weight > 0) &&
      (method.includes("ponderada") || xs.some((x) => x.a.weight !== xs[0]!.a.weight));
    if (weighted && xs.length > 1) {
      const total = xs.reduce((s, x) => s + x.a.weight!, 0);
      return `(${xs.map((x) => `${num(x.a.weight!)}*${x.item.key}`).join(" + ")}) / ${num(total)}`;
    }
    return xs.length === 1 ? xs[0]!.item.key : `media(${xs.map((x) => x.item.key).join(", ")})`;
  };
  const formula =
    stages.length === 1
      ? formulaOf(stages[0]!)
      : `media(${stages.map((s) => `(${formulaOf(s)})`).join(", ")})`;
  const passing = scale * 60;
  return {
    rules: {
      scale,
      passing,
      formula,
      groups: [],
      exam: { minToTake: scale * 40, formula: examFormula(b), passing },
      substitute: null,
      roundingStep: 1,
    },
    items: [
      ...items.map((x) => x.item),
      {
        key: SUAP_EXAM_KEY,
        name: "Avaliação final (NAF)",
        maxScore: max,
        group: null,
        role: "exam",
      },
    ],
  };
}
