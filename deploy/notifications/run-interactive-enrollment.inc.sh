# Foreground disposable lab. No Docker port published. Ctrl+C removes it.
run_interactive_enrollment_lab(){
 test "${MKM_NOTIFICATION_INTERACTIVE_LAB:-0}" = 1
 test "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$cid")" = none
 local password hash i ready=0
 password="$(openssl rand -hex 24)"
 # Argon2 is native; fail clearly if host dependency is absent. Generate
 # hash on host, use only this synthetic account in the disposable DB.
 hash="$(printf '%s' "$password" | node -e 'const fs=require("node:fs");require("./src/shared/security/passwordService").hashPassword(fs.readFileSync(0,"utf8")).then(console.log).catch(()=>process.exit(1))')"
 printf '%s\n' "UPDATE public.users SET password_hash='$hash' WHERE id=930001 AND username='enrollment-lab-a';" | sql mikrotik_manager >/dev/null
 docker exec -e LD_LIBRARY_PATH=/opt/mkm-lab-native -u mikrotik_manager "$cid" sh -ec 'cd /opt/mkm-process-lab; /usr/local/bin/mkm-lab-node -e "require(\"argon2\")"'
 docker exec -d -e LD_LIBRARY_PATH=/opt/mkm-lab-native -u mikrotik_manager "$cid" sh -c 'umask 077; exec /usr/local/bin/mkm-lab-node /opt/mkm-process-lab/tests/notifications/helpers/enrollmentIntegrationLab.js interactive >/tmp/mkm-interactive-api.log 2>&1'
 for i in {1..25};do
  if docker exec "$cid" grep -q MKM_INTERACTIVE_API_READY /tmp/mkm-interactive-api.log;then ready=1;break;fi
  sleep 1
 done
 if [[ "$ready" != 1 ]];then docker exec "$cid" cat /tmp/mkm-interactive-api.log >&2 || true;return 1;fi
 # A host loopback relay would require an additional listener. Instead
 # use SSH stdio bridge from a second shell; no inbound network exposure.
 echo 'MKM_INTERACTIVE_API_READY'
 echo "Container: $cid"
 echo 'Login: enrollment-lab-a'
 echo "Senha temporária: $password"
 echo 'Email fictício: integration@example.org'
 echo 'Chat ID fictício: 987654321'
 echo 'Mantenha este terminal aberto. Ctrl+C remove o laboratório.'
 # Print synthetic confirmation only here, not via API or renderer.
 local last='' proof=''
 while :;do
  if docker exec "$cid" test -f /tmp/mkm-enrollment-integration/email-proof;then
   proof="$(docker exec "$cid" cat /tmp/mkm-enrollment-integration/email-proof)"
   if [[ "$proof" != "$last" ]];then echo "Código de e-mail SIMULADO: $proof";last="$proof";fi
  fi
  if docker exec "$cid" test -f /tmp/mkm-enrollment-integration/telegram-proof;then
   # The test operator sees simulated provider action; polling runs once.
   docker exec -e LD_LIBRARY_PATH=/opt/mkm-lab-native -u mkm_notify_poll "$cid" /usr/local/bin/mkm-lab-node /opt/mkm-process-lab/tests/notifications/helpers/enrollmentIntegrationLab.js poll
   docker exec "$cid" rm -f /tmp/mkm-enrollment-integration/telegram-proof
   echo 'Telegram SIMULADO confirmado. Atualize a lista no Electron.'
  fi
  sleep 2
 done
}
