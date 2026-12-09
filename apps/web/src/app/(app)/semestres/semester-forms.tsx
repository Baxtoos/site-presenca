"use client";

import { AcademicErrorCode, type Semester } from "@presenca/contracts";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Alert, Button, Field } from "@/components/ui";
import { api, ApiError } from "@/lib/api-client";
import { formText } from "@/lib/form";
import { addHolidays, missingHolidays } from "@/lib/holidays";

function suggestion() {
  const now = new Date();
  const year = now.getFullYear();
  const second = now.getMonth() >= 6;
  return second
    ? { label: `${year}.2`, startsOn: `${year}-08-03`, endsOn: `${year}-12-18` }
    : { label: `${year}.1`, startsOn: `${year}-02-02`, endsOn: `${year}-07-03` };
}

export function CreateSemesterForm({
  makeCurrentByDefault,
  hasCurrent = false,
}: {
  makeCurrentByDefault: boolean;
  hasCurrent?: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [fields, setFields] = useState<Record<string, string>>({});
  const s = suggestion();

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError(undefined);
    setFields({});
    try {
      const created = await api<Semester>("/v1/semesters", {
        method: "POST",
        body: {
          label: formText(form, "rotulo"),
          startsOn: formText(form, "inicio"),
          endsOn: formText(form, "fim"),
          isCurrent: form.get("atual") === "on",
        },
      });
      if (form.get("feriados") === "on") {
        await addHolidays(
          created.id,
          missingHolidays(created, []).filter((h) => !h.optional),
        ).catch(() => undefined);
      }
      router.push(`/semestres/${created.id}`);
      router.refresh();
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      setFields(e.fieldErrors);
      if (!e.problem.errors) setError(e.message);
      setPending(false);
    }
  }

  return (
    <form method="post" onSubmit={(e) => void onSubmit(e)} className="grid gap-4" noValidate>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Field
        id="rotulo"
        label="Nome"
        defaultValue={s.label}
        required
        error={fields.label}
        hint="Ex.: 2026.2"
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id="inicio"
          label="Início das aulas"
          type="date"
          defaultValue={s.startsOn}
          required
          error={fields.startsOn}
        />
        <Field
          id="fim"
          label="Fim das aulas"
          type="date"
          defaultValue={s.endsOn}
          required
          error={fields.endsOn}
        />
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          name="atual"
          defaultChecked={makeCurrentByDefault}
          className="mt-0.5 size-4 accent-accent"
        />
        <span>
          Este é o semestre que estou cursando agora
          {hasCurrent ? (
            <span className="block text-muted">
              O semestre atual anterior continuará salvo, porém desativado.
            </span>
          ) : null}
        </span>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          name="feriados"
          defaultChecked
          className="mt-0.5 size-4 accent-accent"
        />
        <span>
          Já adicionar os feriados nacionais do período
          <span className="block text-muted">
            Carnaval e Corpus Christi (pontos facultativos) você escolhe depois, na página do
            semestre.
          </span>
        </span>
      </label>
      <Button type="submit" loading={pending} className="sm:w-fit">
        Criar semestre
      </Button>
    </form>
  );
}

// Os formulários da página mudam o mesmo semestre: cada um usa a versão mais nova que já viu,
// sem esperar o router.refresh() do anterior terminar.
const seenVersion = new Map<string, number>();

function versionOf(semester: Pick<Semester, "id" | "version">) {
  return Math.max(semester.version, seenVersion.get(semester.id) ?? 0);
}

function usePatchSemester(semester: Pick<Semester, "id" | "version">) {
  return async (body: Record<string, unknown>) => {
    const updated = await api<Semester>(`/v1/semesters/${semester.id}`, {
      method: "PATCH",
      body,
      ifMatch: versionOf(semester),
    });
    seenVersion.set(semester.id, updated.version);
    return updated;
  };
}

function failure(e: unknown) {
  if (!(e instanceof ApiError)) return "Não foi possível concluir.";
  if (e.problem.status === 412)
    return "O semestre mudou em outra aba ou aparelho. Recarregue a página e tente de novo.";
  return e.message;
}

export function MakeCurrentButton({
  semester,
  label = "Tornar atual",
}: {
  semester: Pick<Semester, "id" | "version" | "label">;
  label?: string;
}) {
  const router = useRouter();
  const patch = usePatchSemester(semester);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <div className="grid gap-2">
      <Button
        variant="secondary"
        loading={pending}
        aria-label={`${label}: ${semester.label}`}
        onClick={() => {
          setPending(true);
          setError(undefined);
          patch({ isCurrent: true })
            .then(() => router.refresh())
            .catch((e: unknown) => setError(failure(e)))
            .finally(() => setPending(false));
        }}
      >
        {label}
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-fail">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function SemesterSettings({ semester }: { semester: Semester }) {
  const router = useRouter();
  const patch = usePatchSemester(semester);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body: Record<string, string> = {};
    const label = formText(form, "nome-semestre").trim();
    const startsOn = formText(form, "inicio-semestre");
    const endsOn = formText(form, "fim-semestre");
    if (label !== semester.label) body.label = label;
    if (startsOn !== semester.startsOn) body.startsOn = startsOn;
    if (endsOn !== semester.endsOn) body.endsOn = endsOn;
    setError(undefined);
    setFields({});
    setSaved(false);
    if (Object.keys(body).length === 0) {
      setSaved(true);
      return;
    }
    if (!label || label.length > 20) {
      setFields({ label: "Use de 1 a 20 caracteres." });
      return;
    }
    setPending(true);
    try {
      await patch(body);
      setSaved(true);
      router.refresh();
    } catch (e) {
      if (e instanceof ApiError && e.code === AcademicErrorCode.semesterLabelTaken) {
        setFields({ label: e.message });
      } else if (e instanceof ApiError && e.problem.errors) {
        setFields(e.fieldErrors);
        if (e.code === AcademicErrorCode.semesterDatesConflict) setError(e.message);
      } else {
        setError(failure(e));
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      method="post"
      onSubmit={(e) => void onSubmit(e)}
      className="grid gap-4"
      noValidate
      aria-label="Nome e período do semestre"
    >
      {error ? <Alert tone="error">{error}</Alert> : null}
      {saved ? <Alert tone="success">Alterações salvas.</Alert> : null}
      <Field
        id="nome-semestre"
        label="Nome do semestre"
        defaultValue={semester.label}
        maxLength={20}
        required
        error={fields.label}
        hint="Até 20 caracteres. Ex.: 2026.2"
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id="inicio-semestre"
          label="Início das aulas"
          type="date"
          defaultValue={semester.startsOn}
          required
          error={fields.startsOn}
        />
        <Field
          id="fim-semestre"
          label="Fim das aulas"
          type="date"
          defaultValue={semester.endsOn}
          required
          error={fields.endsOn}
        />
      </div>
      <Button type="submit" loading={pending} className="sm:w-fit">
        Salvar alterações
      </Button>
    </form>
  );
}

export function SemesterStatus({ semester }: { semester: Semester }) {
  const router = useRouter();
  const patch = usePatchSemester(semester);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  function change(body: Record<string, unknown>) {
    setPending(true);
    setError(undefined);
    patch(body)
      .then(() => router.refresh())
      .catch((e: unknown) => setError(failure(e)))
      .finally(() => setPending(false));
  }

  return (
    <div className="grid gap-3">
      {error ? <Alert tone="error">{error}</Alert> : null}
      {semester.isCurrent ? (
        <>
          <p className="text-sm text-muted">
            Este é o seu semestre atual: ele aparece no início, na barra lateral, em Hoje e nos
            lembretes. Ao desativar, as matérias e presenças continuam salvas, mas você deixa de
            receber lembretes e alertas dele.
          </p>
          <Button
            variant="secondary"
            loading={pending}
            className="sm:w-fit"
            onClick={() => change({ isCurrent: false })}
          >
            Desativar semestre
          </Button>
        </>
      ) : (
        <>
          <p className="text-sm text-muted">
            Este semestre está desativado. O semestre atual anterior continuará salvo, porém
            desativado.
          </p>
          <Button
            loading={pending}
            className="sm:w-fit"
            onClick={() => change({ isCurrent: true })}
          >
            Ativar como semestre atual
          </Button>
        </>
      )}
    </div>
  );
}

export function DeleteSemester({ semester }: { semester: Semester }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function remove() {
    setPending(true);
    setError(undefined);
    try {
      await api(`/v1/semesters/${semester.id}`, {
        method: "DELETE",
        ifMatch: versionOf(semester),
      });
      router.push("/semestres");
      router.refresh();
    } catch (e) {
      setError(failure(e));
      setPending(false);
    }
  }

  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted">
        Diferente de desativar, apagar remove o semestre e tudo o que está nele. Se só quer tirá-lo
        do caminho, use “Desativar semestre”.
      </p>
      {error ? <Alert tone="error">{error}</Alert> : null}
      {!confirmDelete ? (
        <Button variant="danger" className="sm:w-fit" onClick={() => setConfirmDelete(true)}>
          Apagar semestre
        </Button>
      ) : (
        <div
          className="grid gap-3 rounded-xl border border-fail/40 bg-fail-soft p-4 text-sm"
          role="alertdialog"
          aria-labelledby="confirma-apagar"
        >
          <p id="confirma-apagar">
            Apagar <strong>{semester.label}</strong> remove também as matérias, a grade e todos os
            registros de presença. Isso não pode ser desfeito.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="danger" loading={pending} onClick={() => void remove()}>
              Apagar de vez
            </Button>
            <Button variant="secondary" onClick={() => setConfirmDelete(false)}>
              Cancelar
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
