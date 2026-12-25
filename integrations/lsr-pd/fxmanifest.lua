fx_version 'cerulean'
game 'gta5'
server_only 'yes'
node_version '22'
description 'LSReborn PD roster receiver'
dependencies { 'oxmysql', 'ps-mdt' }
server_scripts { '@oxmysql/lib/MySQL.lua', 'mapping.lua', 'server.lua', 'snapshot.lua', 'mdt.js' }
