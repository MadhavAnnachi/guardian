"use client";

import { useMemo } from "react";
import { compareReplay } from "@/lib/compare";

type Props = {
  tFadeMs: number;
  tOffMs: number;
  wallPosition: number;
};

export function PolicyCompare({ tFadeMs, tOffMs, wallPosition }: Props) {
  const points = useMemo(
    () => compareReplay({ tFadeMs, tOffMs, wallPosition }),
    [tFadeMs, tOffMs, wallPosition],
  );
  const paths = useMemo(() => build(points), [points]);

  return (
    <div className="rounded-2xl border border-[color:var(--g-line)] bg-[color:var(--g-panel)] p-4">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-[11px] tracking-[0.18em] text-[color:var(--g-mute)] uppercase">
            Policy comparison
          </p>
          <p className="mt-1 text-sm text-[color:var(--g-ink)]">
            Same motion, 120 ms delay, dropout at 2.2 s. Held-last is simulation only.
          </p>
        </div>
        <div className="flex flex-wrap gap-3 font-mono text-[11px] text-[color:var(--g-mute)]">
          <Key color="#9b2c2c" label="held-last" />
          <Key color="#0f7a5f" label="guardian" />
          <Key color="#1c2a24" label="local render" />
        </div>
      </div>
      <svg viewBox="0 0 640 140" className="h-[140px] w-full" role="img" aria-label="Policy comparison of held-last, guardian, and local render">
        <rect x="0" y="0" width="640" height="140" fill="#eef3f0" rx="12" />
        <path d={paths.held} fill="none" stroke="#9b2c2c" strokeWidth="2" />
        <path d={paths.guardian} fill="none" stroke="#0f7a5f" strokeWidth="2.25" />
        <path d={paths.local} fill="none" stroke="#1c2a24" strokeWidth="2" strokeDasharray="5 4" />
      </svg>
    </div>
  );
}

function Key({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="inline-block size-2 rounded-full" style={{ background: color }} />
      {label}
    </span>
  );
}

function build(
  points: { tMs: number; held: number; guardian: number; local: number }[],
) {
  if (points.length < 2) return { held: "", guardian: "", local: "" };
  const t0 = points[0]!.tMs;
  const t1 = points[points.length - 1]!.tMs;
  const span = Math.max(1, t1 - t0);
  const line = (pick: (point: (typeof points)[number]) => number) =>
    points
      .map((point, index) => {
        const x = 12 + ((point.tMs - t0) / span) * 616;
        const y = 118 - ((pick(point) + 1) / 2) * 96;
        return `${index === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`;
      })
      .join(" ");
  return {
    held: line((point) => point.held),
    guardian: line((point) => point.guardian),
    local: line((point) => point.local),
  };
}
