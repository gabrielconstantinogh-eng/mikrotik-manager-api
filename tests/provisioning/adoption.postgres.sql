BEGIN;
INSERT INTO users(username,password_hash) VALUES('adoption-fixture','fake'),('other','fake');
INSERT INTO equipments(name,host,username,description,favorite,password_ciphertext,password_nonce,password_auth_tag)
VALUES('legacy','10.10.0.2','admin','preserve',true,decode('aa','hex'),decode(repeat('aa',12),'hex'),decode(repeat('aa',16),'hex'));
INSERT INTO monitoring_settings(equipment_id,enabled,username,password_ciphertext,password_nonce,password_auth_tag,resource_interval_seconds)
VALUES(1,true,'legacy',decode('bb','hex'),decode(repeat('bb',12),'hex'),decode(repeat('bb',16),'hex'),45);
INSERT INTO monitoring_metrics(equipment_id,metric_type,value,unit,collected_at) VALUES(1,'cpu_load',12,'percent',now()-interval '1 hour');
INSERT INTO provisioning_address_pool(address) VALUES('10.10.0.4'),('10.10.0.5');
INSERT INTO provisioning_reservations(address,name,created_by,token_hash,token_expires_at) VALUES('10.10.0.4','adopt',1,decode(repeat('11',32),'hex'),now()+interval '30 minutes'),('10.10.0.5','new',1,decode(repeat('22',32),'hex'),now()+interval '30 minutes');
INSERT INTO provisioning_bootstrap_credentials(reservation_id,username,password_ciphertext,password_nonce,password_auth_tag) VALUES(1,'mkm-monitor',decode(repeat('cc',43),'hex'),decode(repeat('cc',12),'hex'),decode(repeat('cc',16),'hex'));
DO $$ BEGIN
 IF public.mkm_adoption_prepare(1,1,2,'router-lab')<>'denied' OR public.mkm_adoption_prepare(1,1,1,'router-lab')<>'prepared' THEN RAISE EXCEPTION 'prepare'; END IF;
 IF public.mkm_adoption_candidate(1,1) IS NOT NULL THEN RAISE EXCEPTION 'premature candidate'; END IF;
 IF (SELECT host FROM equipments WHERE id=1)<>'10.10.0.2' THEN RAISE EXCEPTION 'prepare changed equipment'; END IF;
END $$;
UPDATE provisioning_reservations SET state='key_received',token_hash=NULL,public_key=repeat('A',43)||'=',key_received_at=now() WHERE id=1;
INSERT INTO provisioning_wireguard_peers(reservation_id,desired_state,observed_state,claimed_at) VALUES(1,'present','installed',now());
INSERT INTO provisioning_bootstrap_sessions(reservation_id,proof_hash,expires_at,proven_at) VALUES(1,decode(repeat('33',32),'hex'),now()+interval '15 minutes',now());
INSERT INTO provisioning_certificates(reservation_id,csr_sha256,spki_sha256,fingerprint_sha256,serial_hex,certificate_pem,not_before,not_after,issued_by) VALUES(1,repeat('a',64),repeat('b',64),repeat('c',64),'01',repeat('P',100),now()-interval '1 minute',now()+interval '90 days',1);
INSERT INTO provisioning_bootstrap_csrs(reservation_id,csr_pem,csr_sha256,certificate_id,reported_at) VALUES(1,repeat('C',100),repeat('a',64),1,now());
DO $$ DECLARE v jsonb; BEGIN
 v:=public.mkm_adoption_candidate(1,1); IF v IS NULL OR v->>'equipment_id'<>'1' OR public.mkm_adoption_candidate(1,2) IS NOT NULL THEN RAISE EXCEPTION 'candidate'; END IF;
 BEGIN INSERT INTO equipments(name,host,username,provisioning_reservation_id) VALUES('duplicate','10.10.0.4','managed',1); RAISE EXCEPTION 'duplicate permitted'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN UPDATE equipments SET host='10.10.0.4',provisioning_reservation_id=1 WHERE id=1; RAISE EXCEPTION 'unapproved binding'; EXCEPTION WHEN check_violation THEN NULL; END;
 IF public.mkm_adoption_commit(1,1,v->>'snapshot','wrong',5,clock_timestamp())<>'denied' OR public.mkm_adoption_commit(1,1,repeat('0',64),'router-lab',5,clock_timestamp())<>'denied' OR public.mkm_adoption_commit(1,1,v->>'snapshot','router-lab',5,clock_timestamp()-interval '1 minute')<>'denied' THEN RAISE EXCEPTION 'unsafe proof accepted'; END IF;
END $$;
SET LOCAL ROLE mkm_adoption_verify;
DO $$ DECLARE v jsonb; BEGIN
 v:=public.mkm_adoption_candidate(1,1);
 IF public.mkm_adoption_commit(1,1,v->>'snapshot','router-lab',5,clock_timestamp())<>'adopted' THEN RAISE EXCEPTION 'commit'; END IF;
 IF public.mkm_adoption_candidate(1,1) IS NOT NULL THEN RAISE EXCEPTION 'candidate reused'; END IF;
 BEGIN PERFORM public.mkm_adoption_prepare(2,1,1,'other'); RAISE EXCEPTION 'verifier can prepare'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF (SELECT count(*) FROM equipments)<>1 OR NOT EXISTS(SELECT 1 FROM equipments WHERE id=1 AND host='10.10.0.4' AND provisioning_reservation_id=1 AND name='legacy' AND favorite AND description='preserve' AND password_ciphertext=decode('aa','hex')) THEN RAISE EXCEPTION 'equipment history'; END IF;
 IF (SELECT count(*) FROM monitoring_metrics WHERE equipment_id=1 AND metric_type='cpu_load')<>2 OR NOT EXISTS(SELECT 1 FROM monitoring_settings WHERE equipment_id=1 AND resource_interval_seconds=45 AND username='mkm-monitor' AND enabled AND password_ciphertext=decode(repeat('cc',43),'hex')) THEN RAISE EXCEPTION 'monitor history'; END IF;
 IF EXISTS(SELECT 1 FROM provisioning_bootstrap_credentials WHERE reservation_id=1) OR NOT EXISTS(SELECT 1 FROM provisioning_activations WHERE reservation_id=1 AND equipment_id=1) OR (SELECT count(*) FROM audit_logs WHERE action='provisioning.adopted')<>1 THEN RAISE EXCEPTION 'receipt'; END IF;
 BEGIN UPDATE equipments SET provisioning_reservation_id=NULL WHERE id=1; RAISE EXCEPTION 'unbind'; EXCEPTION WHEN check_violation THEN NULL; END;
 IF has_function_privilege('mkm_maintenance','public.mkm_adoption_commit(bigint,bigint,text,text,double precision,timestamptz)','EXECUTE') OR has_function_privilege('mkm_wireguard_agent','public.mkm_adoption_candidate(bigint,bigint)','EXECUTE') THEN RAISE EXCEPTION 'runtime privilege'; END IF;
END $$;
ROLLBACK;
\echo PROVISIONING_ADOPTION_POSTGRES_OK
