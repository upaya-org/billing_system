import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequirePermission } from '../../../platform/auth/permissions';
import { Ctx, RequestContext } from '../../../platform/context';
import { DatabaseService } from '../../../platform/database/database.service';
import { respond } from '../../../platform/http/reply';
import { IdempotencyKey, parse, Uuid } from '../../../platform/http/validation';
import { IdempotentWriter } from '../../../platform/idempotency/idempotency.service';
import { CreateCustomer, CreateVendor, ListParties, PartyKind, PartyService, UpdateCustomer, UpdateVendor } from '../application/party.service';
import { ConfigurationPermission as P } from '../domain/configuration-permissions';

/**
 * Customers and vendors (QA plan 1a): GET/POST /v1/configuration/{customers|vendors},
 * GET/PATCH .../{id}. Reads need configuration.masters.view; writes need
 * configuration.customers.manage or configuration.vendors.manage (checked by the service).
 * Static paths, so they win over the generic /v1/configuration/:resource routes.
 */
@Controller('v1/configuration')
export class PartiesController {
  constructor(
    private readonly database: DatabaseService,
    private readonly writer: IdempotentWriter,
    private readonly parties: PartyService,
  ) {}

  @Get('customers')
  @RequirePermission(P.View)
  listCustomers(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    return this.parties.list(ctx, 'customers', parse(ListParties, query));
  }

  @Get('vendors')
  @RequirePermission(P.View)
  listVendors(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    return this.parties.list(ctx, 'vendors', parse(ListParties, query));
  }

  @Get('customers/:id')
  @RequirePermission(P.View)
  getCustomer(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.parties.get(ctx, 'customers', parse(Uuid, id));
  }

  @Get('vendors/:id')
  @RequirePermission(P.View)
  getVendor(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.parties.get(ctx, 'vendors', parse(Uuid, id));
  }

  @Post('customers')
  @HttpCode(201)
  @RequirePermission(P.CustomersManage)
  createCustomer(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    return this.create(ctx, 'customers', parse(CreateCustomer, body), key, reply);
  }

  @Post('vendors')
  @HttpCode(201)
  @RequirePermission(P.VendorsManage)
  createVendor(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    return this.create(ctx, 'vendors', parse(CreateVendor, body), key, reply);
  }

  @Patch('customers/:id')
  @RequirePermission(P.CustomersManage)
  updateCustomer(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    const input = parse(UpdateCustomer, body);
    return this.database.tx(ctx, (trx) => this.parties.update(trx, ctx, 'customers', parse(Uuid, id), input));
  }

  @Patch('vendors/:id')
  @RequirePermission(P.VendorsManage)
  updateVendor(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    const input = parse(UpdateVendor, body);
    return this.database.tx(ctx, (trx) => this.parties.update(trx, ctx, 'vendors', parse(Uuid, id), input));
  }

  private async create(ctx: RequestContext, kind: PartyKind, input: Parameters<PartyService['create']>[3], key: string | undefined, reply: FastifyReply) {
    const result = await this.writer.execute(
      ctx,
      { operation: `configuration.${kind}.create`, key: parse(IdempotencyKey, key), request: input },
      (trx) => this.parties.create(trx, ctx, kind, input),
    );
    return respond(reply, result);
  }
}
