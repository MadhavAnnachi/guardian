import { clamp, springDamperForce } from "@/lib/physics";
import {
  DEFAULT_CONFIG,
  authorityFromAge,
  type ActuatorPolicy,
  type FaultScenario,
  type GuardianConfig,
  type RuntimeSnapshot,
  type TelemetrySample,
  type TimingStats,
} from "@/lib/protocol";
import { RemoteSimulator } from "@/lib/remote-sim";
import {
  adoptSession,
  createSupervisorState,
  supervise,
  tryRearm,
  type SupervisorState,
} from "@/lib/supervisor";

const HISTORY_LIMIT = 900;
const EVENT_LIMIT = 40;
const LATE_WINDOW = 400;

type GlobalGuardian = {
  runtime?: GuardianRuntime;
  version?: number;
  nextBootId?: number;
};

const RUNTIME_VERSION = 7;
/** Node on Windows will not honor a 4 ms timer. The QNX target stays 250 Hz. */
const HOST_TIMER_FLOOR_MS = 16;

function globals(): GlobalGuardian {
  return globalThis as typeof globalThis & GlobalGuardian;
}

export class GuardianRuntime {
  private readonly bootId: number;
  private config: GuardianConfig = { ...DEFAULT_CONFIG };
  private remote = new RemoteSimulator(this.config);
  private supervisor: SupervisorState = createSupervisorState();
  private running = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private sessionId = 1;
  private sequence = 0;
  private startMs = 0;
  private paddleAngle = 0;
  private scenario: FaultScenario = "healthy";
  private policy: ActuatorPolicy = "guardian";
  private revision = 0;
  private prevAngle: number | null = null;
  private prevAngleAtMs = 0;
  private controllerAlive = true;
  private history: TelemetrySample[] = [];
  private lateness: number[] = [];
  private missCount = 0;
  private events: string[] = [];
  private lastSample: TelemetrySample;
  private lastRequestedDuty = 0;
  private lastInfoAgeMs = Number.POSITIVE_INFINITY;
  private lastHadPacket = false;
  private expectedTickMs = 0;
  private faultInjectedAtMs: number | null = null;

  constructor() {
    const g = globals();
    g.nextBootId = (g.nextBootId ?? 0) + 1;
    this.bootId = g.nextBootId;
    this.lastSample = this.emptySample(0);
  }

  static get(): GuardianRuntime {
    const g = globals();
    if (!g.runtime) g.runtime = new GuardianRuntime();
    return g.runtime;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.startMs = performance.now();
    this.expectedTickMs = this.startMs;
    this.pushEvent("runtime started (host mock of QNX control loop)");
    // Prime one tick so re-arm is available immediately at neutral pose.
    this.tick();
    this.armTimer();
  }

  private hostIntervalMs(): number {
    return Math.max(this.config.periodMs, HOST_TIMER_FLOOR_MS);
  }

  private armTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), this.hostIntervalMs());
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.running = false;
    this.pushEvent("runtime stopped");
  }

  reset(): void {
    this.stop();
    this.config = { ...DEFAULT_CONFIG };
    this.remote = new RemoteSimulator(this.config);
    this.supervisor = createSupervisorState();
    this.sessionId = 1;
    this.sequence = 0;
    this.paddleAngle = 0;
    this.scenario = "healthy";
    this.policy = "guardian";
    this.controllerAlive = true;
    this.history = [];
    this.lateness = [];
    this.missCount = 0;
    this.events = [];
    this.lastRequestedDuty = 0;
    this.lastInfoAgeMs = Number.POSITIVE_INFINITY;
    this.lastHadPacket = false;
    this.faultInjectedAtMs = null;
    this.prevAngle = null;
    this.prevAngleAtMs = 0;
    this.lastSample = this.emptySample(0);
    this.pushEvent("runtime reset — disarmed");
    this.start();
  }

  setPaddleAngle(angle: number): void {
    this.paddleAngle = clamp(angle, -0.2, 1.2);
    this.bump();
  }

  setWallPosition(position: number): void {
    this.config.wallPosition = clamp(position, 0.05, 1.0);
    this.remote.updateConfig(this.config);
    this.bump();
  }

  updateThresholds(partial: Partial<GuardianConfig>): void {
    this.config = { ...this.config, ...partial };
    this.remote.updateConfig(this.config);
    if (this.running && this.timer) this.armTimer();
    this.bump();
  }

  setScenario(scenario: FaultScenario): void {
    this.scenario = scenario;
    this.faultInjectedAtMs = performance.now();
    this.remote.setDelayMs(0);
    this.remote.setDropPackets(false);
    this.remote.setStaleReconnect(false);
    this.controllerAlive = true;

    switch (scenario) {
      case "healthy":
        this.pushEvent("scenario: healthy link");
        break;
      case "fixed_delay":
        this.remote.setDelayMs(300);
        this.config.networkDelayMs = 300;
        this.pushEvent("scenario: fixed 300 ms delay (info-age ≠ arrival-age)");
        break;
      case "dropout":
        this.remote.setDropPackets(true);
        this.pushEvent("scenario: network dropout — expect fade then disarm");
        break;
      case "stale_reconnect":
        this.remote.setStaleReconnect(true, Math.max(0, this.sessionId - 1));
        this.pushEvent(
          "scenario: stale reconnect — old session packets must be rejected",
        );
        break;
      case "controller_death":
        this.controllerAlive = false;
        this.pushEvent(
          "scenario: controller death — supervisor must not renew old duty",
        );
        break;
    }
    this.bump();
  }

  rearm(): { ok: boolean; reason: string } {
    const ok = tryRearm(
      this.supervisor,
      this.lastRequestedDuty,
      this.lastHadPacket,
      this.lastInfoAgeMs,
      this.config,
    );
    if (ok) {
      if (this.supervisor.lastAcceptedSession !== 0) {
        this.sessionId += 1;
      }
      this.sequence = 0;
      adoptSession(this.supervisor, this.sessionId);
      this.remote.setStaleReconnect(false);
      this.remote.setDropPackets(false);
      this.remote.setDelayMs(this.scenario === "fixed_delay" ? 300 : 0);
      this.controllerAlive = true;
      if (this.scenario !== "healthy" && this.scenario !== "fixed_delay") {
        this.scenario = "healthy";
      }
      this.supervisor.lastArmState = "ARMED";
      this.supervisor.lastFault = "NONE";
      this.supervisor.lastAuthority = 1;
      this.lastSample = {
        ...this.lastSample,
        sessionId: this.sessionId,
        armState: "ARMED",
        fault: "NONE",
        authority: 1,
        scenario: this.scenario,
      };
      this.pushEvent(`explicit re-arm accepted (session ${this.sessionId})`);
      this.bump();
      return { ok: true, reason: "armed" };
    }
    this.pushEvent(
      "re-arm rejected — need fresh data and near-neutral requested duty",
    );
    this.bump();
    return {
      ok: false,
      reason: "Need fresh contact data and |duty| < 0.05 before re-arm",
    };
  }

  setPolicy(policy: ActuatorPolicy): void {
    this.policy = policy;
    this.pushEvent(
      policy === "local"
        ? "policy: local contact render while remote samples are slow"
        : "policy: guardian freshness attenuation",
    );
    this.bump();
  }

  disarm(): void {
    this.supervisor.armedLatch = false;
    this.supervisor.lastFault = "MANUAL_DISARM";
    this.pushEvent("manual disarm");
    this.bump();
  }

  snapshot(): RuntimeSnapshot {
    return {
      bootId: this.bootId,
      revision: this.revision,
      running: this.running,
      config: { ...this.config },
      scenario: this.scenario,
      policy: this.policy,
      sample: this.lastSample,
      history: this.history.slice(-240),
      stats: this.computeStats(),
      events: [...this.events],
      canRearm: this.canRearm(),
    };
  }

  exportCsv(): string {
    const header = [
      "t_ms",
      "session",
      "sequence",
      "paddle_angle",
      "contact_force",
      "requested_duty",
      "applied_duty",
      "authority",
      "arm_state",
      "fault",
      "arrival_age_ms",
      "info_age_ms",
      "loop_lateness_ms",
      "scenario",
    ].join(",");
    const rows = this.history.map((s) =>
      [
        s.tMs.toFixed(3),
        s.sessionId,
        s.sequence,
        s.paddleAngle.toFixed(6),
        s.contactForce.toFixed(6),
        s.requestedDuty.toFixed(6),
        s.appliedDuty.toFixed(6),
        s.authority.toFixed(6),
        s.armState,
        s.fault,
        s.arrivalAgeMs.toFixed(3),
        s.infoAgeMs.toFixed(3),
        s.loopLatenessMs.toFixed(3),
        s.scenario,
      ].join(","),
    );
    return [header, ...rows].join("\n");
  }

  private bump(): void {
    this.revision += 1;
  }

  private canRearm(): boolean {
    return (
      !this.supervisor.armedLatch &&
      this.lastHadPacket &&
      this.lastInfoAgeMs <= this.config.tFadeMs &&
      Math.abs(this.lastRequestedDuty) < 0.05
    );
  }

  private tick(): void {
    const now = performance.now();
    const budget = this.hostIntervalMs();
    const lateness = now - this.expectedTickMs;
    // Rebase every callback. A timer that runs slower than 4 ms must not
    // integrate into an ever-climbing miss count. A miss is a real stall.
    if (lateness > budget * 2) this.missCount += 1;
    this.expectedTickMs = now + budget;
    this.lateness.push(Math.max(0, lateness));
    if (this.lateness.length > LATE_WINDOW) this.lateness.shift();

    let packet = null as ReturnType<RemoteSimulator["poll"]>;
    let requestedDuty = 0;

    if (this.controllerAlive) {
      this.sequence += 1;
      const request = {
        sessionId: this.sessionId,
        sequence: this.sequence,
        generatedAtMs: now,
        paddleAngle: this.paddleAngle,
      };
      this.remote.ingest(request, now);
      packet = this.remote.poll(now);
      if (packet) {
        // Map contact force → signed duty request (host mock of guardian_rt).
        requestedDuty = clamp(packet.contactForce / 8, -1, 1);
      } else {
        requestedDuty = this.lastRequestedDuty;
      }
    } else {
      // Controller dead: no new requests; supervisor still ticks.
      packet = this.remote.poll(now);
      requestedDuty = this.lastRequestedDuty;
    }

    this.lastInfoAgeMs = packet
      ? Math.max(0, now - packet.echoGeneratedAtMs)
      : this.supervisor.lastPacketAtMs === 0
        ? Number.POSITIVE_INFINITY
        : Math.max(0, now - this.supervisor.lastPacketAtMs);

    let commandSession = packet?.sessionId ?? this.sessionId;
    let commandSequence = packet?.sequence ?? this.sequence;
    let echoAtMs = packet?.echoGeneratedAtMs ?? now;
    let fresh = packet !== null;

    if (
      this.policy === "local" &&
      packet &&
      packet.sessionId === this.sessionId &&
      this.controllerAlive &&
      Number.isFinite(this.lastInfoAgeMs) &&
      this.lastInfoAgeMs > this.config.tFadeMs
    ) {
      const modelAuthority = authorityFromAge(
        this.lastInfoAgeMs,
        this.config.tFadeMs,
        this.config.tOffMs,
      );
      requestedDuty = clamp(
        this.localContactDuty(now) * modelAuthority,
        -1,
        1,
      );
      commandSession = this.sessionId;
      commandSequence = this.sequence;
      echoAtMs = now;
      fresh = modelAuthority > 0;
    }

    this.lastRequestedDuty = requestedDuty;
    this.lastHadPacket = packet !== null;

    const command = supervise(
      this.supervisor,
      {
        nowMs: now,
        sessionId: commandSession,
        sequence: commandSequence,
        generatedAtMs: echoAtMs,
        echoGeneratedAtMs: echoAtMs,
        requestedDuty,
        hasFreshPacket: fresh,
        controllerAlive: this.controllerAlive,
        forceDisarm: false,
      },
      this.config,
    );

    const arrivalAge =
      this.supervisor.lastPacketAtMs === 0
        ? Number.POSITIVE_INFINITY
        : Math.max(0, now - this.supervisor.lastPacketAtMs);

    const sample: TelemetrySample = {
      tMs: now - this.startMs,
      sessionId: this.sessionId,
      sequence: this.sequence,
      paddleAngle: this.paddleAngle,
      contactForce: packet?.contactForce ?? 0,
      requestedDuty,
      appliedDuty: command.duty,
      authority: command.authority,
      armState: command.armState,
      fault: command.fault,
      arrivalAgeMs: Number.isFinite(arrivalAge) ? arrivalAge : 1e6,
      infoAgeMs: Number.isFinite(this.lastInfoAgeMs)
        ? this.lastInfoAgeMs
        : 1e6,
      loopLatenessMs: Math.max(0, lateness),
      scenario: this.scenario,
    };

    this.lastSample = sample;
    this.history.push(sample);
    if (this.history.length > HISTORY_LIMIT) this.history.shift();
    this.prevAngle = this.paddleAngle;
    this.prevAngleAtMs = now;
    this.bump();
  }

  private localContactDuty(now: number): number {
    const dtSec =
      this.prevAngle === null
        ? this.config.periodMs / 1000
        : Math.max(0.001, (now - this.prevAngleAtMs) / 1000);
    const velocity =
      this.prevAngle === null
        ? 0
        : (this.paddleAngle - this.prevAngle) / dtSec;
    return (
      springDamperForce(
        this.paddleAngle,
        velocity,
        this.config.wallPosition,
        this.config.wallStiffness,
        this.config.wallDamping,
      ) / 8
    );
  }

  private computeStats(): TimingStats {
    const sorted = [...this.lateness].sort((a, b) => a - b);
    const percentile = (p: number) => {
      if (sorted.length === 0) return 0;
      const idx = Math.min(
        sorted.length - 1,
        Math.floor((p / 100) * (sorted.length - 1)),
      );
      return sorted[idx]!;
    };
    const windowMs =
      (this.history.at(-1)?.tMs ?? 0) - (this.history.at(0)?.tMs ?? 0);
    const commandRateHz =
      this.history.length >= 2 && windowMs > 0
        ? ((this.history.length - 1) / windowMs) * 1000
        : 0;

    let faultToZeroMs: number | null = null;
    if (
      this.faultInjectedAtMs !== null &&
      this.supervisor.zeroedAtMs !== null
    ) {
      faultToZeroMs = Math.max(
        0,
        this.supervisor.zeroedAtMs - this.faultInjectedAtMs,
      );
    }

    return {
      sampleCount: this.history.length,
      commandRateHz,
      medianLatenessMs: percentile(50),
      p99LatenessMs: percentile(99),
      maxLatenessMs: sorted.at(-1) ?? 0,
      missCount: this.missCount,
      faultToZeroMs,
    };
  }

  private emptySample(tMs: number): TelemetrySample {
    return {
      tMs,
      sessionId: this.sessionId,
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
      scenario: this.scenario,
    };
  }

  private pushEvent(message: string): void {
    const stamp = new Date().toLocaleTimeString("en-US", {
      hour12: false,
      timeZone: "America/New_York",
    });
    this.events.unshift(`${stamp} ET  ${message}`);
    if (this.events.length > EVENT_LIMIT) this.events.pop();
  }
}

export function getRuntime(): GuardianRuntime {
  const g = globals();
  if (!g.runtime || g.version !== RUNTIME_VERSION) {
    g.runtime?.stop();
    g.runtime = new GuardianRuntime();
    g.version = RUNTIME_VERSION;
  }
  if (!g.runtime.snapshot().running) g.runtime.start();
  return g.runtime;
}
