import { useEffect, useRef, type ReactNode } from 'react';
import { Button } from './Button';

interface Props {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}

/**
 * Native <dialog>: focus trap, focus return and the backdrop come from the browser, so no
 * modal library is needed (WCAG 2.1 AA, PRD 8.5). Esc and a click on the backdrop close it,
 * unless something was typed (UI rules 4.4); then only the close button or Cancel does.
 */
export function Modal({ open, title, onClose, children, wide }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const typed = useRef(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      typed.current = false;
      dialog.showModal();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const dismiss = () => {
    if (!typed.current) onClose();
  };

  return (
    <dialog
      ref={ref}
      className={wide ? 'modal modal-wide' : 'modal'}
      aria-labelledby="modal-title"
      onInput={() => (typed.current = true)}
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
      onClick={(e) => {
        // A click whose target is the dialog itself landed on the backdrop.
        if (e.target === e.currentTarget) dismiss();
      }}
    >
      {open && (
        <>
          <header className="modal-header">
            <h2 id="modal-title">{title}</h2>
            <Button variant="icon" aria-label="Close" onClick={onClose}>
              ×
            </Button>
          </header>
          <div className="modal-body">{children}</div>
        </>
      )}
    </dialog>
  );
}
