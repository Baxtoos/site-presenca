import { semestersResponseSchema } from "@presenca/contracts";
import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRightIcon, SemesterIcon } from "@/components/icons";
import { ButtonLink, PageHeader, SectionTitle } from "@/components/ui";
import { apiGet } from "@/lib/api-server";
import { formatDate, plural } from "@/lib/format";
import { CreateSemesterForm, MakeCurrentButton } from "./semester-forms";

export const metadata: Metadata = { title: "Semestres · Monitor de Presenças" };

export default async function SemestersPage() {
  const { semesters } = await apiGet("/v1/semesters", semestersResponseSchema);
  const current = semesters.find((s) => s.isCurrent) ?? null;
  const others = semesters
    .filter((s) => !s.isCurrent)
    .sort((a, b) => b.startsOn.localeCompare(a.startsOn) || b.label.localeCompare(a.label));

  return (
    <>
      <PageHeader
        icon={<SemesterIcon size={26} />}
        title="Semestres"
        description="O semestre atual alimenta o início, a barra lateral, Hoje e os lembretes. Os outros ficam guardados, com todas as matérias e presenças."
      >
        <div className="flex flex-wrap gap-2">
          <ButtonLink href="/importar" variant="secondary">
            Importar grade de um colega
          </ButtonLink>
          <ButtonLink href="/semestres/importar" variant="secondary">
            Importar planilha (.xlsx)
          </ButtonLink>
          <ButtonLink href="/semestres/suap" variant="secondary">
            Conectar ao SUAP
          </ButtonLink>
          <ButtonLink href="/compartilhar" variant="ghost">
            Seus códigos compartilhados
          </ButtonLink>
        </div>
      </PageHeader>

      {current ? (
        <section
          aria-labelledby="semestre-atual"
          className="card grid gap-4 border-accent/50 bg-accent-soft/40 p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="grid gap-1">
              <p className="text-xs font-semibold uppercase tracking-wide text-accent">
                Semestre atual
              </p>
              <h2 id="semestre-atual" className="text-2xl font-semibold tracking-tight">
                {current.label}
              </h2>
              <p className="text-sm text-muted">
                {formatDate(current.startsOn)} a {formatDate(current.endsOn)} ·{" "}
                {plural(current.subjectsCount, "matéria", "matérias")}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <ButtonLink href={`/semestres/${current.id}`}>Abrir semestre</ButtonLink>
            <ButtonLink href={`/semestres/${current.id}#configuracoes`} variant="secondary">
              Configurações
            </ButtonLink>
          </div>
        </section>
      ) : (
        <section aria-labelledby="sem-atual" className="card grid gap-2 p-5 sm:p-6">
          <h2 id="sem-atual" className="text-lg font-semibold tracking-tight">
            Nenhum semestre atual
          </h2>
          <p className="text-sm text-muted">
            {others.length > 0
              ? "Ative um dos semestres abaixo ou crie um novo. Enquanto não houver um semestre atual, Hoje e os lembretes ficam vazios."
              : "Crie seu primeiro semestre para começar a acompanhar faltas e notas."}
          </p>
        </section>
      )}

      {others.length > 0 ? (
        <section aria-labelledby="historico" className="grid gap-3">
          <SectionTitle id="historico">Semestres desativados</SectionTitle>
          <ul className="grid gap-3 sm:grid-cols-2">
            {others.map((s) => (
              <li key={s.id} className="card grid gap-3 p-4">
                <div className="grid gap-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <Link
                      href={`/semestres/${s.id}`}
                      className="text-lg font-semibold tracking-tight hover:underline"
                    >
                      {s.label}
                    </Link>
                    <span className="rounded-md bg-surface-2 px-1.5 py-0.5 text-xs font-medium text-muted">
                      Desativado
                    </span>
                  </p>
                  <p className="text-sm text-muted">
                    {formatDate(s.startsOn)} a {formatDate(s.endsOn)} ·{" "}
                    {plural(s.subjectsCount, "matéria", "matérias")}
                  </p>
                </div>
                <div className="flex flex-wrap items-start gap-2">
                  <ButtonLink
                    href={`/semestres/${s.id}`}
                    variant="ghost"
                    aria-label={`Entrar no semestre ${s.label}`}
                  >
                    Entrar no semestre
                    <ChevronRightIcon size={16} />
                  </ButtonLink>
                  <MakeCurrentButton semester={s} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="card grid gap-4 p-5 sm:p-6" aria-labelledby="novo">
        <SectionTitle id="novo">
          {semesters.length === 0 ? "Criar meu primeiro semestre" : "Novo semestre"}
        </SectionTitle>
        <CreateSemesterForm makeCurrentByDefault={!current} hasCurrent={Boolean(current)} />
      </section>
    </>
  );
}
