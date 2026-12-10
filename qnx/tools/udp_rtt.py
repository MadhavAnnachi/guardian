#!/usr/bin/env python3
"""Raw UDP round-trip probe, run on the Pi (QNX python3):
    python3 qnx/tools/udp_rtt.py LAPTOP_IP 47470 30 250     # host port seconds rate_hz
Sends 56-byte datagrams at rate_hz, echoed by udp_echo.py on the laptop, and prints
loss, min/p50/p90/p99/max RTT, counts over 80/300/1000 ms and the worst RTT per second.
Healthy home Wi-Fi measured 2026-12-09 22:19 ET: 7500/7500 received, p50 3.0, p99 7.3,
max 34.1 ms at 250 Hz. Seconds-long RTTs here mean the radio, not the Guardian code.
"""
import socket, sys, time

host = sys.argv[1]
port = int(sys.argv[2]) if len(sys.argv) > 2 else 47470
secs = float(sys.argv[3]) if len(sys.argv) > 3 else 30.0
hz = float(sys.argv[4]) if len(sys.argv) > 4 else 250.0
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
s.setblocking(False)
gap = 1.0 / hz
sent, rtts, per = {}, [], {}
i = 0
t_start = time.monotonic()
t_end = t_start + secs
nxt = t_start
while time.monotonic() < t_end + 1.0:
    now = time.monotonic()
    if now < t_end and now >= nxt:
        s.sendto(b"x" * 52 + i.to_bytes(4, "little"), (host, port))
        sent[i] = now
        i += 1
        nxt += gap
    try:
        data, _ = s.recvfrom(2048)
        j = int.from_bytes(data[52:56], "little")
        if j in sent:
            r = (time.monotonic() - sent.pop(j)) * 1000
            rtts.append(r)
            per.setdefault(int(time.monotonic() - t_start), []).append(r)
    except BlockingIOError:
        time.sleep(0.0005)
r = sorted(rtts)


def p(q):
    return r[min(len(r) - 1, int(q * (len(r) - 1)))]


print("sent=%d recv=%d lost=%d" % (i, len(r), i - len(r)))
if r:
    print("rtt ms min=%.1f p50=%.1f p90=%.1f p99=%.1f max=%.1f" % (r[0], p(.5), p(.9), p(.99), r[-1]))
    print("over 80ms: %d  over 300ms: %d  over 1000ms: %d" % (
        sum(1 for x in r if x > 80), sum(1 for x in r if x > 300), sum(1 for x in r if x > 1000)))
    print("worst RTT per second (ms):", " ".join("%d" % max(v) for _, v in sorted(per.items())))