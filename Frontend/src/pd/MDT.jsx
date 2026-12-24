import { useContext, useState } from 'react';
import {
  ArrowRight, BookOpen, Car, ChevronLeft, ChevronRight, ClipboardList, FileSearch,
  FileText, Fingerprint, FolderOpen, Gavel, Megaphone, Pencil, Plus, RadioTower,
  Scale, ScanLine, Search, Send, Siren, Users, WifiOff
} from 'lucide-react';
import { PDContext, useCommand, useResource } from './api';
import { Drawer, Empty, Problem, Refresh, SearchBox, Status, Success } from './shared';

const icons = {
  reports: FileText, cases: FolderOpen, bolos: Siren, warrants: Gavel, citizens: Users,
  vehicles: Car, weapons: ScanLine, evidence: Fingerprint, charges: Scale, bulletins: Megaphone, sop: BookOpen
};
const date = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
function when(value) {
  return value && !Number.isNaN(Date.parse(value)) ? date.format(new Date(value)) : '';
}

export default function MDT() {
  const { data, error, loading, refresh } = useResource('/mdt');
  const [current, setCurrent] = useState('');
  const { visit } = useContext(PDContext);
  const active = data?.modules.find(m => m.key === current) || data?.modules[0];
  return <>
    <div className="pd-title">
      <h2>Mobile Data Terminal</h2>
      {data && <span className="pd-label" data-muted={!data.configured}>
        <i />{!data.configured ? 'Not connected' : data.writable ? 'Read and write' : 'Read only'}
      </span>}
      <Refresh onClick={refresh} busy={loading} label="Refresh FiveM connection" />
    </div>
    {loading && <Status label="Checking the MDT connection" />}
    <Problem error={error} retry={refresh} />
    {data && (!data.configured ? <div className="pd-offline">
      <Empty icon={WifiOff} title="FiveM connection needed">
        <p>Connect the in-game MDT database to view and update police records. No data is loaded yet.</p>
        <div className="pd-actions">
          <button type="button" className="pd-btn" onClick={refresh}>Check connection <RadioTower size={16} /></button>
          <button type="button" className="pd-link" onClick={() => visit('roster')}>View roster <ArrowRight size={16} /></button>
        </div>
      </Empty>
      {data.modules.length > 0 && <div>
        <p className="pd-eyebrow">MDT sections</p>
        <ul>{data.modules.map(m => {
          const Icon = icons[m.key] || FileText;
          return <li key={m.key}><Icon size={16} aria-hidden />{m.label}</li>;
        })}</ul>
      </div>}
    </div> : active ? <div className="pd-terminal">
      <nav className="pd-modules" aria-label="MDT sections">
        {data.modules.map(m => {
          const Icon = icons[m.key] || FileText;
          return <button key={m.key} type="button" aria-pressed={m === active} onClick={() => setCurrent(m.key)}>
            <Icon size={17} aria-hidden />{m.label}
          </button>;
        })}
      </nav>
      <label className="pd-mobile-picker">Section
        <select value={active.key} onChange={event => setCurrent(event.target.value)}>
          {data.modules.map(m => <option value={m.key} key={m.key}>{m.label}</option>)}
        </select>
      </label>
      <Records key={active.key} module={active} writable={data.writable} />
    </div> : <Empty icon={ClipboardList} title="No MDT sections available" />)}
  </>;
}

function Records({ module, writable }) {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState(null);
  const path = '/mdt/' + encodeURIComponent(module.key);
  const { data, loading, error, refresh } = useResource(path + '?' + new URLSearchParams({ q: query, page }));
  function filter(value) {
    setQuery(value.trim());
    setPage(1);
  }
  const create = writable && module.createFields?.length > 0;
  const edit = writable && module.editFields?.length > 0;
  return <div className="pd-records">
    <div className="pd-toolbar">
      <h3>{module.label}</h3>
      {create && <button type="button" className="pd-btn" onClick={() => setDialog({ mode: 'create' })}><Plus size={17} />New record</button>}
    </div>
    <form className="pd-find" onSubmit={event => { event.preventDefault(); filter(search); }}>
      <SearchBox label={'Search ' + module.label.toLowerCase()} value={search} onChange={setSearch} onClear={() => filter('')} />
      <button type="submit" className="pd-secondary">Search</button>
      <Refresh onClick={refresh} busy={loading} label="Reload results" />
    </form>
    {loading && <Status />}
    <Problem error={error} retry={refresh} />
    {data && <>
      {query && <p className="pd-caption">Results for “{query}”</p>}
      {data.items.length > 0 ? <ul className="pd-results">
        {data.items.map(item => <li key={item.id}>
          <button onClick={() => setDialog({ mode: 'view', id: item.id })}>
            <div>
              <strong>{item.title || '#' + item.id}</strong>
              {item.subtitle && <small>{item.subtitle}</small>}
            </div>
            {item.status && <span className="pd-tag">{item.status}</span>}
            {item.updatedAt && <time dateTime={item.updatedAt}>{when(item.updatedAt)}</time>}
            <ChevronRight size={18} aria-hidden />
          </button>
        </li>)}
      </ul> : <Empty icon={query ? Search : FileSearch} title={query ? 'No matching records' : 'No records to display'}>
        {query && <button type="button" className="pd-link" onClick={() => { setSearch(''); filter(''); }}>Clear search</button>}
      </Empty>}
      {(page > 1 || data.hasMore) && <div className="pd-pagination">
        <button type="button" className="pd-link" disabled={page === 1} onClick={() => setPage(page - 1)}><ChevronLeft size={15} />Previous</button>
        <span>Page {page}</span>
        <button type="button" className="pd-link" disabled={!data.hasMore} onClick={() => setPage(page + 1)}>Next<ChevronRight size={15} /></button>
      </div>}
    </>}
    {dialog && <RecordDialog path={path} module={module} dialog={dialog} edit={edit}
      close={() => setDialog(null)} onSave={refresh} />}
  </div>;
}

function RecordDialog({ path, module, dialog, edit, close, onSave }) {
  const [saved, setSaved] = useState(null);
  const [id, setId] = useState(dialog.id);
  const [editing, setEditing] = useState(dialog.mode === 'create');
  const endpoint = id != null ? path + '/' + encodeURIComponent(id) : null;
  const { data, error, loading, refresh } = useResource(saved ? null : endpoint);
  const record = saved || data;
  if (editing) {
    return <Editor module={module} record={record} endpoint={endpoint || path}
      close={close} cancel={() => record ? setEditing(false) : close()}
      saved={next => { setId(next.id); setSaved(next); setEditing(false); onSave(); }}
      reload={() => { setSaved(null); setEditing(false); refresh(); }} />;
  }
  return <Drawer title={record?.title || 'Record details'} eyebrow={module.label} onClose={close}>
    {loading && <Status label="Opening record" />}
    <Problem error={error} retry={refresh} />
    <Success message={saved && 'Record saved to the MDT.'} />
    {record && <>
      <div className="pd-toolbar">
        <span className="pd-caption">#{record.id} {record.updatedAt && '· ' + when(record.updatedAt)}</span>
        {edit && <button type="button" className="pd-btn" onClick={() => setEditing(true)}><Pencil size={16} />Edit record</button>}
      </div>
      {record.subtitle && <p className="pd-caption">{record.subtitle}</p>}
      {record.status && <span className="pd-tag">{record.status}</span>}
      <dl className="pd-details">
        {record.details.map((detail, i) => <div key={i}>
          <dt>{detail.label}</dt><dd>{detail.value || '—'}</dd>
        </div>)}
      </dl>
    </>}
  </Drawer>;
}

function Editor({ module, record, endpoint, close, cancel, saved, reload }) {
  const fields = record ? module.editFields : module.createFields;
  const { submit, error, pending } = useCommand();
  const [values, setValues] = useState(() => Object.fromEntries(fields.map(f => [f.key, record?.values?.[f.key] ?? ''])));
  const [discarding, setDiscarding] = useState(false);
  const conflict = error?.status === 409 && record;
  const changed = fields.some(f => values[f.key] !== (record?.values?.[f.key] ?? ''));
  function save(event) {
    event.preventDefault();
    submit(endpoint, record ? { values, version: record.version } : { values }, saved, record ? 'PATCH' : 'POST');
  }
  return <Drawer title={record ? 'Edit record' : 'New record'} eyebrow={module.label}
    onClose={() => changed ? setDiscarding(true) : close()} pending={pending}>
    <form onSubmit={save} className="pd-form" autoComplete="off">
      {fields.map(field => {
        const props = {
          value: values[field.key], required: field.required, disabled: pending,
          onChange: event => setValues({ ...values, [field.key]: event.target.value })
        };
        return <label key={field.key}>
          <span>{field.label}{field.required ? ' *' : ''}</span>
          {field.type === 'select' ? <select {...props}>
            <option value="">Choose {field.label.toLowerCase()}</option>
            {field.options.map(option => <option key={option} value={option}>{option}</option>)}
          </select> : field.type === 'textarea' ? <textarea rows={5} maxLength={field.maxLength} {...props} /> :
            <input type="text" maxLength={field.maxLength} {...props} />}
        </label>;
      })}
      <Problem error={error} write />
      {conflict && <button type="button" className="pd-link" onClick={reload}>Discard changes and load the latest record</button>}
      {discarding ? <div className="pd-actions">
        <button type="button" className="pd-secondary" onClick={() => setDiscarding(false)}>Keep editing</button>
        <button type="button" className="pd-danger" onClick={cancel}>Discard changes</button>
      </div> : <div className="pd-actions">
        <button className="pd-btn" type="submit" disabled={pending || !!conflict || !changed}>
          {pending ? 'Saving…' : 'Save to MDT'}<Send size={15} />
        </button>
        <button type="button" className="pd-link" onClick={() => changed ? setDiscarding(true) : cancel()} disabled={pending}>Cancel</button>
      </div>}
    </form>
  </Drawer>;
}
