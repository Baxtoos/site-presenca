import { Module } from "@nestjs/common";
import { ClockService } from "../common/clock";
import { NotificationsModule } from "../notifications/notifications.module";
import { SemestersController, SubjectsController } from "./academic.controllers";
import { SubjectClosureController } from "./closure.controller";
import { SubjectClosureService } from "./closure.service";
import { ExcelExportService } from "./excel-export.service";
import { ExceptionsService } from "./exceptions.service";
import { SemestersService } from "./semesters.service";
import { SubjectsService } from "./subjects.service";

@Module({
  imports: [NotificationsModule],
  controllers: [SemestersController, SubjectsController, SubjectClosureController],
  providers: [
    SemestersService,
    SubjectsService,
    SubjectClosureService,
    ClockService,
    ExceptionsService,
    ExcelExportService,
  ],
  exports: [SemestersService, SubjectsService, ExcelExportService],
})
export class AcademicModule {}
