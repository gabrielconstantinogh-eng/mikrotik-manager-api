BEGIN;
INSERT INTO users(username,password_hash) VALUES('decommission-fixture','fake');
INSERT INTO provisioning_address_pool(address) VALUES('10.10.0.4'),('10.10.0.5'),('10.10.0.6');
INSERT INTO provisioning_reservations(address,name,created_by,state,token_expires_at,public_key,key_received_at)
VALUES('10.10.0.4','archive',1,'key_received',now()+interval '30 minutes',repeat('A',43)||'=',now()),
('10.10.0.5','purge',1,'key_received',now()+interval '30 minutes',repeat('B',43)||'=',now()),
('10.10.0.6','keep',1,'key_received',now()+interval '30 minutes',repeat('C',43)||'=',now());
INSERT INTO provisioning_wireguard_peers(reservation_id,desired_state,observed_state,claimed_at) SELECT n,'present','installed',now() FROM generate_series(1,3) n;
INSERT INTO equipments(name,host,username,provisioning_reservation_id) VALUES('archive','10.10.0.4','managed',1),('purge','10.10.0.5','managed',2),('keep','10.10.0.6','managed',3);
INSERT INTO monitoring_settings(equipment_id,enabled,username,password_ciphertext,password_nonce,password_auth_tag) SELECT n,true,'mkm-monitor',decode('aa','hex'),decode(repeat('aa',12),'hex'),decode(repeat('aa',16),'hex') FROM generate_series(1,3) n;
INSERT INTO monitoring_metrics(equipment_id,metric_type,value,unit) SELECT n,'cpu_load',7,'percent' FROM generate_series(1,3) n;
INSERT INTO monitoring_events(equipment_id,event_type,severity,message) SELECT n,'equipment_offline','critical','fixture' FROM generate_series(1,3) n;
INSERT INTO monitoring_interfaces(equipment_id,routeros_id,name,type) SELECT n,'*1','ether1','ether' FROM generate_series(1,3) n;
INSERT INTO monitoring_event_state(equipment_id,event_type) SELECT n,'equipment_offline' FROM generate_series(1,3) n;
INSERT INTO monitoring_wireguard_peers(equipment_id,interface_id,routeros_id,public_key) SELECT n,n,'*2',repeat('Q',43)||'=' FROM generate_series(1,3) n;
INSERT INTO monitoring_resource_latest(equipment_id,metric_type,value,unit,collected_at) SELECT n,'memory_total',1024,'bytes',now() FROM generate_series(1,3) n;
INSERT INTO monitoring_metric_rollups(equipment_id,metric_type,unit,resolution_seconds,bucket_start,sample_count,value_sum,value_min,value_max,first_sample_at,last_sample_at) SELECT n,'cpu_load','percent',300,date_bin('5 minutes',now(),'1970-01-01'::timestamptz),1,7,7,7,now(),now() FROM generate_series(1,3) n;
INSERT INTO provisioning_certificates(reservation_id,csr_sha256,spki_sha256,fingerprint_sha256,serial_hex,certificate_pem,not_before,not_after,issued_by)
VALUES(1,repeat('a',64),repeat('b',64),repeat('c',64),'01',repeat('P',100),now()-interval '1 day',now()+interval '89 days',1),
(2,repeat('d',64),repeat('e',64),repeat('f',64),'02',repeat('P',100),now()-interval '1 day',now()+interval '89 days',1),
(3,repeat('1',64),repeat('2',64),repeat('3',64),'03',repeat('P',100),now()-interval '1 day',now()+interval '89 days',1);
INSERT INTO provisioning_activations(reservation_id,equipment_id,certificate_id,identity,first_collected_at,activated_by) SELECT n,n,n,'fixture',now(),1 FROM generate_series(1,3) n;
INSERT INTO provisioning_maintenance_ssh(reservation_id,host_fingerprint) VALUES(2,'SHA256:'||repeat('A',43));
INSERT INTO provisioning_renewal_credentials(reservation_id,auth_method) VALUES(2,'ssh');
DO $$ BEGIN IF public.mkm_maintenance_readiness(2)<>'ssh_enrolled' OR public.mkm_maintenance_readiness(3)<>'not_enrolled' OR public.mkm_maintenance_schedule_ids(0)<>'2' OR public.mkm_maintenance_schedule_ids(2)<>'2' THEN RAISE EXCEPTION 'maintenance scheduling eligibility'; END IF; END $$;
-- Untrusted caller can submit only; no direct execute on worker functions.
CREATE ROLE mkm_decommission_fixture_api NOLOGIN;
GRANT USAGE ON SCHEMA public TO mkm_decommission_fixture_api;
GRANT EXECUTE ON FUNCTION public.mkm_decommission_enqueue(bigint,bigint,text,text),public.mkm_decommission_status(bigint),public.mkm_decommission_cleanup(bigint) TO mkm_decommission_fixture_api;
SET LOCAL ROLE mkm_decommission_fixture_api;
DO $$ BEGIN
 IF public.mkm_decommission_enqueue(2,1,'purge','wrong')<>'denied' OR public.mkm_decommission_enqueue(99,1,'purge','EXCLUIR 99')<>'denied' OR public.mkm_decommission_enqueue(2,999,'purge','EXCLUIR 2')<>'denied' THEN RAISE EXCEPTION 'invalid request accepted'; END IF;
 IF public.mkm_decommission_enqueue(1,1,'archive','ARQUIVAR 1')<>'pending' OR public.mkm_decommission_enqueue(2,1,'purge','EXCLUIR 2')<>'pending' OR public.mkm_decommission_enqueue(2,1,'archive','ARQUIVAR 2')<>'denied' THEN RAISE EXCEPTION 'queue failure'; END IF;
 IF public.mkm_decommission_cleanup(2) IS NOT NULL THEN RAISE EXCEPTION 'cleanup before isolation'; END IF;
 BEGIN PERFORM public.mkm_decommission_step(2,clock_timestamp()); RAISE EXCEPTION 'API executed worker'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
DO $$ BEGIN
 BEGIN DELETE FROM equipments WHERE id=2; RAISE EXCEPTION 'direct delete allowed'; EXCEPTION WHEN check_violation THEN NULL; END;
 IF (SELECT count(*) FROM monitoring_metrics)<>3 THEN RAISE EXCEPTION 'premature deletion'; END IF;
END $$;
SET LOCAL ROLE mkm_decommission_worker;
DO $$ BEGIN
 IF public.mkm_decommission_step(1,NULL)<>'isolating' OR public.mkm_decommission_step(2,NULL)<>'isolating' THEN RAISE EXCEPTION 'request failed'; END IF;
 IF public.mkm_decommission_step(2,NULL)<>'waiting' OR public.mkm_decommission_step(2,clock_timestamp())<>'waiting' THEN RAISE EXCEPTION 'premature finalize'; END IF;
 BEGIN PERFORM public.mkm_decommission_enqueue(3,1,'purge','EXCLUIR 3'); RAISE EXCEPTION 'worker enqueued'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
-- Synthetic agent observations: real kernel proof tested separately.
UPDATE provisioning_wireguard_peers SET observed_state='absent',observed_at=clock_timestamp(),error_code=NULL WHERE reservation_id IN(1,2);
SET LOCAL ROLE mkm_decommission_worker;
DO $$ BEGIN
 IF public.mkm_decommission_step(2,clock_timestamp()-interval '1 minute')<>'waiting' THEN RAISE EXCEPTION 'stale proof'; END IF;
 IF public.mkm_decommission_step(1,clock_timestamp())<>'archived' OR public.mkm_decommission_step(2,clock_timestamp())<>'purged' OR public.mkm_decommission_step(2,clock_timestamp())<>'purged' THEN RAISE EXCEPTION 'finish failed'; END IF;
END $$;
RESET ROLE;
DO $$ DECLARE tab text; n bigint; BEGIN
 FOREACH tab IN ARRAY ARRAY['monitoring_metrics','monitoring_metric_rollups','monitoring_resource_latest','monitoring_settings','monitoring_interfaces','monitoring_events','monitoring_wireguard_peers','monitoring_event_state'] LOOP
  EXECUTE format('SELECT count(*) FROM public.%I WHERE equipment_id=2',tab) INTO n;
  IF n<>0 THEN RAISE EXCEPTION 'data retained: %',tab; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM equipments WHERE id=2) OR NOT EXISTS(SELECT 1 FROM provisioning_activations WHERE reservation_id=2 AND equipment_id IS NULL) OR NOT EXISTS(SELECT 1 FROM provisioning_certificates WHERE reservation_id=2 AND revoked_at IS NOT NULL) OR NOT EXISTS(SELECT 1 FROM provisioning_maintenance_ssh WHERE reservation_id=2 AND revoked_at IS NOT NULL) THEN RAISE EXCEPTION 'receipt or revocation wrong'; END IF;
 IF (SELECT count(*) FROM monitoring_metrics WHERE equipment_id IN(1,3))<>2 OR (SELECT enabled FROM provisioning_address_pool WHERE address='10.10.0.4') OR NOT (SELECT enabled FROM provisioning_address_pool WHERE address='10.10.0.5') OR (SELECT status FROM provisioning_decommission WHERE reservation_id=2)<>'purged' THEN RAISE EXCEPTION 'archive/pool/other equipment wrong'; END IF;
 IF public.mkm_maintenance_readiness(2)<>'not_active' OR public.mkm_maintenance_schedule_ids(0) IS NOT NULL THEN RAISE EXCEPTION 'retired maintenance'; END IF;
 IF public.mkm_decommission_cleanup(2) IS NULL OR public.mkm_decommission_cleanup(3) IS NOT NULL THEN RAISE EXCEPTION 'cleanup scope'; END IF;
 -- Confirm a new reservation can take the former IP, but cannot reuse the old key.
 INSERT INTO provisioning_reservations(address,name,created_by,token_hash,token_expires_at) VALUES('10.10.0.5','reuse',1,decode(repeat('12',32),'hex'),now()+interval '30 minutes');
 BEGIN UPDATE provisioning_reservations SET state='key_received',token_hash=NULL,public_key=repeat('B',43)||'=',key_received_at=now() WHERE name='reuse'; RAISE EXCEPTION 'old key reused'; EXCEPTION WHEN unique_violation THEN NULL; END;
 IF public.mkm_decommission_enqueue(1,1,'purge','EXCLUIR 1')<>'pending' THEN RAISE EXCEPTION 'archive upgrade denied'; END IF;
 IF public.mkm_decommission_step(1,NULL)<>'isolating' OR public.mkm_decommission_step(1,clock_timestamp())<>'purged' THEN RAISE EXCEPTION 'archive purge failed'; END IF;
 IF (SELECT count(*) FROM monitoring_metrics)<>1 THEN RAISE EXCEPTION 'unrelated equipment affected'; END IF;
END $$;
ROLLBACK;
\echo PROVISIONING_DECOMMISSION_POSTGRES_OK
