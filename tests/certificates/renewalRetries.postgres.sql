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
-- Exercise retry and rejection independently, retaining the same fixture for
-- the original issuance regression. No actual clock change or waiting.
SAVEPOINT retry_fixture;
SET LOCAL ROLE mkm_certificate_renewal;
DO $$ BEGIN
 BEGIN PERFORM public.mkm_renewal_failure(1,1,repeat('1',64),'SIGNER_FAILURE');
 RAISE EXCEPTION 'listener can report signer failures'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
DO $$ DECLARE n INTEGER; expected INTERVAL; actual INTERVAL; BEGIN
 FOR n IN 1..5 LOOP
   SET LOCAL ROLE mkm_certificate_manager;
   IF public.mkm_renewal_failure(1,1,repeat('1',64),'SIGNER_FAILURE')<>(CASE WHEN n=5 THEN 'rejected' ELSE 'retry' END)
   THEN RAISE EXCEPTION 'unexpected retry outcome %',n; END IF;
   IF EXISTS(SELECT 1 FROM public.mkm_renewal_sign_jobs()) THEN RAISE EXCEPTION 'backoff bypass'; END IF;
   IF public.mkm_renewal_failure(1,1,repeat('1',64),'SIGNER_FAILURE')<>'ignored' THEN RAISE EXCEPTION 'duplicate attempt'; END IF;
   IF public.mkm_renewal_store(1,1,'10.10.0.4',repeat('1',64),repeat('2',64),repeat('3',64),'03',repeat('P',100),now(),now()+interval '90 days')<>'ineligible' THEN RAISE EXCEPTION 'store bypass'; END IF;
   RESET ROLE;
   IF (SELECT attempts FROM provisioning_renewal_csrs WHERE renewal_id=1)<>n THEN RAISE EXCEPTION 'wrong attempt'; END IF;
   expected:=CASE n WHEN 1 THEN interval '1 minute' WHEN 2 THEN interval '5 minutes' WHEN 3 THEN interval '15 minutes' ELSE interval '1 hour' END;
   SELECT next_attempt_at-clock_timestamp() INTO actual FROM provisioning_renewal_csrs WHERE renewal_id=1;
   IF actual<expected-interval '5 seconds' OR actual>expected THEN RAISE EXCEPTION 'wrong delay %',actual; END IF;
   UPDATE provisioning_renewal_csrs SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE renewal_id=1;
 END LOOP;
END $$;
SET LOCAL ROLE mkm_certificate_renewal;
DO $$ DECLARE h BYTEA:=decode(repeat('aa',32),'hex'); BEGIN
 IF public.mkm_renewal_poll(1,'10.10.0.4',h,1) IS DISTINCT FROM '{"status":"rejected","id":"1"}'::jsonb THEN RAISE EXCEPTION 'missing rejection'; END IF;
 IF public.mkm_renewal_request(1,'10.10.0.4',h,NULL,NULL,NULL) IS DISTINCT FROM '{"status":"rejected","id":"1"}'::jsonb THEN RAISE EXCEPTION 'discovery missing rejection'; END IF;
 IF public.mkm_renewal_poll(1,'10.10.0.5',h,1) IS NOT NULL THEN RAISE EXCEPTION 'wrong origin'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF (SELECT count(*) FROM audit_logs WHERE action='provisioning.renewal_retry_scheduled')<>4 OR (SELECT count(*) FROM audit_logs WHERE action='provisioning.renewal_rejected')<>1 OR (SELECT count(*) FROM provisioning_certificates WHERE revoked_at IS NOT NULL)<>0 THEN RAISE EXCEPTION 'retry audit or certificate mutation'; END IF;
END $$;
ROLLBACK TO SAVEPOINT retry_fixture;
SAVEPOINT permanent_fixture;
SET LOCAL ROLE mkm_certificate_manager;
DO $$ BEGIN
 IF public.mkm_renewal_failure(1,1,repeat('0',64),'CSR_INVALID')<>'ignored' THEN RAISE EXCEPTION 'wrong CSR accepted'; END IF;
 IF public.mkm_renewal_failure(1,1,repeat('1',64),'CSR_INVALID')<>'rejected' THEN RAISE EXCEPTION 'invalid CSR retried'; END IF;
 IF EXISTS(SELECT 1 FROM public.mkm_renewal_sign_jobs()) THEN RAISE EXCEPTION 'rejected queued'; END IF;
END $$;
RESET ROLE;
ROLLBACK TO SAVEPOINT permanent_fixture;
SAVEPOINT recovered_fixture;
SET LOCAL ROLE mkm_certificate_manager;
DO $$ BEGIN
 IF public.mkm_renewal_failure(1,1,repeat('1',64),'SIGNER_FAILURE')<>'retry' THEN RAISE EXCEPTION 'missing retry'; END IF;
END $$;
RESET ROLE;
UPDATE provisioning_renewal_csrs SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE renewal_id=1;
SET LOCAL ROLE mkm_certificate_manager;
DO $$ BEGIN
 IF (SELECT count(*) FROM public.mkm_renewal_sign_jobs())<>1 THEN RAISE EXCEPTION 'retry not resumed'; END IF;
 IF public.mkm_renewal_store(1,1,'10.10.0.4',repeat('1',64),repeat('2',64),repeat('3',64),'03',repeat('P',100),now(),now()+interval '90 days')<>'issued' THEN RAISE EXCEPTION 'retry did not recover'; END IF;
 IF public.mkm_renewal_failure(1,1,repeat('1',64),'SIGNER_FAILURE')<>'ignored' THEN RAISE EXCEPTION 'issued job failure accepted'; END IF;
END $$;
RESET ROLE;
ROLLBACK TO SAVEPOINT recovered_fixture;

-- Revocation between queue enumeration and commit must block issuance.
UPDATE provisioning_renewal_credentials SET revoked_at=clock_timestamp() WHERE reservation_id=1;
SET LOCAL ROLE mkm_certificate_manager;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.mkm_renewal_sign_jobs()) THEN RAISE EXCEPTION 'revoked credential queued'; END IF;
 IF public.mkm_renewal_store(1,1,'10.10.0.4',repeat('1',64),repeat('2',64),repeat('3',64),'03',repeat('P',100),now(),now()+interval '90 days')<>'ineligible' THEN RAISE EXCEPTION 'revoked credential accepted'; END IF;
END $$;
RESET ROLE;
UPDATE provisioning_renewal_credentials SET revoked_at=NULL WHERE reservation_id=1;
SET LOCAL ROLE mkm_certificate_manager;
DO $$ DECLARE out TEXT; BEGIN
 IF (SELECT count(*) FROM public.mkm_renewal_sign_jobs())<>1 THEN RAISE EXCEPTION 'wrong queue'; END IF;
 IF public.mkm_renewal_store(1,1,'10.10.0.4',repeat('1',64),repeat('b',64),repeat('3',64),'03',repeat('P',100),now(),now()+interval '90 days')<>'key_or_csr_reused' THEN RAISE EXCEPTION 'old key accepted'; END IF;
 IF public.mkm_renewal_store(1,1,'10.10.0.5',repeat('1',64),repeat('2',64),repeat('3',64),'03',repeat('P',100),now(),now()+interval '90 days')<>'ineligible' THEN RAISE EXCEPTION 'wrong address accepted'; END IF;
 out:=public.mkm_renewal_store(1,1,'10.10.0.4',repeat('1',64),repeat('2',64),repeat('3',64),'03',repeat('P',100),now(),now()+interval '90 days');
 IF out<>'issued' THEN RAISE EXCEPTION 'issuance failed: %',out; END IF;
 IF public.mkm_renewal_store(1,1,'10.10.0.4',repeat('1',64),repeat('2',64),repeat('4',64),'04',repeat('P',100),now(),now()+interval '90 days')<>'already_issued' THEN RAISE EXCEPTION 'duplicate issuance'; END IF;
 IF EXISTS(SELECT 1 FROM public.mkm_renewal_sign_jobs()) THEN RAISE EXCEPTION 'issued job queued'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE mkm_certificate_renewal;
DO $$ DECLARE h BYTEA:=decode(repeat('aa',32),'hex'); data JSONB; BEGIN
 data:=public.mkm_renewal_poll(1,'10.10.0.4',h,1);
 IF data IS DISTINCT FROM jsonb_build_object('status','certificate_ready','id','1','certificate',repeat('P',100),'fingerprint',repeat('3',64)) THEN RAISE EXCEPTION 'delivery unavailable during overlap'; END IF;
 IF public.mkm_renewal_poll(1,'10.10.0.5',h,1) IS NOT NULL OR public.mkm_renewal_poll(1,'10.10.0.4',h,2) IS NOT NULL OR public.mkm_renewal_poll(1,'10.10.0.4',decode(repeat('bb',32),'hex'),1) IS NOT NULL THEN RAISE EXCEPTION 'unauthorized delivery'; END IF;
END $$;
RESET ROLE;
UPDATE provisioning_wireguard_peers SET desired_state='absent' WHERE reservation_id=1;
SET LOCAL ROLE mkm_certificate_renewal;
DO $$ BEGIN
 IF public.mkm_renewal_poll(1,'10.10.0.4',decode(repeat('aa',32),'hex'),1) IS NOT NULL THEN RAISE EXCEPTION 'revoked peer delivery'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF (SELECT count(*) FROM provisioning_certificates)<>3 OR (SELECT count(*) FROM provisioning_certificates WHERE reservation_id=1 AND revoked_at IS NULL)<>2 OR (SELECT certificate_id FROM provisioning_activations WHERE reservation_id=1)<>1 OR (SELECT count(*) FROM audit_logs WHERE action='provisioning.renewal_certificate_issued')<>1 OR NOT EXISTS(SELECT 1 FROM provisioning_certificate_renewals j JOIN provisioning_certificates c ON c.id=j.new_certificate_id WHERE j.id=1 AND c.csr_sha256=repeat('1',64)) THEN RAISE EXCEPTION 'unexpected mutation'; END IF;
END $$;
ROLLBACK;
\echo RENEWAL_RETRIES_POSTGRES_OK
