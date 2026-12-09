import { Body, Controller, Get, HttpCode, Param, Post, Res } from "@nestjs/common";
import {
  type CloseSubjectBody,
  closeSubjectBodySchema,
  type ClosurePreview,
  idParamsSchema,
  type Subject,
} from "@presenca/contracts";
import type { FastifyReply } from "fastify";
import { IfMatchVersion, setEtag } from "../common/versioning";
import { ZodPipe } from "../common/zod.pipe";
import { SubjectClosureService } from "./closure.service";

const idPipe = new ZodPipe(idParamsSchema);

@Controller("v1/subjects")
export class SubjectClosureController {
  constructor(private readonly closure: SubjectClosureService) {}

  @Get(":id/closure")
  preview(@Param(idPipe) { id }: { id: string }): Promise<ClosurePreview> {
    return this.closure.preview(id);
  }

  @Post(":id/close")
  @HttpCode(200)
  async close(
    @Param(idPipe) { id }: { id: string },
    @IfMatchVersion() version: number,
    @Body(new ZodPipe(closeSubjectBodySchema)) body: CloseSubjectBody,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<Subject> {
    const subject = await this.closure.close(id, version, body);
    setEtag(reply, subject.version);
    return subject;
  }

  @Post(":id/reopen")
  @HttpCode(200)
  async reopen(
    @Param(idPipe) { id }: { id: string },
    @IfMatchVersion() version: number,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<Subject> {
    const subject = await this.closure.reopen(id, version);
    setEtag(reply, subject.version);
    return subject;
  }
}
