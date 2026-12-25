const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const http = require("node:http")
const {chromium}=require("playwright")
const root = path.resolve(__dirname, "../dist")
const policy = fs.readFileSync(path.join(root, '_headers'), 'utf8').split('Content-Security-Policy: ')[1].split('\n')[0]
const server=http.createServer((req,res)=>{
 res.setHeader('Content-Security-Policy', policy)
 const route=new URL(req.url,"http://localhost").pathname
 let file=path.join(root,route)
 if(!file.startsWith(root+path.sep) || !path.extname(file))file=path.join(root,"index.html")
 if(!fs.existsSync(file)) return res.writeHead(404).end()
 res.writeHead(200,{"Content-Type":({".html":"text/html",".css":"text/css",".js":"application/javascript",".png":"image/png",".gif":"image/gif",".svg":"image/svg+xml"})[path.extname(file)]||"application/octet-stream"})
 fs.createReadStream(file).on("error",()=>res.destroy()).pipe(res)
})
const answers = "I stayed at the harbor every morning before my first day of work. ".repeat(16).trim()
const reports={words:208,aiStyle:17,overlap:12,matches:[{name:"Fixture Rulebook",url:"https://example.test/",matchedWords:25}],sourceCount:4}
const scenarioReport={...reports,words:16,aiStyle:7,overlap:6}
const prompts=type=>[
  {id:type+"-025",prompt:"How would you involve a new player in a "+type+" scene?"},
  {id:type+"-002",prompt:"What happens after your character makes a mistake in the "+type+" scene?"}
]
const scenarioText=id=>"My character would listen to the visitor first and help them find a role in the scene. "+id
const reviewed=prompts("review")[0]
const submittedAt="2026-12-01T11:02:03Z"
const app={id:1,characterName:"Fixture Reviewer",characterAge:30,irlAge:24,irlName:"Test",submittedAt,backstory:answers,discordId:"110000000000000001",questions:JSON.stringify({experience:"Experience",foundUs:"Local",[reviewed.prompt]:scenarioText(reviewed.id)}),originality:JSON.stringify({backstory:reports,[reviewed.prompt]:scenarioReport}),status:"pending"}
const job={id:2,character_name:"Fixture Citizen",submitted_at:submittedAt,discord_id:"110000000000000003",irl_age:22,irl_name:"Sample",responses:JSON.stringify({experience:"Fixture Long form experience",[reviewed.prompt]:scenarioText(reviewed.id)}),originality:JSON.stringify({experience:reports,[reviewed.prompt]:scenarioReport}),status:"pending"}
const session="T".repeat(43)
const fixture={id:"110000000000000000",username:"Fixture",isAdmin:true,isStaff:true,isWhitelisted:false,inGuild:true,roles:[]}
const questions=Array.from({length:15},(_,i)=>({question:"Question "+(i+1),options:["Yes","No"]}))
const errors=[], unknown=[],overflow=[]
let browser,base
async function run(width){
 const statuses={whitelist:{type:"form",is_open:1,configuredOpen:true,serverMode:"whitelisted"},pd:{is_open:1},staff:{is_open:1},ems:{is_open:1}}
 const ctx=await browser.newContext({viewport:{width,height:880},deviceScaleFactor:1,serviceWorkers:"block",hasTouch:width<600})
 let user={...fixture}, joined=false, failDb=false, failQuiz=true, failPrompts=false, reversePrompts=false, emptyPrompts=false, posts=[]
 const trailerUrl="https://lsreborn.in/Media/lsreborn-v2.mp4"
 let trailerGate=Promise.withResolvers(), trailerRequests=0
 await ctx.route("**/*",async route=>{
   const req=route.request(), url=new URL(req.url()), p=url.pathname
   if (url.origin===base&&!p.startsWith("/api/"))return route.continue()
   const headers={"Access-Control-Allow-Origin":base,"Access-Control-Allow-Headers":"Content-Type, Authorization","Access-Control-Allow-Methods":"GET, POST, PUT, DELETE, OPTIONS"}
   if(req.method()==="OPTIONS")return route.fulfill({status:204,headers})
   // Keep the native player mounted for inspection, then exercise its real error event.
   if(req.url()===trailerUrl){
     if(req.resourceType()==="media")trailerRequests++
     await trailerGate.promise
     return route.fulfill({status:404,headers})
   }
   if(url.origin==="https://www.youtube-nocookie.com")return route.fulfill({status:200,contentType:"text/html",body:"<!doctype html><title>Player</title>"})
   if(!p.startsWith("/api/"))return route.fulfill({status:200,body:"",headers})
   function send(json,status=200){return route.fulfill({json,status,headers})}
   if(p==="/api/forms/availability")return send({serverMode:statuses.whitelist.serverMode,
     ...Object.fromEntries(Object.entries(statuses).map(([key,value])=>[key,!!value.is_open]))})
   if(!["/api/status","/api/streams","/api/catalog"].includes(p)&&req.headers().authorization!=="Bearer "+session)errors.push([width,"missing session",p])
   if(req.method()==="POST")posts.push({p,json:req.postDataJSON()})
   if(p==="/api/auth/me")return send(user)
   if(p==="/api/auth/logout")return send({})
   if(p==="/api/status")return send({players:45,maxPlayers:128,online:true})
   if(p==="/api/catalog")return send([{id:1,name:"Test car",currency:"LSR_COINS",price_coins:25,category:"Vehicles",description:"Description",image_url:base+"/Media/PD_Fleet_1.png"}])
   if(p==="/api/streams")return send({streams:[{id:"Xr3GZDRQ1lo",isLive:true,title:"Fixture streamer",channelTitle:"Test channel",thumbnail:base+"/Media/PD_Fleet_1.png"}]})
   if(p==="/api/queue/status")return send({inQueue:joined,eligible:["normal"],position:1,total:1,type:"normal"})
   if(p==="/api/queue/join"||p==="/api/queue/leave"){joined=p.endsWith("join");return send({})}
   if(p==="/api/forms/all-status")return failDb?send({message:"DB unavailable"},503):send(statuses)
   if(p.startsWith("/api/forms/status/"))return send({status:null})
   if(p.startsWith("/api/forms/prompts/")){
     if(failPrompts)return send({},503)
     const assigned=emptyPrompts?[]:prompts(p.split("/").at(-1))
     return send({questions:reversePrompts?assigned.reverse():assigned})
   }
   if(p==="/api/forms/quiz")return send({attemptId:"sample",questions})
   if(p==="/api/forms/submit/whitelist"&&failQuiz){failQuiz=false;return send({},503)}
   if(p==="/api/forms/submit/whitelist")return send({score:15,total:15,passed:true,message:"Quiz processed successfully."})
   if(p.startsWith("/api/forms/submit/"))return send({success:true},201)
   if(p==="/api/analysis")return send(req.postDataJSON().text.startsWith("My character would")?scenarioReport:reports)
   if(p==="/api/applications")return req.method()==="POST"?send({message:"Received."},201):send([app])
   if(p==="/api/management/settings")return send(Object.entries(statuses).map(([form_name,data])=>({form_name,...data})))
   if(p==="/api/management/settings/server-mode"&&req.method()==="POST"){
     const {serverMode}=req.postDataJSON()
     if(!user.isAdmin)return send({},403)
     statuses.whitelist.serverMode=serverMode
     statuses.whitelist.is_open=Number(serverMode==="whitelisted"&&statuses.whitelist.configuredOpen)
     return send({serverMode,success:true})
   }
   if(p==="/api/management/audit")return send([])
   if(p.startsWith("/api/management/"))return send([job])
   unknown.push(p);return send({},404)
 })
 const page=await ctx.newPage()
 page.on("pageerror",e=>errors.push([width,page.url(),e.message]))
 page.on("console",m=>{if(m.type()==="error"&&!m.text().includes("Failed to load resource"))errors.push([width,page.url(),m.text().slice(0,120)])})
 page.setDefaultTimeout(7500)
 await page.addInitScript(token=>sessionStorage.setItem("lsr.session",token),session)
 const button=name=>page.getByRole("button",{name,exact:true}).first()
 const text=t=>page.getByText(t,{exact:true}).first()
 const hit=async name=>button(name).click()
 async function check(label){
   await page.waitForTimeout(350)
   const bad=await page.evaluate(()=>{
     const v=document.documentElement.clientWidth
     const details=[...document.querySelectorAll('main,section,article,form,h1,h2,h3,button,label,a,p,nav,div')].filter(e=>{let r=e.getBoundingClientRect();return r.width>0&&(r.right>v+3||r.left< -3)&&e.offsetWidth>20&&!e.closest("[aria-hidden=true]")&&getComputedStyle(e).opacity!=="0"}).slice(0,15).map(e=>[e.tagName,e.className.toString().slice(0,42),e.textContent.slice(0,22),Math.round(e.getBoundingClientRect().right)])
     return {v,scroll:document.documentElement.scrollWidth,details}
   })
   if (bad.scroll>width+4||bad.details.length>0)overflow.push({label,width,...bad})
   if (await page.getByText("Something went wrong.").count())throw new Error("Boundary hit "+label)
   console.log("passed",width,label)
 }
 async function go(url,loc){await page.goto(base+url,{waitUntil:"domcontentloaded"});await loc.waitFor({state:"visible"});await check(url)}
 async function dialog(name,expectReport){
   await hit(name)
   const dialog=page.locator("dialog[open]")
   await dialog.waitFor()
   if(expectReport){
     await dialog.getByText("AI style 17/100").waitFor();await dialog.getByText("Source overlap 12%").waitFor()
     const answer=dialog.locator("section").filter({hasText:reviewed.prompt}).last()
     await answer.getByText(scenarioText(reviewed.id),{exact:true}).waitFor()
     await answer.getByText("Source overlap 6%").waitFor()
     await answer.getByText("AI style 7/100").waitFor()
   }
   await check(name)
   await page.keyboard.press("Escape")
   await dialog.waitFor({state:"detached"})
   assert.notEqual(await page.evaluate(()=>document.body.style.overflow),"hidden")
 }
 async function flow(label,fn){try{await fn()}catch(e){
   const detail=(await page.locator("body").innerText()).slice(0,300)
   errors.push([width,label,e.message.slice(0,440),detail]);console.error("FAIL",width,label,e.message.slice(0,200),detail);await page.screenshot({path:path.join(__dirname,"fail-"+width+"-"+label+".png")})}}
 async function answerScenarios(type){
   for (const {id,prompt} of prompts(type)){
     const input=page.getByLabel(prompt,{exact:true})
     await input.waitFor()
     assert.equal(await input.getAttribute("maxlength"),"4000")
     assert.equal(await input.evaluate(el=>el.required),true)
     await input.fill(scenarioText(id))
   }
   await page.getByText("AI style 7/100",{exact:true}).nth(1).waitFor()
 }
 function assertScenarios(type,body){
   assert.deepEqual(body.scenarioAnswers,Object.fromEntries(prompts(type).map(({id})=>[id,scenarioText(id)])))
 }
 await flow("home",async()=>{
   await go("/",button("Watch trailer"))
   await page.locator(".status [href='/apply']").filter({hasText:"Apply for whitelist"}).waitFor({state:"attached"})
   const jump=async id=>{
     await page.evaluate(id=>window.scrollTo({top:document.getElementById(id).offsetTop,behavior:'instant'}),id)
     await page.waitForTimeout(350)
   }
   assert.equal(await page.locator(".art .wolf img").getAttribute("src"),"/wolf.webp")
   await jump("city")
   await page.locator('.status.available').waitFor()
   assert.match(await page.locator(".status strong").innerText(),/45\s*\/\s*128/)
   await hit("Next city scene")
   await text("Build your ride.").waitFor()
   await hit("Flip Custom cars card")
   await page.locator(".strip .flipped").waitFor()
   await jump("film")
   async function player(selector,muted){
     const video=page.locator(selector+" video")
     await video.waitFor()
     assert.equal(await page.locator("video").count(),1)
     assert.deepEqual(await video.evaluate(v=>({
       src:v.src,loop:v.loop,muted:v.muted,playsInline:v.playsInline,controls:v.controls
     })),{src:trailerUrl,loop:true,muted,playsInline:true,controls:!muted})
   }
   await player(".movie",true)
   await hit("Watch full trailer")
   await player("dialog[open]",false)
   trailerGate.resolve()
   await page.locator("dialog[open] .play-error").waitFor()
   const fallback=page.locator("dialog[open]").getByRole("link",{name:"Watch on YouTube",exact:true})
   assert.ok(trailerRequests>0,"Expected the browser to request the first-party trailer")
   assert.equal(await fallback.getAttribute("href"),"https://www.youtube.com/watch?v=Xr3GZDRQ1lo")
   trailerGate=Promise.withResolvers()
   await page.keyboard.press("Escape")
   await player(".movie",true)
   await jump("crew")
   await hit("Full roster")
   await page.locator("#roster").getByText("Leo",{exact:true}).waitFor()
   assert.equal(await page.locator("#roster .members button").count(),9)
   await hit("Close roster")
   await jump("city")
   await page.getByRole("link",{name:"Join queue"}).click()
   await button("Join Queue").waitFor()
   assert.equal(await page.locator(".night-header").count(),1)
   assert.equal(await page.locator("#current-view").count(),1)
   await hit("Menu")
   await page.locator("#site-menu").getByRole("link",{name:"Staff dashboard"}).click()
   await button("View Details").waitFor()
 })
 trailerGate.resolve()
 await flow("news",async()=>{
   await go("/news",page.getByRole("heading",{name:"LSReborn News"}))
   await dialog("Read New Police Fleet Deployed",false)
 })
 await flow("rules",async()=>{
   await go("/rules",text("RULEBOOK"))
   await hit("Next page")
   await page.locator(".rule-controls span").filter({hasText:/^01/}).waitFor()
   await hit("Previous page")
   await text("Cover").waitFor()
 })
 await flow("store",async()=>{await go("/store",button("View details for Test car"));await dialog("View details for Test car")})
 await flow("life",async()=>{await go("/life-at-lsr",button("Watch Fixture streamer"));await dialog("Watch Fixture streamer")})
 await flow("queue",async()=>{await go("/queue",button("Join Queue"));await hit("Join Queue");await hit("Leave Queue");await button("Join Queue").waitFor()})
 await flow("written",async()=>{
   user={...fixture,isAdmin:false,isStaff:false}
   failDb=true
   await go("/apply",button("Retry")); failDb=false
   failPrompts=true
   await hit("Retry");await hit("Start Form"); await text("Citizenship Application (Written)").waitFor()
   await button("Retry scenarios").waitFor()
   assert.equal(await button("Submit Application").isEnabled(),false)
   failPrompts=false
   await hit("Retry scenarios")
   for(const [name,val] of Object.entries({irlName:"Test",irlAge:"22",characterName:"Demo",characterAge:"28",backstory:answers,foundUs:"Local",experience:"Test experience"}))await page.fill("#"+name,val)
   await text("AI style 17/100").waitFor()
   await answerScenarios("whitelist")
   await check("live feedback")
   reversePrompts=true
   await page.reload({waitUntil:"domcontentloaded"})
   await hit("Start Form")
   for(const {id,prompt} of prompts("whitelist")) assert.equal(await page.getByLabel(prompt,{exact:true}).inputValue(),scenarioText(id))
   reversePrompts=false
   assert.equal(await page.inputValue("#characterName"),"Demo")
   assert.equal(await page.inputValue("#characterAge"),"28")
   assert.equal(await page.inputValue("#backstory"),answers)
   assert.equal(await page.inputValue("#irlName"),"")
   await page.fill("#irlName","Test"); await page.fill("#irlAge","22")
   await hit("Submit Application")
   await text("Success!").waitFor()
   const body=posts.find(x=>x.p==="/api/applications")?.json
   assert.equal(body.backstory,answers)
   assert.equal(body.questions.experience,"Test experience")
   assertScenarios("whitelist",body)
 })
 user={...fixture,isAdmin:false,isStaff:false,isWhitelisted:true}
 await flow("empty-prompts",async()=>{
   emptyPrompts=true
   await go("/apply-pd",button("Submit Application"))
   assert.equal(await button("Submit Application").isEnabled(),true)
   assert.equal(await page.locator("fieldset").count(),0)
   emptyPrompts=false
 })
 for(const type of ["pd","ems","staff"]){
   await flow(type,async()=>{
     await go("/apply-"+type,button("Submit Application"))
     const inputs=page.locator("form input:not([readonly])")
     for (const e of await inputs.all()) {
       const t=await e.getAttribute("type")
       if(t==="checkbox")await e.check()
       else await e.fill(t==="number"?"25":"Sample")
     }
     const areas=await page.locator("textarea:not([name^='scenarioAnswers.'])").all()
     await areas[0].pressSequentially("Story")
     assert.equal(await areas[0].inputValue(),"Story")
     for(let i=0;i<areas.length;i++)await areas[i].fill(i?"Answer "+i:answers)
     await text("AI style 17/100").waitFor()
     await answerScenarios(type)
     await hit("Submit Application")
     await text("Application Submitted").waitFor()
     const body=posts.find(x=>x.p==="/api/forms/submit/"+type)?.json
     assertScenarios(type,body)
     for(const [i,value] of areas.entries()) assert.ok(Object.values(body).includes(i?"Answer "+i:answers))
   })
 }
 user={...fixture,isAdmin:false,isStaff:false}
 await flow("quiz",async()=>{
   statuses.whitelist.type="quiz"
   await go("/quiz",text("Question 1"))
   for(let i=1;i<=15;i++){await text("Question "+i).waitFor();await hit("Yes");await hit(i===15?"Submit Exam":"Next Question")}
   await page.getByText(/quiz service is temporarily busy/).waitFor()
   await hit("Submit Exam")
   await text("Quiz processed successfully.").waitFor()
   const body=posts.find(x=>x.p==="/api/forms/submit/whitelist")?.json
   assert.equal(body.attemptId,"sample")
   assert.equal(body.answers.length,15)
 })
 await flow("restricted",()=>go("/dashboard",text("Restricted Access")))
 user={...fixture}
 await flow("review",async()=>{await go("/dashboard",button("View Details"));await dialog("View Details",true);await hit("Departments");await dialog("View Full Application",true)})
 await flow("job-admin",async()=>{await go("/job-dashboard",button("View Full Application"));assert.equal(await button("Police Dept").count(),0);for(const key of ["EMS","Staff Apps"]){await hit(key);await dialog("View Full Application",true)}})
 await flow("revoked",async()=>{
    user={...fixture}
    await go("/dashboard",button("View Details"))
    await hit("View Details")
    await text("AI style 17/100").waitFor()
    user={...fixture,isAdmin:false,isStaff:false}
    await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")))
    await text("Restricted Access").waitFor()
    assert.equal(await page.locator("dialog[open]").count(),0)
 })
 await flow("server-mode",async()=>{
   user={...fixture}
   await go("/dashboard",button("Settings"))
   await hit("Settings")
   await hit("Allowlisted")
   await page.locator('button[aria-label="Allowlisted"][aria-pressed="true"]').waitFor()
   assert.equal(await button("Quiz").isDisabled(),true)
   const member={...fixture,isAdmin:false,isStaff:false}
   const allowlisted={...member,isAllowlisted:true,roles:["1322673719000305744"]}
   const citizen=text("You’re already an eligible citizen of LSR.")
   user=allowlisted
   await go("/",button("Open menu"))
   await hit("Open menu")
   await page.locator("#directory").getByRole("link",{name:"Department forms",exact:true}).waitFor()
   assert.equal(await page.locator('#directory [href="/pd"]').count(),0)
   await go("/apply",citizen)
   await page.getByText(/Open FiveM, search for LSReborn/).waitFor()
   await hit("View department forms")
   assert.equal(await button("Apply for LSPD").evaluate(el=>el===document.activeElement),true)
   for(const name of ["Apply for LSPD","Apply for EMS","Apply for Staff"])assert.ok(await button(name).isEnabled())
   await hit("Apply for LSPD")
   await button("Submit Application").waitFor()
   await go("/quiz",citizen)
   assert.equal(new URL(page.url()).pathname,"/apply")
   user=member
   await go("/apply-ems",text("Citizenship applications are temporarily paused."))
   assert.equal(new URL(page.url()).pathname,"/apply")
   assert.equal(await button("Submit Application").count(),0)
   user=allowlisted
   await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")))
   await citizen.waitFor()
   user={...member,isWhitelisted:true}
   await go("/apply",citizen)
   assert.ok(await button("Apply for Staff").isEnabled())
   user={...fixture}
   await go("/job-dashboard",button("Whitelist Config"))
   await hit("Whitelist Config")
   await hit("Whitelisted")
   await page.locator('button[aria-label="Whitelisted"][aria-pressed="true"]').waitFor()
   assert.deepEqual(posts.filter(x=>x.p==="/api/management/settings/server-mode").map(x=>x.json.serverMode),["allowlisted","whitelisted"])
   user=allowlisted
   await go("/apply-staff",button("Start Exam"))
   assert.equal(new URL(page.url()).pathname,"/apply")
   assert.equal(await button("Apply for Staff").count(),0)
 })
 await flow("cleanup",async()=>{
    user={...fixture}
    await go("/dashboard",button("View Details"))
    await page.evaluate(()=>{sessionStorage.setItem("lsr.draft.demo.staff","retained");sessionStorage.setItem("unrelated","keep")})
    await hit("Logout")
    await button("Open menu").waitFor()
    assert.deepEqual(await page.evaluate(()=>[sessionStorage.getItem("lsr.draft.demo.staff"),sessionStorage.getItem("unrelated"),sessionStorage.getItem("lsr.session")]),[null,"keep",null])
   await hit("Open menu")
   assert.equal(await page.locator("#directory a[href='/dashboard']").count(),0)
   await hit("Login")
   await button("Login with Discord").waitFor()
   await page.keyboard.press("Escape")
   await page.locator("dialog[open]").waitFor({state:"detached"})
   await hit("Open menu")
   await page.locator("#directory").getByRole("link",{name:"Apply for whitelist",exact:true}).click()
   await button("Login with Discord").waitFor()
 })
 await ctx.close()
}
;(async()=>{try{
 await new Promise(r=>server.listen(0,"127.0.0.1",r))
 base="http://127.0.0.1:"+server.address().port
 browser=await chromium.launch({...(process.env.LSRSHELL?{executablePath:process.env.LSRSHELL}:{channel:"chrome"}),headless:true,args:["--disable-gpu","--mute-audio"]})
 const widths=process.argv.slice(2).map(Number)
 await Promise.all((widths.length?widths:[1366,375]).map(run))
 fs.writeFileSync(path.join(__dirname,"e2e-report.json"),JSON.stringify({errors,unknown,overflow},null,2))
 console.log(JSON.stringify({errors,unknown,overflow:overflow.map(x=>[x.width,x.label,x.scroll])}))
 if(errors.length||unknown.length||overflow.some(item=>item.scroll>item.width+4))process.exitCode=1
}finally{await browser?.close(); server.close()}})()
