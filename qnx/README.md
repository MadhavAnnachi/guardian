# Guardian QNX target code

Native actuator supervision for QNX 8.0 (Raspberry Pi).  
Policy + message contract compile on Linux today so you can validate before/during Pi bring-up.

## Binaries

| Binary | Role |
| --- | --- |
| `guardian_supervisor` | Sole authorized actuator path. `ChannelCreate` / `MsgReceive` / `MsgReply` (QNX) |
| `guardian_rt` | 250 Hz controller. `MsgSend` with send/reply timeout. Local wall stub (`--demo`) or laptop simulator over UDP (`--lab`) |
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

### Native build + run recipe on the Pi (QNX 8.0 image, no SDP)

The Pi image ships `gcc` (QNX clang) but no `q++`. Build and run on the target:

```sh
cd qnx
make pi                       # bin/pi/guardian_supervisor, guardian_rt, test_policy
./bin/pi/test_policy
scripts/run_pi.sh             # supervisor on -p 20, rt on -p 15, local wall demo
```

`guardian_supervisor` logs one line per arm/fault change plus a 1 Hz summary
(`--summary-hz N`, 0 = off). `--verbose` restores a line per command; keep it
off for timing runs, since a write() per tick at 250 Hz caused multi-ms stalls.

Measured on the Pi 4 (QNX 8.0, 250 Hz, 20 s, supervisor prio 20 / probe prio 15,
supervisor stderr to a file on /data):

| Case | Achieved | Period sd | Period max | MsgSend RTT p50 / p99.9 / max | Misses |
| --- | --- | --- | --- | --- | --- |
| State-change logging, idle | 249.99 Hz | 11.2 µs | 4787 µs | 9.6 / 16.6 / 1316 µs | 0 |
| State-change logging, 4 busy loops | 249.99 Hz | 8.1 µs | 4425 µs | 10.1 / 91.1 / 1197 µs | 0 |
| `--verbose` (line per command), idle, 10 s | 249.99 Hz | 33.8 µs | 5003 µs | 10.0 / 2206 / 5002 µs | 1 send timeout |

### Laptop simulator link (UDP 47470)

1. Laptop: in the dashboard click **Use Raspberry Pi**. The lab binds UDP 47470
   (the dashboard stays on 127.0.0.1:4747). Windows needs an inbound rule for
   UDP 47470 scoped to the Pi's address.
2. Pi: `scripts/run_pi.sh --lab <laptop-ip>:47470` (add `--seconds N` to stop on its own).
3. Click **Explicit re-arm**. Fault presets (dropout, 300 ms delay) act on the
   responses, so the real supervisor fades and disarms. Wire format: `PROTOCOL.md`.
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
