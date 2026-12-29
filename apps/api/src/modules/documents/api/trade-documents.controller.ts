import { Body, Controller, createParamDecorator, ExecutionContext, Get, Headers, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequirePermission } from '../../../platform/auth/permissions';
import { Ctx, RequestContext } from '../../../platform/context';
import { DatabaseService } from '../../../platform/database/database.service';
import { notFound } from '../../../platform/http/errors';
import { respond } from '../../../platform/http/reply';
import { IdempotencyKey, parse, Uuid } from '../../../platform/http/validation';
import { IdempotentWriter } from '../../../platform/idempotency/idempotency.service';
import { TRADE_KINDS, TradeDocumentService, type TradeKind } from '../application/trade-document.service';
import { DocumentPermission as P } from '../domain/document-permissions';
import { CreateTradeDraft, ListTrade, PrintQuery, UpdateTradeDraft, VersionOnly } from './schemas';

// The route guard checks one permission per route, so sales and purchases get their own routes.
const SALES = ['sales-invoices', 'credit-notes'];
const PURCHASES = ['purchase-invoices', 'debit-notes'];
const at = (kinds: string[], rest = '') => kinds.map((x) => x + rest);
/** The document kind is the path segment after /v1/documents/. */
const Kind = createParamDecorator((_: unknown, c: ExecutionContext) => /\/documents\/([a-z-]+)/.exec(c.switchToHttp().getRequest<{ url: string }>().url)?.[1] ?? '');

/**
 * /v1/documents/{sales-invoices|credit-notes|purchase-invoices|debit-notes}: draft, edit,
 * submit, withdraw, discard and issue, like journals. Approval decisions go through
 * /v1/documents/approvals.
 */
@Controller('v1/documents')
export class TradeDocumentsController {
  constructor(
    private readonly database: DatabaseService,
    private readonly writer: IdempotentWriter,
    private readonly docs: TradeDocumentService,
  ) {}

  @Get(at(SALES))
  @RequirePermission(P.SalesView)
  listSales(@Ctx() ctx: RequestContext, @Kind() kind: string, @Query() q: unknown) {
    return this.docs.list(ctx, k(kind), parse(ListTrade, q));
  }
  @Get(at(PURCHASES))
  @RequirePermission(P.PurchasesView)
  listPurchases(@Ctx() ctx: RequestContext, @Kind() kind: string, @Query() q: unknown) {
    return this.docs.list(ctx, k(kind), parse(ListTrade, q));
  }

  @Get(at(SALES, '/:id'))
  @RequirePermission(P.SalesView)
  getSales(@Ctx() ctx: RequestContext, @Kind() kind: string, @Param('id') id: string) {
    return this.docs.get(ctx, k(kind), parse(Uuid, id));
  }
  @Get(at(PURCHASES, '/:id'))
  @RequirePermission(P.PurchasesView)
  getPurchases(@Ctx() ctx: RequestContext, @Kind() kind: string, @Param('id') id: string) {
    return this.docs.get(ctx, k(kind), parse(Uuid, id));
  }

  /** { html }: the issued document's print page. Purchase invoices are the vendor's and are not printed. */
  @Get(at(SALES, '/:id/print'))
  @RequirePermission(P.SalesView)
  printSales(@Ctx() ctx: RequestContext, @Kind() kind: string, @Param('id') id: string, @Query() q: unknown) {
    return this.docs.print(ctx, k(kind), parse(Uuid, id), parse(PrintQuery, q).lang);
  }
  @Get('debit-notes/:id/print')
  @RequirePermission(P.PurchasesView)
  printDebitNote(@Ctx() ctx: RequestContext, @Param('id') id: string, @Query() q: unknown) {
    return this.docs.print(ctx, k('debit-notes'), parse(Uuid, id), parse(PrintQuery, q).lang);
  }

  @Post(at(SALES))
  @HttpCode(201)
  @RequirePermission(P.SalesDraft)
  createSales(@Ctx() ctx: RequestContext, @Kind() kind: string, @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    return this.create(ctx, kind, key, body, reply);
  }
  @Post(at(PURCHASES))
  @HttpCode(201)
  @RequirePermission(P.PurchasesDraft)
  createPurchases(@Ctx() ctx: RequestContext, @Kind() kind: string, @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    return this.create(ctx, kind, key, body, reply);
  }

  @Put(at(SALES, '/:id'))
  @RequirePermission(P.SalesDraft)
  updateSales(@Ctx() ctx: RequestContext, @Kind() kind: string, @Param('id') id: string, @Body() body: unknown) {
    return this.update(ctx, kind, id, body);
  }
  @Put(at(PURCHASES, '/:id'))
  @RequirePermission(P.PurchasesDraft)
  updatePurchases(@Ctx() ctx: RequestContext, @Kind() kind: string, @Param('id') id: string, @Body() body: unknown) {
    return this.update(ctx, kind, id, body);
  }

  /** submit, withdraw (back to Draft) or discard. */
  @Post(at(SALES, '/:id/:action'))
  @HttpCode(200)
  @RequirePermission(P.SalesDraft)
  statusSales(@Ctx() ctx: RequestContext, @Kind() kind: string, @Param('id') id: string, @Param('action') action: string, @Body() body: unknown) {
    return this.status(ctx, kind, id, action, body);
  }
  @Post(at(PURCHASES, '/:id/:action'))
  @HttpCode(200)
  @RequirePermission(P.PurchasesDraft)
  statusPurchases(@Ctx() ctx: RequestContext, @Kind() kind: string, @Param('id') id: string, @Param('action') action: string, @Body() body: unknown) {
    return this.status(ctx, kind, id, action, body);
  }

  @Post(at(SALES, '/:id/issue'))
  @HttpCode(200)
  @RequirePermission(P.SalesIssue)
  issueSales(@Ctx() ctx: RequestContext, @Kind() kind: string, @Param('id') id: string, @Body() body: unknown) {
    return this.issue(ctx, kind, id, body);
  }
  @Post(at(PURCHASES, '/:id/issue'))
  @HttpCode(200)
  @RequirePermission(P.PurchasesIssue)
  issuePurchases(@Ctx() ctx: RequestContext, @Kind() kind: string, @Param('id') id: string, @Body() body: unknown) {
    return this.issue(ctx, kind, id, body);
  }

  private async create(ctx: RequestContext, kind: string, key: string | undefined, body: unknown, reply: FastifyReply) {
    const input = parse(CreateTradeDraft, body);
    const idempotencyKey = parse(IdempotencyKey, key);
    const result = await this.writer.execute(ctx, { operation: `documents.${kind}.create`, key: idempotencyKey, request: input }, (trx) =>
      this.docs.create(trx, ctx, k(kind), input, idempotencyKey),
    );
    return respond(reply, result);
  }

  private update(ctx: RequestContext, kind: string, id: string, body: unknown) {
    const input = parse(UpdateTradeDraft, body);
    return this.database.tx(ctx, (trx) => this.docs.update(trx, ctx, k(kind), parse(Uuid, id), input));
  }

  private status(ctx: RequestContext, kind: string, id: string, action: string, body: unknown) {
    const { rowVersion } = parse(VersionOnly, body);
    const to = ({ submit: 'Submitted', withdraw: 'Draft', discard: 'Discarded' } as const)[action as 'submit'];
    if (!to) throw notFound('route');
    return this.database.tx(ctx, (trx) => this.docs.changeStatus(trx, ctx, k(kind), parse(Uuid, id), rowVersion, to));
  }

  private issue(ctx: RequestContext, kind: string, id: string, body: unknown) {
    const { rowVersion } = parse(VersionOnly, body);
    return this.database.tx(ctx, (trx) => this.docs.issue(trx, ctx, k(kind), parse(Uuid, id), rowVersion));
  }
}

function k(kind: string) {
  const found = TRADE_KINDS[kind as TradeKind];
  if (!found) throw notFound('route');
  return found;
}
