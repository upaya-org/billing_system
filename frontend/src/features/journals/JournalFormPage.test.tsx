// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/errors';
import type { Account } from '../../api/types';
import JournalFormPage from './JournalFormPage';

const api = vi.hoisted(() => ({ createJournal: vi.fn(), listTemplates: vi.fn(), getJournal: vi.fn(), createTemplate: vi.fn() }));
vi.mock('../../api/documents', () => ({ documentsApi: api }));
vi.mock('../../auth/AuthProvider', () => ({ useAuth: () => ({ can: () => true }) }));
vi.mock('../../components/Toast', () => ({ useToast: () => vi.fn() }));

const acct = (id: string, code: string, name: string): Account =>
  ({ id, code, name, groupId: 'g', nature: 'Asset', subLedgerTypeId: null, isControl: false, isCash: false, isBank: false,
    isContra: false, manualPostingAllowed: true, allowNegative: true, isSystem: false, active: true, hasPostings: false, rowVersion: 1 });
const accounts = [acct('a-cash', '1100', 'Cash'), acct('a-rent', '5100', 'Rent')];
const branches = [{ id: 'b-ktm', code: 'KTM', name: 'Kathmandu', defaultSegmentId: 's-retail', active: true }];
const segments = [{ id: 's-retail', code: 'RET', name: 'Retail', path: 'RET', active: true, hasPostings: false }];
const reference = { branches, segments, dimensions: [] };
vi.mock('../reference/ReferenceProvider', () => ({
  useReference: () => ({
    accounts,
    reference,
    scale: 2,
    accountById: new Map(accounts.map((a) => [a.id, a])),
    branchById: new Map(branches.map((b) => [b.id, b])),
  }),
}));

function renderForm() {
  render(
    <MemoryRouter initialEntries={['/journals/new']}>
      <Routes>
        <Route path="/journals/new" element={<JournalFormPage />} />
        <Route path="/journals/drafts/:id" element={<p>Draft page</p>} />
      </Routes>
    </MemoryRouter>,
  );
  return userEvent.setup();
}

async function fillBalanced(user: ReturnType<typeof userEvent.setup>) {
  await user.selectOptions(screen.getByLabelText('Branch'), 'b-ktm');
  await user.selectOptions(screen.getByLabelText('Line 1 account'), 'a-rent');
  await user.type(screen.getByLabelText('Line 1 debit'), '1500');
  await user.selectOptions(screen.getByLabelText('Line 2 account'), 'a-cash');
  await user.type(screen.getByLabelText('Line 2 credit'), '1500');
}

beforeEach(() => {
  vi.clearAllMocks();
  api.listTemplates.mockResolvedValue({ items: [] });
});
afterEach(cleanup);

describe('JournalFormPage', () => {
  it('shows header and line errors and sends nothing when the form is empty', async () => {
    const user = renderForm();
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    screen.getByText('Pick a branch');
    screen.getByText('Pick a business segment');
    screen.getByText('A voucher needs at least two lines.');
    expect(api.createJournal).not.toHaveBeenCalled();
  });

  it('fills the segment from the branch default and tracks the balance live', async () => {
    const user = renderForm();
    await user.selectOptions(screen.getByLabelText('Branch'), 'b-ktm');
    expect(screen.getByLabelText<HTMLSelectElement>('Business segment').value).toBe('s-retail');

    await user.selectOptions(screen.getByLabelText('Line 1 account'), 'a-rent');
    await user.type(screen.getByLabelText('Line 1 debit'), '1500');
    screen.getByText(/^Difference/);
    await user.selectOptions(screen.getByLabelText('Line 2 account'), 'a-cash');
    await user.type(screen.getByLabelText('Line 2 credit'), '1500');
    screen.getByText('Balanced');
  });

  it('clears the other side when an amount is typed on one side', async () => {
    const user = renderForm();
    await user.type(screen.getByLabelText('Line 1 debit'), '10');
    await user.type(screen.getByLabelText('Line 1 credit'), '5');
    expect(screen.getByLabelText<HTMLInputElement>('Line 1 debit').value).toBe('');
  });

  it('saves a draft with amounts as strings and opens it', async () => {
    api.createJournal.mockResolvedValue({ id: 'doc-1' });
    const user = renderForm();
    await fillBalanced(user);
    await user.type(screen.getByLabelText('Narration'), ' March rent ');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));

    expect(api.createJournal).toHaveBeenCalledOnce();
    const [body, key] = api.createJournal.mock.calls[0]!;
    expect(body).toMatchObject({
      type: 'JOURNAL',
      branchId: 'b-ktm',
      segmentId: 's-retail',
      narration: 'March rent',
      externalReference: null,
      lines: [
        { accountId: 'a-rent', subLedgerId: null, side: 'D', amount: '1500', narration: null },
        { accountId: 'a-cash', subLedgerId: null, side: 'C', amount: '1500', narration: null },
      ],
    });
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    await screen.findByText('Draft page');
  });

  it('maps a server field error back to the line that was sent', async () => {
    api.createJournal.mockRejectedValue(
      new ApiError({ status: 400, code: 'VALIDATION_FAILED', message: 'invalid', details: [{ path: 'lines.1.amount', message: 'Too many decimals' }] }),
    );
    const user = renderForm();
    await fillBalanced(user);
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    const alert = await screen.findByText('Too many decimals');
    // Rendered in the error row right after line 2 (the 0-based index 1 sent to the server).
    const lineRow = alert.closest('tr')?.previousElementSibling;
    expect(lineRow?.querySelector('[aria-label="Line 2 credit"]')).not.toBeNull();
  });
});
