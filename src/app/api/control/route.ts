import { allowMutation } from "@/lib/csrf";
import type { ActuatorPolicy, FaultScenario, GuardianConfig } from "@/lib/protocol";
import { getRuntime } from "@/lib/runtime";

type ControlBody = {
  action?: string;
  angle?: number;
  wallPosition?: number;
  scenario?: FaultScenario;
  policy?: ActuatorPolicy;
  config?: Partial<GuardianConfig>;
  enabled?: boolean;
};

export async function POST(request: Request) {
  if (!allowMutation(request)) {
    return Response.json(
      { error: "Cross-site mutations are blocked." },
      { status: 403 },
    );
  }

  let body: ControlBody;
  try {
    body = (await request.json()) as ControlBody;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const runtime = getRuntime();
  const action = body.action;

  switch (action) {
    case "paddle":
      if (typeof body.angle !== "number") {
        return Response.json({ error: "angle required" }, { status: 400 });
      }
      runtime.setPaddleAngle(body.angle);
      break;
    case "wall":
      if (typeof body.wallPosition !== "number") {
        return Response.json(
          { error: "wallPosition required" },
          { status: 400 },
        );
      }
      runtime.setWallPosition(body.wallPosition);
      break;
    case "scenario":
      if (!body.scenario) {
        return Response.json({ error: "scenario required" }, { status: 400 });
      }
      runtime.setScenario(body.scenario);
      break;
    case "policy":
      if (body.policy !== "guardian" && body.policy !== "local") {
        return Response.json({ error: "policy required" }, { status: 400 });
      }
      runtime.setPolicy(body.policy);
      break;
    case "rearm": {
      const result = runtime.rearm();
      return Response.json({ ok: result.ok, reason: result.reason, snapshot: runtime.snapshot() });
    }
    case "disarm":
      runtime.disarm();
      break;
    case "reset":
      runtime.reset();
      break;
    case "config":
      if (!body.config) {
        return Response.json({ error: "config required" }, { status: 400 });
      }
      runtime.updateThresholds(body.config);
      break;
    case "pilink": {
      if (typeof body.enabled !== "boolean") {
        return Response.json({ error: "enabled required" }, { status: 400 });
      }
      if (!body.enabled) {
        runtime.disablePiLink();
        break;
      }
      const result = await runtime.enablePiLink();
      return Response.json(
        { ok: result.ok, reason: result.reason, snapshot: runtime.snapshot() },
        { status: result.ok ? 200 : 500 },
      );
    }
    case "start":
      runtime.start();
      break;
    case "stop":
      runtime.stop();
      break;
    default:
      return Response.json({ error: "Unknown action" }, { status: 400 });
  }

  return Response.json({ ok: true, snapshot: runtime.snapshot() });
}
