import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequirePermission } from '../../../platform/auth/permissions';
import { Ctx, RequestContext } from '../../../platform/context';
import { IdempotentWriter } from '../../../platform/idempotency/idempotency.service';
import { respond } from '../../../platform/http/reply';
import { IdempotencyKey, parse, Uuid } from '../../../platform/http/validation';
import { ReferenceService } from '../application/reference.service';
import { LedgerPermission as P } from '../domain/ledger-permissions';
import { SetupService } from '../setup/setup.service';
import { PutBranch, PutDimension, PutDimensionValue, PutSegment, SetupBooks } from './schemas';

/** Books set-up, and the reference data Configuration registers with the ledger. */
@Controller('v1/ledger')
export class SetupController {
  constructor(
    private readonly setupService: SetupService,
    private readonly reference: ReferenceService,
    private readonly writer: IdempotentWriter,
  ) {}

  @Get('book')
  @RequirePermission(P.ChartView)
  getBook(@Ctx() ctx: RequestContext) {
    return this.setupService.getBook(ctx);
  }

  @Post('setup')
  @HttpCode(201)
  @RequirePermission(P.Setup)
  async setup(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    const input = parse(SetupBooks, body);
    return respond(reply, await this.writer.execute(ctx, { operation: 'ledger.books.setup', key: parse(IdempotencyKey, key), request: input }, (trx) => this.setupService.setup(trx, ctx, input)));
  }

  @Get('reference')
  @RequirePermission(P.ChartView)
  listReference(@Ctx() ctx: RequestContext) {
    return this.reference.list(ctx);
  }

  // PUT by id is naturally idempotent: Configuration sends the full current state.
  @Put('segments/:id')
  @RequirePermission(P.ReferenceSync)
  putSegment(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    return this.reference.putSegment(ctx, parse(Uuid, id), parse(PutSegment, body));
  }

  @Put('branches/:id')
  @RequirePermission(P.ReferenceSync)
  putBranch(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    return this.reference.putBranch(ctx, parse(Uuid, id), parse(PutBranch, body));
  }

  @Put('dimensions/:id')
  @RequirePermission(P.ReferenceSync)
  putDimension(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    return this.reference.putDimension(ctx, parse(Uuid, id), parse(PutDimension, body));
  }

  @Put('dimensions/:dimensionId/values/:id')
  @RequirePermission(P.ReferenceSync)
  putDimensionValue(@Ctx() ctx: RequestContext, @Param('dimensionId') dimensionId: string, @Param('id') id: string, @Body() body: unknown) {
    return this.reference.putDimensionValue(ctx, parse(Uuid, dimensionId), parse(Uuid, id), parse(PutDimensionValue, body));
  }
}
