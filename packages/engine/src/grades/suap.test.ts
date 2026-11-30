import { describe, expect, it } from "vitest";
import { summarizeGrades, validateGrading } from "./grading";
import { type SuapAssessment, type SuapBoletim, suapGradingProposal } from "./suap";

const a = (over: Partial<SuapAssessment>): SuapAssessment => ({
  stage: "Etapa 1",
  method: "Média Aritmética",
  code: "A1",
  kind: "Prova",
  description: null,
  weight: 1,
  score: null,
  ...over,
});
const boletim = (assessments: SuapAssessment[], over: Partial<SuapBoletim> = {}): SuapBoletim => ({
  average: null,
  finalExam: null,
  finalGrade: null,
  assessments,
  ...over,
});

describe("suapGradingProposal", () => {
  it("sem avaliações cadastradas no SUAP não há regra", () => {
    expect(suapGradingProposal(boletim([]))).toBeNull();
    expect(suapGradingProposal(boletim([a({ stage: "Etapa Final", code: "NAF1" })]))).toBeNull();
  });

  it("uma avaliação: a média é ela; IFSP: 6,0 para passar e exame a partir de 4,0", () => {
    const p = suapGradingProposal(boletim([a({ score: 9.1 })]))!;
    expect(p.rules).toMatchObject({
      scale: 10,
      passing: 600,
      formula: "A1",
      exam: { minToTake: 400, formula: "(media + exame) / 2", passing: 600 },
    });
    expect(p.items.map((i) => [i.key, i.role, i.maxScore])).toEqual([
      ["A1", "regular", 1000],
      ["NAF", "exam", 1000],
    ]);
    expect(p.items[0]!.name).toBe("Prova A1");
    expect(validateGrading(p.rules, p.items)).toEqual([]);
  });

  it("média aritmética, ponderada e soma, e a média das etapas", () => {
    const aritm = suapGradingProposal(boletim([a({}), a({ code: "A2" })]))!;
    expect(aritm.rules.formula).toBe("media(A1, A2)");

    const pond = suapGradingProposal(
      boletim([
        a({ method: "Média Ponderada", weight: 4 }),
        a({ method: "Média Ponderada", code: "A2", weight: 6 }),
      ]),
    )!;
    expect(pond.rules.formula).toBe("(4*A1 + 6*A2) / 10");

    const soma = suapGradingProposal(
      boletim([a({ method: "Soma Simples" }), a({ method: "Soma Simples", code: "T1" })]),
    )!;
    expect(soma.rules.formula).toBe("A1 + T1");

    const duas = suapGradingProposal(
      boletim([a({}), a({ stage: "Etapa 2", code: "A2" }), a({ stage: "Etapa 2", code: "A3" })]),
    )!;
    expect(duas.rules.formula).toBe("media((A1), (media(A2, A3)))");
    for (const p of [aritm, pond, soma, duas])
      expect(validateGrading(p.rules, p.items)).toEqual([]);
  });

  it("siglas repetidas ou estranhas viram chaves válidas e únicas", () => {
    const p = suapGradingProposal(
      boletim([a({ code: "A1" }), a({ stage: "Etapa 2", code: "A1" }), a({ code: "1ª" })]),
    )!;
    expect(p.items.map((i) => i.key)).toEqual(["A1", "A1_2", "A1_3", "NAF"]);
    expect(validateGrading(p.rules, p.items)).toEqual([]);
  });

  it("nota acima de 10 no boletim: escala de 0 a 100", () => {
    const p = suapGradingProposal(boletim([a({ score: 85 })]))!;
    expect(p.rules).toMatchObject({ scale: 100, passing: 6000 });
    expect(p.items[0]!.maxScore).toBe(10000);
  });

  it("descobre a regra do exame pelo boletim quando ele já tem média, NAF e média final", () => {
    const fa = [a({ score: 5 })];
    const media = { average: 5, finalExam: 7 };
    expect(suapGradingProposal(boletim(fa, { ...media, finalGrade: 6 }))!.rules.exam!.formula).toBe(
      "(media + exame) / 2",
    );
    expect(suapGradingProposal(boletim(fa, { ...media, finalGrade: 7 }))!.rules.exam!.formula).toBe(
      "exame",
    );
  });

  it("o motor calcula com a regra lida: quanto falta e situação", () => {
    const p = suapGradingProposal(boletim([a({}), a({ code: "A2" })]))!;
    const items = p.items.map((i) => ({ ...i, score: i.key === "A1" ? 910 : null }));
    const s = summarizeGrades(p.rules, items);
    expect(s.status).toBe("em_curso");
    expect(s.needed?.items[0]).toMatchObject({ key: "A2", needed: 290 });
  });
});
