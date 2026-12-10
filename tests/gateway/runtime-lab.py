"""Disposable Linux integration lab. Never invoke outside run-runtime.sh."""
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import secrets
import socket
import stat
import subprocess
import sys
import threading
import time

if not __debug__:
    raise RuntimeError("Lab assertions must be enabled")
LAB = Path(sys.argv[1]).resolve()
BASE_ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"}
NODE = "/usr/bin/node"
HOST = "10.10.0.4"
BROKER_PATH = "/run/mkm-gateway-broker.sock"
GUARD_PATH = "/run/mkm-gateway-guard.sock"
DB = "mkm_gateway_test"
CHILDREN = []
CLIENTS = []
STOP = threading.Event()
GUARD_ERRORS = []

def cmd(*args, input=None, timeout=8):
    return subprocess.run(args, input=input, text=True, check=True, timeout=timeout,
                          env=BASE_ENV, stdout=subprocess.PIPE).stdout.strip()

def ip(*args):
    return cmd("ip", *args)

def wg(*args):
    return cmd("wg", *args)

def sql(statement):
    return cmd("psql", "-XAtq", "-v", "ON_ERROR_STOP=1", "-h", "/run/postgresql",
               "-p", "5432", "-U", "postgres", "-d", DB, "-c", statement)

def wait_for(fn, label, timeout=12):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if fn():
            return
        time.sleep(0.05)
    raise AssertionError("timeout: " + label)

def child(args, **kwargs):
    p = subprocess.Popen(args, **kwargs)
    CHILDREN.append(p)
    return p

def stop_child(p, hard=False):
    if p.poll() is None:
        if hard:
            p.kill()
        else:
            p.terminate()
        try:
            p.wait(timeout=8)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait(timeout=4)

def mark(label):
    print(label, flush=True)

def privilege_args(uid, capability=False):
    caps = "-all,+net_admin" if capability else "-all"
    return ["setpriv", "--reuid="+str(uid), "--regid="+str(uid),
            "--clear-groups", "--no-new-privs", "--bounding-set="+caps,
            "--inh-caps="+caps, "--ambient-caps="+caps]

def listener(path, group):
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.bind(path)
    os.chown(path, 0, group)
    os.chmod(path, 0o660)
    s.listen(16)
    return s

def guard_loop(server, hub_key):
    server.settimeout(0.2)
    while not STOP.is_set():
        try:
            conn, _ = server.accept()
        except socket.timeout:
            continue
        except OSError:
            if not STOP.is_set():
                GUARD_ERRORS.append("guard listener failed")
            return
        try:
            # Emulate Accept=yes: the real guard executable inherits only
            # the accepted Unix socket and exactly CAP_NET_ADMIN.
            with conn:
                p = child(privilege_args(65533, True) + [
                    NODE, str(LAB/"runtime/scripts/administrative-gateway-guard.js")],
                    stdin=conn, stdout=conn, stderr=subprocess.DEVNULL,
                    cwd=LAB/"runtime", env={**BASE_ENV,
                        "MKM_GATEWAY_GUARD_ENABLED": "1",
                        "MKM_GATEWAY_HUB_PUBLIC_KEY": hub_key})
            try:
                p.wait(timeout=7)
            except subprocess.TimeoutExpired:
                stop_child(p, True)
                GUARD_ERRORS.append("guard timeout")
        except Exception as exc:
            GUARD_ERRORS.append(type(exc).__name__)

# Same descriptor contract as systemd Accept=no, with a minimal exec
# shim preserving PID and descriptor 3. This is NOT a systemd unit test.
ACTIVATE = """import os,sys
fd=int(sys.argv[1])
if fd!=3:
    os.dup2(fd,3,inheritable=True)
    os.close(fd)
else:
    os.set_inheritable(3,True)
os.environ.update(LISTEN_PID=str(os.getpid()),LISTEN_FDS='1',LISTEN_FDNAMES='gateway')
os.execvp(sys.argv[2],sys.argv[2:])
"""

def start_broker(server, name, expect_ready=True):
    log = LAB/(name+".log")
    fd = server.fileno()
    with log.open("wb") as out:
        p = child([sys.executable, "-c", ACTIVATE, str(fd)] +
                  privilege_args(65534) + [NODE, str(LAB/"runtime/scripts/administrative-gateway.js")],
                  pass_fds=(fd,), stdout=out, stderr=subprocess.STDOUT,
                  cwd=LAB/"runtime", env={**BASE_ENV,
                      "MKM_GATEWAY_RUNTIME_ENABLED":"1",
                      "MKM_GATEWAY_DB_NAME":DB, "MKM_GATEWAY_DB_PORT":"5432"})
    if expect_ready:
        wait_for(lambda: p.poll() is not None or "GATEWAY_BROKER_READY" in log.read_text(),
                 name+" startup")
        if p.poll() is not None:
            raise AssertionError(name+" startup refused: "+log.read_text())
        status = Path("/proc")/str(p.pid)/"status"
        lines = status.read_text().splitlines()
        assert all(int(next(x.split()[1] for x in lines if x.startswith(k+":")),16)==0
                   for k in ["CapInh","CapPrm","CapEff","CapBnd","CapAmb"])
        assert next(x.split()[1] for x in lines if x.startswith("Uid:"))=="65534"
        assert next(x.split()[1] for x in lines if x.startswith("NoNewPrivs:"))=="1"
    else:
        wait_for(lambda:p.poll() is not None,name+" refused")
        assert p.returncode != 0 and "GATEWAY_BROKER_READY" not in log.read_text(),log.read_text()
    return p

def issue():
    token=secrets.token_urlsafe(32)
    digest=hashlib.sha256(token.encode("ascii")).hexdigest()
    sid=sql("SET ROLE mkm_gateway_lab_api; SELECT public.mkm_gateway_issue(1,2,1,'winbox',decode('"+
            digest+"','hex'))->>'id'")
    assert sid.isdecimal(), "ticket denied"
    return sid,token

def connect_ticket(token):
    c=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
    CLIENTS.append(c)
    c.settimeout(12)
    c.connect(BROKER_PATH)
    c.sendall(("MKM1 1 2 "+token+"\n").encode("ascii"))
    try:
        data=b""
        while len(data)<3:
            part=c.recv(3-len(data))
            if not part:
                break
            data+=part
        return c,data
    except ConnectionResetError:
        return c,b""

def echo(c):
    payload=b"gateway-lab\x00\xff"
    c.sendall(payload)
    data=b""
    while len(data)<len(payload):
        part=c.recv(len(payload)-len(data))
        assert part,"echo disconnected"
        data+=part
    assert data==payload

def closed(c):
    try:
        assert c.recv(1)==b"", "unexpected data after revocation"
    except ConnectionResetError:
        pass
    finally:
        c.close()

def receipt(sid,reason):
    return sql("SELECT coalesce(end_reason,'') FROM public.gateway_sessions WHERE id="+sid)==reason

def no_tcp(peer_pid):
    # Ignore TIME-WAIT tombstones, not live or half-closed connections.
    for state in ("established","syn-sent","syn-recv","fin-wait-1","fin-wait-2","close-wait","last-ack","closing"):
        if cmd("ss","-Htn","state",state) or cmd(
                "nsenter","-t",str(peer_pid),"-n","ss","-Htn","state",state):
            return False
    return True

def verify_wss():
    # Both API and Nginx run unprivileged under the fixture frontend group.
    # The temporary certificate is trusted only by this test client.
    secret=secrets.token_hex(64)
    env={**BASE_ENV,"MKM_WSS_FIXTURE_SECRET":secret}
    fixture=LAB/"runtime/tests/gateway/runtime-wss.js"
    key=LAB/"wss.key"
    cert=LAB/"wss.crt"
    cmd("openssl","req","-x509","-newkey","rsa:2048","-nodes","-days","1",
        "-subj","/CN=127.0.0.1","-addext","subjectAltName=IP:127.0.0.1",
        "-keyout",str(key),"-out",str(cert))
    os.chown(key,0,65532)
    os.chmod(key,0o640)
    os.chmod(cert,0o644)
    prefix=LAB/"nginx"
    prefix.mkdir()
    os.chown(prefix,1,65532)
    os.chmod(prefix,0o750)
    conf=LAB/"nginx.conf"
    conf.write_text((LAB/"wss.nginx.conf").read_text().replace("__LAB__",str(LAB)))
    # Generated config has no secrets; TLS key retains root:frontend 0640.
    os.chown(conf,0,65532)
    os.chmod(conf,0o640)
    frontend=privilege_args(1)
    frontend[2]="--regid=65532"
    with (LAB/"api-wss.log").open("wb") as out:
        api=child(frontend+[NODE,str(fixture),"server"],env=env,
                  stdout=out,stderr=subprocess.STDOUT,cwd=LAB/"runtime")
    try:
        wait_for(lambda:api.poll() is not None or "WSS_FIXTURE_API_READY" in
                 (LAB/"api-wss.log").read_text(),"WSS API startup")
        if api.poll() is not None:
            # Fixture only; never print environment, tokens or request bodies.
            # Node loader/permission failures occur before JS startup markers.
            log = (LAB/"api-wss.log").read_text(errors="replace")
            safe = [line for line in log.splitlines() if
                    line.startswith(("WSS_FIXTURE_", "Error: Cannot find module", "Error: EACCES",
                                     "Error: EPERM", "Error: listen ", "code: ")) or
                    line.strip().startswith("code: ")]
            raise AssertionError("fixture API refused (exit="+str(api.returncode)+"): "+"; ".join(safe[-8:]))
        with (LAB/"nginx-wss.log").open("wb") as out:
            proxy=child(frontend+["/usr/sbin/nginx","-p",str(prefix)+"/","-c",str(conf)],
                        env=BASE_ENV,stdout=out,stderr=subprocess.STDOUT)
        try:
            wait_for(lambda:proxy.poll() is not None or
                     "127.0.0.1:14443" in cmd("ss","-Hltn"),"Nginx startup")
            if proxy.poll() is not None:
                log = (LAB/"nginx-wss.log").read_text(errors="replace")
                raise AssertionError("fixture Nginx refused (exit="+str(proxy.returncode)+"): "+log[-2000:])
            result=subprocess.run([NODE,str(fixture),"client",str(cert)],
                env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                text=True,check=True,timeout=30,cwd=LAB/"runtime")
            marker=result.stdout.strip()
            assert marker.startswith("WSS_FIXTURE_SESSION=")
            sid=marker.split("=",1)[1]
            assert sid.isdecimal()
            wait_for(lambda:receipt(sid,"closed"),"WSS closure receipt")
            mark("GATEWAY_RUNTIME_WSS_NGINX_OK")
        finally:
            stop_child(proxy)
    finally:
        stop_child(api)

def main():
    if os.getuid()!=0 or LAB.parent!=Path("/tmp") or not LAB.name.startswith("mkm-gateway-runtime."):
        raise RuntimeError("Invalid lab context")
    for ns in ("net","mnt"):
        if os.stat("/proc/self/ns/"+ns).st_ino==os.stat("/proc/1/ns/"+ns).st_ino:
            raise RuntimeError("Host namespace forbidden")
    if [x["ifname"] for x in json.loads(ip("-j","link","show"))]!=["lo"]:
        raise RuntimeError("Expected empty disposable network namespace")
    # Private mount tree; /run of the VPS is not modified.
    cmd("mount","-t","tmpfs","-o","mode=0755,nosuid,nodev","tmpfs","/run")
    Path("/run/postgresql").mkdir()
    cmd("mount","--bind",str(LAB/"db"),"/run/postgresql")
    Path("/run/mkm-gateway-netns").touch()
    cmd("mount","--bind","/proc/self/ns/net","/run/mkm-gateway-netns")
    assert stat.S_ISSOCK(os.stat("/run/postgresql/.s.PGSQL.5432").st_mode)
    assert sql("SELECT current_database()") == DB
    assert sql("SELECT count(*) FROM public.schema_migrations")=="34"
    assert sql("SELECT count(*) FROM public.users")=="0"
    ip("link","set","lo","up")
    hub_priv=wg("genkey")
    peer_priv=wg("genkey")
    for name,key in [("hub.key",hub_priv),("peer.key",peer_priv)]:
        fd=os.open(LAB/name,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,"w") as out:
            out.write(key+"\n")
    hub_key=cmd("wg","pubkey",input=hub_priv+"\n")
    peer_key=cmd("wg","pubkey",input=peer_priv+"\n")
    peer_ns=child(["unshare","--net","--","sleep","180"],env=BASE_ENV)
    wait_for(lambda: peer_ns.poll() is None and
             os.stat("/proc/"+str(peer_ns.pid)+"/ns/net").st_ino!=os.stat("/proc/self/ns/net").st_ino,
             "peer namespace")
    def ns(*args):
        return cmd("nsenter","-t",str(peer_ns.pid),"-n",*args)
    ip("link","add","dev","mkm-hub","type","wireguard")
    ip("link","add","dev","mkm-peer","type","wireguard")
    ip("link","set","dev","mkm-peer","netns",str(peer_ns.pid))
    wg("set","mkm-hub","private-key",str(LAB/"hub.key"),"listen-port","51821",
       "peer",peer_key,"allowed-ips",HOST+"/32","endpoint","127.0.0.1:51822")
    ns("wg","set","mkm-peer","private-key",str(LAB/"peer.key"),"listen-port","51822",
       "peer",hub_key,"allowed-ips","10.10.0.1/32","endpoint","127.0.0.1:51821")
    ip("address","add","10.10.0.1/24","dev","mkm-hub")
    ip("link","set","dev","mkm-hub","up")
    ns("ip","address","add",HOST+"/24","dev","mkm-peer")
    ns("ip","link","set","lo","up")
    ns("ip","link","set","dev","mkm-peer","up")
    cmd("sysctl","-qw","net.ipv4.ip_forward=0")
    cmd("sysctl","-qw","net.ipv6.conf.all.forwarding=0")
    cmd("nft","-f",str(LAB/"isolation.nft"))
    cmd("psql","-Xq","-v","ON_ERROR_STOP=1","-v","peer_key="+peer_key,
        "-h","/run/postgresql","-U","postgres","-d",DB,"-f",str(LAB/"fixture.sql"))
    # A TCP echo fixture in the peer's namespace, not a real RouterOS login.
    echo_code="""import socketserver
class Handler(socketserver.BaseRequestHandler):
    def handle(self):
        while True:
            data=self.request.recv(65536)
            if not data: return
            self.request.sendall(data)
with socketserver.ThreadingTCPServer(('10.10.0.4',8291),Handler) as server:
    print('READY',flush=True)
    server.serve_forever()
"""
    with (LAB/"echo.log").open("wb") as out:
        echo_process=child(["nsenter","-t",str(peer_ns.pid),"-n",sys.executable,"-u","-c",echo_code],
                           stdout=out,stderr=subprocess.STDOUT,env=BASE_ENV)
    wait_for(lambda:echo_process.poll() is not None or "READY" in (LAB/"echo.log").read_text(),"echo ready")
    assert echo_process.poll() is None
    guard_socket=listener(GUARD_PATH,65534)
    broker_socket=listener(BROKER_PATH,65532)
    worker=threading.Thread(target=guard_loop,args=(guard_socket,hub_key),daemon=True)
    worker.start()
    try:
        # Check DAC with actual different effective UIDs/GIDs, not a mocked stat.
        deny_code = """import socket,sys
with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as s:
    try: s.connect(sys.argv[1])
    except PermissionError: sys.exit(0)
    sys.exit(1)
"""
        cmd(*privilege_args(65532),sys.executable,"-c",deny_code,GUARD_PATH)
        cmd(*privilege_args(65534),sys.executable,"-c",deny_code,BROKER_PATH)
        mark("GATEWAY_RUNTIME_SOCKET_ACL_OK")
        broker=start_broker(broker_socket,"broker-first")
        verify_wss()
        sid,ticket=issue()
        # Two concurrent claims, exactly one successful through real SQL.
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            results=list(executor.map(connect_ticket,[ticket,ticket]))
        assert sorted(data for _,data in results)==[b"",b"OK\n"]
        active=next(c for c,data in results if data==b"OK\n")
        for c,data in results:
            if not data:
                c.close()
        echo(active)
        assert int(wg("show","mkm-hub","latest-handshakes").split()[1])>0
        assert sql("SELECT count(*) FROM public.audit_logs WHERE action='gateway.ticket_claimed' AND entity_id="+sid)=="1"
        mark("GATEWAY_RUNTIME_WIREGUARD_REPLAY_OK")
        sql("UPDATE public.gateway_operators SET enabled=false WHERE user_id=1; "
            "UPDATE public.gateway_operators SET enabled=true WHERE user_id=1")
        closed(active)
        wait_for(lambda:receipt(sid,"revoked"),"revocation receipt")
        mark("GATEWAY_RUNTIME_REVOCATION_OK")

        sid,ticket=issue()
        c,data=connect_ticket(ticket)
        assert data==b"OK\n"
        echo(c)
        stop_child(broker,True)
        assert broker.returncode==-9
        closed(c)
        wait_for(lambda:no_tcp(peer_ns.pid),"no established sockets after crash")
        assert sql("SELECT public.mkm_gateway_unclosed(1)")=="t"
        start_broker(broker_socket,"broker-refused",False)
        sql("ALTER ROLE mkm_gateway_transport NOLOGIN")
        wait_for(lambda:sql("SELECT count(*) FROM pg_stat_activity WHERE usename='mkm_gateway_transport'")=="0",
                 "database role offline")
        assert sql("SELECT public.mkm_gateway_recover_offline(ARRAY["+sid+"::bigint],"
                   "'BROKER_STOPPED_SOCKETS_CLOSED')")=="1"
        assert sql("SELECT public.mkm_gateway_start_allowed()")=="t"
        sql("ALTER ROLE mkm_gateway_transport LOGIN")
        broker=start_broker(broker_socket,"broker-recovered")
        mark("GATEWAY_RUNTIME_CRASH_RECOVERY_OK")

        sid,ticket=issue()
        c,data=connect_ticket(ticket)
        assert data==b"OK\n"
        echo(c)
        assert sql("SELECT public.mkm_decommission_enqueue(1,1,'purge','EXCLUIR 1')")=="pending"
        assert sql("SELECT public.mkm_decommission_step(1,NULL)")=="isolating"
        closed(c)
        wait_for(lambda:receipt(sid,"revoked"),"decommission receipt")
        # Real kernel removal in disposable namespace. No synthetic absence
        # while a peer is still installed. The lab acts as the trusted worker.
        wg("set","mkm-hub","peer",peer_key,"remove")
        assert wg("show","mkm-hub","allowed-ips")==""
        sql("UPDATE public.provisioning_wireguard_peers SET observed_state='absent',"
            "observed_at=clock_timestamp(),error_code=NULL WHERE reservation_id=1")
        assert sql("SELECT public.mkm_decommission_step(1,clock_timestamp())")=="purged"
        assert sql("SELECT enabled FROM public.provisioning_address_pool WHERE address='10.10.0.4'")=="t"
        assert sql("SELECT count(*) FROM public.equipments WHERE id=1")=="0"
        mark("GATEWAY_RUNTIME_DECOMMISSION_OK")
        stop_child(broker)
        assert broker.returncode==0
        assert not GUARD_ERRORS,GUARD_ERRORS
        mark("GATEWAY_RUNTIME_PRIVILEGES_SHUTDOWN_OK")
    finally:
        STOP.set()
        guard_socket.close()
        broker_socket.close()
        worker.join(timeout=8)

if __name__=="__main__":
    try:
        main()
    finally:
        STOP.set()
        for c in CLIENTS:
            c.close()
        for p in reversed(CHILDREN):
            stop_child(p,True)
