import { useState } from 'react';
import {
  ArrowRight, BookOpen, Car, ChevronRight, Download, FileClock,
  GraduationCap, Layers, Network, Pencil, Search, Shirt, Users
} from 'lucide-react';
import { useCommand, useRequest, useResource } from './api';
import { localDate } from './rosterModel';
import { Drawer, Empty, Problem, Refresh, SearchBox, Status, Success } from './shared';
import './records.css';

const pages = [
  ['roster', 'Officers', Users],
  ['Training Sheet', 'Training', GraduationCap],
  ['FTD', 'FTD', BookOpen],
  ['HEATMPUASD', 'Special units', Layers],
  ['Chain of Command', 'Command', Network],
  ['VEHICLE AUTHORIZATION', 'Vehicles', Car],
  ['FIRE  RESIGN  REINSTATE', 'Service history', FileClock],
  ['Uniform', 'Uniforms', Shirt]
];

const statusOptions = ['Active', 'Leave', 'Suspended'];
const access = ['Authorized', 'Not Authorized', 'Licence Required', 'Ride Along'];
const names = columns => Object.keys(columns);
const columns = (source, keys) => Object.fromEntries([...keys].map(k => [k, source[k] || k]));
const text = v => String(v ?? '').trim();
const byNumber = (tab, n) => tab.rows.find(row => row.n === n)?.values || {};
const isChecked = value => text(value) === '1';
const badge = s => s.officer?.badge;
const template = {
  SASP: { status: 'E', name: 'C', badge: 'I', units: {} },
  LSPD: { status: 'J', name: 'F', badge: 'H', units: { K: 'HR', L: 'FTD', M: 'MPU', N: 'ASD', O: 'HEAT' } },
  BCSO: { status: 'J', name: 'F', badge: 'H', units: { K: 'FTD', L: 'MPU', M: 'ASD', N: 'HEAT' } }
};

// Each group describes one physical range. The three special unit lists use
// different columns on overlapping rows. Save only edited cells in that group.
function sections(tab) {
  const header = n => byNumber(tab, n);
  const group = (title, start, end, fields, key, flags = '', omit = []) => ({
    title, fields, key, flags: [...flags],
    rows: tab.rows.filter(r => r.n >= start && r.n <= end && !omit.includes(r.n))
  });
  switch (tab.name) {
    case 'Training Sheet':
      return [group('Academy training', 6, Infinity, {
        B: 'Rank', C: 'Name', D: 'Callsign', E: 'Status', G: 'Training officer', ...header(3)
      }, 'C', 'IJKLMNOPQRT')];
    case 'FTD':
      return [
        group('Training officers', 3, 12, header(2), 'F', 'KMNO'),
        group('Solo cadets', 15, 26, header(14), 'F'),
        group('Cadets', 29, 58, header(28), 'F'),
        group('Division notes', 60, 62, { G: 'Note' }, 'G')
      ];
    case 'HEATMPUASD': {
      const unit = row => ({ B: 'Callsign', C: 'Name', D: 'Rank', E: 'Department',
        ...columns(header(row), 'GHI'), K: 'Unit strikes', M: 'Discord ID' });
      return [
        group('HEAT', 5, 21, unit(3), 'C', 'GHI', [6, 9]),
        group('MPU', 29, 45, unit(27), 'C', 'GHI', [30, 33]),
        group('ASD', 12, 35, { R: 'Callsign', S: 'Name', T: 'Rank', U: 'Department',
          W: header(10).W || 'Flight licence', Y: 'Unit strikes', AA: 'Discord ID' }, 'S', 'W', [13, 16])
      ];
    }
    case 'Chain of Command':
      return [group('Chain of command', 8, Infinity, { F: 'Position', I: 'Additional designation' }, 'F')];
    case 'VEHICLE AUTHORIZATION': {
      const fields = { ...header(2), B: 'Vehicle' };
      return [
        group('Patrol vehicles', 5, 12, fields, 'B'),
        group('Special licences', 14, 17, fields, 'B')
      ];
    }
    case 'FIRE  RESIGN  REINSTATE':
      return [group('Dismissals, resignations and reinstatements', 4, Infinity, header(3), 'B')];
    case 'Uniform':
      return [group('Uniform allotment', 4, Infinity, { ...header(2), B: 'Item' }, 'B')];
    default:
      return [];
  }
}

function details(tab, section, row) {
  const { n, values: v } = row;
  const flags = section.flags.filter(k => isChecked(v[k]));
  const progress = flags.length + ' / ' + section.flags.length;
  const named = flags.map(k => section.fields[k]).join(' · ');
  switch (tab.name) {
    case 'Training Sheet':
      return [v.B, v.D, v.G && v.G !== '-' && 'FTO ' + v.G, progress + ' completed'];
    case 'FTD':
      return n >= 60 ? [] : [v.C, v.D, n < 13 ? named : v.K, n >= 15 && v.N];
    case 'HEATMPUASD':
      return [v[section.key === 'S' ? 'R' : 'B'], v[section.key === 'S' ? 'U' : 'E'],
        v[section.key === 'S' ? 'T' : 'D'], named];
    case 'Chain of Command': return [v.I];
    case 'FIRE  RESIGN  REINSTATE':
      return [v.C && '#' + v.C, v.G, v.B && v.F, v.J && 'Reinstated ' + v.J];
    default:
      return [];
  }
}

function Flag({ label, checked, onChange }) {
  return <label className="pd-rec-flag" data-checked={checked}>
    <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked ? '1' : '0')} />
    <span>{label}</span>
  </label>;
}

function Editor({ entry, version, close, success, reload }) {
  const { tab, row, section, slot, readOnly } = entry;
  const { fields, flags } = section;
  const [draft, setDraft] = useState(row.values);
  const { submit, pending, error } = useCommand();
  const title = slot?.officer?.icName || row.values[section.key] || 'Entry ' + row.n;
  const changes = Object.fromEntries(names(fields).filter(k =>
    text(draft[k]) !== text(row.values[k])).map(k => [k, text(draft[k])]));
  const changed = names(changes).length;
  const stale = error?.status === 409;
  const update = (key, value) => setDraft(old => ({ ...old, [key]: value }));
  function save(event) {
    event.preventDefault();
    if (!readOnly && changed && !stale) submit('/records', {
      version, tab: tab.name, row: row.n, values: changes
    }, success);
  }
  function field(k) {
    const options = slot ? statusOptions :
      tab.name === 'VEHICLE AUTHORIZATION' && k !== 'B' ? access : null;
    const value = draft[k] ?? '';
    const longText = ['Reason', 'Note'].includes(fields[k]);
    return <label key={k} className={longText ? 'pd-rec-wide' : ''}>
      {fields[k]}
      {options ? <select required={!!slot} value={value} onChange={e => update(k, e.target.value)}>
        {(!slot || !value) && <option value="">Unspecified</option>}
        {value && !options.includes(value) && <option value={value}>{value}</option>}
        {options.map(name => <option key={name}>{name}</option>)}
      </select> : longText
        ? <textarea value={value} rows={4} maxLength={500} onChange={e => update(k, e.target.value)} />
        : <input type="text" maxLength={500} value={value} onChange={e => update(k, e.target.value)} />}
    </label>;
  }
  return <Drawer title={title} eyebrow={section.title + ' · ' + row.n} onClose={close} pending={pending}>
    {readOnly ? <>
      <p className="pd-caption">Management records this dismissal automatically.</p>
      <dl className="pd-details">{names(fields).map(k => <div key={k}>
        <dt>{fields[k]}</dt><dd>{row.values[k] || '—'}</dd>
      </div>)}</dl>
    </> : <form className="pd-form" autoComplete="off" onSubmit={save}>
      {slot && <p className="pd-caption">{slot.department} · {slot.rank} · Callsign {slot.callsign} · Badge #{badge(slot)}</p>}
      <div className="pd-rec-fields">{names(fields).filter(k => !flags.includes(k)).map(field)}</div>
      {!!flags.length && <fieldset className="pd-rec-flags">
        <legend>{tab.name === 'Training Sheet' ? 'Completed training' : 'Unit assignments'}</legend>
        {flags.map(k => <Flag key={k} label={fields[k]} checked={isChecked(draft[k])} onChange={v => update(k, v)} />)}
      </fieldset>}
      {slot && <p className="pd-caption">Choose Edit officer on the roster to review identity, rank and callsign.</p>}
      <Problem error={error} write retry={stale ? reload : undefined} action="Reload records" />
      <div className="pd-actions">
        <button className="pd-btn" type="submit" disabled={!changed || pending || stale}>
          {pending ? 'Saving…' : 'Save changes'} <ArrowRight size={16} />
        </button>
        <button className="pd-link" type="button" disabled={pending} onClick={close}>Cancel</button>
      </div>
    </form>}
  </Drawer>;
}

function Matrix({ tab, section, rows, select }) {
  const vehicles = tab.name === 'VEHICLE AUTHORIZATION';
  return <div className="pd-rec-matrix" tabIndex={0} role="region" aria-label={section.title}>
    <table>
      <thead><tr>{Object.entries(section.fields).map(([k, label]) => <th key={k} scope="col">{label}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.n}>
        <th scope="row"><button type="button" onClick={() => select({ tab, section, row })}>
          <Pencil size={13} />{row.values.B || 'Row ' + row.n}
        </button></th>
        {names(section.fields).filter(k => k !== 'B').map(k => <td key={k}
          data-access={vehicles ? row.values[k] : undefined}>{row.values[k] || '—'}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

function List({ tab, select }) {
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState(0);
  if (!tab) return null;
  const groups = sections(tab);
  const current = groups[group];
  const { fields, key, flags } = current;
  const matrix = ['VEHICLE AUTHORIZATION', 'Uniform'].includes(tab.name);
  const command = tab.name === 'Chain of Command';
  const visible = current.rows.filter(row => [String(row.n), ...names(fields).map(k => row.values[k])]
    .join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    {groups.length > 1 && <div className="pd-departments">
      {groups.map((s, i) => <button type="button" key={s.title} aria-pressed={group === i}
        onClick={() => { setGroup(i); setQuery(''); }}><strong>{s.title}</strong><span>{s.rows.length}</span></button>)}
    </div>}
    <div className="pd-toolbar">
      <h3>{current.title}</h3>
      <SearchBox value={query} onChange={setQuery} label="Search records or row number" />
    </div>
    {!visible.length ? <Empty icon={Search} title={query ? 'No matching records' : 'No records imported'}>
      {query && <button type="button" className="pd-link" onClick={() => setQuery('')}>Clear search</button>}
    </Empty> : matrix ? <>
      <p className="pd-caption">Select the first column to edit a row. Scroll across to see every rank.</p>
      <Matrix tab={tab} section={current} rows={visible} select={select} />
    </> : <ol className={'pd-results pd-rec-list' + (command ? ' pd-rec-chain' : '')}>
      {visible.map(row => {
        const readOnly = tab.name === 'FIRE  RESIGN  REINSTATE' && /^\d{17,20}$/.test(row.values.H || '');
        const summary = details(tab, current, row).filter(Boolean).join(' · ');
        const showName = row.values[key] || (key === 'B' ? 'Open record' : 'Unassigned');
        const selection = command && row.n !== 31 ? { ...current, fields: { F: fields.F } } : current;
        return <li key={row.n}><button type="button" onClick={() => select({ tab, row, section: selection, readOnly })}>
          <span className="pd-rec-number">{command ? current.rows.indexOf(row) + 1 : row.n}</span>
          <div><strong>{showName}</strong>{summary && <small>{summary}</small>}</div>
          {tab.name === 'Training Sheet' && <progress aria-label="Completed modules" max={flags.length}
            value={flags.filter(k => isChecked(row.values[k])).length} />}
          <span className="pd-link">{readOnly ? 'View' : 'Edit'} <ChevronRight size={15} /></span>
        </button></li>;
      })}
    </ol>}
  </>;
}

function Backup({ close }) {
  const request = useRequest();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  async function download() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const data = await request('/records');
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'LSReborn-PD-' + (data.websiteOnly ? 'test-' : '') + 'roster-v' + data.version + '.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      close();
    } catch (err) { setError(err); } finally { setPending(false); }
  }
  return <Drawer title="Export department records" eyebrow="Private backup" pending={pending} onClose={close}>
    <p>Download all roster sections as JSON. This file includes officer identities, training records and dismissal history. Store it privately and share it only with authorized managers.</p>
    <Problem error={error} />
    <div className="pd-actions">
      <button className="pd-btn" type="button" onClick={download} disabled={pending}>
        <Download size={16} />{pending ? 'Preparing…' : 'Download JSON'}
      </button>
      <button className="pd-link" type="button" disabled={pending} onClick={close}>Cancel</button>
    </div>
  </Drawer>;
}

function PositionEditor({ data, slot, close, success, reload }) {
  const tab = data.tabs.find(t => t.name === slot.department);
  const map = template[slot.department];
  const row = tab?.rows.find(r => r.n === slot.row);
  if (!row || !map || row.values[map.name] !== slot.officer.icName || Number(row.values[map.badge]) !== Number(badge(slot))) {
    return <Drawer title="Assignment changed" eyebrow={slot.department} onClose={close}>
      <p>The position changed while you were reviewing it. Reload the roster before editing.</p>
      <button type="button" className="pd-link" onClick={reload}>Reload roster</button>
    </Drawer>;
  }
  const fields = { [map.status]: 'Service status', ...map.units };
  const section = { fields, flags: names(map.units), title: slot.department, key: map.name };
  return <Editor entry={{ tab, row, slot, section }} version={data.version} close={close} success={success} reload={reload} />;
}

export default function Records({ children, refreshRoster }) {
  const [active, setActive] = useState('roster');
  const [entry, setEntry] = useState(null);
  const [officer, setOfficer] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [message, setMessage] = useState('');
  const roster = active === 'roster';
  const { data, loading, error, refresh } = useResource(roster && !officer ? null : '/records');
  const tab = data?.tabs.find(t => t.name === active);
  function close() { setOfficer(null); setEntry(null); }
  function reload() {
    close();
    if (roster) refreshRoster();
    else refresh();
  }
  function success(result) {
    if (roster) {
      close();
      refreshRoster(result);
      return;
    }
    setMessage(result.message || 'Record saved.');
    reload();
  }
  return <>
    <nav className="pd-rec-nav" aria-label="Department records">
      {pages.map(([id, label, Icon]) => <button type="button" key={id} aria-pressed={active === id}
        onClick={() => { setActive(id); setMessage(''); close(); }}>
        <Icon size={17} />{label}
      </button>)}
      <button type="button" className="pd-rec-export" onClick={() => setExporting(true)}>
        <Download size={16} />Export
      </button>
    </nav>
    <Success message={message} />
    {roster && children(slot => { setMessage(''); refresh(); setOfficer(slot); })}
    {!roster && <>
      <div className="pd-toolbar pd-rec-meta">
        <span className="pd-caption">{data && <>Version {data.version}
          {data.backup?.enabled && <span className={data.backup.failed ? 'pd-warning' : ''}>
            {' · '}{data.backup.failed ? 'Google backup failed' :
              data.backup.last ? 'Backed up ' + localDate(data.backup.last) : 'First backup pending'}
          </span>}
        </>}</span>
        <Refresh busy={loading} onClick={refresh} label="Refresh department records" />
      </div>
      {loading && <Status label="Loading department records" />}
      <Problem error={error} retry={refresh} />
      <List tab={tab} key={active} select={setEntry} />
      {data && !tab && <Empty icon={Layers} title="This section has not been imported" />}
    </>}
    {officer && (data ? <PositionEditor data={data} slot={officer} success={success} close={close} reload={reload} /> :
      <Drawer title={officer.officer.icName} eyebrow="Assignment" onClose={close}>
        {loading && <Status label="Checking assignment" />}
        <Problem error={error} retry={refresh} />
      </Drawer>)}
    {entry && data && <Editor entry={entry} version={data.version} close={close} success={success} reload={reload} />}
    {exporting && <Backup close={() => setExporting(false)} />}
  </>;
}
