BEGIN;
INSERT INTO users(username,password_hash) VALUES('lifecycle-fixture','fake');
INSERT INTO provisioning_address_pool(address,enabled) VALUES('10.10.0.4',true),('10.10.0.5',true),('10.10.0.6',true),('10.10.0.7',true),('10.10.0.8',false);
INSERT INTO provisioning_reservations(address,name,created_by,state,token_expires_at,public_key,key_received_at)
VALUES('10.10.0.4','active',1,'key_received',now()+interval '30 minutes',repeat('A',43)||'=',now()),
('10.10.0.5','abandoned',1,'key_received',now()+interval '30 minutes',repeat('B',43)||'=',now()),
('10.10.0.8','disabled pool',1,'key_received',now()+interval '30 minutes',repeat('C',43)||'=',now());
INSERT INTO provisioning_reservations(address,name,created_by,token_hash,created_at,token_expires_at)
VALUES('10.10.0.6','expired',1,decode(repeat('11',32),'hex'),now()-interval '2 hours',now()-interval '1 hour'),
('10.10.0.7','fresh',1,decode(repeat('22',32),'hex'),now(),now()+interval '1 hour');
INSERT INTO provisioning_wireguard_peers(reservation_id,desired_state,observed_state,claimed_at) VALUES(1,'present','installed',now()),(2,'present','installed',now()),(3,'present','installed',now());
INSERT INTO equipments(name,host,username,provisioning_reservation_id) VALUES('active','10.10.0.4','managed',1);
INSERT INTO monitoring_settings(equipment_id,enabled,username,password_ciphertext,password_nonce,password_auth_tag)
VALUES(1,true,'mkm-monitor',decode('aa','hex'),decode(repeat('aa',12),'hex'),decode(repeat('aa',16),'hex'));
INSERT INTO provisioning_certificates(reservation_id,csr_sha256,spki_sha256,fingerprint_sha256,serial_hex,certificate_pem,not_before,not_after,issued_by)
VALUES(1,repeat('a',64),repeat('b',64),repeat('c',64),'01',repeat('P',100),now()-interval '70 days',now()+interval '20 days',1),
(2,repeat('d',64),repeat('e',64),repeat('f',64),'02',repeat('P',100),now()-interval '70 days',now()+interval '20 days',1);
INSERT INTO provisioning_activations(reservation_id,equipment_id,certificate_id,identity,first_collected_at,activated_by) VALUES(1,1,1,'active',now(),1);
INSERT INTO provisioning_maintenance_ssh(reservation_id,host_fingerprint) VALUES(1,'SHA256:'||repeat('A',43));
INSERT INTO provisioning_renewal_credentials(reservation_id,auth_method) VALUES(1,'ssh');
INSERT INTO provisioning_bootstrap_sessions(reservation_id,proof_hash,created_at,expires_at,proven_at)
VALUES(2,decode(repeat('33',32),'hex'),now()-interval '2 hours',now()-interval '1 hour',now()-interval '90 minutes');
INSERT INTO provisioning_bootstrap_credentials(reservation_id,username,password_ciphertext,password_nonce,password_auth_tag)
VALUES(2,'mkm-monitor',decode(repeat('aa',43),'hex'),decode(repeat('aa',12),'hex'),decode(repeat('aa',16),'hex'));
SELECT public.mkm_renewal_plan(1);
DO $$ DECLARE v JSONB; BEGIN
 IF public.mkm_lifecycle_request(1,NULL,'expired')<>'denied' OR public.mkm_lifecycle_request(5,NULL,'expired')<>'denied' THEN RAISE EXCEPTION 'active or fresh expired'; END IF;
 v:=public.mkm_lifecycle_expire(20);
 IF v IS DISTINCT FROM '{"requested":1,"released":1,"skipped":0}'::jsonb THEN RAISE EXCEPTION 'expiry count %',v; END IF;
 IF (SELECT state FROM provisioning_reservations WHERE id=4)<>'cancelled' OR (SELECT token_hash FROM provisioning_reservations WHERE id=4) IS NOT NULL OR NOT (SELECT enabled FROM provisioning_address_pool WHERE address='10.10.0.6') THEN RAISE EXCEPTION 'unused release'; END IF;
 IF EXISTS(SELECT 1 FROM provisioning_bootstrap_credentials WHERE reservation_id=2) OR EXISTS(SELECT 1 FROM provisioning_certificates WHERE reservation_id=2 AND revoked_at IS NULL) THEN RAISE EXCEPTION 'abandoned credentials retained'; END IF;
 IF public.mkm_lifecycle_finalize(2,1)<>'waiting' OR public.mkm_lifecycle_release_abandoned(2,1,clock_timestamp())<>'denied' THEN RAISE EXCEPTION 'early release'; END IF;
 IF public.mkm_lifecycle_request(1,1,'operator')<>'requested' OR public.mkm_lifecycle_request(1,1,'operator')<>'requested' THEN RAISE EXCEPTION 'request idempotency'; END IF;
 IF public.mkm_maintenance_target(1) IS NOT NULL OR public.mkm_maintenance_renewal(1,NULL,NULL,NULL) IS NOT NULL OR public.mkm_renewal_authorized(1) THEN RAISE EXCEPTION 'renewal not denied'; END IF;
 IF EXISTS(SELECT 1 FROM provisioning_certificates WHERE reservation_id=1 AND revoked_at IS NULL) OR EXISTS(SELECT 1 FROM monitoring_settings WHERE equipment_id=1 AND (enabled OR password_ciphertext IS NOT NULL)) THEN RAISE EXCEPTION 'active credentials retained'; END IF;
 BEGIN UPDATE monitoring_settings SET enabled=true,password_ciphertext=decode('aa','hex'),password_nonce=decode(repeat('aa',12),'hex'),password_auth_tag=decode(repeat('aa',16),'hex') WHERE equipment_id=1; RAISE EXCEPTION 'monitor reenabled'; EXCEPTION WHEN check_violation THEN NULL; END;
 IF public.mkm_lifecycle_request(3,1,'operator')<>'requested' THEN RAISE EXCEPTION 'disabled request'; END IF;
END $$;
-- Synthetic agent observations, NOT evidence of kernel removal.
UPDATE provisioning_wireguard_peers SET observed_state='conflict',observed_at=clock_timestamp(),error_code='PEER_CHANGED' WHERE reservation_id=2;
DO $$ BEGIN IF public.mkm_lifecycle_finalize(2,1)<>'waiting' THEN RAISE EXCEPTION 'conflict finalized'; END IF; END $$;
UPDATE provisioning_wireguard_peers SET observed_state='absent',observed_at=clock_timestamp(),error_code=NULL;
DO $$ BEGIN
 IF public.mkm_lifecycle_finalize(1,1)<>'isolated' OR public.mkm_lifecycle_finalize(2,1)<>'isolated' OR public.mkm_lifecycle_finalize(3,1)<>'isolated' THEN RAISE EXCEPTION 'finalize'; END IF;
 IF public.mkm_lifecycle_release_abandoned(1,1,clock_timestamp())<>'denied' OR public.mkm_lifecycle_release_abandoned(3,1,clock_timestamp())<>'denied' THEN RAISE EXCEPTION 'active or pre-disabled pool released'; END IF;
 BEGIN INSERT INTO equipments(name,host,username) VALUES('wrong','10.10.0.5','admin'); RAISE EXCEPTION 'quarantine bypass'; EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN UPDATE provisioning_address_pool SET enabled=true WHERE address='10.10.0.5'; RAISE EXCEPTION 'pool quarantine bypass'; EXCEPTION WHEN check_violation THEN NULL; END;
 IF public.mkm_lifecycle_release_abandoned(2,1,clock_timestamp()-interval '1 minute')<>'denied' THEN RAISE EXCEPTION 'stale attestation'; END IF;
 IF public.mkm_lifecycle_release_abandoned(2,1,clock_timestamp())<>'released' THEN RAISE EXCEPTION 'release'; END IF;
 IF NOT (SELECT enabled FROM provisioning_address_pool WHERE address='10.10.0.5') OR (SELECT enabled FROM provisioning_address_pool WHERE address='10.10.0.4') THEN RAISE EXCEPTION 'pool state'; END IF;
 IF NOT EXISTS(SELECT 1 FROM provisioning_activations WHERE reservation_id=1) OR NOT EXISTS(SELECT 1 FROM provisioning_reservations WHERE id=2 AND public_key IS NOT NULL AND state='retired') THEN RAISE EXCEPTION 'history lost'; END IF;
 IF (SELECT count(*) FROM audit_logs WHERE action='provisioning.lifecycle_requested' AND entity_id=1)<>1 THEN RAISE EXCEPTION 'audit duplicate'; END IF;
END $$;
DO $$ DECLARE role_name TEXT; BEGIN
 FOREACH role_name IN ARRAY ARRAY['mkm_maintenance','mkm_wireguard_agent','mkm_certificate_manager','mkm_certificate_verifier','mkm_certificate_renewal'] LOOP
 IF has_function_privilege(role_name,'public.mkm_lifecycle_request(bigint,bigint,text)','EXECUTE') OR has_function_privilege(role_name,'public.mkm_lifecycle_finalize(bigint,bigint)','EXECUTE') OR has_function_privilege(role_name,'public.mkm_lifecycle_release_abandoned(bigint,bigint,timestamptz)','EXECUTE') OR has_function_privilege(role_name,'public.mkm_lifecycle_expire(integer)','EXECUTE') THEN RAISE EXCEPTION 'runtime lifecycle privilege: %',role_name; END IF;
 END LOOP;
END $$;
SET LOCAL ROLE mkm_maintenance;
DO $$ BEGIN
 BEGIN PERFORM public.mkm_lifecycle_request(5,1,'operator'); RAISE EXCEPTION 'maintenance allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
ROLLBACK;
\echo PROVISIONING_LIFECYCLE_POSTGRES_OK
