/** Unilateral spring-damper contact for the remote surface model. */

export function springDamperForce(
  x: number,
  v: number,
  wallPosition: number,
  k: number,
  b: number,
): number {
  const penetration = Math.max(0, x - wallPosition);
  if (penetration <= 0) return 0;
  // Resist penetration and velocity into the wall; never pull outside contact.
  return -Math.max(0, k * penetration + b * v);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function slew(current: number, target: number, limit: number): number {
  const delta = target - current;
  if (Math.abs(delta) <= limit) return target;
  return current + Math.sign(delta) * limit;
}

/** One-pole low-pass for paddle velocity estimation. */
export class VelocityFilter {
  private prevX: number | null = null;
  private v = 0;

  constructor(private readonly alpha = 0.35) {}

  update(x: number, dtSec: number): number {
    if (this.prevX === null || dtSec <= 0) {
      this.prevX = x;
      this.v = 0;
      return 0;
    }
    const raw = (x - this.prevX) / dtSec;
    this.v = this.alpha * raw + (1 - this.alpha) * this.v;
    this.prevX = x;
    return this.v;
  }

  reset(): void {
    this.prevX = null;
    this.v = 0;
  }
}
