import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PI_REQUEST_BYTES,
  PI_RESPONSE_BYTES,
  decodePiRequest,
  decodePiResponse,
  encodePiRequest,
  encodePiResponse,
  msToNs,
  nsToMs,
  type PiRequest,
} from "@/lib/pi-link";

const request: PiRequest = {
  sessionId: 1234567,
  sequence: 42,
  flags: 1,
  generatedAtNs: BigInt("987654321012345"),
  requestedDuty: -0.25,
  appliedDuty: -0.125,
  authority: 0.5,
  armState: "FADING",
  fault: "STALE_INFO",
  infoAgeMs: 120.5,
  paddleAngle: 0.375,
};

test("GUQ1 request round-trips at 52 bytes", () => {
  const buf = encodePiRequest(request);
  assert.equal(buf.length, PI_REQUEST_BYTES);
  assert.equal(buf.toString("latin1", 0, 4), "GUQ1");
  assert.deepEqual(decodePiRequest(buf), request);
});

test("GUR1 response round-trips at 40 bytes", () => {
  const res = {
    sessionId: 1234567,
    sequence: 42,
    rearmToken: 3,
    disarmToken: 1,
    echoGeneratedAtNs: BigInt("987654321012345"),
    contactForce: -2.5,
    paddleAngle: 0.375,
    wallPosition: 0.375,
  };
  const buf = encodePiResponse(res);
  assert.equal(buf.length, PI_RESPONSE_BYTES);
  assert.equal(buf.toString("latin1", 0, 4), "GUR1");
  assert.deepEqual(decodePiResponse(buf), res);
});

test("rejects wrong size or magic", () => {
  assert.equal(decodePiRequest(Buffer.alloc(PI_REQUEST_BYTES)), null);
  assert.equal(decodePiRequest(encodePiRequest(request).subarray(0, 40)), null);
});

test("echo stamp survives the ms round trip through the simulator", () => {
  const ns = BigInt("3600123456789"); // ~1 h of uptime
  assert.equal(msToNs(nsToMs(ns)), ns);
});
