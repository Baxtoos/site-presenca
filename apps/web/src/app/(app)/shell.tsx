"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentType, ReactNode } from "react";
import {
  BellIcon,
  HomeIcon,
  SemesterIcon,
  ShareIcon,
  CalendarIcon,
  GradeIcon,
  TaskIcon,
  TodayIcon,
  UserIcon,
} from "@/components/icons";
import { ThemeSwitcher } from "@/components/theme-picker";
import { SUBJECT_COLOR_CLASS } from "@/lib/format";
import { LogoutButton } from "./home-client";

type NavItem = {
  href: string;
  label: string;
  icon: ComponentType<{ size?: number; className?: string }>;
  exact?: boolean;
};

const PRIMARY: NavItem[] = [
  { href: "/", label: "Início", icon: HomeIcon, exact: true },
  { href: "/hoje", label: "Hoje", icon: TodayIcon },
  { href: "/calendario", label: "Calendário", icon: CalendarIcon },
  { href: "/tarefas", label: "Tarefas", icon: TaskIcon },
  { href: "/notas", label: "Notas", icon: GradeIcon },
  { href: "/semestres", label: "Semestres", icon: SemesterIcon },
];
const SECONDARY: NavItem[] = [
  { href: "/compartilhar", label: "Compartilhar", icon: ShareIcon },
  { href: "/conta", label: "Conta", icon: UserIcon },
];

function useActive() {
  const pathname = usePathname();
  const matches = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  return (href: string, exact = false) => (exact ? pathname === href : matches(href));
}

export type SidebarSubject = { id: string; name: string; color: string | null };

export function Sidebar({
  firstName,
  unread,
  semesterLabel,
  subjects,
}: {
  firstName: string;
  unread: number;
  semesterLabel: string | null;
  subjects: SidebarSubject[];
}) {
  const isActive = useActive();
  const item = (it: NavItem, extra?: ReactNode) => {
    const active = isActive(it.href, it.exact);
    const Icon = it.icon;
    return (
      <li key={it.href}>
        <Link
          href={it.href}
          aria-current={active ? "page" : undefined}
          className={`flex min-h-8 items-center gap-2.5 rounded-md px-2 text-sm transition-colors ${
            active ? "bg-hover font-medium text-ink" : "text-muted hover:bg-hover hover:text-ink"
          }`}
        >
          <Icon size={18} className="shrink-0" />
          <span className="flex-1 truncate">{it.label}</span>
          {extra}
        </Link>
      </li>
    );
  };

  return (
    <aside className="sticky top-0 hidden h-dvh flex-col gap-4 overflow-y-auto border-r border-line bg-sidebar px-2.5 py-3 lg:flex">
      <Link
        href="/"
        className="flex items-center gap-2.5 rounded-md px-2 py-1.5 transition-colors hover:bg-hover"
      >
        <span className="grid min-w-0 leading-tight">
          <span className="truncate text-sm font-semibold">Presenças</span>
          <span className="truncate text-xs text-muted">de {firstName}</span>
        </span>
      </Link>

      <nav aria-label="Principal" className="grid gap-4">
        <ul className="grid gap-px">{PRIMARY.map((it) => item(it))}</ul>
        <ul className="grid gap-px">
          {item(
            { href: "/avisos", label: "Avisos", icon: BellIcon },
            unread > 0 ? (
              <span className="rounded-full bg-fail px-1.5 text-[11px] font-semibold leading-[18px] text-white">
                {unread > 9 ? "9+" : unread}
              </span>
            ) : null,
          )}
          {SECONDARY.map((it) => item(it))}
        </ul>
      </nav>

      {semesterLabel ? (
        <section aria-labelledby="sidebar-materias" className="grid gap-1">
          <div className="flex items-center justify-between gap-2 px-2">
            <p
              id="sidebar-materias"
              className="truncate text-xs font-medium text-muted"
              title={`Matérias de ${semesterLabel}`}
            >
              {semesterLabel}
            </p>
            <Link
              href="/semestres"
              aria-label={`Trocar de semestre (atual: ${semesterLabel})`}
              className="shrink-0 rounded px-1 text-xs font-medium text-accent hover:underline"
            >
              Trocar
            </Link>
          </div>
          {subjects.length > 0 ? (
            <ul className="grid gap-px">
              {subjects.map((s) => {
                const active = isActive(`/materias/${s.id}`);
                return (
                  <li key={s.id}>
                    <Link
                      href={`/materias/${s.id}`}
                      aria-current={active ? "page" : undefined}
                      data-sidebar-subject
                      className={`flex min-h-8 items-center gap-2.5 rounded-md px-2 text-sm transition-colors ${
                        active
                          ? "bg-hover font-medium text-ink"
                          : "text-muted hover:bg-hover hover:text-ink"
                      }`}
                    >
                      <span
                        className={`size-2.5 shrink-0 rounded-[3px] ${s.color ? SUBJECT_COLOR_CLASS[s.color] : "bg-line-strong"}`}
                        aria-hidden
                      />
                      <span className="truncate">{s.name}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="px-2 text-xs text-muted">Nenhuma matéria ainda.</p>
          )}
        </section>
      ) : (
        <section aria-label="Semestre" className="grid gap-1 px-2 text-xs text-muted">
          <p>Nenhum semestre atual.</p>
          <Link href="/semestres" className="font-medium text-accent hover:underline">
            Escolher semestre
          </Link>
        </section>
      )}

      <div className="mt-auto grid gap-2 border-t border-line pt-3">
        <ThemeSwitcher className="px-2" />
        <div className="px-1 [&_button]:w-full [&_button]:justify-start">
          <LogoutButton variant="ghost" />
        </div>
      </div>
    </aside>
  );
}

export function MobileTabBar() {
  const isActive = useActive();
  const tabs = PRIMARY.filter((t) => t.href !== "/semestres");
  return (
    <nav
      aria-label="Principal"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-paper/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden"
    >
      <ul className="mx-auto grid max-w-md grid-cols-5">
        {tabs.map((t) => {
          const active = isActive(t.href, t.exact);
          const Icon = t.icon;
          return (
            <li key={t.href}>
              <Link
                href={t.href}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                  active ? "text-accent" : "text-muted hover:text-ink"
                }`}
              >
                <Icon size={22} />
                {t.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
