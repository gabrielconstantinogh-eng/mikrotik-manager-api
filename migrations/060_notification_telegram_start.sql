BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='059_notification_enrollment_contracts.sql') THEN RAISE EXCEPTION 'Migration 059 required'; END IF;
 IF current_database()='mikrotik_manager' AND (current_user<>'mkm_primary_owner' OR NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner'))) THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;
CREATE FUNCTION public.mkm_notify_rate_telegram_start(p_lookup text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE at_time timestamptz; blocked timestamptz; keys text[]; limits int[]; spans int[];
 k text; i int; start_at timestamptz; used_now int;
BEGIN
 IF p_lookup IS NULL OR p_lookup !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Invalid lookup'; END IF;
 SELECT blocked_until INTO STRICT blocked FROM public.notification_provider_pause WHERE channel='telegram' FOR UPDATE;
 at_time:=clock_timestamp();
 IF blocked>at_time THEN RETURN false; END IF;
 keys:=ARRAY['telegram:global-minute','telegram:global-day','telegram:start-global','telegram:start-chat:'||p_lookup];
 limits:=ARRAY[60,3000,10,2];spans:=ARRAY[60,86400,60,3600];
 FOR i IN 1..array_length(keys,1) LOOP
  k:=keys[i];start_at:=to_timestamp(floor(extract(epoch FROM at_time)/spans[i])*spans[i]);
  SELECT CASE WHEN b.window_start=start_at THEN b.used ELSE 0 END INTO used_now FROM public.notification_rate_buckets b WHERE b.bucket_key=k;
  IF COALESCE(used_now,0)>=limits[i] THEN RETURN false; END IF;
 END LOOP;
 FOR i IN 1..array_length(keys,1) LOOP
  start_at:=to_timestamp(floor(extract(epoch FROM at_time)/spans[i])*spans[i]);
  INSERT INTO public.notification_rate_buckets AS b(bucket_key,window_start,used,expires_at)
  VALUES(keys[i],start_at,1,start_at+make_interval(secs=>spans[i])+interval '2 days')
  ON CONFLICT(bucket_key) DO UPDATE SET used=CASE WHEN b.window_start=EXCLUDED.window_start THEN b.used+1 ELSE 1 END,window_start=EXCLUDED.window_start,expires_at=EXCLUDED.expires_at;
 END LOOP;
 RETURN true;
END
$fn$;
REVOKE ALL ON FUNCTION public.mkm_notify_rate_telegram_start(text) FROM PUBLIC,mikrotik_manager;
INSERT INTO public.schema_migrations(version) VALUES('060_notification_telegram_start.sql');
COMMIT;
