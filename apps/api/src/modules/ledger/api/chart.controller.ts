import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequirePermission } from '../../../platform/auth/permissions';
import { Ctx, RequestContext } from '../../../platform/context';
import { DatabaseService } from '../../../platform/database/database.service';
import { IdempotentWriter } from '../../../platform/idempotency/idempotency.service';
import { respond } from '../../../platform/http/reply';
import { IdempotencyKey, parse, Uuid } from '../../../platform/http/validation';
import { ChartService } from '../application/chart.service';
import { LedgerPermission as P } from '../domain/ledger-permissions';
import {
  AccountRoleCode,
  CreateAccount,
  CreateAccountGroup,
  CreateSubLedger,
  CreateSubLedgerType,
  ListAccounts,
  ListSubLedgers,
  PutAccountRole,
  UpdateAccount,
  UpdateAccountGroup,
  UpdateSubLedger,
} from './schemas';

/** Chart of accounts: groups, accounts, sub-ledger types, sub-ledgers, account roles. */
@Controller('v1/ledger')
export class ChartController {
  constructor(
    private readonly chart: ChartService,
    private readonly writer: IdempotentWriter,
    private readonly database: DatabaseService,
  ) {}

  // Groups ---------------------------------------------------------------------
  @Get('account-groups')
  @RequirePermission(P.ChartView)
  listGroups(@Ctx() ctx: RequestContext) {
    return this.chart.listGroups(ctx);
  }

  @Post('account-groups')
  @HttpCode(201)
  @RequirePermission(P.ChartManage)
  async createGroup(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    const input = parse(CreateAccountGroup, body);
    return respond(reply, await this.writer.execute(ctx, { operation: 'ledger.account_group.create', key: parse(IdempotencyKey, key), request: input }, (trx) => this.chart.createGroup(trx, ctx, input)));
  }

  @Patch('account-groups/:id')
  @RequirePermission(P.ChartManage)
  updateGroup(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    const input = parse(UpdateAccountGroup, body);
    return this.database.tx(ctx, (trx) => this.chart.updateGroup(trx, ctx, parse(Uuid, id), input));
  }

  // Accounts -------------------------------------------------------------------
  @Get('accounts')
  @RequirePermission(P.ChartView)
  listAccounts(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    return this.chart.listAccounts(ctx, parse(ListAccounts, query));
  }

  @Get('accounts/:id')
  @RequirePermission(P.ChartView)
  getAccount(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.chart.getAccount(ctx, parse(Uuid, id));
  }

  @Post('accounts')
  @HttpCode(201)
  @RequirePermission(P.ChartManage)
  async createAccount(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    const input = parse(CreateAccount, body);
    return respond(reply, await this.writer.execute(ctx, { operation: 'ledger.account.create', key: parse(IdempotencyKey, key), request: input }, (trx) => this.chart.createAccount(trx, ctx, input)));
  }

  @Patch('accounts/:id')
  @RequirePermission(P.ChartManage)
  updateAccount(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    const input = parse(UpdateAccount, body);
    return this.database.tx(ctx, (trx) => this.chart.updateAccount(trx, ctx, parse(Uuid, id), input));
  }

  // Sub-ledger types and sub-ledgers --------------------------------------------
  @Get('sub-ledger-types')
  @RequirePermission(P.ChartView)
  listSubLedgerTypes(@Ctx() ctx: RequestContext) {
    return this.chart.listSubLedgerTypes(ctx);
  }

  @Post('sub-ledger-types')
  @HttpCode(201)
  @RequirePermission(P.ChartManage)
  async createSubLedgerType(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    const input = parse(CreateSubLedgerType, body);
    return respond(reply, await this.writer.execute(ctx, { operation: 'ledger.sub_ledger_type.create', key: parse(IdempotencyKey, key), request: input }, (trx) => this.chart.createSubLedgerType(trx, ctx, input)));
  }

  @Get('sub-ledgers')
  @RequirePermission(P.ChartView)
  listSubLedgers(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    return this.chart.listSubLedgers(ctx, parse(ListSubLedgers, query));
  }

  @Post('sub-ledgers')
  @HttpCode(201)
  @RequirePermission(P.SubLedgersManage)
  async createSubLedger(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    const input = parse(CreateSubLedger, body);
    return respond(reply, await this.writer.execute(ctx, { operation: 'ledger.sub_ledger.create', key: parse(IdempotencyKey, key), request: input }, (trx) => this.chart.createSubLedger(trx, ctx, input)));
  }

  @Patch('sub-ledgers/:id')
  @RequirePermission(P.SubLedgersManage)
  updateSubLedger(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    const input = parse(UpdateSubLedger, body);
    return this.database.tx(ctx, (trx) => this.chart.updateSubLedger(trx, ctx, parse(Uuid, id), input));
  }

  // Account roles ----------------------------------------------------------------
  @Get('account-roles')
  @RequirePermission(P.ChartView)
  listRoles(@Ctx() ctx: RequestContext) {
    return this.chart.listRoles(ctx);
  }

  @Put('account-roles/:role')
  @RequirePermission(P.ChartManage)
  putRole(@Ctx() ctx: RequestContext, @Param('role') role: string, @Body() body: unknown) {
    const input = parse(PutAccountRole, body);
    return this.database.tx(ctx, (trx) => this.chart.putRole(trx, ctx, parse(AccountRoleCode, role), input.accountId));
  }
}
