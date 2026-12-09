import { describe, expect, it } from "vitest";
import {
  ClosureInputError,
  evaluateSubjectClosure,
  type ClosureInput,
  type ClosureResult,
} from "./closure";
import { type SubjectRules } from "./rules";
import { summarize } from "./summary";

const classCount: SubjectRules = {
  mode: "class_count",
  totalClasses: 40,
  unitsPerClass: 2,
  minAttendanceBp: 7500,
};
const manual: SubjectRules = { mode: "manual", manualMaxUnits: 10, unitsPerClass: 2 };

const attendance = (rules: SubjectRules, absent: number) => {
  const s = summarize(rules, { unitsCounted: absent, unitsExcused: 0, unitsHeld: 60 });
  return { exceededBy: s.exceededBy, risk: s.risk };
};
const ok = attendance(classCount, 0);
const atLimit = attendance(classCount, 20);
const overLimit = attendance(classCount, 21);

const run = (input: Partial<ClosureInput> & { average: number | null }): ClosureResult =>
  evaluateSubjectClosure({ attendance: ok, scale: 10, ...input });

const pick = (r: ClosureResult) => [r.outcome, r.reason];

describe("evaluateSubjectClosure: fronteiras da média", () => {
  for (const scale of [10, 100] as const) {
    const k = scale / 10;
    it(`escala ${scale}: 3,99 reprova; 4,00 e 5,99 em recuperação; 6,00 e 10 aprovam`, () => {
      expect(pick(run({ scale, average: 399 * k }))).toEqual(["reprovado", "grade"]);
      expect(pick(run({ scale, average: 400 * k }))).toEqual(["recuperacao", null]);
      expect(pick(run({ scale, average: 500 * k }))).toEqual(["recuperacao", null]);
      expect(pick(run({ scale, average: 599 * k }))).toEqual(["recuperacao", null]);
      expect(pick(run({ scale, average: 600 * k }))).toEqual(["aprovado", null]);
      expect(pick(run({ scale, average: 1000 * k }))).toEqual(["aprovado", null]);
    });
  }

  it("escala 100 usa os cortes em centésimos de 0 a 100 (39,9 / 40,0 / 59,9 / 60,0)", () => {
    expect(run({ scale: 100, average: 3990 }).outcome).toBe("reprovado");
    expect(run({ scale: 100, average: 4000 }).outcome).toBe("recuperacao");
    expect(run({ scale: 100, average: 5990 }).outcome).toBe("recuperacao");
    expect(run({ scale: 100, average: 6000 })).toMatchObject({
      outcome: "aprovado",
      passing: 6000,
      minRecovery: 4000,
    });
  });
});

describe("evaluateSubjectClosure: frequência vem antes da média", () => {
  it("faltas exatamente no limite (75,00%) não reprovam; uma a mais reprova", () => {
    expect(atLimit).toEqual({ exceededBy: 0, risk: "limit" });
    expect(run({ attendance: atLimit, average: 700 }).outcome).toBe("aprovado");
    expect(overLimit.exceededBy).toBe(1);
    expect(pick(run({ attendance: overLimit, average: 700 }))).toEqual(["reprovado", "attendance"]);
  });

  it("média 9,0 com presença abaixo de 75% reprova por falta, nunca aprova", () => {
    expect(pick(run({ attendance: overLimit, average: 900 }))).toEqual(["reprovado", "attendance"]);
  });

  it("média 5,0 com presença abaixo de 75% reprova por falta, nunca vai para recuperação", () => {
    expect(pick(run({ attendance: overLimit, average: 500 }))).toEqual(["reprovado", "attendance"]);
  });

  it("falta e nota juntas: motivo 'both'; sem média, reprova só por falta", () => {
    expect(pick(run({ attendance: overLimit, average: 300 }))).toEqual(["reprovado", "both"]);
    expect(pick(run({ attendance: overLimit, average: null }))).toEqual([
      "reprovado",
      "attendance",
    ]);
  });

  it("nota de recuperação não salva quem reprovou por falta", () => {
    const r = run({ attendance: overLimit, average: 500, examScore: 1000 });
    expect(pick(r)).toEqual(["reprovado", "attendance"]);
  });

  it("contagem manual (sem total de aulas): dentro e fora do limite", () => {
    const inside = attendance(manual, 10);
    const outside = attendance(manual, 11);
    expect(run({ attendance: inside, average: 800 }).outcome).toBe("aprovado");
    expect(pick(run({ attendance: outside, average: 800 }))).toEqual(["reprovado", "attendance"]);
  });
});

describe("evaluateSubjectClosure: recuperação", () => {
  it("em recuperação diz quanto precisa no exame (fórmula padrão: (média + exame) / 2)", () => {
    expect(run({ average: 500 }).neededOnExam).toBe(700);
    expect(run({ average: 400 }).neededOnExam).toBe(800);
  });

  it("recuperação -> aprovado e recuperação -> reprovado depois da nota final", () => {
    const passed = run({ average: 500, examScore: 700 });
    expect(passed).toMatchObject({ outcome: "aprovado", finalScore: 600, examScore: 700 });
    const failed = run({ average: 500, examScore: 690 });
    expect(failed).toMatchObject({ outcome: "reprovado", reason: "grade", finalScore: 595 });
  });

  it("usa a regra de exame da matéria quando existe (mínimo, fórmula e nota final)", () => {
    const rules = {
      passing: 700,
      roundingStep: 1,
      exam: { minToTake: 300, formula: "exame", passing: 500 },
    };
    expect(run({ average: 299, rules }).outcome).toBe("reprovado");
    expect(run({ average: 300, rules })).toMatchObject({
      outcome: "recuperacao",
      neededOnExam: 500,
    });
    expect(run({ average: 650, rules, examScore: 500 }).outcome).toBe("aprovado");
    expect(run({ average: 650, rules, examScore: 499 }).outcome).toBe("reprovado");
    expect(run({ average: 700, rules }).outcome).toBe("aprovado");
  });

  it("exame que nem com nota máxima aprova: em recuperação, sem nota necessária", () => {
    const rules = {
      passing: 600,
      roundingStep: 1,
      exam: { minToTake: 400, formula: "media", passing: 600 },
    };
    expect(run({ average: 500, rules })).toMatchObject({
      outcome: "recuperacao",
      neededOnExam: null,
    });
  });
});

describe("evaluateSubjectClosure: entradas inválidas", () => {
  it("sem média (e sem reprovação por falta) não encerra", () => {
    expect(() => run({ average: null })).toThrow(ClosureInputError);
  });

  it("média ou exame fora da escala, NaN ou com casas além de centésimos são recusados", () => {
    expect(() => run({ average: 1001 })).toThrow(/entre 0 e 10/);
    expect(() => run({ average: -1 })).toThrow(ClosureInputError);
    expect(() => run({ average: Number.NaN })).toThrow(ClosureInputError);
    expect(() => run({ average: 500.5 })).toThrow(ClosureInputError);
    expect(() => run({ average: 500, examScore: 2000 })).toThrow(ClosureInputError);
    expect(() => run({ scale: 7 as 10, average: 500 })).toThrow(ClosureInputError);
  });
});
