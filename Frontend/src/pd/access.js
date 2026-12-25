// PD permissions come from guild roles. Site administrators still manage
// non-police departments through the normal staff dashboard.
export const canReviewPD = user => !!user?.inGuild &&
  (user.canManagePD ?? (user.isPDManagement === true || user.isPDHR === true)) === true;
export const canOpenPD = user => !!user?.inGuild &&
  (user.canAccessPD ?? (canReviewPD(user) || user.isSALE === true)) === true;
export const canReviewDepartments = user => !!(user?.isAdmin || canReviewPD(user) || user?.isEMSLead);

export function departmentAccess(user, rules) {
  const legacy = !rules && user?.isPDManagement === true;
  const management = legacy || (rules?.tier === 'management' && user?.isPDManagement === true);
  const hr = rules?.tier === 'hr' && canReviewPD(user);
  const canManage = legacy || ((management || hr) && rules?.canManage === true);
  return {
    tier: management ? 'management' : hr ? 'hr' : 'officer',
    grade: Number.isInteger(rules?.grade) ? rules.grade : null,
    rank: rules?.rank || '',
    legacy, canManage, management,
    canHire: legacy || (canManage && rules?.canHire === true),
    canFire: legacy || (management && rules?.canFire === true),
    canEditRoster: legacy || (canManage && rules?.canEditRoster === true),
    canReviewApplications: legacy || (canManage && rules?.canReviewApplications === true)
  };
}
