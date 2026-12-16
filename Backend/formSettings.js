const db = require('./db');

const settingsQuery = `SELECT f.form_name, f.is_open, f.type, s.server_mode
    FROM form_settings f JOIN server_settings s ON s.id = 1`;

// Preserve the original setting for admins but expose the effective open flag
// to older clients as well. Both values come from one consistent snapshot.
async function formSettings() {
    const [rows] = await db.query(settingsQuery);
    return rows.map(({ server_mode, ...row }) => {
        if (row.form_name !== 'whitelist') return row;
        return {
            ...row, serverMode: server_mode, configuredOpen: Boolean(row.is_open),
            is_open: server_mode === 'whitelisted' ? row.is_open : 0
        };
    });
}

module.exports = { formSettings, settingsQuery };
