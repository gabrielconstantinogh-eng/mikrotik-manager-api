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

SET LOCAL ROLE mkm_maintenance;
DO $$ BEGIN
 IF public.mkm_maintenance_target(1) IS NOT NULL THEN RAISE EXCEPTION 'unenrolled target allowed'; END IF;
 BEGIN PERFORM 1 FROM public.provisioning_maintenance_ssh; RAISE EXCEPTION 'direct table read allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.mkm_renewal_sign_jobs(); RAISE EXCEPTION 'sign jobs accessible'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
INSERT INTO public.provisioning_maintenance_ssh(reservation_id,host_fingerprint) VALUES(1,'SHA256:'||repeat('A',43));
SET LOCAL ROLE mkm_maintenance;
DO $$ BEGIN
 IF public.mkm_maintenance_target(1) IS DISTINCT FROM jsonb_build_object('reservation_id','1','equipment_id','1','host','10.10.0.4','host_fingerprint','SHA256:'||repeat('A',43)) THEN RAISE EXCEPTION 'wrong target'; END IF;
 IF public.mkm_maintenance_target(2) IS NOT NULL THEN RAISE EXCEPTION 'unactivated target allowed'; END IF;
END $$;
RESET ROLE;
UPDATE public.provisioning_maintenance_ssh SET revoked_at=clock_timestamp() WHERE reservation_id=1;
SET LOCAL ROLE mkm_maintenance;
DO $$ BEGIN IF public.mkm_maintenance_target(1) IS NOT NULL THEN RAISE EXCEPTION 'revoked enrollment allowed'; END IF; END $$;
RESET ROLE;
UPDATE public.provisioning_maintenance_ssh SET revoked_at=NULL WHERE reservation_id=1;
UPDATE public.provisioning_wireguard_peers SET desired_state='absent' WHERE reservation_id=1;
SET LOCAL ROLE mkm_maintenance;
DO $$ BEGIN IF public.mkm_maintenance_target(1) IS NOT NULL THEN RAISE EXCEPTION 'revoked peer allowed'; END IF; END $$;
RESET ROLE;
UPDATE public.provisioning_wireguard_peers SET desired_state='present' WHERE reservation_id=1;
UPDATE public.monitoring_settings SET enabled=false WHERE equipment_id=1;
SET LOCAL ROLE mkm_maintenance;
DO $$ BEGIN IF public.mkm_maintenance_target(1) IS NOT NULL THEN RAISE EXCEPTION 'disabled monitor allowed'; END IF; END $$;
RESET ROLE;
ROLLBACK;
\echo MAINTENANCE_TARGET_POSTGRES_OK
