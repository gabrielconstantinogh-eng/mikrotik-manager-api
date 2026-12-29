BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='046_notification_transition_capture.sql')
 THEN RAISE EXCEPTION 'Migration 046 required'; END IF;
 IF current_database()='mikrotik_manager' AND
 (current_user<>'mkm_primary_owner' OR NOT EXISTS(SELECT 1 FROM pg_database
 WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner')))
 THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;
-- All budgets are installation-local; no plaintext destination or secret.
CREATE TABLE public.notification_rate_buckets(
 bucket_key text PRIMARY KEY CHECK(length(bucket_key) BETWEEN 1 AND 160),
 window_start timestamptz NOT NULL,
 used integer NOT NULL CHECK(used BETWEEN 0 AND 10000),
 expires_at timestamptz NOT NULL
);
CREATE INDEX idx_notification_rate_expiry ON public.notification_rate_buckets(expires_at);
CREATE TABLE public.notification_provider_pause(
 channel text PRIMARY KEY CHECK(channel IN ('email','telegram')),
 blocked_until timestamptz NOT NULL DEFAULT '-infinity',
 updated_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
INSERT INTO public.notification_provider_pause(channel) VALUES('email'),('telegram');

-- Internal only. Serialized by a channel row lock; all budgets are checked
-- before any consumption. Fixed UTC windows, not a sliding-window SLA.
CREATE FUNCTION public.mkm_notification_reserve(p_channel text,p_kind text,p_subject text,p_destination text DEFAULT NULL)
RETURNS TABLE(allowed boolean,retry_after_seconds integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE at_time timestamptz; blocked timestamptz; keys text[]; limits int[]; spans int[];
 k text; i int; start_at timestamptz; finish_at timestamptz; used_now int; delay int:=0;
BEGIN
 IF p_channel IS NULL OR p_channel NOT IN ('email','telegram') OR p_kind IS NULL OR
 p_kind NOT IN ('urgent','digest','challenge','confirm') OR
 (p_channel='telegram' AND p_kind='digest') OR p_subject IS NULL OR
 p_subject !~ '^[1-9][0-9]{0,18}$' OR p_subject::numeric>9223372036854775807 OR
 (p_kind='challenge' AND (p_destination IS NULL OR p_destination !~ '^[a-f0-9]{64}$')) OR
 (p_kind<>'challenge' AND p_destination IS NOT NULL)
 THEN RAISE EXCEPTION 'Invalid rate reservation'; END IF;
 -- session_user is unsuitable for SET ROLE rehearsals; EXECUTE grants
 -- are the outer boundary. Separate public entrypoints below constrain kind.
 SELECT blocked_until INTO STRICT blocked FROM public.notification_provider_pause
 WHERE channel=p_channel FOR UPDATE;
 at_time:=clock_timestamp();
 IF p_kind<>'confirm' AND blocked>at_time THEN
  RETURN QUERY SELECT false,LEAST(2147483647,ceil(extract(epoch FROM blocked-at_time)))::int; RETURN;
 END IF;
 IF p_kind='confirm' THEN
  keys:=ARRAY[p_channel||':confirm:'||p_subject]; limits:=ARRAY[20];spans:=ARRAY[600];
 ELSE
  keys:=ARRAY[p_channel||':global-minute',p_channel||':global-day'];
  limits:=CASE WHEN p_channel='email' THEN ARRAY[20,200] ELSE ARRAY[60,3000] END;
  spans:=ARRAY[60,86400];
  IF p_kind='challenge' THEN
   keys:=keys||ARRAY[p_channel||':challenge-account:'||p_subject,p_channel||':challenge-destination:'||p_destination,
    p_channel||':challenge-global'];
   limits:=limits||ARRAY[3,3,20];spans:=spans||ARRAY[3600,3600,3600];
  ELSIF p_kind='digest' THEN
   keys:=keys||ARRAY['email:digest-minute','email:digest-day','email:digest-recipient:'||p_subject];
   limits:=limits||ARRAY[5,50,2];spans:=spans||ARRAY[60,86400,86400];
  ELSE
   keys:=keys||ARRAY[p_channel||':urgent-recipient:'||p_subject];
   limits:=limits||CASE WHEN p_channel='email' THEN ARRAY[10] ELSE ARRAY[30] END;
   spans:=spans||ARRAY[3600];
  END IF;
 END IF;
 FOR i IN 1..array_length(keys,1) LOOP
  k:=keys[i];start_at:=to_timestamp(floor(extract(epoch FROM at_time)/spans[i])*spans[i]);
  finish_at:=start_at+make_interval(secs=>spans[i]);
  SELECT CASE WHEN b.window_start=start_at THEN b.used ELSE 0 END INTO used_now
   FROM public.notification_rate_buckets b WHERE b.bucket_key=k;
  IF COALESCE(used_now,0)>=limits[i] THEN
   delay:=GREATEST(delay,ceil(extract(epoch FROM finish_at-at_time))::int,1);
  END IF;
 END LOOP;
 IF delay>0 THEN RETURN QUERY SELECT false,delay; RETURN; END IF;
 FOR i IN 1..array_length(keys,1) LOOP
  start_at:=to_timestamp(floor(extract(epoch FROM at_time)/spans[i])*spans[i]);
  INSERT INTO public.notification_rate_buckets AS b(bucket_key,window_start,used,expires_at)
   VALUES(keys[i],start_at,1,start_at+make_interval(secs=>spans[i])+interval '2 days')
  ON CONFLICT(bucket_key) DO UPDATE SET
   used=CASE WHEN b.window_start=EXCLUDED.window_start THEN b.used+1 ELSE 1 END,
   window_start=EXCLUDED.window_start,expires_at=EXCLUDED.expires_at;
 END LOOP;
 RETURN QUERY SELECT true,0;
END
$fn$;
-- Narrow wrappers: caller cannot pick another channel/kind via arguments.
CREATE FUNCTION public.mkm_notify_rate_telegram(subject text)
RETURNS TABLE(allowed boolean,retry_after_seconds integer) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog
AS $$ SELECT * FROM public.mkm_notification_reserve('telegram','urgent',subject,NULL) $$;
CREATE FUNCTION public.mkm_notify_rate_email(subject text)
RETURNS TABLE(allowed boolean,retry_after_seconds integer) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog
AS $$ SELECT * FROM public.mkm_notification_reserve('email','urgent',subject,NULL) $$;
CREATE FUNCTION public.mkm_notify_rate_digest(subject text)
RETURNS TABLE(allowed boolean,retry_after_seconds integer) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog
AS $$ SELECT * FROM public.mkm_notification_reserve('email','digest',subject,NULL) $$;
-- Only trusted enrollment backend may call these later; no HTTP role grants.
CREATE FUNCTION public.mkm_notify_rate_challenge(channel text,subject text,destination_hash text)
RETURNS TABLE(allowed boolean,retry_after_seconds integer) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog
AS $$ SELECT * FROM public.mkm_notification_reserve(channel,'challenge',subject,destination_hash) $$;
CREATE FUNCTION public.mkm_notify_rate_confirm(channel text,subject text)
RETURNS TABLE(allowed boolean,retry_after_seconds integer) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog
AS $$ SELECT * FROM public.mkm_notification_reserve(channel,'confirm',subject,NULL) $$;
CREATE FUNCTION public.mkm_notification_pause(p_channel text,p_seconds integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
 IF p_channel IS NULL OR p_channel NOT IN ('email','telegram') OR p_seconds IS NULL OR p_seconds<1
 THEN RAISE EXCEPTION 'Invalid pause'; END IF;
 UPDATE public.notification_provider_pause SET
 blocked_until=GREATEST(blocked_until,clock_timestamp()+make_interval(secs=>p_seconds)),
 updated_at=clock_timestamp() WHERE channel=p_channel;
END
$fn$;
CREATE FUNCTION public.mkm_notify_pause_email(seconds integer) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$ SELECT public.mkm_notification_pause('email',seconds) $$;
CREATE FUNCTION public.mkm_notify_pause_telegram(seconds integer) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$ SELECT public.mkm_notification_pause('telegram',seconds) $$;
REVOKE ALL ON public.notification_rate_buckets,public.notification_provider_pause FROM PUBLIC,mikrotik_manager;
REVOKE ALL ON FUNCTION public.mkm_notification_reserve(text,text,text,text),
 public.mkm_notify_rate_telegram(text),public.mkm_notify_rate_email(text),public.mkm_notify_rate_digest(text),
 public.mkm_notify_rate_challenge(text,text,text),public.mkm_notify_rate_confirm(text,text),
 public.mkm_notification_pause(text,integer),public.mkm_notify_pause_email(integer),public.mkm_notify_pause_telegram(integer)
 FROM PUBLIC,mikrotik_manager;
INSERT INTO public.schema_migrations(version) VALUES('047_notification_rate_limits.sql');
COMMIT;
