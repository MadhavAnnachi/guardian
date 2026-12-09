"use client";

import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { PaddleView } from "@/components/paddle-view";
import { PolicyCompare } from "@/components/policy-compare";
import { TelemetryPlot } from "@/components/telemetry-plot";
import type {
  ActuatorPolicy,
  FaultScenario,
  RuntimeSnapshot,
} from "@/lib/protocol";

const SCENARIOS: { id: FaultScenario; label: string; blurb: string }[] = [
  {
    id: "healthy",
    label: "Healthy",
    blurb: "Fresh contact packets, full authority",
  },
  {
    id: "fixed_delay",
    label: "300 ms delay",
    blurb: "Arrivals look fine; information is old",
  },
  {
    id: "dropout",
    label: "Dropout",
    blurb: "Packets stop → fade → latched disarm",
  },
  {
    id: "stale_reconnect",
    label: "Stale session",
    blurb: "Old session IDs rejected after reconnect",
  },
  {
    id: "controller_death",
    label: "Controller death",
    blurb: "No new decisions; supervisor holds zero",
  },
];

const EMPTY: RuntimeSnapshot = {
  bootId: 0,
  revision: 0,
  running: false,
  config: {
    tFadeMs: 80,
    tOffMs: 250,
    periodMs: 4,
    dutyLimit: 0.85,
    slewLimit: 0.08,
    wallStiffness: 18,
    wallDamping: 0.35,
    wallPosition: 0.35,
    networkDelayMs: 0,
  },
  scenario: "healthy",
  policy: "guardian",
  sample: {
    tMs: 0,
    sessionId: 1,
    sequence: 0,
    paddleAngle: 0,
    contactForce: 0,
    requestedDuty: 0,
    appliedDuty: 0,
    authority: 0,
    armState: "DISARMED",
    fault: "NONE",
    arrivalAgeMs: 0,
    infoAgeMs: 0,
    loopLatenessMs: 0,
    scenario: "healthy",
  },
  history: [],
  stats: {
    sampleCount: 0,
    commandRateHz: 0,
    medianLatenessMs: 0,
    p99LatenessMs: 0,
    maxLatenessMs: 0,
    missCount: 0,
    faultToZeroMs: null,
  },
  events: [],
  canRearm: false,
  piLink: {
    enabled: false,
    port: 47470,
    active: false,
    peer: null,
    sessionId: 0,
    packets: 0,
    responses: 0,
    rateHz: 0,
    lastAgeMs: null,
    rearmToken: 0,
    disarmToken: 0,
    fades: 0,
    disarms: 0,
    staleRequests: 0,
    maxInfoAgeMs: 0,
    supervisorDown: false,
    error: null,
  },
};

export function GuardianDashboard() {
  const [snap, setSnap] = useState<RuntimeSnapshot>(EMPTY);
  const [message, setMessage] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const revision = useRef(0);
  const bootId = useRef(0);
  const angleTimer = useRef<number | null>(null);
  const pendingAngle = useRef<number | null>(null);

  function applySnapshot(next: RuntimeSnapshot) {
    if (next.bootId !== bootId.current) {
      bootId.current = next.bootId;
      revision.current = next.revision;
      setSnap(next);
      return;
    }
    if (next.revision < revision.current) return;
    revision.current = next.revision;
    setSnap(next);
  }

  useEffect(() => {
    const es = new EventSource("/api/telemetry");
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (ev) => {
      try {
        applySnapshot(JSON.parse(ev.data) as RuntimeSnapshot);
      } catch {
        /* ignore malformed frames */
      }
    };
    return () => es.close();
  }, []);

  async function post(body: Record<string, unknown>) {
    const res = await fetch("/api/control", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      reason?: string;
      error?: string;
      snapshot?: RuntimeSnapshot;
    };
    if (!res.ok) {
      setMessage(data.error ?? data.reason ?? "Request failed");
      return;
    }
    if (data.reason) setMessage(data.reason);
    if (data.snapshot) applySnapshot(data.snapshot);
  }

  function queueAngle(angle: number) {
    pendingAngle.current = angle;
    if (angleTimer.current != null) return;
    angleTimer.current = window.setTimeout(() => {
      angleTimer.current = null;
      const next = pendingAngle.current;
      if (next != null) void post({ action: "paddle", angle: next });
    }, 40);
  }

  const sample = snap.sample;
  const pi = snap.piLink;
  const armColor =
    sample.armState === "ARMED"
      ? "bg-emerald-700 text-white"
      : sample.armState === "FADING"
        ? "bg-amber-600 text-white"
        : "bg-rose-800 text-white";

  return (
    <div className="guardian-shell min-h-full">
      <header className="relative overflow-hidden border-b border-[color:var(--g-line)]">
        <div className="absolute inset-0 bg-[linear-gradient(135deg,rgba(15,122,95,0.16),transparent_42%),linear-gradient(0deg,#f3f6f4,rgba(243,246,244,0.65)),url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2240%22 height=%2240%22><path d=%22M0 39.5h40M39.5 0v40%22 stroke=%22%23cfd8d2%22 stroke-width=%220.6%22/></svg>')] bg-[length:auto,auto,40px_40px]" />
        <div className="relative mx-auto flex max-w-6xl flex-col gap-8 px-5 py-10 md:flex-row md:items-end md:justify-between md:px-8 md:py-14">
          <div className="max-w-2xl">
            <p className="font-mono text-[11px] tracking-[0.22em] text-[color:var(--g-mute)] uppercase">
              QNX Global Hackathon · Robotics & Medical
            </p>
            <h1 className="font-display mt-3 text-5xl leading-[0.95] tracking-tight text-[color:var(--g-ink)] md:text-7xl">
              Guardian
            </h1>
            <p className="mt-4 max-w-xl text-base leading-relaxed text-[color:var(--g-body)] md:text-lg">
              Host-side actuator supervision lab: prove fade, disarm, and
              explicit re-arm before the Raspberry Pi loop lands.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge className={armColor}>{sample.armState}</Badge>
            <Badge variant="outline" className="font-mono">
              {connected ? "telemetry live" : "connecting…"}
            </Badge>
            <Badge variant="secondary" className="font-mono">
              session {sample.sessionId}
            </Badge>
            <Badge
              variant={pi.enabled && pi.active ? "default" : "outline"}
              className="font-mono"
            >
              {pi.enabled ? (pi.active ? "Raspberry Pi live" : "waiting for Pi") : "host mock"}
            </Badge>
          </div>
        </div>
      </header>

      <main className="mx-auto grid max-w-6xl gap-6 px-5 py-8 md:px-8 lg:grid-cols-[1.35fr_0.95fr]">
        <section className="space-y-6">
          <PaddleView
            angle={sample.paddleAngle}
            wallPosition={snap.config.wallPosition}
            force={sample.contactForce}
            duty={sample.appliedDuty}
            armState={sample.armState}
            onAngleChange={queueAngle}
          />
          <TelemetryPlot history={snap.history} />
          <PolicyCompare
            tFadeMs={snap.config.tFadeMs}
            tOffMs={snap.config.tOffMs}
            wallPosition={snap.config.wallPosition}
          />
        </section>

        <aside className="space-y-6">
          <div className="rounded-2xl border border-[color:var(--g-line)] bg-[color:var(--g-panel)] p-5">
            <div className="flex items-center justify-between gap-3">
              <p className="font-mono text-[11px] tracking-[0.18em] text-[color:var(--g-mute)] uppercase">
                Raspberry Pi link · UDP {pi.port}
              </p>
              <Button
                size="sm"
                variant={pi.enabled ? "outline" : "default"}
                onClick={() => void post({ action: "pilink", enabled: !pi.enabled })}
              >
                {pi.enabled ? "Use host mock" : "Use Raspberry Pi"}
              </Button>
            </div>
            {pi.enabled ? (
              <dl className="mt-4 grid grid-cols-2 gap-3 font-mono text-sm">
                <Stat label="peer" value={pi.peer ?? "—"} />
                <Stat
                  label="rate"
                  value={pi.active ? `${pi.rateHz.toFixed(0)} Hz` : "silent"}
                />
                <Stat label="Pi session" value={`${pi.sessionId || "—"}`} />
                <Stat
                  label="last packet"
                  value={pi.lastAgeMs == null ? "—" : `${fmt(pi.lastAgeMs)} ms`}
                />
                <Stat label="fades / disarms" value={`${pi.fades} / ${pi.disarms}`} />
                <Stat label="max info age" value={`${fmt(pi.maxInfoAgeMs)} ms`} />
              </dl>
            ) : (
              <p className="mt-3 text-sm text-[color:var(--g-mute)]">
                Off: the host mock runs the loop. On: <code className="font-mono">guardian_rt --lab</code>{" "}
                on the Pi drives this simulator and the Pi supervisor&apos;s
                decisions show here.
              </p>
            )}
            {pi.supervisorDown && (
              <p className="mt-3 text-sm text-rose-800">
                guardian_rt cannot reach guardian_supervisor.
              </p>
            )}
          </div>

          <div className="rounded-2xl border border-[color:var(--g-line)] bg-[color:var(--g-panel)] p-5">
            <p className="font-mono text-[11px] tracking-[0.18em] text-[color:var(--g-mute)] uppercase">
              Fault presets
            </p>
            <div className="mt-4 grid gap-2">
              {SCENARIOS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => void post({ action: "scenario", scenario: s.id })}
                  className={`rounded-xl border px-3 py-3 text-left transition ${
                    snap.scenario === s.id
                      ? "border-emerald-700/40 bg-emerald-700/10"
                      : "border-[color:var(--g-line)] hover:bg-black/3"
                  }`}
                >
                  <div className="font-medium text-[color:var(--g-ink)]">
                    {s.label}
                  </div>
                  <div className="mt-0.5 text-xs text-[color:var(--g-mute)]">
                    {s.blurb}
                  </div>
                </button>
              ))}
            </div>
            <p className="mt-4 font-mono text-[11px] tracking-[0.18em] text-[color:var(--g-mute)] uppercase">
              Force policy
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {(
                [
                  ["guardian", "Guardian"],
                  ["local", "Local render"],
                ] as [ActuatorPolicy, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => void post({ action: "policy", policy: id })}
                  className={`rounded-xl border px-3 py-2 text-sm ${
                    snap.policy === id
                      ? "border-emerald-700/40 bg-emerald-700/10"
                      : "border-[color:var(--g-line)] hover:bg-black/3"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                onClick={() => void post({ action: "rearm" })}
                disabled={!snap.canRearm}
              >
                Explicit re-arm
              </Button>
              <Button
                variant="outline"
                onClick={() => void post({ action: "disarm" })}
              >
                Disarm
              </Button>
              <Button
                variant="secondary"
                onClick={() => void post({ action: "reset" })}
              >
                Reset
              </Button>
              <a
                href="/api/export"
                className="inline-flex h-8 items-center rounded-lg border border-[color:var(--g-line)] bg-background px-2.5 text-sm font-medium hover:bg-muted"
              >
                Export CSV
              </a>
            </div>
            {message && (
              <p className="mt-3 font-mono text-xs text-[color:var(--g-body)]">
                {message}
              </p>
            )}
            {!snap.canRearm && sample.armState === "DISARMED" && (
              <p className="mt-3 text-sm text-[color:var(--g-mute)]">
                Re-arm unlocks when contact data is fresh and requested duty is
                near neutral — back the paddle off the wall.
              </p>
            )}
          </div>

          <div className="rounded-2xl border border-[color:var(--g-line)] bg-[color:var(--g-panel)] p-5">
            <p className="font-mono text-[11px] tracking-[0.18em] text-[color:var(--g-mute)] uppercase">
              Timing & authority
            </p>
            <dl className="mt-4 grid grid-cols-2 gap-3 font-mono text-sm">
              <Stat label="info age" value={`${fmt(sample.infoAgeMs)} ms`} />
              <Stat
                label="arrival age"
                value={`${fmt(sample.arrivalAgeMs)} ms`}
              />
              <Stat label="authority" value={sample.authority.toFixed(2)} />
              <Stat label="fault" value={sample.fault} />
              <Stat
                label="loop rate"
                value={`${snap.stats.commandRateHz.toFixed(0)} Hz`}
              />
              <Stat
                label="p99 lateness"
                value={`${snap.stats.p99LatenessMs.toFixed(2)} ms`}
              />
              <Stat label="deadline misses" value={`${snap.stats.missCount}`} />
              <Stat
                label="fault→zero"
                value={
                  snap.stats.faultToZeroMs == null
                    ? "—"
                    : `${snap.stats.faultToZeroMs.toFixed(0)} ms`
                }
              />
            </dl>

            <div className="mt-5 space-y-4">
              <label className="block text-sm text-[color:var(--g-body)]">
                Wall position
                <Slider
                  className="mt-2"
                  value={[snap.config.wallPosition]}
                  min={0.1}
                  max={0.9}
                  step={0.01}
                  onValueChange={(v) => {
                    const wallPosition = Array.isArray(v) ? v[0]! : v;
                    void post({ action: "wall", wallPosition });
                  }}
                />
              </label>
              <label className="block text-sm text-[color:var(--g-body)]">
                Fade threshold T_fade ({snap.config.tFadeMs} ms)
                <Slider
                  className="mt-2"
                  value={[snap.config.tFadeMs]}
                  min={20}
                  max={200}
                  step={5}
                  onValueChange={(v) => {
                    const tFadeMs = Array.isArray(v) ? v[0]! : v;
                    void post({
                      action: "config",
                      config: { tFadeMs },
                    });
                  }}
                />
              </label>
              <label className="block text-sm text-[color:var(--g-body)]">
                Cutoff T_off ({snap.config.tOffMs} ms)
                <Slider
                  className="mt-2"
                  value={[snap.config.tOffMs]}
                  min={100}
                  max={600}
                  step={10}
                  onValueChange={(v) => {
                    const tOffMs = Array.isArray(v) ? v[0]! : v;
                    void post({
                      action: "config",
                      config: { tOffMs },
                    });
                  }}
                />
              </label>
            </div>
          </div>

          <div className="rounded-2xl border border-[color:var(--g-line)] bg-[color:var(--g-panel)] p-5">
            <p className="font-mono text-[11px] tracking-[0.18em] text-[color:var(--g-mute)] uppercase">
              Event log
            </p>
            <ul className="mt-3 max-h-48 space-y-2 overflow-auto font-mono text-[11px] leading-relaxed text-[color:var(--g-body)]">
              {snap.events.length === 0 && <li>No events yet.</li>}
              {snap.events.map((event) => (
                <li key={event}>{event}</li>
              ))}
            </ul>
          </div>
        </aside>
      </main>

      <footer className="mx-auto max-w-6xl px-5 pb-10 text-sm text-[color:var(--g-mute)] md:px-8">
        Host mock of <code className="font-mono">guardian_rt</code> +{" "}
        <code className="font-mono">guardian_supervisor</code>, or the real
        QNX processes on the Raspberry Pi over UDP. The Pico encoder and motor
        come next.
      </footer>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-[#eef3f0] px-3 py-2">
      <dt className="text-[10px] tracking-[0.14em] text-[color:var(--g-mute)] uppercase">
        {label}
      </dt>
      <dd className="mt-1 text-[color:var(--g-ink)]">{value}</dd>
    </div>
  );
}

function fmt(ms: number): string {
  if (!Number.isFinite(ms) || ms > 99999) return "∞";
  return ms.toFixed(0);
}
