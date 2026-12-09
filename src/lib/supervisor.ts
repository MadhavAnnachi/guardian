import { clamp, slew } from "@/lib/physics";
import {
  type ActuatorCommand,
  type ArmState,
  type FaultCode,
  type GuardianConfig,
  authorityFromAge,
  armStateFromAuthority,
} from "@/lib/protocol";

export interface SupervisorInput {
  nowMs: number;
  sessionId: number;
  sequence: number;
  generatedAtMs: number;
  echoGeneratedAtMs: number;
  requestedDuty: number;
  hasFreshPacket: boolean;
  controllerAlive: boolean;
  forceDisarm: boolean;
}

export interface SupervisorState {
  armedLatch: boolean;
  lastAcceptedSequence: number;
  lastAcceptedSession: number;
  appliedDuty: number;
  lastPacketAtMs: number;
  lastFault: FaultCode;
  lastAuthority: number;
  lastArmState: ArmState;
  dropoutStartedAtMs: number | null;
  zeroedAtMs: number | null;
}

export function createSupervisorState(): SupervisorState {
  return {
    armedLatch: false,
    lastAcceptedSequence: 0,
    lastAcceptedSession: 0,
    appliedDuty: 0,
    lastPacketAtMs: 0,
    lastFault: "NONE",
    lastAuthority: 0,
    lastArmState: "DISARMED",
    dropoutStartedAtMs: null,
    zeroedAtMs: null,
  };
}

/**
 * Host mock of guardian_supervisor: sole authorized actuator path.
 * Rejects stale sessions, non-monotonic sequences, and renewals after disarm
 * until an explicit re-arm with near-zero requested duty.
 */
export function supervise(
  state: SupervisorState,
  input: SupervisorInput,
  config: GuardianConfig,
): ActuatorCommand {
  let fault: FaultCode = "NONE";
  let authority = 0;

  if (input.forceDisarm) {
    state.armedLatch = false;
    fault = "MANUAL_DISARM";
  } else if (!input.controllerAlive) {
    state.armedLatch = false;
    fault = "CONTROLLER_DEAD";
  } else if (!input.hasFreshPacket) {
    const arrivalAge = input.nowMs - state.lastPacketAtMs;
    if (state.lastPacketAtMs === 0) {
      fault = "DROPOUT";
      authority = 0;
    } else {
      authority = authorityFromAge(arrivalAge, config.tFadeMs, config.tOffMs);
      fault = authority <= 0 ? "DROPOUT" : "STALE_INFO";
      if (fault === "DROPOUT" && state.dropoutStartedAtMs === null) {
        state.dropoutStartedAtMs = input.nowMs;
      }
    }
    if (authority <= 0) state.armedLatch = false;
  } else {
    state.lastPacketAtMs = input.nowMs;
    if (
      state.lastAcceptedSession !== 0 &&
      input.sessionId !== state.lastAcceptedSession
    ) {
      fault = "BAD_SESSION";
      state.armedLatch = false;
      authority = 0;
    } else if (
      state.lastAcceptedSequence !== 0 &&
      input.sequence <= state.lastAcceptedSequence
    ) {
      fault = "BAD_SEQUENCE";
      authority = 0;
    } else if (!Number.isFinite(input.requestedDuty)) {
      fault = "OUT_OF_RANGE";
      state.armedLatch = false;
      authority = 0;
    } else {
      const infoAge = Math.max(0, input.nowMs - input.echoGeneratedAtMs);
      authority = authorityFromAge(infoAge, config.tFadeMs, config.tOffMs);
      if (authority <= 0) {
        fault = "STALE_INFO";
        state.armedLatch = false;
      } else if (!state.armedLatch) {
        fault = "SUPERVISOR_HOLD";
        authority = 0;
      } else {
        state.lastAcceptedSequence = input.sequence;
        state.lastAcceptedSession = input.sessionId;
        if (authority < 1) fault = "STALE_INFO";
      }
    }
  }

  const limitedRequest = clamp(
    input.requestedDuty,
    -config.dutyLimit,
    config.dutyLimit,
  );
  const target = state.armedLatch ? limitedRequest * authority : 0;
  const applied = slew(state.appliedDuty, target, config.slewLimit);
  state.appliedDuty = applied;
  state.lastAuthority = authority;
  state.lastFault = fault;
  state.lastArmState = armStateFromAuthority(authority, fault);

  if (Math.abs(applied) < 1e-4 && fault !== "NONE" && state.zeroedAtMs === null) {
    state.zeroedAtMs = input.nowMs;
  }
  if (Math.abs(applied) >= 1e-4) {
    state.zeroedAtMs = null;
  }

  return {
    sessionId: input.sessionId,
    sequence: input.sequence,
    generatedAtMs: input.generatedAtMs,
    duty: applied,
    armState: state.lastArmState,
    fault,
    authority,
  };
}

export function tryRearm(
  state: SupervisorState,
  requestedDuty: number,
  hasFreshPacket: boolean,
  infoAgeMs: number,
  config: GuardianConfig,
): boolean {
  const nearNeutral = Math.abs(requestedDuty) < 0.05;
  const fresh =
    hasFreshPacket &&
    infoAgeMs <= config.tFadeMs &&
    Number.isFinite(infoAgeMs);
  if (!nearNeutral || !fresh) return false;
  state.armedLatch = true;
  state.lastFault = "NONE";
  state.dropoutStartedAtMs = null;
  state.zeroedAtMs = null;
  return true;
}

/** Bind the supervisor to the session that just re-armed. */
export function adoptSession(state: SupervisorState, sessionId: number): void {
  state.lastAcceptedSession = sessionId;
  state.lastAcceptedSequence = 0;
}
