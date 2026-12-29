# Called only from the disposable process lab after six workers are ready.
run_notification_functional_lab(){
 local ok i mode pair recipient accepted_before accepted_after
 test "${MKM_NOTIFICATION_PROCESS_LAB:-0}" = 1
 test "${MKM_NOTIFICATION_FUNCTIONAL_LAB:-0}" = 1
 # Stop digest before seeding a second eligible window; existing incomplete
 # pending run would otherwise block the oldest-first materializer.
 stop_mode digest mkm_notify_digest TERM
 ok=0
 for i in {1..15}; do
  if docker exec "$cid" grep -Fq '"event":"exit"' /tmp/mkm-process-lab/digest.log; then ok=1;break;fi
  sleep 1
 done
 test "$ok" = 1
 sql mikrotik_manager -c "UPDATE public.notification_digest_runs SET status='cancelled' WHERE status='pending'; UPDATE public.notification_email_preferences SET digest_enabled=false,window_start_at=NULL,next_due_at=NULL,next_local_date=NULL WHERE recipient_id IN (SELECT id FROM public.notification_recipients WHERE user_id=900001 AND channel='email')"
 # Synthetic historical timestamps deliberately backdated, as in the
 # approved SQL fixture. Real materializer, adapter, vault and rate limiter.
 node tests/notifications/helpers/functionalDigestSeed.js | sql mikrotik_manager
 docker exec "$cid" rm -f /tmp/mkm-process-lab/digest.pid
 start_mode digest mkm_notify_digest
 wait_sql "SELECT count(*) FROM public.notification_digest_runs WHERE id=910001 AND status='delivered' AND snapshot->>'coverage'='recorded_events_only' AND (snapshot->>'opened')::int=1 AND (snapshot->>'ongoing')::int=1" 1 45
 test "$(docker exec "$cid" grep -Fc '"event":"accepted"' /tmp/mkm-process-lab/digest.log)" = 1
 echo MKM_NOTIFICATION_DIGEST_DELIVERY_OK
 # Accepted email with lost response: real publisher and delivery worker,
 # provider stub throws after acceptance. No automatic retry.
 docker exec "$cid" touch /tmp/mkm-process-lab/lose-email-ack
 sql mikrotik_manager -c "INSERT INTO public.monitoring_events(equipment_id,event_type,severity,message) VALUES(900001,'equipment_unreachable','critical','functional email ambiguity')"
 wait_sql "SELECT count(*) FROM public.notification_outbox o JOIN public.monitoring_events e ON e.id=o.event_id WHERE e.message='functional email ambiguity' AND o.channel='email' AND o.status='dead' AND o.last_error_code='UNKNOWN_OUTCOME' AND o.attempt_count=1" 1 45
 docker exec "$cid" rm /tmp/mkm-process-lab/lose-email-ack
 test "$(docker exec "$cid" grep -Fc '"event":"accepted"' /tmp/mkm-process-lab/email.log)" = 1
 echo MKM_NOTIFICATION_EMAIL_AMBIGUITY_OK
 # Concurrent scope deletion must wait for the actual restricted publisher
 # recipient lock. Use two independent sessions and observe pg_blocking_pids.
 recipient="$(sql mikrotik_manager -Atq -c "SELECT id FROM public.notification_recipients WHERE user_id=900001 AND channel='telegram'")"
 [[ "$recipient" =~ ^[1-9][0-9]*$ ]]
 # Put a queued job on the recipient without allowing sender to claim it.
 stop_mode telegram mkm_notify_telegram TERM
 ok=0
 for i in {1..35}; do
  if docker exec "$cid" grep -Fq '"event":"exit"' /tmp/mkm-process-lab/telegram.log; then ok=1;break;fi
  sleep 1
 done
 test "$ok" = 1
 sql mikrotik_manager -c "INSERT INTO public.notification_outbox(event_id,event_action,channel,recipient_ref,idempotency_key,expires_at) SELECT id,'resolved','telegram','$recipient',repeat('9',64),statement_timestamp()+interval '1 day' FROM public.monitoring_events WHERE message='functional email ambiguity'"
 docker exec -d -u mkm_notify_publish -e PGAPPNAME=mkm-functional-lock "$cid" psql -X -w -h /var/run/postgresql -U mkm_notify_publish -d mikrotik_manager -v ON_ERROR_STOP=1 -c "BEGIN; SELECT public.mkm_notify_lock_recipient($recipient,'telegram',false); SELECT pg_sleep(4); COMMIT;"
 wait_sql "SELECT count(*) FROM pg_stat_activity WHERE application_name='mkm-functional-lock' AND wait_event='PgSleep'" 1 8
 docker exec -d -e PGAPPNAME=mkm-functional-revoke "$cid" psql -X -U postgres -d mikrotik_manager -v ON_ERROR_STOP=1 -c "DELETE FROM public.notification_equipment_scope WHERE recipient_id=$recipient AND equipment_id=900001"
 wait_sql "SELECT count(*) FROM pg_stat_activity WHERE application_name='mkm-functional-revoke' AND cardinality(pg_blocking_pids(pid))>0" 1 3
 wait_sql "SELECT count(*) FROM public.notification_equipment_scope WHERE recipient_id=$recipient AND equipment_id=900001" 0 10
 test "$(sql mikrotik_manager -Atq -c "SELECT count(*) FROM public.notification_outbox WHERE recipient_id=$recipient AND idempotency_key=repeat('9',64) AND status='cancelled' AND lease_token IS NULL")" = 1
 sql mikrotik_manager -c "INSERT INTO public.notification_equipment_scope(recipient_id,equipment_id) VALUES($recipient,900001)"
 test "$(sql mikrotik_manager -Atq -c "SELECT count(*) FROM public.notification_outbox WHERE recipient_id=$recipient AND idempotency_key=repeat('9',64) AND status='cancelled'")" = 1
 echo MKM_NOTIFICATION_CONCURRENT_SCOPE_REVOCATION_OK
 docker exec "$cid" ps -eo pid,user,pcpu,rss,args >"$logs/functional-process-sample.txt"
 for pair in publisher:publish telegram-poll:poll email:email digest:digest maintenance:maintenance; do
  stop_mode "${pair%%:*}" "mkm_notify_${pair#*:}" TERM
 done
 for mode in publisher telegram-poll email digest maintenance; do
  ok=0
  for i in {1..40}; do
   if docker exec "$cid" sh -ec 'p=$(cat "/tmp/mkm-process-lab/$1.pid"); grep -Fq "\"event\":\"exit\",\"mode\":\"$1\",\"pid\":$p," "/tmp/mkm-process-lab/$1.log"' sh "$mode"; then ok=1;break;fi
   sleep 1
  done
  test "$ok" = 1
 done
 collect
 if grep -Eq '"status":"cycle_error"|MKM_PROCESS_LAB_WORKER_FAILED' "$logs"/*.log; then echo 'Unexpected functional worker error' >&2;return 1;fi
 echo MKM_NOTIFICATION_FUNCTIONAL_LAB_OK
}
