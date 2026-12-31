import { Body, Controller, createParamDecorator, Delete, ExecutionContext, Get, Headers, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequirePermission } from '../../../platform/auth/permissions';
import { Ctx, RequestContext } from '../../../platform/context';
import { DatabaseService } from '../../../platform/database/database.service';
import { AppError, notFound } from '../../../platform/http/errors';
import { respond } from '../../../platform/http/reply';
import { IdempotencyKey, parse, Uuid } from '../../../platform/http/validation';
import { IdempotentWriter } from '../../../platform/idempotency/idempotency.service';
import { ConfigurationPermission } from '../../configuration/domain/configuration-permissions';
import { TREASURY_KINDS, TreasuryDocumentService, type TreasuryKind } from '../application/treasury-document.service';
import { DocumentPermission as P } from '../domain/document-permissions';
import {
  Allocate, CreateTreasuryDraft, ListTreasury, OpenItemsQuery, PrintQuery, ReverseDocument, Unallocate, UpdateTreasuryDraft, VersionOnly,
} from './schemas';

/** The kind is the path segment after /v1/documents/. */
const Kind = createParamDecorator((_: unknown, c: ExecutionContext) => /\/documents\/([a-z-]+)/.exec(c.switchToHttp().getRequest<{ url: string }>().url)?.[1] ?? '');

/**
 * /v1/documents/{receipts|payments}: draft, edit, submit, withdraw, discard, issue, reverse and
 * match, like trade documents (setup spec 7.8). The route guard checks one permission per route,
 * so each kind has its own routes. Matching and undoing a match need .draft; issue and reverse .issue.
 */
@Controller('v1')
export class TreasuryDocumentsController {
  constructor(
    private readonly database: DatabaseService,
    private readonly writer: IdempotentWriter,
    private readonly docs: TreasuryDocumentService,
  ) {}

  /** Unpaid invoices and unused advances of one customer or vendor. Any of the four document view rights. */
  @Get('treasury/open-items')
  @RequirePermission(ConfigurationPermission.View)
  openItems(@Ctx() ctx: RequestContext, @Query() q: unknown) {
    if (![P.ReceiptsView, P.PaymentsView, P.SalesView, P.PurchasesView].some((p) => ctx.permissions.has(p))) {
      throw new AppError(403, 'FORBIDDEN', `this action needs the ${P.ReceiptsView} or ${P.PaymentsView} permission`);
    }
    return this.docs.openItems(ctx, parse(OpenItemsQuery, q));
  }

  @Get('documents/receipts')
  @RequirePermission(P.ReceiptsView)
  listReceipts(@Ctx() ctx: RequestContext, @Query() q: unknown) {
    return this.docs.list(ctx, TREASURY_KINDS.receipts, parse(ListTreasury, q));
  }
  @Get('documents/payments')
  @RequirePermission(P.PaymentsView)
  listPayments(@Ctx() ctx: RequestContext, @Query() q: unknown) {
    return this.docs.list(ctx, TREASURY_KINDS.payments, parse(ListTreasury, q));
  }

  @Get('documents/receipts/:id')
  @RequirePermission(P.ReceiptsView)
  getReceipt(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.docs.get(ctx, TREASURY_KINDS.receipts, parse(Uuid, id));
  }
  @Get('documents/payments/:id')
  @RequirePermission(P.PaymentsView)
  getPayment(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.docs.get(ctx, TREASURY_KINDS.payments, parse(Uuid, id));
  }

  /** { html }: the issued receipt or payment voucher. */
  @Get('documents/receipts/:id/print')
  @RequirePermission(P.ReceiptsView)
  printReceipt(@Ctx() ctx: RequestContext, @Param('id') id: string, @Query() q: unknown) {
    return this.docs.print(ctx, TREASURY_KINDS.receipts, parse(Uuid, id), parse(PrintQuery, q).lang);
  }
  @Get('documents/payments/:id/print')
  @RequirePermission(P.PaymentsView)
  printPayment(@Ctx() ctx: RequestContext, @Param('id') id: string, @Query() q: unknown) {
    return this.docs.print(ctx, TREASURY_KINDS.payments, parse(Uuid, id), parse(PrintQuery, q).lang);
  }

  @Post('documents/receipts')
  @HttpCode(201)
  @RequirePermission(P.ReceiptsDraft)
  createReceipt(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    return this.create(ctx, 'receipts', key, body, reply);
  }
  @Post('documents/payments')
  @HttpCode(201)
  @RequirePermission(P.PaymentsDraft)
  createPayment(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    return this.create(ctx, 'payments', key, body, reply);
  }

  @Put('documents/receipts/:id')
  @RequirePermission(P.ReceiptsDraft)
  updateReceipt(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    return this.update(ctx, 'receipts', id, body);
  }
  @Put('documents/payments/:id')
  @RequirePermission(P.PaymentsDraft)
  updatePayment(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    return this.update(ctx, 'payments', id, body);
  }

  @Post('documents/receipts/:id/issue')
  @HttpCode(200)
  @RequirePermission(P.ReceiptsIssue)
  issueReceipt(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    return this.issue(ctx, 'receipts', id, body);
  }
  @Post('documents/payments/:id/issue')
  @HttpCode(200)
  @RequirePermission(P.PaymentsIssue)
  issuePayment(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    return this.issue(ctx, 'payments', id, body);
  }

  @Post('documents/receipts/:id/reverse')
  @HttpCode(200)
  @RequirePermission(P.ReceiptsIssue)
  reverseReceipt(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    return this.reverse(ctx, 'receipts', id, body);
  }
  @Post('documents/payments/:id/reverse')
  @HttpCode(200)
  @RequirePermission(P.PaymentsIssue)
  reversePayment(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    return this.reverse(ctx, 'payments', id, body);
  }

  @Post('documents/receipts/:id/allocations')
  @HttpCode(200)
  @RequirePermission(P.ReceiptsDraft)
  allocateReceipt(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    return this.allocate(ctx, 'receipts', id, body);
  }
  @Post('documents/payments/:id/allocations')
  @HttpCode(200)
  @RequirePermission(P.PaymentsDraft)
  allocatePayment(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    return this.allocate(ctx, 'payments', id, body);
  }

  @Delete('documents/receipts/:id/allocations/:allocationId')
  @RequirePermission(P.ReceiptsDraft)
  unallocateReceipt(@Ctx() ctx: RequestContext, @Param('id') id: string, @Param('allocationId') allocationId: string, @Body() body: unknown) {
    return this.unallocate(ctx, 'receipts', id, allocationId, body);
  }
  @Delete('documents/payments/:id/allocations/:allocationId')
  @RequirePermission(P.PaymentsDraft)
  unallocatePayment(@Ctx() ctx: RequestContext, @Param('id') id: string, @Param('allocationId') allocationId: string, @Body() body: unknown) {
    return this.unallocate(ctx, 'payments', id, allocationId, body);
  }

  /** submit, withdraw (back to Draft) or discard. */
  @Post('documents/receipts/:id/:action')
  @HttpCode(200)
  @RequirePermission(P.ReceiptsDraft)
  statusReceipt(@Ctx() ctx: RequestContext, @Param('id') id: string, @Param('action') action: string, @Body() body: unknown) {
    return this.status(ctx, 'receipts', id, action, body);
  }
  @Post('documents/payments/:id/:action')
  @HttpCode(200)
  @RequirePermission(P.PaymentsDraft)
  statusPayment(@Ctx() ctx: RequestContext, @Param('id') id: string, @Param('action') action: string, @Body() body: unknown) {
    return this.status(ctx, 'payments', id, action, body);
  }

  private async create(ctx: RequestContext, kind: TreasuryKind, key: string | undefined, body: unknown, reply: FastifyReply) {
    const input = parse(CreateTreasuryDraft, body);
    const idempotencyKey = parse(IdempotencyKey, key);
    const result = await this.writer.execute(ctx, { operation: `documents.${kind}.create`, key: idempotencyKey, request: input }, (trx) =>
      this.docs.create(trx, ctx, TREASURY_KINDS[kind], input, idempotencyKey),
    );
    return respond(reply, result);
  }

  private update(ctx: RequestContext, kind: TreasuryKind, id: string, body: unknown) {
    const input = parse(UpdateTreasuryDraft, body);
    return this.database.tx(ctx, (trx) => this.docs.update(trx, ctx, TREASURY_KINDS[kind], parse(Uuid, id), input));
  }

  private status(ctx: RequestContext, kind: TreasuryKind, id: string, action: string, body: unknown) {
    const { rowVersion } = parse(VersionOnly, body);
    const to = ({ submit: 'Submitted', withdraw: 'Draft', discard: 'Discarded' } as const)[action as 'submit'];
    if (!to) throw notFound('route');
    return this.database.tx(ctx, (trx) => this.docs.changeStatus(trx, ctx, TREASURY_KINDS[kind], parse(Uuid, id), rowVersion, to));
  }

  private issue(ctx: RequestContext, kind: TreasuryKind, id: string, body: unknown) {
    const { rowVersion } = parse(VersionOnly, body);
    return this.database.tx(ctx, (trx) => this.docs.issue(trx, ctx, TREASURY_KINDS[kind], parse(Uuid, id), rowVersion));
  }

  private reverse(ctx: RequestContext, kind: TreasuryKind, id: string, body: unknown) {
    const input = parse(ReverseDocument, body);
    return this.database.tx(ctx, (trx) => this.docs.reverse(trx, ctx, TREASURY_KINDS[kind], parse(Uuid, id), input));
  }

  private allocate(ctx: RequestContext, kind: TreasuryKind, id: string, body: unknown) {
    const input = parse(Allocate, body);
    return this.database.tx(ctx, (trx) => this.docs.allocate(trx, ctx, TREASURY_KINDS[kind], parse(Uuid, id), input));
  }

  private unallocate(ctx: RequestContext, kind: TreasuryKind, id: string, allocationId: string, body: unknown) {
    const { reason } = parse(Unallocate, body);
    return this.database.tx(ctx, (trx) => this.docs.unallocate(trx, ctx, TREASURY_KINDS[kind], parse(Uuid, id), parse(Uuid, allocationId), reason));
  }
}
