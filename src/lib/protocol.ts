/** Shared message contract for Guardian host simulator and future QNX/Pico peers. */

export type ArmState = "ARMED" | "FADING" | "DISARMED";

export type FaultCode =
  | "NONE"
  | "STALE_INFO"
  | "DROPOUT"
  | "BAD_SEQUENCE"
  | "BAD_SESSION"
  | "OUT_OF_RANGE"
  | "CONTROLLER_DEAD"
  | "SUPERVISOR_HOLD"
  | "MANUAL_DISARM";

export type FaultScenario =
  | "healthy"
  | "fixed_delay"
  | "dropout"
  | "stale_reconnect"
  | "controller_death";

/** Live force source. Held-last stays in the offline comparison only. */
export type ActuatorPolicy = "guardian" | "local";

export interface GuardianConfig {
  /** Fade starts after this information age (ms). */
  tFadeMs: number;
  /** Authority reaches zero at this information age (ms). */
  tOffMs: number;
  /** Control loop period (ms). Default 4 ms ≈ 250 Hz. */
  periodMs: number;
  /** Max |duty| in [0, 1]. */
  dutyLimit: number;
  /** Max duty change per tick. */
  slewLimit: number;
  /** Spring constant for remote contact. */
  wallStiffness: number;
  /** Damper constant for remote contact. */
  wallDamping: number;
  /** Wall position in paddle radians. */
  wallPosition: number;
  /** Fixed delay injected by the remote simulator (ms). */
  networkDelayMs: number;
}

export const DEFAULT_CONFIG: GuardianConfig = {
  tFadeMs: 80,
  tOffMs: 250,
  periodMs: 4,
  dutyLimit: 0.85,
  slewLimit: 0.08,
  wallStiffness: 18,
  wallDamping: 0.35,
  wallPosition: 0.35,
  networkDelayMs: 0,
};

/** Position request from controller → remote environment. */
export interface PositionRequest {
  sessionId: number;
  sequence: number;
  /** Controller CLOCK_MONOTONIC generation time (ms, host mock). */
  generatedAtMs: number;
  paddleAngle: number;
}

/** Remote contact response → controller. */
export interface ContactResponse {
  sessionId: number;
  sequence: number;
  /** Echo of request generation time for RTT/info-age without synced clocks. */
  echoGeneratedAtMs: number;
  /** Remote monotonic receive/send stamp (ms). */
  remoteStampMs: number;
  contactForce: number;
  wallPosition: number;
  paddleAngle: number;
}

/** Authorized actuator command from supervisor → I/O / Pico. */
export interface ActuatorCommand {
  sessionId: number;
  sequence: number;
  generatedAtMs: number;
  duty: number;
  armState: ArmState;
  fault: FaultCode;
  authority: number;
}

export interface TelemetrySample {
  tMs: number;
  sessionId: number;
  sequence: number;
  paddleAngle: number;
  contactForce: number;
  requestedDuty: number;
  appliedDuty: number;
  authority: number;
  armState: ArmState;
  fault: FaultCode;
  /** Arrival cadence freshness (ms since last packet). */
  arrivalAgeMs: number;
  /** Information age = now - echoed generation time (ms). */
  infoAgeMs: number;
  loopLatenessMs: number;
  scenario: FaultScenario;
}

export interface RuntimeSnapshot {
  /** Changes when the host runtime process is replaced. Clients reset their revision cursor. */
  bootId: number;
  /** Monotonic within a boot; clients ignore snapshots older than the last one applied. */
  revision: number;
  running: boolean;
  config: GuardianConfig;
  scenario: FaultScenario;
  policy: ActuatorPolicy;
  sample: TelemetrySample;
  history: TelemetrySample[];
  stats: TimingStats;
  events: string[];
  canRearm: boolean;
  piLink: PiLinkStatus;
}

/** UDP link to guardian_rt on the Raspberry Pi (qnx/include/guardian_udp.h). */
export interface PiLinkStatus {
  /** Lab is listening on UDP and the host mock loop is paused. */
  enabled: boolean;
  port: number;
  /** Requests arrived within the last 500 ms. */
  active: boolean;
  peer: string | null;
  sessionId: number;
  packets: number;
  responses: number;
  rateHz: number;
  lastAgeMs: number | null;
  rearmToken: number;
  disarmToken: number;
  /** Pi arm-state entries into FADING / DISARMED since the link was enabled. */
  fades: number;
  disarms: number;
  /** Requests whose info age exceeded T_fade, and the worst info age seen. */
  staleRequests: number;
  maxInfoAgeMs: number;
  supervisorDown: boolean;
  error: string | null;
}

export interface TimingStats {
  sampleCount: number;
  commandRateHz: number;
  medianLatenessMs: number;
  p99LatenessMs: number;
  maxLatenessMs: number;
  missCount: number;
  faultToZeroMs: number | null;
}

export function authorityFromAge(
  ageMs: number,
  tFadeMs: number,
  tOffMs: number,
): number {
  if (!Number.isFinite(ageMs) || ageMs < 0) return 0;
  if (ageMs <= tFadeMs) return 1;
  if (ageMs >= tOffMs) return 0;
  return 1 - (ageMs - tFadeMs) / (tOffMs - tFadeMs);
}

export function armStateFromAuthority(
  authority: number,
  fault: FaultCode,
): ArmState {
  if (fault !== "NONE" && fault !== "STALE_INFO") return "DISARMED";
  if (authority <= 0) return "DISARMED";
  if (authority < 1) return "FADING";
  return "ARMED";
}
