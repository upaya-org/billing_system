import { useEffect } from 'react';

/** Sets the tab title for a screen (also what screen readers announce on navigation). */
export function useDocumentTitle(title: string): void {
  useEffect(() => {
    document.title = title ? `${title} · Upaya Billing` : 'Upaya Billing';
  }, [title]);
}
