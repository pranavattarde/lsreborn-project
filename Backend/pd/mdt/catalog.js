'use strict';

// Projections follow the SELECTs in ps-mdt 3.1.3 server/backend/*.lua.
// Only constants below are SQL. All dynamic values use bound parameters.
const field = (key, label, maxLength, required = false) =>
    ({ key, label, type: maxLength > 255 ? 'textarea' : 'text', required, maxLength });
const select = (key, label, options) => ({ key, label, type: 'select', options, required: true });
const title = field('title', 'Title', 120, true);
const shortTitle = field('title', 'Title', 100, true);
const notes = field('notes', 'Notes', 4000);
const cases = [shortTitle, field('summary', 'Summary', 6000),
    select('priority', 'Priority', ['medium', 'low', 'high']),
    select('status', 'Status', ['open', 'in_progress', 'closed'])];
const evidence = [shortTitle, field('type', 'Evidence type', 50, true),
    field('serial', 'Serial number', 100), field('location', 'Location', 100), notes];
const bulletin = [field('content', 'Bulletin', 1000, true)];
const charName = table => "TRIM(CONCAT_WS(' ', JSON_UNQUOTE(JSON_EXTRACT(" + table +
    ".charinfo,'$.firstname')), JSON_UNQUOTE(JSON_EXTRACT(" + table + ".charinfo,'$.lastname'))))";

// Restrict report and linked-record visibility just as getReports does. A
// manager's web login alone cannot claim a citizen, department or domain.
function canViewReport(id) {
    return '(NOT EXISTS (SELECT 1 FROM mdt_reports_restrictions r WHERE r.reportid = ' + id +
        ') OR EXISTS (SELECT 1 FROM mdt_reports_restrictions r WHERE r.reportid = ' + id +
        " AND ((r.type='jobtype' AND r.identifier='leo') OR (r.type='job' AND r.identifier=?)" +
        " OR (r.type='citizenid' AND r.identifier=?))))";
}
const byActor = actor => [actor.job, actor.citizenId];
const hasReport = ref => '(EXISTS (SELECT 1 FROM mdt_reports m WHERE m.id=' + ref + ' AND ' + canViewReport('m.id') + '))';

const modules = {
    reports: {
        label: 'Reports', from: 'mdt_reports d',
        columns: 'd.id,d.title,d.type,d.authorplaintext,COALESCE(d.dateupdated,d.datecreated) AS changed',
        extra: 'd.contentplaintext,d.contentyjs,d.author',
        search: 'd.id,d.title,d.type,d.authorplaintext,d.contentplaintext', order: 'd.id DESC',
        scope: canViewReport('d.id'), bind: byActor,
        summary: r => [r.title, r.authorplaintext, r.type],
        details: { type: 'Report type', authorplaintext: 'Author', contentplaintext: 'Narrative' },
        createFields: [title, select('type', 'Report type', ['Incident Report', 'Traffic Report',
            'Investigation Report', 'Arrest Report', 'Evidence Report']),
        field('content', 'Narrative', 10000, true), select('tag', 'Report tag', [])],
        // Append a signed addendum. Never flatten the native editor or replace its linked records.
        editFields: [title, field('addendum', 'Append a signed addendum', 4000)]
    },
    cases: {
        label: 'Cases', from: 'mdt_cases d',
        columns: 'd.id,d.title,d.case_number,d.priority,d.status,d.updated_at AS changed',
        extra: 'd.summary,d.assigned_department,d.created_by_name',
        search: 'd.id,d.title,d.case_number,d.summary,d.created_by_name', order: 'd.updated_at DESC,d.id DESC',
        scope: 'd.assigned_department=?', bind: a => [a.job],
        summary: r => [r.title, [r.case_number, r.priority].join(' · '), r.status],
        details: { case_number: 'Case', assigned_department: 'Department', created_by_name: 'Opened by',
            priority: 'Priority', summary: 'Summary' },
        createFields: cases, editFields: cases
    },
    bolos: {
        label: 'BOLOs', from: 'mdt_bolos d',
        columns: 'd.id,d.subject_name,d.subject_id,d.type,d.status,d.reportId',
        extra: 'd.notes', search: 'd.id,d.subject_name,d.subject_id,d.type,d.reportId,d.notes',
        order: "(d.status='active') DESC,d.id DESC",
        scope: '(d.reportId IS NULL OR ' + hasReport('d.reportId') + ')', bind: byActor,
        summary: r => [r.subject_name, [r.type, r.subject_id].filter(Boolean).join(' · '), r.status],
        details: { subject_id: 'Subject ID', type: 'Type', reportId: 'Report', notes: 'Notes' },
        createFields: [select('type', 'Type', ['citizen','vehicle','weapon','property','other']),
            field('subject_name', 'Subject name', 120, true), field('subject_id', 'Subject ID or plate', 48, true),
            field('reportId', 'Report ID', 15, true), notes],
        editFields: [select('status', 'Status', ['active','inactive','resolved']), notes]
    },
    warrants: {
        label: 'Active warrants', from: 'mdt_reports_warrants d LEFT JOIN players p ON ' +
            'p.citizenid COLLATE utf8mb4_general_ci = d.citizenid COLLATE utf8mb4_general_ci',
        id: "CONCAT(d.reportid,':',d.citizenid)",
        columns: "CONCAT(d.reportid,':',d.citizenid) AS id,d.reportid,d.citizenid,d.expirydate," +
            charName('p') + ' AS subject',
        extra: 'd.felonies,d.misdemeanors,d.infractions',
        search: 'd.reportid,d.citizenid,' + charName('p'), order: 'd.expirydate,d.reportid,d.citizenid',
        scope: 'd.expirydate>=NOW() AND ' + hasReport('d.reportid'), bind: byActor,
        summary: r => [r.subject || r.citizenid, 'Report #' + r.reportid, 'active'],
        details: { citizenid: 'Citizen ID', expirydate: 'Expires', felonies: 'Felonies',
            misdemeanors: 'Misdemeanors', infractions: 'Infractions' }
    },
    citizens: {
        label: 'Citizens', from: 'players d LEFT JOIN mdt_profiles p ON ' +
            'p.citizenid COLLATE utf8mb4_general_ci = d.citizenid COLLATE utf8mb4_general_ci',
        id: 'd.citizenid',
        columns: 'd.citizenid AS id,' + charName('d') + " AS fullname,JSON_UNQUOTE(JSON_EXTRACT(d.job,'$.label')) AS job",
        extra: "p.id AS profile_id,p.notes,JSON_UNQUOTE(JSON_EXTRACT(d.charinfo,'$.birthdate')) AS dob," +
            "JSON_UNQUOTE(JSON_EXTRACT(d.charinfo,'$.phone')) AS phone",
        search: 'd.citizenid,' + charName('d'), order: 'd.citizenid',
        summary: r => [r.fullname || r.id, r.id, r.job],
        details: { id: 'Citizen ID', dob: 'Date of birth', phone: 'IC phone', job: 'Occupation', notes: 'Profile notes' },
        editFields: [notes]
    },
    vehicles: {
        label: 'Vehicles', from: 'player_vehicles d',
        columns: 'd.id,d.plate,d.vehicle,d.citizenid,d.mdt_vehicle_status AS status,d.mdt_vehicle_stolen AS stolen',
        extra: 'd.mdt_vehicle_points AS points,d.mdt_vehicle_information AS information',
        search: 'd.id,d.plate,d.vehicle,d.citizenid', order: 'd.plate,d.id',
        summary: r => [r.plate, r.vehicle, Number(r.stolen) ? 'stolen' : r.status],
        details: { citizenid: 'Owner ID', vehicle: 'Vehicle', points: 'Points', information: 'MDT notes' },
        editFields: [field('information', 'Vehicle notes', 2000)]
    },
    weapons: {
        label: 'Weapons', from: 'mdt_weapons d',
        columns: 'd.id,d.serial,d.owner,d.weaponClass,d.weaponModel,d.scratched',
        extra: 'd.information', search: 'd.serial,d.owner,d.weaponClass,d.weaponModel', order: 'd.id DESC',
        summary: r => [r.weaponModel || r.serial, r.serial, Number(r.scratched) ? 'scratched' : r.weaponClass],
        details: { serial: 'Serial', owner: 'Owner ID', weaponClass: 'Class', information: 'Information' }
    },
    evidence: {
        label: 'Evidence', from: 'mdt_evidence_items d',
        columns: 'd.id,d.title,d.type,d.stored,d.updated_at AS changed',
        extra: 'd.serial,d.case_id,d.report_id,d.last_holder,d.location,d.notes',
        search: 'd.title,d.serial,d.type,d.location,d.case_id,d.report_id', order: 'd.id DESC',
        scope: '(d.report_id IS NULL OR ' + hasReport('d.report_id') + ') AND (d.case_id IS NULL OR EXISTS ' +
            '(SELECT 1 FROM mdt_cases c WHERE c.id=d.case_id AND c.assigned_department=?))',
        bind: a => [...byActor(a), a.job],
        summary: r => [r.title, r.type, Number(r.stored) ? 'stored' : 'collected'],
        details: { case_id: 'Case', report_id: 'Report', serial: 'Serial', location: 'Location',
            last_holder: 'Last holder', notes: 'Notes' },
        createFields: [...evidence, field('case_id', 'Case ID', 15), field('report_id', 'Report ID', 15)],
        editFields: evidence
    },
    charges: {
        label: 'Penal code', from: 'mdt_penal_codes d', id: 'd.code',
        columns: 'd.code AS id,d.label,d.charge_class',
        extra: 'd.description,d.months,d.fine', search: 'd.code,d.label,d.description', order: 'd.code',
        summary: r => [r.label, r.id, r.charge_class],
        details: { id: 'Code', description: 'Description', months: 'Months', fine: 'Fine' }
    },
    bulletins: {
        label: 'Dashboard bulletins', from: 'mdt_bulletins d', columns: 'd.id,d.content',
        search: 'd.content', order: 'd.id DESC',
        summary: r => [r.content.slice(0, 84), 'Bulletin #' + r.id, ''],
        details: { content: 'Bulletin' }, createFields: bulletin, editFields: bulletin
    },
    sop: {
        label: 'SOP', from: 'mdt_sop_sections d JOIN mdt_sop_categories c ON c.id=d.category_id',
        columns: 'd.id,d.title,c.title AS category,c.job', extra: 'd.content',
        search: 'd.title,c.title,d.content', order: 'c.sort_order,d.sort_order,d.id',
        scope: 'c.job=?', bind: a => [a.job],
        summary: r => [r.title, r.category, r.job],
        details: { category: 'Section', content: 'Procedure' }
    }
};

function catalog(tags = []) {
    return Object.entries(modules).map(([key, { label, createFields, editFields }]) => ({
        key, label, editFields,
        createFields: key === 'reports'
            ? tags.length ? createFields.map(f => f.key === 'tag' ? { ...f, options: tags } : f) : undefined
            : createFields
    }));
}

module.exports = { modules, catalog, charName };
