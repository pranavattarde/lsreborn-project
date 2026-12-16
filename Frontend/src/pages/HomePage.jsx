import React, {useRef, useState} from "react"
import {useFormAvailability} from "./useFormAvailability"
import {ArrowRight,ArrowUpRight,ArrowDown,Play,X} from "lucide-react"
import {motion, useReducedMotion, useScroll, useTransform, AnimatePresence} from "framer-motion"
import DialogPortal from "../components/DialogPortal"
import {ServerBar, CityIntro, Team, TrailerPlayer, trailerId} from "./HomeSections"

const scenes=[
  ["/Media/PD_Fleet_1.png","Los Santos police fleet at dusk"],
  ["/Media/Update_1.png","Winter lights at the plaza"],
  ["/Media/LSR_Bg.png","LSReborn trailer artwork"]
]
const tiles=[["Get involved","Departments","apply",0],["Watch","Life at LSR","life-at-lsr",2],["Learn","City rules","rules",1]]
function SceneTile({item,index,linkTo}){
  const [tag,title,route,image]=item
  const reduced=useReducedMotion()
  function tilt(e){
    if(reduced||e.pointerType!=="mouse")return
    const card=e.currentTarget, b=card.getBoundingClientRect()
    const x=(e.clientX-b.left)/b.width, y=(e.clientY-b.top)/b.height
    card.style.setProperty("--ry",((x-.5)*10)+"deg")
    card.style.setProperty("--rx",((.5-y)*9)+"deg")
    card.style.setProperty("--light",x*100+"%")
  }
  return <motion.div initial={{opacity:0,y:reduced?0:18}} whileInView={{opacity:1,y:0}} viewport={{once:true,amount:.12}} transition={{duration:.48,delay:index*.075}}>
    <a className="city-tile" {...linkTo(route)} onPointerMove={tilt} onPointerLeave={e=>e.currentTarget.removeAttribute("style")}>
      <img src={scenes[image][0]} alt="" loading="lazy"/>
      <div><small>0{index+1} / {tag}</small><strong>{title}<ArrowUpRight/></strong></div>
    </a>
  </motion.div>
}
function Trailer({close,position}){
  return <DialogPortal label="Official LSReborn trailer" onClose={close}>
    <div className="movie-back" onClick={close}><div className="movie" onClick={e=>e.stopPropagation()}>
      <div className="row-bar"><span>LSReborn &nbsp; / &nbsp; Official trailer</span><button className="icon-btn" onClick={close} aria-label="Close trailer"><X size={20}/></button></div>
      <TrailerPlayer position={position}/>
      <a href={'https://www.youtube.com/watch?v='+trailerId} target="_blank" rel="noreferrer">Open official trailer <ArrowUpRight size={16}/></a>
    </div></div>
  </DialogPortal>
}
export default function HomePage({setPage, onApplyClick, onQueueClick}){
  const [trailerOpen, setTrailerOpen] = useState(false)
  const forms = useFormAvailability()
  const applicationLabel = forms?.serverMode === 'whitelisted' && forms.whitelist ? 'Apply for whitelist'
    : forms?.serverMode === 'allowlisted' && (forms.pd || forms.ems || forms.staff) ? 'Department forms'
    : 'Applications'
  const position = useRef(0)
  const play = () => setTrailerOpen(true)
  const playFromStart = () => {
    position.current = 0
    play()
  }

  function linkTo(page){
    return {
      href: '/' + page,
      onClick(event){
        if(event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        if(page === 'apply') return onApplyClick()
        if(page === 'queue') return onQueueClick()
        setPage(page)
      }
    }
  }

  const [frame,setFrame]=useState(0),more=useRef(null),red=useReducedMotion()
  const {scrollY}=useScroll(),y=useTransform(scrollY,[0,1100],[0,226])
  return <div className="night-home">
    <section className="night-hero">
      <motion.div className="scene-bg" style={{y:red?0:y}}>
        <AnimatePresence initial={false}><motion.img key={frame} src={scenes[frame][0]} alt={scenes[frame][1]} initial={{opacity:0}} animate={{opacity:1}} exit={{opacity:0}} transition={{duration:red?0:.55}}/></AnimatePresence>
      </motion.div>
      <div className="hero-copy">
        <small><i/>India &nbsp; / &nbsp; FiveM roleplay</small>
        <h1>Your city.<br/><em>Your story.</em></h1>
        <div className="hero-actions">
          <a {...linkTo('apply')} className="apply-btn">{applicationLabel} <ArrowUpRight size={20}/></a>
          <button className="watch-btn" aria-haspopup="dialog" onClick={playFromStart}><i><Play size={13} fill="currentColor"/></i>Watch trailer</button>
        </div>
      </div>
      <div className="bottom-bar">
        <button onClick={()=>setFrame(i=>(i+1)%3)} aria-label="Show next scene"><span>0{frame+1}</span><b><i style={{width:((frame+1)*100/3)+"%"}}/></b>03 <ArrowRight size={15}/></button>
        <button onClick={()=>more.current.scrollIntoView({behavior:red?"instant":"smooth"})}>Discover <ArrowDown size={15}/></button>
      </div>
    </section>
    <div ref={more}>
      <ServerBar linkTo={linkTo}/>
      <CityIntro play={play} linkTo={linkTo} trailerOpen={trailerOpen} position={position}/>
      <Team/>
    </div>
    <section className="city-section">
      <div className="row-bar"><h2>Inside the city</h2><a {...linkTo('life-at-lsr')}>Explore all <ArrowRight size={18}/></a></div>
      <div className="city-grid">{tiles.map((t,i)=><SceneTile key={t[1]} index={i} item={t} linkTo={linkTo}/>)}</div>
    </section>
    {trailerOpen && <Trailer position={position} close={()=>setTrailerOpen(false)}/>}
  </div>
}
