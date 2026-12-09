import { clamp, springDamperForce } from "@/lib/physics";
import {
  PI_FLAG_ANGLE_FROM_LAB,
  PI_FLAG_SUPERVISOR_DOWN,
  PI_LINK_PORT,
  PiLinkSocket,
  classifyPiReport,
  createPiOrderState,
  msToNs,
  nsToMs,
  type PiOrderState,
  type PiPeer,
  type PiRequest,
} from "@/lib/pi-link";
import {
  DEFAULT_CONFIG,
  authorityFromAge,
  type ActuatorPolicy,
  type ArmState,
  type FaultScenario,
  type GuardianConfig,
  type PiLinkStatus,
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
/** Pi requests arrive at 250 Hz; keep one history sample per ~frame. */
const PI_HISTORY_EVERY_MS = 16;
const PI_SILENT_MS = 500;

type PiState = {
  peer: PiPeer | null;
  sessionId: number;
  packets: number;
  responses: number;
  lastAtMs: number;
  arrivals: number[];
  lastHistoryAtMs: number;
  rearmToken: number;
  disarmToken: number;
  lastArm: ArmState | null;
  fades: number;
  disarms: number;
  staleRequests: number;
  maxInfoAgeMs: number;
  lastForce: number;
  supervisorDown: boolean;
  silent: boolean;
  error: string | null;
  order: PiOrderState;
  outOfOrder: number;
};

function emptyPiState(rearmToken = 0, disarmToken = 0): PiState {
  return {
    peer: null,
    sessionId: 0,
    packets: 0,
    responses: 0,
    lastAtMs: 0,
    arrivals: [],
    lastHistoryAtMs: 0,
    rearmToken,
    disarmToken,
    lastArm: null,
    fades: 0,
    disarms: 0,
    staleRequests: 0,
    maxInfoAgeMs: 0,
    lastForce: 0,
    supervisorDown: false,
    silent: false,
    error: null,
    order: createPiOrderState(),
    outOfOrder: 0,
  };
}

type GlobalGuardian = {
  runtime?: GuardianRuntime;
  version?: number;
  nextBootId?: number;
};

const RUNTIME_VERSION = 8;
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
  /** Non-null while the Raspberry Pi drives the loop over UDP. */
  private piLink: PiLinkSocket | null = null;
  private pi: PiState = emptyPiState();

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
    this.disablePiLink();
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
    if (this.piLink) return this.rearmPi();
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
    if (this.piLink) {
      // The Pi supervisor owns the latch; ask guardian_rt to send DISARM.
      this.pi.disarmToken += 1;
      this.pushEvent(`manual disarm → Pi (token ${this.pi.disarmToken})`);
      this.bump();
      return;
    }
    this.supervisor.armedLatch = false;
    this.supervisor.lastFault = "MANUAL_DISARM";
    this.pushEvent("manual disarm");
    this.bump();
  }

  /** Listen for guardian_rt on UDP and pause the host mock loop. */
  async enablePiLink(): Promise<{ ok: boolean; reason: string }> {
    if (this.piLink) {
      return { ok: true, reason: `Pi link already on UDP ${PI_LINK_PORT}` };
    }
    const link = new PiLinkSocket((req, peer) => this.handlePiRequest(req, peer));
    try {
      await link.open(PI_LINK_PORT);
    } catch (err) {
      const reason = `Pi link failed to bind UDP ${PI_LINK_PORT}: ${
        (err as Error).message
      }`;
      this.pi.error = reason;
      this.pushEvent(reason);
      this.bump();
      return { ok: false, reason };
    }
    this.piLink = link;
    // Tokens persist so a running guardian_rt never sees them go backwards.
    this.pi = emptyPiState(this.pi.rearmToken, this.pi.disarmToken);
    this.remote.reset();
    this.history = [];
    this.pushEvent(
      `Pi link listening on UDP ${PI_LINK_PORT} — host mock paused`,
    );
    this.bump();
    return { ok: true, reason: `listening on UDP ${PI_LINK_PORT}` };
  }

  disablePiLink(): void {
    if (!this.piLink) return;
    this.piLink.close();
    this.piLink = null;
    this.history = [];
    this.remote.reset();
    this.pushEvent("Pi link closed — host mock resumed");
    this.bump();
  }

  private handlePiRequest(req: PiRequest, peer: PiPeer): void {
    const now = performance.now();
    const pi = this.pi;
    const order = classifyPiReport(
      pi.order,
      req.sessionId,
      req.sequence,
      req.generatedAtNs,
    );
    if (order === "stale") {
      // Late/reordered datagram: the link is alive, but it carries an older
      // status. Do not answer it or let it change the displayed state.
      pi.outOfOrder += 1;
      pi.lastAtMs = now;
      return;
    }
    if (order === "new-session") {
      pi.sessionId = req.sessionId;
      pi.lastArm = null;
      this.pushEvent(
        `Pi controller session ${req.sessionId} from ${peer.address} — re-arm to enable`,
      );
    }
    if (pi.silent) {
      pi.silent = false;
      this.pushEvent("Pi link resumed");
    }
    const arrivalAgeMs = pi.lastAtMs === 0 ? 0 : now - pi.lastAtMs;
    pi.peer = peer;
    pi.packets += 1;
    pi.lastAtMs = now;
    pi.arrivals.push(now);
    if (pi.arrivals.length > 250) pi.arrivals.shift();
    pi.supervisorDown = (req.flags & PI_FLAG_SUPERVISOR_DOWN) !== 0;

    // No encoder until the Pico lands: the dashboard paddle is the position.
    const angle =
      req.flags & PI_FLAG_ANGLE_FROM_LAB ? this.paddleAngle : req.paddleAngle;
    this.remote.ingest(
      {
        sessionId: req.sessionId,
        sequence: req.sequence,
        generatedAtMs: nsToMs(req.generatedAtNs),
        paddleAngle: angle,
      },
      now,
    );
    const packet = this.remote.poll(now);
    if (packet && this.piLink) {
      pi.lastForce = packet.contactForce;
      pi.responses += 1;
      this.piLink.send(
        {
          sessionId: packet.sessionId,
          sequence: packet.sequence,
          rearmToken: pi.rearmToken,
          disarmToken: pi.disarmToken,
          echoGeneratedAtNs: msToNs(packet.echoGeneratedAtMs),
          contactForce: packet.contactForce,
          paddleAngle: packet.paddleAngle,
          wallPosition: packet.wallPosition,
        },
        peer,
      );
    }

    const hasInfo = req.infoAgeMs >= 0;
    if (hasInfo) {
      if (req.infoAgeMs > this.config.tFadeMs) pi.staleRequests += 1;
      pi.maxInfoAgeMs = Math.max(pi.maxInfoAgeMs, req.infoAgeMs);
    }
    const armChanged = pi.lastArm !== null && req.armState !== pi.lastArm;
    if (armChanged) {
      if (req.armState === "FADING") pi.fades += 1;
      if (req.armState === "DISARMED") pi.disarms += 1;
      this.pushEvent(
        `Pi ${pi.lastArm} → ${req.armState} (${req.fault}, info age ${
          hasInfo ? req.infoAgeMs.toFixed(0) : "∞"
        } ms)`,
      );
    }
    pi.lastArm = req.armState;

    this.lastRequestedDuty = req.requestedDuty;
    this.lastHadPacket = hasInfo;
    this.lastInfoAgeMs = hasInfo ? req.infoAgeMs : Number.POSITIVE_INFINITY;

    const sample: TelemetrySample = {
      tMs: now - this.startMs,
      sessionId: req.sessionId,
      sequence: req.sequence,
      paddleAngle: angle,
      contactForce: pi.lastForce,
      requestedDuty: req.requestedDuty,
      appliedDuty: req.appliedDuty,
      authority: req.authority,
      armState: req.armState,
      fault: req.fault,
      arrivalAgeMs,
      infoAgeMs: hasInfo ? req.infoAgeMs : 1e6,
      loopLatenessMs: 0,
      scenario: this.scenario,
    };
    this.lastSample = sample;
    if (armChanged || now - pi.lastHistoryAtMs >= PI_HISTORY_EVERY_MS) {
      pi.lastHistoryAtMs = now;
      this.history.push(sample);
      if (this.history.length > HISTORY_LIMIT) this.history.shift();
    }
    this.bump();
  }

  private rearmPi(): { ok: boolean; reason: string } {
    if (!this.canRearm()) {
      this.pushEvent(
        "Pi re-arm rejected — need a live link, fresh data and near-neutral duty",
      );
      this.bump();
      return {
        ok: false,
        reason: "Pi needs a live link, fresh contact data and |duty| < 0.05",
      };
    }
    this.pi.rearmToken += 1;
    this.pushEvent(
      `re-arm requested → Pi session ${this.pi.sessionId} (token ${this.pi.rearmToken})`,
    );
    this.bump();
    return { ok: true, reason: "re-arm sent to Pi supervisor" };
  }

  private piStatus(now = performance.now()): PiLinkStatus {
    const pi = this.pi;
    const span =
      pi.arrivals.length >= 2 ? pi.arrivals.at(-1)! - pi.arrivals[0]! : 0;
    const lastAgeMs = pi.lastAtMs === 0 ? null : Math.max(0, now - pi.lastAtMs);
    const active = lastAgeMs !== null && lastAgeMs < PI_SILENT_MS;
    return {
      enabled: this.piLink !== null,
      port: PI_LINK_PORT,
      active,
      peer: pi.peer ? `${pi.peer.address}:${pi.peer.port}` : null,
      sessionId: pi.sessionId,
      packets: pi.packets,
      responses: pi.responses,
      rateHz:
        active && span > 0 ? ((pi.arrivals.length - 1) / span) * 1000 : 0,
      lastAgeMs,
      rearmToken: pi.rearmToken,
      disarmToken: pi.disarmToken,
      fades: pi.fades,
      disarms: pi.disarms,
      staleRequests: pi.staleRequests,
      maxInfoAgeMs: pi.maxInfoAgeMs,
      supervisorDown: pi.supervisorDown,
      error: pi.error,
    };
  }

  snapshot(): RuntimeSnapshot {
    const piLink = this.piStatus();
    const stats = this.computeStats();
    if (piLink.enabled) stats.commandRateHz = piLink.rateHz;
    return {
      bootId: this.bootId,
      revision: this.revision,
      running: this.running,
      config: { ...this.config },
      scenario: this.scenario,
      policy: this.policy,
      sample: this.lastSample,
      history: this.history.slice(-240),
      stats,
      events: [...this.events],
      canRearm: this.canRearm(),
      piLink,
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
    if (this.piLink) {
      return (
        this.piStatus().active &&
        this.lastSample.armState === "DISARMED" &&
        this.lastHadPacket &&
        this.lastInfoAgeMs <= this.config.tFadeMs &&
        Math.abs(this.lastRequestedDuty) < 0.05
      );
    }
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

    if (this.piLink) {
      // guardian_rt on the Pi is the loop now; just notice when it goes quiet.
      if (
        !this.pi.silent &&
        this.pi.lastAtMs !== 0 &&
        now - this.pi.lastAtMs > PI_SILENT_MS
      ) {
        this.pi.silent = true;
        this.pushEvent(`Pi link silent > ${PI_SILENT_MS} ms`);
        this.bump();
      }
      return;
    }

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
    // Older runtimes have no Pi link; newer ones must release the UDP port.
    (g.runtime as Partial<GuardianRuntime> | undefined)?.disablePiLink?.();
    g.runtime = new GuardianRuntime();
    g.version = RUNTIME_VERSION;
  }
  if (!g.runtime.snapshot().running) g.runtime.start();
  return g.runtime;
}
