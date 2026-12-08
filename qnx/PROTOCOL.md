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
