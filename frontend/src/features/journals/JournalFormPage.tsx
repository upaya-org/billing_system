import { env } from '../../config/env';
import { useCallback, useEffect, useMemo, useReducer, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { documentsApi, type JournalDocument, type JournalDraftInput, type JournalTemplate } from '../../api/documents';
import type { Account } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Button } from '../../components/Button';
import { Checkbox, Field } from '../../components/Field';
import { Alert, ErrorAlert, PageHeader, Loading } from '../../components/Feedback';
import { Modal, ModalActions } from '../../components/Modal';
import { BranchSelect, SegmentSelect } from '../../components/Pickers';
import { Card } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { isIsoDate, todayIso } from '../../lib/dates';
import { useReference } from '../reference/ReferenceProvider';
import { isBlank, linesReducer, newLine, toLineDrafts, toPostingLines, totals, validateLines, type LineDraft, type SavedLine } from './journalLines';
import { LinesCard } from './LinesCard';

type JournalType = 'JOURNAL' | 'CONTRA';

/**
 * Manual journal or contra (FR-JV-1, FR-JV-3) as a document: saved as a draft
 * (POST/PUT /v1/documents/journals), then submitted for approval or issued from its page.
 * One branch and one business segment per voucher (FR-GL-4): every line inherits them.
 * /journals/new starts a draft; /journals/drafts/:docId/edit changes a Draft or Rejected one.
 */
export default function JournalFormPage() {
  const { docId } = useParams();
  const existing = useAsync(useCallback((s: AbortSignal) => documentsApi.getJournal(docId!, s), [docId]), Boolean(docId));
  if (docId && !existing.data) {
    return existing.error ? <ErrorAlert error={existing.error} onRetry={existing.reload} /> : <Loading label="Loading the draft…" />;
  }
  return <JournalForm key={docId ?? 'new'} doc={existing.data} />;
}

const editable = (d: JournalDocument) => d.status === 'Draft' || d.status === 'Rejected';
const savedLines = (d: JournalDocument): SavedLine[] =>
  d.lines.map((l) => ({ accountId: l.account.id, subLedger: l.subLedger, side: l.side, amount: l.amount, narration: l.narration, dimensionValueIds: l.dimensionValueIds }));

function JournalForm({ doc }: { doc: JournalDocument | undefined }) {
  const title = doc ? 'Edit Journal Draft' : 'Create Journal Voucher';
  useDocumentTitle(title);
  const navigate = useNavigate();
  const notify = useToast();
  const { can } = useAuth();
  const { accountById, branchById, reference, scale } = useReference();
  const dimensionOf = useCallback(
    (valueId: string) => reference.dimensions.find((d) => d.values.some((v) => v.id === valueId))?.id,
    [reference.dimensions],
  );

  const [type, setType] = useState<JournalType>(doc?.type === 'CONTRA' ? 'CONTRA' : 'JOURNAL');
  const [documentDate, setDocumentDate] = useState(doc?.documentDate ?? todayIso());
  const [branchId, setBranchId] = useState(doc?.branchId ?? '');
  const [segmentId, setSegmentId] = useState(doc?.segmentId ?? '');
  const [narration, setNarration] = useState(doc?.narration ?? '');
  const [externalReference, setExternalReference] = useState(doc?.externalReference ?? '');
  const [lines, dispatch] = useReducer(linesReducer, undefined, () =>
    doc ? toLineDrafts(savedLines(doc), accountById, dimensionOf) : [newLine(), newLine()],
  );
  const [showErrors, setShowErrors] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);

  // A branch's default segment pre-fills the segment (PR-2); the user can change it.
  const onBranch = (id: string) => {
    setBranchId(id);
    const fallback = branchById.get(id)?.defaultSegmentId;
    if (fallback && !segmentId) setSegmentId(fallback);
  };

  // Journal templates (FR-JV-1): the lines, and the segment when the template has one.
  const templates = useAsync(useCallback((s: AbortSignal) => documentsApi.listTemplates(s), []), env.journalTemplates && !doc && can(P.DocJournalsView));
  const activeTemplates = (templates.data?.items ?? []).filter((t) => t.active);
  const startFrom = (templateId: string) => {
    const t = activeTemplates.find((x) => x.id === templateId);
    if (!t) return;
    dispatch({ type: 'load', lines: toLineDrafts(t.lines.map((l) => ({ ...l, subLedger: l.subLedgerId ? { id: l.subLedgerId, code: '', name: 'From template' } : null })), accountById, dimensionOf) });
    if (t.segmentId) setSegmentId(t.segmentId);
    if (!narration) setNarration(t.name);
    setShowErrors(false);
  };

  const accountFilter = useCallback(
    (a: Account) => (type === 'CONTRA' ? a.isCash || a.isBank : a.manualPostingAllowed),
    [type],
  );
  const dimensions = useMemo(() => reference.dimensions.filter((d) => d.active), [reference.dimensions]);

  const sum = useMemo(() => totals(lines), [lines]);
  const lineErrors = useMemo(() => {
    const errors = validateLines(lines, accountById, scale);
    // A segment-tied value picked before the segment changed no longer fits (FR-GL-7).
    for (const l of lines) {
      if (errors[l.key]) continue;
      const wrong = dimensions.find((d) => d.tiedToSegment && l.dimensions[d.id] && d.values.find((v) => v.id === l.dimensions[d.id])?.segmentId !== segmentId);
      if (wrong) errors[l.key] = `The ${wrong.name} value belongs to another business segment.`;
    }
    return errors;
  }, [lines, accountById, scale, dimensions, segmentId]);
  const filled = lines.filter((l) => !isBlank(l));
  const headerErrors = {
    documentDate: isIsoDate(documentDate) ? undefined : 'Pick a date',
    branchId: branchId ? undefined : 'Pick a branch',
    segmentId: segmentId ? undefined : 'Pick a business segment',
  };
  // A draft may be unbalanced; submitting or issuing it is refused until it balances.
  const formErrors = filled.length < 2 ? ['A voucher needs at least two lines.'] : [];
  const valid = Object.values(headerErrors).every((e) => !e) && Object.keys(lineErrors).length === 0 && formErrors.length === 0;
  const dirty = filled.length > 0 || narration.trim() !== '';

  // Warn before closing the tab with unsaved work.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const save = useMutation(
    useCallback(
      (body: JournalDraftInput, key: string) =>
        doc ? documentsApi.updateJournal(doc.id, { ...body, type: undefined, rowVersion: doc.rowVersion }) : documentsApi.createJournal(body, key),
      [doc],
    ),
  );
  const [sentKeys, setSentKeys] = useState<string[]>([]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (!valid) return;
    const { keys, lines: postingLines } = toPostingLines(lines, accountById);
    setSentKeys(keys);
    const saved = await save.run({
      type,
      documentDate,
      branchId,
      segmentId,
      narration: narration.trim() || null,
      externalReference: externalReference.trim() || null,
      lines: postingLines,
    });
    if (saved) {
      notify('Draft saved.');
      navigate(`/journals/drafts/${saved.id}`, { replace: true });
    }
  };

  // Server field errors such as "lines.2.amount" mapped back to the row that was sent as line 2.
  const serverLineErrors = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [path, message] of Object.entries(save.error?.fieldErrors ?? {})) {
      const m = /^lines\.(\d+)/.exec(path);
      const key = m ? sentKeys[Number(m[1])] : undefined;
      if (key && !out[key]) out[key] = message;
    }
    return out;
  }, [save.error, sentKeys]);

  if (doc && !editable(doc)) {
    return (
      <>
        <PageHeader title={title} />
        <Alert tone="warning">
          This journal is {doc.status} and can no longer be edited. <Link to={`/journals/drafts/${doc.id}`}>Open it</Link>.
        </Alert>
      </>
    );
  }

  return (
    <>
      <PageHeader title={title} back={doc ? { to: `/journals/drafts/${doc.id}`, label: doc.number ?? 'Journal Draft' } : { to: '/journals/drafts', label: 'Journal Drafts' }}>
        Saves a draft. From the draft you submit it for approval, or issue it when no approval rule applies; issuing posts the voucher.
      </PageHeader>
      <form className="journal-form" onSubmit={submit} noValidate>
        <Card>
          <div className="form-grid">
            <Field label="Type">
              <select value={type} disabled={Boolean(doc)} onChange={(e) => setType(e.target.value as JournalType)}>
                <option value="JOURNAL">Journal Voucher</option>
                <option value="CONTRA">Contra Entry</option>
              </select>
            </Field>
            <Field label="Document Date" error={showErrors ? headerErrors.documentDate : undefined}>
              <input type="date" value={documentDate} required onChange={(e) => setDocumentDate(e.target.value)} />
            </Field>
            <Field label="Reference Number">
              <input value={externalReference} maxLength={100} onChange={(e) => setExternalReference(e.target.value)} />
            </Field>
            <Field label="Branch" error={showErrors ? headerErrors.branchId : undefined}>
              <BranchSelect value={branchId} onChange={onBranch} required />
            </Field>
            <Field label="Business Segment" error={showErrors ? headerErrors.segmentId : undefined}>
              <SegmentSelect value={segmentId} onChange={setSegmentId} required />
            </Field>
            <Field label="Narration" className="span-2">
              <input value={narration} maxLength={1000} onChange={(e) => setNarration(e.target.value)} />
            </Field>
            {!doc && activeTemplates.length > 0 && (
              <Field label="Start From Template" hint="Replaces the lines below.">
                <select value="" onChange={(e) => startFrom(e.target.value)}>
                  <option value="">Choose a Template</option>
                  {activeTemplates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>
        </Card>

        <LinesCard
          lines={lines}
          dispatch={dispatch}
          accountFilter={accountFilter}
          dimensions={dimensions}
          segmentId={segmentId}
          errors={(key) => serverLineErrors[key] ?? (showErrors ? lineErrors[key] : undefined)}
          sum={sum}
        />

        {showErrors && formErrors.length > 0 && (
          <Alert tone="error">
            {formErrors.map((m) => (
              <p key={m}>{m}</p>
            ))}
          </Alert>
        )}
        <ErrorAlert error={save.error} />
        <div className="actions sticky-actions">
          <Button
            disabled={save.pending}
            onClick={() => {
              dispatch({ type: 'reset' });
              setShowErrors(false);
              save.reset();
            }}
          >
            Clear Lines
          </Button>
          {env.journalTemplates && can(P.TemplatesManage) && (
            <Button disabled={filled.length === 0} onClick={() => setSavingTemplate(true)}>
              Save Lines as Template
            </Button>
          )}
          <Button type="submit" variant="primary" disabled={save.pending}>
            {save.pending ? 'Saving…' : 'Save Draft'}
          </Button>
        </div>
      </form>
      <Modal open={savingTemplate} title="Save Lines as Template" onClose={() => setSavingTemplate(false)}>
        <TemplateForm
          lines={lines}
          segmentId={segmentId}
          onDone={(t) => {
            setSavingTemplate(false);
            if (t) notify(`Template ${t.name} saved.`);
          }}
        />
      </Modal>
    </>
  );
}

/** Saves the current lines as a template. Amounts are kept; blank them to type them each time. */
function TemplateForm({ lines, segmentId, onDone }: { lines: LineDraft[]; segmentId: string; onDone: (t?: JournalTemplate) => void }) {
  const { accountById } = useReference();
  const [name, setName] = useState('');
  const [keepSegment, setKeepSegment] = useState(Boolean(segmentId));
  const [keepAmounts, setKeepAmounts] = useState(false);
  const create = useMutation(
    useCallback((body: Parameters<typeof documentsApi.createTemplate>[0], key: string) => documentsApi.createTemplate(body, key), []),
  );
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const posting = toPostingLines(lines.filter((l) => l.accountId), accountById).lines;
    const t = await create.run({
      name: name.trim(),
      segmentId: keepSegment && segmentId ? segmentId : null,
      lines: posting.map((l) => ({
        accountId: l.accountId,
        subLedgerId: l.subLedgerId ?? null,
        side: l.side,
        amount: keepAmounts && l.amount ? l.amount : null,
        narration: l.narration ?? null,
        dimensionValueIds: l.dimensionValueIds ?? [],
      })),
    });
    if (t) onDone(t);
  };
  return (
    <form className="form" onSubmit={submit}>
      <Field label="Template Name" error={create.error?.fieldErrors?.name}>
        <input value={name} maxLength={200} required autoFocus onChange={(e) => setName(e.target.value)} />
      </Field>
      <Checkbox label="Keep the amounts (otherwise they are typed each time)" checked={keepAmounts} onChange={setKeepAmounts} />
      {segmentId && <Checkbox label="Keep the business segment" checked={keepSegment} onChange={setKeepSegment} />}
      <ErrorAlert error={create.error} />
      <ModalActions>
        <Button type="submit" variant="primary" disabled={create.pending || !name.trim()}>
          {create.pending ? 'Saving…' : 'Save Template'}
        </Button>
      </ModalActions>
    </form>
  );
}
