import { useContext, useEffect, useState } from 'react';
import {
  ArrowRight, BellRing, Bot, Check, ChevronRight, ClipboardList, Clock3,
  Play, Plus, RotateCw, Search, Square, Users, X
} from 'lucide-react';
import { PDContext, useCommand, useResource } from './api';
import { available, localDate, unique } from './rosterModel';
import { Drawer, Empty, Filter, Problem, Refresh, SearchBox, Status, Success } from './shared';
import './operations.css';

const types = { leave: 'Leave', appeal: 'Strike appeal', transfer: 'Transfer', promotion: 'Promotion' };
const decisionNotes = {
  leave: 'Approval records the leave period in attendance.',
  appeal: 'Approval removes one strike from this officer’s record.',
  transfer: 'Approval moves the officer to the requested slot and releases the previous callsign.',
  promotion: 'Approval assigns the higher rank and callsign. The officer keeps their badge.'
};
const assignments = ['transfer', 'promotion'];
const tabs = { duty: 'Duty', shifts: 'Shifts', requests: 'Requests', bot: 'Government bot' };
const assignment = record => [record.department, record.rank, record.callsign].filter(Boolean).join(' · ');
const matches = (query, ...values) => values.join(' ').toLowerCase().includes(query.trim().toLowerCase());
const duration = minutes => {
  const n = Math.max(0, Math.floor(minutes || 0));
  return n < 60 ? n + 'm' : Math.floor(n / 60) + 'h ' + n % 60 + 'm';
};
const elapsed = (start, end) => duration((new Date(end) - new Date(start)) / 60000);
const requestDetails = request => {
  if (request.type === 'leave') return request.startDate + ' to ' + request.endDate;
  if (assignments.includes(request.type)) return assignment(request);
  return 'Review one strike';
};
const dutyStates = { active: 'On duty', leave: 'On leave', inactive: 'Inactive', off: 'Off duty' };
const dutyState = o => o.onDutySince ? 'active' : o.onLeave ? 'leave' : o.inactive ? 'inactive' : 'off';
const botIssues = {
  awaiting_fivem: 'Waiting for FiveM to confirm the change.',
  awaiting_roles: 'Waiting for the Government server roles to update.',
  awaiting_guild_join: 'The officer needs to join the Government Discord.',
  bot_permissions: 'Check the bot’s permissions to manage roles and nicknames.',
  invalid_role_hierarchy: 'Move the Government bot above the department roles it manages.',
  channel_not_private: 'Restrict channel visibility to the intended roles.',
  unexpected_channel_reader: 'Review everyone who can see this private channel.',
  mapping_missing: 'Configure the role for this rank and department.',
  administrator_not_allowed: 'Remove Administrator access from the Government bot.',
  discord_403: 'Check the bot’s permissions and the recipient’s message settings.',
  discord_404: 'Confirm the officer, channel and role IDs.',
  discord_429: 'Discord asked the bot to wait before trying again.',
  superseded: 'A newer personnel decision replaced this action.'
};
const botIssue = issue => botIssues[issue] || String(issue).replaceAll('_', ' ');

function Overview({ officers, pending }) {
  const onDuty = officers.filter(o => o.onDutySince).length;
  const totals = officers.reduce((sum, o) => sum + Number(o.minutes || 0), 0);
  const inactive = officers.filter(o => dutyState(o) === 'inactive').length;
  return <dl className="pd-ops-stats">
    <div><dt>On duty</dt><dd>{onDuty} <span>/ {officers.length}</span></dd></div>
    <div><dt>Time logged</dt><dd>{duration(totals)}</dd></div>
    <div><dt>Inactive</dt><dd data-warn={inactive > 0}>{inactive}</dd></div>
    <div><dt>Awaiting review</dt><dd data-warn={pending > 0}>{pending}</dd></div>
  </dl>;
}

function NoOfficers({ websiteOnly }) {
  const { visit } = useContext(PDContext);
  return <Empty icon={Users} title="No active officers">
    <p>{websiteOnly ? 'Assign an officer in Roster or record a successful interview in Management.'
      : 'Check the roster connection and link an officer before recording duty or requests.'}</p>
    <button type="button" className="pd-link" onClick={() => visit('roster')}>
      View roster <ArrowRight size={16} />
    </button>
    {websiteOnly && <button type="button" className="pd-link" onClick={() => visit('management')}>
      Open interviews <ArrowRight size={16} />
    </button>}
  </Empty>;
}

function Duty({ data, now, success }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const { submit, pending, error } = useCommand();
  const { officers, inactivityDays } = data;
  if (!officers.length) return <NoOfficers websiteOnly={data.websiteOnly} />;
  const visible = officers.filter(o => (!filter || dutyState(o) === filter)
    && matches(query, o.icName, o.department, o.rank, o.callsign, o.badge));
  function toggle(o) {
    const action = o.onDutySince ? 'end' : 'start';
    submit('/operations/duty', { discordId: o.discordId, action }, success);
  }
  return <>
    <div className="pd-toolbar pd-ops-tools">
      <h3>Attendance</h3>
      <SearchBox label="Search name, callsign or badge" value={query} onChange={setQuery} />
      <Filter label="Duty status" value={filter} onChange={setFilter}>
        <option value="">All officers</option>
        {Object.entries(dutyStates).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </Filter>
    </div>
    <p className="pd-caption">Totals include completed shifts. Inactivity is flagged after {inactivityDays} days.</p>
    <Problem error={error} write />
    {!visible.length ? <Empty icon={Search} title="No matching officers">
      <button type="button" className="pd-link" onClick={() => { setFilter(''); setQuery(''); }}>Clear filters</button>
    </Empty> : <table className="pd-table pd-ops-attendance">
      <thead><tr>
        <th>Callsign</th><th>Officer</th><th>Status</th><th>Last activity</th><th>Shifts</th><th>Total</th><th>Duty</th>
      </tr></thead>
      <tbody>
        {visible.map(o => {
          const state = dutyState(o);
          const active = Boolean(o.onDutySince);
          return <tr key={o.discordId}>
            <td data-title="Callsign">{o.callsign}</td>
            <td data-title="Officer"><div>{o.icName}<small>{o.department} · {o.rank} · #{o.badge}</small></div></td>
            <td data-title="Status"><div><span className="pd-ops-state" data-op={state}>{dutyStates[state]}</span>
              {state === 'inactive' && Number.isFinite(o.days) && <small>{o.days} days</small>}</div></td>
            <td data-title="Last activity">{active
              ? <div>{elapsed(o.onDutySince, now)} on duty<small>Since {localDate(o.onDutySince)}</small></div>
              : localDate(o.lastDutyAt) || 'No shifts yet'}</td>
            <td data-title="Shifts">{o.shifts}</td>
            <td data-title="Total">{duration(o.minutes)}</td>
            <td><button type="button" className="pd-link" disabled={pending || (!active && o.onLeave)}
              onClick={() => toggle(o)} title={o.icName} data-on-duty={active}>
              {active ? <><Square size={13} />End shift</> : <><Play size={14} />Start shift</>}
            </button></td>
          </tr>;
        })}
      </tbody>
    </table>}
  </>;
}

function Shifts({ shifts, now }) {
  const [query, setQuery] = useState('');
  const visible = shifts.filter(s => matches(query, s.icName, s.discordId, s.callsign));
  return <>
    <div className="pd-toolbar">
      <h3>Shift history</h3>
      <SearchBox label="Find an officer" value={query} onChange={setQuery} />
    </div>
    {shifts.length >= 500 && <p className="pd-caption">Showing the most recent 500 shifts.</p>}
    {!visible.length ? <Empty icon={Clock3} title={query ? 'No matching shifts' : 'No shifts recorded'}>
      {!query && <p>Start a shift in Duty to begin tracking attendance.</p>}
    </Empty> : <ol className="pd-activity pd-ops-shifts">
      {visible.map(s => <li key={s.id}>
        <div><strong>{s.icName || s.discordId}</strong>
          <p className="pd-caption">{localDate(s.startedAt)} – {s.endedAt ? localDate(s.endedAt) : 'Now'}</p>
        </div>
        <div><span className="pd-ops-state" data-op={s.endedAt ? 'off' : 'active'}>
          {s.endedAt ? 'Completed' : 'On duty'}</span>
          <strong>{elapsed(s.startedAt, s.endedAt || now)}</strong>
        </div>
      </li>)}
    </ol>}
  </>;
}

// Ranks use the same top-to-bottom department order as the verified roster.
// The server rechecks availability when a manager approves the request.
function AssignmentFields({ officer, type, value, change }) {
  const { data, loading, error, refresh } = useResource('/state');
  if (loading) return <Status label="Checking available positions" />;
  if (error) return <Problem error={error} retry={refresh} />;
  const promoting = type === 'promotion';
  const slots = data.slots;
  const hierarchy = unique(slots.filter(s => s.department === officer.department), 'rank');
  const index = hierarchy.indexOf(officer.rank);
  const eligible = promoting ? slots.filter(s => s.department === officer.department &&
    index > 0 && hierarchy.slice(0, index).includes(s.rank)) : slots;
  const { departments, ranks, options, count } = available(eligible, value.department, value.rank);
  if (!departments.some(d => count(d))) {
    return <p className="pd-warning">{promoting ? 'No higher rank has an open position in this department.'
      : 'There are no available positions in the roster.'}</p>;
  }
  return <>
    {!promoting && <label>Department
      <select value={value.department} required onChange={e => change({ department: e.target.value, rank: '', callsign: '' })}>
        <option value="">Choose department</option>
        {departments.map(d => <option key={d} value={d} disabled={!count(d)}>{d} · {count(d)} open</option>)}
      </select>
    </label>}
    <div className="pd-pair">
      <label>Rank
        <select value={value.rank} required disabled={!value.department}
          onChange={e => change({ rank: e.target.value, callsign: '' })}>
          <option value="">Choose rank</option>
          {ranks.map(r => <option value={r} key={r} disabled={!count(value.department, r)}>
            {r} · {count(value.department, r)} open
          </option>)}
        </select>
      </label>
      <label>Callsign
        <select value={value.callsign} required disabled={!value.rank} onChange={e => change({ callsign: e.target.value })}>
          <option value="">Choose callsign</option>
          {options.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
      </label>
    </div>
    <p className="pd-caption">The position must still be available when the request is approved.</p>
  </>;
}

function NewRequest({ data, close, success }) {
  const { submit, pending, error } = useCommand();
  const [discordId, setDiscordId] = useState(data.officers.length === 1 ? data.officers[0].discordId : '');
  const officer = data.officers.find(o => o.discordId === discordId);
  const [type, setType] = useState('');
  const [fields, setFields] = useState({});
  const [reason, setReason] = useState('');
  const change = next => setFields(current => ({ ...current, ...next }));
  const duplicate = kind => data.requests.some(r => r.status === 'pending' && r.discordId === discordId &&
    (r.type === kind || (assignments.includes(kind) && assignments.includes(r.type))));
  const eligible = officer && type && !duplicate(type) && reason.trim().length >= 3
    && (!assignments.includes(type) || fields.callsign);
  function choose(kind) {
    setType(kind);
    setFields(kind === 'leave' ? { startDate: '', endDate: '' } : assignments.includes(kind)
      ? { department: kind === 'promotion' ? officer.department : '', rank: '', callsign: '' } : {});
  }
  return <Drawer eyebrow="Operations" title="New request" onClose={close} pending={pending}>
    <form className="pd-form" onSubmit={event => {
      event.preventDefault();
      if (eligible) submit('/operations/requests', { discordId, type, reason: reason.trim(), ...fields }, success);
    }}>
      <label>Officer
        <select required value={discordId} onChange={e => { setDiscordId(e.target.value); choose(''); setReason(''); }}>
          <option value="">Choose officer</option>
          {data.officers.map(o => <option key={o.discordId} value={o.discordId}>{o.callsign} · {o.icName} · #{o.badge}</option>)}
        </select>
      </label>
      {officer && <p className="pd-caption">{assignment(officer)} · {officer.strikes}/3 strikes</p>}
      <label>Request type
        <select required disabled={!officer} value={type} onChange={e => { choose(e.target.value); setReason(''); }}>
          <option value="">Choose request</option>
          {Object.entries(types).map(([key, name]) => {
            const hint = !officer ? '' : duplicate(key) ? 'Pending review' :
              key === 'appeal' && !Number(officer.strikes) ? 'No strikes' : '';
            return <option key={key} value={key} disabled={!!hint}>{name}{hint && ' · ' + hint}</option>;
          })}
        </select>
      </label>
      {type === 'leave' && <div className="pd-pair">
        <label>First day<input type="date" required value={fields.startDate} onChange={e => change({ startDate: e.target.value })} /></label>
        <label>Last day<input type="date" min={fields.startDate} required value={fields.endDate} onChange={e => change({ endDate: e.target.value })} /></label>
      </div>}
      {assignments.includes(type) && <AssignmentFields officer={officer} value={fields} type={type} change={change} />}
      {type && <>
        {type === 'appeal' && <p className="pd-caption">{decisionNotes.appeal}</p>}
        <label>Reason
          <textarea rows={4} minLength={3} maxLength={500} required value={reason} onChange={e => setReason(e.target.value)} />
          <small>{reason.length}/500</small>
        </label>
      </>}
      <Problem error={error} write />
      <div className="pd-actions">
        <button className="pd-btn" type="submit" disabled={!eligible || pending}>{pending ? 'Saving…' : 'Submit request'} <ArrowRight size={16} /></button>
        <button className="pd-link" type="button" onClick={close} disabled={pending}>Cancel</button>
      </div>
    </form>
  </Drawer>;
}

function Review({ item, close, success }) {
  const { actorId } = useContext(PDContext);
  const { submit, pending, error } = useCommand();
  const [reason, setReason] = useState('');
  const own = item.discordId === actorId;
  const locked = pending || reason.trim().length < 3;
  function decide(decision) {
    if (!locked) submit('/operations/requests/' + encodeURIComponent(item.id),
      { decision, reason: reason.trim() }, success);
  }
  return <Drawer title={item.icName || item.discordId} eyebrow={types[item.type]} onClose={close} pending={pending}>
    <dl className="pd-details">
      <div><dt>Requested</dt><dd>{requestDetails(item)}</dd></div>
      <div><dt>Submitted</dt><dd>{localDate(item.createdAt)}</dd></div>
      <div><dt>Reason</dt><dd>{item.reason}</dd></div>
      {item.status !== 'pending' && <div>
        <dt>{item.status}{item.reviewerId && ' by ' + item.reviewerId}</dt>
        <dd>{item.decisionReason}</dd>
      </div>}
    </dl>
    {item.status === 'pending' && (own
      ? <p className="pd-warning">Another manager must review your request.</p>
      : <div className="pd-form">
        <p>{decisionNotes[item.type]}</p>
        <label>Decision reason
          <textarea rows={4} required minLength={3} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} />
          <small>{reason.length}/500</small>
        </label>
        <Problem error={error} write />
        <div className="pd-actions">
          <button type="button" className="pd-btn" disabled={locked} onClick={() => decide('approve')}>
            <Check size={16} />Approve request
          </button>
          <button type="button" className="pd-danger" disabled={locked} onClick={() => decide('deny')}>
            <X size={16} />Deny request
          </button>
        </div>
      </div>)}
  </Drawer>;
}

function Requests({ data, success }) {
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState(null);
  const visible = data.requests.filter(r => !filter || r.status === filter)
    .sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending'));
  const close = () => setSelected(null);
  const saved = result => { close(); success(result); };
  if (!data.officers.length && !data.requests.length) return <NoOfficers websiteOnly={data.websiteOnly} />;
  return <>
    <div className="pd-toolbar pd-ops-tools">
      <h3>Officer requests</h3>
      <Filter label="Status" value={filter} onChange={setFilter}>
        <option value="">All requests</option>
        <option value="pending">Pending</option><option value="approved">Approved</option><option value="denied">Denied</option>
        <option value="cancelled">Cancelled</option>
      </Filter>
      <button type="button" className="pd-btn" disabled={!data.officers.length} onClick={() => setSelected('new')}>
        <Plus size={16} />New request
      </button>
    </div>
    {!visible.length ? <Empty icon={ClipboardList} title={filter ? 'No requests with this status' : 'No requests yet'}>
      <p>Record leave, transfers, promotions and strike appeals on behalf of officers.</p>
    </Empty> : <ol className="pd-results">
      {visible.map(r => <li key={r.id}>
        <button type="button" onClick={() => setSelected(r)}>
          <div><strong>{r.icName || r.discordId} · {types[r.type]}</strong>
            <small>{requestDetails(r)} · {localDate(r.createdAt)}</small></div>
          <span className="pd-ops-state" data-op={r.status}>{r.status}</span>
          <span className="pd-link">{r.status === 'pending' ? 'Review' : 'View decision'} <ChevronRight size={16} /></span>
        </button>
      </li>)}
    </ol>}
    {selected === 'new' ? <NewRequest data={data} close={close} success={saved} /> :
      selected && <Review item={selected} close={close} success={saved} />}
  </>;
}

function ConfirmBotAction({ retry, close, success }) {
  const { submit, pending, error } = useCommand();
  const path = retry ? '/operations/messages/' + encodeURIComponent(retry.id) + '/retry' : '/operations/scan';
  return <Drawer title={retry ? 'Retry delivery' : 'Check reminders'} eyebrow="Government bot"
    pending={pending} onClose={close}>
    {retry ? <>
      <dl className="pd-details">
        <div><dt>Action</dt><dd>{retry.title}</dd></div>
        <div><dt>Destination</dt><dd>{retry.target}</dd></div>
      </dl>
      {retry.issue && <p className="pd-warning">{botIssue(retry.issue)}</p>}
      <p>Check Discord and fix the issue before retrying. The bot may update roles or send a duplicate message if the original arrived.</p>
    </> : <p>Run the inactivity check now? Due alerts can reach management on Discord.</p>}
    <Problem error={error} write />
    <div className="pd-actions">
      <button className="pd-btn" type="button" disabled={pending} onClick={() => submit(path, {}, success)}>
        {pending ? 'Processing…' : retry ? 'Confirm retry' : 'Run checks'}
      </button>
      <button className="pd-link" type="button" disabled={pending} onClick={close}>Cancel</button>
    </div>
  </Drawer>;
}

function Government({ data, success }) {
  const [query, setQuery] = useState('');
  const [confirm, setConfirm] = useState(false);
  const { submit, pending, error } = useCommand();
  const live = data.websiteOnly === false && data.government?.enabled;
  const disabled = !data.websiteOnly && !live;
  const messages = data.messages.filter(m => matches(query, m.type, m.title, m.target, m.body, m.status));
  return <>
    <div className="pd-toolbar pd-ops-tools">
      <h3>Government bot</h3>
      <SearchBox label="Search activity" value={query} onChange={setQuery} />
      <button type="button" className="pd-secondary" disabled={pending || disabled}
        onClick={data.websiteOnly ? () => submit('/operations/scan', {}, success) : () => setConfirm({})}>
        <BellRing size={16} />{pending ? 'Checking…' : 'Check reminders'}
      </button>
    </div>
    {disabled ? <p className="pd-warning">The Government bot is disabled.
      {data.government?.issue && data.government.issue !== 'disabled' && ' Check the configuration · ' + botIssue(data.government.issue)}
    </p> : <p className="pd-caption">{data.websiteOnly
      ? 'Website previews only. Check upcoming interviews and inactivity without sending messages or changing roles.'
      : 'Check inactivity now. Interview reminders run automatically ' + data.government.reminderMinutes + ' minutes before the appointment.'}</p>}
    <Problem error={error} write />
    {confirm && live && <ConfirmBotAction retry={confirm.retry} close={() => setConfirm(false)} success={success} />}
    {!messages.length ? <Empty icon={Bot} title={query ? 'No matching activity' : 'No bot activity yet'}>
      {!query && <p>New appointments, role changes, reminders and personnel decisions will appear here.</p>}
    </Empty> : <ol className="pd-ops-feed">
      {messages.map(m => <li key={m.id}>
        <span className="pd-ops-icon"><Bot size={18} /></span>
        <div>
          <div className="pd-ops-heading"><strong>{m.title}</strong>
            <span className="pd-ops-state" data-op={m.status}>{m.status}</span>
          </div>
          <small>{[m.target, localDate(m.createdAt)].filter(Boolean).join(' · ')}</small>
          {m.body && <p>{m.body}</p>}
          {m.issue && <p className="pd-warning">{botIssue(m.issue)}</p>}
          {m.status === 'pending' && m.dueAt && <small>Next check · {localDate(m.dueAt)}</small>}
          {m.status === 'unconfirmed' && <p className="pd-warning">Check the original destination before following up.</p>}
          {live && m.status === 'blocked' && <button className="pd-link" type="button" onClick={() => setConfirm({ retry: m })}>
            <RotateCw size={14} />Retry delivery
          </button>}
        </div>
      </li>)}
    </ol>}
  </>;
}

export default function Operations() {
  const { data, error, loading, refresh } = useResource('/operations');
  const [tab, setTab] = useState('duty');
  const [message, setMessage] = useState('');
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(tick);
  }, []);
  const pending = data?.requests.filter(r => r.status === 'pending').length;
  function success(result) {
    setMessage(result.message || 'Operation recorded.');
    setNow(Date.now());
    refresh();
  }
  return <>
    <div className="pd-title">
      <h2>Operations</h2>
      {data?.websiteOnly && <span className="pd-label" data-muted="true"><i />Website testing</span>}
      <Refresh onClick={refresh} busy={loading} label="Refresh operations" />
    </div>
    <Success message={message} />
    <Problem error={error} retry={refresh} />
    {loading && <Status label="Loading operations" />}
    {data && <>
      <Overview officers={data.officers} pending={pending} />
      <div className="pd-departments pd-ops-tabs" role="group" aria-label="Operations views">
        {Object.entries(tabs).map(([id, title]) => <button type="button" key={id}
          aria-pressed={tab === id} aria-label={title} onClick={() => { setTab(id); setMessage(''); }}>
          <strong>{title}</strong>{id === 'requests' && pending > 0 && <span>{pending}</span>}
        </button>)}
      </div>
      {tab === 'duty' && <Duty data={data} now={now} success={success} />}
      {tab === 'shifts' && <Shifts shifts={data.shifts} now={now} />}
      {tab === 'requests' && <Requests data={data} success={success} />}
      {tab === 'bot' && <Government data={data} success={success} />}
    </>}
  </>;
}
