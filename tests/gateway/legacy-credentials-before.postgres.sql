\set ON_ERROR_STOP on
-- Called only on the disposable database after migrations 001-033.
INSERT INTO public.equipments(id,name,host,username,password_ciphertext,password_nonce,password_auth_tag)
 OVERRIDING SYSTEM VALUE VALUES(900000,'credential-fixture','10.10.0.2','fixture-admin',
 decode('1234','hex'),decode(repeat('01',12),'hex'),decode(repeat('02',16),'hex'));
INSERT INTO public.monitoring_settings(equipment_id,enabled,username,password_ciphertext,password_nonce,password_auth_tag)
 VALUES(900000,true,'mkmanager-monitor',decode('5678','hex'),decode(repeat('03',12),'hex'),decode(repeat('04',16),'hex'));
