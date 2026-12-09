import {
  GRADE_STATUS_LABEL,
  gradesOverviewSchema,
  semestersResponseSchema,
} from "@presenca/contracts";
import { formatGrade } from "@presenca/engine";
import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRightIcon, GradeIcon } from "@/components/icons";
import { ButtonLink, PageHeader } from "@/components/ui";
import { apiGet } from "@/lib/api-server";
import { suapScore } from "@/components/grades/official-grades";
import { GRADE_STATUS_STYLE } from "@/lib/grades";
import { ClosureBadge } from "@/components/subject-card";
import { closureSummary } from "@/lib/closure";
import { UrlSelect } from "@/components/calendar/url-select";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const metadata: Metadata = { title: "Notas · Monitor de Presenças" };

export default async function GradesPage({
  searchParams,
}: {
  searchParams: Promise<{ semestre?: string }>;
}) {
  const { semestre } = await searchParams;
  const { semesters } = await apiGet("/v1/semesters", semestersResponseSchema);
  const chosen = semestre && UUID.test(semestre) && semesters.some((s) => s.id === semestre);
  const overview = await apiGet(
    chosen ? `/v1/grades?semesterId=${semestre}` : "/v1/grades",
    gradesOverviewSchema,
  ).catch(() => null);
  const subjects = overview?.subjects ?? [];
  const current = semesters.find((s) => s.isCurrent);
  const options = [
    ...(current ? [{ value: "", label: `${current.label} (atual)` }] : []),
    ...semesters
      .filter((s) => !s.isCurrent)
      .sort((a, b) => b.startsOn.localeCompare(a.startsOn))
      .map((s) => ({ value: s.id, label: `${s.label} (desativado)` })),
  ];
  if (!current) options.unshift({ value: "", label: "Escolha um semestre" });

  return (
    <>
      <PageHeader
        icon={<GradeIcon size={26} />}
        title="Notas"
        description="A situação de cada matéria: média, nota garantida e quanto falta para passar. Toque numa matéria para lançar notas ou simular."
      />
      {semesters.length > 1 || (semesters.length === 1 && !current) ? (
        <div className="max-w-xs">
          <UrlSelect id="notas-semestre" label="Semestre" param="semestre" options={options} />
        </div>
      ) : null}
      {overview?.semester && !overview.semester.isCurrent ? (
        <p className="text-sm text-muted" role="status">
          Mostrando as notas de {overview.semester.label}, um semestre desativado.
        </p>
      ) : null}
      {!overview ? (
        <p className="card p-6 text-sm text-muted">
          Não foi possível carregar as notas agora. Recarregue a página em instantes.
        </p>
      ) : subjects.length === 0 ? (
        <section className="card grid gap-3 p-6 text-sm">
          <p className="text-muted">
            {overview.semester
              ? `Nenhuma matéria em ${overview.semester.label}.`
              : semesters.length > 0
                ? "Nenhum semestre ativo. Escolha um semestre acima ou ative um em Semestres."
                : "Cadastre o semestre e as matérias para acompanhar as notas."}
          </p>
          <ButtonLink href="/semestres" variant="secondary" className="w-fit">
            Ir para Semestres
          </ButtonLink>
        </section>
      ) : (
        <ul className="grid gap-3" aria-label="Matérias">
          {subjects.map((s) => {
            const summary = s.summary;
            return (
              <li key={s.subjectId}>
                <Link
                  href={`/materias/${s.subjectId}#notas`}
                  className="card grid gap-2 p-4 transition-colors hover:bg-surface-2 sm:p-5"
                  data-testid="nota-materia"
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="flex-1 font-semibold">{s.name}</span>
                    {s.closure ? (
                      <ClosureBadge closure={s.closure} />
                    ) : summary ? (
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${GRADE_STATUS_STYLE[summary.status]}`}
                      >
                        {GRADE_STATUS_LABEL[summary.status]}
                      </span>
                    ) : null}
                    <ChevronRightIcon size={18} className="text-muted" />
                  </span>
                  {s.closure ? (
                    <span className="text-sm">Encerrada. {closureSummary(s.closure)}</span>
                  ) : null}
                  {s.official ? (
                    <span className="text-sm text-muted" data-testid="nota-suap-resumo">
                      SUAP: média{" "}
                      <strong className="text-ink tabular-nums">
                        {s.official.concept ??
                          suapScore(s.official.finalGrade ?? s.official.average)}
                      </strong>
                      {s.official.status ? ` · ${s.official.status}` : ""}
                    </span>
                  ) : null}
                  {summary && s.passing !== null ? (
                    <span className="grid gap-1 text-sm text-muted">
                      <span>
                        {summary.final !== null ? "Média final" : "Nota garantida"}{" "}
                        <strong className="text-ink tabular-nums">
                          {formatGrade(summary.final ?? summary.guaranteed)}
                        </strong>
                        {summary.partial !== null ? (
                          <>
                            {" · média parcial "}
                            <strong className="text-ink tabular-nums">
                              {formatGrade(summary.partial)}
                            </strong>
                          </>
                        ) : null}
                        {` · passa com ${formatGrade(s.passing)} · ${s.scored} de ${s.total} notas lançadas`}
                      </span>
                      {summary.needed ? (
                        <span>
                          Para passar:{" "}
                          {summary.needed.items
                            .map((it) => `${formatGrade(it.needed)} na ${it.name}`)
                            .join(", ")}
                          .
                        </span>
                      ) : null}
                    </span>
                  ) : (
                    <span className="text-sm text-muted">
                      Regra de cálculo ainda não montada. Toque para montar (com a IA ou no editor).
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
