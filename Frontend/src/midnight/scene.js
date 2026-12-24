import { timeline } from './timeline'
import { setupCrew } from './crew'
import { wolfFall } from './wolf-fallback'

const api=(import.meta.env.VITE_API_URL || '').trim().replace(/\/+$/, '')
const trailer='https://lsreborn.in/Media/lsreborn-v2.mp4'

export function mountScene(root){
const controller=new AbortController()
const {signal}=controller
const $=s=>root.querySelector(s), all=s=>[...root.querySelectorAll(s)]
const clamp=t=>Math.max(0,Math.min(1,t))
const smooth=t=>(t=clamp(t),t*t*(3-2*t))
const num=n=>String(n).padStart(2,'0')
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
let paused=reduced.matches, x=0, y=0, aimX=0, aimY=0, drag=0, target=0, grabbing=false, hover=false, heat=0
const hero=$('.intro'),canvas=$('.art .realtime'),spin=$('.spin')
const city=$('#city'),film=$('#film'),crew=$('#crew'),movie=$('.movie'),wall=$('.wall'),topbar=$('.top')
const player=$('#player'),menu=$('#directory'),roster=$('#roster')
const art=canvas.parentElement,crest=art.querySelector('.wolf'),rings=$('.rings')
let draw,request=0,changed=true
function wake(){
 if(!signal.aborted&&!request&&!document.hidden&&!menu.open&&!player.open&&!roster.open)request=requestAnimationFrame(tick)
}
function releaseRenderer(){
 draw?.dispose()
 draw=null
 art.classList.remove('ready')
 changed=true
 wake()
}
let loadingModel=false,hardwareUnavailable=false
async function startRenderer(){
 if(draw||loadingModel||hardwareUnavailable||paused)return
 loadingModel=true
 try{
  const gl=canvas.getContext('webgl2',{alpha:true,antialias:false,powerPreference:'low-power',failIfMajorPerformanceCaveat:true})
  if(!gl||gl.isContextLost())throw Error()
  const info=gl.getExtension('WEBGL_debug_renderer_info')
  if(info&&/SwiftShader|llvmpipe|software rasterizer|Microsoft Basic Render/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)))throw Error()
  const image=new Image()
  image.src='/Media/lsr-wolf.png'
  const [{createCrest}]=await Promise.all([import('./wolf'),image.decode()])
  if(paused||signal.aborted||hardwareUnavailable)return
  draw=createCrest(canvas,image)
  changed=true
  wake()
 }catch{hardwareUnavailable=true;releaseRenderer()}
 finally{loadingModel=false}
}
canvas.addEventListener('webglcontextlost',e=>{
 e.preventDefault()
 hardwareUnavailable=true
 releaseRenderer()
},{signal})
canvas.addEventListener('webglcontextrestored',()=>{hardwareUnavailable=false;wake()},{signal})
let start,base
spin.addEventListener('pointerenter',()=>{hover=true;wake()},{signal})
spin.addEventListener('pointerleave',()=>{hover=false;wake()},{signal})
spin.onpointerdown=e=>{
  if(e.button!==0)return
  start=e.clientX;base=target;grabbing=true
  spin.setPointerCapture(e.pointerId)
}
spin.onpointermove=e=>{if(grabbing){target=base+(e.clientX-start)/spin.clientWidth*5.3;wake()}}
spin.onlostpointercapture=()=>{grabbing=false;target=Math.round(target/(2*Math.PI))*2*Math.PI;wake()}
spin.onclick=e=>{if(!e.detail||Math.abs(e.clientX-start)<5){target+=2*Math.PI;wake()}}
spin.onkeydown=e=>{
  if(e.key==='ArrowRight'||e.key==='ArrowLeft'){
    e.preventDefault()
    target+=(e.key==='ArrowRight'?1:-1)*.35
  }
  if(e.key==='Home')target=0
  wake()
}
window.addEventListener('pointermove',e=>{
 if(e.pointerType==='touch'||paused)return
 aimX=e.clientX/innerWidth*2-1;aimY=e.clientY/innerHeight*2-1
 wake()
},{passive:true,signal})
document.documentElement.addEventListener('pointerleave',()=>{aimX=aimY=0;wake()},{signal})
for(const el of all('.magnet')){
 el.onpointermove=e=>{
  if(e.pointerType!=='mouse'||paused)return
  const r=el.getBoundingClientRect()
  el.style.translate=(e.clientX-r.left-r.width/2)*.15+'px '+(e.clientY-r.top-r.height/2)*.21+'px'
 }
 el.onpointerleave=()=>el.style.translate=''
}

const scenes=[
 ['horizon','Make it yours.','Find a home, invite your neighbours over and get to know the people who keep Los Santos moving.','Explore life at LSR','life-at-lsr','City life'],
 ['rush','Build your ride.','Pick up a project car, tune it with your mechanic and bring it down to the next late-night meet.','Visit the store','store','Custom cars'],
 ['garage','After dark.','A warehouse, a getaway car and one call from your crew. A risky job could change your story overnight.','Read the city rules','rules','Underground'],
 ['fleet','Take the call.','Patrol the city with LSPD, respond to emergencies with EMS or help new arrivals as part of the staff team.','Department forms','apply','Departments']
]
let selected=-1
const deck=$('.strip'),dots=$('.deck-dots')
const details=[
 ['crew','First night','The sun’s going down over the marina. Who gets the first call from your new number?'],
 ['drive','Car meet','Your crew pulls up at the meet. What did you build, and whose keys are you hoping to get?'],
 ['lights','The deal','Your driver just changed the meeting point. Do you follow the plan or call it off?'],
 ['night','On duty','A call comes in from the south side. Who do you want riding with you on your first shift?']
]
const cardImages=['horizon','rush','chase','fleet']
let swiping=false,ignoreClick=false
scenes.forEach(([file,,,,,label],i)=>{
 const shot=document.createElement('div'),button=document.createElement('button')
 shot.innerHTML='<img alt="" decoding="async" '+(i?'loading="lazy"':'')+' src="/midnight/'+file+'.jpg">'
 $('.reels').append(shot)
 const [back,name,prompt]=details[i]
 button.innerHTML='<span class="ticket"><span class="front"><img draggable="false" src="/midnight/small/'+cardImages[i]+'.jpg" decoding="async" alt=""><span class="ticket-id micro">LSR &nbsp; / &nbsp; '+num(i+1)+'</span><strong>'+label+'</strong><span class="flip-hint micro">Flip card <svg><use href="#across"/></svg></span></span><span class="back"><img loading="lazy" draggable="false" alt="" src="/midnight/small/'+back+'.jpg"><strong>'+name+'</strong><span>'+prompt+'</span><span class="micro">Turn back ↶</span></span></span>'
 button.onclick=()=>{
  if(ignoreClick)return
  if(i!==selected){goToScene(i);return}
  const open=button.classList.toggle('flipped')
  button.setAttribute('aria-expanded',open)
  button.setAttribute('aria-label',open?prompt+' Turn back':'Flip '+label+' card')
 }
 const dot=document.createElement('button')
 dot.setAttribute('aria-label','Go to '+label)
 dot.onclick=()=>goToScene(i)
 deck.append(button)
 dots.append(dot)
})
const shots=all('.reels>div'),tabs=all('.strip button')
const controls=all('.deck-dots button')
function stepScene(direction){goToScene((selected+direction+tabs.length)%tabs.length)}
$('.prev').onclick=()=>stepScene(-1)
$('.next').onclick=()=>stepScene(1)
deck.onkeydown=e=>{
 if(e.key!=='ArrowRight'&&e.key!=='ArrowLeft')return
 e.preventDefault()
 stepScene(e.key==='ArrowLeft'?-1:1)
 tabs[selected].focus({preventScroll:true})
}
let downX=0,offset=0
deck.onpointerdown=e=>{
 if(!e.isPrimary||e.button!==0)return
 ignoreClick=false;swiping=true;downX=e.clientX;offset=0
}
deck.onpointermove=e=>{
 if(!swiping||!e.isPrimary)return
 offset=e.clientX-downX
 if(Math.abs(offset)>8&&!ignoreClick){
  deck.setPointerCapture(e.pointerId)
  ignoreClick=true
  endPeek()
 }
 if(ignoreClick)deck.style.translate=Math.max(-76,Math.min(76,offset*.49))+'px 0'
}
function release(e){
 if(!swiping)return
 swiping=false
 deck.style.translate=''
 if(e.type==='pointerup'&&Math.abs(offset)>35)stepScene(offset>0?-1:1)
 setTimeout(()=>{ignoreClick=false},0)
}
window.addEventListener('pointerup',release,{signal})
window.addEventListener('pointercancel',release,{signal})
// Hover previews a chapter without moving the page. Clicking pins its scroll position.
let peek=-1
tabs.forEach((tab,i)=>{
 tab.addEventListener('pointerenter',e=>{
  if(e.pointerType!=='mouse'||paused||swiping||i===selected)return
  peek=i
  shots.forEach((s,k)=>s.classList.toggle('active',k===i))
 })
 tab.addEventListener('pointerleave',endPeek)
 tab.addEventListener('click',endPeek)
 tab.setAttribute('aria-label','Show '+scenes[i][5])
})
function endPeek(){
 if(peek===-1)return
 peek=-1
 shots.forEach((s,k)=>s.classList.toggle('active',k===selected))
}
function select(i){
 if(i===selected)return
 selected=i
 const [,title,desc,label,url]=scenes[i]
 $('#scene-num').textContent=num(i+1)
 $('.scene-text h2').textContent=title
 $('.scene-text p').textContent=desc
 $('.scene-text a span').textContent=label
 $('.scene-text a').href='/'+url
 if(!paused)$('.scene-text').animate([{opacity:0,transform:'translateY(24px)'},{opacity:1,transform:'none'}],{duration:530,easing:'cubic-bezier(.18,.78,.2,1)'})
 tabs.forEach((t,k)=>{
  const slot=(k-i+4)%4
  t.dataset.slot=slot
  t.inert=slot===2
  t.classList.remove('flipped')
  t.setAttribute('aria-pressed',slot===0)
  t.setAttribute('aria-expanded','false')
  t.setAttribute('aria-label',(slot===0?'Flip ':'Show ')+scenes[k][5]+(slot===0?' card':''))
  controls[k].setAttribute('aria-pressed',slot===0)
 })
 shots.forEach((s,k)=>s.classList.toggle('active',i===k))
}
select(0)
function goToScene(i){
 endPeek()
 select(i)
 if(paused)return
 const h=city.offsetHeight-city.firstElementChild.offsetHeight
 window.scrollTo({top:city.offsetTop+(i+.22)*h/4,behavior:'instant'})
}
const stills=['drive','downtown','action','shop','crew','chase','bike','rooftop','night','lights','street','garage']
const cues=[106,64,27,85,11,108,47,71,91,45,111,39]
function timestamp(t){return num(Math.floor(t/60))+':'+num(Math.floor(t%60))}
stills.forEach((name,i)=>{
 const pic=document.createElement('button')
 pic.className='still'
 pic.innerHTML='<img loading="lazy" decoding="async" alt="" src="/midnight/small/'+name+'.jpg">'
 pic.dataset.time=timestamp(cues[i])
 pic.setAttribute('aria-label','Play trailer from '+pic.dataset.time)
 pic.onclick=()=>watch(cues[i])
 wall.append(pic)
})
const frames=all('.still')
const grid=[[-47,-21],[-27,-31],[-9,-33],[11,-33],[32,-30],[48,-17],[-48,17],[-31,29],[-12,34],[10,34],[31,29],[48,16]]
const smallGrid=[[-39,-24],[-12,-30],[15,-26],[42,-30],[-41,-12],[42,-10],[-42,10],[41,13],[-40,29],[-13,24],[14,30],[41,25]]
const renderCrew=setupCrew(crew,()=>paused,wake,signal)
const showBreakup=wolfFall(art,wake,signal)

// One decoder moves between the silent film wall and the full player. Keep its
// exact playhead, including when an expanded video is closed with Escape.
const video=document.createElement('video')
video.loop=true
video.playsInline=true
video.muted=true
video.preload='none'
video.poster='/midnight/horizon.jpg'
video.setAttribute('aria-label','LSReborn V2 official trailer')
movie.prepend(video)
const elapsed=$('.elapsed'),timecode=$('.timecode')
let inView=false
video.ontimeupdate=()=>{
 if(!inView||!Number.isFinite(video.duration)||!video.duration)return
 const clock=timestamp(video.currentTime)+' / '+timestamp(video.duration)
 if(timecode.textContent!==clock)timecode.textContent=clock
 elapsed.style.transform='scaleX('+video.currentTime/video.duration+')'
}
function play(){
 if(!video.hasAttribute('src')||video.error) {
   video.hidden=false
   for(const el of all('.play-error'))el.hidden=true
   video.src=trailer
 }
 if(video.paused)video.play().catch(()=>{})
}
video.onerror=()=>{
 if(signal.aborted)return
 video.hidden=true
 for(const el of all('.play-error'))el.hidden=false
}
function syncVideo(){
 if(player.open||signal.aborted)return
 if(!inView||paused||document.hidden||menu.open||roster.open)video.pause()
 else play()
}
function watch(time=0){
 player.insertBefore(video,player.querySelector('.play-error'))
 player.showModal()
 video.controls=true
 video.muted=false
 play()
 video.currentTime=time
}
all('[data-watch]').forEach(b=>b.onclick=()=>watch(b.closest('.movie')?video.currentTime:0))
const menuLinks=all('#directory nav a')
$('.menu').onclick=()=>{
 const active=$('.top .current')?.hash||(!scrollY?'#landing':'')
 menuLinks.forEach(link=>link.classList.toggle('highlight',link.hash===active))
 menu.showModal()
 syncVideo()
}
menu.onclose=()=>{syncVideo();wake()}
for(const d of [menu,player]){
 d.querySelector('.close').onclick=()=>d.close()
 d.onclick=e=>{if(e.target===d||e.target.closest('a'))d.close()}
}
player.onclose=()=>{
 video.muted=true
 video.controls=false
 movie.prepend(video)
 syncVideo()
 wake()
}
function motion(){
 root.classList.toggle('paused',paused)
 const label=paused?'Resume motion':'Pause motion'
 $('.pause').setAttribute('aria-label',label);$('.pause').title=label
 if(paused){
  if(draw)releaseRenderer()
  target=drag=aimX=aimY=0
 }
 spin.disabled=paused
 syncVideo()
 changed=true
 wake()
}
$('.pause').onclick=()=>{paused=!paused;motion()}
reduced.addEventListener('change',e=>{paused=e.matches;motion()},{signal})
motion()

let waiting=false
async function updateStatus(){
 if(waiting||document.hidden)return
 waiting=true
 $('.status button').setAttribute('aria-busy','true')
 const label=$('.status strong')
 label.textContent='Checking…'
 try{
   const res=await fetch(api+'/api/status',{cache:'no-store',signal:AbortSignal.any([signal,AbortSignal.timeout(45000)])})
   if(!res.ok)throw Error('Server status unavailable')
   const status=await res.json()
   if(signal.aborted)return
   const online=status.online===true&&Number.isInteger(status.players)&&status.players>=0
   $('.status').classList.toggle('available',online)
   label.textContent=online?status.players+(status.maxPlayers?' / '+status.maxPlayers:'')+' players online':'Status unavailable'
 }catch{if(signal.aborted)return;$('.status').classList.remove('available');label.textContent='Status unavailable'}
 waiting=false
 $('.status button').removeAttribute('aria-busy')
}
$('.status button').onclick=updateStatus
updateStatus()
const poll=setInterval(updateStatus,45000)
document.addEventListener('visibilitychange',()=>{
 syncVideo()
 if(!document.hidden){updateStatus();wake()}
},{signal})

const bar=$('.reading'),nav=all('.top nav a')
const playTimeline=timeline(root)
const portraitScreen=matchMedia('(max-width:760px),(max-aspect-ratio:10/11)')
const shortScreen=matchMedia('(max-height:625px) and (min-aspect-ratio:11/10)')
let last=performance.now(),clock=1.65,scroll=-1,layout,lastDraw=0,slowFrames=0
const resize=new ResizeObserver(()=>{changed=true;wake()})
for(const e of [root,city,film,hero,crew]) resize.observe(e)
window.addEventListener('resize',()=>{changed=true;wake()},{signal})
window.addEventListener('scroll',wake,{passive:true,signal})
function measure(){
 return {
  h:hero.firstElementChild.clientHeight,cityTop:city.offsetTop,cityHeight:city.offsetHeight,
  centerX:hero.firstElementChild.clientWidth*.5-art.offsetLeft,centerY:hero.firstElementChild.clientHeight*.5-art.offsetTop,
  fill:Math.max(1,innerWidth/movie.offsetWidth,innerHeight/movie.offsetHeight),
  filmTop:film.offsetTop,filmHeight:film.offsetHeight,crewTop:crew.offsetTop,crewHeight:crew.offsetHeight,
  end:Math.max(1,document.body.scrollHeight-innerHeight)
 }
}
function approach(a,b,t){return Math.abs(a-b)<.002?b:a+(b-a)*t}
function tick(now){
 request=0
 const gap=now-last
 const dt=Math.max(0,Math.min(gap*.001,.055))
 last=now
 if(document.hidden||player.open||menu.open||roster.open)return
 const t=1-Math.exp(-dt*12)
 const scrolled=scroll!==scrollY
 const update=scrolled||changed
 if(changed||!layout)layout=measure()
 const {h,cityTop,cityHeight,filmTop,filmHeight,crewTop,crewHeight,end}=layout
 if(scrolled)endPeek()
 scroll=scrollY;changed=false
 if(!paused)clock+=dt
 x=approach(x,aimX,t);y=approach(y,aimY,t)
 drag=approach(drag,target,grabbing?.75:t*.6)
 const warmth=hover&&!paused?1:0
 heat=approach(heat,warmth,t)
 const active3D=draw&&scroll<cityTop
 const responding=x!==aimX||y!==aimY||drag!==target||heat!==warmth
 if(responding)wake()
 // A completed drag or spin has no remaining turns to unwind on scroll.
 if(!grabbing&&Math.abs(target-drag)<.002&&Math.abs(target)>Math.PI){
   const turns=Math.round(target/(2*Math.PI))*2*Math.PI
   drag-=turns;target-=turns
 }
 if(update){
  playTimeline({layout,scroll,paused})
  const showFilm=paused?scroll>filmTop-h*.91&&scroll<filmTop+filmHeight*.96:scroll>filmTop-h*.87&&scroll<crewTop-h*.22
  if(inView!==showFilm){inView=showFilm;syncVideo()}
  topbar.classList.toggle('solid',scroll>40)
  bar.style.transform='scaleX('+clamp(scroll/end)+')'
  const active=scroll>=end-.38*h?-1:scroll>=crewTop-.38*h?2:scroll>=filmTop-.38*h?1:scroll>=cityTop-.38*h?0:-1
  nav.forEach((n,i)=>{
    if(n.classList.contains('current')===(active===i))return
    n.classList.toggle('current',active===i)
    if(i===active)n.setAttribute('aria-current','location')
    else n.removeAttribute('aria-current')
  })
 }
 const p=paused?0:clamp(scroll/Math.max(1,cityTop))
 const split=clamp((p-.48)/.48)
 if(scroll<cityTop&&!paused&&!loadingModel&&!draw&&!hardwareUnavailable)startRenderer()
 showBreakup(split,!paused&&!draw&&scroll<cityTop)
 if(scroll<cityTop){
   const lock=paused?0:1-smooth((p-.22)/.21)
   if(active3D){
     // A static view has no animation loop. Draw the final frame even on quick flicks.
     if(now-lastDraw>=24||!art.classList.contains('ready')){
       slowFrames=gap>100&&gap<500?slowFrames+1:0
       if(slowFrames>=5){hardwareUnavailable=true;releaseRenderer()}
       else{
         draw(clock,x*lock,y*lock,split,heat*lock,drag*lock)
         art.classList.add('ready')
         lastDraw=now
       }
     }else wake()
   }else{
     crest.style.transform='perspective(1150px) rotateX('+(-9*y*lock)+'deg) rotateY('+((drag+.27*x)*lock)+'rad) scale('+(1+heat*.04*lock)+')'
   }
   rings.style.transform='translate3d('+(-13*x*lock)+'px,'+(-10*y*lock)+'px,0)'
 }
 if(paused||scroll>=cityTop*.35&&scroll<filmTop+1){
    const progress=clamp((scroll-cityTop)/Math.max(1,cityHeight-h))
    if(!paused&&update){
      select(Math.min(3,Math.floor(4*progress)))
    }
    const pos=progress*4-selected
    if(update)shots[selected].firstElementChild.style.transform='scale('+(paused?1:1.01+pos*.075)+')'
    const enter=paused?1:smooth((scroll-cityTop+h*.76)/(h*.75))
    deck.style.transform='perspective(1100px) rotateY('+(-x*7+(1-enter)*32)+'deg) rotateX('+(-y*6+(1-enter)*12)+'deg) translateY('+((1-enter)*8)+'%)'
 }
 if(paused||scroll>filmTop-h*1.12&&scroll<filmTop+filmHeight+40){
   const p=paused?1:clamp(.18+(scroll-filmTop)*.82/(filmHeight-h))
   const entry=paused?1:smooth((scroll-filmTop+h)/h)
   const fade=paused?0:smooth((scroll-crewTop+h)/h)
   const open=smooth((p-.24)/.74)
   const small=portraitScreen.matches&&!shortScreen.matches
   const scale=(small?.75+.25*open:.48+.52*open)*(.35+.65*entry)*(1+smooth(fade/.45)*(layout.fill*1.015-1))
   movie.style.transform='translate(-50%,-50%) perspective(1600px) rotateY('+((1-open)*(x*9-9)+(1-entry)*47)+'deg) rotateX('+((1-open)*(-y*7+6))+'deg) scale('+scale+')'
   wall.style.opacity=1-smooth((p-.58)/.37)
   wall.inert=p>.53
   if(p<.96)frames.forEach((el,i)=>{
    const [u,v]=small?smallGrid[i]:grid[i],d=i%3
    const X=u*(1+open*1.7)*entry-x*(d+2)+(p-.23)*(v<0?21:-21),Y=v*(1+open*1.2)*entry-y*(d+1)
    el.style.transform='translate(-50%,-50%) translate3d('+X+'vw,'+Y+'svh,'+(-d*80-440*(1-entry))+'px) rotateY('+(-u*.88+(1-entry)*84)+'deg) rotateX('+(v*.2)+'deg)'
   })
 }
 renderCrew({scroll,crewTop,crewHeight,h,x,y})
}
wake()


 // The React router can mount and unmount this page without reloading the tab.
 return ()=>{
   controller.abort()
   clearInterval(poll)
   cancelAnimationFrame(request)
   resize.disconnect()
   draw?.dispose()
   for(const d of [menu,player,roster]){
     d.onclose=null
     if(d.open)d.close()
   }
   video.ontimeupdate=video.onerror=null
   video.pause()
   video.removeAttribute('src')
   video.load()
   video.remove()
   for(const container of [deck,dots,wall,$('.reels'),$('.portraits'),$('.members')])container.replaceChildren()
 }
}
