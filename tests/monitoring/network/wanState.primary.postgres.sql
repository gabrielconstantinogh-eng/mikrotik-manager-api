-- Executed only by the disposable primary ACL rehearsal.
BEGIN;
DO $test$
DECLARE e bigint; i bigint;
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) THEN RAISE EXCEPTION 'Invalid rehearsal context'; END IF;
 IF NOT has_table_privilege('mikrotik_manager','public.monitoring_wan_state','SELECT')
 OR NOT has_table_privilege('mikrotik_manager','public.monitoring_wan_state','INSERT')
 OR NOT has_table_privilege('mikrotik_manager','public.monitoring_wan_state','UPDATE')
 OR has_table_privilege('mikrotik_manager','public.monitoring_wan_state','DELETE,TRUNCATE')
 OR has_table_privilege('mikrotik_manager','public.monitoring_wan_transition_state','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
 OR has_table_privilege('mikrotik_manager','public.monitoring_wan_transitions','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
 THEN RAISE EXCEPTION 'Unexpected WAN ACL'; END IF;
 INSERT INTO public.equipments(name,host,username) VALUES('WAN fixture','192.0.2.10','fixture') RETURNING id INTO e;
 INSERT INTO public.monitoring_interfaces(equipment_id,routeros_id,name,type,classification)
 VALUES(e,'*fixture','ether1','ether','wan_primary') RETURNING id INTO i;
 INSERT INTO public.monitoring_wan_state(equipment_id,observed_at,main_route_status,main_interface_id,policy_status,policy_reason)
 VALUES(e,now(),'observed',i,'unknown','fixture');
 BEGIN
  UPDATE public.monitoring_wan_state SET path_verified=true WHERE equipment_id=e;
  RAISE EXCEPTION 'Unverified path accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE public.monitoring_wan_state SET main_route_status='unknown' WHERE equipment_id=e;
  RAISE EXCEPTION 'Inconsistent main route accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 INSERT INTO public.monitoring_wan_transition_state VALUES(e,repeat('a',64),'primary_active','secondary_active',1,now());
 INSERT INTO public.monitoring_wan_transitions VALUES(e,now(),'failover','primary_active','secondary_active',i);
 BEGIN
  INSERT INTO public.monitoring_wan_transitions VALUES(e,now(),'failover','primary_active','secondary_active',i);
  RAISE EXCEPTION 'Duplicate transition accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN
  INSERT INTO public.monitoring_wan_transitions VALUES(e,now()+interval '1 second','failback','primary_active','secondary_active',i);
  RAISE EXCEPTION 'Invalid transition accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
END $test$;
ROLLBACK;
