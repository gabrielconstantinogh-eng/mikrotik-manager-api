# Sourced only by network-none disposable lab. No production paths.
run_live_provider_lab(){
 test "${MKM_NOTIFICATION_INTERACTIVE_LAB:-0}" = 1
 test "${MKM_NOTIFICATION_LIVE_LAB:-0}" = 1
 test -t 0
 set +x
 local token brevo sender recipient password hash i ready=0
 live_dir="$(mktemp -d /tmp/mkm-live-provider.XXXXXX)"
 read -rsp 'Token Telegram exclusivo de laboratório: ' token; echo
 read -rsp 'Chave API Brevo: ' brevo; echo
 read -rp 'Remetente Brevo validado: ' sender
 read -rp 'Seu e-mail de destino para homologação: ' recipient
 [[ "$token" =~ ^[1-9][0-9]{4,19}:[A-Za-z0-9_-]{20,100}$ ]]
 printf '%s\n' "$token" >"$live_dir/telegram-token"
 printf '%s\n' "${token%%:*}" >"$live_dir/telegram-bot-id"
 printf '%s\n' "$brevo" >"$live_dir/brevo-key"
 printf '%s\n' "$sender" >"$live_dir/brevo-sender"
 unset token brevo sender
 openssl rand -base64 32 >"$live_dir/vault-encryption"
 openssl rand -base64 32 >"$live_dir/vault-lookup"
 openssl rand -hex 16 >"$live_dir/pair"
 env -u NODE_OPTIONS -u NODE_PATH -u NODE_EXTRA_CA_CERTS -u NODE_TLS_REJECT_UNAUTHORIZED -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u http_proxy -u https_proxy -u all_proxy node tests/notifications/helpers/liveProviderHost.js "$cid" "$live_dir" "$recipient" "$live_dir/ready" &
 live_pid=$!
 for i in {1..240};do
  if [[ -f "$live_dir/ready" ]];then ready=1;break;fi
  kill -0 "$live_pid" 2>/dev/null || return 1
  sleep 1
 done
 test "$ready" = 1
 # Actual broker socket ACL check using the already-reviewed deny fixture.
 docker exec -e LD_LIBRARY_PATH=/opt/mkm-lab-native -u mkm_notify_email "$cid" /usr/local/bin/mkm-lab-node /opt/mkm-process-lab/tests/notifications/helpers/enrollmentIntegrationLab.js deny
 password="$(openssl rand -hex 24)"
 hash="$(printf '%s' "$password" | node -e 'const fs=require("node:fs");require("./src/shared/security/passwordService").hashPassword(fs.readFileSync(0,"utf8")).then(console.log).catch(()=>process.exit(1))')"
 printf '%s\n' "UPDATE public.users SET password_hash='$hash' WHERE id=930001 AND username='enrollment-lab-a';" | sql mikrotik_manager >/dev/null
 docker exec -d -e LD_LIBRARY_PATH=/opt/mkm-lab-native -u mikrotik_manager "$cid" sh -c 'umask 077; exec /usr/local/bin/mkm-lab-node /opt/mkm-process-lab/tests/notifications/helpers/enrollmentIntegrationLab.js interactive >/tmp/mkm-interactive-api.log 2>&1'
 ready=0
 for i in {1..25};do
  if docker exec "$cid" grep -q MKM_INTERACTIVE_API_READY /tmp/mkm-interactive-api.log;then ready=1;break;fi
  sleep 1
 done
 test "$ready" = 1
 echo MKM_INTERACTIVE_API_READY
 echo "Container: $cid"
 echo 'Login: enrollment-lab-a'
 echo "Senha temporária: $password"
 echo 'Envie /start (sem código) ao bot para obter seu Chat ID.'
 echo 'Vincule os dois canais, confirme, habilite alertas, autorize equipamento enrollment-lab; habilite alertas urgentes do e-mail.'
 echo 'Pressione ENTER somente após terminar as configurações no Electron.'
 read -r
 kill -0 "$live_pid"
 # Fail early with actionable diagnostics, rather than wait 90 seconds
 # for deliveries that cannot be produced. Never grant scope on behalf of UI.
 local configured
 while :;do
  configured="$(sql mikrotik_manager -Atq -c "SELECT count(DISTINCT r.channel) FROM public.notification_recipients r WHERE r.user_id=930001 AND public.mkm_notify_scope_authorized(r.id,930001) AND (r.channel='telegram' OR EXISTS(SELECT 1 FROM public.notification_email_preferences p WHERE p.recipient_id=r.id AND p.urgent_enabled))")"
  if [[ "$configured" = 2 ]];then break;fi
  echo 'MKM_LIVE_CONFIG_INCOMPLETE: habilite ambos os canais, autorize enrollment-lab nos dois e salve alertas urgentes de email.'
  echo 'Corrija no Electron e pressione ENTER novamente.'
  read -r
  kill -0 "$live_pid"
 done
 echo MKM_LIVE_CONFIG_OK
 # Capture defaults OFF by design. Enable only in the newly created
 # disposable container, after explicit operator action and configuration.
 test "$(docker inspect -f '{{.HostConfig.NetworkMode}} {{.HostConfig.AutoRemove}}' "$cid")" = 'none true'
 docker exec "$cid" grep -Fxq MKM_DISPOSABLE_PROCESS_LAB_V1 /tmp/mkm-process-lab-marker
 sql mikrotik_manager < tests/notifications/liveAlertCapture.primary.postgres.sql
 echo MKM_LIVE_CAPTURE_OK
 sql mikrotik_manager -c "INSERT INTO public.monitoring_events(equipment_id,event_type,severity,message) VALUES(930001,'equipment_unreachable','critical','MKM live isolated QA')"
 test "$(sql mikrotik_manager -Atq -c "SELECT count(*) FROM public.notification_transition_inbox WHERE equipment_id=930001 AND event_action='opened'")" = 1
 echo MKM_LIVE_OPENED_CAPTURED
 local action
 for action in opened resolved;do
  ready=0
  for i in {1..90};do
   if [[ "$(sql mikrotik_manager -Atq -c "SELECT count(DISTINCT o.channel) FROM public.notification_outbox o JOIN public.monitoring_events e ON e.id=o.event_id WHERE e.equipment_id=930001 AND o.event_action='$action' AND o.status='delivered'")" = 2 ]];then ready=1;break;fi
   kill -0 "$live_pid" || return 1
   sleep 1
  done
  if [[ "$ready" != 1 ]];then
   echo "MKM_LIVE_DELIVERY_TIMEOUT action=$action" >&2
   # Sanitized snapshots before cleanup; no destinations, messages or secrets.
   sql mikrotik_manager -c "SELECT event_action,status,count(*) FROM public.notification_transition_inbox WHERE equipment_id=930001 GROUP BY 1,2; SELECT o.channel,o.event_action,o.status,o.last_error_code,o.attempt_count,count(*) FROM public.notification_outbox o JOIN public.monitoring_events e ON e.id=o.event_id WHERE e.equipment_id=930001 GROUP BY 1,2,3,4,5;"
   return 1
  fi
  echo "MKM_LIVE_BOTH_CHANNELS_${action^^}_OK"
  if [[ "$action" = opened ]];then
   sql mikrotik_manager -c "UPDATE public.monitoring_events SET resolved_at=clock_timestamp() WHERE equipment_id=930001 AND event_type='equipment_unreachable' AND resolved_at IS NULL"
   test "$(sql mikrotik_manager -Atq -c "SELECT count(*) FROM public.notification_transition_inbox WHERE equipment_id=930001 AND event_action='resolved'")" = 1
   echo MKM_LIVE_RESOLVED_CAPTURED
  fi
 done
 echo 'Confira o recebimento real e os históricos no Electron. ENTER encerra o laboratório.'
 read -r
 # Drain the relay and verify all seven child exits BEFORE container removal.
 kill -TERM "$live_pid"
 wait "$live_pid"
 live_pid=''
 echo MKM_LIVE_INTEGRATED_ALERTS_OK
}
