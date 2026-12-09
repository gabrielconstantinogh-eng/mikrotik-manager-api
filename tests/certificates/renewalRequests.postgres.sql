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
SET LOCAL ROLE mkm_certificate_renewal;
DO $$ DECLARE h BYTEA:=decode(repeat('aa',32),'hex'); BEGIN
 IF public.mkm_renewal_request(1,'10.10.0.4',h,NULL,NULL,NULL) IS DISTINCT FROM '{"status":"idle"}'::jsonb THEN RAISE EXCEPTION 'expected idle'; END IF;
 IF public.mkm_renewal_request(1,'10.10.0.5',h,NULL,NULL,NULL) IS NOT NULL OR
    public.mkm_renewal_request(1,'10.10.0.4',decode(repeat('bb',32),'hex'),NULL,NULL,NULL) IS NOT NULL
 THEN RAISE EXCEPTION 'unauthorized discovery'; END IF;
 BEGIN
    PERFORM 1 FROM public.provisioning_renewal_credentials;
    RAISE EXCEPTION 'direct read unexpectedly allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
    PERFORM public.mkm_renewal_plan(1);
    RAISE EXCEPTION 'planning unexpectedly allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE mkm_certificate_manager;
SELECT public.mkm_renewal_plan(1);
RESET ROLE;
SET LOCAL ROLE mkm_certificate_renewal;
DO $$ DECLARE h BYTEA:=decode(repeat('aa',32),'hex'); j JSONB; job BIGINT; BEGIN
 j:=public.mkm_renewal_request(1,'10.10.0.4',h,NULL,NULL,NULL);
 IF j IS NULL OR j->>'status'<>'csr_required' THEN RAISE EXCEPTION 'expected planned'; END IF;
 job:=(j->>'id')::bigint;
 IF public.mkm_renewal_request(1,'10.10.0.4',h,job+1,repeat('A',100),repeat('a',64)) IS NOT NULL THEN RAISE EXCEPTION 'wrong job accepted'; END IF;
 j:=public.mkm_renewal_request(1,'10.10.0.4',h,job,repeat('A',100),repeat('a',64));
 IF j IS DISTINCT FROM jsonb_build_object('status','pending','id',job::text) THEN RAISE EXCEPTION 'submission failed'; END IF;
 IF public.mkm_renewal_request(1,'10.10.0.4',h,job,repeat('A',100),repeat('a',64)) IS DISTINCT FROM j THEN RAISE EXCEPTION 'retry failed'; END IF;
 IF public.mkm_renewal_request(1,'10.10.0.4',h,job,repeat('B',100),repeat('b',64)) IS DISTINCT FROM '{"status":"csr_conflict"}'::jsonb THEN RAISE EXCEPTION 'replacement accepted'; END IF;
 IF public.mkm_renewal_request(1,'10.10.0.4',h,NULL,NULL,NULL) IS DISTINCT FROM j THEN RAISE EXCEPTION 'pending discovery failed'; END IF;
END $$;
RESET ROLE;
UPDATE provisioning_renewal_credentials SET revoked_at=clock_timestamp() WHERE reservation_id=1;
SET LOCAL ROLE mkm_certificate_renewal;
DO $$ BEGIN
 IF public.mkm_renewal_request(1,'10.10.0.4',decode(repeat('aa',32),'hex'),NULL,NULL,NULL) IS NOT NULL THEN RAISE EXCEPTION 'revoked token accepted'; END IF;
END $$;
RESET ROLE;
-- Rotation is a DBA operation in this increment, not exposed to listener.
UPDATE provisioning_renewal_credentials SET credential_hash=decode(repeat('cc',32),'hex'),revoked_at=NULL WHERE reservation_id=1;
UPDATE provisioning_wireguard_peers SET desired_state='absent' WHERE reservation_id=1;
SET LOCAL ROLE mkm_certificate_renewal;
DO $$ BEGIN
 IF public.mkm_renewal_request(1,'10.10.0.4',decode(repeat('cc',32),'hex'),NULL,NULL,NULL) IS NOT NULL THEN RAISE EXCEPTION 'revoked peer accepted'; END IF;
END $$;
RESET ROLE;
UPDATE provisioning_wireguard_peers SET desired_state='present' WHERE reservation_id=1;
SET LOCAL ROLE mkm_certificate_renewal;
DO $$ BEGIN
 IF public.mkm_renewal_request(1,'10.10.0.4',decode(repeat('aa',32),'hex'),NULL,NULL,NULL) IS NOT NULL OR
    (public.mkm_renewal_request(1,'10.10.0.4',decode(repeat('cc',32),'hex'),NULL,NULL,NULL)->>'status') IS DISTINCT FROM 'pending'
 THEN RAISE EXCEPTION 'rotation invalid'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF (SELECT count(*) FROM provisioning_renewal_csrs)<>1 OR
    (SELECT csr_pem FROM provisioning_renewal_csrs)<>repeat('A',100) OR
    (SELECT count(*) FROM audit_logs WHERE action='provisioning.renewal_csr_received')<>1 OR
    (SELECT count(*) FROM provisioning_certificates)<>2 OR
    (SELECT revoked_at FROM provisioning_certificates WHERE id=1) IS NOT NULL OR
    (SELECT certificate_id FROM provisioning_activations WHERE reservation_id=1)<>1
 THEN RAISE EXCEPTION 'unexpected mutation'; END IF;
END $$;
CREATE ROLE mkm_renewal_request_fixture_unprivileged NOLOGIN;
SET LOCAL ROLE mkm_renewal_request_fixture_unprivileged;
DO $$ BEGIN
 BEGIN
    PERFORM public.mkm_renewal_request(1,'10.10.0.4',decode(repeat('cc',32),'hex'),NULL,NULL,NULL);
    RAISE EXCEPTION 'public execute unexpectedly allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
ROLLBACK;
\echo RENEWAL_REQUESTS_POSTGRES_OK
