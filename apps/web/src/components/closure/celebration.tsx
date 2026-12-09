"use client";

import { useEffect, useRef, useState } from "react";

const COLORS = ["--color-accent", "--color-ok", "--color-warn", "--color-chart-2", "--color-crit"];
const DURATION_MS = 3600;
const COUNT = 150;

interface Piece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rotation: number;
  spin: number;
  color: string;
  round: boolean;
}

export function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/**
 * Chuva de confete em canvas por cima da página: não recebe cliques, fica fora da árvore de
 * acessibilidade e não roda com "reduzir movimento" ligado. Some sozinha e limpa tudo ao sair.
 */
export function Celebration({ runId, onDone }: { runId: number; onDone?: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [active, setActive] = useState(false);

  useEffect(() => {
    if (runId === 0 || prefersReducedMotion()) return;
    setActive(true);
  }, [runId]);

  useEffect(() => {
    if (!active) return;
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const style = getComputedStyle(document.documentElement);
    const palette = COLORS.map((c) => style.getPropertyValue(c).trim()).filter(Boolean);
    let width = 0;
    let height = 0;
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      el.width = width * dpr;
      el.height = height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener("resize", resize);

    const pieces: Piece[] = Array.from({ length: COUNT }, () => ({
      x: width / 2 + (Math.random() - 0.5) * width * 0.6,
      y: -20 - Math.random() * height * 0.4,
      vx: (Math.random() - 0.5) * 3,
      vy: 1.5 + Math.random() * 3,
      size: 5 + Math.random() * 6,
      rotation: Math.random() * Math.PI,
      spin: (Math.random() - 0.5) * 0.25,
      color: palette[Math.floor(Math.random() * palette.length)] ?? "#0b6bcb",
      round: Math.random() < 0.3,
    }));

    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const elapsed = now - start;
      ctx.clearRect(0, 0, width, height);
      ctx.globalAlpha =
        elapsed > DURATION_MS - 800 ? Math.max(0, (DURATION_MS - elapsed) / 800) : 1;
      for (const p of pieces) {
        p.vy += 0.05;
        p.vx *= 0.99;
        p.x += p.vx + Math.sin((elapsed / 400) * p.spin * 10) * 0.6;
        p.y += p.vy;
        p.rotation += p.spin;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        ctx.fillStyle = p.color;
        if (p.round) {
          ctx.beginPath();
          ctx.arc(0, 0, p.size / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
        }
        ctx.restore();
      }
      if (elapsed < DURATION_MS) frame = requestAnimationFrame(tick);
      else {
        setActive(false);
        onDone?.();
      }
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
    };
  }, [active, onDone]);

  if (!active) return null;
  return (
    <canvas
      ref={canvas}
      aria-hidden="true"
      data-testid="confete"
      className="pointer-events-none fixed inset-0 z-50 h-full w-full"
    />
  );
}
