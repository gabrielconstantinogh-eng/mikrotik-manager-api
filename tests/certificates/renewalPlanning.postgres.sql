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
VALUES(1,repeat('a',64),repeat('b',64),repeat('c',64),'01',repeat('P',100),now()-interval '40 days',now()+interval '50 days',1),
      (2,repeat('d',64),repeat('e',64),repeat('f',64),'02',repeat('P',100),now()-interval '70 days',now()+interval '20 days',1);
INSERT INTO provisioning_activations(reservation_id,equipment_id,certificate_id,identity,first_collected_at,activated_by)
VALUES(1,1,1,'lab',now(),1);

SET LOCAL ROLE mkm_certificate_manager;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.mkm_renewal_candidates()) OR public.mkm_renewal_plan(1) IS NOT NULL
    OR public.mkm_renewal_plan(2) IS NOT NULL THEN RAISE EXCEPTION 'premature/unactivated plan'; END IF;
END $$;
RESET ROLE;
UPDATE provisioning_certificates SET not_after=now()+interval '20 days' WHERE id=1;
UPDATE monitoring_settings SET enabled=false WHERE equipment_id=1;
DO $$ BEGIN IF public.mkm_renewal_plan(1) IS NOT NULL THEN RAISE EXCEPTION 'disabled accepted'; END IF; END $$;
UPDATE monitoring_settings SET enabled=true WHERE equipment_id=1;
UPDATE provisioning_wireguard_peers SET desired_state='absent' WHERE reservation_id=1;
DO $$ BEGIN IF public.mkm_renewal_plan(1) IS NOT NULL THEN RAISE EXCEPTION 'revoked peer accepted'; END IF; END $$;
UPDATE provisioning_wireguard_peers SET desired_state='present' WHERE reservation_id=1;
UPDATE provisioning_address_pool SET enabled=false WHERE address='10.10.0.4';
DO $$ BEGIN IF public.mkm_renewal_plan(1) IS NOT NULL THEN RAISE EXCEPTION 'disabled pool accepted'; END IF; END $$;
UPDATE provisioning_address_pool SET enabled=true WHERE address='10.10.0.4';
UPDATE provisioning_certificates SET not_after=now()-interval '1 day' WHERE id=1;
DO $$ BEGIN IF public.mkm_renewal_plan(1) IS NOT NULL THEN RAISE EXCEPTION 'expired certificate accepted'; END IF; END $$;
UPDATE provisioning_certificates SET not_after=now()+interval '20 days',revoked_at=now() WHERE id=1;
DO $$ BEGIN IF public.mkm_renewal_plan(1) IS NOT NULL THEN RAISE EXCEPTION 'revoked certificate accepted'; END IF; END $$;
UPDATE provisioning_certificates SET revoked_at=NULL WHERE id=1;
INSERT INTO provisioning_certificates(reservation_id,csr_sha256,spki_sha256,fingerprint_sha256,serial_hex,certificate_pem,not_before,not_after,issued_by)
VALUES(1,repeat('1',64),repeat('2',64),repeat('3',64),'03',repeat('P',100),now()-interval '1 day',now()+interval '89 days',1);
DO $$ BEGIN IF public.mkm_renewal_plan(1) IS NOT NULL THEN RAISE EXCEPTION 'overlap accepted'; END IF; END $$;
UPDATE provisioning_certificates SET revoked_at=now() WHERE id=3;
SET LOCAL ROLE mkm_certificate_manager;
DO $$ DECLARE first_job JSONB; second_job JSONB; BEGIN
 IF (SELECT array_agg(reservation_id) FROM public.mkm_renewal_candidates()) IS DISTINCT FROM ARRAY['1']::TEXT[] THEN RAISE EXCEPTION 'wrong candidates'; END IF;
 first_job:=public.mkm_renewal_plan(1);
 second_job:=public.mkm_renewal_plan(1);
 IF first_job IS NULL OR second_job IS NULL OR first_job->>'created'<>'true' OR second_job->>'created'<>'false'
    OR first_job->>'id' IS DISTINCT FROM second_job->>'id' THEN RAISE EXCEPTION 'not idempotent'; END IF;
 IF EXISTS(SELECT 1 FROM public.mkm_renewal_candidates()) THEN RAISE EXCEPTION 'planned job returned again'; END IF;
 BEGIN
    PERFORM 1 FROM public.provisioning_certificate_renewals;
    RAISE EXCEPTION 'direct read unexpectedly allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF (SELECT count(*) FROM provisioning_certificate_renewals)<>1 OR
    (SELECT count(*) FROM audit_logs WHERE action='provisioning.certificate_renewal_planned')<>1 OR
    (SELECT count(*) FROM provisioning_certificates)<>3 OR
    (SELECT revoked_at FROM provisioning_certificates WHERE id=1) IS NOT NULL OR
    (SELECT certificate_id FROM provisioning_activations WHERE reservation_id=1)<>1
 THEN RAISE EXCEPTION 'unexpected mutation'; END IF;
 BEGIN
    INSERT INTO provisioning_certificate_renewals(reservation_id,previous_certificate_id) VALUES(1,2);
    RAISE EXCEPTION 'cross-reservation link accepted';
 EXCEPTION WHEN foreign_key_violation THEN NULL; END;
END $$;
CREATE ROLE mkm_renewal_fixture_unprivileged NOLOGIN;
SET LOCAL ROLE mkm_renewal_fixture_unprivileged;
DO $$ BEGIN
 BEGIN
   PERFORM public.mkm_renewal_plan(1);
   RAISE EXCEPTION 'public function unexpectedly allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
ROLLBACK;
\echo RENEWAL_PLANNING_POSTGRES_OK
