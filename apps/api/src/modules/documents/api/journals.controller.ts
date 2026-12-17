import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequirePermission } from '../../../platform/auth/permissions';
import { Ctx, RequestContext } from '../../../platform/context';
import { DatabaseService } from '../../../platform/database/database.service';
import { respond } from '../../../platform/http/reply';
import { IdempotencyKey, parse, Uuid } from '../../../platform/http/validation';
import { IdempotentWriter } from '../../../platform/idempotency/idempotency.service';
import { JournalService } from '../application/journal.service';
import { TemplateService } from '../application/template.service';
import { DocumentPermission as P } from '../domain/document-permissions';
import { CreateJournalDraft, CreateTemplate, Decide, ListJournals, UpdateJournalDraft, UpdateTemplate, VersionOnly } from './schemas';

/**
 * Journal documents with maker-checker (PRD 4.10). For a journal posted in one step
 * without a draft, POST /v1/ledger/journals still exists for API clients.
 */
@Controller('v1/documents')
export class JournalsController {
  constructor(
    private readonly database: DatabaseService,
    private readonly writer: IdempotentWriter,
    private readonly journals: JournalService,
    private readonly templates: TemplateService,
  ) {}

  @Get('journals')
  @RequirePermission(P.JournalsView)
  list(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    return this.journals.list(ctx, parse(ListJournals, query));
  }

  @Get('journals/:id')
  @RequirePermission(P.JournalsView)
  get(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.journals.get(ctx, parse(Uuid, id));
  }

  @Post('journals')
  @HttpCode(201)
  @RequirePermission(P.JournalsDraft)
  async create(
    @Ctx() ctx: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const input = parse(CreateJournalDraft, body);
    const idempotencyKey = parse(IdempotencyKey, key);
    const result = await this.writer.execute(ctx, { operation: 'documents.journal.create', key: idempotencyKey, request: input }, (trx) =>
      this.journals.create(trx, ctx, input, idempotencyKey),
    );
    return respond(reply, result);
  }

  @Put('journals/:id')
  @RequirePermission(P.JournalsDraft)
  update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    const input = parse(UpdateJournalDraft, body);
    return this.database.tx(ctx, (trx) => this.journals.update(trx, ctx, parse(Uuid, id), input));
  }

  @Post('journals/:id/submit')
  @HttpCode(200)
  @RequirePermission(P.JournalsDraft)
  submit(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    const { rowVersion } = parse(VersionOnly, body);
    return this.database.tx(ctx, (trx) => this.journals.changeStatus(trx, ctx, parse(Uuid, id), rowVersion, 'Submitted'));
  }

  /** Back to Draft: withdraws a submitted journal, or reopens a rejected one for editing. */
  @Post('journals/:id/withdraw')
  @HttpCode(200)
  @RequirePermission(P.JournalsDraft)
  withdraw(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    const { rowVersion } = parse(VersionOnly, body);
    return this.database.tx(ctx, (trx) => this.journals.changeStatus(trx, ctx, parse(Uuid, id), rowVersion, 'Draft'));
  }

  @Post('journals/:id/discard')
  @HttpCode(200)
  @RequirePermission(P.JournalsDraft)
  discard(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    const { rowVersion } = parse(VersionOnly, body);
    return this.database.tx(ctx, (trx) => this.journals.changeStatus(trx, ctx, parse(Uuid, id), rowVersion, 'Discarded'));
  }

  @Post('journals/:id/issue')
  @HttpCode(200)
  @RequirePermission(P.JournalsIssue)
  issue(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    const { rowVersion } = parse(VersionOnly, body);
    return this.database.tx(ctx, (trx) => this.journals.issue(trx, ctx, parse(Uuid, id), rowVersion));
  }

  // My tasks: approvals --------------------------------------------------------------
  @Get('approvals')
  @RequirePermission(P.ApprovalsDecide)
  approvals(@Ctx() ctx: RequestContext) {
    return this.journals.approvals(ctx);
  }

  @Post('approvals/:id/decision')
  @HttpCode(200)
  @RequirePermission(P.ApprovalsDecide)
  decide(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    const input = parse(Decide, body);
    return this.database.tx(ctx, (trx) => this.journals.decide(trx, ctx, parse(Uuid, id), input));
  }

  // Templates (FR-JV-1) ----------------------------------------------------------------
  @Get('journal-templates')
  @RequirePermission(P.JournalsView)
  listTemplates(@Ctx() ctx: RequestContext, @Query('active') active: string | undefined) {
    return this.templates.list(ctx, active === undefined ? undefined : active === 'true');
  }

  @Get('journal-templates/:id')
  @RequirePermission(P.JournalsView)
  getTemplate(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.templates.get(ctx, parse(Uuid, id));
  }

  @Post('journal-templates')
  @HttpCode(201)
  @RequirePermission(P.TemplatesManage)
  async createTemplate(
    @Ctx() ctx: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const input = parse(CreateTemplate, body);
    const result = await this.writer.execute(
      ctx,
      { operation: 'documents.journal_template.create', key: parse(IdempotencyKey, key), request: input },
      (trx) => this.templates.create(trx, ctx, input),
    );
    return respond(reply, result);
  }

  @Patch('journal-templates/:id')
  @RequirePermission(P.TemplatesManage)
  updateTemplate(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    const input = parse(UpdateTemplate, body);
    return this.database.tx(ctx, (trx) => this.templates.update(trx, ctx, parse(Uuid, id), input));
  }
}
