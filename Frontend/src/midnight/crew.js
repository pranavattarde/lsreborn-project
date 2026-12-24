import { teamMembers as members } from '../pages/team.js'

const avatar=m=>m.image==='/wolf.png'?m.image:'/midnight/small/'+m.image.split('/').pop().replace(/(-Avatar)?\.png$/,'.jpg')
const number=n=>String(n).padStart(2,'0')
const count=members.length
const limit=v=>Math.max(0,Math.min(1,v))

export function setupCrew(section, isPaused, afterClose, signal){
  const find=s=>section.querySelector(s)
  const cast=find('.cast'),bar=find('.portraits'),copy=find('.member-copy')
  const alias=find('.alias'),assignment=find('.assignment'),bio=find('.bio')
  const stage=find('.stage'),prism=find('.prism'),large=find('.squad-number')
  const counter=find('.position'),meter=find('.track i')
  const windows=[...section.querySelectorAll('.face')]
  const pictures=windows.map(w=>w.querySelector('img'))
  const modal=section.closest('.experience').querySelector('#roster'),directory=modal.querySelector('.members')
  const buttons=[]
  let shown=-1,selected=0,lastScroll=-1,animations=[]
  let visible=false
  const picturesFor=members.map(avatar)

  function show(index){
    if(!visible||index===shown)return
    const member=members[index]
    const dir=(index>shown?1:-1)
    const first=shown===-1
    shown=index
    const words=member.name.split(' ')
    const title=document.createElement('em')
    title.textContent=words.pop()
    alias.replaceChildren()
    if(words.length)alias.append(words.join(' ')+' ',document.createElement('br'))
    alias.append(title)
    assignment.textContent=member.role
    bio.textContent=member.desc
    counter.textContent=number(index+1)+' / '+number(count)
    large.textContent=number(index+1)
    meter.style.transform='scaleX('+((index+1)/count)+')'
    for(const img of pictures)img.src=picturesFor[index]
    buttons.forEach((btn,i)=>btn.classList.toggle('previewed',i===index))
    for(const a of animations)a.cancel()
    animations=[]
    if(first||isPaused())return
    // Each shutter slides a different distance. Previous animations are cancelled
    // on fast pointer movement, so a gesture cannot queue nine transitions.
    const ease='cubic-bezier(.17,.79,.22,1)'
    animations.push(copy.animate([{transform:'translate3d('+dir*31+'px,0,0)',opacity:.34},{transform:'none',opacity:1}],{duration:265,easing:ease}))
    windows.forEach((win,k)=>{
      const dy=dir*[13,-6,12][k]
      animations.push(win.animate([{transform:'translate3d('+(-dy*.33)+'%,'+dy+'%,0)',opacity:.38},{transform:'none',opacity:1}],{duration:270+k*42,easing:ease}))
    })
  }

  function select(index){
    selected=(index+count)%count
    buttons.forEach((btn,i)=>{
      btn.setAttribute('aria-pressed',i===selected)
      if(i===selected)directory.children[i].setAttribute('aria-current','true')
      else directory.children[i].removeAttribute('aria-current')
      btn.tabIndex=i===selected?0:-1
    })
    show(selected)
  }
  function go(index, keyboard=false){
    select(index)
    if(!isPaused()){
      const range=section.offsetHeight-stage.offsetHeight
      if(range>0)window.scrollTo({top:section.offsetTop+(selected+.5)*range/count,behavior:'instant'})
    }
    if(keyboard)buttons[selected].focus({preventScroll:true})
  }
  members.forEach((person,i)=>{
    const button=document.createElement('button')
    button.className='member'
    button.dataset.name=person.name
    button.setAttribute('aria-label',person.name+', '+person.role)
    button.innerHTML='<span><img alt="" draggable="false" decoding="async" loading="lazy" src="'+picturesFor[i]+'"></span>'
    button.onpointerenter=e=>{if(e.pointerType==='mouse'&&!isPaused())show(i)}
    button.onclick=()=>go(i)
    bar.append(button)
    buttons.push(button)
    const item=document.createElement('button')
    item.style.animationDelay=(i*22)+'ms'
    item.innerHTML='<img alt="" loading="lazy" decoding="async" src="'+picturesFor[i]+'"><span><strong></strong><small></small></span><svg><use href="#across"/></svg>'
    item.querySelector('strong').textContent=person.name
    item.querySelector('small').textContent=person.role
    item.onclick=()=>{modal.close();go(i,true)}
    directory.append(item)
  })
  bar.addEventListener('pointerleave',()=>show(selected),{signal})
  bar.onkeydown=e=>{
    const keys={ArrowLeft:selected-1,ArrowRight:selected+1,Home:0,End:count-1}
    if(Object.hasOwn(keys,e.key)){
      e.preventDefault()
      go(keys[e.key],true)
    }
  }
  find('.crew-prev').onclick=()=>go(selected-1)
  find('.crew-next').onclick=()=>go(selected+1)
  find('.all-crew').onclick=()=>modal.showModal()
  modal.querySelector('.close').onclick=()=>modal.close()
  modal.onclick=e=>{if(e.target===modal)modal.close()}
  modal.onclose=()=>{afterClose()}
  let swipe
  cast.addEventListener('pointerdown',e=>{
    if(!e.isPrimary||e.button!==0)return
    swipe={x:e.clientX,y:e.clientY}
    cast.setPointerCapture(e.pointerId)
  },{signal})
  cast.addEventListener('pointercancel',()=>swipe=null,{signal})
  cast.addEventListener('pointerup',e=>{
    if(!swipe)return
    const dx=e.clientX-swipe.x
    if(Math.abs(dx)>32&&Math.abs(dx)>Math.abs(e.clientY-swipe.y))go(selected+(dx<0?1:-1))
    swipe=null
  },{signal})
  select(0)
  return function render({scroll,crewTop,crewHeight,h,x,y}){
    visible=scroll>crewTop-h-48&&scroll<crewTop+crewHeight
    if(!visible){lastScroll=-1;return}
    const stationary=isPaused()
    const progress=limit((scroll-crewTop)/Math.max(1,crewHeight-h))
    const next=Math.min(count-1,Math.floor(progress*count))
    if(!stationary&&scroll!==lastScroll){
      if(next!==selected||shown!==selected)select(next)
      lastScroll=scroll
    }else if(shown===-1)show(selected)
    const arrival=stationary?1:limit((scroll-crewTop+h)/(.96*h))
    const tilt=stationary?0:x*6
    const offset=stationary?0:Math.sin(progress*Math.PI*2)*3
    prism.style.transform='perspective(1050px) translate3d('+(12*(1-arrival)+tilt*.6)+'%,'+(offset-y*1.8)+'%,0) rotateY('+(tilt-16*(1-arrival))+'deg) rotateX('+(-y*4)+'deg)'
    large.style.transform='translate3d('+(-tilt*1.2)+'%,'+(-offset*1.6)+'%,0)'
  }
}
