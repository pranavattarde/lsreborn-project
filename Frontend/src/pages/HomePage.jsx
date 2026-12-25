import { useRef, useLayoutEffect } from 'react'
import { useFormAvailability } from './useFormAvailability'
import { mountScene } from '../midnight/scene'
import { canOpenPD, canReviewDepartments } from '../pd/access'

const invite = import.meta.env.VITE_DISCORD_INVITE || 'https://discord.gg/5C8xvCC66x'

export default function HomePage({ user, navigate, canReview, login, logout }) {
  const ref = useRef(null)
  const forms = useFormAvailability()
  const applicationLabel = forms?.serverMode === 'whitelisted' && forms.whitelist ? 'Apply for whitelist'
    : forms?.serverMode === 'allowlisted' && (forms.pd || forms.ems || forms.staff) ? 'Department forms'
    : 'Applications'
  const jobs = canReviewDepartments(user)
  const avatar = user?.avatar ? 'https://cdn.discordapp.com/avatars/' + user.id + '/' + user.avatar + '.png' : null

  useLayoutEffect(() => mountScene(ref.current), [])

  function follow(event) {
    const link = event.target.closest('a[href^="/"]')
    if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    navigate(link.pathname.slice(1))
  }

  return <div ref={ref} className="experience" onClick={follow}>
    <svg className="icons" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
      <symbol id="out" viewBox="0 0 24 24"><path d="M5 19 19 5M5 5h14v14"/></symbol>
      <symbol id="across" viewBox="0 0 24 24"><path d="M2 12h20m-9-9 9 9-9 9"/></symbol>
      <symbol id="down" viewBox="0 0 24 24"><path d="M12 2v20m-9-9 9 9 9-9"/></symbol>
      <symbol id="play" viewBox="0 0 24 24"><path d="m6 3 15 9-15 9Z" fill="currentColor"/></symbol>
      <symbol id="cross" viewBox="0 0 24 24"><path d="M4 4 20 20M20 4 4 20"/></symbol>
      <symbol id="discord" viewBox="0 0 24 24"><path fill="currentColor" stroke="none" fillRule="evenodd" d="M5 4 9 3.1l.7 1.4a24 24 0 0 1 4.6 0l.7-1.4 4 1C22 9 23 13 22.7 17.8A21 21 0 0 1 17 21l-1.2-2 2.5-1.2-.7-.6Q12 20 6.4 17.2l-.7.6L8.2 19 7 21a21 21 0 0 1-5.7-3.2C1 13 2 9 5 4Zm3.3 6.1a1.86 2.16 0 1 0 .01 4.32 1.86 2.16 0 0 0-.01-4.32Zm7.4 0a1.86 2.16 0 1 0 .01 4.32 1.86 2.16 0 0 0-.01-4.32Z"/></symbol>
    </svg>
    <header className="top">
     <a className="brand" href="#landing" aria-label="LSReborn home"><span>LS<span>REBORN</span></span></a>
     <nav aria-label="Explore LSReborn">
      <a href="#city">The city</a><a href="#film">Trailer</a><a href="#crew">Our team</a>
      <a href="/rules">Rulebook <svg><use href="#out"/></svg></a>
     </nav>
     <div className="tools">
      <a className="discord magnet" href={invite} target="_blank" rel="noopener noreferrer"><svg><use href="#discord"/></svg>Join Discord</a>
      <button className={avatar ? "menu magnet avatar" : "menu magnet"} aria-label="Open menu" aria-haspopup="dialog">{avatar && <img src={avatar} alt="" />}<i></i><i></i></button>
     </div>
    </header>
    <div className="reading"></div>
    <main>
     <section className="intro long" id="landing" aria-labelledby="title">
      <div className="stage">
       <div className="scene">
        <div className="atmosphere" aria-hidden="true">
         <div className="haze"></div>
         <div className="sky"></div>
         <div className="aura"></div>
        </div>
        <div className="rings" aria-hidden="true"><i></i><i></i><i><svg viewBox="0 0 400 400"><circle cx="200" cy="200" r="198" pathLength="120" strokeDasharray=".06 .94" strokeWidth="3"/></svg></i></div>
        <div className="art">
         <div className="wolf"><img src="/wolf.webp" alt="" width="1600" height="1600" fetchpriority="high" /></div>
         <canvas className="realtime" aria-hidden="true"></canvas>
         <canvas className="scrub" width="610" height="536" aria-hidden="true"></canvas>
        </div>
        <button className="spin" aria-label="Rotate the LSReborn wolf. Drag horizontally or use the arrow keys."></button>
       </div>
       <div className="lead">
        <div className="eyebrow"><b className="strokes" aria-hidden="true"></b> India <span>/</span> FiveM Roleplay</div>
        <h1 id="title" aria-label="Your city. Your story."><span>Your city.</span> <em>Your story.</em></h1>
        <div className="actions">
         <a href="#city" className="primary magnet">Enter the city <svg><use href="#down"/></svg></a>
         <button className="watch magnet" data-watch="" aria-haspopup="dialog"><i><svg><use href="#play"/></svg></i>Watch trailer</button>
        </div>
       </div>
       <div className="hero-foot">
        <a className="scroll micro" href="#city"><i></i> Scroll to explore</a>
        <div className="spin-note micro"><svg viewBox="0 0 32 22"><path d="M8 4h8C36 4 36 17 16 17S-4 6 6 5M10 1 6 5l4 4"/></svg> Drag to rotate</div>
        <button className="pause" aria-label="Pause motion" title="Pause motion"><i></i></button>
       </div>
      </div>
     </section>
     <section className="city long" id="city" aria-label="Explore the city">
      <div className="stage">
       <div className="reels"></div>
       <div className="city-ui">
        <div className="eyebrow"><b className="strokes"></b> Life in Los Santos <span>/</span> <span id="scene-num">01</span></div>
        <div className="scene-text" aria-live="polite"><h2></h2><p></p><a className="textlink" href="/life-at-lsr"><span></span> <svg><use href="#out"/></svg></a></div>
       </div>
       <div className="explorer">
        <div className="strip" role="group" aria-label="Explore city scenes. Drag, swipe or use arrow keys."></div>
        <div className="deck-nav">
         <button aria-label="Previous city scene" className="prev"><svg><use href="#across"/></svg></button>
         <div className="deck-dots" role="group" aria-label="City chapters"></div>
         <button aria-label="Next city scene" className="next"><svg><use href="#across"/></svg></button>
        </div>
       </div>
       <div className="status">
        <div><i></i><span className="micro">Server status</span><strong aria-live="polite">Checking…</strong><button title="Refresh server status" aria-label="Refresh server status"><svg viewBox="0 0 24 24"><path d="M20 5v6h-6M20 11a8 8 0 1 0-1 5"/></svg></button></div>
        <div className="server-links"><a className="textlink" href="/queue">Join queue <svg><use href="#out"/></svg></a>
        <a className="primary small" href="/apply"><span>{applicationLabel}</span><svg><use href="#out"/></svg></a></div>
       </div>
      </div>
     </section>
     <section className="film long" id="film" aria-label="Official trailer">
      <div className="stage">
        <div className="wall"></div>
        <div className="movie">
         <div className="play-error" hidden role="status">Trailer unavailable. Open for YouTube.</div>
         <button className="expand-film" data-watch="" aria-label="Watch full trailer" aria-haspopup="dialog">
          <span className="movie-mark"><span className="micro">LSReborn &nbsp; / &nbsp; V2</span><strong>City in motion.</strong></span>
          <i><svg><use href="#play"/></svg></i>
          <span className="micro stamp">Watch trailer <svg><use href="#out"/></svg></span>
          <span className="micro timecode" aria-hidden="true"></span>
          <span className="elapsed" aria-hidden="true"></span>
         </button>
        </div>
        <div className="film-label micro"><b className="strokes"></b> Official trailer <span> / </span> LSReborn V2</div>
        <a className="textlink film-link" href="/life-at-lsr">Life at LSR <svg><use href="#out"/></svg></a>
      </div>
     </section>
     <section id="crew" className="crew long" aria-label="Meet the team">
      <div className="stage">
       <div className="team-light"></div>
       <div className="team-lines" aria-hidden="true"></div>
       <div className="cast">
        <div className="profile">
         <div className="eyebrow"><b className="strokes"></b> Meet the team <span>/</span> <span className="position"></span></div>
          <div className="member-copy" aria-live="polite" aria-atomic="true">
          <h2 className="alias"></h2>
          <div className="assignment"></div>
          <p className="bio"></p>
         </div>
        </div>
        <div className="spotlight" aria-hidden="true">
          <div className="squad-number"></div>
          <div className="prism">
           <div className="slash"></div>
           <div className="face face-left"><img alt="" /></div>
           <div className="face face-main"><img alt="" /></div>
           <div className="face face-right"><img alt="" /></div>
           <div className="blade"></div>
          </div>
        </div>
       </div>
       <div className="lineup">
        <div className="lineup-caption">
         <span className="micro">Select a member</span>
         <div className="track" aria-hidden="true"><i></i></div>
         <button className="all-crew" aria-haspopup="dialog"><svg viewBox="0 0 20 20"><path d="M2 4h3m3 0h10M2 10h3m3 0h10M2 16h3m3 0h10"/></svg>Full roster</button>
        </div>
        <div className="lineup-rail">
         <button className="crew-prev" aria-label="Previous team member"><svg><use href="#across"/></svg></button>
         <div className="portraits" role="group" aria-label="Choose a team member"></div>
         <button className="crew-next" aria-label="Next team member"><svg><use href="#across"/></svg></button>
        </div>
       </div>
      </div>
     </section>
     <div className="outro"><footer>
       <img src="/midnight/crew.jpg" alt="" loading="lazy" />
       <div><div className="eyebrow"><b className="strokes"></b> LSReborn India</div><h2>See you <em>in the city.</em></h2>
       <div className="actions"><a className="primary magnet" href="/apply"><span>{applicationLabel}</span><svg><use href="#out"/></svg></a>
       <a className="discord magnet" href={invite} target="_blank" rel="noopener noreferrer"><svg><use href="#discord"/></svg>Join Discord</a></div></div>
       <div className="end"><a className="brand" href="#landing" aria-label="LSReborn home"><span>LS<span>REBORN</span></span></a>
       <nav aria-label="City services"><a href="/rules">Rulebook</a><a href="/news">News</a><a href="/store">Store</a><a href="/life-at-lsr">Life at LSR</a></nav>
       <a href="#landing" className="textlink up">Back to top<svg><use href="#down"/></svg></a></div>
     </footer></div>
    </main>
    <dialog id="directory" aria-label="LSReborn menu">
     <button className="close" aria-label="Close menu"><svg><use href="#cross"/></svg></button>
     <div className="eyebrow"><b className="strokes"></b> LSReborn</div>
     <nav><a href="#landing">Home</a><a href="#city">The city</a><a href="#film">Trailer</a><a href="#crew">The team</a></nav>
     <div className="services"><a href="/apply">{applicationLabel}</a><a href="/queue">Queue</a><a href="/rules">Rulebook</a><a href="/news">News</a><a href="/store">Store</a><a href="/life-at-lsr">Life at LSR</a>{canReview && <a href="/dashboard">Staff dashboard</a>}{jobs && <a href="/job-dashboard">Department reviews</a>}{canOpenPD(user) && <a data-police="true" href="/pd">PD portal</a>}<a href={invite}>Discord ↗</a></div>
     <div className="account-actions">{avatar && <img src={avatar} alt="" />}<span>{user?.username || "Guest"}</span><button type="button" onClick={()=>{ref.current.querySelector("#directory").close(); if(user) logout(); else login()}}>{user ? "Logout" : "Login"}</button></div>
    </dialog>
    <dialog id="roster" aria-label="Full team roster">
     <div className="roster-inner">
      <button className="close" aria-label="Close roster"><svg><use href="#cross"/></svg></button>
      <div className="eyebrow"><b className="strokes"></b> Full roster</div>
      <div className="members"></div>
     </div>
    </dialog>
    <dialog id="player" aria-label="Watch the official LSReborn trailer">
     <button className="close" aria-label="Close trailer"><svg><use href="#cross"/></svg></button>
     <div className="play-error" hidden role="status">Trailer playback interrupted</div>
     <a className="textlink" href="https://www.youtube.com/watch?v=Xr3GZDRQ1lo" target="_blank" rel="noopener noreferrer">Watch on YouTube <svg><use href="#out"/></svg></a>
    </dialog>
  </div>
}
