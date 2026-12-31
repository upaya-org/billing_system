import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { RequirePermission } from '../../../platform/auth/permissions';
import { Ctx, RequestContext } from '../../../platform/context';
import { DatabaseService } from '../../../platform/database/database.service';
import { respond } from '../../../platform/http/reply';
import { IdempotencyKey, parse, Uuid } from '../../../platform/http/validation';
import { IdempotentWriter } from '../../../platform/idempotency/idempotency.service';
import { AccessService, CreateAssignment, SetRolePermissions } from '../application/access.service';
import { getApprovals, PutApprovals, putApprovals } from '../application/approvals';
import { CompanyService, PutCompany } from '../application/company.service';
import { MasterService } from '../application/master.service';
import { getServiceTaxes, PutServiceTaxes, putServiceTaxes, SetupPackTaxes, setupPackTaxes } from '../application/service-taxes';
import { CreateApiKey, CreateUser, UpdateUser, UsersService } from '../application/users.service';
import { ConfigurationPermission as P } from '../domain/configuration-permissions';

const Resource = z.string().regex(/^[a-z-]{2,40}$/);

/**
 * Configuration (PRD 3.1 to 3.7): company, branches, business hierarchy, dimensions,
 * services, tax masters, bill terms, payment modes, reason codes, print templates,
 * approval rules, roles and role assignments.
 *
 * Masters share one shape: GET/POST /v1/configuration/{resource}, GET/PATCH .../{id}.
 * Reads need configuration.masters.view; each resource's write permission is checked
 * by the service (see domain/masters.ts), because one route serves several resources.
 */
@Controller('v1/configuration')
export class ConfigurationController {
  constructor(
    private readonly database: DatabaseService,
    private readonly writer: IdempotentWriter,
    private readonly masters: MasterService,
    private readonly company: CompanyService,
    private readonly access: AccessService,
    private readonly users: UsersService,
  ) {}

  // Company ---------------------------------------------------------------------
  @Get('company')
  @RequirePermission(P.View)
  getCompany(@Ctx() ctx: RequestContext) {
    return this.company.get(ctx);
  }

  @Put('company')
  @RequirePermission(P.CompanyManage)
  putCompany(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const input = parse(PutCompany, body);
    return this.database.tx(ctx, (trx) => this.company.put(trx, ctx, input));
  }

  // Access control ----------------------------------------------------------------
  @Get('permissions')
  @RequirePermission(P.View)
  permissions(@Ctx() ctx: RequestContext) {
    return this.access.permissionCatalog(ctx);
  }

  @Get('principals')
  @RequirePermission(P.UsersManage)
  principals(@Ctx() ctx: RequestContext) {
    return this.access.principals(ctx);
  }

  @Get('roles/:id/permissions')
  @RequirePermission(P.UsersManage)
  rolePermissions(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.access.rolePermissions(ctx, parse(Uuid, id));
  }

  @Put('roles/:id/permissions')
  @RequirePermission(P.UsersManage)
  setRolePermissions(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    const input = parse(SetRolePermissions, body);
    return this.database.tx(ctx, (trx) => this.access.setRolePermissions(trx, ctx, parse(Uuid, id), input));
  }

  @Get('role-assignments')
  @RequirePermission(P.UsersManage)
  assignments(@Ctx() ctx: RequestContext, @Query('principalId') principalId: string | undefined) {
    return this.access.assignments(ctx, principalId === undefined ? undefined : parse(Uuid, principalId));
  }

  @Post('role-assignments')
  @HttpCode(201)
  @RequirePermission(P.UsersManage)
  async assign(
    @Ctx() ctx: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const input = parse(CreateAssignment, body);
    const result = await this.writer.execute(
      ctx,
      { operation: 'configuration.role_assignment.create', key: parse(IdempotencyKey, key), request: input },
      (trx) => this.access.assign(trx, ctx, input),
    );
    return respond(reply, result);
  }

  @Delete('role-assignments/:id')
  @RequirePermission(P.UsersManage)
  revoke(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.database.tx(ctx, (trx) => this.access.revoke(trx, ctx, parse(Uuid, id)));
  }

  // Users, API keys and email 2FA (own sign-in, QA plan item 4) -------------------
  @Get('users')
  @RequirePermission(P.UsersManage)
  listUsers(@Ctx() ctx: RequestContext) {
    return this.users.list(ctx);
  }

  @Get('users/:id')
  @RequirePermission(P.UsersManage)
  getUser(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.users.get(ctx, parse(Uuid, id).toLowerCase());
  }

  @Post('users')
  @HttpCode(201)
  @RequirePermission(P.UsersManage)
  createUser(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    return this.users.create(ctx, parse(CreateUser, body));
  }

  @Patch('users/:id')
  @RequirePermission(P.UsersManage)
  updateUser(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    return this.users.update(ctx, parse(Uuid, id).toLowerCase(), parse(UpdateUser, body));
  }

  /** Invite link when no password is set yet, else a reset link. */
  @Post('users/:id/send-link')
  @HttpCode(200)
  @RequirePermission(P.UsersManage)
  sendUserLink(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.users.sendLink(ctx, parse(Uuid, id).toLowerCase());
  }

  @Post('users/:id/end-sessions')
  @HttpCode(200)
  @RequirePermission(P.UsersManage)
  endUserSessions(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.users.endSessions(ctx, parse(Uuid, id).toLowerCase());
  }

  @Get('security')
  @RequirePermission(P.UsersManage)
  security(@Ctx() ctx: RequestContext) {
    return this.users.companyMfa(ctx);
  }

  @Put('security')
  @RequirePermission(P.UsersManage)
  setSecurity(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    return this.users.setCompanyMfa(ctx, parse(z.strictObject({ mfaEmail: z.boolean() }), body).mfaEmail);
  }

  @Get('api-keys')
  @RequirePermission(P.UsersManage)
  apiKeys(@Ctx() ctx: RequestContext) {
    return this.users.apiKeys(ctx);
  }

  @Post('api-keys')
  @HttpCode(201)
  @RequirePermission(P.UsersManage)
  createApiKey(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    return this.users.createApiKey(ctx, parse(CreateApiKey, body));
  }

  @Delete('api-keys/:id')
  @RequirePermission(P.UsersManage)
  revokeApiKey(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.users.revokeApiKey(ctx, parse(Uuid, id).toLowerCase());
  }

  // Service taxes and the pack's taxes (spec steps 7 and 8) ----------------------------
  @Get('services/:id/taxes')
  @RequirePermission(P.View)
  serviceTaxes(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.database.tx(ctx, (trx) => getServiceTaxes(trx, parse(Uuid, id)));
  }

  @Put('services/:id/taxes')
  @RequirePermission(P.ServicesManage)
  setServiceTaxes(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    const input = parse(PutServiceTaxes, body);
    return this.database.tx(ctx, (trx) => putServiceTaxes(trx, ctx, parse(Uuid, id), input));
  }

  /** Setup spec step 11: which documents need a second person's approval, or "I work alone". */
  @Get('approvals')
  @RequirePermission(P.View)
  approvals(@Ctx() ctx: RequestContext) {
    return this.database.tx(ctx, (trx) => getApprovals(trx));
  }

  @Put('approvals')
  @RequirePermission(P.ApprovalsManage)
  setApprovals(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const input = parse(PutApprovals, body);
    return this.database.tx(ctx, (trx) => putApprovals(trx, ctx, input));
  }

  @Post('tax-setup')
  @HttpCode(200)
  @RequirePermission(P.TaxManage)
  setupTaxes(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const input = parse(SetupPackTaxes, body);
    return this.database.tx(ctx, (trx) => setupPackTaxes(trx, ctx, input));
  }

  // Masters -----------------------------------------------------------------------
  @Get(':resource')
  @RequirePermission(P.View)
  list(@Ctx() ctx: RequestContext, @Param('resource') resource: string, @Query() query: Record<string, unknown>) {
    return this.masters.list(ctx, parse(Resource, resource), query);
  }

  @Get(':resource/:id')
  @RequirePermission(P.View)
  get(@Ctx() ctx: RequestContext, @Param('resource') resource: string, @Param('id') id: string) {
    return this.masters.get(ctx, parse(Resource, resource), parse(Uuid, id));
  }

  @Post(':resource')
  @HttpCode(201)
  @RequirePermission(P.View) // plus the resource's own write permission, checked by MasterService
  async create(
    @Ctx() ctx: RequestContext,
    @Param('resource') resource: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const name = parse(Resource, resource);
    const input = parse(this.masters.createSchema(name), body);
    const result = await this.writer.execute(
      ctx,
      { operation: `configuration.${name}.create`, key: parse(IdempotencyKey, key), request: input },
      (trx) => this.masters.create(trx, ctx, name, input),
    );
    return respond(reply, result);
  }

  @Patch(':resource/:id')
  @RequirePermission(P.View) // plus the resource's own write permission, checked by MasterService
  update(@Ctx() ctx: RequestContext, @Param('resource') resource: string, @Param('id') id: string, @Body() body: unknown) {
    const name = parse(Resource, resource);
    const input = parse(this.masters.updateSchema(name), body);
    return this.database.tx(ctx, (trx) => this.masters.update(trx, ctx, name, parse(Uuid, id), input));
  }
}
