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
import { CompanyService, PutCompany } from '../application/company.service';
import { MasterService } from '../application/master.service';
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
