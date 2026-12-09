ALTER TABLE "app"."subjects" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."subjects" ADD COLUMN "closure_outcome" text;--> statement-breakpoint
ALTER TABLE "app"."subjects" ADD COLUMN "closure_reason" text;--> statement-breakpoint
ALTER TABLE "app"."subjects" ADD COLUMN "closure_scale" smallint;--> statement-breakpoint
ALTER TABLE "app"."subjects" ADD COLUMN "closure_average" integer;--> statement-breakpoint
ALTER TABLE "app"."subjects" ADD COLUMN "closure_exam_score" integer;--> statement-breakpoint
ALTER TABLE "app"."subjects" ADD COLUMN "closure_final_score" integer;--> statement-breakpoint
ALTER TABLE "app"."subjects" ADD COLUMN "closure_needed_on_exam" integer;--> statement-breakpoint
ALTER TABLE "app"."subjects" ADD CONSTRAINT "subjects_closure_chk" CHECK (coalesce(case when "app"."subjects"."closed_at" is null then
        "app"."subjects"."closure_outcome" is null and "app"."subjects"."closure_reason" is null and "app"."subjects"."closure_scale" is null
        and "app"."subjects"."closure_average" is null and "app"."subjects"."closure_exam_score" is null and "app"."subjects"."closure_final_score" is null
        and "app"."subjects"."closure_needed_on_exam" is null
      else
        "app"."subjects"."closure_outcome" in ('aprovado', 'recuperacao', 'reprovado')
        and "app"."subjects"."closure_scale" in (10, 100)
        and ("app"."subjects"."closure_reason" is null) = ("app"."subjects"."closure_outcome" <> 'reprovado')
        and coalesce("app"."subjects"."closure_reason" in ('attendance', 'grade', 'both'), true)
        and ("app"."subjects"."closure_average" is not null or "app"."subjects"."closure_reason" in ('attendance', 'both'))
        and coalesce("app"."subjects"."closure_average" between 0 and "app"."subjects"."closure_scale" * 100, true)
        and coalesce("app"."subjects"."closure_exam_score" between 0 and "app"."subjects"."closure_scale" * 100, true)
        and coalesce("app"."subjects"."closure_final_score" between 0 and "app"."subjects"."closure_scale" * 100, true)
        and ("app"."subjects"."closure_needed_on_exam" is null or ("app"."subjects"."closure_outcome" = 'recuperacao'
             and "app"."subjects"."closure_needed_on_exam" between 0 and "app"."subjects"."closure_scale" * 100))
      end, false));--> statement-breakpoint
GRANT SELECT (closed_at) ON app.subjects TO app_worker;