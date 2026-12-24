import { useContext, useState } from 'react';
import { ArrowRight, Check, ChevronRight, CircleAlert, FilterX, Search, UserRound } from 'lucide-react';
import { PDContext, useResource } from './api';
import { canLink, canManage, departmentName, filterSlots, slotKey, unique } from './rosterModel';
import { Empty, Filter, Problem, Refresh, SearchBox, Status } from './shared';

const serviceNames = { sheet: 'Google Sheets', game: 'FiveM', discord: 'Discord' };
const states = { available: 'Available', occupied: 'Occupied', pending: 'Pending', reserved: 'Reserved' };

export function Connections({ sync }) {
  return <div className="pd-connections">
    <div>
      <span className="pd-eyebrow">Integrations</span>
      {Object.entries(serviceNames).map(([key, name]) => <span key={key} data-ready={!!sync[key]}>
        {sync[key] ? <Check size={14} /> : <CircleAlert size={14} />}{name}
        <small>{sync[key] ? 'Configured' : 'Not configured'}</small>
      </span>)}
    </div>
    {!sync.rosterReady && <p role="status">The roster needs to be connected and verified before you can make personnel changes.</p>}
    {!!sync.pending && <p role="status">{sync.pending} pending updates. Check activity in Management before repeating a change.</p>}
  </div>;
}

const defaults = { department: '', rank: '', state: '', query: '' };

function Positions({ slots, sync }) {
  const { visit, actorId } = useContext(PDContext);
  const [filters, setFilters] = useState(defaults);
  const chosen = slots.filter(slot => !filters.department || slot.department === filters.department);
  const visible = filterSlots(slots, filters);
  const ranks = unique(chosen, 'rank');
  const open = chosen.filter(slot => slot.state === 'available').length;
  const assigned = chosen.filter(slot => slot.officer).length;
  return <>
    <div className="pd-departments">
      {['', ...unique(slots, 'department')].map(department => {
        const name = department ? departmentName(department) : 'All departments';
        const count = department ? slots.filter(s => s.department === department).length : slots.length;
        return <button key={department} type="button" aria-pressed={department === filters.department}
          title={name} onClick={() => setFilters({ ...filters, department, rank: '' })}>
          <strong>{department || 'All'}</strong><span>{count}</span>
        </button>;
      })}
    </div>
    <div className="pd-roster-summary">
      <h3>{filters.department ? departmentName(filters.department) : 'All departments'}</h3>
      <p><b>{assigned}</b> assigned <b>{open}</b> available <b>{chosen.length}</b> positions</p>
    </div>
    <div className="pd-filters">
      <SearchBox value={filters.query} onChange={query => setFilters({ ...filters, query })} label="Search name, badge, callsign or ID" />
      <Filter label="Rank" value={filters.rank} onChange={rank => setFilters({ ...filters, rank })}>
        <option value="">All ranks</option>
        {ranks.map(rank => <option key={rank} value={rank}>{rank} ({chosen.filter(s => s.rank === rank).length})</option>)}
      </Filter>
      <Filter label="Position" value={filters.state} onChange={state => setFilters({ ...filters, state })}>
        <option value="">All positions</option>
        {Object.entries(states).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </Filter>
      <button type="button" className="pd-refresh" aria-label="Reset filters" title="Reset filters" onClick={() => setFilters(defaults)}>
        <FilterX size={17} />
      </button>
    </div>
    <p className="pd-caption" role="status">Showing {visible.length} of {chosen.length} positions</p>
    {!visible.length ? <Empty icon={Search} title="No positions match these filters">
      <button className="pd-link" onClick={() => setFilters(defaults)}>Clear filters</button>
    </Empty> : <table className="pd-table">
      <thead><tr>
        <th>Callsign</th><th>Officer</th><th>Rank</th><th>Badge</th><th>Strikes</th><th>Status</th><th aria-label="Actions" />
      </tr></thead>
      <tbody>
        {visible.map(slot => {
          const person = slot.officer;
          const manage = canManage(slot);
          const link = canLink(slot);
          const status = states[slot.state] || slot.state;
          return <tr key={slotKey(slot)} data-state={slot.state}>
            <td data-title="Callsign"><b>{slot.callsign || '—'}</b></td>
            <td data-title="Officer">{person?.icName || '—'}</td>
            <td data-title="Rank">{slot.rank}<small>{slot.department}</small></td>
            <td data-title="Badge">{person?.badge ? '#' + person.badge : '—'}</td>
            <td data-title="Strikes">{person ? <span className="pd-strikes" data-level={person.strikes}>{person.strikes}/3</span> : '—'}</td>
            <td data-title="Status"><span className="pd-state">{status}</span></td>
            <td>{person?.discordId === actorId ? <small>Your record</small> : (manage || link) && <button type="button" className="pd-link" disabled={!sync.rosterReady}
              aria-label={(link ? 'Link ' : 'Manage ') + person.icName} onClick={() => visit('management?position=' + encodeURIComponent(slotKey(slot)))}>
              {link ? 'Link' : 'Manage'} <ChevronRight size={15} />
            </button>}</td>
          </tr>;
        })}
      </tbody>
    </table>}
  </>;
}

export default function Roster() {
  const { data, loading, error, refresh } = useResource('/state');
  const { visit } = useContext(PDContext);
  return <>
    <div className="pd-title">
      <h2>Department roster</h2>
      <button type="button" className="pd-link" onClick={() => visit('management')}>Interviews <ArrowRight size={16} /></button>
      <Refresh busy={loading} onClick={refresh} label="Refresh roster" />
    </div>
    {loading && <Status label="Loading the roster" />}
    <Problem error={error} retry={refresh} />
    {data && <>
      <Connections sync={data.sync} />
      {data.slots.length ? <Positions slots={data.slots} sync={data.sync} /> :
        <Empty icon={UserRound} title="No positions available"><p>Connect the department roster to load ranks and callsigns.</p></Empty>}
    </>}
  </>;
}
