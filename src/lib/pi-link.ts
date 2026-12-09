import dgram from "node:dgram";

import type { ArmState, FaultCode } from "@/lib/protocol";

/**
 * UDP link to guardian_rt on the Raspberry Pi (qnx/include/guardian_udp.h).
 * Packed little-endian, one datagram each way per control tick.
 */
export const PI_LINK_PORT = 47470;
export const PI_REQUEST_MAGIC = 0x31515547; // "GUQ1"
export const PI_RESPONSE_MAGIC = 0x31525547; // "GUR1"
export const PI_REQUEST_BYTES = 52;
export const PI_RESPONSE_BYTES = 40;
export const PI_FLAG_ANGLE_FROM_LAB = 0x1;
export const PI_FLAG_SUPERVISOR_DOWN = 0x2;

const ARM_STATES: Record<number, ArmState> = {
  1: "ARMED",
  2: "FADING",
  3: "DISARMED",
};

const FAULTS: FaultCode[] = [
  "NONE",
  "STALE_INFO",
  "DROPOUT",
  "BAD_SEQUENCE",
  "BAD_SESSION",
  "OUT_OF_RANGE",
  "CONTROLLER_DEAD",
  "SUPERVISOR_HOLD",
  "MANUAL_DISARM",
];

/** guardian_rt → lab: position request plus the supervisor's last STATUS. */
export interface PiRequest {
  sessionId: number;
  sequence: number;
  flags: number;
  /** Pi CLOCK_MONOTONIC (ns). Opaque here; echoed back untouched. */
  generatedAtNs: bigint;
  requestedDuty: number;
  appliedDuty: number;
  authority: number;
  armState: ArmState;
  fault: FaultCode;
  /** Information age the supervisor saw (ms); negative before first response. */
  infoAgeMs: number;
  paddleAngle: number;
}

/** Lab → guardian_rt: spring-damper contact response plus operator tokens. */
export interface PiResponse {
  sessionId: number;
  sequence: number;
  rearmToken: number;
  disarmToken: number;
  echoGeneratedAtNs: bigint;
  contactForce: number;
  paddleAngle: number;
  wallPosition: number;
}

export function decodePiRequest(buf: Buffer): PiRequest | null {
  if (buf.length !== PI_REQUEST_BYTES) return null;
  if (buf.readUInt32LE(0) !== PI_REQUEST_MAGIC) return null;
  return {
    sessionId: buf.readUInt32LE(4),
    sequence: buf.readUInt32LE(8),
    flags: buf.readUInt32LE(12),
    generatedAtNs: buf.readBigInt64LE(16),
    requestedDuty: buf.readFloatLE(24),
    appliedDuty: buf.readFloatLE(28),
    authority: buf.readFloatLE(32),
    armState: ARM_STATES[buf.readUInt32LE(36)] ?? "DISARMED",
    fault: FAULTS[buf.readUInt32LE(40)] ?? "OUT_OF_RANGE",
    infoAgeMs: buf.readFloatLE(44),
    paddleAngle: buf.readFloatLE(48),
  };
}

/** Test/fake-Pi helper; the real encoder is guardian_rt. */
export function encodePiRequest(req: PiRequest): Buffer {
  const buf = Buffer.alloc(PI_REQUEST_BYTES);
  buf.writeUInt32LE(PI_REQUEST_MAGIC, 0);
  buf.writeUInt32LE(req.sessionId >>> 0, 4);
  buf.writeUInt32LE(req.sequence >>> 0, 8);
  buf.writeUInt32LE(req.flags >>> 0, 12);
  buf.writeBigInt64LE(req.generatedAtNs, 16);
  buf.writeFloatLE(req.requestedDuty, 24);
  buf.writeFloatLE(req.appliedDuty, 28);
  buf.writeFloatLE(req.authority, 32);
  const arm = Number(
    Object.entries(ARM_STATES).find(([, s]) => s === req.armState)?.[0] ?? 3,
  );
  buf.writeUInt32LE(arm, 36);
  buf.writeUInt32LE(Math.max(0, FAULTS.indexOf(req.fault)), 40);
  buf.writeFloatLE(req.infoAgeMs, 44);
  buf.writeFloatLE(req.paddleAngle, 48);
  return buf;
}

export function encodePiResponse(res: PiResponse): Buffer {
  const buf = Buffer.alloc(PI_RESPONSE_BYTES);
  buf.writeUInt32LE(PI_RESPONSE_MAGIC, 0);
  buf.writeUInt32LE(res.sessionId >>> 0, 4);
  buf.writeUInt32LE(res.sequence >>> 0, 8);
  buf.writeUInt32LE(res.rearmToken >>> 0, 12);
  buf.writeUInt32LE(res.disarmToken >>> 0, 16);
  buf.writeBigInt64LE(res.echoGeneratedAtNs, 20);
  buf.writeFloatLE(res.contactForce, 28);
  buf.writeFloatLE(res.paddleAngle, 32);
  buf.writeFloatLE(res.wallPosition, 36);
  return buf;
}

export function decodePiResponse(buf: Buffer): PiResponse | null {
  if (buf.length !== PI_RESPONSE_BYTES) return null;
  if (buf.readUInt32LE(0) !== PI_RESPONSE_MAGIC) return null;
  return {
    sessionId: buf.readUInt32LE(4),
    sequence: buf.readUInt32LE(8),
    rearmToken: buf.readUInt32LE(12),
    disarmToken: buf.readUInt32LE(16),
    echoGeneratedAtNs: buf.readBigInt64LE(20),
    contactForce: buf.readFloatLE(28),
    paddleAngle: buf.readFloatLE(32),
    wallPosition: buf.readFloatLE(36),
  };
}

/** ns → ms as a double. Exact enough for echoing (sub-ns over months of uptime). */
export function nsToMs(ns: bigint): number {
  return Number(ns) / 1e6;
}

export function msToNs(ms: number): bigint {
  return BigInt(Math.round(ms * 1e6));
}

export interface PiPeer {
  address: string;
  port: number;
}

/** One UDP socket on the LAN. The dashboard itself stays on 127.0.0.1. */
export class PiLinkSocket {
  private socket: dgram.Socket | null = null;

  constructor(
    private readonly onRequest: (req: PiRequest, peer: PiPeer) => void,
  ) {}

  open(port = PI_LINK_PORT, host = "0.0.0.0"): Promise<void> {
    if (this.socket) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const socket = dgram.createSocket("udp4");
      const onError = (err: Error) => {
        socket.close();
        reject(err);
      };
      socket.once("error", onError);
      socket.on("message", (msg, rinfo) => {
        const req = decodePiRequest(msg);
        if (req) this.onRequest(req, { address: rinfo.address, port: rinfo.port });
      });
      socket.bind(port, host, () => {
        socket.off("error", onError);
        socket.on("error", () => {
          // ICMP unreachable etc.: the Pi may have gone away; keep listening.
        });
        this.socket = socket;
        resolve();
      });
    });
  }

  send(res: PiResponse, peer: PiPeer): void {
    this.socket?.send(encodePiResponse(res), peer.port, peer.address);
  }

  get isOpen(): boolean {
    return this.socket !== null;
  }

  close(): void {
    this.socket?.close();
    this.socket = null;
  }
}
