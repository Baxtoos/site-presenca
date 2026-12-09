"use client";

import { type ClosurePreview, closurePreviewSchema, type Subject } from "@presenca/contracts";
import {
  ClosureInputError,
  type ClosureResult as EngineResult,
  evaluateSubjectClosure,
  formatGrade,
  parseGrade,
} from "@presenca/engine";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { FlagIcon, TrophyIcon } from "@/components/icons";
import { Alert, Button, INPUT_CLASS } from "@/components/ui";
import { api, ApiError } from "@/lib/api-client";
import { CELEBRATE_KEY, CLOSURE_LABEL, CLOSURE_STYLE, closureReasonText } from "@/lib/closure";
import { Celebration, prefersReducedMotion } from "./celebration";

function markCelebration(subjectId: string) {
  try {
    sessionStorage.setItem(CELEBRATE_KEY(subjectId), "1");
  } catch {}
}

function takeCelebration(subjectId: string): boolean {
  try {
    const key = CELEBRATE_KEY(subjectId);
    const on = sessionStorage.getItem(key) === "1";
    sessionStorage.removeItem(key);
    return on;
  } catch {
    return false;
  }
}

const pct = (v: number | null) => (v === null ? "—" : `${v.toLocaleString("pt-BR")}%`);

function predict(
  p: ClosurePreview,
  average: number | null,
  examScore: number | null,
): EngineResult | null {
  try {
    return evaluateSubjectClosure({
      attendance: { exceededBy: p.attendance.exceededBy, risk: p.attendance.risk },
      scale: p.grading.scale,
      average,
      examScore,
      rules: p.grading.rules,
    });
  } catch (e) {
    if (e instanceof ClosureInputError) return null;
    throw e;
  }
}

function OutcomeBadge({ outcome }: { outcome: EngineResult["outcome"] }) {
  return (
    <span
      className={`inline-flex rounded-full px-2.5 py-0.5 text-sm font-semibold ${CLOSURE_STYLE[outcome].badge}`}
    >
      {CLOSURE_LABEL[outcome]}
    </span>
  );
}

/** Seção "Encerrar matéria" de uma matéria em andamento, com o diálogo de confirmação. */
export function CloseSubjectSection({ subject }: { subject: Subject }) {
  const [open, setOpen] = useState(false);
  const triggerId = useId();
  return (
    <section className="grid gap-3 card p-5 sm:p-6" aria-labelledby="encerrar">
      <h2 id="encerrar" className="flex items-center gap-2 text-lg font-semibold tracking-tight">
        <FlagIcon size={18} />
        Encerrar matéria
      </h2>
      <p className="text-sm text-muted">
        Terminou o semestre desta matéria? Encerre para ver o resultado final (aprovado, em
        recuperação ou reprovado). As aulas dela saem de Hoje e os lembretes param. Dá para reabrir
        depois.
      </p>
      <Button
        id={triggerId}
        type="button"
        variant="secondary"
        className="w-fit"
        onClick={() => setOpen(true)}
      >
        Encerrar matéria
      </Button>
      {open ? (
        <ClosureDialog
          subject={subject}
          onClose={() => {
            setOpen(false);
            document.getElementById(triggerId)?.focus();
          }}
        />
      ) : null}
    </section>
  );
}

function ClosureDialog({ subject, onClose }: { subject: Subject; onClose: () => void }) {
  const router = useRouter();
  const titleId = useId();
  const descId = useId();
  const box = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<ClosurePreview | null>(null);
  const [loadError, setLoadError] = useState<string>();
  const [averageText, setAverageText] = useState("");
  const [examText, setExamText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let alive = true;
    api<unknown>(`/v1/subjects/${subject.id}/closure`)
      .then((raw) => {
        const p = closurePreviewSchema.parse(raw);
        if (!alive) return;
        setPreview(p);
        const start =
          p.grading.source === "manual" ? (p.grading.average ?? p.grading.suapSuggestion) : null;
        if (start !== null) setAverageText(formatGrade(start));
      })
      .catch(
        (e) =>
          alive && setLoadError(e instanceof ApiError ? e.message : "Não foi possível carregar."),
      );
    return () => {
      alive = false;
    };
  }, [subject.id]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const focusables = () =>
      [...el.querySelectorAll<HTMLElement>("button, input, a[href]")].filter(
        (n) => !n.hasAttribute("disabled"),
      );
    (focusables()[0] ?? el).focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
      if (e.key === "Tab") {
        const list = focusables();
        if (list.length === 0) return;
        const first = list[0]!;
        const last = list[list.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    el.addEventListener("keydown", onKey);
    return () => el.removeEventListener("keydown", onKey);
  }, [onClose, preview]);

  const manual = preview?.grading.source === "manual";
  const typedAverage = averageText.trim() === "" ? null : parseGrade(averageText);
  const average = manual ? typedAverage : (preview?.grading.average ?? null);
  const typedExam = examText.trim() === "" ? null : parseGrade(examText);
  const examScore = typedExam ?? preview?.grading.examScore ?? null;
  const badAverage =
    manual && averageText.trim() !== "" && (typedAverage === null || typedAverage > 1000);
  const result = preview && !badAverage ? predict(preview, average, examScore) : null;
  const withoutExam = preview && !badAverage ? predict(preview, average, null) : null;

  async function confirm() {
    if (!preview || !result) return;
    setSaving(true);
    setError(undefined);
    try {
      const body: Record<string, unknown> = {};
      if (manual) body.average = typedAverage;
      if (typedExam !== null) body.examScore = typedExam;
      const done = await api<Subject>(`/v1/subjects/${subject.id}/close`, {
        method: "POST",
        ifMatch: preview.version,
        body,
      });
      if (done.closure?.outcome === "aprovado") markCelebration(subject.id);
      onClose();
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Não foi possível encerrar.");
      setSaving(false);
    }
  }

  const scaleMax = preview?.grading.scale === 100 ? "100" : "10";
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4" role="presentation">
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
        className="grid max-h-[90vh] w-full max-w-lg gap-4 overflow-y-auto rounded-xl border border-line bg-surface p-5 shadow-lg sm:p-6"
        data-testid="dialogo-encerrar"
      >
        <h2 id={titleId} className="text-lg font-semibold tracking-tight">
          Encerrar {subject.name}
        </h2>
        <p id={descId} className="text-sm text-muted">
          Confira o resumo antes de encerrar. A frequência vem primeiro: faltas acima do limite
          reprovam, seja qual for a média.
        </p>
        {loadError ? <Alert tone="error">{loadError}</Alert> : null}
        {!preview && !loadError ? <p className="text-sm text-muted">Calculando…</p> : null}
        {preview ? (
          <>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div className="grid gap-0.5">
                <dt className="text-xs text-muted">Presença</dt>
                <dd className="text-lg font-semibold tabular-nums">
                  {pct(preview.attendance.presencePct)}
                </dd>
                <dd className="text-xs text-muted">
                  {preview.attendance.absentUnits} de {preview.attendance.maxAbsenceUnits} faltas
                </dd>
              </div>
              {!manual ? (
                <div className="grid gap-0.5">
                  <dt className="text-xs text-muted">Média calculada</dt>
                  <dd className="text-lg font-semibold tabular-nums">
                    {preview.grading.average === null ? "—" : formatGrade(preview.grading.average)}
                    <span className="text-sm font-normal text-muted"> de {scaleMax}</span>
                  </dd>
                </div>
              ) : null}
            </dl>

            {manual ? (
              <label className="grid gap-1 text-sm">
                <span className="font-medium">Média final (0 a 10)</span>
                <input
                  className={`${INPUT_CLASS} w-32`}
                  inputMode="decimal"
                  value={averageText}
                  onChange={(e) => setAverageText(e.target.value)}
                  aria-invalid={badAverage || undefined}
                  aria-describedby="media-ajuda"
                />
                <span id="media-ajuda" className="text-xs text-muted">
                  {preview.grading.suapSuggestion !== null
                    ? "Preenchida com a média do boletim do SUAP. Confira antes de encerrar."
                    : "Esta matéria não tem avaliações cadastradas: informe a média final do boletim."}
                </span>
                {badAverage ? (
                  <span className="text-xs text-fail">Use um número de 0 a 10, como 7,5.</span>
                ) : null}
              </label>
            ) : null}

            {preview.grading.missing.length > 0 ? (
              <Alert>
                {preview.grading.missing.length === 1 ? "A avaliação " : "As avaliações "}
                <strong>{preview.grading.missing.map((m) => m.name).join(", ")}</strong>{" "}
                {preview.grading.missing.length === 1
                  ? "está sem nota e conta"
                  : "estão sem nota e contam"}{" "}
                como 0 na média acima. Se a nota já saiu, cancele e lance antes de encerrar.
              </Alert>
            ) : null}

            {withoutExam?.outcome === "recuperacao" ? (
              <label className="grid gap-1 text-sm">
                <span className="font-medium">Nota da recuperação (opcional)</span>
                <input
                  className={`${INPUT_CLASS} w-32`}
                  inputMode="decimal"
                  value={examText}
                  onChange={(e) => setExamText(e.target.value)}
                />
                <span className="text-xs text-muted">
                  Se a recuperação já aconteceu, informe a nota para concluir de vez.
                </span>
              </label>
            ) : null}

            <div
              className={`grid gap-1 rounded-lg border px-4 py-3 text-sm ${result ? CLOSURE_STYLE[result.outcome].box : "border-line bg-surface-2"}`}
              data-testid="resultado-previsto"
              aria-live="polite"
            >
              <span className="text-xs text-muted">Resultado previsto</span>
              {result ? (
                <>
                  <OutcomeBadge outcome={result.outcome} />
                  <span>
                    {result.outcome === "reprovado"
                      ? closureReasonText(result)
                      : result.outcome === "recuperacao"
                        ? result.neededOnExam === null
                          ? "Precisa da recuperação."
                          : `Precisa de ${formatGrade(result.neededOnExam)} na recuperação.`
                        : `Média final ${result.finalScore === null ? "—" : formatGrade(result.finalScore)}.`}
                  </span>
                </>
              ) : (
                <span>Informe a média final para ver o resultado.</span>
              )}
            </div>
          </>
        ) : null}
        {error ? <Alert tone="error">{error}</Alert> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="button" loading={saving} disabled={!result} onClick={() => void confirm()}>
            Encerrar matéria
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Resultado de uma matéria encerrada: faixa colorida, recuperação, reabrir e a comemoração. */
export function ClosureResult({ subject }: { subject: Subject }) {
  const router = useRouter();
  const closure = subject.closure!;
  const [run, setRun] = useState(0);
  const [examText, setExamText] = useState("");
  const [busy, setBusy] = useState<"exam" | "reopen" | null>(null);
  const [error, setError] = useState<string>();
  const [reduced, setReduced] = useState(false);
  const style = CLOSURE_STYLE[closure.outcome];

  useEffect(() => setReduced(prefersReducedMotion()), []);

  useEffect(() => {
    if (closure.outcome === "aprovado" && takeCelebration(subject.id)) setRun((n) => n + 1);
  }, [closure.outcome, closure.closedAt, subject.id]);

  const celebrateAgain = useCallback(() => setRun((n) => n + 1), []);

  async function concludeRecovery() {
    const examScore = parseGrade(examText);
    if (examScore === null || examScore > closure.scale * 100) {
      setError(`Use um número de 0 a ${closure.scale}, como 7,5.`);
      return;
    }
    setBusy("exam");
    setError(undefined);
    try {
      const done = await api<Subject>(`/v1/subjects/${subject.id}/close`, {
        method: "POST",
        ifMatch: subject.version,
        body: { examScore },
      });
      if (done.closure?.outcome === "aprovado") markCelebration(subject.id);
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Não foi possível salvar.");
    } finally {
      setBusy(null);
    }
  }

  async function reopen() {
    setBusy("reopen");
    setError(undefined);
    try {
      await api(`/v1/subjects/${subject.id}/reopen`, { method: "POST", ifMatch: subject.version });
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Não foi possível reabrir.");
      setBusy(null);
    }
  }

  const presence = subject.summary.projectedPresencePct ?? subject.summary.presenceSoFarPct;
  const grade = closure.finalScore === null ? null : formatGrade(closure.finalScore);
  const scale = closure.scale === 100 ? "100" : "10";
  return (
    <section
      className={`grid gap-3 rounded-xl border p-5 sm:p-6 ${style.box}`}
      aria-labelledby="resultado-final"
      data-testid="resultado-final"
      data-outcome={closure.outcome}
    >
      <Celebration runId={run} />
      <div className="flex items-start gap-3">
        {closure.outcome === "aprovado" ? (
          <span
            className={`grid size-11 shrink-0 place-items-center rounded-full bg-surface ${style.text} ${run > 0 ? "animate-seal-pop" : ""}`}
            aria-hidden
          >
            <TrophyIcon size={24} />
          </span>
        ) : null}
        <div className="grid gap-1" aria-live="polite">
          <h2 id="resultado-final" className={`text-lg font-semibold tracking-tight ${style.text}`}>
            {closure.outcome === "aprovado"
              ? "Aprovado! Parabéns."
              : CLOSURE_LABEL[closure.outcome]}
          </h2>
          <p className="text-sm">
            {closure.outcome === "aprovado"
              ? `Você concluiu ${subject.name} com média final ${grade ?? "—"} de ${scale} e presença de ${pct(presence)}.`
              : closure.outcome === "recuperacao"
                ? `Média ${grade ?? "—"} de ${scale}. ${closure.neededOnExam === null ? "Você precisa da recuperação." : `Na recuperação, você precisa de ${formatGrade(closure.neededOnExam)}.`}`
                : `${closureReasonText(closure)} ${grade ? `Média final ${grade} de ${scale}.` : ""} Presença: ${pct(presence)}.`}
          </p>
          {closure.examScore !== null ? (
            <p className="text-xs text-muted">
              Nota da recuperação: {formatGrade(closure.examScore)}.
            </p>
          ) : null}
        </div>
      </div>

      {closure.outcome === "recuperacao" ? (
        <div className="grid gap-2 rounded-lg bg-surface p-3 text-sm">
          <label htmlFor="nota-recuperacao" className="font-medium">
            Lançar nota da recuperação
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              id="nota-recuperacao"
              className={`${INPUT_CLASS} w-28`}
              inputMode="decimal"
              placeholder={`0 a ${scale}`}
              value={examText}
              onChange={(e) => setExamText(e.target.value)}
            />
            <Button type="button" loading={busy === "exam"} onClick={() => void concludeRecovery()}>
              Concluir matéria
            </Button>
          </div>
        </div>
      ) : null}

      {error ? <Alert tone="error">{error}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          loading={busy === "reopen"}
          onClick={() => void reopen()}
        >
          Reabrir matéria
        </Button>
        {closure.outcome === "aprovado" && !reduced ? (
          <Button type="button" variant="ghost" onClick={celebrateAgain}>
            Celebrar novamente
          </Button>
        ) : null}
      </div>
    </section>
  );
}
