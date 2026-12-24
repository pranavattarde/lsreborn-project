fx_version 'cerulean'
game 'gta5'
server_only 'yes'
description 'LSReborn PD roster receiver'
dependencies { 'oxmysql', 'ps-mdt' }
server_scripts { '@oxmysql/lib/MySQL.lua', 'mapping.lua', 'server.lua' }
