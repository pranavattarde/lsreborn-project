import { AlertCircle, Check, LoaderCircle, RefreshCw, Search, X } from 'lucide-react';
import DialogPortal from '../components/DialogPortal';
import { errorText } from './api';

export function Status({ label = 'Loading records' }) {
  return <div className="pd-status" role="status">
    <LoaderCircle className="pd-spinner" size={18} aria-hidden /> {label}…
  </div>;
}

export function Problem({ error, retry, write = false, action = 'Retry' }) {
  if (!error) return null;
  return <div role="alert" className="pd-problem">
    <AlertCircle size={18} aria-hidden /><span>{errorText(error, write)}</span>
    {retry && <button type="button" className="pd-link" onClick={retry}><RefreshCw size={15} />{action}</button>}
  </div>;
}

export function Success({ message }) {
  if (!message) return null;
  return <div role="status" className="pd-confirmation"><Check size={17} aria-hidden />{message}</div>;
}

export function Empty({ icon: Icon, title, children }) {
  return <div className="pd-empty">
    <span className="pd-empty-icon"><Icon size={30} strokeWidth={1.5} aria-hidden /></span>
    <h3>{title}</h3>{children}
  </div>;
}

export function Refresh({ onClick, busy, label = 'Refresh' }) {
  return <button type="button" className="pd-refresh" onClick={onClick} disabled={busy} aria-label={label} title={label}>
    <RefreshCw size={17} className={busy ? 'pd-spinner' : ''} />
  </button>;
}

export function Filter({ value, onChange, label, children }) {
  return <label className="pd-filter">
    <span>{label}</span>
    <select value={value} onChange={e => onChange(e.target.value)}>{children}</select>
  </label>;
}

export function SearchBox({ label, value, onChange, onClear, maxLength = 100 }) {
  return <div className="pd-search">
    <Search size={17} aria-hidden />
    <input type="search" aria-label={label} placeholder={label} autoComplete="off" maxLength={maxLength}
      value={value} onChange={e => onChange(e.target.value)} />
    {value && <button type="button" aria-label="Clear search" onClick={() => {
      onChange('');
      onClear?.();
    }}><X size={16} /></button>}
  </div>;
}

export function Drawer({ title, onClose, pending, eyebrow, children }) {
  return <DialogPortal label={title} onClose={() => { if (!pending) onClose(); }}>
    <div className="pd-ui pd-overlay">
      <section className="pd-drawer" aria-busy={pending}>
        <header>
          <div>
            <span className="pd-eyebrow">{eyebrow}</span>
            <h2>{title}</h2>
          </div>
          <button type="button" className="pd-refresh" onClick={onClose} disabled={pending} aria-label="Close"><X size={19} /></button>
        </header>
        {children}
      </section>
    </div>
  </DialogPortal>;
}
