// From Frontend, run "npm run build" then "node qa/pd.cjs". Uses Playwright's
// installed Chromium (npx playwright install chromium) or local Google Chrome.
// All requests are intercepted. Only the compiled dist directory and these
// fixtures are used. No application server or database credentials are needed.
// Build with VITE_PD_GAME_READER=true to exercise live read/write controls.
const {chromium}=require('playwright')
const {catalog}=require('../../Backend/pd/mdt/catalog.js')
const structure=require('../../Backend/pd/structure.json')
const assert=require('node:assert/strict')
const path=require('node:path')
const fs=require('node:fs')
;(async()=>{
 const root=process.env.PD_QA_DIST?path.resolve(process.env.PD_QA_DIST):path.resolve(__dirname,'../dist')
 if(!fs.existsSync(path.join(root,'index.html')))throw Error('Build the frontend before running PD checks.')
 const options={headless:true,args:['--disable-gpu','--disable-extensions','--mute-audio']}
 const b=await chromium.launch(options).catch(()=>chromium.launch({...options,channel:'chrome'}))
 try{
 const p=await b.newPage({viewport:{width:1366,height:830},serviceWorkers:'block'})
 p.setDefaultTimeout(15000)
 const origin='http://127.0.0.1:4780',base=origin+'/pd',errors=[],external=[],writes=[]
 let disconnected=true,deny=false,notLead=false,mdtDenied=false,feedDown=false,access
 const reader=process.env.VITE_PD_GAME_READER==='true'
 const requests=[]
 let writable=false,online=true,conflict=false,jobSync=false
 const slots=structure.map(s=>({...s,state:s.callsign?'available':'reserved',officer:null}))
 const officer={icName:'Test Officer',badge:1017,discordId:'100000000000000011',citizenId:'CIT_TEST11',strikes:1,sex:'M'}
 slots[0]={...slots[0],state:'occupied',officer}
 slots[2]={...slots[2],state:'reserved',officer:{...officer,icName:'Test Link',citizenId:null,discordId:null,badge:1014}}
 for(const [i,name] of [[4,'Demo Officer A'],[6,'Demo Officer B'],[7,'Demo Officer C'],[11,'Demo Officer D'],[12,'Demo Officer E']]) slots[i]={...slots[i],state:'occupied',officer:{...officer,icName:name,badge:1020+i,discordId:i===11?'100000000000000099':'1000000000000000'+String(i).padStart(2,'0'),strikes:i%3}}
 const record={id:'42',title:'Test report',subtitle:'Officer',status:'active',updatedAt:new Date().toISOString(),version:'abc',details:[{label:'Narrative',value:'Report details'}],values:{title:'Test report'}}
 const game={sheet:true,game:true,discord:true,rosterReady:true,pending:0}
 const position={id:1,revision:10,department:'LSPD',callsign:'100',rank:'Officer',icName:'',badge:'',units:[],status:''}
 const positions=[position,{...position,id:2,callsign:'101',status:'Reserved'},
  {...position,id:3,department:'BCSO',callsign:'102',icName:'Test Deputy',badge:'1047',units:['MPU'],managed:true}]
 const characters=[{icName:'Test Character',callsign:'100',rank:'Cadet',job:'police',badge:'310'}]
 const user={id:'100000000000000099',username:'Officer',roles:[],isPDLead:true,isPDManagement:true,inGuild:true}
 p.on('pageerror',e=>{console.log('ERROR',e.message);errors.push(e.message)})

 await p.addInitScript(()=>{if(location.protocol==='http:')sessionStorage.setItem('lsr.session','test-only')})
 await p.route('**/*',async route=>{
  const req=route.request(),u=new URL(req.url()),f=u.pathname
  const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'GET, POST, PATCH','Access-Control-Allow-Headers':'Authorization, Content-Type'}
  const json=(data,status=200)=>route.fulfill({json:data,status,headers})
  if(req.method()==='OPTIONS')return route.fulfill({status:204,headers})
  if(u.origin!==origin&&!f.startsWith('/api/')){external.push(u.origin);return route.abort()}
  if(f==='/api/auth/me')return json(notLead?{...user,isAdmin:true,isPDManagement:false}:user)
  if(f==='/api/management/pd'||f==='/api/management/staff'||f==='/api/management/ems')return json([])
  if(f==='/api/management/settings')return json([{form_name:'pd',is_open:true}])
  if(f.startsWith('/api/pd')){
   requests.push(f)
   assert.ok(!f.startsWith('/api/pd-feed/'))
   assert.equal(req.headers().authorization,'Bearer test-only')
   if(deny)return json({message:'Access lost',code:'pd_role_required'},403)
   if(f==='/api/pd/workspace')return json({workspace:'live',access})
   if(req.method()!=='GET'){
    const body=req.postDataJSON()
    writes.push({f,method:req.method(),body})
    if(f==='/api/pd/game-roster/1'){
     if(conflict)return json({message:'Position changed'},409)
     const {icName,badge,status,units}=body
     Object.assign(position,{icName,badge,status,units,revision:position.revision+1})
    }
    return json(f.includes('/mdt')?record:{message:'Saved successfully'})
   }
   if(mdtDenied&&f==='/api/pd/mdt')return json({code:"actor_unavailable",message:"Requires game identity"},403)
   if(reader&&f==='/api/pd/mdt'){
    const modules=catalog(['General'])
    if(access?.tier==='officer'&&access.grade===2){
     for(const m of modules){
      if(m.key!=='reports')delete m.createFields
      delete m.editFields
     }
    }
    return json({mode:writable?'department-edit':'department-read',configured:true,writable,modules})
   }
   if(f==='/api/pd/game-roster')return feedDown?json({message:'Roster unavailable'},503):
      json({positions,characters,writable,jobSync,updatedAt:new Date().toISOString()})
   if(reader&&f==='/api/pd/state')return json({
    slots:[{...position,row:5,state:'available',officer:null,canAssign:access?.canHire},slots[2],
    ...(access ? [{...position,row:6,callsign:'109',state:'available',canAssign:false,officer:null},
       {...slots[0],canManageOfficer:true},{...slots[4],canManageOfficer:false}] : []),
    ...['Team -1','team -2','1.0','10.0'].map((icName,row)=>({
      ...slots[2],department:'BCSO',row,officer:{icName,strikes:0}
    }))],applications:[{id:20,discordId:'200000000000000001',icName:'Test Applicant',submittedAt:new Date().toISOString()}],
    history:[],sync:{...game,game:false,websiteOnly:false,nativeRoster:writable,rosterReady:online,bridge:{online},
      jobSync,reviewCount:characters.filter(c=>c.syncStatus==='review').length}
   })
   if(reader&&f==='/api/pd/records')return json({version:1,tabs:[]})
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
  const file=path.join(root,['/pd','/job-dashboard'].includes(f)?'index.html':f)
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
  assert.equal(await rows.getByRole('button').count(),0)
  console.log('PD read-only feed checks passed.')

  writable=true
  await btn('Refresh roster');await btn('Edit FiveM position 100')
  const form=p.locator('.pd-form')
  const input=name=>form.getByLabel(name,{exact:false})
  await input('IC name').fill('Test Recruit');await input('Permanent badge').fill('1014')
  await input('Units').fill('MPU, HEAT');await input('Reason for change').fill('Roster fixture')
  assert.equal(await form.getByRole('button',{name:'Save to FiveM'}).isDisabled(),true)
  await input('Permanent badge').fill('1020');await input('Units').fill('MPU, mpu')
  assert.equal(await form.getByRole('button',{name:'Save to FiveM'}).isDisabled(),true)
  await input('Units').fill('MPU, HEAT')
  await shot('PD-Edit-position-320');await btn('Save to FiveM');await p.getByText('Test Recruit',{exact:true}).waitFor()
  assert.deepEqual(writes.at(-1),{method:'POST',f:'/api/pd/game-roster/1',body:{
    workspace:'live',revision:10,icName:'Test Recruit',badge:'1020',status:'Active',units:['MPU','HEAT'],reason:'Roster fixture'
  }})
  await btn('Edit FiveM position 102')
  assert.equal(await input('IC name').isEditable(),false)
  assert.equal(await input('Permanent badge').isEditable(),false)
  assert.equal(await form.getByText('Clear position').count(),0)
  await input('Service status').fill('Leave');await input('Reason for change').fill('Approved leave')
  await btn('Save to FiveM');await form.waitFor({state:'detached'})
  assert.equal(writes.at(-1).body.icName,'Test Deputy');assert.equal(writes.at(-1).body.badge,'1047')
  assert.equal(writes.at(-1).body.status,'Leave')
  await btn('Edit FiveM position 100')
  assert.equal(await input('Permanent badge').isEditable(),false)
  await btn('Clear position')
  await input('Reason for change').fill('Remove fixture')
  assert.equal(await form.getByRole('button',{name:'Confirm removal'}).isDisabled(),true)
  await form.getByRole('checkbox').check();await btn('Confirm removal');await form.waitFor({state:'detached'})
  assert.deepEqual(writes.at(-1).body,{workspace:'live',revision:11,icName:'',badge:'',status:'',units:[],reason:'Remove fixture'})
  await btn('Edit FiveM position 100');await input('IC name').fill('Test Recruit')
  await input('Permanent badge').fill('1020');await input('Reason for change').fill('Stale copy')
  conflict=true;await btn('Save to FiveM');await p.getByText('Position changed').waitFor()
  assert.equal(await form.getByRole('button',{name:'Save to FiveM'}).isDisabled(),true)
  conflict=false;await btn('Reload roster');await rows.first().waitFor()
  await btn('Police characters 1');assert.equal(await rows.getByRole('button').count(),0)
  await btn('Website records');await btn('Officers')
  assert.equal(await rows.getByText(/Edit officer|Assign officer|Status & units/).count(),0)
  await p.setViewportSize({width:1366,height:830})
  await tab('management');await p.getByText('Record result').click()
  const select=(i,key)=>form.locator('select').nth(i).selectOption(key)
  await select(0,'appoint');await select(1,'LSPD');await select(2,'Officer');await select(3,'100');await select(4,'F')
  assert.equal(await input('FiveM citizen ID').count(),0)
  await btn('Review action');await p.getByText(/After FiveM confirms/).waitFor();await btn('Appoint')
  await p.waitForSelector('.pd-confirmation')
  assert.deepEqual(writes.at(-1),{method:'POST',f:'/api/pd/interviews/20',body:{
    workspace:'live',outcome:'appoint',department:'LSPD',rank:'Officer',callsign:'100',sex:'F'
  }})
  online=false;await btn('Refresh management records');await p.getByText('Record result').click()
  assert.equal(await form.locator('option[value="appoint"]').isDisabled(),true)
  await select(0,'decline');await form.locator('textarea').fill('Test decline');await btn('Review action')
  await btn('Decline');await p.waitForSelector('.pd-confirmation')
  assert.deepEqual(writes.at(-1).body,{workspace:'live',outcome:'decline',reason:'Test decline'})
  await tab('mdt');await click('.pd-results button');await btn('Edit record')
  await form.locator('textarea').fill('Test addendum');await btn('Save to MDT');await p.waitForSelector('.pd-confirmation')
  assert.equal(writes.at(-1).method,'PATCH');assert.equal(writes.at(-1).f,'/api/pd/mdt/reports/42')
  assert.equal(writes.at(-1).body.version,record.version)
  await btn('Close');await btn('New record')
  await form.locator('input').fill('New test report');await form.locator('textarea').fill('Narrative')
  await select(0,'Incident Report');await select(1,'General');await btn('Save to MDT');await p.waitForSelector('.pd-confirmation')
  assert.equal(writes.at(-1).method,'POST');assert.equal(writes.at(-1).f,'/api/pd/mdt/reports')
  assert.deepEqual(errors,[]);assert.equal(writes.length,8)
  await btn('Close')
  online=true;jobSync=true
  Object.assign(characters[0],{citizenId:'CIT_REVIEW',syncStatus:'review',issue:'Rank conflicts with this position.'})
  characters.push({icName:'Test Deputy',callsign:'102',job:'police',rank:'Deputy',badge:'1047',citizenId:'CIT_MATCH',syncStatus:'matched'})
  positions[1].gradeAvailable=false
  Object.assign(positions[2],{managed:false,citizenId:'CIT_MATCH'})
  await tab('management');await btn('Review police characters')
  await p.getByText('Rank conflicts with this position.').waitFor()
  assert.equal(await rows.count(),1);assert.match(await rows.first().innerText(),/CIT_REVIEW/)
  await p.setViewportSize({width:320,height:568});await shot('PD-Review-320')
  await btn('Matched 1');assert.equal(await rows.count(),1)
  assert.match(await rows.first().innerText(),/CIT_MATCH/)
  await btn('All 2');assert.equal(await rows.count(),2)
  await p.locator('.pd-search input').fill('cit_review');assert.equal(await rows.count(),1)
  await btn('FiveM positions 3');await p.getByText('Job grade unavailable').waitFor()
  assert.equal(await p.getByRole('button',{name:'Edit FiveM position 101'}).count(),0)
  await btn('Edit FiveM position 102')
  assert.equal(await input('IC name').isEditable(),false)
  assert.equal(await form.getByText('Clear position').count(),0)
  await btn('Cancel');await btn('Edit FiveM position 100')
  await input('IC name').fill('Test Recruit');await input('Permanent badge').fill('1019')
  await input('Reason for change').fill('Existing officer')
  assert.equal(await form.getByRole('button',{name:'Save to FiveM'}).isDisabled(),true)
  await input('FiveM citizen ID').fill('CIT_NEW');await btn('Save to FiveM');await form.waitFor({state:'detached'})
  assert.equal(writes.at(-1).body.citizenId,'CIT_NEW')
  await p.setViewportSize({width:1366,height:830})
  await tab('management');await p.getByText('Record result').click()
  await select(0,'appoint');await select(1,'LSPD');await select(2,'Officer');await select(3,'100');await select(4,'F')
  assert.equal(await input('FiveM citizen ID').evaluate(field=>field.validity.valueMissing),true)
  await input('FiveM citizen ID').fill('CIT_HIRE')
  assert.equal(await form.evaluate(el=>el.checkValidity()),true)
  await btn('Review action');await p.locator('.pd-summary').getByText(/saved job/).waitFor()
  await p.locator('.pd-summary').getByText('CIT_HIRE').waitFor();await btn('Appoint')
  await p.waitForSelector('.pd-confirmation')
  assert.equal(writes.at(-1).body.citizenId,'CIT_HIRE')
  assert.deepEqual(errors,[]);assert.equal(writes.length,10)
  console.log('PD live roster, interviews and MDT checks passed. Simulated writes',writes.length)
  const loadTier=async(tier,grade,hash)=>{
    const management=tier==='management',hr=tier==='hr',canManage=management||hr
    Object.assign(user,{canAccessPD:true,isPDManagement:management,isPDHR:hr,isSALE:true,canManagePD:canManage,isPDLead:canManage})
    access={tier,grade,canManage,canFire:management,canHire:canManage&&grade!==null,canEditRoster:canManage&&grade!==null,canReviewApplications:canManage}
    await p.goto('about:blank')
    requests.length=0
    await go(hash)
    await p.waitForSelector('.pd-nav')
  }
  const noButton=async name=>assert.equal(await p.getByRole('button',{name,exact:true}).count(),0)
  await loadTier('officer',null,'#management?application=20')
  await rows.first().waitFor()
  assert.equal(await p.locator('.pd-nav a').count(),2)
  assert.equal(await rows.getByRole('button').count(),0)
  await noButton('Website records');await noButton('Interviews');await noButton('Applications')
  await tab('mdt');await p.waitForSelector('.pd-results')
  await noButton('New record')
  await click('.pd-results button');await p.waitForSelector('.pd-details');await noButton('Edit record')
  await btn('Close');mdtDenied=true;await btn('Refresh FiveM connection')
  await p.getByText('MDT access unavailable').waitFor()
  await tab('roster');await rows.first().waitFor();mdtDenied=false
  assert.equal(requests.some(f=>['/api/pd/state','/api/pd/records','/api/pd/operations'].includes(f)),false)
  await loadTier('officer',2,'#mdt')
  await btn('New record');await form.waitFor();await btn('Cancel')
  await click('.pd-results button');await p.waitForSelector('.pd-details');await noButton('Edit record')
  await btn('Close');await tab('roster');await rows.first().waitFor()
  assert.equal(await rows.getByRole('button').count(),0)
  console.log('Officer direct-link, read-only roster, MDT and missing character checks passed.')
  positions[0].canEdit=true;positions[2].canEdit=false
  await loadTier('hr',8,'#operations')
  await rows.first().waitFor()
  assert.equal(await p.locator('.pd-nav a').count(),3)
  await noButton('Website records');await noButton('Edit FiveM position 102')
  assert.equal(requests.includes('/api/pd/operations'),false)
  await btn('Edit FiveM position 100');await form.waitFor();await noButton('Clear position');await btn('Cancel')
  await tab('management');await btn('Officers')
  assert.equal(await p.getByText('Demo Officer A',{exact:true}).locator('..').locator('..').isDisabled(),true)
  await p.getByText('Test Officer',{exact:true}).click()
  assert.equal(await form.locator('option[value="transfer"]').count(),1)
  assert.equal(await form.locator('option[value="fire"]').count(),0)
  assert.equal(await form.locator('option[value="strike"]').count(),1)
  await select(0,'strike');await form.locator('textarea').fill('Training record')
  await btn('Review action');await p.waitForSelector('.pd-summary');await btn('Back to form')
  await btn('Cancel');await btn('Interviews 1')
  await p.getByText('Record result').click();await select(0,'appoint');await select(1,'LSPD');await select(2,'Officer')
  assert.equal(await form.locator('option[value="109"]').count(),0);await btn('Cancel')
  await btn('Applications');await p.getByRole('button',{name:'Police Dept'}).waitFor()
  await noButton('OPEN')
  await loadTier('hr',null,'#management?application=20')
  await form.waitFor()
  assert.equal(await form.locator('option[value="appoint"]').isDisabled(),true)
  assert.equal(await form.locator('option[value="decline"]').isDisabled(),false)
  await btn('Cancel')
  await loadTier('management',13,'#management?officers=1')
  await p.getByText('Test Officer',{exact:true}).click()
  assert.equal(await form.locator('option[value="fire"],option[value="strike"]').count(),2)
  await btn('Cancel')
  Object.assign(user,{canAccessPD:false,isSALE:false,isPDManagement:false,canManagePD:false,isPDLead:false,isAdmin:true})
  await p.goto(origin+'/job-dashboard');await p.getByRole('button',{name:'Staff Apps'}).waitFor();await noButton('Police Dept')
  await go('#management');await p.getByText('Restricted Access').waitFor()
  assert.deepEqual(errors,[]);assert.equal(writes.length,10)
  console.log('HR, grade boundaries, management and administrator PD isolation checks passed.')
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
