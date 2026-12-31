import { Module } from '@nestjs/common';
import { OpeningController } from './api/opening.controller';
import { JournalsController } from './api/journals.controller';
import { JournalService } from './application/journal.service';
import { TemplateService } from './application/template.service';
import { TradeDocumentsController } from './api/trade-documents.controller';
import { TradeDocumentService } from './application/trade-document.service';
import { TreasuryDocumentsController } from './api/treasury-documents.controller';
import { TreasuryDocumentService } from './application/treasury-document.service';

/**
 * Documents: owns schema doc and the approval requests in iam. Every status change
 * and every posting goes through the SECURITY DEFINER document functions (0015), which
 * call the ledger's posting entry point; this module never writes ledger tables.
 */
@Module({
  controllers: [JournalsController, TradeDocumentsController, TreasuryDocumentsController, OpeningController],
  providers: [JournalService, TemplateService, TradeDocumentService, TreasuryDocumentService],
})
export class DocumentsModule {}
