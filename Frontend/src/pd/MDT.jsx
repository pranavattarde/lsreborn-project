import { useContext, useState } from 'react';
import {
  ArrowRight, BookOpen, Car, ChevronLeft, ChevronRight, ClipboardList, FileSearch,
  FileText, Fingerprint, FolderOpen, Gavel, Megaphone, Pencil, Plus, RadioTower,
  Scale, ScanLine, Search, Send, Siren, Users, WifiOff, Archive, ArchiveRestore,
  Database, History, ChevronDown
} from 'lucide-react';
import { PDContext, useCommand, useResource } from './api';
import { Drawer, Empty, Problem, Refresh, SearchBox, Status, Success } from './shared';
import './mdt.css';

const icons = {
  reports: FileText, cases: FolderOpen, bolos: Siren, warrants: Gavel, citizens: Users,
  vehicles: Car, weapons: ScanLine, evidence: Fingerprint, charges: Scale, bulletins: Megaphone, sop: BookOpen
};
const date = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const timestamp = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata'
});
function when(value) {
  return value && !Number.isNaN(Date.parse(value)) ? date.format(new Date(value)) : '';
}

export default function MDT() {
  const { data, error, loading, refresh } = useResource('/mdt');
  const [current, setCurrent] = useState('');
  const { visit, workspace, access } = useContext(PDContext);
  // FiveM grants actions per module. An officer may file a report while
  // having no personnel or roster write permission.
  const writable = data?.writable === true && (access.canManage ||
    (workspace === 'live' && Number.isInteger(access.grade)));
  const active = data?.modules.find(m => m.key === current) || data?.modules[0];
  const local = data?.mode === 'website';
  if (data && local !== (workspace !== 'live')) return <p role="alert" className="pd-warning">
    The MDT connection changed. Reload the portal before continuing.
  </p>;
  return <>
    <div className="pd-title">
      <h2>Mobile Data Terminal</h2>
      {data && <span className="pd-label" data-muted={!data.configured}>
        <i />{local ? 'Website database' : !data.configured ? 'Not connected' : writable ? 'Read and write' : 'Read only'}
      </span>}
      <Refresh onClick={refresh} busy={loading} label={local ? 'Refresh website MDT' : 'Refresh FiveM connection'} />
    </div>
    {local && <p className="pd-mdt-note"><Database size={18} aria-hidden />
      PD managers share these MDT records on the website. MDT changes stay here and won’t be sent to FiveM or Discord.
    </p>}
    {['department-read', 'department-edit'].includes(data?.mode) && <p className="pd-mdt-note"><Database size={18} aria-hidden />
      {writable
        ? 'Changes save to the FiveM MDT under your department account. Only permitted reports are visible here.'
        : 'You can view permitted FiveM records here. Use the in-game MDT for changes.'}
    </p>}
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
      <Records key={active.key + (local ? '-web' : '-game')} module={active} writable={writable} local={local} />
    </div> : <Empty icon={ClipboardList} title="No MDT sections available" />)}
  </>;
}

function Records({ module, writable, local }) {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState(null);
  const [archived, setArchived] = useState(false);
  const path = '/mdt/' + encodeURIComponent(module.key);
  const params = new URLSearchParams({ q: query, page });
  if (archived) params.set('archived', '1');
  const { data, loading, error, refresh } = useResource(path + '?' + params);
  function filter(value) {
    setQuery(value.trim());
    setPage(1);
  }
  const create = writable && module.createFields?.length > 0;
  const edit = writable && module.editFields?.length > 0;
  return <div className="pd-records">
    <div className="pd-toolbar">
      <h3>{module.label}</h3>
      <div className="pd-actions">
        {local && <button type="button" className="pd-link" aria-pressed={archived} onClick={() => {
          setArchived(!archived); setPage(1);
        }}><Archive size={16} />{archived ? 'Current records' : 'Archive'}</button>}
        {create && !archived && <button type="button" className="pd-btn" onClick={() => setDialog({ mode: 'create' })}><Plus size={17} />New record</button>}
      </div>
    </div>
    {archived && <p className="pd-caption">Archived records · Open a record to restore it.</p>}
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
              {(item.subtitle || local) && <small>{local ? ['#' + item.id, item.subtitle].filter(Boolean).join(' · ') : item.subtitle}</small>}
            </div>
            {item.status && <span className="pd-tag">{item.status}</span>}
            {item.updatedAt && <time dateTime={item.updatedAt}>{when(item.updatedAt)}</time>}
            <ChevronRight size={18} aria-hidden />
          </button>
        </li>)}
      </ul> : <Empty icon={query ? Search : FileSearch} title={query ? 'No matching records' : archived ? 'Archive is empty' : 'No records to display'}>
        {local && !archived && !query && <p>Use New record to add your first entry in this section.</p>}
        {query && <button type="button" className="pd-link" onClick={() => { setSearch(''); filter(''); }}>Clear search</button>}
      </Empty>}
      {(page > 1 || data.hasMore) && <div className="pd-pagination">
        <button type="button" className="pd-link" disabled={page === 1} onClick={() => setPage(page - 1)}><ChevronLeft size={15} />Previous</button>
        <span>Page {page}</span>
        <button type="button" className="pd-link" disabled={!data.hasMore} onClick={() => setPage(page + 1)}>Next<ChevronRight size={15} /></button>
      </div>}
    </>}
    {dialog && <RecordDialog path={path} module={module} dialog={dialog} edit={edit} local={local}
      close={() => setDialog(null)} onSave={next => {
        if (dialog.mode === 'create') {
          setSearch(''); filter('');
        } else if (local && data?.items.length === 1 && next.archived !== archived && page > 1) setPage(page - 1);
        refresh();
      }} />}
  </div>;
}

function RecordDialog({ path, module, dialog, edit, close, onSave, local }) {
  const { workspace } = useContext(PDContext);
  const [saved, setSaved] = useState(null);
  const [id, setId] = useState(dialog.id);
  const [editing, setEditing] = useState(dialog.mode === 'create');
  const endpoint = id != null ? path + '/' + encodeURIComponent(id) : null;
  const { data, error, loading, refresh } = useResource(saved ? null : endpoint);
  const record = saved || data;
  const [logOpen, setLogOpen] = useState(false);
  const archiveCommand = useCommand();
  function update(next) {
    setId(next.id);
    setSaved(next);
    setEditing(false);
    setLogOpen(false);
    onSave(next);
  }
  function reload() {
    setSaved(null);
    setEditing(false);
    setLogOpen(false);
    refresh();
  }
  // Game records have no workspace tag. The two website databases use
  // independent record IDs, so checking the storage mode alone is insufficient.
  if (record && (record.workspace ?? 'live') !== workspace) {
    return <Drawer title="Workspace changed" eyebrow={module.label} onClose={close}>
      <p role="alert">Reload the portal before opening or editing this record.</p>
    </Drawer>;
  }
  if (editing) {
    return <Editor module={module} record={record} endpoint={endpoint || path}
      close={close} cancel={() => record ? setEditing(false) : close()}
      local={local} saved={update} reload={reload} />;
  }
  return <Drawer title={record?.title || 'Record details'} eyebrow={module.label} onClose={close} pending={archiveCommand.pending}>
    {loading && <Status label="Opening record" />}
    <Problem error={error} retry={refresh} />
    <Success message={saved && (local ? 'Saved to the website MDT.' : 'Record saved to the MDT.')} />
    {record && <>
      <div className="pd-toolbar">
        <span className="pd-caption">#{record.id} {record.updatedAt && '· ' + when(record.updatedAt)}{record.archived && ' · Archived'}</span>
        {edit && !record.archived && <button type="button" className="pd-btn" disabled={archiveCommand.pending}
          onClick={() => setEditing(true)}><Pencil size={16} />Edit record</button>}
      </div>
      {record.subtitle && <p className="pd-caption">{record.subtitle}</p>}
      {record.status && <span className="pd-tag">{record.status}</span>}
      <Fields items={record.details} />
      {local && <>
        <button type="button" className="pd-link" aria-expanded={logOpen} onClick={() => setLogOpen(open => !open)}>
          <History size={16} />{module.key === 'reports' ? 'Signed addenda and history' : 'Record history'} · {record.version}
        </button>
        {logOpen && <RevisionList endpoint={endpoint} />}
        {edit && <ArchiveRecord key={record.version} command={archiveCommand} record={record} endpoint={endpoint} reload={reload} save={update} />}
      </>}
    </>}
  </Drawer>;
}

function Fields({ items }) {
  return <dl className="pd-details">
    {items.map((detail, i) => <div key={i}>
      <dt>{detail.label}</dt><dd>{detail.value || '—'}</dd>
    </div>)}
  </dl>;
}

function RevisionList({ endpoint }) {
  const [page, setPage] = useState(1);
  const { data, loading, error, refresh } = useResource(endpoint + '/history?page=' + page);
  return <section className="pd-mdt-history" aria-label="Record history">
    {loading && <Status label="Opening history" />}
    <Problem error={error} retry={refresh} />
    {data && <>
      <ol>{data.items.map(entry => <li key={entry.revision}>
        <details open={entry.operation === 'addendum' || undefined}>
          <summary>
            <span><b>v{entry.revision} · {entry.operation}</b> · {entry.actor}
              <time dateTime={entry.at}>{timestamp.format(new Date(entry.at))} IST</time>
            </span>
            <ChevronDown size={16} aria-hidden />
          </summary>
          <p className="pd-caption">Discord ID {entry.actorId}</p>
          {!!entry.changes.length && <Fields items={entry.changes} />}
        </details>
      </li>)}</ol>
      {(page > 1 || data.hasMore) && <div className="pd-pagination">
        <button type="button" className="pd-link" disabled={page === 1} onClick={() => setPage(page - 1)}>Newer</button>
        <span>Page {page}</span>
        <button type="button" className="pd-link" disabled={!data.hasMore} onClick={() => setPage(page + 1)}>Older</button>
      </div>}
    </>}
  </section>;
}

function ArchiveRecord({ record, endpoint, save, reload, command }) {
  const { submit, pending, error } = command;
  const [confirm, setConfirm] = useState(false);
  const verb = record.archived ? 'Restore' : 'Archive';
  const Icon = record.archived ? ArchiveRestore : Archive;
  return <section className="pd-mdt-archive">
    <Problem error={error} write retry={error?.code === 'conflict' ? reload : undefined} action="Reload record" />
    {!confirm ? <button type="button" className="pd-link" onClick={() => setConfirm(true)}><Icon size={16} />{verb} record</button> : <>
      <p>{verb} this record for all PD managers? Its history will be kept.</p>
      <div className="pd-actions">
        <button type="button" className="pd-secondary" disabled={pending} onClick={() => submit(endpoint, {
          archived: !record.archived, version: record.version
        }, save, 'PATCH')}>{pending ? 'Saving…' : verb + ' record'}</button>
        <button type="button" className="pd-link" disabled={pending} onClick={() => setConfirm(false)}>Cancel</button>
      </div>
    </>}
  </section>;
}

function Editor({ module, record, endpoint, close, cancel, saved, reload, local }) {
  const { gameReader } = useContext(PDContext);
  const fields = record ? module.editFields : module.createFields;
  const { submit, error, pending } = useCommand();
  const [values, setValues] = useState(() => Object.fromEntries(fields.map(f => [f.key, record?.values?.[f.key] ?? ''])));
  const [discarding, setDiscarding] = useState(false);
  const conflict = (error?.code === 'conflict' || error?.status === 409) && record;
  const changed = fields.some(f => values[f.key] !== (record?.values?.[f.key] ?? ''));
  function save(event) {
    event.preventDefault();
    const body = record ? { values, version: record.version } : { values };
    submit(endpoint, body, saved, record ? 'PATCH' : 'POST');
  }
  return <Drawer title={record ? 'Edit record' : 'New record'} eyebrow={module.label}
    onClose={() => changed ? setDiscarding(true) : close()} pending={pending}>
    <form onSubmit={save} className="pd-form" autoComplete="off">
      {local && <p className="pd-caption">Use in-character details only. Keep real personal information out of the MDT.</p>}
      {gameReader && <p className="pd-caption">Saving updates the live FiveM MDT. Review the details before confirming.</p>}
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
            <input type={field.type === 'date' ? 'date' : 'text'} maxLength={field.maxLength}
              inputMode={field.type === 'number' ? 'numeric' : undefined} {...props} />}
          {local && ['report_id','reportId','case_id'].includes(field.key) &&
            <small>Use the number shown beside an existing {field.key === 'case_id' ? 'case' : 'report'}.</small>}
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
