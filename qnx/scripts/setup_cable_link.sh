#!/bin/sh
# Guardian direct-Ethernet link, Pi side. Run once on the Pi (QNX 8.0 image):
#
#   scripts/setup_cable_link.sh            # add the alias now and make it persistent
#   scripts/setup_cable_link.sh --remove   # take it out again
#
# Adds 10.47.0.2/24 as an ALIAS on genet0 (the Ethernet port) so DHCP on genet0
# and Wi-Fi (bcm0) are not affected. The laptop side is 10.47.0.1 (see
# windows_cable_link.ps1).
#
# Persistence: on this image / is an IFS in RAM, so edits under /system/etc are
# lost at reboot. /system/bin/start_net.sh (run by slm after io-sock) sources
# /data/var/etc/settings/network before it starts dhcpcd, and /data is
# persistent, so the alias line goes there. The file is backed up first, the
# line is a single guarded command (never fails the boot), and the result is
# syntax-checked before it replaces the original. The Wi-Fi config
# (/data/var/etc/settings/wpa_supplicant.conf) is never touched.
# Note: /boot/network is only read when it is newer than the /data file.

ADDR=${GUARDIAN_PI_ADDR:-10.47.0.2}
MASK=${GUARDIAN_PI_MASK:-255.255.255.0}
IF=${GUARDIAN_PI_IF:-genet0}
F=/data/var/etc/settings/network
TAG="# Guardian: direct-cable alias"
LINE="ifconfig $IF alias $ADDR netmask $MASK >/dev/null 2>&1 || true"

SUDO=""
[ "$(id -u)" = 0 ] || SUDO="sudo -n"

if [ "$1" = "--remove" ]; then
  $SUDO ifconfig "$IF" -alias "$ADDR" 2>/dev/null
  grep -v -e "$TAG" -e "alias $ADDR" "$F" >/tmp/network.new
  sh -n /tmp/network.new || { echo "setup_cable_link: refusing, syntax check failed" >&2; exit 1; }
  $SUDO cp -p "$F" "$F.bak-guardian-$(date +%Y%m%d%H%M%S)"
  $SUDO sh -c "cat /tmp/network.new >$F"
  rm -f /tmp/network.new
  echo "setup_cable_link: removed"
  exit 0
fi

$SUDO ifconfig "$IF" alias "$ADDR" netmask "$MASK" 2>/dev/null || true

if grep -q "alias $ADDR" "$F" 2>/dev/null; then
  echo "setup_cable_link: $F already has the alias line"
else
  cp "$F" /tmp/network.new
  printf '%s\n%s\n' "$TAG (additive, DHCP unaffected)" "$LINE" >>/tmp/network.new
  sh -n /tmp/network.new || { echo "setup_cable_link: refusing, syntax check failed" >&2; exit 1; }
  $SUDO cp -p "$F" "$F.bak-guardian-$(date +%Y%m%d%H%M%S)"
  $SUDO sh -c "cat /tmp/network.new >$F"
  rm -f /tmp/network.new
  echo "setup_cable_link: added to $F (backup kept next to it)"
fi
ifconfig "$IF" | grep 'inet '