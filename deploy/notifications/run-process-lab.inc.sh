# Sourced ONLY by test-primary-database-security.sh inside its existing
# disposable container lifecycle. No standalone execution or host services.
run_notification_process_lab(){
 test "${MKM_NOTIFICATION_PROCESS_LAB:-0}" = 1
 test -n "$cid"
 test "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$cid")" = none
 test "$(docker inspect -f '{{.HostConfig.AutoRemove}}' "$cid")" = true
 test ! -e .env
 local nodebin logs mode role pid i ok pair oldpid newpid
 nodebin="$(readlink -f "$(command -v node)")"
 logs="$(mktemp -d /tmp/mkm-notify-process-lab.XXXXXX)"
 echo "Process lab logs: $logs"
 # Host Node binary must be compatible with the container libc; no image
 # pulls, host socket bind mounts or installation of host OS identities.
 docker exec "$cid" mkdir -p /tmp/mkm-process-lab /opt/mkm-process-lab
 docker cp "$nodebin" "$cid:/usr/local/bin/mkm-lab-node"
 # Supply only libatomic if the image lacks it. Keep host libraries out of
 # PostgreSQL's search path; never copy/replace libc or the dynamic loader.
 local atomic_source initial_ldd host_ldd
 echo '===== NODE NATIVE PREFLIGHT ====='
 docker exec "$cid" mkdir -p /opt/mkm-lab-native
 # ldd may itself return nonzero for missing dependencies. Capture its
 # entire output before matching, rather than pipefail/SIGPIPE in a probe.
 initial_ldd="$(docker exec "$cid" ldd /usr/local/bin/mkm-lab-node 2>&1)" || true
 printf '%s\n' "$initial_ldd" | tee "$logs/node-native-initial.log"
 if [[ "$initial_ldd" == *'libatomic.so.1 => not found'* ]]; then
  host_ldd="$(ldd "$nodebin")"
  atomic_source="$(awk '$1=="libatomic.so.1" && $2=="=>" && $3 ~ /^\// && !found {print $3;found=1}' <<<"$host_ldd")"
  if [[ -z "$atomic_source" ]]; then
   atomic_source="$(ldconfig -p | awk '$1=="libatomic.so.1" && /x86-64/ && !found {print $NF;found=1}')"
  fi
  if [[ -z "$atomic_source" ]]; then echo 'Host libatomic not found' >&2;return 1;fi
  atomic_source="$(readlink -f "$atomic_source")"
  test -f "$atomic_source"
  docker cp "$atomic_source" "$cid:/opt/mkm-lab-native/libatomic.so.1"
  docker exec "$cid" chmod 644 /opt/mkm-lab-native/libatomic.so.1
 fi

 # A full loader check reports any remaining incompatibility explicitly.
 docker exec -e LD_LIBRARY_PATH=/opt/mkm-lab-native "$cid" ldd /usr/local/bin/mkm-lab-node | tee "$logs/node-native-dependencies.log"
 if grep -F 'not found' "$logs/node-native-dependencies.log"; then
  echo 'Node native dependencies incompatible with disposable image' >&2
  return 1
 fi
 docker exec -e LD_LIBRARY_PATH=/opt/mkm-lab-native "$cid" /usr/local/bin/mkm-lab-node --version

 docker cp src "$cid:/opt/mkm-process-lab/src"
 docker cp tests/notifications/helpers "$cid:/opt/mkm-process-lab/helpers-tmp"
 docker exec "$cid" mkdir -p /opt/mkm-process-lab/tests/notifications
 docker exec "$cid" mv /opt/mkm-process-lab/helpers-tmp /opt/mkm-process-lab/tests/notifications/helpers
 docker cp node_modules "$cid:/opt/mkm-process-lab/node_modules"
 docker exec "$cid" sh -ec 'printf "%s\n" MKM_DISPOSABLE_PROCESS_LAB_V1 >/tmp/mkm-process-lab-marker; chmod 444 /tmp/mkm-process-lab-marker; chmod 1777 /tmp/mkm-process-lab; chmod -R a+rX /opt/mkm-process-lab'
 docker exec -e LD_LIBRARY_PATH=/opt/mkm-lab-native -u mkm_notify_publish "$cid" sh -ec 'cd /opt/mkm-process-lab; /usr/local/bin/mkm-lab-node -e "require(\"pg\")"'
 if [[ "${MKM_NOTIFICATION_ENROLLMENT_LAB:-0}" = 1 ]]; then
  source deploy/notifications/run-enrollment-integration.inc.sh
  run_enrollment_integration_lab
  return
 fi
 node tests/notifications/helpers/processLabSeed.js | sql mikrotik_manager
 start_mode(){
  local mode="$1" role="$2"
  docker exec -d -e LD_LIBRARY_PATH=/opt/mkm-lab-native -u "$role" "$cid" sh -c 'exec /usr/local/bin/mkm-lab-node /opt/mkm-process-lab/tests/notifications/helpers/processLabWorker.js "$1" >>"/tmp/mkm-process-lab/$1.log" 2>&1' sh "$mode"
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
 ready_mode(){
  local m="$1"
  docker exec "$cid" sh -ec 'p=$(cat "/tmp/mkm-process-lab/$1.pid"); kill -0 "$p"; grep -Fq "\"event\":\"ready\",\"mode\":\"$1\",\"pid\":$p}" "/tmp/mkm-process-lab/$1.log"' sh "$m"
 }
 wait_sql(){
  local query="$1" expected="$2" seconds="$3" j
  for ((j=0;j<seconds;j++)); do
   if [[ "$(sql mikrotik_manager -Atq -c "$query")" = "$expected" ]]; then return 0; fi
   sleep 1
  done
  collect; echo "Process lab assertion timed out: $query" >&2; return 1
 }
 for pair in publisher:publish telegram:telegram telegram-poll:poll email:email digest:digest maintenance:maintenance; do
  mode="${pair%%:*}"; role="mkm_notify_${pair#*:}"
  start_mode "$mode" "$role"
 done
 for mode in publisher telegram telegram-poll email digest maintenance; do
  ok=0
  for i in {1..30}; do if ready_mode "$mode"; then ok=1;break;fi;sleep 1;done
  if [[ "$ok" != 1 ]]; then collect; echo "Readiness failed: $mode" >&2;return 1;fi
 done
 if [[ "${MKM_NOTIFICATION_FUNCTIONAL_LAB:-0}" = 1 ]]; then
  source deploy/notifications/run-functional-lab.inc.sh
  run_notification_functional_lab
  return
 fi
 sql mikrotik_manager -c "INSERT INTO public.monitoring_events(equipment_id,event_type,severity,message) VALUES(900001,'equipment_unreachable','critical','process lab incident')"
 wait_sql "SELECT count(*) FROM public.notification_outbox WHERE status='delivered'" 2 45
 wait_sql "SELECT count(*) FROM public.telegram_update_receipts WHERE bot_id=12345 AND update_id=70001" 1 20
 wait_sql "SELECT count(*) FROM public.notification_digest_runs WHERE status='pending'" 1 20
 # Real kill and restart; verify a new PID and actual replay rather than
 # merely checking that an existing receipt is still present.
 oldpid="$(docker exec "$cid" cat /tmp/mkm-process-lab/telegram-poll.pid)"
 stop_mode telegram-poll mkm_notify_poll KILL
 start_mode telegram-poll mkm_notify_poll
 ok=0
 for i in {1..30}; do
  newpid="$(docker exec "$cid" cat /tmp/mkm-process-lab/telegram-poll.pid)"
  if [[ "$newpid" != "$oldpid" ]] && ready_mode telegram-poll; then ok=1;break;fi
  sleep 1
 done
 test "$ok" = 1
 wait_sql "SELECT count(*) FROM public.telegram_update_receipts WHERE bot_id=12345 AND update_id=70001" 1 10
 # Kill Telegram after simulated provider acceptance, before database ACK.
 # Telegram is intentionally at-least-once: second acceptance is expected.
 docker exec "$cid" touch /tmp/mkm-process-lab/hold-telegram
 sql mikrotik_manager -c "UPDATE public.monitoring_events SET resolved_at=clock_timestamp() WHERE equipment_id=900001 AND event_type='equipment_unreachable' AND resolved_at IS NULL"
 ok=0
 for i in {1..25}; do
  if docker exec "$cid" grep -Fq '"event":"held_after_accept"' /tmp/mkm-process-lab/telegram.log; then ok=1;break;fi
  sleep 1
 done
 if [[ "$ok" != 1 ]]; then collect; echo 'No simulated acceptance before crash' >&2;return 1;fi
 stop_mode telegram mkm_notify_telegram KILL
 docker exec "$cid" rm /tmp/mkm-process-lab/hold-telegram
 # Time acceleration only in disposable DB: expire the actual abandoned lease.
 test "$(sql mikrotik_manager -Atq -c "SELECT count(*) FROM public.notification_outbox WHERE channel='telegram' AND event_action='resolved' AND status='leased'")" = 1
 sql mikrotik_manager -c "UPDATE public.notification_outbox SET lease_until=statement_timestamp()-interval '1 second' WHERE channel='telegram' AND event_action='resolved' AND status='leased'"
 start_mode telegram mkm_notify_telegram
 wait_sql "SELECT count(*) FROM public.notification_outbox WHERE channel='telegram' AND event_action='resolved' AND status='delivered' AND attempt_count=2" 1 30
 wait_sql "SELECT count(*) FROM public.notification_outbox WHERE status='delivered'" 4 30
 test "$(docker exec "$cid" grep -Fc '"event":"accepted"' /tmp/mkm-process-lab/telegram.log)" = 3
 echo MKM_NOTIFICATION_CRASH_RECLAIM_OK
 # One recipient per channel, 100 distinct equipment failures. The
 # per-recipient hourly budget must defer rather than discard work.
 sql mikrotik_manager < tests/notifications/processLabLoad.primary.postgres.sql
 wait_sql "SELECT count(*) FROM public.notification_transition_inbox WHERE equipment_id BETWEEN 900100 AND 900199 AND status='processed'" 100 90
 wait_sql "SELECT count(*) FROM public.notification_outbox o JOIN public.monitoring_events e ON e.id=o.event_id WHERE e.equipment_id BETWEEN 900100 AND 900199" 200 10
 # Allow queue to converge to future scheduled retries without burning attempts.
 wait_sql "SELECT count(*) FROM public.notification_outbox o JOIN public.monitoring_events e ON e.id=o.event_id WHERE e.equipment_id BETWEEN 900100 AND 900199 AND (o.status='delivered' OR (o.status='queued' AND o.attempt_count=0 AND o.next_attempt_at>statement_timestamp()))" 200 120
 sql mikrotik_manager -c "SELECT channel,status,count(*) FROM public.notification_outbox GROUP BY channel,status ORDER BY channel,status"
 # Fixed-window boundaries may permit more deliveries across windows;
 # require actual deferral on both channels, not an exact wall-clock count.
 test "$(sql mikrotik_manager -Atq -c "SELECT count(DISTINCT channel) FROM public.notification_outbox WHERE status='queued' AND attempt_count=0 AND next_attempt_at>statement_timestamp()")" = 2
 echo MKM_NOTIFICATION_STORM_DEFERRED_OK
 # Exercise a real postmaster stop/start after the load has settled.
 # Freeze provider budgets so no new external acceptance is expected during
 # outage; these pause values are committed durable state, not mock memory.
 collect
 if grep -Eq '"status":"cycle_error"|MKM_PROCESS_LAB_WORKER_FAILED' "$logs"/*.log; then echo 'Unexpected pre-restart worker error' >&2; return 1;fi
 sql mikrotik_manager -c "SELECT public.mkm_notify_pause_email(300),public.mkm_notify_pause_telegram(300)"
 local before_start before_state after_state mode_pid mode_lines
 before_start="$(sql mikrotik_manager -Atq -c 'SELECT pg_postmaster_start_time()')"
 # Snapshot stable durable identities/counters, not lease scheduling metadata.
 durable_state(){
  sql mikrotik_manager -Atq -c "SELECT jsonb_build_object(
   'outbox',(SELECT count(*) FROM public.notification_outbox),
   'delivered',(SELECT count(*) FROM public.notification_outbox WHERE status='delivered'),
   'receipts',(SELECT count(*) FROM public.telegram_update_receipts),
   'digests',(SELECT count(*) FROM public.notification_digest_runs),
   'buckets',(SELECT jsonb_agg(to_jsonb(b) ORDER BY bucket_key) FROM public.notification_rate_buckets b),
   'pauses',(SELECT jsonb_agg(to_jsonb(p) ORDER BY channel) FROM public.notification_provider_pause p))"
 }
 before_state="$(durable_state)"
 declare -A restart_pids restart_lines
 for mode in publisher telegram telegram-poll email digest maintenance; do
  restart_pids[$mode]="$(docker exec "$cid" cat "/tmp/mkm-process-lab/$mode.pid")"
 done
 # Start a real uncommitted transaction and wait for its sleep statement.
 # The fixture must disappear on fast shutdown; no provider calls involved.
 docker exec -d -e PGAPPNAME=mkm-lab-uncommitted "$cid" psql -X -U postgres -d mikrotik_manager -v ON_ERROR_STOP=1 -c "BEGIN; INSERT INTO public.users(username,password_hash) VALUES('mkm-restart-uncommitted','fixture'); SELECT pg_sleep(120); COMMIT;"
 wait_sql "SELECT count(*) FROM pg_stat_activity WHERE application_name='mkm-lab-uncommitted' AND wait_event='PgSleep'" 1 15
 docker exec -u postgres "$cid" sh -ec 'pg_ctl -D "$PGDATA" -m fast -w -t 30 stop'
 if docker exec "$cid" pg_isready -h /var/run/postgresql -U postgres >/dev/null 2>&1; then echo 'PostgreSQL still accepting connections' >&2; return 1;fi
 sleep 8
 for mode in publisher telegram telegram-poll email digest maintenance; do
  test "$(docker exec "$cid" cat "/tmp/mkm-process-lab/$mode.pid")" = "${restart_pids[$mode]}"
  ready_mode "$mode"
 done
 docker exec "$cid" grep -Fq '"status":"cycle_error"' /tmp/mkm-process-lab/publisher.log
 docker exec -u postgres "$cid" sh -ec 'pg_ctl -D "$PGDATA" -l "$PGDATA/mkm-process-restart.log" -w -t 30 start'
 test "$(sql mikrotik_manager -Atq -c 'SELECT pg_postmaster_start_time()')" != "$before_start"
 test "$(sql mikrotik_manager -Atq -c "SELECT count(*) FROM public.users WHERE username='mkm-restart-uncommitted'")" = 0
 after_state="$(durable_state)"
 test "$after_state" = "$before_state"
 # Require a fresh successful cycle from each original process after restart.
 # Maintenance can sleep for 60 seconds; allow a full cycle plus backoff.
 for mode in publisher telegram telegram-poll email digest maintenance; do
  restart_lines[$mode]="$(docker exec "$cid" sh -c 'wc -l < "/tmp/mkm-process-lab/$1.log"' sh "$mode")"
 done
 for mode in publisher telegram telegram-poll email digest maintenance; do
  ok=0
  for i in {1..90}; do
   if docker exec "$cid" sh -ec 'tail -n "+$2" "/tmp/mkm-process-lab/$1.log" | grep -Eq "$3"' sh "$mode" "$((restart_lines[$mode]+1))" '"status":"(idle|polled|completed|scope_unavailable|pending|queued|delivered|unavailable)"'; then ok=1;break;fi
   sleep 1
  done
  if [[ "$ok" != 1 ]]; then collect; echo "No successful post-restart cycle: $mode" >&2;return 1;fi
  test "$(docker exec "$cid" cat "/tmp/mkm-process-lab/$mode.pid")" = "${restart_pids[$mode]}"
  ready_mode "$mode"
 done
 echo MKM_NOTIFICATION_POSTGRES_RESTART_OK
 # Sample processes, not a benchmark or a claim about production systemd.
 docker exec "$cid" ps -eo pid,user,pcpu,rss,args >"$logs/process-sample.txt"
 for pair in publisher:publish telegram:telegram telegram-poll:poll email:email digest:digest maintenance:maintenance; do
  stop_mode "${pair%%:*}" "mkm_notify_${pair#*:}" TERM
 done
 ok=0
 for i in {1..40}; do
  if docker exec "$cid" sh -ec 'for m in publisher telegram telegram-poll email digest maintenance; do p=$(cat "/tmp/mkm-process-lab/$m.pid"); grep -Fq "\"event\":\"exit\",\"mode\":\"$m\",\"pid\":$p," "/tmp/mkm-process-lab/$m.log" || exit 1; done'; then ok=1;break;fi
  sleep 1
 done
 collect
 test "$ok" = 1
 # Do not accept a false green on a supervisor silently retrying errors.
 if grep -Fq 'MKM_PROCESS_LAB_WORKER_FAILED' "$logs"/*.log; then echo 'Unexpected worker exit' >&2; return 1;fi
 # Outage errors are expected. Reject new cycle errors after each mode
 # has demonstrated recovery (the preceding recovery assertions are mandatory).
 for mode in publisher telegram telegram-poll email digest maintenance; do
  if tail -n "+$((restart_lines[$mode]+1))" "$logs/$mode.log" | grep -Fq '"status":"cycle_error"'; then
   # A retry immediately after start is legitimate; the final successful
   # cycle must occur after the last cycle error.
   node -e 'const fs=require("node:fs");const rows=fs.readFileSync(process.argv[1],"utf8").trim().split("\n").map(JSON.parse).filter(r=>r.event==="cycle"&&!["started","stopped"].includes(r.status));if(!rows.length||["cycle_error","backoff"].includes(rows.at(-1).status))process.exit(1)' "$logs/$mode.log"
  fi
 done
 echo MKM_NOTIFICATION_PROCESS_SMOKE_OK
}
