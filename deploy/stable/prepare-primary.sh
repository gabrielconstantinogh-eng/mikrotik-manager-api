#!/usr/bin/env bash
# Preparation only: no active service, schema, inventory or configuration changes.
set -Eeuo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test ! -e .env
test "$(git branch --show-current)" = feature/stable-environment
test -z "$(git status --porcelain)"
prod=/opt/mikrotik-manager/api
test "$(git -C "$prod" rev-parse --short=7 HEAD)" = 2d2fc92
test -z "$(git -C "$prod" status --porcelain)"
test "$(systemctl show mikrotik-api.service -p WorkingDirectory --value)" = "$prod"
test "$(systemctl show mikrotik-api.service -p User --value)" = mikrotik-api
for unit in mikrotik-api.service mikrotik-monitor.service mkm-lab-api.service mkm-lab-monitor.service mikrotik-gateway-broker.service; do
    systemctl is-active --quiet "$unit"
done
(cd /root/mkm-backups/etapa11-20261210-203733 && sha256sum -c SHA256SUMS)
echo '===== PREPARACAO DO CODIGO ====='
npm ci --omit=dev --no-audit --no-fund
node --check src/app.js
node --check src/monitor.js
node --check src/retention.js
echo MKM_STABLE_DEPENDENCIES_OK
echo '===== ROLE REAL DA API (SOMENTE LEITURA) ====='
(
    cd "$prod"
    runuser -u mikrotik-api -- /usr/bin/node <<'NODE'
require('dotenv').config({quiet:true});
const {Client}=require('pg');
const env=process.env;
if(env.DB_NAME!=='mikrotik_manager'||String(env.DB_PORT)!=='5432'||
   !['127.0.0.1','localhost','/run/postgresql','/var/run/postgresql'].includes(env.DB_HOST))
    process.exit(2);
const c=new Client({host:env.DB_HOST,port:5432,database:env.DB_NAME,user:env.DB_USER,password:env.DB_PASSWORD,connectionTimeoutMillis:5000});
(async()=>{
    await c.connect();
    try {
        await c.query('BEGIN READ ONLY');
        const report=async(q)=>console.log(JSON.stringify((await c.query(q)).rows));
        await report("SELECT current_database() AS db,current_user AS api_role,inet_server_port() AS tcp_port, current_setting('port') AS cluster_port");
        await report("SELECT rolname,rolsuper,rolcreaterole,rolcreatedb,rolbypassrls FROM pg_roles WHERE rolname=current_user");
        await report("SELECT nspname,pg_get_userbyid(nspowner) AS owner,has_schema_privilege(current_user,oid,'USAGE') AS can_use,has_schema_privilege(current_user,oid,'CREATE') AS can_create FROM pg_namespace WHERE nspname='public'");
        await report("SELECT c.relname,pg_get_userbyid(c.relowner) AS owner,has_table_privilege(current_user,c.oid,'SELECT') AS can_read,has_table_privilege(current_user,c.oid,'INSERT') AS can_insert,has_table_privilege(current_user,c.oid,'UPDATE') AS can_update,has_table_privilege(current_user,c.oid,'DELETE') AS can_delete FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') ORDER BY c.relname");
        await report("SELECT count(*) AS migrations,max(version) AS latest FROM public.schema_migrations");
        await report("SELECT id,username,is_active FROM public.users ORDER BY id");
        await report("SELECT id,host FROM public.equipments ORDER BY id");
        await c.query('ROLLBACK');
        console.log('MKM_STABLE_API_ROLE_READ_OK');
    } finally { await c.end(); }
})().catch(e=>{console.error('API_ROLE_CHECK_FAILED',e.code||e.name);process.exitCode=1});
NODE
)
echo '===== FLAGS ATUAIS (SEM SEGREDOS) ====='
# Print only known boolean flags and numeric allowlist presence, never .env.
(
    cd "$prod"
    runuser -u mikrotik-api -- /usr/bin/node <<'NODE'
require('dotenv').config({quiet:true});
for(const k of ['PROVISIONING_ENABLED','MKM_ADMIN_GATEWAY_ENABLED','MKM_GATEWAY_STREAM_ENABLED','MKM_BOOTSTRAP_ENABLED','MKM_DECOMMISSION_ENABLED']){
 const v=process.env[k];console.log(k+'='+(v===undefined?'unset':v==='0'||v==='1'?v:'other'));
}
console.log('VPS_STATUS_GABRIEL_ALLOWED='+String((process.env.VPS_STATUS_USER_IDS||'').split(',').map(s=>s.trim()).includes('1')));
NODE
)
echo MKM_STAGE_11_PREPARE_OK
