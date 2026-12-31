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
 test "$(sql mikrotik_manager -Atq -c "SELECT count(*) FROM public.notification_recipients WHERE user_id=930001 AND status='verified' AND enabled")" = 2
 sql mikrotik_manager -c "INSERT INTO public.monitoring_events(equipment_id,event_type,severity,message) VALUES(930001,'equipment_unreachable','critical','MKM live isolated QA')"
 local action
 for action in opened resolved;do
  ready=0
  for i in {1..90};do
   if [[ "$(sql mikrotik_manager -Atq -c "SELECT count(DISTINCT o.channel) FROM public.notification_outbox o JOIN public.monitoring_events e ON e.id=o.event_id WHERE e.equipment_id=930001 AND o.event_action='$action' AND o.status='delivered'")" = 2 ]];then ready=1;break;fi
   kill -0 "$live_pid" || return 1
   sleep 1
  done
  test "$ready" = 1
  echo "MKM_LIVE_BOTH_CHANNELS_${action^^}_OK"
  if [[ "$action" = opened ]];then
   sql mikrotik_manager -c "UPDATE public.monitoring_events SET resolved_at=clock_timestamp() WHERE equipment_id=930001 AND event_type='equipment_unreachable' AND resolved_at IS NULL"
  fi
 done
 echo 'Confira o recebimento real e os históricos no Electron. ENTER encerra o laboratório.'
 read -r
 echo MKM_LIVE_INTEGRATED_ALERTS_OK
}
