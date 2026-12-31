import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger';
import { ConfigurationController } from './api/configuration.controller';
import { PartiesController } from './api/parties.controller';
import { SetupController } from './api/setup.controller';
import { AccessService } from './application/access.service';
import { CompanyService } from './application/company.service';
import { MasterService } from './application/master.service';
import { PartyService } from './application/party.service';
import { ReferenceSync } from './application/reference-sync';
import { SetupService } from './application/setup.service';
import { UsersService } from './application/users.service';

/**
 * Configuration: owns schemas cfg and tax and the access-control tables in iam.
 * Registers branches, segments and dimensions with the ledger through the ledger's
 * public ReferenceService, in the same transaction as its own change.
 */
@Module({
  imports: [LedgerModule],
  controllers: [PartiesController, ConfigurationController, SetupController],
  providers: [MasterService, PartyService, CompanyService, AccessService, ReferenceSync, UsersService, SetupService],
})
export class ConfigurationModule {}
