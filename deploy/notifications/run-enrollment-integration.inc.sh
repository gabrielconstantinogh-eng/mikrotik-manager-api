# Only sourced from the disposable process harness after copying Node/src.
run_enrollment_integration_lab(){
 test "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$cid")" = none
 test "${MKM_NOTIFICATION_ENROLLMENT_LAB:-0}" = 1
 local d=/tmp/mkm-enrollment-integration i ready=0 pair
 echo '===== ENROLLMENT LAB IDENTITIES ====='
 docker exec "$cid" sh -ec '
  id mikrotik_manager >/dev/null 2>&1 || useradd -M -s /usr/sbin/nologin mikrotik_manager
  groupadd mkm_enrollment_fixture
  usermod -aG mkm_enrollment_fixture mikrotik_manager
  usermod -aG mkm_enrollment_fixture mkm_notify_enroll
  usermod -aG mkm_enrollment_fixture mkm_notify_poll
  mkdir /tmp/mkm-enrollment-integration
  chown mkm_notify_enroll:mkm_enrollment_fixture /tmp/mkm-enrollment-integration
  chmod 2750 /tmp/mkm-enrollment-integration
  printf "%s\n" "local mikrotik_manager mikrotik_manager peer" > "$PGDATA/pg_hba.conf.new"
  cat "$PGDATA/pg_hba.conf" >> "$PGDATA/pg_hba.conf.new"
  cat "$PGDATA/pg_hba.conf.new" > "$PGDATA/pg_hba.conf"; rm "$PGDATA/pg_hba.conf.new"
 '
 sql postgres -c 'SELECT pg_reload_conf()'
 test "$(peer mikrotik_manager mikrotik_manager mikrotik_manager -Atq -c 'SELECT current_user')" = mikrotik_manager
 sql mikrotik_manager <<'SQL'
 INSERT INTO public.users(id,username,password_hash) OVERRIDING SYSTEM VALUE VALUES(930001,'enrollment-lab-a','fixture'),(930002,'enrollment-lab-b','fixture');
 INSERT INTO public.user_sessions(id,user_id,refresh_token_hash,expires_at) OVERRIDING SYSTEM VALUE VALUES(930001,930001,'enrollment-lab-a',now()+interval '1 hour'),(930002,930002,'enrollment-lab-b',now()+interval '1 hour');
 INSERT INTO public.equipments(id,name,host,username) OVERRIDING SYSTEM VALUE VALUES(930001,'enrollment-lab','192.0.2.95','fixture');
 INSERT INTO public.monitoring_settings(equipment_id,enabled,password_ciphertext,password_nonce,password_auth_tag) VALUES(930001,true,decode('01','hex'),decode(repeat('11',12),'hex'),decode(repeat('22',16),'hex'));
SQL
 if [[ "${MKM_NOTIFICATION_RELAY_SHUTDOWN_LAB:-0}" = 1 ]]; then
  test "${MKM_NOTIFICATION_LIVE_LAB:-0}" = 0
  node tests/notifications/helpers/liveRelayShutdownLab.js "$cid"
  return
 fi
 if [[ "${MKM_NOTIFICATION_LIVE_LAB:-0}" = 1 ]]; then
  source deploy/notifications/run-live-provider.inc.sh
  run_live_provider_lab
  return
 fi
 docker exec -d -e LD_LIBRARY_PATH=/opt/mkm-lab-native -u mkm_notify_enroll "$cid" sh -c 'umask 027; exec /usr/local/bin/mkm-lab-node /opt/mkm-process-lab/tests/notifications/helpers/enrollmentIntegrationLab.js broker >/tmp/mkm-enrollment-integration/broker.log 2>&1'
 for i in {1..25};do
  if docker exec "$cid" test -S "$d/broker.sock" && docker exec "$cid" grep -q MKM_ENROLLMENT_BROKER_READY "$d/broker.log";then ready=1;break;fi
  sleep 1
 done
 if [[ "$ready" != 1 ]]; then docker exec "$cid" cat "$d/broker.log" >&2 || true; echo "Enrollment broker readiness failed" >&2; return 1; fi
 echo MKM_ENROLLMENT_BROKER_READY
 if [[ "${MKM_NOTIFICATION_INTERACTIVE_LAB:-0}" = 1 ]]; then
  source deploy/notifications/run-interactive-enrollment.inc.sh
  run_interactive_enrollment_lab
  return
 fi
 for pair in mkm_notify_email:deny mikrotik_manager:api mkm_notify_poll:poll;do
  echo "===== ENROLLMENT LAB ${pair#*:} ====="
  docker exec -e LD_LIBRARY_PATH=/opt/mkm-lab-native -u "${pair%%:*}" "$cid" /usr/local/bin/mkm-lab-node /opt/mkm-process-lab/tests/notifications/helpers/enrollmentIntegrationLab.js "${pair#*:}"
 done
 test "$(sql mikrotik_manager -Atq -c "SELECT count(*) FROM public.notification_recipients WHERE user_id=930001 AND channel='telegram' AND status='verified' AND NOT enabled")" = 1
 if [[ "${MKM_NOTIFICATION_FINAL_LAB:-0}" = 1 ]]; then
  echo '===== ENROLLMENT RENEWAL REGRESSION ====='
  docker exec -e LD_LIBRARY_PATH=/opt/mkm-lab-native -u mikrotik_manager "$cid" /usr/local/bin/mkm-lab-node /opt/mkm-process-lab/tests/notifications/helpers/enrollmentIntegrationLab.js renewPrepare
  # Expire ONLY the disposable pending fixture, preserve proof lifetime
  # invariant by shifting both timestamps; reset the test rate buckets
  # only for this isolated DB to model passage of the cooldown window.
  test "$(sql mikrotik_manager -Atq -c "SELECT count(*) FROM public.notification_recipients WHERE user_id=930001 AND channel='email' AND status='pending'")" = 1
  sql mikrotik_manager -c "UPDATE public.notification_recipient_proofs p SET created_at=statement_timestamp()-interval '11 minutes',expires_at=statement_timestamp()-interval '1 minute' FROM public.notification_recipients r WHERE r.id=p.recipient_id AND r.user_id=930001 AND r.channel='email' AND r.status='pending'"
  sql mikrotik_manager -c "DELETE FROM public.notification_rate_buckets"
  docker exec -e LD_LIBRARY_PATH=/opt/mkm-lab-native -u mikrotik_manager "$cid" /usr/local/bin/mkm-lab-node /opt/mkm-process-lab/tests/notifications/helpers/enrollmentIntegrationLab.js renewConfirm
  echo MKM_NOTIFICATION_FINAL_LAB_OK
 fi
 echo MKM_NOTIFICATION_ENROLLMENT_INTEGRATION_OK
}
