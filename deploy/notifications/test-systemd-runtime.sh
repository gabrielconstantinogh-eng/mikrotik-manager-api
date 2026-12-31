#!/usr/bin/env bash
# Transient synthetic units only. No service installation, database or network.
set -Eeuo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test ! -e .env
test -z "$(git status --porcelain)"
test "$(cat /proc/1/comm)" = systemd
command -v systemd-run >/dev/null
command -v journalctl >/dev/null
tag="mkm-notify-probe-$(openssl rand -hex 6)"
lab="$(mktemp -d /run/mkm-notify-probe.XXXXXX)"
logs="$(mktemp -d /tmp/mkm-notify-systemd.XXXXXX)"
units=()
cleanup(){
 for u in "${units[@]}"; do
  journalctl -u "$u" --no-pager -o cat >"$logs/$u.log" 2>/dev/null || true
  systemctl stop "$u" >/dev/null 2>&1 || true
  systemctl reset-failed "$u" >/dev/null 2>&1 || true
 done
 rm -rf -- "$lab"
 echo "Systemd probe logs: $logs"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
chmod 755 "$lab"
install -m 644 tests/notifications/helpers/systemdProbe.js "$lab/probe.js"
printf '%s\n' synthetic-systemd-probe >"$lab/credential"
nodebin="$(readlink -f "$(command -v node)")"
test -x "$nodebin"
# Only the safe subset is copied from the actual unit. Identity, filesystem
# path, network isolation, credentials and ExecStart are lab substitutions.
start_probe(){
 local mode="$1" scenario="$2" u="$tag-$1-$2.service" line
 local template="deploy/notifications/mikrotik-notification-$mode.service"
 if [[ "$mode" = enrollment ]]; then template=deploy/notifications/mikrotik-enrollment-broker.service; fi
 local -a props=()
 while IFS= read -r line; do
  case "$line" in
   NoNewPrivileges=*|CapabilityBoundingSet=*|AmbientCapabilities=*|ProtectSystem=*|ProtectHome=*|ProtectKernelTunables=*|ProtectKernelModules=*|ProtectKernelLogs=*|ProtectControlGroups=*|ProtectClock=*|PrivateTmp=*|PrivateDevices=*|RestrictNamespaces=*|RestrictSUIDSGID=*|RestrictRealtime=*|LockPersonality=*|LimitCORE=*|MemoryMax=*|CPUQuota=*|TasksMax=*|Restart=*|RestartPreventExitStatus=*|RestartSec=*|TimeoutStopSec=*|KillSignal=*|UMask=*|UnsetEnvironment=*) props+=("--property=$line");;
  esac
 done <"$template"
 while IFS= read -r line; do
  [[ "$line" = LoadCredential=* ]] || continue
  line="${line#LoadCredential=}"
  props+=("--property=LoadCredential=${line%%:*}:$lab/credential")
 done <"$template"
 units+=("$u")
 systemd-run --quiet --unit="$u" --property=DynamicUser=yes \
  --property=PrivateNetwork=yes --property=RestrictAddressFamilies=AF_UNIX \
  --property="WorkingDirectory=$lab" --setenv=MKM_NOTIFICATION_ENABLED=0 \
  --setenv=PGPASSWORD=synthetic --setenv=JWT_SECRET=synthetic \
  "${props[@]}" "$nodebin" "$lab/probe.js" "$mode" "$scenario"
}
for mode in publisher telegram telegram-poll email digest maintenance enrollment; do
 start_probe "$mode" normal
done
for mode in publisher telegram telegram-poll email digest maintenance enrollment; do
 u="$tag-$mode-normal.service"
 ok=0
 for i in {1..20}; do
  if systemctl is-active --quiet "$u" && journalctl -u "$u" --no-pager -o cat | grep -F '"event":"probe_ready"' >/dev/null; then ok=1;break;fi
  sleep 1
 done
 test "$ok" = 1
 test "$(systemctl show "$u" -p DynamicUser --value)" = yes
 test "$(systemctl show "$u" -p NoNewPrivileges --value)" = yes
 systemctl show "$u" -p MainPID -p MemoryCurrent -p CPUUsageNSec -p TasksCurrent -p MemoryMax -p CPUQuotaPerSecUSec >"$logs/$mode.resources"
 systemctl stop "$u"
 journalctl -u "$u" --no-pager -o cat | grep -F '"event":"probe_stopped"' >/dev/null
done
start_probe maintenance configuration-error
u="$tag-maintenance-configuration-error.service"
ok=0
for i in {1..20}; do
 if [[ "$(systemctl show "$u" -p ExecMainStatus --value)" = 78 ]] && [[ "$(systemctl show "$u" -p ActiveState --value)" = failed ]]; then ok=1;break;fi
 sleep 1
done
test "$ok" = 1
sleep 11
test "$(systemctl show "$u" -p NRestarts --value)" = 0
echo MKM_NOTIFICATION_SYSTEMD_PROBE_OK
