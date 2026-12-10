BEGIN;
INSERT INTO users(username,password_hash) VALUES('enrollment-fixture','fake');
INSERT INTO provisioning_address_pool(address) VALUES('10.10.0.4'),('10.10.0.5');
INSERT INTO provisioning_reservations(address,name,created_by,state,token_expires_at,public_key,key_received_at) VALUES
 ('10.10.0.4','new',1,'key_received',now()+interval '30 minutes',repeat('A',43)||'=',now()),
 ('10.10.0.5','other',1,'key_received',now()+interval '30 minutes',repeat('B',43)||'=',now());
INSERT INTO provisioning_wireguard_peers(reservation_id,desired_state,observed_state,claimed_at) SELECT n,'present','installed',now() FROM generate_series(1,2) n;
INSERT INTO provisioning_bootstrap_sessions(reservation_id,proof_hash,expires_at) VALUES(1,decode(repeat('11',32),'hex'),now()+interval '15 minutes'),(2,decode(repeat('22',32),'hex'),now()+interval '15 minutes');
SET LOCAL ROLE mkm_bootstrap_proof;
DO $$ BEGIN
 IF public.mkm_enrollment_public(1,'10.10.0.4',decode(repeat('11',32),'hex')) IS NOT NULL THEN RAISE EXCEPTION 'proof required'; END IF;
 IF NOT public.mkm_bootstrap_prove(1,'10.10.0.4',decode(repeat('11',32),'hex')) THEN RAISE EXCEPTION 'fixture proof'; END IF;
 IF public.mkm_enrollment_public(1,'10.10.0.5',decode(repeat('11',32),'hex')) IS NOT NULL OR public.mkm_enrollment_public(1,'10.10.0.4',decode(repeat('22',32),'hex')) IS NOT NULL THEN RAISE EXCEPTION 'cross peer or token'; END IF;
 IF public.mkm_enrollment_public(1,'10.10.0.4',decode(repeat('11',32),'hex'))->>'status' IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'request missing'; END IF;
 BEGIN PERFORM public.mkm_enrollment_publish(1,'ssh-ed25519 '||repeat('A',68)); RAISE EXCEPTION 'proof published'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE mkm_enrollment_worker;
DO $$ BEGIN
 IF public.mkm_enrollment_next()->>'phase' IS DISTINCT FROM 'key' THEN RAISE EXCEPTION 'key not selected'; END IF;
 IF public.mkm_enrollment_publish(1,'ssh-ed25519 '||repeat('A',68))<>'key_ready' THEN RAISE EXCEPTION 'publish'; END IF;
 IF public.mkm_enrollment_publish(1,'ssh-ed25519 '||repeat('B',68))<>'denied' OR public.mkm_enrollment_next() IS NOT NULL THEN RAISE EXCEPTION 'overwrite or preactivation verify'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE mkm_bootstrap_proof;
DO $$ BEGIN IF public.mkm_enrollment_public(1,'10.10.0.4',decode(repeat('11',32),'hex'))->>'publicKey' IS DISTINCT FROM ('ssh-ed25519 '||repeat('A',68)) THEN RAISE EXCEPTION 'delivery'; END IF; END $$;
RESET ROLE;
INSERT INTO equipments(name,host,username,provisioning_reservation_id) VALUES('new','10.10.0.4','managed',1),('other','10.10.0.5','managed',2);
INSERT INTO monitoring_settings(equipment_id,enabled,username,password_ciphertext,password_nonce,password_auth_tag) SELECT n,true,'mkm-monitor',decode('aa','hex'),decode(repeat('aa',12),'hex'),decode(repeat('aa',16),'hex') FROM generate_series(1,2) n;
INSERT INTO provisioning_certificates(reservation_id,csr_sha256,spki_sha256,fingerprint_sha256,serial_hex,certificate_pem,not_before,not_after,issued_by) VALUES
(1,repeat('a',64),repeat('b',64),repeat('c',64),'01',repeat('P',100),now()-interval '1 day',now()+interval '89 days',1),
(2,repeat('d',64),repeat('e',64),repeat('f',64),'02',repeat('P',100),now()-interval '1 day',now()+interval '89 days',1);
INSERT INTO provisioning_activations(reservation_id,equipment_id,certificate_id,identity,first_collected_at,activated_by) SELECT n,n,n,'fixture',now(),1 FROM generate_series(1,2) n;
-- Reuse a revoked host pin only; a different per-reservation client key is mandatory in runtime.
INSERT INTO provisioning_maintenance_ssh(reservation_id,host_fingerprint,revoked_at) VALUES(2,'SHA256:'||repeat('A',43),now());
SET LOCAL ROLE mkm_enrollment_worker;
DO $$ BEGIN
 IF public.mkm_enrollment_next()->>'phase' IS DISTINCT FROM 'verify' THEN RAISE EXCEPTION 'verify target'; END IF;
 IF public.mkm_enrollment_finish(1,'ssh-ed25519 '||repeat('A',68),'SHA256:'||repeat('A',43),'other',clock_timestamp())<>'denied' OR public.mkm_enrollment_finish(1,'ssh-ed25519 '||repeat('A',68),'SHA256:'||repeat('A',43),'fixture',clock_timestamp()-interval '1 minute')<>'denied' THEN RAISE EXCEPTION 'bad attestation'; END IF;
 IF public.mkm_enrollment_finish(1,'ssh-ed25519 '||repeat('A',68),'SHA256:'||repeat('A',43),'fixture',clock_timestamp())<>'ssh_enrolled' THEN RAISE EXCEPTION 'enrollment failed'; END IF;
 IF public.mkm_enrollment_next() IS NOT NULL THEN RAISE EXCEPTION 'repeat enrollment'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF public.mkm_maintenance_readiness(1)<>'ssh_enrolled' OR public.mkm_maintenance_schedule_ids(0)<>'1' THEN RAISE EXCEPTION 'schedule'; END IF;
 IF public.mkm_enrollment_public(1,'10.10.0.4',decode(repeat('11',32),'hex')) IS NOT NULL THEN RAISE EXCEPTION 'delivery after activation'; END IF;
 IF public.mkm_lifecycle_request(1,1,'operator')<>'requested' OR public.mkm_maintenance_readiness(1)<>'not_active' THEN RAISE EXCEPTION 'revocation'; END IF;
END $$;
-- Reservation 1 requested but not yet isolated; reservation 2 still active.
SET LOCAL ROLE mkm_enrollment_worker;
DO $$ BEGIN
 IF public.mkm_key_gc_next() IS NOT NULL OR public.mkm_key_gc_target(1) IS NOT NULL OR public.mkm_key_gc_target(2) IS NOT NULL THEN RAISE EXCEPTION 'premature GC'; END IF;
 IF public.mkm_key_gc_record(1,'removed')<>'denied' THEN RAISE EXCEPTION 'premature receipt'; END IF;
 BEGIN PERFORM 1 FROM public.provisioning_maintenance_key_gc; RAISE EXCEPTION 'raw table access'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
UPDATE provisioning_wireguard_peers SET observed_state='absent',observed_at=clock_timestamp(),error_code=NULL WHERE reservation_id=1;
DO $$ BEGIN IF public.mkm_lifecycle_finalize(1,1)<>'isolated' THEN RAISE EXCEPTION 'isolation fixture'; END IF; END $$;
SET LOCAL ROLE mkm_enrollment_worker;
DO $$ BEGIN
 IF public.mkm_key_gc_target(1)->>'automatic' IS DISTINCT FROM 'true' OR public.mkm_key_gc_next()->>'id' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'retired key missing'; END IF;
 IF public.mkm_key_gc_record(1,'deferred')<>'deferred' OR public.mkm_key_gc_next() IS NOT NULL THEN RAISE EXCEPTION 'retry schedule'; END IF;
 IF public.mkm_key_gc_record(1,'removed')<>'removed' OR public.mkm_key_gc_target(1) IS NOT NULL OR public.mkm_key_gc_record(1,'absent')<>'denied' THEN RAISE EXCEPTION 'receipt idempotence'; END IF;
END $$;
RESET ROLE;
-- Manual revoked pin is eligible only after isolation.
DO $$ BEGIN IF public.mkm_lifecycle_request(2,1,'operator')<>'requested' THEN RAISE EXCEPTION 'manual retirement'; END IF; END $$;
UPDATE provisioning_wireguard_peers SET observed_state='absent',observed_at=clock_timestamp(),error_code=NULL WHERE reservation_id=2;
DO $$ BEGIN IF public.mkm_lifecycle_finalize(2,1)<>'isolated' THEN RAISE EXCEPTION 'manual isolation'; END IF; END $$;
SET LOCAL ROLE mkm_enrollment_worker;
DO $$ BEGIN IF public.mkm_key_gc_target(2)->>'automatic' IS DISTINCT FROM 'false' OR public.mkm_key_gc_record(2,'absent')<>'absent' THEN RAISE EXCEPTION 'manual GC'; END IF; END $$;
RESET ROLE;
-- An abandoned enrollment with no published key still owns a local key directory.
INSERT INTO provisioning_address_pool(address) VALUES('10.10.0.6');
INSERT INTO provisioning_reservations(address,name,created_by,state,token_expires_at,public_key,key_received_at) VALUES('10.10.0.6','abandoned',1,'key_received',now()+interval '30 minutes',repeat('C',43)||'=',now());
INSERT INTO provisioning_wireguard_peers(reservation_id,desired_state,observed_state,claimed_at) VALUES(3,'present','installed',now());
INSERT INTO provisioning_bootstrap_sessions(reservation_id,proof_hash,expires_at,proven_at,aborted_at) VALUES(3,decode(repeat('33',32),'hex'),now()+interval '15 minutes',now(),now());
INSERT INTO provisioning_maintenance_enrollment(reservation_id) VALUES(3);
DO $$ BEGIN IF public.mkm_lifecycle_request(3,1,'operator')<>'requested' THEN RAISE EXCEPTION 'abandoned request'; END IF; END $$;
UPDATE provisioning_wireguard_peers SET observed_state='absent',observed_at=clock_timestamp(),error_code=NULL WHERE reservation_id=3;
DO $$ BEGIN IF public.mkm_lifecycle_finalize(3,1)<>'isolated' THEN RAISE EXCEPTION 'abandoned isolation'; END IF; END $$;
SET LOCAL ROLE mkm_enrollment_worker;
DO $$ BEGIN
 IF public.mkm_key_gc_target(3)->>'id' IS DISTINCT FROM '3' OR public.mkm_key_gc_target(3)->>'public_key' IS NOT NULL THEN RAISE EXCEPTION 'abandoned key target'; END IF;
 IF public.mkm_key_gc_record(3,'removed')<>'removed' THEN RAISE EXCEPTION 'abandoned GC'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE mkm_bootstrap_proof;
DO $$ BEGIN BEGIN PERFORM public.mkm_key_gc_next(); RAISE EXCEPTION 'proof role allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END; END $$;
RESET ROLE;
DO $$ BEGIN
 IF (SELECT count(*) FROM public.provisioning_maintenance_key_gc WHERE completed_at IS NOT NULL)<>3 OR (SELECT count(*) FROM public.audit_logs WHERE action='provisioning.maintenance_key_gc')<>3 THEN RAISE EXCEPTION 'audit or receipt count'; END IF;
END $$;
ROLLBACK;
\echo MAINTENANCE_KEY_GC_POSTGRES_OK
