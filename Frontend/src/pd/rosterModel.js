const departments = {
  SASP: 'San Andreas State Trooper Department',
  LSPD: 'Los Santos Police Department',
  BCSO: "Blaine County Sheriff's Office"
};

export const departmentName = key => departments[key] || key;
export const slotKey = slot => slot.department + '-' + slot.row;
export const unique = (rows, key) => [...new Set(rows.map(row => row[key]).filter(Boolean))];
export const canLink = slot => slot.canManageOfficer !== false && slot.linkable !== false && slot.state === 'reserved' && !!slot.callsign && !!slot.officer?.icName && !!slot.officer.badge &&
  (!slot.officer.citizenId || slot.linkable === true);
// A department appointment is complete even before the game bridge is enabled.
export const canManage = slot => slot.canManageOfficer !== false && slot.state === 'occupied' && !!slot.officer?.discordId;
export const needsGameLink = (slot, game) => game && canManage(slot) && !slot.officer.citizenId;

// Some rows in the old BCSO sheet contain team headers or row numbers in the name field.
export function isTeamPlaceholder(slot) {
  const person = slot.officer;
  return slot.department === 'BCSO' && !!person?.icName && !person.badge && !person.discordId && !person.citizenId &&
    !slot.legacyHandle && !person.sex && !slot.units?.length &&
    /^(?:team\s*-\s*[12]|(?:[1-9]|10)(?:\.0+)?)$/i.test(person.icName.trim());
}

// Only the FiveM position itself can establish an assignment. Characters can share callsigns.
export function gamePositionState(row) {
  if (row.icName.trim()) return 'Filled';
  if (!row.callsign.trim() || row.badge.trim() || /^reserved$/i.test(row.status.trim())) return 'Reserved';
  return 'Vacant';
}

export function filterSlots(slots, { department, rank, state, query }) {
  const text = query.trim().toLowerCase();
  return slots.filter(slot => {
    if ((department && department !== slot.department) || (rank && rank !== slot.rank) || (state && state !== slot.state)) return false;
    const officer = slot.officer;
    return !text || [slot.callsign, slot.department, slot.rank, officer?.icName, officer?.badge, officer?.discordId, officer?.citizenId]
      .some(value => value != null && String(value).toLowerCase().includes(text));
  });
}

export function available(slots, department, rank) {
  const open = slots.filter(s => s.canAssign !== false && s.state === 'available' && !s.officer && s.callsign);
  return {
    departments: unique(slots, 'department'),
    ranks: unique(slots.filter(s => s.department === department), 'rank'),
    options: open.filter(s => s.department === department && s.rank === rank).map(s => s.callsign),
    count: (d, r) => open.filter(s => s.department === d && (!r || s.rank === r)).length
  };
}

export function localDate(value) {
  if (!value || Number.isNaN(Date.parse(value))) return '';
  return new Date(value).toLocaleString('en-IN', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });
}
