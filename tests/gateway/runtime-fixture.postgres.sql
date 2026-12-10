\set ON_ERROR_STOP on
BEGIN;
INSERT INTO public.users(username,password_hash) VALUES('gateway-op','fixture'),('gateway-other','fixture');
INSERT INTO public.user_sessions(user_id,refresh_token_hash,expires_at)
 VALUES(1,'fixture-one',now()+interval '1 hour'),(1,'fixture-two',now()+interval '1 hour'),(2,'fixture-three',now()+interval '1 hour');
INSERT INTO public.provisioning_address_pool(address) VALUES('10.10.0.4'),('10.10.0.5');
INSERT INTO public.provisioning_reservations(address,name,created_by,state,token_expires_at,public_key,key_received_at)
 VALUES('10.10.0.4','gateway-fixture',1,'key_received',now()+interval '30 minutes',:'peer_key',now()),
 ('10.10.0.5','not-activated',1,'key_received',now()+interval '30 minutes',repeat('B',43)||'=',now());
INSERT INTO public.provisioning_wireguard_peers(reservation_id,desired_state,observed_state,claimed_at)
 VALUES(1,'present','installed',now()),(2,'present','installed',now());
INSERT INTO public.equipments(name,host,username,provisioning_reservation_id)
 VALUES('managed','10.10.0.4','managed',1),('legacy','192.0.2.10','legacy',NULL);
INSERT INTO public.provisioning_certificates(reservation_id,csr_sha256,spki_sha256,fingerprint_sha256,serial_hex,certificate_pem,not_before,not_after,issued_by)
 VALUES(1,repeat('a',64),repeat('b',64),repeat('c',64),'01',repeat('P',100),now()-interval '1 day',now()+interval '89 days',1);
INSERT INTO public.provisioning_activations(reservation_id,equipment_id,certificate_id,identity,first_collected_at,activated_by)
 VALUES(1,1,1,'fixture',now(),1);
INSERT INTO public.gateway_operators(user_id) VALUES(1);
CREATE ROLE mkm_gateway_lab_api LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
CREATE ROLE mkm_gateway_transport LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
GRANT USAGE ON SCHEMA public TO mkm_gateway_lab_api,mkm_gateway_transport;
GRANT SELECT (id,is_active) ON public.users TO mkm_gateway_lab_api;
GRANT SELECT (id,user_id,revoked_at,expires_at) ON public.user_sessions TO mkm_gateway_lab_api;
GRANT EXECUTE ON FUNCTION public.mkm_gateway_issue(bigint,bigint,bigint,text,bytea) TO mkm_gateway_lab_api;
GRANT EXECUTE ON FUNCTION public.mkm_gateway_claim(bigint,bigint,bytea),public.mkm_gateway_live(bigint),public.mkm_gateway_end(bigint,text),public.mkm_gateway_start_allowed() TO mkm_gateway_transport;
COMMIT;
