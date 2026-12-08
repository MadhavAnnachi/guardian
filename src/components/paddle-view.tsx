"use client";

import type { ArmState } from "@/lib/protocol";

type Props = {
  angle: number;
  wallPosition: number;
  force: number;
  duty: number;
  armState: ArmState;
  onAngleChange: (angle: number) => void;
};

export function PaddleView({
  angle,
  wallPosition,
  force,
  duty,
  armState,
  onAngleChange,
}: Props) {
  const deg = (-angle * 180) / Math.PI;
  const wallDeg = (-wallPosition * 180) / Math.PI;
  const contact = force < -0.02;
  const stroke =
    armState === "ARMED"
      ? "#0f7a5f"
      : armState === "FADING"
        ? "#c47a12"
        : "#9b2c2c";

  return (
    <div className="relative overflow-hidden rounded-2xl border border-[color:var(--g-line)] bg-[color:var(--g-panel)]">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_20%_0%,rgba(15,122,95,0.12),transparent_45%),radial-gradient(circle_at_80%_100%,rgba(196,122,18,0.1),transparent_40%)]" />
      <div className="relative flex items-center justify-between px-5 pt-4">
        <div>
          <p className="font-mono text-[11px] tracking-[0.18em] text-[color:var(--g-mute)] uppercase">
            Haptic paddle
          </p>
          <p className="mt-1 text-sm text-[color:var(--g-ink)]">
            Drag to press the remote wall. Duty follows supervised authority.
          </p>
        </div>
        <div className="text-right font-mono text-xs text-[color:var(--g-mute)]">
          <div>θ {angle.toFixed(3)} rad</div>
          <div>F {force.toFixed(2)}</div>
          <div>duty {duty.toFixed(3)}</div>
        </div>
      </div>

      <svg
        viewBox="0 0 420 260"
        className="relative mt-2 h-[240px] w-full touch-none select-none"
        onPointerDown={(e) => {
          const svg = e.currentTarget;
          svg.setPointerCapture(e.pointerId);
          updateFromPointer(e, svg, onAngleChange);
        }}
        onPointerMove={(e) => {
          if (e.buttons === 0) return;
          updateFromPointer(e, e.currentTarget, onAngleChange);
        }}
      >
        <defs>
          <linearGradient id="deck" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#dfe7e2" />
            <stop offset="100%" stopColor="#c9d5cf" />
          </linearGradient>
        </defs>
        <rect x="24" y="30" width="372" height="200" rx="18" fill="url(#deck)" />
        <path
          d="M40 210 H380"
          stroke="#8fa198"
          strokeWidth="2"
          strokeDasharray="4 6"
        />

        {/* Wall */}
        <g transform={`translate(210 210) rotate(${wallDeg})`}>
          <rect
            x="118"
            y="-70"
            width="10"
            height="140"
            rx="3"
            fill={contact ? "#0f7a5f" : "#5f7268"}
            opacity={contact ? 1 : 0.55}
          />
          <text
            x="128"
            y="-78"
            fill="#3d5248"
            fontSize="11"
            fontFamily="var(--font-mono)"
          >
            wall
          </text>
        </g>

        {/* Paddle arm */}
        <g transform={`translate(210 210) rotate(${deg})`}>
          <line
            x1="0"
            y1="0"
            x2="150"
            y2="0"
            stroke={stroke}
            strokeWidth="10"
            strokeLinecap="round"
          />
          <circle cx="0" cy="0" r="14" fill="#1c2a24" />
          <circle cx="150" cy="0" r="16" fill="#f4f7f5" stroke={stroke} strokeWidth="4" />
        </g>

        {contact && (
          <text
            x="210"
            y="48"
            textAnchor="middle"
            fill="#0f7a5f"
            fontSize="12"
            fontFamily="var(--font-mono)"
          >
            CONTACT
          </text>
        )}
      </svg>
    </div>
  );
}

function updateFromPointer(
  e: React.PointerEvent<SVGSVGElement>,
  svg: SVGSVGElement,
  onAngleChange: (angle: number) => void,
) {
  const rect = svg.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;
  const cx = rect.width / 2;
  const cy = rect.height * 0.8;
  const dx = x - cx;
  const dy = cy - y;
  const angle = Math.atan2(dx, Math.max(12, dy));
  onAngleChange(Math.max(-0.15, Math.min(1.05, angle)));
}
