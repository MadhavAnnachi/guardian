# Guardian QNX target code

Native actuator supervision for QNX 8.0 (Raspberry Pi).  
Policy + message contract compile on Linux today so you can validate before/during Pi bring-up.

## Binaries

| Binary | Role |
| --- | --- |
| `guardian_supervisor` | Sole authorized actuator path. `ChannelCreate` / `MsgReceive` / `MsgReply` (QNX) |
| `guardian_rt` | 250 Hz controller. `MsgSend` with send/reply timeout. Local wall stub until UDP/Pico land |
| `test_policy` | Authority / death / session / re-arm unit checks |

## Linux (tonight, no SDP required)

```bash
cd qnx
make test
make demo          # healthy wall sweep
make demo-dropout  # packets stop → fade → disarm
make demo-death    # controller stops sending → supervisor holds zero
```

## QNX Pi (Madhav)

Prereqs: QNX SDP 8.0, Pi image booted, `q++` available (on host or on-target toolchain).

```bash
# From a QNX build environment:
cd qnx
make qnx QNX_ARCH=aarch64le
# copy bin/qnx/guardian_* to the target

# On target:
on -p 20 ./guardian_supervisor &
on -p 15 ./guardian_rt --demo wall
```

Priorities are illustrative — supervisor must outrank RT. Measure with `pidin` / tracelogger later.

### Bring-up order

1. `make test` on laptop (policy parity with host simulator)
2. Build/run `guardian_supervisor` + `guardian_rt --demo wall` on QNX
3. Prove `MsgSend` timeout when supervisor killed
4. Wire serial to Srijith’s Pico (`STAT`/`CMD` ASCII in his brief; binary twin in `include/guardian_msg.h`)
5. Replace local wall stub with UDP laptop simulator / Pico angle

## Files

```
include/guardian_msg.h      packed IPC structs
include/guardian_policy.h   authority / supervise / re-arm
include/guardian_ipc.h      Channel/Msg abstraction
src/guardian_ipc_qnx.c      real QNX IPC
src/guardian_ipc_host.c     Linux UNIX-socket shim
src/guardian_supervisor_main.c
src/guardian_rt_main.c
```
