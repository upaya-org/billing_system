import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { useSetup } from '../features/setup/context';
import { exampleFor } from '../features/setup/examples';

interface Props {
  label: string;
  error?: string;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
  /** A faint example (spec 3.4). Without it, the country's example for `setup` is used. Never saved. */
  example?: string;
  /** The setup guide's marker (data-setup), e.g. "fiscal-year.code". */
  setup?: string;
}

const NOT_TEXT = new Set(['date', 'checkbox', 'radio', 'file', 'month']);

/** The faint example: from the prop, or the country's example for the marker. */
function useExample(example: string | undefined, setup: string | undefined) {
  const { status } = useSetup();
  return example ?? exampleFor(status?.country, setup);
}

/**
 * Label around its control, so no id wiring is needed; error and hint read by screen readers.
 * The example is the placeholder of a text box, and a grey line under a drop-down or date.
 */
export function Field({ label, error, hint, children, className, example, setup }: Props) {
  const ex = useExample(example, setup);
  const el = isValidElement(children) ? (children as ReactElement<{ type?: string; placeholder?: string }>) : null;
  const textual = !!el && (el.type === 'textarea' || (el.type === 'input' && !NOT_TEXT.has(el.props.type ?? 'text')));
  const control = ex && textual && !el.props.placeholder ? cloneElement(el, { placeholder: ex }) : children;
  return (
    <label className={`field${error ? ' field-invalid' : ''}${className ? ` ${className}` : ''}`} data-setup={setup}>
      <span className="field-label">{label}</span>
      {control}
      {ex && !textual && <span className="field-example">{ex}</span>}
      {hint && !error && <span className="field-hint">{hint}</span>}
      {error && (
        <span className="field-error" role="alert">
          {error}
        </span>
      )}
    </label>
  );
}

/** A checkbox with its label; `hint` is a second, smaller line under the label (UI rules 4.2). */
export function Checkbox({ label, hint, checked, onChange, disabled, setup, example }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; setup?: string; example?: string }) {
  const ex = useExample(example, setup);
  hint = hint ?? ex;
  return (
    <label className={hint ? 'checkbox checkbox-hinted' : 'checkbox'} data-setup={setup}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {label}
        {hint && <span className="checkbox-hint">{hint}</span>}
      </span>
    </label>
  );
}
