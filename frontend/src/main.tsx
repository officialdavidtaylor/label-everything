import './validation';

import * as Dialog from '@radix-ui/react-dialog';
import {
  ArrowRight, CalendarDays, Check, CircleAlert, LoaderCircle, Minus, Plus,
  Printer, Share, Tag,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { defaultDatePrefix, leftoverLabel, maxCopies, type LeftoverLabel } from '../../contracts/print.ts';
import { readLocal, tokenSchema, writeLocal } from './api';
import { usePrint, type PrintDialog } from './use-print';
import './style.css';

const tokenKey = 'leftover-labels.submission-token';
const headings = {
  working: 'Printing labels',
  printed: 'Labels printed',
  failed: 'Print failed',
  uncertain: 'Print unconfirmed',
  paused: 'Still waiting',
  error: 'Couldn’t complete the request',
};

function today() {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')].join('-');
}

function defaults(payload?: LeftoverLabel) {
  return {
    labelText: payload?.labelText ?? '',
    quantity: String(payload?.quantity ?? 1),
    dateDescriptor: payload?.dateDescriptor ?? defaultDatePrefix,
    date: payload?.date ?? today(),
  };
}
type Fields = ReturnType<typeof defaults>;
type Screen = 'print' | 'settings';

function screenFromHash(): Screen {
  return window.location.hash === '#settings' ? 'settings' : 'print';
}

function PrinterSettings({ token, save, hidden }: {
  token: string;
  save: (token: string) => boolean;
  hidden: boolean;
}) {
  const [draft, setDraft] = useState('');
  const [feedback, setFeedback] = useState('');
  const [showTokenForm, setShowTokenForm] = useState(!token);
  const standalone = window.matchMedia('(display-mode: standalone)').matches ||
    ('standalone' in navigator && navigator.standalone === true);

  function saveToken(event: FormEvent) {
    event.preventDefault();
    const parsed = tokenSchema.safeParse(draft.trim());
    if (!parsed.success) {
      setFeedback('Enter a valid submission token.');
      return;
    }
    const stored = save(parsed.data);
    setDraft('');
    setShowTokenForm(false);
    setFeedback(stored ? 'Submission token saved.' : 'Submission token saved for this session.');
  }

  return (
    <section aria-labelledby="settings-heading" hidden={hidden}>
      <header className="screen-heading"><h1 id="settings-heading">Settings</h1></header>
      <div className="settings-card">
        <div className="settings-heading">
          <span className="settings-icon"><Printer size={20} /></span>
          <div>
            <h2>Printer access</h2>
            <p>{token ? 'A submission token is configured.' :
              'Use a submission token for your printer.'}</p>
          </div>
        </div>
        {showTokenForm ? (
          <form className="token-form" onSubmit={saveToken}>
            <label htmlFor="submission-token">Submission token</label>
            <input id="submission-token" type="password" autoCapitalize="none" autoComplete="off"
              spellCheck={false} value={draft} onChange={(event) => setDraft(event.target.value)} />
            <button className="primary compact" type="submit">Save token</button>
          </form>
        ) : (
          <div className="settings-actions">
            <button className="secondary" type="button" onClick={() => {
              setShowTokenForm(true);
              setFeedback('');
            }}>Change token</button>
            <button className="text-button" type="button" onClick={() => {
              save('');
              setShowTokenForm(true);
              setFeedback('Submission token removed.');
            }}>Remove token</button>
          </div>
        )}
        {feedback && <p className="feedback" role="status">{feedback}</p>}
      </div>
      {!standalone && (
        <div className="settings-card">
          <div className="settings-heading">
            <span className="settings-icon"><Share size={20} /></span>
            <div>
              <h2>Add to Home Screen</h2>
              <p>In Safari on iPhone, tap Share, then Add to Home Screen.</p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function TabBar({ screen }: { screen: Screen }) {
  return (
    <nav className="tab-bar" aria-label="Main navigation">
      <a href="#print" aria-current={screen === 'print' ? 'page' : undefined}>
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M7 3a1.5 1.5 0 0 1 1.5-1.5h7A1.5 1.5 0 0 1 17 3v4H7V3Z" />
          <path fillRule="evenodd" d="M5 8h14a3 3 0 0 1 3 3v4.5a2 2 0 0 1-2 2h-1.5v-2a2 2 0 0 0-2-2h-9a2 2 0 0 0-2 2v2H4a2 2 0 0 1-2-2V11a3 3 0 0 1 3-3Zm13 2a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z" />
          <rect x="7" y="15" width="10" height="7.5" rx="1" />
        </svg>
        <span>Print</span>
      </a>
      <a href="#settings" aria-current={screen === 'settings' ? 'page' : undefined}>
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path fillRule="evenodd" d="M10 2a.75.75 0 0 0-.73.57l-.52 2.17c-.49.22-.95.5-1.38.82l-2.15-.65a.75.75 0 0 0-.88.34l-1.98 3.5a.75.75 0 0 0 .14.92l1.64 1.55a8.25 8.25 0 0 0 0 1.56L2.5 14.33a.75.75 0 0 0-.14.92l1.98 3.5a.75.75 0 0 0 .88.34l2.15-.65c.43.32.9.6 1.38.82l.52 2.17A.75.75 0 0 0 10 22h4a.75.75 0 0 0 .73-.57l.52-2.17c.49-.22.95-.5 1.38-.82l2.15.65a.75.75 0 0 0 .88-.34l1.98-3.5a.75.75 0 0 0-.14-.92l-1.64-1.55a8.25 8.25 0 0 0 0-1.56l1.64-1.55a.75.75 0 0 0 .14-.92l-1.98-3.5a.75.75 0 0 0-.88-.34l-2.15.65a7.8 7.8 0 0 0-1.38-.82l-.52-2.17A.75.75 0 0 0 14 2h-4Zm2 6.35a3.65 3.65 0 1 0 0 7.3 3.65 3.65 0 0 0 0-7.3Z" />
        </svg>
        <span>Settings</span>
      </a>
    </nav>
  );
}

function OutcomeDialog({ dialog, onClose, onCheck, onSettings }: {
  dialog: PrintDialog | undefined;
  onClose: () => void;
  onCheck: () => void;
  onSettings: () => void;
}) {
  const working = dialog?.kind === 'working';
  const printed = dialog?.kind === 'printed';
  const detail = dialog && 'detail' in dialog ? dialog.detail : undefined;
  const needsToken = dialog && 'needsToken' in dialog && dialog.needsToken;
  const Icon = working ? LoaderCircle : printed ? Check : CircleAlert;

  return (
    <Dialog.Root open={Boolean(dialog)} onOpenChange={(open) => { if (!open && !working) onClose(); }}>
      <Dialog.Portal>
        {dialog && <>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog-card"
            onEscapeKeyDown={(event) => { if (working) event.preventDefault(); }}
            onPointerDownOutside={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}>
            <div className="dialog-summary" role="status" aria-live="polite" aria-atomic="true">
              <span className="dialog-icon" data-kind={dialog.kind}>
                <Icon aria-hidden="true" className={working ? 'spinner' : undefined} size={27} />
              </span>
              <Dialog.Title>{headings[dialog.kind]}</Dialog.Title>
              <Dialog.Description>{dialog.message}</Dialog.Description>
            </div>
            {detail && <p className="printer-detail">{detail}</p>}
            {!working && (
              <div className="dialog-actions">
                {needsToken ? <button className="primary" onClick={onSettings}>Open settings</button>
                  : dialog.kind === 'paused' ? <button className="primary" onClick={onCheck}>Check again</button>
                  : <button className="primary" onClick={onClose}>{printed ? 'Print more labels' : 'Back to form'}</button>}
                {(needsToken || dialog.kind === 'paused') &&
                  <button className="text-button" onClick={onClose}>Back to form</button>}
              </div>
            )}
          </Dialog.Content>
        </>}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function App() {
  const [screen, setScreen] = useState<Screen>(screenFromHash);
  const [token, setToken] = useState(() => readLocal(tokenKey, tokenSchema) ?? '');
  const { pending, dialog, print, dismiss } = usePrint(token);
  const [fields, setFields] = useState(() => defaults(pending?.payload));
  const [errors, setErrors] = useState<Partial<Record<keyof Fields, string>>>({});
  const labelInput = useRef<HTMLInputElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const settingsHeading = useRef<HTMLElement>(null);

  useEffect(() => {
    const onHash = () => setScreen(screenFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  function configureToken(value: string) {
    setToken(value);
    return writeLocal(tokenKey, value || undefined);
  }

  function update(name: keyof Fields, value: string) {
    setFields((current) => ({ ...current, [name]: value }));
    setErrors((current) => ({ ...current, [name]: undefined }));
  }

  function openSettings() {
    dismiss();
    window.location.hash = 'settings';
    requestAnimationFrame(() => settingsHeading.current?.focus());
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!token) return openSettings();
    if (pending) return void print();

    const result = leftoverLabel.safeParse({ ...fields, quantity: Number(fields.quantity) });
    if (!result.success) {
      const fieldErrors: typeof errors = {};
      for (const issue of result.error.issues) {
        const name = issue.path[0] as keyof Fields;
        fieldErrors[name] = name === 'quantity' ? `Enter a whole number from 1 to ${maxCopies}.` :
          name === 'date' ? 'Choose a valid date.' : issue.message;
      }
      setErrors(fieldErrors);
      const first = event.currentTarget.querySelector<HTMLInputElement>(`[name="${Object.keys(fieldErrors)[0]}"]`);
      first?.focus();
      return;
    }
    void print(result.data);
  }

  function closeDialog() {
    const printed = dialog?.kind === 'printed';
    if (printed) {
      setFields(defaults());
      setErrors({});
    }
    dismiss();
    requestAnimationFrame(() => (printed ? labelInput : submitButton).current?.focus());
  }

  const quantity = Number(fields.quantity);
  const changeQuantity = (step: number) => {
    const next = (Math.trunc(quantity) || 1) + step;
    update('quantity', String(Math.max(1, Math.min(maxCopies, next))));
  };
  const printCaption = !token ? 'Connect printer' : pending ? 'Check print status' :
    Number.isInteger(quantity) && quantity > 1 && quantity <= maxCopies ? `Print ${quantity} labels` : 'Print label';

  function fieldProps(name: keyof Fields) {
    return {
      name,
      id: name,
      value: fields[name],
      'aria-invalid': Boolean(errors[name]),
      'aria-describedby': errors[name] ? `${name}-error` : undefined,
      onChange: (event: FormEvent<HTMLInputElement>) => update(name, event.currentTarget.value),
    };
  }

  function fieldError(name: keyof Fields) {
    return errors[name] && <p className="field-error" id={`${name}-error`}>{errors[name]}</p>;
  }

  return (
    <>
      <header className="masthead">
        <div className="masthead-inner">
          <span className="brand-icon"><Tag size={21} strokeWidth={2} /></span>
          <span>Leftover Labels</span>
        </div>
      </header>
      <main className="main" ref={settingsHeading} tabIndex={-1}>
        <section aria-labelledby="print-heading" hidden={screen !== 'print'}>
          <header className="screen-heading"><h1 id="print-heading">Print labels</h1></header>
          <form className="print-form" onSubmit={handleSubmit} noValidate>
            <div className="field">
              <label htmlFor="labelText">Label text</label>
              <input {...fieldProps('labelText')} ref={labelInput} placeholder="e.g. Chicken soup"
                autoComplete="off" enterKeyHint="go" maxLength={80} required />
              {fieldError('labelText')}
            </div>

            <div className="field">
              <label htmlFor="quantity">Quantity</label>
              <div className="stepper">
                <input {...fieldProps('quantity')} type="number" inputMode="numeric" min={1} max={maxCopies} step={1} required />
                <div className="stepper-controls">
                  <button type="button" aria-label="Decrease quantity" disabled={quantity <= 1} onClick={() => changeQuantity(-1)}>
                    <Minus size={19} />
                  </button>
                  <button type="button" aria-label="Increase quantity" disabled={quantity >= maxCopies} onClick={() => changeQuantity(1)}>
                    <Plus size={19} />
                  </button>
                </div>
              </div>
              {fieldError('quantity')}
            </div>

            <div className="field">
              <label htmlFor="dateDescriptor">Date prefix</label>
              <input {...fieldProps('dateDescriptor')} placeholder={defaultDatePrefix} maxLength={20} autoComplete="off" />
              {fieldError('dateDescriptor')}
            </div>

            <div className="field">
              <label htmlFor="date">Date</label>
              <div className="date-field">
                <input {...fieldProps('date')} type="date" min="0001-01-01" max="9999-12-31" required />
                <span className="calendar-indicator" aria-hidden="true"><CalendarDays size={20} /></span>
              </div>
              {fieldError('date')}
            </div>

            <button ref={submitButton} className="primary print-action" type="submit">
              <Printer size={20} aria-hidden="true" />
              {printCaption}
              <ArrowRight size={19} aria-hidden="true" />
            </button>
          </form>
        </section>
        <PrinterSettings token={token} save={configureToken} hidden={screen !== 'settings'} />
      </main>
      <TabBar screen={screen} />
      <OutcomeDialog dialog={dialog} onClose={closeDialog} onCheck={() => { void print(); }} onSettings={openSettings} />
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
