"use client";

import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { LogoTile } from "./Logo";

const COLORS = ["#c6f432", "#f3efe6", "#8b5cf6", "#2fd47a", "#e2b05c", "#ff5d5d"];

export function WelcomeEffect({ username }: { username: string }) {
  const [show, setShow] = useState(false);
  const [reduced, setReduced] = useState(false);

  const pieces = useMemo(
    () =>
      Array.from({ length: 72 }, (_, i) => ({
        left: (i * 37) % 100,
        delay: ((i * 13) % 900) / 1000,
        duration: 2.6 + ((i * 7) % 14) / 10,
        size: 6 + (i % 4) * 3,
        color: COLORS[i % COLORS.length],
        round: i % 3 === 0,
        drift: ((i * 29) % 120) - 60,
      })),
    [],
  );

  useEffect(() => {
    const today = new Date();
    const key = `unipred-welcome-2027-${today.getFullYear()}-${today.getMonth() + 1}-${today.getDate()}`;
    try {
      if (localStorage.getItem(key) || sessionStorage.getItem(key)) return;
      localStorage.setItem(key, "1");
      sessionStorage.setItem(key, "1");
    } catch {
      // Storage can be unavailable in some webviews; still show once this mount.
    }
    const isReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const showTimer = window.setTimeout(() => {
      setReduced(isReduced);
      setShow(true);
    }, 0);
    const hideTimer = window.setTimeout(() => setShow(false), isReduced ? 2600 : 5200);
    return () => {
      window.clearTimeout(showTimer);
      window.clearTimeout(hideTimer);
    };
  }, []);

  if (!show) return null;

  return (
    <div className="pointer-events-none fixed inset-0 z-[90] overflow-hidden" role="status" aria-label={`Welcome to UniPred, ${username}. Happy 2027.`}>
      <style>{`
        @keyframes unipred-confetti-fall {
          0% { transform: translate3d(0,-8vh,0) rotate(0deg); opacity: 0; }
          10% { opacity: 1; }
          100% { transform: translate3d(var(--drift),108vh,0) rotate(720deg); opacity: .9; }
        }
        @keyframes unipred-welcome-drop {
          0% { transform: translateY(-46vh) scale(.7) rotate(-8deg); opacity: 0; }
          55% { transform: translateY(2vh) scale(1.04) rotate(3deg); opacity: 1; }
          72% { transform: translateY(-1vh) scale(.98) rotate(-1deg); }
          100% { transform: translateY(0) scale(1) rotate(0deg); opacity: 1; }
        }
        @keyframes unipred-welcome-fade {
          0%, 82% { opacity: 1; }
          100% { opacity: 0; }
        }
      `}</style>

      {!reduced &&
        pieces.map((p, i) => (
          <span
            key={i}
            aria-hidden
            style={{
              left: `${p.left}%`,
              width: p.size,
              height: p.round ? p.size : p.size * 0.45,
              background: p.color,
              borderRadius: p.round ? "999px" : "2px",
              animation: `unipred-confetti-fall ${p.duration}s ${p.delay}s cubic-bezier(.2,.7,.4,1) both`,
              ["--drift" as string]: `${p.drift}px`,
            }}
            className="absolute top-0 shadow-sm"
          />
        ))}

      <div
        className="absolute inset-x-0 top-[9dvh] flex flex-col items-center px-6 text-center"
        style={reduced ? undefined : { animation: "unipred-welcome-fade 5.2s ease both" }}
      >
        <div style={reduced ? undefined : { animation: "unipred-welcome-drop .95s cubic-bezier(.2,1.4,.4,1) both" }} className="relative">
          <div aria-hidden className="absolute -top-[9dvh] left-1/2 h-[9dvh] w-px -translate-x-1/2 bg-gradient-to-b from-transparent via-cream/50 to-cream/80" />
          <LogoTile className="size-28 rounded-[2rem] shadow-[0_24px_70px_rgb(198_244_50/0.28)] ring-1 ring-brand/40 sm:size-36" />
          <div className="absolute -right-8 -top-5 rotate-12 rounded-full bg-[#8b5cf6] px-3 py-1 text-sm font-black tracking-wide text-white shadow-lg">
            2027
          </div>
        </div>
        <p className="mt-5 text-3xl font-black tracking-tight text-cream drop-shadow sm:text-4xl">
          Welcome to <span className="text-brand">UniPred</span>
        </p>
        <p className="mt-1 text-sm font-semibold text-cream/85">Happy 2027, {username}. What do you believe happens?</p>
        <button
          type="button"
          onClick={() => setShow(false)}
          aria-label="Dismiss welcome effect"
          className="pointer-events-auto mt-4 inline-flex items-center gap-1 rounded-full border border-line bg-card/90 px-3 py-1.5 text-xs font-bold text-cream shadow-lg backdrop-blur transition hover:border-brand/60"
        >
          <X className="size-3.5" /> Dismiss
        </button>
      </div>
    </div>
  );
}
