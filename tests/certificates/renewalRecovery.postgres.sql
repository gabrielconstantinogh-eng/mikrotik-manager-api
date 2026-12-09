-- Disposable database only; no production fixture. Roll back all test rows.
BEGIN;
INSERT INTO users(username,password_hash) VALUES('renewal-fixture','test-only');
INSERT INTO provisioning_address_pool(address) VALUES('10.10.0.4'),('10.10.0.5');
INSERT INTO provisioning_reservations(address,name,created_by,state,token_expires_at,public_key,key_received_at)
VALUES('10.10.0.4','lab',1,'key_received',now()+interval '30 minutes',repeat('A',43)||'=',now()),
      ('10.10.0.5','not activated',1,'key_received',now()+interval '30 minutes',repeat('B',43)||'=',now());
INSERT INTO provisioning_wireguard_peers(reservation_id,desired_state,observed_state,claimed_at)
VALUES(1,'present','installed',now()),(2,'present','installed',now());
INSERT INTO equipments(name,host,username,provisioning_reservation_id) VALUES('lab','10.10.0.4','managed',1);
INSERT INTO monitoring_settings(equipment_id,enabled,username,password_ciphertext,password_nonce,password_auth_tag)
VALUES(1,true,'mkm-monitor',decode('aa','hex'),decode(repeat('aa',12),'hex'),decode(repeat('aa',16),'hex'));
INSERT INTO provisioning_certificates(reservation_id,csr_sha256,spki_sha256,fingerprint_sha256,serial_hex,certificate_pem,not_before,not_after,issued_by)
VALUES(1,repeat('a',64),repeat('b',64),repeat('c',64),'01',repeat('P',100),now()-interval '40 days',now()+interval '20 days',1),
      (2,repeat('d',64),repeat('e',64),repeat('f',64),'02',repeat('P',100),now()-interval '70 days',now()+interval '20 days',1);
INSERT INTO provisioning_activations(reservation_id,equipment_id,certificate_id,identity,first_collected_at,activated_by)
VALUES(1,1,1,'lab',now(),1);

-- Fixture hashes and CSR bytes are synthetic; this test is not a PKI signature test.
INSERT INTO provisioning_renewal_credentials(reservation_id,credential_hash)
VALUES(1,decode(repeat('aa',32),'hex'));
SET LOCAL ROLE mkm_certificate_manager;
SELECT public.mkm_renewal_plan(1);
RESET ROLE;
SET LOCAL ROLE mkm_certificate_renewal;
DO $$ BEGIN
 IF public.mkm_renewal_request(1,'10.10.0.4',decode(repeat('aa',32),'hex'),1,repeat('A',100),repeat('1',64)) IS DISTINCT FROM '{"status":"pending","id":"1"}'::jsonb THEN RAISE EXCEPTION 'CSR missing'; END IF;
 IF public.mkm_renewal_poll(1,'10.10.0.4',decode(repeat('aa',32),'hex'),1) IS DISTINCT FROM '{"status":"pending","id":"1"}'::jsonb THEN RAISE EXCEPTION 'pending missing'; END IF;
 BEGIN PERFORM public.mkm_renewal_sign_jobs(); RAISE EXCEPTION 'listener can sign'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
-- Recovery cannot replace a pending request.
DO $$ BEGIN
 IF public.mkm_renewal_recover(1,1) IS NOT NULL THEN RAISE EXCEPTION 'pending replaced'; END IF;
END $$;
SET LOCAL ROLE mkm_certificate_manager;
DO $$ BEGIN
 IF public.mkm_renewal_failure(1,1,repeat('1',64),'CSR_INVALID')<>'rejected' THEN RAISE EXCEPTION 'rejection missing'; END IF;
 BEGIN PERFORM public.mkm_renewal_recover(1,1); RAISE EXCEPTION 'signer can recover'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE mkm_certificate_renewal;
DO $$ BEGIN
 BEGIN PERFORM public.mkm_renewal_recover(1,1); RAISE EXCEPTION 'listener can recover'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
UPDATE provisioning_renewal_credentials SET revoked_at=clock_timestamp() WHERE reservation_id=1;
DO $$ BEGIN
 IF public.mkm_renewal_recover(1,1) IS NOT NULL THEN RAISE EXCEPTION 'revoked credential recovered'; END IF;
END $$;
UPDATE provisioning_renewal_credentials SET revoked_at=NULL WHERE reservation_id=1;
UPDATE provisioning_wireguard_peers SET desired_state='absent' WHERE reservation_id=1;
DO $$ BEGIN
 IF public.mkm_renewal_recover(1,1) IS NOT NULL THEN RAISE EXCEPTION 'revoked peer recovered'; END IF;
END $$;
UPDATE provisioning_wireguard_peers SET desired_state='present' WHERE reservation_id=1;
SAVEPOINT expired;
UPDATE provisioning_certificates SET not_after=now()-interval '1 second' WHERE id=1;
DO $$ BEGIN
 IF public.mkm_renewal_recover(1,1) IS NOT NULL THEN RAISE EXCEPTION 'expired cert recovered'; END IF;
END $$;
ROLLBACK TO SAVEPOINT expired;
SAVEPOINT overlap;
INSERT INTO provisioning_certificates(reservation_id,csr_sha256,spki_sha256,fingerprint_sha256,serial_hex,certificate_pem,not_before,not_after)
VALUES(1,repeat('7',64),repeat('8',64),repeat('9',64),'07',repeat('P',100),now(),now()+interval '90 days');
DO $$ BEGIN
 IF public.mkm_renewal_recover(1,1) IS NOT NULL THEN RAISE EXCEPTION 'overlap recovered'; END IF;
END $$;
ROLLBACK TO SAVEPOINT overlap;
DO $$ BEGIN
 IF public.mkm_renewal_recover(2,1) IS NOT NULL THEN RAISE EXCEPTION 'wrong reservation'; END IF;
 IF public.mkm_renewal_recover(1,1) IS DISTINCT FROM '2' THEN RAISE EXCEPTION 'recovery failed'; END IF;
 IF public.mkm_renewal_recover(1,1) IS NOT NULL THEN RAISE EXCEPTION 'duplicate recovery'; END IF;
 IF NOT EXISTS(SELECT 1 FROM provisioning_certificate_renewals WHERE id=2 AND replaces_renewal_id=1 AND previous_certificate_id=1 AND superseded_at IS NULL) THEN RAISE EXCEPTION 'wrong successor'; END IF;
 IF NOT EXISTS(SELECT 1 FROM provisioning_renewal_csrs WHERE renewal_id=1 AND attempts=1 AND failure_code='CSR_INVALID' AND rejected_at IS NOT NULL AND csr_sha256=repeat('1',64)) THEN RAISE EXCEPTION 'history lost'; END IF;
 IF (SELECT count(*) FROM audit_logs WHERE action='provisioning.renewal_recovered')<>1 THEN RAISE EXCEPTION 'wrong audit count'; END IF;
END $$;
SET LOCAL ROLE mkm_certificate_manager;
DO $$ BEGIN
 IF public.mkm_renewal_plan(1) IS DISTINCT FROM '{"id":"2","created":false}'::jsonb THEN RAISE EXCEPTION 'planner bypass'; END IF;
 IF EXISTS(SELECT 1 FROM public.mkm_renewal_candidates()) OR EXISTS(SELECT 1 FROM public.mkm_renewal_sign_jobs()) THEN RAISE EXCEPTION 'stale work'; END IF;
 IF public.mkm_renewal_failure(1,1,repeat('1',64),'SIGNER_FAILURE')<>'ignored' THEN RAISE EXCEPTION 'stale failure'; END IF;
 IF public.mkm_renewal_store(1,1,'10.10.0.4',repeat('1',64),repeat('2',64),repeat('3',64),'03',repeat('P',100),now(),now()+interval '90 days')<>'ineligible' THEN RAISE EXCEPTION 'stale issuance'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE mkm_certificate_renewal;
DO $$ DECLARE h BYTEA:=decode(repeat('aa',32),'hex'); BEGIN
 IF public.mkm_renewal_request(1,'10.10.0.4',h,NULL,NULL,NULL) IS DISTINCT FROM '{"status":"csr_required","id":"2"}'::jsonb THEN RAISE EXCEPTION 'wrong discovery'; END IF;
 IF public.mkm_renewal_poll(1,'10.10.0.4',h,1) IS DISTINCT FROM '{"status":"rejected","id":"1"}'::jsonb THEN RAISE EXCEPTION 'old job not rejected'; END IF;
 IF public.mkm_renewal_request(1,'10.10.0.4',h,1,repeat('B',100),repeat('2',64)) IS NOT NULL THEN RAISE EXCEPTION 'old submission accepted'; END IF;
 IF public.mkm_renewal_request(1,'10.10.0.4',h,2,repeat('A',100),repeat('1',64)) IS DISTINCT FROM '{"status":"csr_conflict"}'::jsonb THEN RAISE EXCEPTION 'old CSR accepted'; END IF;
 IF public.mkm_renewal_request(1,'10.10.0.4',h,2,repeat('B',100),repeat('2',64)) IS DISTINCT FROM '{"status":"pending","id":"2"}'::jsonb THEN RAISE EXCEPTION 'new CSR rejected'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE mkm_certificate_manager;
DO $$ BEGIN
 IF (SELECT count(*) FROM public.mkm_renewal_sign_jobs() WHERE renewal_id='2')<>1 THEN RAISE EXCEPTION 'successor not queued'; END IF;
 IF public.mkm_renewal_store(2,1,'10.10.0.4',repeat('2',64),repeat('4',64),repeat('5',64),'05',repeat('P',100),now(),now()+interval '90 days')<>'issued' THEN RAISE EXCEPTION 'successor issuance failed'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF public.mkm_renewal_recover(1,2) IS NOT NULL THEN RAISE EXCEPTION 'issued job recovered'; END IF;
 IF (SELECT count(*) FROM provisioning_certificates WHERE reservation_id=1 AND revoked_at IS NULL)<>2 OR (SELECT certificate_id FROM provisioning_activations WHERE reservation_id=1)<>1 THEN RAISE EXCEPTION 'certificates or receipt modified'; END IF;
 IF (SELECT count(*) FROM provisioning_renewal_csrs)<>2 THEN RAISE EXCEPTION 'CSR history lost'; END IF;
END $$;
ROLLBACK;
\echo RENEWAL_RECOVERY_POSTGRES_OK
