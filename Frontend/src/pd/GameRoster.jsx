import { useState } from 'react';
import { Archive, FilterX, Search, Shield, Users } from 'lucide-react';
import { departmentName, gamePositionState, unique } from './rosterModel';
import { Empty, Filter, SearchBox } from './shared';
import './records.css';

const sources = [
  ['positions', 'FiveM positions', Shield],
  ['characters', 'Police characters', Users],
  ['website', 'Website records', Archive]
];
const states = ['Filled', 'Reserved', 'Vacant'];
const defaults = { department: '', rank: '', state: '', job: '', query: '' };
const badge = value => value ? '#' + value.replace(/^#/, '') : '—';

export function RosterSources({ source, data, onChange }) {
  return <nav className="pd-rec-nav pd-roster-sources" aria-label="Roster source">
    {sources.map(([key, label, Icon]) => <button type="button" key={key} aria-pressed={source === key}
      onClick={() => onChange(key)}>
      <Icon size={17} aria-hidden />{label}
      {data?.[key] && <span>{data[key].length}</span>}
    </button>)}
    {data && <div className="pd-caption">Read-only · Updated <time dateTime={data.updatedAt}>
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

export default function GameRoster({ source, data }) {
  const [filters, setFilters] = useState(defaults);
  const update = changes => setFilters(previous => ({ ...previous, ...changes }));
  const positions = source === 'positions';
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
        </>}
      </tr>)}</tbody>
    </table>}
  </>;
}
