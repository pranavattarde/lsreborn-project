const limit=n=>Math.max(0,Math.min(1,n))
function ramp(x,a,b){
 const t=limit((x-a)/(b-a))
 return t*t*(3-2*t)
}

// Keep one continuous stage under the fixed navigation. A layer's content can
// leave before its light and scenery disappear. Reverse scrolling uses the
// same positions, with no queued tweens or synthesized wheel movement.
function layer(element){
 let state
 return (shown,active=shown)=>{
   const key=shown*2+active
   if(key===state)return
   state=key
   element.style.visibility=shown?'visible':'hidden'
   element.classList.toggle('offstage',!shown)
   element.inert=!active
 }
}

export function timeline(root){
 const $=s=>root.querySelector(s)
 const all=s=>[...root.querySelectorAll(s)]
// Motion is written only while a group is crossing a boundary.
function flight(nodes,{spread=.26,distance=64,side=1,depth=160}={}){
 const group=typeof nodes==='string'?all(nodes):nodes
 let last
 return (enter,leave=0)=>{
   const key=enter+leave
   if(last===key)return
   last=key
   group.forEach((el,i)=>{
     const delay=spread*i/Math.max(1,group.length-1)
     const incoming=1-ramp(enter,delay,1-spread+delay)
     const outgoing=ramp(leave,spread-delay,1-delay)
     const a=incoming+outgoing
     const drift=(incoming-outgoing)
     const turn=(i%2===0?1:-1)
     el.style.opacity=1-a
     el.style.transform=a===0?'':'perspective(1050px) translate3d('
       +(side*drift*(16+10*i))+'px,'+(drift*(distance+6*i))+'px,'+(-depth*a)+'px) rotateX('
       +(drift*49)+'deg) rotateY('+(turn*a*side*20)+'deg) rotateZ('+(turn*drift*5)+'deg)'
   })
 }
}


 const intro=layer($('.intro .stage')),city=layer($('.city .stage')),film=layer($('.film .stage'))
 const team=layer($('.crew .stage')),end=layer($('footer'))
 const light=$('.atmosphere'),haze=$('.haze'),rings=$('.rings')
 const crest=$('.art'),spin=$('.spin'),lead=$('.lead'),foot=$('.hero-foot')
 const ringParts=all('.rings i')
 const introText=flight('.lead .eyebrow,.hero-foot>*',{distance:95,depth:275})
 const introActions=flight('.lead .primary,.lead .watch',{distance:-134,depth:240,spread:.18})
 const heading=all('.lead h1>span,.lead h1>em')
 // Retain each word as an accessible heading, while its characters leave
 // in alternating directions instead of sliding a flat line off the page.
 const letters=heading.map(line=>{
   const name=line.textContent
   line.setAttribute('aria-label',name)
   const glyphs=[...name].map(char=>{
     const el=document.createElement('b')
     el.textContent=char===' '?'\u00a0':char
     el.setAttribute('aria-hidden','true')
     return el
   })
   line.replaceChildren(...glyphs)
   return glyphs
 })
 const reels=$('.reels'),cityPanel=$('.city .stage')
 const cityText=flight('.city-ui .eyebrow,.scene-text h2,.scene-text p,.scene-text .textlink',{distance:54,side:-1})
 const status=flight('.status>div:first-child,.server-links>*,.deck-nav>*',{distance:42,depth:120})
 const explorer=$('.explorer'),tickets=all('.ticket')
 const filmLabels=flight('.film-label,.film-link,.movie-mark,.stamp,.expand-film i',{distance:44})
 const filmStage=$('.film .stage'),filmContent=$('.movie'),wall=$('.wall'),filmLink=$('.film-link')
 const teamStage=$('.crew .stage'),profile=flight('.profile .eyebrow,.alias,.assignment,.bio',{side:-1,distance:67})
 const teamControls=flight('.lineup-caption>*,.crew-prev,.crew-next',{distance:46})
 const rosterItems=flight('.member>span',{spread:.55,distance:43,depth:190})
 const spotlight=$('.spotlight'),slices=all('.face,.blade,.slash'),number=$('.squad-number')
 const footer=$('footer'),backdrop=$('footer>img')
 const exitText=flight('footer .eyebrow,footer h2,footer .actions>a',{distance:76,side:-1})
 const endTools=flight('.end .brand,.end nav a,.up',{distance:48,spread:.34})
 const navigation=all('.top .brand,.top nav a,.top .tools>*')
 let started=false
 return function play({layout,scroll,paused}){
  const {h,cityTop,filmTop,crewTop,end:bottom,centerX,centerY}=layout
  const position=limit(scroll/cityTop)
  const settle=ramp(position,.055,.38)
  const cityIn=ramp(position,.71,1)
  const toFilm=ramp(scroll,filmTop-h,filmTop)
  const toTeam=ramp(scroll,crewTop-h,crewTop)
  const toEnd=ramp(scroll,bottom-h,bottom)
  const homeVisible=paused||position<1
  const cityVisible=paused||(position>.425&&scroll<filmTop)
  const filmVisible=paused||scroll>filmTop-h&&scroll<crewTop
  const teamVisible=paused||scroll>crewTop-h&&scroll<bottom
  const endVisible=paused||scroll>bottom-h
  intro(homeVisible,paused||position<.92)
  city(cityVisible,paused||cityIn>.63&&toFilm<.52)
  film(filmVisible,paused||toFilm>=.52&&toTeam<.52)
  team(teamVisible,paused||toTeam>=.52&&toEnd<.52)
  end(endVisible,paused||toEnd>=.52)
  if(!started&&!paused){
    started=true
    navigation.forEach((el,i)=>el.animate([{opacity:0,transform:'perspective(720px) translate3d(0,-20px,-30px) rotateX(-54deg)'},{opacity:1,transform:getComputedStyle(el).transform}],{delay:30*i,duration:440,fill:'backwards',easing:'cubic-bezier(.2,.84,.22,1)'}))
  }
  if(homeVisible){
    const unpack=paused?0:ramp(position,.003,.30),center=paused?0:settle
    const skyExit=paused?0:ramp(position,.45,.9)
    // The head stays at its starting scale. It travels to the optical center,
    // holds still for a beat and only then lets the individual plates fall.
    const shift='translate3d('+(centerX*center)+'px,'+(centerY*center)+'px,0)'
    crest.style.transform=shift
    spin.style.transform=shift
    rings.style.translate='calc(-50% + '+centerX*center+'px) calc(-50% + '+centerY*center+'px)'
    crest.style.opacity=paused?1:1-ramp(position,.85,.965)
    ringParts.forEach((el,i)=>{
      const part=paused?0:ramp(position,.35+i*.045,.57+i*.045)
      el.style.opacity=1-part
      el.style.transform='perspective(870px) rotateX('+(part*60)+'deg) rotateZ('+((i%2?-1:1)*(part*55+center*13))+'deg) scale('+(1+part*.42)+')'
    })
    light.style.opacity=1-skyExit
    haze.style.translate=(Math.abs(centerX)>1?-center*14.8:0)+'% 0'
    introText(1,unpack)
    introActions(1,paused?0:ramp(position,0,.218))
    letters.forEach((row,i)=>row.forEach((el,j)=>{
      const delay=.012+i*.036+(row.length-j)*.006
      const f=paused?0:ramp(position,delay,.236+delay)
      const sign=j%2?1:-1
      el.style.opacity=1-f
      el.style.transform=f===0?'':'perspective(700px) translate3d('+(-f*(1.1+.12*j))+'em,'+((i?1:-1)*f*(.48+.23*(j%3)))+'em,'+(-f*(120+j*22))+'px) rotateY('+(sign*f*79)+'deg) rotateX('+((i?1:-1)*49*f)+'deg) rotateZ('+(sign*f*12)+'deg)'
    }))
    foot.inert=unpack>.83
    lead.inert=!paused&&position>.175
    spin.disabled=paused||position>.425
  }
  if(cityVisible){
    const entry=paused?1:cityIn,exit=paused?0:toFilm
    const seen=paused?1:ramp(position,.433,.88)
    cityPanel.style.opacity=1-ramp(exit,.45,1)
    reels.style.opacity=seen
    cityText(entry,exit)
    status(entry,exit)
    explorer.style.opacity=ramp(entry,0,.65)*(1-ramp(exit,.12,.82))
    explorer.style.transform='perspective(1060px) translate3d('+((1-entry)*15-exit*31)+'vw,'+((1-entry)*11-exit*8)+'svh,'+(-exit*350)+'px) rotateY('+((1-entry)*-32+exit*49)+'deg)'
    tickets.forEach((ticket,i)=>{
      const phase=1-entry+exit
      ticket.style.translate=((i%2?1:-1)*phase*24)+'% '+((i%2?1:-1)*phase*26)+'%'
    })
  }
  if(filmVisible){
    const entry=paused?1:toFilm,exit=paused?0:toTeam
    filmStage.style.opacity=paused?1:ramp(entry,0,.64)*(1-ramp(exit,.38,1))
    filmLabels(ramp(entry,.27,.93),ramp(exit,0,.46))
    filmLink.inert=exit>.27
    filmContent.style.translate=(1-entry)*25+'vw '+((1-entry)*7)+'svh'
    wall.style.translate='0 '+((1-entry)*18)+'svh'
  }
  if(teamVisible){
    const entry=paused?1:toTeam,exit=paused?0:toEnd
    const assemble=ramp(entry,.06,.96)
    teamStage.style.opacity=ramp(entry,0,.83)*(1-ramp(exit,.4,1))
    profile(ramp(entry,.18,1),ramp(exit,0,.74))
    teamControls(ramp(entry,.28,.95),ramp(exit,.12,.71))
    rosterItems(ramp(entry,.22,1),ramp(exit,0,.63))
    const factor=1-assemble+exit
    spotlight.style.transform='perspective(1180px) translate3d('+((1-assemble)*-15+exit*38)+'vw,0,'+(-factor*210)+'px) rotateY('+(factor*33)+'deg)'
    slices.forEach((el,i)=>{
      const drift=(i===1?0:i===0||i===3?-1:1)
      el.style.translate=(drift*factor*33)+'% '+((i%2?-1:1)*factor*39)+'%'
    })
    number.style.opacity=.68*(1-factor)
  }
  if(endVisible){
    const entry=paused?1:toEnd
    footer.style.opacity=ramp(entry,0,.8)
    backdrop.style.scale=1+(1-entry)*.21
    exitText(ramp(entry,.17,.94))
    endTools(ramp(entry,.35,1))
  }
 }
}
