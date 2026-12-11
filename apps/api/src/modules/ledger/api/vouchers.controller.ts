import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequirePermission } from '../../../platform/auth/permissions';
import { Ctx, RequestContext } from '../../../platform/context';
import { IdempotentWriter } from '../../../platform/idempotency/idempotency.service';
import { respond } from '../../../platform/http/reply';
import { IdempotencyKey, parse, Uuid } from '../../../platform/http/validation';
import { LedgerPostingService } from '../application/posting.service';
import { VoucherQueryService } from '../application/voucher-query.service';
import { LedgerPermission as P } from '../domain/ledger-permissions';
import { CorrectSystemVoucher, ListVouchers, PostJournal, PostSystemVoucher, ReverseVoucher } from './schemas';

/**
 * Journals and vouchers.
 *
 * POST /journals posts a manual journal or contra directly. Draft, submit and
 * approval for journals arrive with the shared Documents module, which will call
 * the same posting service at issue. API clients may hold a role that posts
 * without approval (FIN-21).
 */
@Controller('v1/ledger')
export class VouchersController {
  constructor(
    private readonly writer: IdempotentWriter,
    private readonly posting: LedgerPostingService,
    private readonly queries: VoucherQueryService,
  ) {}

  @Post('journals')
  @HttpCode(201)
  @RequirePermission(P.JournalsPost)
  async postJournal(
    @Ctx() ctx: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const input = parse(PostJournal, body);
    const result = await this.writer.execute(
      ctx,
      { operation: 'ledger.journal.post', key: parse(IdempotencyKey, key), request: input },
      (trx) =>
        this.posting.post(trx, {
          voucherType: input.type,
          sourceModule: 'ledger',
          sourceType: input.type,
          postingDate: input.postingDate,
          branchId: input.branchId,
          segmentId: input.segmentId,
          narration: input.narration,
          externalReference: input.externalReference,
          lines: input.lines,
        }),
    );
    return respond(reply, result);
  }

  /** For other modules or services that post their own documents (Sales, Purchases, Treasury). */
  @Post('vouchers')
  @HttpCode(201)
  @RequirePermission(P.PostingsSystem)
  async postSystemVoucher(
    @Ctx() ctx: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const input = parse(PostSystemVoucher, body);
    const result = await this.writer.execute(
      ctx,
      { operation: 'ledger.voucher.post', key: parse(IdempotencyKey, key), request: input },
      (trx) => this.posting.post(trx, input),
    );
    return respond(reply, result);
  }

  @Get('vouchers')
  @RequirePermission(P.VouchersView)
  list(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    return this.queries.list(ctx, parse(ListVouchers, query));
  }

  @Get('vouchers/:id')
  @RequirePermission(P.VouchersView)
  get(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.queries.get(ctx, parse(Uuid, id));
  }

  /** Reverse a ledger-owned voucher (journal, contra, opening balance, year-end close). */
  @Post('vouchers/:id/reverse')
  @HttpCode(201)
  @RequirePermission(P.VouchersReverse)
  async reverse(
    @Ctx() ctx: RequestContext,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const originalVoucherId = parse(Uuid, id);
    const input = parse(ReverseVoucher, body);
    const result = await this.writer.execute(
      ctx,
      { operation: 'ledger.voucher.reverse', key: parse(IdempotencyKey, key), request: { originalVoucherId, ...input } },
      (trx) =>
        this.posting.correct(trx, {
          originalVoucherId,
          kind: 'Reversal',
          postingDate: input.postingDate,
          reason: input.reason,
          sourceModule: 'ledger',
        }),
    );
    return respond(reply, result);
  }

  /**
   * Reversal or void requested by the module that owns the document. Void also
   * needs the special ledger.vouchers.void permission, checked here and in SQL.
   */
  @Post('vouchers/:id/corrections')
  @HttpCode(201)
  @RequirePermission(P.PostingsSystem)
  async correct(
    @Ctx() ctx: RequestContext,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const originalVoucherId = parse(Uuid, id);
    const input = parse(CorrectSystemVoucher, body);
    const result = await this.writer.execute(
      ctx,
      { operation: 'ledger.voucher.correct', key: parse(IdempotencyKey, key), request: { originalVoucherId, ...input } },
      (trx) => this.posting.correct(trx, { originalVoucherId, ...input }),
    );
    return respond(reply, result);
  }
}
