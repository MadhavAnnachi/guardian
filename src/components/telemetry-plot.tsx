"use client";

import { useMemo } from "react";
import type { TelemetrySample } from "@/lib/protocol";

type Props = {
  history: TelemetrySample[];
};

export function TelemetryPlot({ history }: Props) {
  const paths = useMemo(() => buildPaths(history), [history]);
  const ages = useMemo(() => buildAges(history), [history]);

  return (
    <div className="rounded-2xl border border-[color:var(--g-line)] bg-[color:var(--g-panel)] p-4">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-[11px] tracking-[0.18em] text-[color:var(--g-mute)] uppercase">
            Fault-response plot
          </p>
          <p className="mt-1 text-sm text-[color:var(--g-ink)]">
            Angle, applied duty, and authority over the last few seconds.
          </p>
        </div>
        <div className="flex flex-wrap gap-3 font-mono text-[11px] text-[color:var(--g-mute)]">
          <Legend color="#1c2a24" label="angle" />
          <Legend color="#0f7a5f" label="duty" />
          <Legend color="#c47a12" label="authority" />
        </div>
      </div>
      <svg viewBox="0 0 640 180" className="h-[180px] w-full">
        <rect
          x="0"
          y="0"
          width="640"
          height="180"
          fill="#eef3f0"
          rx="12"
        />
        {[30, 60, 90, 120, 150].map((y) => (
          <line
            key={y}
            x1="12"
            x2="628"
            y1={y}
            y2={y}
            stroke="#d5ded8"
            strokeWidth="1"
          />
        ))}
        <path d={paths.angle} fill="none" stroke="#1c2a24" strokeWidth="2" />
        <path d={paths.duty} fill="none" stroke="#0f7a5f" strokeWidth="2.25" />
        <path
          d={paths.authority}
          fill="none"
          stroke="#c47a12"
          strokeWidth="2"
          strokeDasharray="5 4"
        />
      </svg>
      <div className="mt-4 mb-2 flex flex-wrap items-end justify-between gap-3">
        <p className="text-sm text-[color:var(--g-ink)]">
          Information age against arrival age. A delayed link can still look fresh.
        </p>
        <div className="flex gap-3 font-mono text-[11px] text-[color:var(--g-mute)]">
          <Legend color="#9b2c2c" label="info age" />
          <Legend color="#5f7268" label="arrival age" />
        </div>
      </div>
      <svg viewBox="0 0 640 110" className="h-[110px] w-full">
        <rect x="0" y="0" width="640" height="110" fill="#eef3f0" rx="12" />
        <path d={ages.info} fill="none" stroke="#9b2c2c" strokeWidth="2" />
        <path d={ages.arrival} fill="none" stroke="#5f7268" strokeWidth="2" />
      </svg>
    </div>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        className="inline-block size-2 rounded-full"
        style={{ background: color }}
      />
      {label}
    </span>
  );
}

function buildPaths(history: TelemetrySample[]) {
  if (history.length < 2) {
    return { angle: "", duty: "", authority: "" };
  }
  const slice = history.slice(-240);
  const t0 = slice[0]!.tMs;
  const t1 = slice[slice.length - 1]!.tMs;
  const span = Math.max(1, t1 - t0);

  const toX = (t: number) => 12 + ((t - t0) / span) * 616;
  const toY = (v: number, min: number, max: number) => {
    const n = (v - min) / (max - min || 1);
    return 168 - n * 144;
  };

  const line = (
    pick: (s: TelemetrySample) => number,
    min: number,
    max: number,
  ) =>
    slice
      .map((s, i) => {
        const x = toX(s.tMs);
        const y = toY(pick(s), min, max);
        return `${i === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`;
      })
      .join(" ");

  return {
    angle: line((s) => s.paddleAngle, -0.2, 1.1),
    duty: line((s) => s.appliedDuty, -1, 1),
    authority: line((s) => s.authority, 0, 1),
  };
}

function buildAges(history: TelemetrySample[]) {
  if (history.length < 2) return { info: "", arrival: "" };
  const slice = history.slice(-240);
  const t0 = slice[0]!.tMs;
  const t1 = slice[slice.length - 1]!.tMs;
  const span = Math.max(1, t1 - t0);
  const maxAge = Math.max(
    200,
    ...slice.map((sample) =>
      Math.min(800, Math.max(sample.infoAgeMs, sample.arrivalAgeMs)),
    ),
  );
  const line = (pick: (sample: TelemetrySample) => number) =>
    slice
      .map((sample, index) => {
        const x = 12 + ((sample.tMs - t0) / span) * 616;
        const y = 98 - (Math.min(pick(sample), maxAge) / maxAge) * 80;
        return `${index === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`;
      })
      .join(" ");
  return {
    info: line((sample) => sample.infoAgeMs),
    arrival: line((sample) => sample.arrivalAgeMs),
  };
}
