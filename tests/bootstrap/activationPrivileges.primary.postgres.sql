-- Disposable primary DB after migration 038. Never execute in production.
BEGIN;
INSERT INTO users(username,password_hash) VALUES('activation-acl-fixture','test-only');
INSERT INTO provisioning_address_pool(address) VALUES('10.11.0.4');
INSERT INTO provisioning_reservations(address,name,created_by,state,token_expires_at,public_key,key_received_at)
VALUES('10.11.0.4','fixture',1,'key_received',now()+interval '30 minutes',repeat('A',43)||'=',now());
INSERT INTO provisioning_wireguard_peers(reservation_id,desired_state,observed_state,claimed_at)
VALUES(1,'present','installed',now());
INSERT INTO provisioning_bootstrap_sessions(reservation_id,proof_hash,expires_at,proven_at)
VALUES(1,decode(repeat('aa',32),'hex'),now()+interval '15 minutes',now());
INSERT INTO provisioning_bootstrap_credentials(reservation_id,username,password_ciphertext,password_nonce,password_auth_tag)
VALUES(1,'mkm-monitor',decode(repeat('ab',43),'hex'),decode(repeat('ab',12),'hex'),decode(repeat('ab',16),'hex'));
INSERT INTO provisioning_certificates(reservation_id,csr_sha256,spki_sha256,fingerprint_sha256,serial_hex,certificate_pem,not_before,not_after,issued_by)
VALUES(1,repeat('a',64),repeat('b',64),repeat('c',64),'01',repeat('P',100),now()-interval '1 day',now()+interval '89 days',1);
INSERT INTO provisioning_bootstrap_csrs(reservation_id,csr_pem,csr_sha256,certificate_id,reported_at)
VALUES(1,repeat('P',100),repeat('a',64),1,now());
DO $$ DECLARE role_name text; BEGIN
 FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'mkm_primary_%' AND rolname<>'mkm_primary_owner' LOOP
  IF has_function_privilege(role_name,'public.mkm_activation_lock_candidate(bigint)','EXECUTE') THEN
   RAISE EXCEPTION 'Technical role can acquire activation lock: %',role_name;
  END IF;
 END LOOP;
 IF has_any_column_privilege('mikrotik_manager','public.provisioning_bootstrap_credentials','UPDATE')
 OR has_any_column_privilege('mikrotik_manager','public.provisioning_bootstrap_csrs','UPDATE')
 OR has_any_column_privilege('mikrotik_manager','public.provisioning_certificates','UPDATE')
 THEN RAISE EXCEPTION 'Compatibility writes remain'; END IF;
END $$;
SET LOCAL ROLE mikrotik_manager;
LOCK TABLE public.equipments IN SHARE ROW EXCLUSIVE MODE;
SELECT reservation_id FROM public.provisioning_bootstrap_sessions WHERE reservation_id=1 FOR UPDATE;
DO $$ BEGIN
 IF public.mkm_activation_lock_candidate(1) IS DISTINCT FROM true
 OR public.mkm_activation_lock_candidate(2) IS DISTINCT FROM false
 OR public.mkm_activation_lock_candidate(NULL) IS DISTINCT FROM false
 THEN RAISE EXCEPTION 'Unexpected candidate lock'; END IF;
 BEGIN
  UPDATE public.provisioning_bootstrap_credentials SET username='mkm-monitor' WHERE reservation_id=1;
  RAISE EXCEPTION 'Credential UPDATE allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  UPDATE public.provisioning_bootstrap_csrs SET created_at=now() WHERE reservation_id=1;
  RAISE EXCEPTION 'CSR UPDATE allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  UPDATE public.provisioning_certificates SET created_at=now() WHERE id=1;
  RAISE EXCEPTION 'Certificate UPDATE allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
UPDATE provisioning_certificates SET revoked_at=now() WHERE id=1;
SET LOCAL ROLE mikrotik_manager;
DO $$ BEGIN IF public.mkm_activation_lock_candidate(1) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Revoked certificate locked'; END IF; END $$;
RESET ROLE;
UPDATE provisioning_certificates SET revoked_at=NULL WHERE id=1;
UPDATE provisioning_bootstrap_sessions SET aborted_at=now() WHERE reservation_id=1;
SET LOCAL ROLE mikrotik_manager;
DO $$ BEGIN IF public.mkm_activation_lock_candidate(1) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Aborted session locked'; END IF; END $$;
RESET ROLE;
UPDATE provisioning_bootstrap_sessions SET aborted_at=NULL WHERE reservation_id=1;
UPDATE provisioning_address_pool SET enabled=false WHERE address='10.11.0.4';
SET LOCAL ROLE mikrotik_manager;
DO $$ BEGIN IF public.mkm_activation_lock_candidate(1) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Disabled pool locked'; END IF; END $$;
RESET ROLE;
ROLLBACK;
\echo MKM_PRIMARY_ACTIVATION_LEAST_PRIVILEGE_OK
