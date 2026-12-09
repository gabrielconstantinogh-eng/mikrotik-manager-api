INSERT INTO users(username,password_hash) VALUES('fixture','fake');
INSERT INTO provisioning_address_pool(address) VALUES('10.10.0.4'),('10.10.0.5'),('10.10.0.6');
INSERT INTO provisioning_reservations(address,name,created_by,state,token_expires_at,public_key,key_received_at)
VALUES('10.10.0.4','archived',1,'key_received',now()+interval '30 minutes',repeat('A',43)||'=',now()),
('10.10.0.5','active',1,'key_received',now()+interval '30 minutes',repeat('B',43)||'=',now()),
('10.10.0.6','isolating',1,'key_received',now()+interval '30 minutes',repeat('C',43)||'=',now());
INSERT INTO provisioning_wireguard_peers(reservation_id,desired_state,observed_state,claimed_at) VALUES(1,'present','installed',now()),(2,'present','installed',now()),(3,'present','installed',now());
INSERT INTO equipments(name,host,username,provisioning_reservation_id) VALUES('archived','10.10.0.4','managed',1),('active','10.10.0.5','managed',2),('isolating','10.10.0.6','managed',3),('legacy','10.10.0.2','admin',NULL);
INSERT INTO monitoring_settings(equipment_id,enabled,username,password_ciphertext,password_nonce,password_auth_tag,status,last_check_at,last_success_at)
SELECT i,true,'mkm-monitor',decode('aa','hex'),decode(repeat('aa',12),'hex'),decode(repeat('aa',16),'hex'),'online',now(),now() FROM generate_series(1,3) i;
INSERT INTO provisioning_certificates(reservation_id,csr_sha256,spki_sha256,fingerprint_sha256,serial_hex,certificate_pem,not_before,not_after,issued_by)
VALUES(1,repeat('a',64),repeat('b',64),repeat('c',64),'01',repeat('P',100),now()-interval '1 day',now()+interval '89 days',1),
(3,repeat('d',64),repeat('e',64),repeat('f',64),'02',repeat('P',100),now()-interval '1 day',now()+interval '89 days',1);
INSERT INTO provisioning_activations(reservation_id,equipment_id,certificate_id,identity,first_collected_at,activated_by) VALUES(1,1,1,'archived',now(),1),(3,3,2,'isolating',now(),1);
INSERT INTO monitoring_metrics(equipment_id,metric_type,value,unit) VALUES(1,'cpu_load',7,'percent');
INSERT INTO monitoring_events(equipment_id,event_type,severity,message) VALUES(1,'equipment_offline','critical','old'),(2,'equipment_offline','critical','active'),(3,'equipment_offline','critical','isolating');
DO $$ BEGIN
 IF public.mkm_lifecycle_request(1,1,'operator')<>'requested' OR public.mkm_lifecycle_request(3,1,'operator')<>'requested' THEN RAISE EXCEPTION 'request failed'; END IF;
END $$;
UPDATE provisioning_wireguard_peers SET observed_state='absent',observed_at=clock_timestamp(),error_code=NULL WHERE reservation_id=1;
DO $$ BEGIN IF public.mkm_lifecycle_finalize(1,1)<>'isolated' THEN RAISE EXCEPTION 'finalize failed'; END IF; END $$;
CREATE ROLE mkm_archive_read LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
GRANT USAGE ON SCHEMA public TO mkm_archive_read;
GRANT SELECT ON equipments, provisioning_reservations,provisioning_wireguard_peers,monitoring_settings,monitoring_metrics,monitoring_resource_latest,monitoring_events,monitoring_interfaces,monitoring_wireguard_peers,monitoring_metric_rollups,provisioning_bootstrap_sessions,provisioning_bootstrap_csrs,provisioning_activations TO mkm_archive_read;
