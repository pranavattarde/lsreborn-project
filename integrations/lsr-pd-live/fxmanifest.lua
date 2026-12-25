fx_version 'cerulean'
game 'gta5'
server_only 'yes'
description 'LSReborn PD saved job to active character synchronizer'
dependency 'oxmysql'
server_scripts { '@oxmysql/lib/MySQL.lua', 'server.lua' }
