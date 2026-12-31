import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { RequirePermission } from '../../../platform/auth/permissions';
import { Ctx, RequestContext } from '../../../platform/context';
import { DatabaseService } from '../../../platform/database/database.service';
import { parse } from '../../../platform/http/validation';
import { SetupAnswers, SetupBillingLists, SetupSegments, SetupService, SetupTaxes } from '../application/setup.service';
import { ConfigurationPermission as P } from '../domain/configuration-permissions';

/**
 * The setup guide (spec 3 and 4; tech plan phase 6). The status is readable by everyone who
 * signs in, so people who can't do setup see who to contact; everything else needs setup.manage.
 * Numbering defaults stay on /v1/ledger/number-series/defaults (phase 3).
 */
@Controller('v1/setup')
export class SetupController {
  constructor(
    private readonly database: DatabaseService,
    private readonly setup: SetupService,
  ) {}

  @Get('status')
  @RequirePermission(P.View)
  status(@Ctx() ctx: RequestContext) {
    return this.setup.status(ctx);
  }

  @Post('answers')
  @HttpCode(200)
  @RequirePermission(P.SetupManage)
  answers(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const input = parse(SetupAnswers, body);
    return this.database.tx(ctx, (trx) => this.setup.answers(trx, ctx, input));
  }

  @Post('complete')
  @HttpCode(200)
  @RequirePermission(P.SetupManage)
  complete(@Ctx() ctx: RequestContext) {
    return this.database.tx(ctx, (trx) => this.setup.complete(trx, ctx));
  }

  @Post('segments')
  @HttpCode(200)
  @RequirePermission(P.SetupManage)
  segments(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const input = parse(SetupSegments, body);
    return this.database.tx(ctx, (trx) => this.setup.segments(trx, ctx, input));
  }

  @Post('taxes')
  @HttpCode(200)
  @RequirePermission(P.SetupManage)
  taxes(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const input = parse(SetupTaxes, body);
    return this.database.tx(ctx, (trx) => this.setup.taxes(trx, ctx, input));
  }

  @Post('billing-lists')
  @HttpCode(200)
  @RequirePermission(P.SetupManage)
  billingLists(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const input = parse(SetupBillingLists, body ?? {});
    return this.database.tx(ctx, (trx) => this.setup.billingLists(trx, ctx, input));
  }

  @Post('migration-finished')
  @HttpCode(200)
  @RequirePermission(P.SetupManage)
  migrationFinished(@Ctx() ctx: RequestContext) {
    return this.database.tx(ctx, (trx) => this.setup.migrationFinished(trx, ctx));
  }
}
