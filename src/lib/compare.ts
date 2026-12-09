import { clamp, slew, springDamperForce } from "@/lib/physics";
import { authorityFromAge } from "@/lib/protocol";

export interface ComparePoint {
  tMs: number;
  held: number;
  guardian: number;
  local: number;
}

/**
 * Same paddle motion, 120 ms information delay, dropout at 2.2 s.
 * Held-last keeps commanding stale force. Guardian and local render rundown.
 */
export function compareReplay(opts: {
  tFadeMs: number;
  tOffMs: number;
  wallPosition: number;
}): ComparePoint[] {
  const dt = 20;
  const delayMs = 120;
  const dropoutAt = 2200;
  const duration = 3000;
  const slewLimit = 0.12;
  const points: ComparePoint[] = [];

  let prevAngle = angleAt(0);
  let held = 0;
  let guardian = 0;
  let local = 0;
  let lastRemoteForce = 0;
  let lastPacketAt = 0;
  const buffer: { t: number; force: number }[] = [];

  for (let t = 0; t <= duration; t += dt) {
    const angle = angleAt(t);
    const velocity = (angle - prevAngle) / (dt / 1000);
    prevAngle = angle;
    const force = springDamperForce(
      angle,
      velocity,
      opts.wallPosition,
      18,
      0.35,
    );
    buffer.push({ t, force });

    const dropout = t >= dropoutAt;
    if (!dropout) {
      const ready = buffer.filter((sample) => t - sample.t >= delayMs);
      if (ready.length > 0) {
        lastRemoteForce = ready[ready.length - 1]!.force;
        lastPacketAt = t;
      }
    }

    const infoAge = t - lastPacketAt;
    const auth = authorityFromAge(infoAge, opts.tFadeMs, opts.tOffMs);
    const remoteDuty = clamp(lastRemoteForce / 8, -1, 1);
    const localDuty = clamp(force / 8, -1, 1);
    const localTarget = infoAge <= opts.tFadeMs ? remoteDuty : localDuty * auth;

    held = slew(held, remoteDuty, slewLimit);
    guardian = slew(guardian, remoteDuty * auth, slewLimit);
    local = slew(local, localTarget, slewLimit);

    if (t % 40 === 0) {
      points.push({
        tMs: t,
        held,
        guardian,
        local,
      });
    }
  }

  return points;
}

function angleAt(tMs: number): number {
  if (tMs < 200) return 0.05;
  if (tMs < 900) return 0.05 + ((tMs - 200) / 700) * 0.55;
  return 0.6;
}
