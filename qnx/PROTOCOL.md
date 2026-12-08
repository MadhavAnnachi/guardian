# Guardian message contract

Shared by the host simulator today and the QNX / Pico peers next.

## Processes (target)

| Process | Role |
| --- | --- |
| `guardian_rt` | Accepts contact samples, produces signed requested duty + unique sequence |
| `guardian_supervisor` | Validates sequence/age/limits/arm; sole authorized actuator path |
| `guardian_io` (optional) | Serial TX/RX; must not renew authorization for stale commands |
| Pico watchdog | Local sequence/timeout latch; independent of QNX policy |

## Fields

- `sessionId` — increments on explicit re-arm
- `sequence` — monotonic per session; duplicates / regressions rejected
- `generatedAtMs` / `echoGeneratedAtMs` — controller monotonic stamp echoed by remote for information age
- `requestedDuty` / `appliedDuty` — signed `[-1, 1]`, slew-limited
- `armState` — `ARMED` | `FADING` | `DISARMED`
- `fault` — see `src/lib/protocol.ts`

## Policy

1. Authority = 1 while info age ≤ `T_fade`
2. Linear fade to 0 between `T_fade` and `T_off`
3. Reconnect alone does not restore actuation
4. Re-arm requires fresh data and near-neutral requested duty
5. Controller death / bad session → latched disarm

Host mock: `src/lib/runtime.ts`, `src/lib/supervisor.ts`.
