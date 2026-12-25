import { useContext, useState } from 'react';
import { ArrowUpRight, ChevronRight, ClipboardCheck, History, Users } from 'lucide-react';
import { PDContext, useCommand, useResource } from './api';
import { canLink, canManage, filterSlots, isTeamPlaceholder, localDate, needsGameLink, slotKey } from './rosterModel';
import { Connections } from './Roster';
import EditOfficer from './EditOfficer';
import Personnel from './Personnel';
import { Drawer, Empty, Problem, Refresh, SearchBox, Status, Success } from './shared';

const labels = {
  appoint: 'Appointed', decline: 'Interview declined', fire: 'Service terminated',
  strike: 'Strikes updated', transfer: 'Assignment changed', link: 'Officer linked', correct: 'Details corrected', overturn: 'Strike removed'
};
const integrations = { website: 'Website', game: 'FiveM', native: 'FiveM roster', sheet: 'Sheets', discord: 'Discord', sale: 'SALE role' };
const saleDelivery = { pending: 'Queued', sending: 'Updating', sent: 'Synced', blocked: 'Needs review' };
const issueHelp = {
  native_unavailable: 'Check the FiveM position and retry the roster update. The announcement waits for confirmation.',
  offline: 'Waiting for the officer to join FiveM on the linked character.',
  identity_mismatch: 'Verify the Discord account and citizen ID before retrying.',
  mapping_missing: 'The department or rank needs a game job and grade mapping.',
  job_conflict: 'Check the existing job on the linked character.',
  multiple_jobs: 'Resolve overlapping police jobs in the game first.',
  callsign_conflict: 'Another character has this callsign. Reconcile it in the game first.',
  badge_conflict: 'The badge differs from the game record. Check both records.',
  disabled: 'Enable the roster receiver on the game server.',
  job_update_failed: 'The game could not save the job change.',
  invalid_payload: 'Check the receiver version and the assignment details.',
  unexpected: 'Check the FiveM receiver log before retrying.',
  sheet_conflict: 'The sheet changed. Check the roster row before retrying.',
  sheet_unavailable: 'Check the Google Sheets connection and workbook access.',
  discord_unconfigured: 'Configure the website bot and PD response channel.',
  discord_403: 'Check that the bot can view the channel, send messages and embed links.',
  discord_404: 'Check the configured channel ID and bot access.',
  discord_429: 'Discord is busy. Allow time before retrying.',
  sale_unconfigured: 'Configure the website bot and SALE role before retrying.',
  sale_403: 'Check Manage Roles permission and move the bot’s role above SALE.',
  sale_404: 'Check the Discord member and SALE role in the server.',
  sale_429: 'Discord is rate limiting role changes. Wait before retrying.',
  sale_conflict: 'Check the officer’s latest assignment before retrying this role change.',
  sale_unavailable: 'Discord could not confirm the role update. Check the member’s roles and retry if necessary.',
  discord_unavailable: 'Check the response channel for a posted notice before retrying.'
};

function historyTarget() {
  const params = new URLSearchParams(window.location.hash.split('?')[1]);
  if (params.get('application')) return { application: params.get('application') };
  if (params.get('position')) return { position: params.get('position') };
  return null;
}

function TestCandidate({ close, created }) {
  const { submit, error, pending } = useCommand();
  return <Drawer eyebrow="Website testing" title="New test candidate" onClose={close} pending={pending}>
    <form className="pd-form" onSubmit={e => {
      e.preventDefault();
      submit('/test-interviews', Object.fromEntries(new FormData(e.currentTarget)), created);
    }}>
      <p className="pd-caption">Practice recording an outcome without approving an application or sending an invitation. Other PD managers can see this test.</p>
      <label>IC name<input required name="icName" minLength={2} maxLength={100} autoComplete="off" /></label>
      <label>Discord ID (optional)<input name="discordId" inputMode="numeric" pattern="[0-9]{17,20}" maxLength={20} placeholder="Create a test ID automatically" /></label>
      <label>Interview time in IST (optional)<input type="datetime-local" name="interviewAt" /></label>
      <Problem error={error} write />
      <button className="pd-btn" disabled={pending}>{pending ? 'Creating…' : 'Create candidate'}</button>
    </form>
  </Drawer>;
}

function Interviews({ applications, ready, choose, create, native }) {
  const { setPage, access } = useContext(PDContext);
  return <>
    <div className="pd-toolbar">
      <h3>Interview results</h3>
      {create && <button type="button" className="pd-btn" disabled={!ready} onClick={create}>New test candidate</button>}
      {access.canReviewApplications && <button type="button" className="pd-link" onClick={() => setPage('job-dashboard')}>Review applications <ArrowUpRight size={15} /></button>}
    </div>
    {!applications.length ? <Empty icon={ClipboardCheck} title="No interviews awaiting a result">
      <p>Approved PD applications will appear here as soon as they’re accepted.</p>
    </Empty> : <>
      <p className="pd-caption">{native ? 'Open an approved application to start the interview. Review the result before confirming it.' : 'Record the outcome after each interview.'}</p>
      <ul className="pd-results">
        {applications.map(app => <li key={app.id}>
          <button type="button" disabled={!ready} onClick={() => choose({ application: String(app.id) })}>
            <div><strong>{app.icName}</strong><small>{app.test ? 'Test interview' : '#' + app.id} · Discord {app.discordId}</small></div>
            {app.interviewAt ? <time>{app.interviewAt.replace('T', ' ')} IST</time> : <time dateTime={app.submittedAt}>{localDate(app.submittedAt)}</time>}
            <span className="pd-link">Record result <ChevronRight size={15} /></span>
          </button>
        </li>)}
      </ul>
    </>}
  </>;
}

function Officers({ slots, ready, game, choose, native }) {
  const { actorId, gameReader, access } = useContext(PDContext);
  const [query, setQuery] = useState('');
  const occupied = slots.filter(s => s.officer && !(gameReader && isTeamPlaceholder(s)));
  const officers = filterSlots(occupied, { query });
  return <>
    <div className="pd-toolbar">
      <h3>{native ? 'Department officers' : gameReader ? 'Website officer records' : 'Officer records'}</h3>
      <SearchBox label="Search officers" value={query} onChange={setQuery} />
    </div>
    {gameReader && <p className="pd-caption">{native
      ? access.management ? 'Use Management for account links, transfers, strikes and dismissals. Edit service status and units in FiveM positions.'
        : 'Link accounts, transfer officers and record strikes. Only SALE Management can dismiss an officer.'
      : 'Link Discord to manage an imported officer on the website. See Roster for FiveM positions and police characters.'}</p>}
    {!officers.length ? <Empty icon={Users} title={query ? 'No matching officers' : gameReader && !native ? 'No website officer records' : 'No officers on the roster'} /> :
      <ul className="pd-results">
        {officers.map(slot => {
          const link = canLink(slot);
          const own = actorId === slot.officer.discordId;
          const restricted = slot.canManageOfficer === false || (!access.legacy && slot.canManageOfficer !== true);
          const enabled = ready && !restricted && !own && (link || canManage(slot));
          const label = own ? 'Your record' : restricted ? 'Restricted' : link ? (gameReader ? 'Link Discord' : 'Link officer') :
            needsGameLink(slot, game) ? 'Link FiveM' : canManage(slot) ? 'Manage' :
              slot.state === 'pending' ? 'Pending' : gameReader ? 'Needs review' : 'Reserved';
          return <li key={slotKey(slot)}>
            <button type="button" disabled={!enabled} onClick={() => choose({ position: slotKey(slot) })}>
              <div>
                <strong>{slot.officer.icName}</strong>
                <small>{slot.department} · {slot.rank} · {slot.callsign || 'No callsign'} {slot.officer.badge && '· Badge #' + slot.officer.badge}
                  {slot.officer.citizenId && ' · ID ' + slot.officer.citizenId}</small>
              </div>
              <span className="pd-strikes" data-level={slot.officer.strikes}>{slot.officer.strikes}/3 strikes</span>
              <span className="pd-link">{label}
                {enabled && <ChevronRight size={15} />}</span>
            </button>
          </li>;
        })}
      </ul>}
  </>;
}

function Activity({ history, success }) {
  const { access } = useContext(PDContext);
  const { submit, pending, error } = useCommand();
  if (!history.length) return <Empty icon={History} title="No management activity yet" />;
  return <>
    <Problem error={error} write />
    <ol className="pd-activity">
    {history.map(event => <li key={event.id}>
      <div>
        <strong>{event.icName} · {event.syncExisting ? 'FiveM character linked' : labels[event.action] || event.action}</strong>
        <p className="pd-caption">{[
          event.department, event.rank, event.callsign, event.badge && '#' + event.badge,
          event.action === 'strike' && event.strikes + '/3 strikes'
        ].filter(Boolean).join(' · ')}</p>
        {event.reason && <p>{event.reason}</p>}
        <div className="pd-delivery">
          {Object.entries(integrations).filter(([key]) => event.delivery?.[key]).map(([key, name]) =>
            <span key={key} data-status={event.delivery[key]}>{name} · {key === 'website' ? 'Saved' :
              key === 'sale' ? saleDelivery[event.delivery[key]] || event.delivery[key] : event.delivery[key]}</span>
          )}
        </div>
        {Object.keys(integrations).map(key => event.issues?.[key] &&
          <p key={key} className="pd-warning">{integrations[key]} · {issueHelp[event.issues[key]] || event.issues[key]}</p>)}
        {(access.management || (access.canManage && ['appoint', 'decline', 'strike', 'transfer', 'link', 'correct'].includes(event.action))) &&
          Object.values(event.delivery || {}).includes('blocked') && <button className="pd-link"
          disabled={pending} onClick={() => submit('/events/' + encodeURIComponent(event.id) + '/retry', {}, success)}>
          Retry blocked deliveries
        </button>}
      </div>
      <div>
        <time dateTime={event.createdAt}>{localDate(event.createdAt)}</time>
        <small>By {event.actorId}</small>
      </div>
    </li>)}
  </ol></>;
}

export default function Management() {
  const { actorId, visit, gameReader, access } = useContext(PDContext);
  const { data, loading, error, refresh } = useResource('/state');
  const [creating, setCreating] = useState(false);
  const [selected, choose] = useState(historyTarget);
  const [tab, setTab] = useState(() => selected?.position || window.location.hash === '#management?officers=1' ? 'Officers' : 'Interviews');
  const [message, setMessage] = useState('');
  const slot = selected?.position && data?.slots.find(row => slotKey(row) === selected.position);
  const application = selected?.application && data?.applications.find(a => String(a.id) === selected.application);
  const native = data?.sync.nativeRoster === true;
  const ready = native ? !!data.sync.bridge?.online : data?.sync.rosterReady;
  const waiting = native ? !ready : !!data?.sync.bridge && !data.sync.bridge.online;
  const game = !native && data?.sync.game;
  const found = (application && application.discordId !== actorId) ||
    (slot && (access.legacy || slot.canManageOfficer === true) && slot.officer?.discordId !== actorId && (canLink(slot) || canManage(slot)));
  function close() {
    choose(null);
    if (window.location.hash.includes('?')) window.history.replaceState({}, '', '#management');
  }
  function reload() {
    close();
    refresh();
  }
  function success(result) {
    setMessage(result.message || 'Change saved. Check activity for delivery status.');
    reload();
  }
  function select(item) {
    setMessage('');
    choose(item);
  }
  return <>
    <div className="pd-title">
      <h2>Management</h2>
      <Refresh onClick={refresh} busy={loading} label="Refresh management records" />
    </div>
    <Success message={message} />
    {loading && <Status label="Loading management records" />}
    <Problem error={error} retry={refresh} />
    {data && <>
      <Connections sync={data.sync} />
      {gameReader && !access.legacy && !access.rankUnavailable && (access.grade === null
        ? <p role="status" className="pd-warning">We couldn’t verify your rank. Check your Discord username on the roster and make sure your rank matches the MDT. You can still decline interviews.</p>
        : <p className="pd-caption">{access.rank || 'PD'} · Grade {access.grade}. You can only assign positions and manage officers below your rank.</p>)}
      {gameReader && data.sync.jobSync && Number.isInteger(data.sync.reviewCount) && <div className="pd-toolbar pd-job-review">
        <p>{data.sync.reviewCount === 0 ? 'No character conflicts' :
          data.sync.reviewCount + (data.sync.reviewCount === 1 ? ' police character needs review' : ' police characters need review')}</p>
        <button className="pd-link" type="button" onClick={() => visit('roster?source=characters' + (data.sync.reviewCount ? '&review=1' : ''))}>
          {data.sync.reviewCount ? 'Review police characters' : 'View police characters'} <ChevronRight size={16} />
        </button>
      </div>}
      <div className="pd-departments">
        {['Interviews', 'Officers', 'Activity'].map(name =>
          <button type="button" key={name} aria-pressed={tab === name}
            onClick={() => { setTab(name); close(); setMessage(''); }}>
            <strong>{name}</strong>{name === 'Interviews' && <span>{data.applications.length}</span>}
          </button>
        )}
      </div>
      {tab === 'Interviews' && <Interviews applications={data.applications} create={data.websiteOnly ? () => setCreating(true) : null} native={native} ready={ready || native} choose={select} />}
      {tab === 'Officers' && <Officers slots={data.slots} native={native} ready={ready && !waiting} game={game} choose={select} />}
      {tab === 'Activity' && <Activity history={data.history} success={success} />}
      {creating && <TestCandidate close={() => setCreating(false)} created={result => {
        setCreating(false);
        select({ application: String(result.id) });
        refresh();
      }} />}
      {selected && !found && <p role="alert" className="pd-warning">The selected record is no longer available for action.</p>}
      {(ready || (native && application)) && found && (!slot || !waiting) && (slot && needsGameLink(slot, game)
        ? <EditOfficer slot={slot} data={data} close={close} success={success} />
        : <Personnel waiting={waiting} websiteOnly={data.websiteOnly} game={game} native={native} jobSync={data.sync.jobSync} application={application} slot={slot} slots={data.slots} sop={data.sop}
            success={success} close={close} reload={reload} />)}
    </>}
  </>;
}
