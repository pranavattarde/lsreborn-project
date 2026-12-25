// From Frontend, run "npm run build" then "node qa/pd.cjs". Uses Playwright's
// installed Chromium (npx playwright install chromium) or local Google Chrome.
// All requests are intercepted. Only the compiled dist directory and these
// fixtures are used. No application server or database credentials are needed.
// Build with VITE_PD_GAME_READER=true to exercise the read-only feed instead.
const {chromium}=require('playwright')
const {catalog}=require('../../Backend/pd/mdt/catalog.js')
const structure=require('../../Backend/pd/structure.json')
const assert=require('node:assert/strict')
const path=require('node:path')
const fs=require('node:fs')
;(async()=>{
 const root=path.resolve(__dirname,'../dist')
 if(!fs.existsSync(path.join(root,'index.html')))throw Error('Build the frontend before running PD checks.')
 const options={headless:true,args:['--disable-gpu','--disable-extensions','--mute-audio']}
 const b=await chromium.launch(options).catch(()=>chromium.launch({...options,channel:'chrome'}))
 try{
 const p=await b.newPage({viewport:{width:1366,height:830},serviceWorkers:'block'})
 p.setDefaultTimeout(15000)
 const origin='http://127.0.0.1:4780',base=origin+'/pd',errors=[],external=[],writes=[]
 let disconnected=true,deny=false,notLead=false,mdtDenied=false,reader=false,feedDown=false
 const slots=structure.map(s=>({...s,state:s.callsign?'available':'reserved',officer:null}))
 const officer={icName:'Test Officer',badge:1017,discordId:'100000000000000011',citizenId:'CIT_TEST11',strikes:1,sex:'M'}
 slots[0]={...slots[0],state:'occupied',officer}
 slots[2]={...slots[2],state:'reserved',officer:{...officer,icName:'Test Link',citizenId:null,discordId:null,badge:1014}}
 for(const [i,name] of [[4,'Demo Officer A'],[6,'Demo Officer B'],[7,'Demo Officer C'],[11,'Demo Officer D'],[12,'Demo Officer E']]) slots[i]={...slots[i],state:'occupied',officer:{...officer,icName:name,badge:1020+i,discordId:i===11?'100000000000000099':'1000000000000000'+String(i).padStart(2,'0'),strikes:i%3}}
 const record={id:'42',title:'Test report',subtitle:'Officer',status:'active',updatedAt:new Date().toISOString(),version:'abc',details:[{label:'Narrative',value:'Report details'}],values:{title:'Test report'}}
 const game={sheet:true,game:true,discord:true,rosterReady:true,pending:0}
 const position={id:1,department:'LSPD',callsign:'100',rank:'Officer',icName:'',badge:'',units:[],status:''}
 const positions=[position,{...position,id:2,callsign:'101',status:'Reserved'},
  {...position,id:3,department:'BCSO',callsign:'102',icName:'Test Deputy',badge:'417',units:['MPU']}]
 const characters=[{icName:'Test Character',callsign:'100',rank:'Cadet',job:'police',badge:'310'}]
 const user={id:'100000000000000099',username:'Officer',roles:[],isPDLead:true,isPDManagement:true,inGuild:true}
 p.on('pageerror',e=>{console.log('ERROR',e.message);errors.push(e.message)})

 await p.addInitScript(()=>sessionStorage.setItem('lsr.session','test-only'))
 await p.route('**/*',async route=>{
  const req=route.request(),u=new URL(req.url()),f=u.pathname
  const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'GET, POST, PATCH','Access-Control-Allow-Headers':'Authorization, Content-Type'}
  const json=(data,status=200)=>route.fulfill({json:data,status,headers})
  if(req.method()==='OPTIONS')return route.fulfill({status:204,headers})
  if(u.origin!==origin&&!f.startsWith('/api/')){external.push(u.origin);return route.abort()}
  if(f==='/api/auth/me')return json(notLead?{...user,isAdmin:true,isPDManagement:false}:user)
  if(f.startsWith('/api/pd')){
   assert.equal(req.headers().authorization,'Bearer test-only')
   if(deny)return json({message:'Access lost'},403)
   if(f==='/api/pd/workspace')return json({workspace:'live'})
   if(req.method()!=='GET'){writes.push({f,method:req.method(),body:req.postDataJSON()});return json(f.includes('/mdt')?record:{message:'Saved successfully'})}
   if(f.startsWith('/api/pd-feed/')){
    assert.equal(u.origin,origin)
    reader=true
    if(f==='/api/pd-feed/mdt')return json({mode:'department-read',configured:true,writable:false,modules:catalog(['General'])})
    if(f==='/api/pd-feed/mdt/reports/42')return json(record)
    if(f.startsWith('/api/pd-feed/mdt/'))return json({items:[record],page:1,hasMore:false})
    if(f==='/api/pd-feed/game-roster')return feedDown?json({message:'Roster unavailable'},503):
      json({positions,characters,updatedAt:new Date().toISOString()})
   }
   if(reader&&f==='/api/pd/state')return json({
    slots:[slots[2],...['Team -1','team -2','1.0','10.0'].map((icName,row)=>({
      ...slots[2],department:'BCSO',row,officer:{icName,strikes:0}
    }))],applications:[],history:[],sync:{...game,game:false,websiteOnly:false}
   })
   if(reader&&f==='/api/pd/records')return json({version:1,tabs:[]})
   if(mdtDenied&&f==='/api/pd/mdt')return json({code:"actor_unavailable",message:"Requires game identity"},403)
   if(f==='/api/pd/mdt')return json({configured:!disconnected,writable:!disconnected,modules:catalog(['General'])})
   if(f==='/api/pd/mdt/reports/42')return json(record)
   if(f.startsWith('/api/pd/mdt/'))return json({items:[record],page:1,hasMore:false})
   if(f==='/api/pd/state')return json({
    slots:disconnected?structure.map(s=>({...s,state:'reserved',officer:null})):slots,
    applications:disconnected?[]:[{id:20,discordId:'200000000000000001',icName:'Test Applicant',submittedAt:new Date().toISOString()}],
    history:disconnected?[]:[{id:'1',icName:'Test Applicant',action:'appoint',createdAt:new Date().toISOString(),actorId:'1',delivery:{game:'sent',sheet:'blocked',discord:null},issues:{sheet:'Fix mapping'}}],
    sync:disconnected?{rosterReady:false,pending:0}:game,nextBadge:1018
   })
   return json({error:'unhandled '+f},500)
  }
  const file=path.join(root,f==='/pd'?'index.html':f)
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.abort()
  return route.fulfill({path:file})
 })
 const go=async hash=>{await p.goto(base+hash,{waitUntil:'domcontentloaded'});await p.waitForTimeout(740);await p.evaluate(()=>document.fonts.ready)}
 const click=s=>p.locator(s).first().click(),tab=name=>click('.pd-nav a[href="#'+name+'"]'),btn=name=>p.getByRole('button',{name,exact:true}).first().click()
 const wait=t=>p.waitForTimeout(t)
 async function shot(name){
  await wait(430)
  const overflow=await p.evaluate(()=>({doc:document.body.scrollWidth-innerWidth,root:document.querySelector('.pd-shell')?.scrollWidth-innerWidth}))
  console.log(name,overflow)
  assert.equal(overflow.doc,0)
 }
 await go('')
 await p.waitForSelector('.pd-offline,.pd-results')
 if(reader){
  assert.equal(await p.getByRole('button',{name:'New record'}).count(),0)
  await click('.pd-results button');await p.waitForSelector('.pd-details')
  assert.equal(await p.getByRole('button',{name:'Edit record'}).count(),0)
  await btn('Close');await tab('roster');await p.waitForSelector('.pd-table')
  const rows=p.locator('.pd-table tbody tr')
  assert.equal(await rows.count(),3)
  assert.equal(await p.getByText('Test Character').count(),0)
  for(const state of ['Filled','Reserved','Vacant'])assert.equal(await rows.locator('[data-title="Position"]').getByText(state).count(),1)
  await btn('LSPD 2');assert.equal(await rows.count(),2)
  await btn('Reset filters');await p.locator('.pd-search input').fill('mpu')
  assert.equal(await rows.count(),1);assert.match(await rows.first().innerText(),/Test Deputy/)
  await btn('Police characters 1');assert.equal(await rows.count(),1)
  await p.locator('.pd-search input').fill('#310');assert.match(await rows.first().innerText(),/Test Character/)
  await p.setViewportSize({width:320,height:568});await shot('PD-Characters-320')
  await btn('FiveM positions 3');await shot('PD-Positions-320')
  await btn('Website records');await btn('Training');await p.getByText('This section has not been imported').waitFor()
  await tab('management');await btn('Officers')
  assert.equal(await p.locator('.pd-results li').count(),1)
  await p.getByText('Link Discord',{exact:true}).waitFor()
  feedDown=true;await tab('roster');await p.getByRole('alert').waitFor()
  assert.equal(await rows.count(),0)
  feedDown=false;await btn('Retry');await rows.first().waitFor()
  assert.equal(await rows.count(),3)
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[])
  console.log('PD read-only feed checks passed.')
  return
 }
 await p.waitForSelector('.pd-offline')
 await shot('PD-MDT')
 await tab('roster'); await p.waitForSelector('.pd-table')
 await shot('PD-Roster')
 await tab('management');await p.waitForSelector('.pd-connections')
 await shot('PD-Management')
 for(const [width,height] of [[390,844],[320,568]]){
  await p.setViewportSize({width,height})
  await tab('mdt');await shot('PD-MDT-'+width)
  await tab('roster');await shot('PD-Roster-'+width)
  await tab('management');await shot('PD-Management-'+width)
 }
 disconnected=false
 await p.setViewportSize({width:1366,height:830})
 await tab('mdt');await p.waitForSelector('.pd-results')
 await shot('PD-MDT-fixture')
 await click('.pd-results button')
 await p.waitForSelector('.pd-details')
 await btn('Edit record');await p.waitForSelector('.pd-form')
 const fields=await p.locator('.pd-form label').allTextContents()
 console.log('fields',fields)
 await p.locator('.pd-form textarea').first().fill('Testing addendum')
 await btn('Save to MDT');await p.waitForSelector('.pd-confirmation')
 assert.equal(writes.at(-1).method,'PATCH')
 assert.equal(writes.at(-1).body.version,'abc')
 await btn('Close')
 await tab('roster');await btn('LSPD '+structure.filter(s=>s.department==='LSPD').length)
 await p.locator('.pd-departments').scrollIntoViewIfNeeded()
 await p.evaluate(()=>scrollTo(0,430));await shot('PD-Roster-fixture')
 await btn('All '+structure.length)
 await btn('Manage Test Officer')
 await p.locator('.pd-form select').first().selectOption('strike')
 await p.locator('.pd-form select').last().selectOption('2')
 await p.locator('.pd-form textarea').fill('Test only')
 await btn('Review action');await btn('Issue strikes')
 await p.waitForSelector('.pd-confirmation')
 assert.equal(writes.at(-1).body.amount,2)
 assert.equal(writes.at(-1).body.expectedStrikes,1)
 for(const [action,confirm] of [['transfer','Change assignment'],['fire','Terminate service']]){
    await tab('roster');await btn('Manage Test Officer')
    await p.locator('.pd-form select').first().selectOption(action)
    if(action==='transfer'){
      await p.locator('.pd-form select').nth(1).selectOption('SASP')
      await p.locator('.pd-form select').nth(2).selectOption(slots[1].rank)
      await p.locator('.pd-form select').nth(3).selectOption(slots[1].callsign)
    }
    await p.locator('.pd-form textarea').fill('Testing only')
    await btn('Review action')
    await btn(confirm);await p.waitForSelector('.pd-confirmation')
    const last=writes.at(-1)
    assert.equal(last.f,'/api/pd/officers/'+officer.discordId+'/'+action)
    assert.equal(last.body.expectedCallsign,slots[0].callsign)
    assert.equal(last.body.expectedStrikes,1)
    assert.equal(last.body.reason,'Testing only')
 }
 await tab('roster');await btn('Link Test Link')
 await p.locator('.pd-form input').first().fill('100000000000000123')
 await p.locator('.pd-form input').last().fill('TEST_77')
 await btn('Review action');await p.waitForSelector('.pd-summary');await btn('Link officer')
 await p.waitForSelector('.pd-confirmation')
 assert.equal(writes.at(-1).f,'/api/pd/link')
 await tab('mdt')
 await go('#management?application=20')
 await p.waitForSelector('.pd-form')
 const select=(i,key)=>p.locator('.pd-form select').nth(i).selectOption(key)
 await select(0,'appoint')
 await select(1,'SASP')
 await select(2,slots[1].rank)
 assert.equal(await p.locator('.pd-form select').nth(3).inputValue(),'')
 await select(3,slots[1].callsign)
 await select(1,'LSPD')
 assert.equal(await p.locator('.pd-form select').nth(3).inputValue(),'')
 const picked=slots.find(s=>s.department==='LSPD'&&s.state==='available')
 await select(2,picked.rank);await select(3,picked.callsign)
 await p.locator('.pd-form input').fill('TEST_19')
 await select(4,'M')
 await shot('PD-interview-fixture')
 await btn('Review action')
 await p.waitForSelector('.pd-summary')
 await btn('Appoint');await p.waitForSelector('.pd-confirmation')
 assert.equal(writes.at(-1).body.callsign,picked.callsign)
 assert.equal(writes.at(-1).f,'/api/pd/interviews/20')
 await btn('Activity');await btn('Retry blocked deliveries')
 await wait(340);assert.equal(writes.at(-1).f,'/api/pd/events/1/retry')
 await btn('Interviews 1');await click('.pd-results button');await select(0,'decline')
 await p.locator('.pd-form textarea').fill('Decline for testing only');await btn('Review action');await btn('Decline')
 await p.waitForSelector('.pd-confirmation')
 assert.deepEqual(writes.at(-1).body,{workspace:'live',outcome:'decline',reason:'Decline for testing only'})
 mdtDenied=true
 await tab('mdt')
 await p.waitForSelector('.pd-empty')
 assert.equal(await p.locator('.pd-nav').count(),1)
 mdtDenied=false
 await btn('Retry MDT')
 await p.waitForSelector('.pd-results')
 await tab('roster')
 deny=true
 await tab('mdt')
 await p.waitForSelector('.pd-empty')
 assert.equal(await p.locator('.pd-nav').count(),0)
 console.log('Role revoke OK')
 notLead=true;deny=false
 await p.reload();await wait(800)
 assert.equal(await p.locator('.pd-shell').count(),0)
 console.log('Admin-only denied OK')
 assert.deepEqual(errors,[])
 console.log('PD checks passed. Simulated writes',writes.length,'External assets blocked',external.length)
 }finally{await b.close()}
})()
