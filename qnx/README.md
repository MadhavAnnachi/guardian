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
   The laptop address can also come from `--host IP[:PORT]`, `--cable` (10.47.0.1)
   or the `GUARDIAN_HOST` environment variable (a value of `cable` means 10.47.0.1);
   `GUARDIAN_PORT` changes the default port.
3. Click **Explicit re-arm**. Fault presets (dropout, 300 ms delay) act on the
   responses, so the real supervisor fades and disarms. Wire format: `PROTOCOL.md`.
### Direct Ethernet cable (no shared Wi-Fi, e.g. campus eduroam)

Enterprise Wi-Fi isolates clients, so the Pi and the laptop talk over a cable
between the Pi's Ethernet port and the laptop's Ethernet adapter. Fixed
addresses: laptop `10.47.0.1`, Pi `10.47.0.2` (/24, no gateway, so nothing about
internet routing changes). Home Wi-Fi/DHCP keeps working because both
addresses are additive.

- Pi (once): `scripts/setup_cable_link.sh` adds `10.47.0.2` as an alias on
  `genet0` and persists it in `/data/var/etc/settings/network` (the file the
  boot script `start_net.sh` sources before dhcpcd; `/etc` is in RAM and does
  not persist). `--remove` undoes it.
- Laptop (once, elevated): `scripts/windows_cable_link.ps1` sets the Ethernet
  adapter's DHCP *Alternate configuration* to `10.47.0.1/24` (used only when no
  DHCP server answers, i.e. on the Pi cable) and widens the Windows firewall
  rules to accept the Pi at `10.47.0.2` as well as its Wi-Fi address.
- Run: `scripts/run_pi.sh --cable --seconds 60` (same as `--lab 10.47.0.1:47470`).
- Windows uses the alternate address after the DHCP timeout (about a minute
  after the cable comes up); `ipconfig` shows `10.47.0.1` on the adapter.

### Link quality: telling bad Wi-Fi from bad code

Symptom: information age of seconds (rising for a few seconds, then dropping at
once) and `STALE_INFO` disarms in a `run_pi.sh` run. Seen once on 2026-12-09
~15:51 ET, over home Wi-Fi, never again afterwards. What was measured:

| When (ET) | Measurement | Result |
| --- | --- | --- |
| 15:51 | `run_pi.sh --host`, 20 s | info age 0.9 s rising to 4.2 s, then 4 ms at t=11 s when a backlog arrived; 3745 of 4924 requests above the 80 ms fade threshold; Pi stayed DISARMED |
| 15:53 | Pi to laptop ping, 30 | avg 230 ms, max 1022 ms |
| 15:53 | Pi to home router ping, 15 | avg 83 ms, max 261 ms (laptop not involved) |
| 22:19 | `tools/udp_rtt.py`, 250 Hz, 30 s, raw UDP | 7500 of 7500 back, p50 3.0, p99 7.3, max 34 ms |
| 22:20 | `run_pi.sh --host`, lab info age, 24 s | p50 4, p99 8, max 36 ms |
| 22:21 | `run_pi.sh --host`, 60 s, Pi's own 1 Hz log | p50 4, p99 8, max 12 ms, 0 fades, 0 disarms |
| 22:24 | same, 60 s | Pi log p50 4, p90 8, p99 44, max 72 ms (two ~100 ms Wi-Fi hiccups, recovered in 1 s); 0 fades, 0 disarms |
| 22:26 | same, 60 s, after the changes below | Pi log p50 4, p90 8, p99 24, max 40 ms; lab view p50 4, p99 28, max 72 ms; 0 fades, 0 disarms; preflight ping avg/max 4.0/4.7 ms |

The slow pings to the router prove the stall was in the Pi's radio hop (the
laptop was on Ethernet), and the same lab process and code gave 4 / 8 ms later,
so the lab (Node event loop, SSE clients) was not the cause. Wi-Fi queues
datagrams during a stall and releases them in a burst; the Pi drains the whole
socket every 4 ms tick (up to 1024 datagrams) and always forwards the newest
echo, so age recovers on the first tick after the burst. A disarm during the
stall is the supervisor doing its job.

To check a link: on the laptop `python qnx/tools/udp_echo.py 47470 120` (lab
link off), on the Pi `python3 tools/udp_rtt.py <laptop-ip> 47470 30 250`.
`run_pi.sh` also pings the laptop first and warns when the average is above
20 ms or the maximum above 100 ms (`LINK_CHECK=0` skips it). The direct cable
(`--cable`) avoids the Wi-Fi hop entirely.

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
