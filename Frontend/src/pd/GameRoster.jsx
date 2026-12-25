import { useContext, useState } from 'react';
import { Archive, FilterX, Search, Shield, Users } from 'lucide-react';
import { PDContext, useCommand } from './api';
import { departmentName, gamePositionState, unique } from './rosterModel';
import { Drawer, Empty, Filter, Problem, SearchBox } from './shared';
import './records.css';

const sources = [
  ['positions', 'FiveM positions', Shield],
  ['characters', 'Police characters', Users],
  ['website', 'Website records', Archive]
];
const states = ['Filled', 'Reserved', 'Vacant'];
const defaults = { department: '', rank: '', state: '', job: '', query: '' };
const badge = value => value ? '#' + value.replace(/^#/, '') : '—';
const plainLabel = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ./-]*$/u;

export function RosterSources({ source, data, onChange }) {
  return <nav className="pd-rec-nav pd-roster-sources" aria-label="Roster source">
    {sources.map(([key, label, Icon]) => <button type="button" key={key} aria-pressed={source === key}
      onClick={() => onChange(key)}>
      <Icon size={17} aria-hidden />{label}
      {data?.[key] && <span>{data[key].length}</span>}
    </button>)}
    {data && <div className="pd-caption">{data.writable && source === 'positions' ? 'Read and write' : 'Read-only'} · Updated <time dateTime={data.updatedAt}>
      {new Date(data.updatedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short',
        hour: '2-digit', minute: '2-digit', second: '2-digit' })}
    </time></div>}
  </nav>;
}

function Positions({ rows, chosen, department, choose }) {
  return <>
    <div className="pd-departments">
      {['', ...unique(rows, 'department')].map(key => <button key={key} type="button"
        aria-pressed={key === department} title={key ? departmentName(key) : 'All departments'} onClick={() => choose(key)}>
        <strong>{key || 'All'}</strong>
        <span>{key ? rows.filter(row => row.department === key).length : rows.length}</span>
      </button>)}
    </div>
    <div className="pd-roster-summary">
      <h3>{department ? departmentName(department) : 'All departments'}</h3>
      <p className="pd-game-counts">{states.map(state => <span key={state}><b>{chosen.filter(row => row.state === state).length}</b> {state.toLowerCase()}</span>)}</p>
    </div>
    <p className="pd-caption">Vacant positions have no assigned officer on the FiveM roster. Police jobs are tracked separately under Police characters.</p>
  </>;
}

function PositionEditor({ row, close, saved, reload }) {
  const { visit } = useContext(PDContext);
  const { submit, pending, error } = useCommand();
  const [name, setName] = useState(row.icName);
  const [number, setNumber] = useState(row.badge);
  const [status, setStatus] = useState(row.icName ? row.status : 'Active');
  const [units, setUnits] = useState(row.units.join(', '));
  const [reason, setReason] = useState('');
  const [clearing, setClearing] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const stale = error?.status === 409;
  const entries = units.split(',').map(unit => unit.trim()).filter(Boolean);
  const invalidUnits = entries.length > 32 || entries.some(unit => unit.length > 32 || !plainLabel.test(unit)) ||
    JSON.stringify(entries).length > 512 || new Set(entries.map(unit => unit.toLowerCase())).size !== entries.length;
  const invalidStatus = status.trim() && !plainLabel.test(status.trim());
  const invalidBadge = !row.badge && (!/^[1-9]\d{3,7}$/.test(number) || Number(number) < 1015);
  const invalidReason = /[<>\p{C}]/u.test(reason);
  const changes = clearing ? { icName: '', badge: '', status: '', units: [] } : {
    icName: row.managed ? row.icName : name.trim(),
    badge: row.managed || row.badge ? row.badge : number.trim(),
    status: status.trim(), units: entries
  };
  const changed = changes.icName !== row.icName || changes.badge !== row.badge ||
    changes.status !== row.status || JSON.stringify(changes.units) !== JSON.stringify(row.units);
  const blocked = stale || pending || !changed || invalidReason || reason.trim().length < 3 ||
    (clearing ? !confirmed || row.managed : invalidUnits || invalidStatus || !changes.icName || invalidBadge);
  function save(event) {
    event.preventDefault();
    if (!blocked) submit('/game-roster/' + row.id, { revision: row.revision, ...changes, reason: reason.trim() }, saved);
  }
  return <Drawer title={clearing ? 'Clear position' : row.icName ? 'Edit FiveM position' : 'Assign officer'}
    eyebrow={[row.department, row.rank, row.callsign].filter(Boolean).join(' · ')} onClose={close} pending={pending}>
    <form className="pd-form" onSubmit={save} autoComplete="off">
      {clearing ? <>
        <p className="pd-warning">This removes the name, badge, status and units from this FiveM position. The character’s job stays unchanged.</p>
        <label className="pd-repair"><input type="checkbox" checked={confirmed} required
          onChange={e => setConfirmed(e.target.checked)} />Clear the assignment and details for callsign {row.callsign}{row.icName && ' · ' + row.icName}</label>
      </> : <>
        {row.managed ? <div>
          <p className="pd-caption">This officer is linked to a website record. Use Management for identity changes, transfers and dismissals.</p>
          <button type="button" className="pd-link" disabled={pending} onClick={() => visit('management?officers=1')}>Open officer records</button>
        </div> : !row.icName && <div>
          <p className="pd-caption">For a new recruit, record the interview result in Management to allocate a permanent badge. Use this form to add an existing officer.</p>
          <button type="button" className="pd-link" disabled={pending} onClick={() => visit('management')}>Open interviews</button>
        </div>}
        <div className="pd-pair">
          <label>IC name<input required maxLength={72} readOnly={row.managed} disabled={pending} value={name}
            onChange={e => setName(e.target.value)} /></label>
          <label>Permanent badge<input required type="text" inputMode="numeric" readOnly={row.managed || !!row.badge}
            pattern="[1-9][0-9]{3,7}" maxLength={8} disabled={pending} value={number} onChange={e => setNumber(e.target.value)} /></label>
        </div>
        {!row.badge && !row.managed && <small>Use a badge number from 1015 to 99999999.</small>}
        <label>Service status<input maxLength={12} value={status} placeholder="Active" disabled={pending} onChange={e => setStatus(e.target.value)} /></label>
        {invalidStatus && <p className="pd-warning">Start the status with a letter or number. Use plain text up to 12 characters.</p>}
        <label>Units<input value={units} disabled={pending} placeholder="Separate units with commas" onChange={e => setUnits(e.target.value)} />
          <small>Separate unit names with commas. Each name can contain up to 32 characters.</small>
        </label>
        {invalidUnits && <p className="pd-warning">Use up to 32 unique units. Shorten the list or remove special characters.</p>}
      </>}
      <label>Reason for change<textarea rows={3} required minLength={3} maxLength={500} disabled={pending}
        value={reason} onChange={e => setReason(e.target.value)} /></label>
      {invalidReason && <p className="pd-warning">Use a single line without angle brackets or control characters.</p>}
      {!clearing && <p className="pd-caption">This updates the FiveM roster. Character jobs stay unchanged.</p>}
      <Problem error={error} write retry={stale ? reload : undefined} action="Reload roster" />
      <div className="pd-actions">
        <button type="submit" className={clearing ? 'pd-danger' : 'pd-btn'} disabled={blocked}>
          {pending ? 'Saving…' : clearing ? 'Confirm removal' : 'Save to FiveM'}
        </button>
        <button type="button" className="pd-link" disabled={pending} onClick={() => {
          if (!clearing) return close();
          setClearing(false);
          setConfirmed(false);
        }}>{clearing ? 'Back to form' : 'Cancel'}</button>
        {!row.managed && !clearing && (row.icName || row.badge || row.status || !!row.units.length) && <button type="button" className="pd-link"
          disabled={pending || stale} onClick={() => setClearing(true)}>Clear position</button>}
      </div>
    </form>
  </Drawer>;
}

export default function GameRoster({ source, data, success }) {
  const [filters, setFilters] = useState(defaults);
  const [selected, select] = useState(null);
  const update = changes => setFilters(previous => ({ ...previous, ...changes }));
  const positions = source === 'positions';
  const writable = positions && data.writable === true;
  const rows = positions ? data.positions.map(row => ({ ...row, state: gamePositionState(row) })) : data.characters;
  const chosen = rows.filter(row => !filters.department || row.department === filters.department);
  const query = filters.query.trim().toLowerCase();
  const visible = chosen.filter(row => {
    if (filters.rank && filters.rank !== row.rank) return false;
    if (positions ? filters.state && filters.state !== row.state : filters.job && filters.job !== row.job) return false;
    return !query || [row.callsign, row.icName, row.rank, row.badge && badge(row.badge), row.department, row.state,
      row.status, ...(row.units || []), row.job].some(value => value?.toLowerCase().includes(query));
  });
  const reset = () => setFilters(defaults);
  if (!rows.length) return <Empty icon={Users} title={positions ? 'No FiveM roster positions' : 'No characters with police jobs'} />;
  return <>
    {positions ? <Positions rows={rows} chosen={chosen} department={filters.department} choose={department => update({ department, rank: '' })} /> : <>
      <h3>Characters with police jobs</h3>
      <p className="pd-caption">These are saved character jobs. They do not indicate a roster assignment, online presence or duty status.</p>
    </>}
    <div className="pd-filters">
      <SearchBox label={positions ? 'Search name, callsign, badge or unit' : 'Search name, callsign, badge or job'}
        value={filters.query} onChange={query => update({ query })} />
      <Filter label="Rank" value={filters.rank} onChange={rank => update({ rank })}>
        <option value="">All ranks</option>
        {unique(chosen, 'rank').map(rank => <option key={rank}>{rank}</option>)}
      </Filter>
      {positions ? <Filter label="Position" value={filters.state} onChange={state => update({ state })}>
        <option value="">All positions</option>
        {states.map(state => <option key={state}>{state}</option>)}
      </Filter> : <Filter label="Job" value={filters.job} onChange={job => update({ job })}>
        <option value="">All jobs</option>
        {unique(chosen, 'job').map(job => <option key={job}>{job}</option>)}
      </Filter>}
      <button type="button" className="pd-refresh" aria-label="Reset filters" title="Reset filters" onClick={reset}>
        <FilterX size={17} />
      </button>
    </div>
    <p className="pd-caption" role="status">Showing {visible.length} of {chosen.length} {source}</p>
    {!visible.length ? <Empty icon={Search} title={'No ' + source + ' match these filters'}>
      <button type="button" className="pd-link" onClick={reset}>Clear filters</button>
    </Empty> : <table className="pd-table" aria-label={positions ? 'FiveM roster positions' : 'Police characters'}>
      <thead><tr>
        <th>Callsign</th><th>{positions ? 'Officer' : 'Character'}</th><th>{positions ? 'Department' : 'Job'}</th>
        <th>Rank</th><th>Badge</th>{positions && <><th>Units</th><th>Position</th></>}
        {writable && <th aria-label="Actions" />}
      </tr></thead>
      <tbody>{visible.map((row, index) => <tr key={positions ? row.id : index} data-state={row.state}>
        <td data-title="Callsign"><b>{row.callsign || '—'}</b></td>
        <td data-title={positions ? 'Officer' : 'Character'}>{row.icName || '—'}</td>
        <td data-title={positions ? 'Department' : 'Job'}>{(positions ? row.department : row.job) || '—'}</td>
        <td data-title="Rank">{row.rank || '—'}</td>
        <td data-title="Badge">{badge(row.badge)}</td>
        {positions && <>
          <td data-title="Units">{row.units.join(' · ') || '—'}</td>
          <td data-title="Position"><div><span className="pd-state">{row.state}</span>
            {row.status && row.status.toLowerCase() !== row.state.toLowerCase() && <small>{row.status}</small>}
          </div></td>
          {writable && <td><button type="button" className="pd-link" disabled={!Number.isInteger(row.revision)}
            aria-label={'Edit FiveM position ' + row.callsign} onClick={() => select(row)}>
            {row.managed ? 'Status & units' : row.icName ? 'Edit officer' : 'Assign officer'}
          </button></td>}
        </>}
      </tr>)}</tbody>
    </table>}
    {writable && selected && <PositionEditor row={selected} close={() => select(null)}
      saved={success} reload={() => success(null)} />}
  </>;
}
