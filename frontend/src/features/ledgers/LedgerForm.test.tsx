// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AccountGroup } from '../../api/types';
import { LedgerForm } from './LedgerForm';

const api = vi.hoisted(() => ({ createAccount: vi.fn(), updateAccount: vi.fn() }));
const refresh = vi.fn();
const notify = vi.fn();
vi.mock('../../api/ledger', () => ({ ledgerApi: api }));
vi.mock('../../components/Toast', () => ({ useToast: () => notify }));
vi.mock('../reference/ReferenceProvider', () => ({
  useReference: () => ({ groups, subLedgerTypes: [{ id: 'slt-cust', name: 'Customers' }], refresh }),
}));

const groups: AccountGroup[] = [
  { id: 'g-assets', code: '1', name: 'Assets', parentId: null, nature: 'Asset', isSystem: true, active: true, rowVersion: 1 },
];

const account: Account = {
  id: 'a-1', code: '1100', name: 'Cash in hand', groupId: 'g-assets', nature: 'Asset', subLedgerTypeId: null,
  isControl: false, isCash: true, isBank: false, isContra: false, manualPostingAllowed: true, allowNegative: false,
  isSystem: false, active: true, hasPostings: false, rowVersion: 7,
};

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('LedgerForm', () => {
  it('creates an account, leaving server defaults alone when the flags are untouched', async () => {
    api.createAccount.mockResolvedValue({ ...account, code: '1200' });
    const onDone = vi.fn();
    const user = userEvent.setup();
    render(<LedgerForm account={null} onDone={onDone} />);

    await user.selectOptions(screen.getByLabelText('What is it?'), 'Cash');
    await user.type(screen.getByLabelText(/^Ledger Code/), '1200');
    await user.type(screen.getByLabelText('Name'), ' Petty cash ');
    await user.selectOptions(screen.getByLabelText(/^Account Group/), 'g-assets');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(api.createAccount).toHaveBeenCalledOnce();
    const [body, key] = api.createAccount.mock.calls[0]!;
    expect(body).toEqual({
      code: '1200', name: 'Petty cash', groupId: 'g-assets', subLedgerTypeId: null,
      isControl: false, isCash: true, isBank: false, isContra: false,
    });
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(notify).toHaveBeenCalledWith('Account 1200 created.');
    expect(refresh).toHaveBeenCalled();
    expect(onDone).toHaveBeenCalled();
  });

  it('shows the server default for a cash account: negative balance off', async () => {
    const user = userEvent.setup();
    render(<LedgerForm account={null} onDone={vi.fn()} />);
    const negative = screen.getByLabelText<HTMLInputElement>('Balance May Go Negative');
    expect(negative.checked).toBe(true);
    await user.selectOptions(screen.getByLabelText('What is it?'), 'Cash');
    expect(negative.checked).toBe(false);
  });

  it('offers only the groups of the kind picked', async () => {
    const user = userEvent.setup();
    render(<LedgerForm account={null} onDone={vi.fn()} />);
    await user.selectOptions(screen.getByLabelText('What is it?'), 'Income');
    expect(screen.queryByRole('option', { name: /Assets/ })).toBeNull();
  });

  it('refuses an account that is both cash and bank', async () => {
    const user = userEvent.setup();
    render(<LedgerForm account={account} onDone={vi.fn()} />);
    await user.click(screen.getByLabelText('Bank Account'));
    screen.getByText('A ledger is cash or bank, not both.');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
  });

  it('sends only changed fields plus rowVersion on edit', async () => {
    api.updateAccount.mockResolvedValue({ ...account, name: 'Main cash' });
    const user = userEvent.setup();
    render(<LedgerForm account={account} onDone={vi.fn()} />);
    const name = screen.getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Main cash');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(api.updateAccount).toHaveBeenCalledWith('a-1', { rowVersion: 7, name: 'Main cash' });
  });

  it('does not call the API when nothing changed', async () => {
    const onDone = vi.fn();
    const user = userEvent.setup();
    render(<LedgerForm account={account} onDone={onDone} />);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(api.updateAccount).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalled();
  });

  it('locks the sub-ledger type, code and name once the account has postings', () => {
    render(<LedgerForm account={{ ...account, hasPostings: true }} onDone={vi.fn()} />);
    expect(screen.getByLabelText<HTMLSelectElement>(/Sub Ledger Type/).disabled).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>(/^Name/).disabled).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>(/^Ledger Code/).disabled).toBe(true);
  });
});
