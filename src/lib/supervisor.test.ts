import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_CONFIG } from "@/lib/protocol";
import {
  adoptSession,
  createSupervisorState,
  supervise,
  tryRearm,
} from "@/lib/supervisor";
import { authorityFromAge } from "@/lib/protocol";

describe("authorityFromAge", () => {
  it("stays full until fade, then declines to zero", () => {
    assert.equal(authorityFromAge(0, 80, 250), 1);
    assert.equal(authorityFromAge(80, 80, 250), 1);
    assert.ok(Math.abs(authorityFromAge(165, 80, 250) - 0.5) < 1e-9);
    assert.equal(authorityFromAge(250, 80, 250), 0);
    assert.equal(authorityFromAge(400, 80, 250), 0);
  });
});

describe("supervise", () => {
  it("refuses to renew duty after controller death", () => {
    const state = createSupervisorState();
    state.armedLatch = true;
    state.lastAcceptedSequence = 10;
    state.lastAcceptedSession = 1;
    state.lastPacketAtMs = 1000;
    state.appliedDuty = 0.4;

    const cmd = supervise(
      state,
      {
        nowMs: 1100,
        sessionId: 1,
        sequence: 11,
        generatedAtMs: 1090,
        echoGeneratedAtMs: 1090,
        requestedDuty: 0.4,
        hasFreshPacket: false,
        controllerAlive: false,
        forceDisarm: false,
      },
      DEFAULT_CONFIG,
    );

    assert.equal(cmd.fault, "CONTROLLER_DEAD");
    assert.equal(cmd.armState, "DISARMED");
    assert.ok(Math.abs(cmd.duty) < 0.4);
  });

  it("rejects old session packets after reconnect", () => {
    const state = createSupervisorState();
    state.armedLatch = true;
    state.lastAcceptedSession = 2;
    state.lastAcceptedSequence = 5;

    const cmd = supervise(
      state,
      {
        nowMs: 2000,
        sessionId: 1,
        sequence: 6,
        generatedAtMs: 1995,
        echoGeneratedAtMs: 1995,
        requestedDuty: 0.2,
        hasFreshPacket: true,
        controllerAlive: true,
        forceDisarm: false,
      },
      DEFAULT_CONFIG,
    );

    assert.equal(cmd.fault, "BAD_SESSION");
    assert.equal(state.armedLatch, false);
  });

  it("requires fresh neutral duty for re-arm", () => {
    const state = createSupervisorState();
    assert.equal(tryRearm(state, 0.4, true, 10, DEFAULT_CONFIG), false);
    assert.equal(tryRearm(state, 0.01, false, 10, DEFAULT_CONFIG), false);
    assert.equal(tryRearm(state, 0.01, true, 10, DEFAULT_CONFIG), true);
    assert.equal(state.armedLatch, true);
  });

  it("accepts the new session after re-arm and rejects the old one", () => {
    const state = createSupervisorState();
    state.lastAcceptedSession = 1;
    state.lastAcceptedSequence = 40;
    assert.equal(tryRearm(state, 0, true, 5, DEFAULT_CONFIG), true);
    adoptSession(state, 2);

    const fresh = supervise(
      state,
      {
        nowMs: 5000,
        sessionId: 2,
        sequence: 1,
        generatedAtMs: 4995,
        echoGeneratedAtMs: 4995,
        requestedDuty: 0.2,
        hasFreshPacket: true,
        controllerAlive: true,
        forceDisarm: false,
      },
      DEFAULT_CONFIG,
    );
    assert.equal(fresh.fault, "NONE");
    assert.equal(fresh.armState, "ARMED");
    assert.ok(fresh.duty < 0 || fresh.duty > 0);

    const stale = supervise(
      state,
      {
        nowMs: 5020,
        sessionId: 1,
        sequence: 2,
        generatedAtMs: 5010,
        echoGeneratedAtMs: 5010,
        requestedDuty: 0.2,
        hasFreshPacket: true,
        controllerAlive: true,
        forceDisarm: false,
      },
      DEFAULT_CONFIG,
    );
    assert.equal(stale.fault, "BAD_SESSION");
    assert.equal(state.armedLatch, false);
  });
});
