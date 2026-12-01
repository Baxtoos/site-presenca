ALTER TYPE "app"."notification_kind" ADD VALUE 'grade_check';--> statement-breakpoint
GRANT SELECT (suap_grades, suap_grades_at) ON app.subjects TO app_worker;