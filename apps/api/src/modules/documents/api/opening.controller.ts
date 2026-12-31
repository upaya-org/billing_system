import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { applyDataScope } from '../../../platform/auth/data-scope';
import { RequirePermission } from '../../../platform/auth/permissions';
import { Ctx, RequestContext } from '../../../platform/context';
import { DatabaseService } from '../../../platform/database/database.service';
import { respond } from '../../../platform/http/reply';
import { IdempotencyKey, parse, Uuid } from '../../../platform/http/validation';
import { IdempotentWriter } from '../../../platform/idempotency/idempotency.service';
import { JournalService } from '../application/journal.service';
import {
  assertOpeningSet, CreateOpeningItem, createOpeningItem, listOpening, OPENING_PERMISSION, OpeningItemType, OpeningSetInput,
  OpeningYearInput, openingDefaults, setOpeningToEquity, UpdateOpeningItem, updateOpeningItem,
} from '../application/opening';

const KINDS: Record<string, OpeningItemType> = { 'opening-receivables': 'OPENING_RECEIVABLE', 'opening-payables': 'OPENING_PAYABLE' };
const Kind = z.enum(['opening-receivables', 'opening-payables']);
const Answer = z.strictObject({ answer: z.enum(['No', 'Yes', 'Migrated', 'Later']) });

/**
 * Opening balances (setup spec step 13). Other balances are OPENING_BALANCE journals on the
 * journal routes (type OPENING_BALANCE); unpaid old invoices and bills are documents here.
 * Submit, withdraw, discard and issue of all three go through /v1/documents/journals/:id/*.
 */
@Controller('v1')
export class OpeningController {
  constructor(
    private readonly database: DatabaseService,
    private readonly writer: IdempotentWriter,
    private readonly journals: JournalService,
  ) {}

  @Get('ledger/opening-balances/defaults')
  @RequirePermission(OPENING_PERMISSION)
  defaults(@Ctx() ctx: RequestContext) {
    return this.database.tx(ctx, (trx) => openingDefaults(trx));
  }

  @Get('ledger/opening-balances')
  @RequirePermission(OPENING_PERMISSION)
  list(@Ctx() ctx: RequestContext) {
    return this.database.tx(ctx, async (trx) => {
      await applyDataScope(trx, ctx);
      return listOpening(trx);
    });
  }

  /** The first question of step 13: No, Yes, Migrated or Later. */
  @Put('ledger/opening-balances/answer')
  @RequirePermission(OPENING_PERMISSION)
  answer(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const { answer } = parse(Answer, body);
    return this.database.tx(ctx, async (trx) => {
      await sql`
        INSERT INTO cfg.setup_state (tenant_id, balances_answer, created_by, updated_by)
        SELECT c.tenant_id, ${answer}, ${ctx.principalId}::uuid, ${ctx.principalId}::uuid FROM cfg.company c
        ON CONFLICT (tenant_id) DO UPDATE
          SET balances_answer = EXCLUDED.balances_answer, updated_at = now(), updated_by = EXCLUDED.updated_by,
              row_version = cfg.setup_state.row_version + 1`.execute(trx);
      return openingDefaults(trx);
    });
  }

  /** The one-period opening year ending the day before the first fiscal year (0035). */
  @Post('ledger/opening-balances/year')
  @HttpCode(200)
  @RequirePermission(OPENING_PERMISSION)
  year(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const { firstDay } = parse(OpeningYearInput, body);
    return this.database.tx(ctx, async (trx) => {
      await sql`SELECT ledger.create_opening_year(${firstDay}::date)`.execute(trx);
      return openingDefaults(trx);
    });
  }

  /** The set check: stores the "difference to equity" answer, refuses an unbalanced set unless it is ticked. */
  @Post('ledger/opening-balances/check')
  @HttpCode(200)
  @RequirePermission(OPENING_PERMISSION)
  check(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const { balanceToEquity } = parse(OpeningSetInput, body);
    return this.database.tx(ctx, async (trx) => {
      await applyDataScope(trx, ctx);
      const totals = await assertOpeningSet(trx, balanceToEquity);
      await setOpeningToEquity(trx, ctx, balanceToEquity);
      return totals;
    });
  }

  @Post('documents/:kind')
  @HttpCode(201)
  @RequirePermission(OPENING_PERMISSION)
  async create(
    @Ctx() ctx: RequestContext,
    @Param('kind') kind: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const type = KINDS[parse(Kind, kind)]!;
    const input = parse(CreateOpeningItem, body);
    const idempotencyKey = parse(IdempotencyKey, key);
    const result = await this.writer.execute(ctx, { operation: `documents.${type.toLowerCase()}.create`, key: idempotencyKey, request: input }, async (trx) => {
      await applyDataScope(trx, ctx);
      const id = await createOpeningItem(trx, ctx, type, input, idempotencyKey);
      return this.journals.detailIn(trx, id);
    });
    return respond(reply, result);
  }

  @Put('documents/:kind/:id')
  @RequirePermission(OPENING_PERMISSION)
  update(@Ctx() ctx: RequestContext, @Param('kind') kind: string, @Param('id') id: string, @Body() body: unknown) {
    const type = KINDS[parse(Kind, kind)]!;
    const input = parse(UpdateOpeningItem, body);
    const docId = parse(Uuid, id);
    return this.database.tx(ctx, async (trx) => {
      await applyDataScope(trx, ctx);
      await updateOpeningItem(trx, ctx, type, docId, input);
      return this.journals.detailIn(trx, docId);
    });
  }
}
