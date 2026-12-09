CREATE OR REPLACE FUNCTION app.semester_status_from_current() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $$
BEGIN
  NEW.status := CASE WHEN NEW.is_current THEN 'active'::app.semester_status ELSE 'archived'::app.semester_status END;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER semesters_status_from_current BEFORE INSERT OR UPDATE ON app.semesters
  FOR EACH ROW EXECUTE FUNCTION app.semester_status_from_current();--> statement-breakpoint
SELECT set_config('app.deleting_account', 'on', true);--> statement-breakpoint
UPDATE app.semesters SET status = CASE WHEN is_current THEN 'active'::app.semester_status ELSE 'archived'::app.semester_status END
  WHERE status <> CASE WHEN is_current THEN 'active'::app.semester_status ELSE 'archived'::app.semester_status END;--> statement-breakpoint
SELECT set_config('app.deleting_account', 'off', true);--> statement-breakpoint
ALTER TABLE "app"."semesters" ADD CONSTRAINT "semesters_current_status_chk" CHECK (("app"."semesters"."status" = 'active') = "app"."semesters"."is_current");--> statement-breakpoint
GRANT SELECT (is_current) ON app.semesters TO app_worker;