import { useState } from 'react';
import { Assignment } from './Personnel';
import { useCommand } from './api';
import { isLinked } from './rosterModel';
import { Drawer, Problem } from './shared';

export default function EditOfficer({ slot, data, close, success }) {
  const { pending, submit, error } = useCommand();
  const person = slot.officer;
  const linked = isLinked(slot);
  const repair = slot.state === 'reserved' && !person?.badge;
  const [values, setValues] = useState({
    source: slot.callsign, version: data.revision,
    callsign: slot.callsign, rank: slot.rank, department: slot.department,
    icName: person?.icName || '', sex: person?.sex || '', discordId: person?.discordId || '',
    citizenId: '', reason: '', confirmRepair: false
  });
  const update = changes => setValues(previous => ({ ...previous, ...changes }));
  const field = name => ({ value: values[name], onChange: e => update({ [name]: e.target.value }) });
  const choices = data.slots.map(s => s.callsign === slot.callsign ? { ...s, state: 'available', officer: null } : s);
  return <Drawer eyebrow={slot.department + ' · ' + slot.rank + ' · ' + slot.callsign}
    title={person ? 'Edit officer' : 'Assign officer'} pending={pending} onClose={close}>
    <form className="pd-form" autoComplete="off" onSubmit={event => {
      event.preventDefault();
      submit('/roster', values, success);
    }}>
      <p className="pd-caption">{person?.badge ? 'Permanent badge #' + person.badge :
        'An existing badge will be reused. New badges start at #' + data.nextBadge + '.'}
        {!linked && ' Save this officer here before transferring to another position.'}</p>
      {linked && <Assignment slots={choices} values={values} update={update} />}
      <div className="pd-pair">
        <label>IC name<input required maxLength={100} {...field('icName')} /></label>
        <label>Roster sex<select required {...field('sex')}>
          <option value="">Choose sex</option><option>M</option><option>F</option>
        </select></label>
      </div>
      <label>Discord ID
        <input {...field('discordId')} readOnly={!!person?.discordId} required={!data.websiteOnly}
          inputMode="numeric" pattern="[0-9]{17,20}" maxLength={20}
          placeholder={data.websiteOnly ? 'Leave blank for a test ID' : '17–20 digits'} />
        {slot.legacyHandle && <small>Imported account · {slot.legacyHandle}</small>}
      </label>
      {!linked && !data.websiteOnly && <label>FiveM citizen ID
        <input required maxLength={50} pattern="[A-Za-z0-9_\-]{1,50}" {...field('citizenId')} />
      </label>}
      {repair && <label className="pd-repair"><input type="checkbox" required checked={values.confirmRepair}
        onChange={e => update({ confirmRepair: e.target.checked })} />I verified this incomplete position and want to replace its placeholder details.</label>}
      <label>Reason for change<textarea required rows={3} minLength={3} maxLength={500} {...field('reason')} /></label>
      <Problem error={error} write />
      <div className="pd-actions">
        <button className="pd-btn" disabled={pending}>{pending ? 'Saving…' : 'Save officer'}</button>
        <button type="button" className="pd-link" disabled={pending} onClick={close}>Cancel</button>
      </div>
    </form>
  </Drawer>;
}
