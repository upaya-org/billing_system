// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { IdleTimeout } from './IdleTimeout';

afterEach(cleanup);

// Two instances stand in for two tabs: each has its own BroadcastChannel on the same name.
it('"Stay signed in" in one tab clears the warning in the other', async () => {
  const onTimeout = vi.fn();
  render(
    <>
      <IdleTimeout timeoutMs={3000} warningMs={2500} onTimeout={onTimeout} />
      <IdleTimeout timeoutMs={3000} warningMs={2500} onTimeout={onTimeout} />
    </>,
  );
  await waitFor(() => expect(screen.getAllByRole('alertdialog')).toHaveLength(2), { timeout: 2000 });
  await userEvent.click(screen.getAllByRole('button', { name: 'Stay signed in' })[0]!);
  await waitFor(() => expect(screen.queryAllByRole('alertdialog')).toHaveLength(0), { timeout: 500 });
  expect(onTimeout).not.toHaveBeenCalled();
});
