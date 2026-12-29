# Sourced ONLY by test-primary-database-security.sh inside its existing
# disposable container lifecycle. No standalone execution or host services.
run_notification_process_lab(){
 test "${MKM_NOTIFICATION_PROCESS_LAB:-0}" = 1
 test -n "$cid"
 test "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$cid")" = none
 test "$(docker inspect -f '{{.HostConfig.AutoRemove}}' "$cid")" = true
 test ! -e .env
 local nodebin logs mode role pid i ok
 nodebin="$(readlink -f "$(command -v node)")"
 logs="$(mktemp -d /tmp/mkm-notify-process-lab.XXXXXX)"
 echo "Process lab logs: $logs"
 # Host Node binary must be compatible with the container libc; no image
 # pulls, host socket bind mounts or installation of host OS identities.
 docker exec "$cid" mkdir -p /tmp/mkm-process-lab /opt/mkm-process-lab
 docker cp "$nodebin" "$cid:/usr/local/bin/mkm-lab-node"
 docker cp src "$cid:/opt/mkm-process-lab/src"
 docker cp tests/notifications/helpers "$cid:/opt/mkm-process-lab/helpers-tmp"
 docker exec "$cid" mkdir -p /opt/mkm-process-lab/tests/notifications
 docker exec "$cid" mv /opt/mkm-process-lab/helpers-tmp /opt/mkm-process-lab/tests/notifications/helpers
 docker cp node_modules "$cid:/opt/mkm-process-lab/node_modules"
 docker exec "$cid" sh -ec 'printf "%s\n" MKM_DISPOSABLE_PROCESS_LAB_V1 >/tmp/mkm-process-lab-marker; chmod 444 /tmp/mkm-process-lab-marker; chmod 1777 /tmp/mkm-process-lab; chmod -R a+rX /opt/mkm-process-lab; /usr/local/bin/mkm-lab-node --version'
 node tests/notifications/helpers/processLabSeed.js | sql mikrotik_manager
 start_mode(){
  local mode="$1" role="$2"
  docker exec -d -u "$role" "$cid" sh -c 'exec /usr/local/bin/mkm-lab-node /opt/mkm-process-lab/tests/notifications/helpers/processLabWorker.js "$1" >>"/tmp/mkm-process-lab/$1.log" 2>&1' sh "$mode"
 }
 stop_mode(){
  local mode="$1" role="$2" sig="$3"
  docker exec -u "$role" "$cid" sh -ec 'pid=$(cat "/tmp/mkm-process-lab/$1.pid"); case "$pid" in *[!0-9]*|"") exit 1;; esac; kill "-$2" "$pid"' sh "$mode" "$sig"
 }
 collect(){
  for mode in publisher telegram telegram-poll email digest maintenance; do
   docker cp "$cid:/tmp/mkm-process-lab/$mode.log" "$logs/$mode.log" 2>/dev/null || true
  done
 }
 for pair in publisher:publish telegram:telegram telegram-poll:poll email:email digest:digest maintenance:maintenance; do
  mode="${pair%%:*}"; role="mkm_notify_${pair#*:}"
  start_mode "$mode" "$role"
 done
 ok=0
 for i in {1..30}; do
  if docker exec "$cid" sh -ec 'for m in publisher telegram telegram-poll email digest maintenance; do grep -q "\x22event\x22:\x22ready\x22" "/tmp/mkm-process-lab/$m.log" || exit 1; done'; then ok=1;break;fi
  sleep 1
 done
 if [[ "$ok" != 1 ]]; then collect; echo 'Process readiness failed' >&2; return 1;fi
 sql mikrotik_manager -c "INSERT INTO public.monitoring_events(equipment_id,event_type,severity,message) VALUES(900001,'equipment_unreachable','critical','process lab incident')"
 ok=0
 for i in {1..45}; do
  if [[ "$(sql mikrotik_manager -Atq -c "SELECT count(*) FROM public.notification_outbox WHERE status='delivered'")" = 2 ]] &&
     [[ "$(sql mikrotik_manager -Atq -c "SELECT count(*) FROM public.telegram_update_receipts WHERE bot_id=12345 AND update_id=70001")" = 1 ]] &&
     [[ "$(sql mikrotik_manager -Atq -c "SELECT count(*) FROM public.notification_digest_runs WHERE status='pending'")" = 1 ]]; then ok=1;break;fi
  sleep 1
 done
 if [[ "$ok" != 1 ]]; then collect; echo 'Process delivery/schedule failed' >&2; return 1;fi
 # Abrupt poller restart: replay must not duplicate durable receipt.
 stop_mode telegram-poll mkm_notify_poll KILL
 start_mode telegram-poll mkm_notify_poll
 sleep 4
 test "$(sql mikrotik_manager -Atq -c "SELECT count(*) FROM public.telegram_update_receipts WHERE bot_id=12345 AND update_id=70001")" = 1
 test "$(sql mikrotik_manager -Atq -c "SELECT count(*) FROM public.notification_outbox WHERE status='delivered'")" = 2
 # Sample processes, not a benchmark or a claim about production systemd.
 docker exec "$cid" ps -eo pid,user,pcpu,rss,args >"$logs/process-sample.txt"
 for pair in publisher:publish telegram:telegram telegram-poll:poll email:email digest:digest maintenance:maintenance; do
  stop_mode "${pair%%:*}" "mkm_notify_${pair#*:}" TERM
 done
 ok=0
 for i in {1..40}; do
  if docker exec "$cid" sh -ec 'for m in publisher telegram telegram-poll email digest maintenance; do grep -q "\x22event\x22:\x22exit\x22" "/tmp/mkm-process-lab/$m.log" || exit 1; done'; then ok=1;break;fi
  sleep 1
 done
 collect
 test "$ok" = 1
 # Do not accept a false green on a supervisor silently retrying errors.
 if grep -Eq '"status":"cycle_error"|MKM_PROCESS_LAB_WORKER_FAILED' "$logs"/*.log; then echo 'Unexpected worker error' >&2; return 1;fi
 echo MKM_NOTIFICATION_PROCESS_SMOKE_OK
}
