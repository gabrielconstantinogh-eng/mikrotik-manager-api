-- Run only in the disposable, ownership-transferred primary fixture.
BEGIN;
INSERT INTO users(username,password_hash) VALUES('renewal-fixture','test-only');
INSERT INTO provisioning_address_pool(address) VALUES('10.11.0.4'),('10.11.0.5');
INSERT INTO provisioning_reservations(address,name,created_by,state,token_expires_at,public_key,key_received_at)
VALUES('10.11.0.4','lab',1,'key_received',now()+interval '30 minutes',repeat('A',43)||'=',now()),
      ('10.11.0.5','second device',1,'key_received',now()+interval '30 minutes',repeat('B',43)||'=',now());
INSERT INTO provisioning_wireguard_peers(reservation_id,desired_state,observed_state,claimed_at)
VALUES(1,'present','installed',now()),(2,'present','installed',now());
INSERT INTO equipments(name,host,username,provisioning_reservation_id) VALUES('lab','10.11.0.4','managed',1),('second','10.11.0.5','managed',2);
INSERT INTO monitoring_settings(equipment_id,enabled,username,password_ciphertext,password_nonce,password_auth_tag)
VALUES(1,true,'mkm-monitor',decode('aa','hex'),decode(repeat('aa',12),'hex'),decode(repeat('aa',16),'hex')),
(2,true,'mkm-monitor',decode('bb','hex'),decode(repeat('bb',12),'hex'),decode(repeat('bb',16),'hex'));
INSERT INTO provisioning_certificates(reservation_id,csr_sha256,spki_sha256,fingerprint_sha256,serial_hex,certificate_pem,not_before,not_after,issued_by)
VALUES(1,repeat('a',64),repeat('b',64),repeat('c',64),'01',repeat('P',100),now()-interval '3 days',now()+interval '87 days',1),
      (2,repeat('d',64),repeat('e',64),repeat('f',64),'02',repeat('P',100),now()-interval '3 days',now()+interval '87 days',1);
INSERT INTO provisioning_activations(reservation_id,equipment_id,certificate_id,identity,first_collected_at,activated_by)
VALUES(1,1,1,'lab',now(),1),(2,2,2,'second',now(),1);

-- Explicit opt-in, no token on device or server.
INSERT INTO provisioning_maintenance_ssh(reservation_id,host_fingerprint) VALUES(1,'SHA256:'||repeat('A',43)),(2,'SHA256:'||repeat('B',43));
INSERT INTO provisioning_renewal_credentials(reservation_id,auth_method) VALUES(1,'ssh'),(2,'ssh');

DO $acl$
DECLARE role_name text;
BEGIN
 FOR role_name IN SELECT rolname FROM pg_roles
 WHERE rolname='mikrotik_manager' OR (rolname LIKE 'mkm_primary_%' AND rolname<>'mkm_primary_owner')
 LOOP
  IF has_function_privilege(role_name,'public.mkm_authorize_early_renewal(bigint,bigint,text)','EXECUTE')
  OR has_table_privilege(role_name,'public.provisioning_early_renewal_authorizations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
  THEN RAISE EXCEPTION 'Unexpected early renewal privilege: %',role_name; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM public.mkm_renewal_eligible)
 OR public.mkm_authorize_early_renewal(1,2,'wrong certificate')
 THEN RAISE EXCEPTION 'Premature or cross-reservation eligibility'; END IF;
END $acl$;
SET LOCAL ROLE mkm_primary_cert_manager;
DO $$ BEGIN
 IF public.mkm_renewal_plan(1) IS NOT NULL THEN RAISE EXCEPTION 'Premature plan'; END IF;
 BEGIN
  PERFORM public.mkm_authorize_early_renewal(1,1,'denied');
  RAISE EXCEPTION 'Signer can authorize early renewal';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
UPDATE monitoring_settings SET enabled=false WHERE equipment_id=1;
DO $$ BEGIN IF public.mkm_authorize_early_renewal(1,1,'disabled monitor') THEN RAISE EXCEPTION 'Disabled monitor accepted'; END IF; END $$;
UPDATE monitoring_settings SET enabled=true WHERE equipment_id=1;
UPDATE provisioning_maintenance_ssh SET revoked_at=clock_timestamp() WHERE reservation_id=1;
DO $$ BEGIN IF public.mkm_authorize_early_renewal(1,1,'revoked SSH') THEN RAISE EXCEPTION 'Revoked SSH accepted'; END IF; END $$;
UPDATE provisioning_maintenance_ssh SET revoked_at=NULL WHERE reservation_id=1;
UPDATE provisioning_address_pool SET enabled=false WHERE address='10.11.0.4';
DO $$ BEGIN IF public.mkm_authorize_early_renewal(1,1,'disabled pool') THEN RAISE EXCEPTION 'Disabled pool accepted'; END IF; END $$;
UPDATE provisioning_address_pool SET enabled=true WHERE address='10.11.0.4';
UPDATE provisioning_wireguard_peers SET desired_state='absent' WHERE reservation_id=1;
DO $$ BEGIN IF public.mkm_authorize_early_renewal(1,1,'absent peer') THEN RAISE EXCEPTION 'Absent peer accepted'; END IF; END $$;
UPDATE provisioning_wireguard_peers SET desired_state='present' WHERE reservation_id=1;
UPDATE provisioning_certificates SET revoked_at=clock_timestamp() WHERE id=1;
DO $$ BEGIN IF public.mkm_authorize_early_renewal(1,1,'revoked certificate') THEN RAISE EXCEPTION 'Revoked cert accepted'; END IF; END $$;
UPDATE provisioning_certificates SET revoked_at=NULL WHERE id=1;
UPDATE provisioning_certificates SET not_before=now()-interval '91 days',not_after=now()-interval '1 day' WHERE id=1;
DO $$ BEGIN IF public.mkm_authorize_early_renewal(1,1,'expired certificate') THEN RAISE EXCEPTION 'Expired cert accepted'; END IF; END $$;
UPDATE provisioning_certificates SET not_before=now()-interval '3 days',not_after=now()+interval '87 days' WHERE id=1;
DO $$ BEGIN
 IF NOT public.mkm_authorize_early_renewal(1,1,'fixture early rotation') THEN RAISE EXCEPTION 'Authorization failed'; END IF;
 IF (SELECT array_agg(reservation_id) FROM public.mkm_renewal_eligible) IS DISTINCT FROM ARRAY[1]::bigint[] THEN RAISE EXCEPTION 'Scoped authorization failed'; END IF;
 IF public.mkm_authorize_early_renewal(1,1,'duplicate')
 OR (SELECT count(*) FROM audit_logs WHERE action='provisioning.early_renewal_authorized')<>1
 THEN RAISE EXCEPTION 'Duplicate authorization'; END IF;
 IF (SELECT not_after FROM provisioning_certificates WHERE id=1)<>now()+interval '87 days'
 THEN RAISE EXCEPTION 'Validity changed'; END IF;
END $$;
SET LOCAL ROLE mkm_primary_cert_manager;
SELECT public.mkm_renewal_plan(1);
RESET ROLE;
SET LOCAL ROLE mkm_primary_cert_renewal;
DO $$ BEGIN
 IF public.mkm_renewal_request(1,'10.11.0.4',decode(repeat('aa',32),'hex'),NULL,NULL,NULL) IS NOT NULL THEN RAISE EXCEPTION 'HTTP accepts SSH enrollment'; END IF;
 BEGIN PERFORM public.mkm_maintenance_renewal(1,NULL,NULL,NULL); RAISE EXCEPTION 'listener can submit'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE mkm_primary_maintenance;
DO $$ DECLARE v JSONB; BEGIN
 v:=public.mkm_maintenance_renewal(1,NULL,NULL,NULL);
 IF v IS DISTINCT FROM jsonb_build_object('status','csr_required','id','1','previous_fingerprint',repeat('c',64)) THEN RAISE EXCEPTION 'wrong discovery: %',v; END IF;
 -- Reservation 2 has valid SSH enrollment but no renewal authorization.
 IF public.mkm_maintenance_renewal(2,NULL,NULL,NULL) IS DISTINCT FROM '{"status":"idle"}'::jsonb THEN RAISE EXCEPTION 'unapproved reservation not idle'; END IF;
 IF public.mkm_maintenance_renewal(2,1,NULL,NULL) IS NOT NULL THEN RAISE EXCEPTION 'cross-reservation job accepted'; END IF;
 IF public.mkm_maintenance_renewal(1,2,NULL,NULL) IS NOT NULL THEN RAISE EXCEPTION 'wrong job accepted'; END IF;
 v:=public.mkm_maintenance_renewal(1,1,repeat('A',100),repeat('1',64));
 IF v->>'status' IS DISTINCT FROM 'pending' OR v->>'csr_hash' IS DISTINCT FROM repeat('1',64) THEN RAISE EXCEPTION 'submit failed'; END IF;
 IF public.mkm_maintenance_renewal(1,1,repeat('A',100),repeat('1',64)) IS DISTINCT FROM v THEN RAISE EXCEPTION 'submit not idempotent'; END IF;
 IF public.mkm_maintenance_renewal(1,1,repeat('B',100),repeat('2',64)) IS DISTINCT FROM '{"status":"csr_conflict"}'::jsonb THEN RAISE EXCEPTION 'CSR overwritten'; END IF;
END $$;
RESET ROLE;
UPDATE provisioning_maintenance_ssh SET revoked_at=clock_timestamp() WHERE reservation_id=1;
SET LOCAL ROLE mkm_primary_maintenance;
DO $$ BEGIN IF public.mkm_maintenance_renewal(1,1,NULL,NULL) IS NOT NULL THEN RAISE EXCEPTION 'revoked maintenance allowed'; END IF; END $$;
RESET ROLE;
SET LOCAL ROLE mkm_primary_cert_manager;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.mkm_renewal_sign_jobs()) THEN RAISE EXCEPTION 'revoked maintenance queued'; END IF;
 IF public.mkm_renewal_store(1,1,'10.11.0.4',repeat('1',64),repeat('2',64),repeat('3',64),'03',repeat('P',100),now(),now()+interval '90 days')<>'ineligible' THEN RAISE EXCEPTION 'revoked maintenance signed'; END IF;
END $$;
RESET ROLE;
UPDATE provisioning_maintenance_ssh SET revoked_at=NULL WHERE reservation_id=1;
SET LOCAL ROLE mkm_primary_cert_manager;
DO $$ BEGIN
 IF (SELECT count(*) FROM public.mkm_renewal_sign_jobs())<>1 THEN RAISE EXCEPTION 'missing SSH job'; END IF;
 IF public.mkm_renewal_store(1,1,'10.11.0.4',repeat('1',64),repeat('2',64),repeat('3',64),'03',repeat('P',100),now(),now()+interval '90 days')<>'issued' THEN RAISE EXCEPTION 'issue failed'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE mkm_primary_maintenance;
DO $$ DECLARE v JSONB; BEGIN
 v:=public.mkm_maintenance_renewal(1,NULL,NULL,NULL);
 IF v->>'status' IS DISTINCT FROM 'certificate_ready' OR v->>'fingerprint' IS DISTINCT FROM repeat('3',64) OR v->>'certificate' IS DISTINCT FROM repeat('P',100) OR v ? 'ciphertext' THEN RAISE EXCEPTION 'delivery failed'; END IF;
END $$;
RESET ROLE;
UPDATE provisioning_maintenance_ssh SET revoked_at=clock_timestamp() WHERE reservation_id=1;
SET LOCAL ROLE mkm_primary_cert_verifier;
DO $$ BEGIN IF public.mkm_renewal_verify_candidate(1,1) IS NOT NULL THEN RAISE EXCEPTION 'revoked maintenance confirmed'; END IF; END $$;
RESET ROLE;
UPDATE provisioning_maintenance_ssh SET revoked_at=NULL WHERE reservation_id=1;
SET LOCAL ROLE mkm_primary_cert_verifier;
DO $$ DECLARE v JSONB; BEGIN
 v:=public.mkm_renewal_verify_candidate(1,1);
 IF v IS NULL OR public.mkm_renewal_confirm(1,1,v->>'snapshot',v->>'fingerprint',clock_timestamp())<>'confirmed' THEN RAISE EXCEPTION 'SSH confirmation failed'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE mkm_primary_maintenance;
DO $$ BEGIN IF public.mkm_maintenance_renewal(1,NULL,NULL,NULL) IS DISTINCT FROM '{"status":"idle"}'::jsonb THEN RAISE EXCEPTION 'confirmed job still active'; END IF; END $$;
RESET ROLE;
DO $$ BEGIN
 IF (SELECT certificate_id FROM provisioning_activations WHERE reservation_id=1)<>1 OR
 (SELECT count(*) FROM provisioning_certificates WHERE reservation_id=1 AND revoked_at IS NULL)<>1 OR
 NOT EXISTS(SELECT 1 FROM provisioning_certificates WHERE id=1 AND revoked_at IS NOT NULL)
 THEN RAISE EXCEPTION 'receipt or certificate policy changed'; END IF;
END $$;

DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.mkm_renewal_eligible) THEN RAISE EXCEPTION 'Exception leaked to successor or second device'; END IF;
END $$;
UPDATE provisioning_certificates SET not_after=now()+interval '20 days' WHERE id=2;
SET LOCAL ROLE mkm_primary_cert_manager;
DO $$ BEGIN
 IF (SELECT array_agg(reservation_id) FROM public.mkm_renewal_candidates()) IS DISTINCT FROM ARRAY['2']::text[]
 THEN RAISE EXCEPTION 'Normal 30 day policy changed'; END IF;
 IF public.mkm_renewal_plan(2) IS NULL THEN RAISE EXCEPTION 'Natural renewal failed'; END IF;
END $$;
RESET ROLE;
ROLLBACK;
\echo MKM_PRIMARY_EARLY_RENEWAL_POSTGRES_OK
