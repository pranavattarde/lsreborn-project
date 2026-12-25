import { useContext, useState } from 'react';
import { ArrowRight, ArrowUpRight, Check, Send } from 'lucide-react';
import { PDContext, useCommand } from './api';
import { available, canLink, departmentName } from './rosterModel';
import { Drawer, Problem } from './shared';

const actions = {
  appoint: 'Appoint', decline: 'Decline', link: 'Link officer', transfer: 'Change assignment',
  strike: 'Issue strikes', fire: 'Terminate service'
};

export function Assignment({ slots, update, values }) {
  const { access, gameReader } = useContext(PDContext);
  const { department, rank, callsign } = values;
  const eligible = gameReader && !access.legacy ? slots.filter(s => s.canAssign === true) : slots;
  const { departments, ranks, options, count } = available(eligible, department, rank);
  return <>
    <label>Department
      <select required value={department} onChange={e => update({ department: e.target.value, rank: '', callsign: '' })}>
        <option value="">Choose department</option>
        {departments.map(key => <option key={key} value={key} disabled={!count(key)}>
          {departmentName(key)} ({count(key)} open)
        </option>)}
      </select>
    </label>
    <div className="pd-pair">
      <label>Rank
        <select required value={rank} disabled={!department} onChange={e => update({ rank: e.target.value, callsign: '' })}>
          <option value="">Choose rank</option>
          {ranks.map(key => <option key={key} value={key} disabled={!count(department, key)}>
            {key} ({count(department, key)} open)
          </option>)}
        </select>
      </label>
      <label>Callsign
        <select required value={callsign} disabled={!rank} onChange={e => update({ callsign: e.target.value })}>
          <option value="">Choose callsign</option>
          {options.map(key => <option key={key} value={key}>{key}</option>)}
        </select>
      </label>
    </div>
    {!departments.some(key => count(key)) && <p className="pd-warning">No positions are currently available.</p>}
  </>;
}

export function CitizenId({ value, update }) {
  return <label>FiveM citizen ID
    <input required type="text" maxLength={50} pattern="[A-Za-z0-9_\-]{1,50}" autoComplete="off"
      title="Enter the exact in-game character ID using letters, numbers, hyphens or underscores" value={value}
      onChange={e => update({ citizenId: e.target.value.trim() })} />
  </label>;
}

function Confirmation({ websiteOnly, game, native, jobSync, action, person, slot, values }) {
  const { gameReader } = useContext(PDContext);
  const assigning = action === 'appoint' || action === 'transfer';
  return <div className="pd-summary">
    <h3>Confirm {actions[action].toLowerCase()}</h3>
    <dl className="pd-details">
      <div><dt>IC name</dt><dd>{person.icName}</dd></div>
      <div><dt>Discord ID</dt><dd>{action === 'link' ? values.discordId : person.discordId}</dd></div>
      {slot && <div><dt>Current assignment</dt><dd>{slot.department} · {slot.rank} · {slot.callsign}</dd></div>}
      {assigning && <div><dt>New assignment</dt><dd>{values.department} · {values.rank} · {values.callsign}</dd></div>}
      {(game || jobSync) && action !== 'decline' && (values.citizenId || person.citizenId) &&
        <div><dt>FiveM citizen ID</dt><dd>{values.citizenId || person.citizenId}</dd></div>}
      {action === 'appoint' && <div><dt>Roster sex</dt><dd>{values.sex}</dd></div>}
      {action === 'strike' && <div><dt>Total strikes</dt><dd>{person.strikes} → {Number(person.strikes) + values.amount}</dd></div>}
      {values.reason && <div><dt>Reason</dt><dd>{values.reason}</dd></div>}
    </dl>
    {action === 'fire' && <p className="pd-warning">This will release the rank and callsign. Badge #{person.badge} stays with this officer.</p>}
    {action === 'appoint' && <p>The server will assign a permanent badge or reuse this officer’s existing badge.</p>}
    {native && ['appoint', 'transfer', 'fire'].includes(action) && (jobSync
      ? <p>This updates the FiveM roster and the character’s saved job. Online players need the server hook for immediate changes. Otherwise, reload the character.</p>
      : <p>This updates the FiveM roster. Character jobs stay unchanged.</p>)}
    {websiteOnly ? <p>Only website records will change. Check Operations for message previews.</p> :
      ['appoint', 'fire', 'decline'].includes(action) && <p>
        {native && action === 'appoint'
          ? 'After FiveM confirms the assignment, a public notice goes to the PD response channel on Discord.'
          : 'This queues a public notice in the PD response channel on Discord.'} The notice mentions the account above and includes the IC name
        {action === 'decline' ? '. The reason stays private.' : ', department, rank and badge number. The callsign stays private.'}
      </p>}
    {!native && !websiteOnly && !game && action !== 'decline' && <p>The website saves the roster change. {gameReader
      ? 'FiveM records are read-only and will stay unchanged.' : 'FiveM sync is off.'}</p>}
  </div>;
}

export default function Personnel({ waiting, websiteOnly, game, native, jobSync, application, slot, slots, close, success, reload, sop }) {
  const { actorId, gameReader, access } = useContext(PDContext);
  const person = application || slot.officer;
  const linking = slot && canLink(slot);
  const [action, setAction] = useState(linking ? 'link' : '');
  const [values, setValues] = useState({
    department: '', rank: '', callsign: '', sex: '', citizenId: '',
    discordId: person.discordId || '', reason: '', amount: 1
  });
  const [review, setReview] = useState(false);
  const { submit, error, pending } = useCommand();
  const assigning = action === 'appoint' || action === 'transfer';
  const explain = action && !['appoint', 'link'].includes(action);
  const conflict = error?.status === 409;
  const update = changes => setValues(previous => ({ ...previous, ...changes }));
  const remaining = 3 - Number(person.strikes || 0);
  const own = actorId === values.discordId;
  const choices = application ? ['appoint', 'decline'] : [
    'transfer', ...(access.canManage ? ['strike'] : []), ...(access.canFire ? ['fire'] : [])
  ];
  const restricted = item => (item === 'strike' && remaining <= 0) || (item === 'appoint' && (waiting || !access.canHire)) ||
    (item === 'transfer' && (waiting || !access.canHire ||
      (gameReader && !access.legacy && !slots.some(s => s.canAssign === true && s.state === 'available'))));
  const allowed = linking ? action === 'link' : choices.includes(action) && !restricted(action);
  function commit() {
    if (!allowed || own) return;
    const { department, rank, callsign, sex, citizenId, discordId, amount } = values;
    const reason = values.reason.trim();
    const assignment = { department, rank, callsign };
    const character = game || jobSync ? { citizenId: linking && jobSync && person.citizenId ? person.citizenId : citizenId } : {};
    if (application) {
      const payload = action === 'appoint' ? { outcome: action, ...assignment, ...character, sex } : { outcome: action, reason };
      return submit('/interviews/' + encodeURIComponent(application.id), payload, success);
    }
    if (linking) {
      return submit('/link', {
        department: slot.department, rank: slot.rank, callsign: slot.callsign, discordId, ...character
      }, success);
    }
    const payload = {
      expectedCallsign: slot.callsign, expectedStrikes: Number(person.strikes), reason,
      ...(action === 'strike' ? { amount } : {}),
      ...(action === 'transfer' ? assignment : {})
    };
    return submit('/officers/' + encodeURIComponent(person.discordId) + '/' + action, payload, success);
  }
  return <Drawer eyebrow={application ? 'Interview result' : linking ? 'Account link' : 'Officer record'}
    title={person.icName} onClose={close} pending={pending}>
    {review ? <>
      <Confirmation websiteOnly={websiteOnly} game={game} native={native} jobSync={jobSync} action={action} person={person} slot={slot} values={values} />
      <Problem error={error} write retry={conflict ? reload : undefined} action="Reload records" />
      <div className="pd-actions">
        <button type="button" className={['decline', 'fire'].includes(action) ? 'pd-danger' : 'pd-btn'}
          disabled={pending || conflict || !allowed || own} onClick={commit}>
          {pending ? 'Saving…' : actions[action]} {action === 'appoint' ? <Send size={15} /> : <Check size={17} />}
        </button>
        <button type="button" className="pd-link" disabled={pending} onClick={() => setReview(false)}>Back to form</button>
      </div>
    </> : <form className="pd-form" autoComplete="off" onSubmit={e => { e.preventDefault(); if (!own && allowed) setReview(true); }}>
      <p className="pd-caption">{application ? (application.test ? 'Test interview' : 'Application #' + application.id) + ' · Discord ' + person.discordId :
        slot.department + ' · ' + slot.rank + ' · ' + slot.callsign + ' · Badge #' + person.badge}</p>
      {linking ? <label>Discord ID
        <input type="text" required pattern="[0-9]{17,20}" inputMode="numeric" autoComplete="off" maxLength={20}
          title="Enter a 17–20 digit Discord user ID" value={values.discordId} readOnly={!!person.discordId}
          onChange={e => update({ discordId: e.target.value.trim() })} />
      </label> : <label>{application ? 'Interview outcome' : 'Personnel action'}
        <select required value={action} onChange={e => { setAction(e.target.value); update({ reason: '', amount: 1 }); }}>
          <option value="">Choose {application ? 'outcome' : 'action'}</option>
          {choices.map(item =>
            <option value={item} key={item} disabled={restricted(item)}>{actions[item]}</option>
          )}
        </select>
      </label>}
      {gameReader && !access.legacy && !access.rankUnavailable && access.grade === null &&
        <p className="pd-warning">Check your Discord username and rank on the roster against the MDT before assigning a position.</p>}
      {!application && !linking && restricted('transfer') && <p className="pd-caption">No open position is available below your grade.</p>}
      {waiting && <p className="pd-warning">{native
        ? 'The FiveM roster is offline. You can still decline this interview.'
        : gameReader
        ? 'Appointments are paused until the FiveM write connection is restored.'
        : 'Appointments require a current FiveM roster. Retry after the game server connects.'}</p>}
      {assigning && <Assignment slots={slots} values={values} update={update} />}
      {(game || jobSync) && (linking || action === 'appoint') && (linking && jobSync && person.citizenId
        ? <p className="pd-caption">FiveM citizen ID · {person.citizenId}</p>
        : <><CitizenId value={values.citizenId} update={update} />
          <small>Confirm the character ID with the officer. A single Discord account can have several characters.</small></>)}
      {action === 'appoint' && <label>Roster sex
        <select required value={values.sex} onChange={e => update({ sex: e.target.value })}>
          <option value="">Choose sex</option><option value="M">M</option><option value="F">F</option>
        </select>
      </label>}
      {action === 'strike' && <label>Additional strikes
        <select value={values.amount} onChange={e => update({ amount: Number(e.target.value) })}>
          {[1, 2, 3].filter(n => n <= remaining).map(n =>
            <option key={n} value={n}>{n} ({Number(person.strikes) + n} of 3 total)</option>)}
        </select>
      </label>}
      {slot && !linking && sop && <a href={sop}
        className="pd-link" target="_blank" rel="noreferrer">Department SOP <ArrowUpRight size={14} /></a>}
      {slot && !linking && (remaining <= 0 || (action === 'strike' && values.amount === remaining)) &&
        <p className="pd-warning">Three strikes is the limit. Termination is a separate action.</p>}
      {explain && <label>Reason
        <textarea required minLength={3} maxLength={500} rows={4} value={values.reason}
          onChange={e => update({ reason: e.target.value })} />
        <small>{values.reason.length}/500</small>
      </label>}
      {own && <p role="alert" className="pd-warning">Ask another PD manager to handle your own record.</p>}
      <div className="pd-actions">
        <button className="pd-btn" type="submit" disabled={!allowed || own || (explain && values.reason.trim().length < 3)}>
          Review action <ArrowRight size={16} />
        </button>
        <button type="button" className="pd-link" onClick={close}>Cancel</button>
      </div>
    </form>}
  </Drawer>;
}
