'use strict';
// Build into an ignored directory. The server operator adds the pairing key separately.
const fs=require('node:fs'),path=require('node:path');
const esbuild=require('../../Frontend/node_modules/esbuild');
const target=path.resolve(__dirname,'../../.local/pd/server-package/lsr-pd');
fs.mkdirSync(target,{recursive:true});
for(const name of ['fxmanifest.lua','mapping.lua','server.lua','snapshot.lua']){
    fs.copyFileSync(path.join(__dirname,name),path.join(target,name));
}
esbuild.buildSync({entryPoints:[path.join(__dirname,'runtime.cjs')],bundle:true,platform:'node',
    format:'cjs',target:'node22',outfile:path.join(target,'mdt.js'),legalComments:'eof'});
console.log('Prepared server-only files in .local/pd/server-package/lsr-pd');
