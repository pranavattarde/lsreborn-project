// PD permissions come from guild roles. Site administrators still manage
// non-police departments through the normal staff dashboard.
export const canReviewPD = user => !!user?.inGuild &&
  (user.canManagePD === true || user.isPDManagement === true || user.isPDHR === true ||
    (Array.isArray(user.roles) && user.roles.includes('1585910327227318292')));
export const canOpenPD = user => !!user?.inGuild &&
  (user.canAccessPD === true || canReviewPD(user) || user.isSALE === true);
export const canReviewDepartments = user => !!(user?.isAdmin || canReviewPD(user) || user?.isEMSLead);

export function departmentAccess(user, rules) {
  const legacy = !rules && user?.isPDManagement === true;
  // The authenticated workspace can be newer than the profile used for
  // navigation. A verified grade limits assignments, never entry to the tab.
  const management = legacy || rules?.tier === 'management';
  const hr = rules?.tier === 'hr';
  const canManage = management || hr;
  return {
    tier: management ? 'management' : hr ? 'hr' : 'officer',
    grade: Number.isInteger(rules?.grade) ? rules.grade : null,
    rank: rules?.rank || '',
    rankUnavailable: rules?.rankUnavailable === true,
    legacy, canManage, management,
    canHire: legacy || (canManage && rules?.canHire === true),
    canFire: legacy || (management && rules?.canFire === true),
    canEditRoster: legacy || (canManage && rules?.canEditRoster === true),
    canReviewApplications: canManage
  };
}
