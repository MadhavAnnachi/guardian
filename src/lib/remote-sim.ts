import { VelocityFilter, springDamperForce } from "@/lib/physics";
import type {
  ContactResponse,
  GuardianConfig,
  PositionRequest,
} from "@/lib/protocol";

interface PendingResponse {
  deliverAtMs: number;
  response: ContactResponse;
}

/**
 * Laptop-side spring-damper remote environment with scripted network faults.
 * Models information age via echoed generation timestamps + optional delay.
 */
export class RemoteSimulator {
  private velocity = new VelocityFilter(0.4);
  private queue: PendingResponse[] = [];
  private lastAngle = 0;
  private dropPackets = false;
  private delayMs = 0;
  private spoofOldSession = false;
  private spoofSessionId = 0;

  constructor(private config: GuardianConfig) {
    this.delayMs = config.networkDelayMs;
  }

  updateConfig(config: GuardianConfig): void {
    this.config = config;
  }

  setDelayMs(delayMs: number): void {
    this.delayMs = Math.max(0, delayMs);
  }

  setDropPackets(drop: boolean): void {
    this.dropPackets = drop;
  }

  setStaleReconnect(enabled: boolean, oldSessionId = 1): void {
    this.spoofOldSession = enabled;
    this.spoofSessionId = oldSessionId;
  }

  reset(): void {
    this.queue = [];
    this.velocity.reset();
    this.lastAngle = 0;
  }

  ingest(request: PositionRequest, nowMs: number): void {
    if (this.dropPackets) return;

    const dtSec = this.config.periodMs / 1000;
    const v = this.velocity.update(request.paddleAngle, dtSec);
    const force = springDamperForce(
      request.paddleAngle,
      v,
      this.config.wallPosition,
      this.config.wallStiffness,
      this.config.wallDamping,
    );
    this.lastAngle = request.paddleAngle;

    const response: ContactResponse = {
      sessionId: this.spoofOldSession
        ? this.spoofSessionId
        : request.sessionId,
      sequence: request.sequence,
      echoGeneratedAtMs: request.generatedAtMs,
      remoteStampMs: nowMs,
      contactForce: force,
      wallPosition: this.config.wallPosition,
      paddleAngle: request.paddleAngle,
    };

    this.queue.push({
      deliverAtMs: nowMs + this.delayMs,
      response,
    });
  }

  poll(nowMs: number): ContactResponse | null {
    const ready = this.queue.filter((item) => item.deliverAtMs <= nowMs);
    if (ready.length === 0) return null;
    this.queue = this.queue.filter((item) => item.deliverAtMs > nowMs);
    // Deliver newest ready packet; older delayed packets are discarded.
    return ready[ready.length - 1]!.response;
  }

  get lastPaddleAngle(): number {
    return this.lastAngle;
  }
}
