import React, {useEffect,useRef,useState} from 'react'
import {motion,AnimatePresence,useReducedMotion} from 'framer-motion'
import {ArrowUpRight,ArrowRight,BookOpen,ChevronDown,Play,UsersRound,RefreshCw,CarFront,House,Drama,ShieldCheck,Plus} from 'lucide-react'
import {teamMembers} from './team'

const statusURL = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '') + '/api/status'

const features=[
  [CarFront,'Custom Cars','Bring your build to a late-night meet. A conversation over an open bonnet might be the start of your next crew.'],
  [House,'Player Housing','Make a place your own, invite the neighbours over and give your character a life away from work.'],
  [Drama,'Illegal Jobs','Your character can take a risk for a quick payout. The consequences follow them long after the job ends.'],
  [ShieldCheck,'Whitelisted PD','Apply to the police department, meet your partner and get to know the people on your beat.']
]
function Reveal({children,className}){
  const reduced=useReducedMotion()
  return <motion.section className={className} initial={reduced?false:{opacity:0,y:20}} whileInView={{opacity:1,y:0}} viewport={{once:true,amount:.06}} transition={{duration:.52,ease:[.19,.72,.24,1]}}>{children}</motion.section>
}
export function ServerBar({linkTo}){
  const [status,setStatus]=useState(null)
  const [run,reload]=useState(0)
  const [loading,setLoading]=useState(true)
  useEffect(()=>{
    let cancelled = false
    let controller, nextUpdate, timeout
    async function update(){
      setLoading(true)
      controller = new AbortController()
      timeout = setTimeout(() => controller.abort(), 12000)
      try {
        const response = await fetch(statusURL, {signal: controller.signal, cache: 'no-store'})
        if(!response.ok) throw new Error('Server status unavailable')
        const fresh = await response.json()
        if(!cancelled) setStatus(fresh || {online:false})
      } catch {
        if(!cancelled) setStatus({online:false})
      } finally {
        clearTimeout(timeout)
        if(!cancelled){
          setLoading(false)
          nextUpdate = setTimeout(update, 30000)
        }
      }
    }
    update()
    return () => {
      cancelled = true
      clearTimeout(nextUpdate)
      clearTimeout(timeout)
      controller.abort()
    }
  }, [run])
  const available = status?.online === true && Number.isInteger(status.players) && status.players >= 0
  const hasCapacity = available && Number.isInteger(status.maxPlayers) && status.maxPlayers > 0
  const text=!status?'Connecting…':available?'Live server':'Status unavailable'
  return <section className="city-status" aria-label="LSReborn server status">
    <div className="status-title">
      <small>LSReborn status</small>
      <div aria-live="polite"><span className={'status-lamp '+(available?'on':'')}/><strong>{text}</strong>
      <button type="button" aria-label="Refresh server status" disabled={loading} onClick={()=>reload(n=>n+1)}><RefreshCw size={15} className={loading?'animate-spin':''}/></button></div>
    </div>
    <div className="capacity">
      <div className="capacity-label"><UsersRound size={19}/><span>Active citizens</span><strong>{available?status.players:'—'} <span>/ {hasCapacity?status.maxPlayers:'—'}</span></strong></div>
      <div className="occupancy"><motion.div initial={{scaleX:0}} animate={{scaleX:hasCapacity?Math.min(1,status.players/status.maxPlayers):0}} transition={{duration:.85,ease:'easeOut'}}/></div>
    </div>
    <div className="status-actions">
      <a className="join-discord" href={import.meta.env.VITE_DISCORD_INVITE || 'https://discord.gg/5C8xvCC66x'} target="_blank" rel="noopener noreferrer">
        <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M20.3 4.4A20 20 0 0 0 15.4 3l-.65 1.46a17 17 0 0 0-5.52 0L8.58 3A19 19 0 0 0 3.7 4.4C.55 9.14-.32 13.7.15 18.15a20 20 0 0 0 6.03 3.04l1.2-2.06a10 10 0 0 1-1.85-.89l.45-.35c3.92 1.8 8.13 1.8 12.02 0l.47.35c-.6.35-1.23.65-1.88.89l1.21 2.06a19.8 19.8 0 0 0 6.05-3.04c.5-5.16-.9-9.7-3.55-13.75ZM8.1 15.46c-1.15 0-2.08-1.1-2.08-2.45s.9-2.46 2.08-2.46c1.17 0 2.1 1.11 2.08 2.46 0 1.35-.91 2.45-2.08 2.45Zm7.8 0c-1.16 0-2.08-1.1-2.08-2.45s.9-2.46 2.08-2.46c1.16 0 2.1 1.11 2.08 2.46 0 1.35-.91 2.45-2.08 2.45Z"/></svg>
        Join community
      </a>
      <a className="apply-btn" {...linkTo('queue')}>Join queue <ArrowUpRight size={17}/></a>
    </div>
  </section>
}
export const trailerId = 'Xr3GZDRQ1lo'
const playerOrigin = 'https://www.youtube-nocookie.com'

export function TrailerPlayer({muted = false}){
  const frame = useRef(null)
  const progress = useRef(0)
  const retries = useRef(0)
  const [start, setStart] = useState(0)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    function receive(event){
      if(event.origin !== playerOrigin || !frame.current || event.source !== frame.current.contentWindow) return
      let data
      try { data = JSON.parse(event.data) } catch { return }
      if(data?.event === 'infoDelivery'){
        const seconds = data.info?.currentTime
        if(Number.isFinite(seconds) && seconds > 0) progress.current = seconds
      }
      if(data?.event === 'onStateChange' && data.info === 0){
        retries.current = 0
        progress.current = 0
        if(start) setStart(0)
      }
      if(data?.event !== 'onError') return
      // Recover a transient HTML5 playback failure. Never override a pause,
      // retry a restricted video, or keep reloading a stalled player.
      const resume = Math.floor(progress.current) - 1
      if(data.info === 5 && resume > start + 3 && retries.current < 3){
        retries.current++
        setStart(resume)
      } else {
        setFailed(true)
      }
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [start])

  function listen(event){
    const player = event.currentTarget.contentWindow
    const send = message => player.postMessage(JSON.stringify(message), playerOrigin)
    send({event:'listening',id:1})
    for(const name of ['onStateChange','onError']){
      send({event:'command',func:'addEventListener',args:[name]})
    }
  }
  if(failed) return <div className="trailer-fallback" role="status">
    <span>Trailer playback interrupted</span>
    <a href={'https://www.youtube.com/watch?v='+trailerId} target="_blank" rel="noreferrer">
      Watch on YouTube <ArrowUpRight size={18}/>
    </a>
  </div>
  // A one-video YouTube loop requires both loop and playlist.
  const params = new URLSearchParams({
    autoplay:'1', mute:muted?'1':'0', loop:'1', playlist:trailerId,
    playsinline:'1', rel:'0', controls:'1', enablejsapi:'1', origin:window.location.origin
  })
  if(start) params.set('start',String(start))
  return <iframe key={start} ref={frame} onLoad={listen} title="LSReborn trailer" src={playerOrigin+'/embed/'+trailerId+'?'+params}
    allow="autoplay; encrypted-media; picture-in-picture" allowFullScreen referrerPolicy="strict-origin-when-cross-origin"/>
}

export function CityIntro({play,linkTo,trailerOpen}){
  const [active,setActive]=useState(-1)
  return <>
    <Reveal className="why-lsr">
      <div className="why-copy">
        <small className="ls-kicker">Los Santos &nbsp; / &nbsp; India</small>
        <h2>Why <em>LSReborn?</em></h2>
        <p>Run a garage, patrol the city or find a place to call home. Our community builds the stories, with custom scripts, a player economy and a staff team that keeps things fair.</p>
        <a className="ls-link" {...linkTo('apply')}>Start your journey <ArrowRight size={18}/></a>
      </div>
      <div className="ls-features">
        {features.map(([Icon,name,body],index)=><div className="ls-feature" key={name}>
          <button aria-controls={'about-'+index} aria-expanded={active===index} onClick={()=>setActive(v=>v===index?-1:index)}><Icon size={23} strokeWidth={1.65}/><span>{name}</span><Plus size={18}/></button>
          <div id={'about-'+index} aria-hidden={active!==index} className={active===index?'reveal-line is-open':'reveal-line'}><div><p>{body}</p></div></div>
        </div>)}
      </div>
    </Reveal>
    <Reveal className="ls-film">
      <div className="movie-shot">
        {trailerOpen ? <img src="/Media/LSR_Bg.png" alt="LSReborn trailer artwork"/> : <TrailerPlayer muted/>}
      </div>
      <div className="film-copy">
        <small className="ls-kicker">Official trailer &nbsp; / &nbsp; V2</small>
        <h2>Experience the<br/><em>next generation.</em></h2>
        <p>From the city lights of Los Santos to the dirt roads of Sandy Shores, see what changed in V2. New heists, a rebuilt gang system and smoother performance across the city.</p>
        <div className="film-actions">
          <button className="movie-action" aria-haspopup="dialog" onClick={play}><i><Play size={20} fill="currentColor"/></i>Watch trailer</button>
          <a className="ls-link" {...linkTo('rules')}><BookOpen size={19}/>Read server rules <ArrowRight size={17}/></a>
        </div>
      </div>
    </Reveal>
  </>
}
function Member({person,selected,toggle,index}){
  const red=useReducedMotion()
  function tilt(e){
    if(red||e.pointerType!=='mouse')return
    const el=e.currentTarget,b=el.getBoundingClientRect()
    el.style.setProperty('--turn',((e.clientX-b.left)/b.width-.5)*9+'deg')
    el.style.setProperty('--pitch',(.5-(e.clientY-b.top)/b.height)*8+'deg')
  }
  function reset(e){
    e.currentTarget.style.removeProperty('--turn')
    e.currentTarget.style.removeProperty('--pitch')
  }
  return <motion.li initial={red?false:{opacity:0,y:14}} animate={{opacity:1,y:0}} exit={{opacity:0,y:10}} transition={{duration:.26,delay:.045*(index%4)}}>
    <button className="crew-card" type="button" aria-expanded={selected} aria-label={person.name+', '+person.role} aria-describedby={'bio-'+index} onPointerMove={tilt} onPointerLeave={reset} onClick={toggle} onKeyDown={e=>{if(selected&&e.key==='Escape')toggle()}}>
      <img src={person.image} alt="" loading="lazy" onError={e=>{if(!e.currentTarget.src.endsWith('/dragon_logo.png'))e.currentTarget.src='/dragon_logo.png'}}/>
      <span className="crew-scrim"/>
      <span className="crew-plus"><Plus size={17}/></span>
      <span className="identity">
        <small>{person.role}</small><strong>{person.name}</strong>
        <span className="bio" id={'bio-'+index}><span>{person.desc}</span></span>
      </span>
    </button>
  </motion.li>
}
export function Team(){
  const [expanded,setExpanded]=useState(false)
  const [focus,setFocus]=useState(null)
  const root=useRef(null)
  const red=useReducedMotion()
  const visible=teamMembers.filter(m=>expanded||!m.hidden)
  function changeSize(){
    if(expanded && root.current.getBoundingClientRect().top<0) root.current.scrollIntoView({behavior:red?'instant':'smooth'})
    setExpanded(v=>!v)
    setFocus(null)
  }
  return <Reveal className="crew-section">
    <div className="crew-heading" ref={root}>
      <div><small className="ls-kicker">The team</small><h2>Meet the <em>legends.</em></h2></div>
      <p>The people behind LSReborn, from community management to the teams running PD and EMS.</p>
    </div>
    <ul className="crew-grid" id="roster">
      <AnimatePresence initial={false}>
        {visible.map((person,index)=><Member key={person.name} person={person} index={index} selected={focus===person.name} toggle={()=>setFocus(f=>f===person.name?null:person.name)}/>)}
      </AnimatePresence>
    </ul>
    <button className="full-roster" type="button" aria-expanded={expanded} aria-controls="roster" onClick={changeSize}>{expanded?'Show less':'View full roster'} <ChevronDown size={18}/></button>
  </Reveal>
}
