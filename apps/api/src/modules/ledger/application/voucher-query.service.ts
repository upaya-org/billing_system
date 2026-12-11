import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { RequestContext } from '../../../platform/context';
import { DatabaseService } from '../../../platform/database/database.service';
import { notFound } from '../../../platform/http/errors';
import { decodeCursor, encodeCursor, IsoDate, Uuid } from '../../../platform/http/validation';
import { format } from '../../../platform/money/money';
import { ListVouchers } from '../api/schemas';

const VoucherCursor = z.object({ d: IsoDate, id: Uuid });

/** Read side for vouchers: list by date with keyset paging, and one voucher in full. */
@Injectable()
export class VoucherQueryService {
  constructor(private readonly database: DatabaseService) {}

  list(ctx: RequestContext, q: z.infer<typeof ListVouchers>) {
    const after = decodeCursor(VoucherCursor, q.cursor);
    return this.database.tx(ctx, async (trx) => {
      let query = trx
        .selectFrom('ledger.voucher as v')
        .leftJoin('ledger.voucher as r', 'r.reverses_voucher_id', 'v.id')
        .select([
          'v.id', 'v.number', 'v.voucher_type', 'v.kind', 'v.posting_date', 'v.branch_id', 'v.segment_id',
          'v.source_module', 'v.source_type', 'v.source_id', 'v.narration', 'v.external_reference',
          'v.total_debit', 'v.money_scale', 'v.reverses_voucher_id', 'v.created_at', 'v.created_by',
          'r.id as reversed_by_id', 'r.number as reversed_by_number', 'r.kind as reversed_by_kind',
        ])
        .where('v.posting_date', '>=', q.from)
        .where('v.posting_date', '<=', q.to)
        .orderBy('v.posting_date')
        .orderBy('v.id')
        .limit(q.limit + 1);
      if (q.voucherType) query = query.where('v.voucher_type', '=', q.voucherType);
      if (q.branchId) query = query.where('v.branch_id', '=', q.branchId);
      if (q.segmentId) query = query.where('v.segment_id', '=', q.segmentId);
      if (q.sourceId) query = query.where('v.source_id', '=', q.sourceId);
      if (after) {
        query = query.where((eb) =>
          eb.or([eb('v.posting_date', '>', after.d), eb.and([eb('v.posting_date', '=', after.d), eb('v.id', '>', after.id)])]),
        );
      }
      const rows = await query.execute();
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return {
        items: page.map((v) => ({
          id: v.id,
          number: v.number,
          voucherType: v.voucher_type,
          kind: v.kind,
          postingDate: v.posting_date,
          branchId: v.branch_id,
          segmentId: v.segment_id,
          source: { module: v.source_module, type: v.source_type, id: v.source_id },
          narration: v.narration,
          externalReference: v.external_reference,
          total: format(v.total_debit, v.money_scale),
          reversesVoucherId: v.reverses_voucher_id,
          reversedBy: v.reversed_by_id ? { id: v.reversed_by_id, number: v.reversed_by_number, kind: v.reversed_by_kind } : null,
          createdAt: v.created_at,
          createdBy: v.created_by,
        })),
        nextCursor: rows.length > q.limit && last ? encodeCursor({ d: last.posting_date, id: last.id }) : null,
      };
    });
  }

  get(ctx: RequestContext, id: string) {
    return this.database.tx(ctx, async (trx) => {
      const v = await trx.selectFrom('ledger.voucher').selectAll().where('id', '=', id).executeTakeFirst();
      if (!v) throw notFound('voucher');
      const [lines, dims, reversedBy] = await Promise.all([
        trx
          .selectFrom('ledger.voucher_line as l')
          .innerJoin('ledger.account as a', 'a.id', 'l.account_id')
          .leftJoin('ledger.sub_ledger as s', 's.id', 'l.sub_ledger_id')
          .select([
            'l.id', 'l.line_no', 'l.account_id', 'a.code as account_code', 'a.name as account_name',
            'l.sub_ledger_id', 's.code as sub_ledger_code', 's.name as sub_ledger_name',
            'l.debit', 'l.credit', 'l.narration', 'l.source_line_id', 'l.reverses_line_id',
          ])
          .where('l.posting_date', '=', v.posting_date) // partition pruning
          .where('l.voucher_id', '=', id)
          .orderBy('l.line_no')
          .execute(),
        trx
          .selectFrom('ledger.voucher_line_dimension as d')
          .innerJoin('ledger.voucher_line as l', (j) =>
            j.onRef('l.id', '=', 'd.voucher_line_id').onRef('l.posting_date', '=', 'd.posting_date'),
          )
          .select(['d.voucher_line_id', 'd.dimension_id', 'd.dimension_value_id'])
          .where('d.posting_date', '=', v.posting_date)
          .where('l.voucher_id', '=', id)
          .execute(),
        trx.selectFrom('ledger.voucher').select(['id', 'number', 'kind']).where('reverses_voucher_id', '=', id).executeTakeFirst(),
      ]);
      const scale = v.money_scale;
      return {
        id: v.id,
        number: v.number,
        voucherType: v.voucher_type,
        kind: v.kind,
        postingDate: v.posting_date,
        periodId: v.period_id,
        branchId: v.branch_id,
        segmentId: v.segment_id,
        source: { module: v.source_module, type: v.source_type, id: v.source_id },
        narration: v.narration,
        externalReference: v.external_reference,
        reason: v.reason,
        reversesVoucherId: v.reverses_voucher_id,
        reversedBy: reversedBy ?? null,
        totalDebit: format(v.total_debit, scale),
        totalCredit: format(v.total_credit, scale),
        createdAt: v.created_at,
        createdBy: v.created_by,
        correlationId: v.correlation_id,
        lines: lines.map((l) => ({
          id: l.id,
          lineNo: l.line_no,
          account: { id: l.account_id, code: l.account_code, name: l.account_name },
          subLedger: l.sub_ledger_id ? { id: l.sub_ledger_id, code: l.sub_ledger_code, name: l.sub_ledger_name } : null,
          debit: format(l.debit, scale),
          credit: format(l.credit, scale),
          narration: l.narration,
          sourceLineId: l.source_line_id,
          reversesLineId: l.reverses_line_id,
          dimensions: dims
            .filter((d) => d.voucher_line_id === l.id)
            .map((d) => ({ dimensionId: d.dimension_id, valueId: d.dimension_value_id })),
        })),
      };
    });
  }
}
