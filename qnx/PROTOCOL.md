# Guardian message contract

Shared by the host simulator, QNX processes, and Pico peers.

## Processes

| Process | Role |
| --- | --- |
| `guardian_rt` | Accepts contact samples, produces signed requested duty + unique sequence |
| `guardian_supervisor` | Validates sequence/age/limits/arm; sole authorized actuator path |
| `guardian_io` (optional) | Serial TX/RX; must not renew authorization for stale commands |
| Pico watchdog | Local sequence/timeout latch; independent of QNX policy |

## Binary IPC (`include/guardian_msg.h`)

Packed little-endian structs, `version = 1`.

| Type | Direction | Struct |
| --- | --- | --- |
| `COMMAND` | rt → supervisor | `guardian_command_msg_t` |
| `REARM` | rt → supervisor | `guardian_command_msg_t` (neutral + fresh) |
| `DISARM` | any → supervisor | header only |
| `STATUS` | supervisor reply | `guardian_status_msg_t` |
| `IO_OUTPUT` | supervisor → io/pico | `guardian_io_output_msg_t` |

Fields: `session_id`, `sequence`, `generated_at_ns`, `echo_generated_at_ns`, `requested_duty` / `applied_duty`, `arm_state`, `fault`.

## UDP laptop link (`include/guardian_udp.h`, `src/lib/pi-link.ts`)

`guardian_rt --lab <laptop-ip>[:47470]` talks to the lab's spring-damper
simulator (`scripts/run_pi.sh` also takes `--host`, `--cable` = 10.47.0.1 for the
direct Ethernet cable, or `GUARDIAN_HOST`). One UDP port (47470). The lab binds it only when "Use Raspberry Pi"
is on; the dashboard itself stays on 127.0.0.1:4747. Packed little-endian.

| Datagram | Direction | Bytes | Fields |
| --- | --- | --- | --- |
| `GUQ1` request | rt → lab, every tick | 52 | magic, session, seq, flags, `generated_at_ns` (i64), requested, applied, authority, arm_state, fault, info_age_ms, paddle_angle |
| `GUR1` response | lab → rt | 40 | magic, session, seq (echo), rearm_token, disarm_token, `echo_generated_at_ns` (i64), contact_force, paddle_angle, wall_position |

Flags: `0x1` angle comes from the lab (no encoder until the Pico lands), `0x2`
the last MsgSend to the supervisor failed.

- The lab echoes `generated_at_ns` untouched, so information age is
  `now - echo` on the Pi's own clock. rt always forwards the newest echo, so
  when responses stop the supervisor sees real age growth → fade → disarm.
- Scripted faults (dropout, 300 ms delay, stale session) are applied by the
  lab simulator to the responses, so they reach the real Pi supervisor.
- Re-arm / disarm from the dashboard bump a token in every response; rt turns a
  token change into a `REARM` (with real age and duty) or `DISARM` IPC message.
  rt adopts the tokens it first sees, so connecting is never a re-arm, and a
  restarted rt gets a new session that stays disarmed until re-armed.

## ASCII serial (Pico) — keep 1:1 semantics

Host/QNX → Pico:

```text
CMD <session> <seq> <duty>\n
ARM <session>\n
DISARM\n
```

Pico → Host/QNX:

```text
STAT <session> <seq> <angle_raw> <angle_norm> <duty> <armed> <fault>\n
```

## Policy

1. Authority = 1 while info age ≤ `T_fade` (default 80 ms)
2. Linear fade to 0 between `T_fade` and `T_off` (default 250 ms)
3. Reconnect alone does not restore actuation
4. Re-arm requires fresh data and near-neutral requested duty
5. Controller death / bad session → latched disarm
6. Pico timeout is independent — never feed it by retransmitting an old `seq`

## Implementations

- TypeScript host lab: `src/lib/protocol.ts`, `src/lib/supervisor.ts`
- C policy (QNX + Linux): `qnx/src/guardian_policy.c`
