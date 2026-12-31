#!/usr/bin/env python3
"""Generate a single transaction from the reviewed, pinned SQL plan.
Never connects to a database. Reject unexpected transaction wrappers."""
import pathlib
import re
import sys

def build(plan):
    plan = pathlib.Path(plan)
    grants = {
        46: "worker-roles.sql", 47: "worker-rate-grants.sql",
        48: "worker-retention-grants.sql", 49: "worker-scope-grants.sql",
        50: "worker-contract-grants.sql", 52: "worker-runtime-grants.sql",
        56: "worker-materialization-grants.sql", 59: "enrollment-role.sql",
        60: "telegram-start-grants.sql",
    }
    expected = []
    for n in range(39, 61):
        files = list((plan / "migrations").glob(f"{n:03d}_*.sql"))
        if len(files) != 1:
            raise ValueError("Unexpected migration inventory")
        expected.append(("owner", "migrations/" + files[0].name))
        if n in grants:
            expected.append(("dba", "grants/" + grants[n]))
    actual = [tuple(line.split("\t")) for line in (plan / "sql-order.tsv").read_text().splitlines()]
    if actual != expected:
        raise ValueError("Unexpected SQL order")
    def body(relative, first, last):
        raw = (plan / relative).read_text()
        lines = raw.splitlines()
        noncomment = [i for i, line in enumerate(lines) if line.strip() and not line.lstrip().startswith("--")]
        if lines[noncomment[0]].strip() != first or lines[noncomment[-1]].strip() != last:
            raise ValueError("Unexpected transaction boundary: " + relative)
        # Keep all inner SQL, including PL/pgSQL BEGIN/END. Only remove
        # the reviewed outer boundary, never a generic textual substitution.
        return "\n".join(line for i, line in enumerate(lines) if i not in (noncomment[0], noncomment[-1]))
    chunks = ["BEGIN;", "SET LOCAL lock_timeout='5s';", "SET LOCAL statement_timeout='60s';", "SET LOCAL search_path=pg_catalog,public;",
              """DO $pre$ BEGIN
 IF current_database()<>'mikrotik_manager' OR current_setting('port')<>'5432'
 OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)
 OR (SELECT count(*) FROM public.schema_migrations)<>38
 OR (SELECT max(version) FROM public.schema_migrations)<>'038_activation_lock_privileges.sql'
 OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname LIKE 'mkm_notify_%')
 THEN RAISE EXCEPTION 'Cutover prerequisite missing'; END IF;
 END $pre$;"""]
    for actor, relative in actual:
        chunks += ["RESET ROLE;", "SET LOCAL search_path=pg_catalog,public;",
                   "SET LOCAL lock_timeout='5s';", "SET LOCAL statement_timeout='60s';"]
        if actor == "owner":
            chunks.append("SET LOCAL ROLE mkm_primary_owner;")
        chunks.append(body(relative, "BEGIN;", "COMMIT;"))
    chunks += ["RESET ROLE;", "SET LOCAL search_path=pg_catalog,public;",
               body("clone-checks.sql", "BEGIN READ ONLY;", "ROLLBACK;"),
               """DO $post$ BEGIN
 IF (SELECT count(*) FROM public.schema_migrations)<>60
 OR (SELECT max(version) FROM public.schema_migrations)<>'060_notification_telegram_start.sql'
 THEN RAISE EXCEPTION 'Cutover ledger mismatch'; END IF;
 END $post$;"""]
    return "\n".join(chunks)+"\n"

if __name__ == "__main__":
    if len(sys.argv)!=2:
        sys.exit("Usage: build-atomic-cutover.py PLAN")
    sys.stdout.write(build(sys.argv[1]))
