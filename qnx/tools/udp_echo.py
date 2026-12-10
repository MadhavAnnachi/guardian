#!/usr/bin/env python3
"""UDP echo responder for measuring the raw Pi <-> laptop round trip, bypassing the lab.

Run on the laptop (Windows firewall: UDP 47470 is already allowed from the Pi):
    python qnx/tools/udp_echo.py 47470 120      # port, seconds
The lab must be OFF (it uses the same port). Pair with udp_rtt.py on the Pi.
"""
import socket, sys, time

port = int(sys.argv[1]) if len(sys.argv) > 1 else 47470
secs = float(sys.argv[2]) if len(sys.argv) > 2 else 120.0
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
s.bind(("0.0.0.0", port))
end = time.time() + secs
n = 0
while time.time() < end:
    s.settimeout(max(0.1, end - time.time()))
    try:
        data, addr = s.recvfrom(2048)
    except socket.timeout:
        continue
    s.sendto(data, addr)
    n += 1
print("echoed", n)