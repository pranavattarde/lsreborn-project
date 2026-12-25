import { useContext, useState } from 'react';
import { ArrowRight, Check, ChevronRight, CircleAlert, FilterX, Search, UserRound } from 'lucide-react';
import { PDContext, useResource } from './api';
import { canLink, canManage, departmentName, filterSlots, isTeamPlaceholder, needsGameLink, slotKey, unique } from './rosterModel';
import { Empty, Filter, Problem, Refresh, SearchBox, Status, Success } from './shared';
import GameRoster, { RosterSources } from './GameRoster';
import Records from './Records';
import EditOfficer from './EditOfficer';

const serviceNames = { game: 'FiveM', discord: 'Discord', government: 'Government bot' };
const states = { available: 'Available', occupied: 'Occupied', pending: 'Pending', reserved: 'Reserved' };

export function Connections({ sync }) {
  const { gameReader } = useContext(PDContext);
  const native = sync.nativeRoster === true;
  if (sync.websiteOnly) return sync.rosterReady ? null :
    <p className="pd-warning" role="status">The department roster is awaiting its first import.</p>;
  return <div className="pd-connections">
    <div>
      <span className="pd-eyebrow">Integrations</span>
      {sync.backup && <span data-ready="true"><Check size={14} />Google backup <small>Enabled</small></span>}
      {native && <span data-ready={!!sync.bridge?.online}>
        {sync.bridge?.online ? <Check size={14} /> : <CircleAlert size={14} />}FiveM roster
        <small>{sync.bridge?.online ? 'Connected' : 'Offline'}</small>
      </span>}
      {Object.entries(serviceNames).filter(([key]) => key === 'game' ? !native : key !== 'government' || sync.government).map(([key, name]) => <span key={key} data-ready={!!sync[key]}>
        {sync[key] ? <Check size={14} /> : <CircleAlert size={14} />}{gameReader && key === 'game' ? 'FiveM writes' : name}
        <small>{sync[key] ? 'Configured' : key === 'game' ? (gameReader ? 'Off' : 'Sync off') : 'Not configured'}</small>
      </span>)}
    </div>
    {native && !sync.bridge?.online && <p role="status">Appointments are paused until the FiveM roster reconnects. You can still decline interviews.</p>}
    {!native && sync.bridge && !sync.bridge.online && <p role="status">{gameReader
      ? 'The FiveM write connection is unavailable. Website assignments are paused.'
      : sync.bridge.issue
      ? 'FiveM roster needs attention. Check the job, grade and callsign mappings on the server.'
      : sync.bridge.last ? 'FiveM is offline. These are the last saved records.' : 'Waiting for the first FiveM roster. Assignments are paused until it arrives.'}</p>}
    {sync.bridge?.online && sync.bridge.last && <p role="status">{native ? 'Last FiveM roster update' : gameReader ? 'Last FiveM write connection check' : 'Last FiveM update'} · {new Date(sync.bridge.last).toLocaleString()}</p>}
    {!native && !sync.rosterReady && <p role="status">Import the department roster to enable personnel changes.</p>}
    {!!sync.pending && <p role="status">{sync.pending} pending updates. Check activity in Management before repeating a change.</p>}
  </div>;
}

const defaults = { department: '', rank: '', state: '', query: '' };

function Positions({ slots, sync, edit, nextBadge, editOfficer, filters, setFilters }) {
  const { visit, actorId, gameReader } = useContext(PDContext);
  const chosen = slots.filter(slot => !filters.department || slot.department === filters.department);
  const visible = filterSlots(slots, { ...filters, query: '' }).filter(slot => {
    const person = slot.officer;
    return [slot.department, slot.rank, slot.callsign, slot.legacyHandle, ...(slot.units || []),
      person?.icName, person?.badge, person?.discordId, person?.citizenId, person && slot.status]
      .some(v => v != null && String(v).toLowerCase().includes(filters.query.trim().toLowerCase()));
  });
  const ranks = unique(chosen, 'rank');
  const open = chosen.filter(slot => slot.state === 'available').length;
  const assigned = chosen.filter(slot => slot.officer && !(gameReader && isTeamPlaceholder(slot))).length;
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
      <p><b>{assigned}</b> assigned <b>{open}</b> available <b>{chosen.length}</b> positions
        {nextBadge && <><b>#{nextBadge}</b> next badge</>}</p>
    </div>
    <div className="pd-filters">
      <SearchBox value={filters.query} onChange={query => setFilters({ ...filters, query })} label="Search name, badge, callsign, ID or unit" />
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
    </Empty> : <table className="pd-table pd-rec-positions">
      <thead><tr>
        <th>Callsign</th><th>Officer</th><th>Rank</th><th>Badge</th><th>Strikes</th><th>Status</th><th aria-label="Actions" />
      </tr></thead>
      <tbody>
        {visible.map(slot => {
          const person = slot.officer;
          const placeholder = gameReader && isTeamPlaceholder(slot);
          const manage = canManage(slot);
          const gameLink = needsGameLink(slot, sync.game);
          const link = canLink(slot);
          const status = states[slot.state] || slot.state;
          const own = !!actorId && person?.discordId === actorId;
          const service = /^acitve$/i.test(slot.status) ? 'Active' : slot.status;
          return <tr key={slotKey(slot)} data-state={slot.state}>
            <td data-title="Callsign"><b>{slot.callsign || '—'}</b></td>
            <td data-title="Officer"><div>{placeholder ? 'Sheet placeholder' : person?.icName || '—'}
              {person && <small>{slot.legacyHandle || person.discordId}</small>}</div></td>
            <td data-title="Rank"><div>{slot.rank}<small>{[slot.department, ...(slot.units || [])].join(' · ')}</small></div></td>
            <td data-title="Badge">{person?.badge ? '#' + person.badge : '—'}</td>
            <td data-title="Strikes">{person && !placeholder ? <span className="pd-strikes" data-level={person.strikes}>{person.strikes}/3</span> : '—'}</td>
            <td data-title="Status"><div><span className="pd-state">{status}</span>{person && service && <small>{service}</small>}</div></td>
            <td>{own ? <small>Your record</small> : <div className="pd-rec-actions">
              {!sync.nativeRoster && editOfficer && (!sync.bridge || sync.bridge.online) && slot.state !== 'pending' && <button type="button" className="pd-link pd-rec-direct"
                onClick={() => editOfficer(slot)} title={slot.department + ' · ' + slot.callsign}>
                {gameLink ? 'Link FiveM' : placeholder ? 'Review placeholder' : person ? 'Edit officer' : 'Assign officer'}
              </button>}
              {!sync.nativeRoster && edit && person?.badge && person.icName && (manage || link) &&
                <button type="button" className="pd-link" disabled={!sync.rosterReady}
                  aria-label={'Edit status and units for ' + person.icName} onClick={() => edit(slot)}>
                  {slot.department === 'SASP' ? 'Status' : 'Status & units'}
                </button>}
              {(manage || link) && !(gameLink && editOfficer) && <button type="button" className="pd-link" disabled={!sync.rosterReady}
                aria-label={(link ? 'Link ' : 'Manage ') + person.icName} onClick={() => visit('management?position=' + encodeURIComponent(slotKey(slot)))}>
                {link ? 'Link' : 'Manage'} <ChevronRight size={15} />
              </button>}
            </div>}</td>
          </tr>;
        })}
      </tbody>
    </table>}
  </>;
}

export default function Roster() {
  const { visit, gameReader, access } = useContext(PDContext);
  const [source, setSource] = useState(() => gameReader && new URLSearchParams(window.location.hash.split('?')[1]).get('source') === 'characters'
    ? 'characters' : 'positions');
  const live = !access.management || (gameReader && source !== 'website');
  const { data, loading, error, refresh } = useResource(live ? '/game-roster' : '/state');
  const [selected, select] = useState(null);
  const [message, setMessage] = useState('');
  const [filters, setFilters] = useState(defaults);
  function success(result) {
    select(null);
    setMessage(result ? result.message || 'Roster updated.' : '');
    refresh();
  }
  return <>
    <div className="pd-title">
      <h2>Department roster</h2>
      {access.canManage && <button type="button" className="pd-link" onClick={() => visit('management')}>Interviews <ArrowRight size={16} /></button>}
      <Refresh busy={loading} onClick={refresh} label="Refresh roster" />
    </div>
    {live && access.canManage && !access.legacy && !access.rankUnavailable && access.grade === null && <p role="status" className="pd-warning">
      Your rank is unavailable. Check your Discord username on the roster and your MDT rank before changing assignments.
    </p>}
    {(gameReader || !access.management) && <RosterSources source={source} data={live ? data : null} onChange={next => {
      setMessage('');
      window.history.replaceState({}, '', next === 'characters' ? '#roster?source=characters' : '#roster');
      setSource(next);
    }} />}
    {loading && <Status label={live ? 'Loading FiveM records' : 'Loading the roster'} />}
    <Success message={message} />
    <Problem error={error} retry={refresh} />
    {live && data && <GameRoster key={source} source={source} data={data} success={success} />}
    {!live && data && <>
      {gameReader && <p className="pd-caption">{data.sync.nativeRoster
        ? 'Website backup and department history. Edit positions in FiveM positions and record new appointments in Management.'
        : 'Website roster and department history. FiveM positions and police characters are listed separately.'}</p>}
      <Connections sync={data.sync} />
      {data.sync.rosterReady && typeof data.sync.websiteOnly === 'boolean'
        ? <Records refreshRoster={success}>{edit => <Positions slots={data.slots} sync={data.sync} edit={edit} filters={filters} setFilters={setFilters}
            editOfficer={slot => { setMessage(''); select(slot); }} nextBadge={data.nextBadge} />}</Records>
        : data.slots.length ? <Positions slots={data.slots} sync={data.sync} filters={filters} setFilters={setFilters} /> :
          <Empty icon={UserRound} title="No positions available"><p>Import the roster to load ranks and callsigns.</p></Empty>}
      {selected && <EditOfficer slot={selected} data={data} close={() => select(null)} success={success} />}
    </>}
  </>;
}
