BEGIN;

CREATE OR REPLACE FUNCTION public.serialize_consultation_schedule_conflict_consultant_lock()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  old_consultant_key bigint;
  new_consultant_key bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION
      'Deletion of consultation schedule conflicts is not supported; resolve or preserve the conflict evidence.';
  END IF;

  IF TG_OP = 'INSERT' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(NEW.consultant_id::text, 321)
    );
    RETURN NEW;
  END IF;

  IF OLD.consultant_id IS DISTINCT FROM NEW.consultant_id THEN
    old_consultant_key := pg_catalog.hashtextextended(OLD.consultant_id::text, 321);
    new_consultant_key := pg_catalog.hashtextextended(NEW.consultant_id::text, 321);

    IF old_consultant_key <= new_consultant_key THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(old_consultant_key);
      PERFORM pg_catalog.pg_advisory_xact_lock(new_consultant_key);
    ELSE
      PERFORM pg_catalog.pg_advisory_xact_lock(new_consultant_key);
      PERFORM pg_catalog.pg_advisory_xact_lock(old_consultant_key);
    END IF;
  ELSE
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(NEW.consultant_id::text, 321)
    );
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS consultation_schedule_conflict_consultant_lock
  ON public.consultation_schedule_conflicts;
CREATE TRIGGER consultation_schedule_conflict_consultant_lock
BEFORE INSERT OR UPDATE OR DELETE
ON public.consultation_schedule_conflicts
FOR EACH ROW
EXECUTE FUNCTION public.serialize_consultation_schedule_conflict_consultant_lock();

COMMIT;
