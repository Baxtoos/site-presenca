import type { SubjectGrading } from "@presenca/contracts";

type Official = NonNullable<SubjectGrading["official"]>;

export const suapScore = (v: number | null) => (v === null ? "–" : String(v).replace(".", ","));

const syncedOn = (iso: string) =>
  new Date(iso).toLocaleDateString("pt-BR", { day: "numeric", month: "numeric" });

export function OfficialGrades({ official }: { official: Official }) {
  const items: [string, string][] = [
    ...official.stages.map((s): [string, string] => [s.label, suapScore(s.score)]),
    ["Média", suapScore(official.average)],
    ["NAF", suapScore(official.finalExam)],
    ["Média final", official.concept ?? suapScore(official.finalGrade)],
  ];
  return (
    <section
      className="grid gap-2 rounded-lg border border-line bg-surface-2 p-3 text-sm"
      aria-labelledby="nota-suap"
      data-testid="nota-suap"
    >
      <h3
        id="nota-suap"
        className="flex flex-wrap items-baseline justify-between gap-2 font-semibold"
      >
        Nota oficial do SUAP
        <span className="text-xs font-normal text-muted">
          atualizada em {syncedOn(official.syncedAt)} pelo favorito do SUAP
        </span>
      </h3>
      <dl className="flex flex-wrap gap-x-5 gap-y-1">
        {items.map(([label, value]) => (
          <div key={label} className="flex items-baseline gap-1.5">
            <dt className="text-muted">{label}</dt>
            <dd className="font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {official.assessments.length > 0 ? (
        <ul className="grid gap-1 border-t border-line pt-2" aria-label="Avaliações no SUAP">
          {official.assessments.map((a, i) => (
            <li key={`${a.stage}-${a.code}-${i}`} className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-mono text-xs text-muted">{a.stage}</span>
              <span className="font-medium">{a.code}</span>
              {a.kind || a.description ? (
                <span className="text-muted">
                  {[a.kind, a.description !== a.code ? a.description : null]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              ) : null}
              {a.weight !== null ? (
                <span className="text-xs text-muted">peso {suapScore(a.weight)}</span>
              ) : null}
              <span className="ml-auto font-semibold tabular-nums">{suapScore(a.score)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {official.status ? <p className="text-xs text-muted">Situação: {official.status}</p> : null}
    </section>
  );
}
