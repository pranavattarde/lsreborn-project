'use strict';

// Only a server-side opt-in can activate external personnel changes.
// The test data and its audit trail never enter a live worker's tables.
const websiteOnly = process.env.PD_WORKSPACE !== 'live';
const workspace = websiteOnly ? 'website' : 'live';
const table = name => (websiteOnly ? 'pd_web_' : 'pd_') + name;
module.exports = { websiteOnly, workspace, table };
