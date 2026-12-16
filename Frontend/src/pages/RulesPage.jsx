import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Shield, AlertTriangle, ChevronRight, ChevronLeft, AlertOctagon, RotateCcw, CheckCircle2 } from 'lucide-react';

// A leaf has two faces. On small screens, move across each spread one face
// at a time so the back of each leaf stays readable after the page turn.
const Rules = () => {
    const [page, setPage] = useState(0);
    const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 850px)').matches);
    const [hover, setHover] = useState(0);
    const [drag, setDrag] = useState(null);
    const [turning, setTurning] = useState(null);
    const pointer = useRef(null);
    const stage = useRef(null);
    const last = sheets.length * 2 - 1;
    const sheet = Math.ceil(page / 2);
    const cover = page === 0;
    const end = page === last;
    const left = compact ? page : Math.max(0, 2 * sheet - 1);
    const right = compact ? page : Math.min(last, 2 * sheet);
    const offset = compact ? (page % 2 ? 0 : -50) : (cover ? -25 : end ? 25 : 0);
    const destination = direction => Math.max(0, Math.min(last, direction > 0 ? right + 1 : left - 1));
    const pageLabel = cover ? "Cover" : end ? "End" : String(left).padStart(2, '0') +
        (left !== right ? '–' + String(right).padStart(2, '0') : '') + ' / ' + String(last - 1).padStart(2, '0');

    const move = useCallback((next) => {
        pointer.current = null;
        setHover(0);
        setDrag(null);
        const nextSheet = Math.ceil(next / 2);
        setTurning(sheet === nextSheet ? null : Math.min(sheet, nextSheet));
        setPage(next);
    }, [sheet]);

    useEffect(() => {
        const query = window.matchMedia('(max-width: 850px)');
        const resize = () => { setCompact(query.matches); setDrag(null); pointer.current = null; };
        query.addEventListener('change', resize);
        return () => query.removeEventListener('change', resize);
    }, []);
    useEffect(() => {
        const onKey = e => {
            if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey ||
                e.target.closest?.('input,textarea,select,[contenteditable=true],dialog') || document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
            const box = stage.current.getBoundingClientRect();
            if (box.top > innerHeight || box.bottom < 0) return;
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                e.preventDefault();
                if (!e.repeat) move(destination(e.key === 'ArrowRight' ? 1 : -1));
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    });

    function edge(direction) {
        const next = destination(direction);
        if (next === page) return null;
        const side = direction > 0 ? 'right' : 'left';
        const canFold = sheet !== Math.ceil(next / 2);
        return <div aria-hidden="true" className={'rule-edge rule-' + side}
            style={{ [side]: !compact && (cover || end) ? '25%' : 0 }}
            onPointerEnter={e => { if (e.pointerType === 'mouse' && canFold) setHover(direction); }}
            onPointerLeave={() => setHover(0)}
            onPointerDown={e => {
                if (e.button !== 0 || !e.isPrimary) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                pointer.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
            }}
            onPointerMove={e => {
                const start = pointer.current;
                if (!start || e.pointerId !== start.id) return;
                const distance = direction * (start.x - e.clientX);
                const width = stage.current.clientWidth / (compact ? 1 : 2);
                const progress = Math.min(.94, Math.max(0, distance / width));
                if (distance > 4) setDrag({ direction, progress, canFold });
            }}
            onPointerCancel={() => { pointer.current = null; setDrag(null); setHover(0); }}
            onPointerUp={e => {
                const start = pointer.current;
                if (!start || e.pointerId !== start.id) return;
                const dx = start.x - e.clientX, dy = start.y - e.clientY;
                const tap = Math.hypot(dx, dy) < 9;
                move(tap || (direction * dx > 30 && Math.abs(dx) > Math.abs(dy)) ? next : page);
            }}
        />;
    }

    const pan = drag && !drag.canFold ? -drag.direction * drag.progress * 50 : 0;
    const fold = drag ? (drag.canFold ? drag.direction : 0) : hover;
    const topSheet = fold === 1 ? sheet : fold === -1 ? sheet - 1 : turning;
    return <section className="rule-library" aria-label="Server rules">
        <div className="rule-heading">
            <span>Official Protocol V2.0</span>
            <h1>SERVER <em>RULES</em></h1>
        </div>
        <div className={'rule-stage' + (compact ? ' rule-small' : '') + (drag ? ' rule-drag' : '')} ref={stage}>
            <div className="rule-camera">
                <div className="rule-volume" style={{ transform: 'translateX(' + (offset + pan) + '%)' }}>
                    {sheets.map((leaf, index) => {
                        const flipped = index < sheet;
                        let angle = flipped ? -180 : 0;
                        if (fold && index === topSheet) angle -= fold * (drag ? drag.progress * 180 : 9);
                        const order = index === topSheet ? 20 : flipped ? index + 1 : sheets.length - index;
                        return <div key={index} className="rule-leaf"
                            style={{ transform: 'rotateY(' + angle + 'deg)', zIndex: order }}>
                            {['front', 'back'].map((face, side) => {
                                const num = 2 * index + side;
                                const hidden = num < left || num > right;
                                return <div key={face} className={'rule-face rule-face-' + face}
                                    inert={hidden ? '' : undefined} aria-hidden={hidden}
                                    onClick={num === 0 && page === 0 ? () => move(1) : undefined}>
                                    {typeof leaf[face] === 'function' ? leaf[face](move) : leaf[face]}
                                </div>;
                            })}
                        </div>;
                    })}
                </div>
            </div>
            {edge(-1)}
            {edge(1)}
        </div>
        <div className="rule-controls">
            <button type="button" aria-label="Previous page" disabled={cover} onClick={() => move(destination(-1))}>
                <ChevronLeft size={18} /> Previous
            </button>
            <span aria-live="polite">{pageLabel}</span>
            <button type="button" aria-label="Next page" disabled={end} onClick={() => move(destination(1))}>
                Next <ChevronRight size={18} />
            </button>
        </div>
        <p className="rule-tip">Tap an edge, drag or use the arrow keys</p>
        <style>{bookStyles}</style>
    </section>;
};

const bookStyles = `
.rule-library {
    --cyan: var(--accent, #27e0f7);
    --swing: .58s cubic-bezier(.22,.7,.25,1);
    position:relative; isolation:isolate; text-align:center; padding-top:8px; overflow-x:clip;
    background:radial-gradient(ellipse at 50% 50%,#0e394758,transparent 66%);
}
.rule-heading {margin:0 auto 26px}
.rule-heading>span,.rule-controls>span,.rule-tip {
    font:600 11px/1.5 Consolas,monospace; text-transform:uppercase; letter-spacing:.14em;
}
.rule-heading>span,.rule-heading h1 em {color:var(--cyan); font-style:normal}
.rule-heading h1,.rule-cover .rule-cover-title {
    font:400 clamp(42px,4.3vw,70px)/1 Impact,'Arial Narrow',sans-serif;
    color:#f7f9ff; letter-spacing:-.025em; margin:8px 0 0;
}
.rule-cover .rule-cover-title {font-size:clamp(36px,7vw,66px);margin:0 0 18px}
.rule-stage {position:relative;width:min(100%,936px);height:clamp(465px,63svh,635px);margin:auto;text-align:left}
.rule-camera {width:100%;height:100%;perspective:2350px}
.rule-volume {position:relative;width:100%;height:100%;transform-style:preserve-3d;transition:transform var(--swing)}
.rule-leaf {position:absolute;inset:0 0 0 50%;transform-origin:left center;transform-style:preserve-3d;transition:transform var(--swing)}
.rule-face {position:absolute;inset:0;overflow:hidden;border-radius:3px 13px 13px 3px;
    border:1px solid #344657;background:#0e1a26;box-shadow:4px 0 0 -2px #2b3948,7px 0 0 -4px #607384,0 12px 40px #0004;
    -webkit-backface-visibility:hidden;backface-visibility:hidden}
.rule-face::after {content:'';position:absolute;inset:0;pointer-events:none;
    background:linear-gradient(90deg,#02070c8f,#0000 6%,#ffffff05 86%,#0000);z-index:15}
.rule-face-back {transform:rotateY(180deg);border-radius:13px 3px 3px 13px;box-shadow:-4px 0 0 -2px #2b3948,-7px 0 0 -4px #607384,0 12px 40px #0004}
.rule-face-back::after {transform:scaleX(-1)}
.rule-paper {padding:clamp(19px,2.25vw,32px);background:#101d2a}
.rule-library .custom-scrollbar {scrollbar-width:thin;scrollbar-color:#4a687b transparent;outline-offset:-1px}
.rule-paper .text-\\[10px\\]:not(.font-mono) {font-size:12px}
.rule-cover,.rule-back {background:radial-gradient(ellipse at 50% 30%,#123144,#0b1825 68%,#091521);isolation:isolate}
.rule-cover img {mix-blend-mode:screen;border-radius:12%}
.rule-cover {cursor:pointer}
.rule-cover::before,.rule-back::before {content:'';position:absolute;inset:13px;border:1px solid #7ae1e92e;border-radius:4px;pointer-events:none}
.rule-cover::after {content:'';position:absolute;inset:0 auto 0 12px;width:2px;background:#0108128f;box-shadow:2px 0 0 #ffffff0c}
.rule-edge {position:absolute;z-index:30;top:0;bottom:0;width:25px;cursor:grab;touch-action:pan-y;user-select:none}
.rule-drag .rule-leaf,.rule-drag .rule-volume {transition:none}
.rule-drag .rule-edge {cursor:grabbing}
.rule-controls {display:grid;grid-template-columns:1fr minmax(88px,1fr) 1fr;align-items:center;gap:10px;max-width:395px;margin:20px auto 0}
.rule-controls>span {font-size:12px;letter-spacing:.06em;color:var(--cyan)}
.rule-controls button {display:flex;align-items:center;justify-content:center;gap:5px;color:white;
    height:43px;font-weight:600;font-size:14px;border:1px solid #354655;border-radius:7px;background:#101b28;transition:.2s}
.rule-controls button:disabled {opacity:.42;cursor:default}
.rule-controls button:hover:not(:disabled) {color:var(--cyan);border-color:var(--cyan);transform:translateY(-2px)}
.rule-controls button:active:not(:disabled) {scale:.96}
.rule-library .rule-tip {margin:12px auto 0;font-size:10px;color:#9caec1}
.rule-small {width:min(100%,462px);height:clamp(455px,64svh,620px);overflow:clip;border-radius:11px}
.rule-small .rule-volume {width:200%}
.rule-small .rule-edge {width:19px}
.rule-small .rule-face {border-radius:11px}
.rule-small .rule-paper {padding:21px}
.rule-small .rule-cover {padding:17px}
.rule-small .rule-cover .rule-cover-title {font-size:clamp(38px,13vw,62px)}
@media(max-width:450px) {
    .rule-heading {margin-bottom:20px}
    .rule-controls {gap:4px;grid-template-columns:1fr minmax(82px,1fr) 1fr}
    .rule-controls button {font-size:12px;gap:1px}
    .rule-library .rule-tip {letter-spacing:.04em}
}
@media(prefers-reduced-motion:reduce) {
    .rule-library .rule-leaf,.rule-library .rule-volume {transition:none}
}
`;

// --- CONTENT COMPONENTS ---

const PageContainer = ({ children, pageNum, title }) => {
    const scrollArea = useRef(null);
    const [progress, setProgress] = useState(1);
    const updateProgress = useCallback(() => {
        const area = scrollArea.current;
        if (!area) return;
        setProgress((area.scrollTop + area.clientHeight + 1) / Math.max(1, area.scrollHeight));
    }, []);
    useEffect(() => {
        const observer = new ResizeObserver(updateProgress);
        observer.observe(scrollArea.current);
        observer.observe(scrollArea.current.lastElementChild);
        return () => observer.disconnect();
    }, [updateProgress]);

    return (
    <div className="rule-paper h-full flex flex-col relative overflow-hidden">
        {/* Header */}
        <div className="flex justify-between items-center border-b border-white/5 pb-3 mb-3 shrink-0 z-10">
            <span className="text-[10px] text-cyan-300 font-mono tracking-widest uppercase flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-cyan-400" />
                LSREBORN ROLEPLAY
            </span>
            <span className="text-xs text-cyan-300 font-mono">{pageNum}</span>
        </div>

        {/* Content Area - Scrollable with proper touch support */}
        <div
            className="flex-1 min-h-0 overflow-y-auto custom-scrollbar relative z-10 pr-2" tabIndex={0} role="region" aria-label={title}
            ref={scrollArea} onScroll={updateProgress}
            style={{
                touchAction: 'pan-y',
                WebkitOverflowScrolling: 'touch'
            }}
        >
            <h2 className="text-xl md:text-2xl font-bold text-white mb-3 tracking-tight uppercase">{title}</h2>
            <div className="space-y-3">
                {children}
            </div>
        </div>

        {/* Footer Decoration */}
        <div className="mt-2 pt-2 border-t border-white/5 flex items-center gap-2 shrink-0 z-10">
            <div className="h-0.5 w-16 bg-slate-700">
                <div className="bg-cyan-400 h-full origin-left" style={{transform:'scaleX(' + Math.min(1, progress) + ')'}} />
            </div>
            {progress < 1 && <span className="text-[10px] font-mono text-cyan-300">SCROLL ↓</span>}
            <div className="ml-auto text-[9px] font-mono text-slate-400">SEC. 84-B</div>
        </div>
    </div>
    );
};

const RuleBlock = ({ title, content, variant = 'neutral' }) => {
    const styles = {
        neutral: 'border-slate-800 bg-slate-900/30 text-slate-300 hover:border-slate-700 hover:bg-slate-900/50',
        danger: 'border-red-900/30 bg-red-950/10 text-red-200 hover:border-red-800/50 hover:bg-red-900/20',
        warning: 'border-amber-900/30 bg-amber-950/10 text-amber-200 hover:border-amber-800/50 hover:bg-amber-900/20'
    };

    return (
        <div className={`p-3 rounded-lg border transition-all duration-300 ${styles[variant]} group cursor-default`}>
            <div className="flex items-start gap-3 mb-2">
                {variant === 'danger' && <AlertOctagon size={16} className="text-red-400 mt-0.5 shrink-0" />}
                {variant === 'warning' && <AlertTriangle size={16} className="text-amber-400 mt-0.5 shrink-0" />}
                {variant === 'neutral' && <div className="w-1.5 h-1.5 rounded-full bg-slate-500 mt-2 shrink-0" />}
                <h3 className="font-bold text-sm leading-tight">{title}</h3>
            </div>
            <p className="text-[13px] leading-relaxed opacity-95 pl-4 border-l border-white/5 ml-0.5">{content}</p>
        </div>
    );
};

const CoverPage = () => (
    <div className="rule-cover h-full flex flex-col items-center justify-center text-center relative p-8">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_50%,rgba(34,211,238,0.05),transparent_70%)]" />

        <div className="w-28 h-28 mb-7 relative group">
            <div className="absolute inset-0 bg-cyan-500 blur-2xl opacity-20 group-hover:opacity-30 transition-opacity duration-500" />
            <div className="relative w-full h-full rounded-2xl border border-white/10 bg-cyan-400/5 flex items-center justify-center shadow-2xl transform transition-transform duration-500 group-hover:rotate-6">
                <img src="/dragon_logo.png" alt="Dragon Logo" className="w-20 h-20 object-contain drop-shadow-[0_0_12px_rgba(6,182,212,0.8)]" />
            </div>
        </div>

        <h2 className="rule-cover-title z-10">RULEBOOK</h2>
        <div className="w-16 h-1 bg-cyan-400 rounded-full mb-5 z-10" />

        <p className="text-xs text-slate-400 font-mono max-w-[240px] leading-7 z-10">
            THE DEFINITIVE GUIDE TO CONDUCT,<br />LAW, AND SURVIVAL IN<br />
            <span className="text-white font-bold">LSREBORN</span>.
        </p>

        <div className="mt-8 z-10 border border-white/10 px-4 py-1.5 rounded-full bg-white/5 backdrop-blur-md">
            <span className="text-[10px] font-mono text-cyan-400">EST. 2025</span>
        </div>
    </div>
);

const EndPage = ({ onRestart }) => (
    <div className="rule-back h-full flex flex-col items-center justify-center text-center p-8 relative overflow-hidden">
        {/* Modern Minimalistic Background */}
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_0%,rgba(6,182,212,0.03),transparent_70%)]" />
        <div className="absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-[#0F0F11] to-transparent pointer-events-none" />

        <div className="mb-8 p-4 rounded-full bg-white/5 border border-white/5 backdrop-blur-sm shadow-xl animate-in zoom-in duration-500">
            <CheckCircle2 size={40} className="text-cyan-400" />
        </div>

        <h3 className="text-2xl font-black text-white mb-2 tracking-tight uppercase">Protocol Complete</h3>
        <p className="text-xs text-slate-400 max-w-[240px] leading-relaxed mb-10 font-light">
            You have reviewed the core operational standards. Proceed with caution and creativity.
        </p>

        <button
            onClick={() => onRestart(0)}
            className="group relative inline-flex items-center gap-2 px-6 py-2.5 rounded-lg bg-white/5 border border-white/10 text-xs font-mono text-cyan-400 hover:bg-cyan-500/10 hover:border-cyan-500/30 transition-all duration-300"
        >
            <RotateCcw size={14} className="group-hover:-rotate-180 transition-transform duration-500" />
            <span>REINITIALIZE</span>
        </button>

        {/* Subtle Decorative Footer */}
        <div className="absolute bottom-8 flex gap-2 opacity-20">
            <div className="w-1 h-1 rounded-full bg-white" />
            <div className="w-1 h-1 rounded-full bg-white" />
            <div className="w-1 h-1 rounded-full bg-white" />
        </div>
    </div>
);

// --- SHEET DATA MAPPING ---

const sheets = [
    // SHEET 1
    {
        front: <CoverPage />,
        back: () => (
            <PageContainer pageNum="01" title="Conduct">
                <RuleBlock
                    title="Respect & Community"
                    content="Respect is the foundation of this city. Hate speech, OOC toxicity, and bullying result in immediate expulsion. We are here to build stories together, not destroy them."
                />
                <RuleBlock
                    title="Microphone Mandatory"
                    variant="warning"
                    content="A high-quality microphone is required for all players. Text RP is disabled unless you have an approved Medical Mute application."
                />
                <RuleBlock
                    title="Staff Impersonation"
                    variant="danger"
                    content="Claiming to be Admin/Staff In-Character to threaten others is a permanent ban offense. Report issues via proper channels."
                />
            </PageContainer>
        )
    },

    // SHEET 2
    {
        front: (
            <PageContainer pageNum="02" title="Integrity">
                <RuleBlock
                    title="Fear Roleplay (FearRP)"
                    variant="warning"
                    content="Value your life. If a gun is pointed at you, you are scared and compliant. Ignoring death threats to 'win' a scenario is poor RP."
                />
                <RuleBlock
                    title="New Life Rule (NLR)"
                    content="If you are downed and respawn at the hospital, you forget the events leading to your death. You cannot return to the scene or seek revenge."
                />
                <RuleBlock
                    title="Metagaming"
                    variant="danger"
                    content="Using external info (Discord, Twitch) for In-Character gain is strictly banned. Your character only knows what they see and hear."
                />
                <RuleBlock
                    title="Powergaming"
                    content="Forcing an outcome on another player without allowing them a chance to resist (e.g. '/me knocks him out') is prohibited."
                />
            </PageContainer>
        ),
        back: (
            <PageContainer pageNum="03" title="Combat">
                <RuleBlock
                    title="RDM (Random Death Match)"
                    variant="danger"
                    content="Attacking or killing without valid RP reason and interaction is forbidden. 'Because I can' is not a valid reason."
                />
                <RuleBlock
                    title="VDM (Vehicle Death Match)"
                    variant="danger"
                    content="Using vehicles as weapons to ram or kill players without substantial RP justification is a violation."
                />
                <RuleBlock
                    title="Combat Logging"
                    variant="danger"
                    content="Disconnecting during an active scenario (chase, arrest, shootout) to avoid consequences triggers an automated ban."
                />
                <div className="mt-4 p-4 bg-indigo-500/10 border border-indigo-500/30 rounded-lg">
                    <h4 className="text-xs font-bold text-indigo-300 uppercase mb-2 flex items-center gap-2">
                        <Shield size={12} /> Safe Zones
                    </h4>
                    <p className="text-[10px] text-indigo-200/70 leading-relaxed">
                        Hospitals, Police Stations, City Hall, and Spawn Points. No violence, kidnapping, or criminal activity allowed.
                    </p>
                </div>
            </PageContainer>
        )
    },

    // SHEET 3
    {
        front: (
            <PageContainer pageNum="04" title="Criminal">
                <div className="grid grid-cols-2 gap-3 mb-2">
                    <div className="p-3 bg-slate-800/40 rounded border border-slate-700">
                        <div className="text-[9px] text-slate-500 uppercase tracking-wider mb-1">Store Robbery</div>
                        <div className="text-xs text-cyan-400 font-bold">Max 5 • PD Req</div>
                    </div>
                    <div className="p-3 bg-red-900/10 rounded border border-red-500/20">
                        <div className="text-[9px] text-red-400 uppercase tracking-wider mb-1">Bank Heist</div>
                        <div className="text-xs text-red-300 font-bold">Code Red • PD Req</div>
                    </div>
                </div>
                <RuleBlock
                    title="Hostage Rules"
                    content="Fake hostages (friends) are banned. You cannot execute a compliant hostage without massive escalation and negotiation."
                />
                <RuleBlock
                    title="Water Dumping"
                    content="Intentionally driving vehicles into the ocean to evade police is 'Win Mentality' and strictly prohibited."
                />
            </PageContainer>
        ),
        back: (
            <PageContainer pageNum="05" title="Gangs">
                <RuleBlock
                    title="Progression System"
                    content="All orgs start as Groups. Admin approval is required for official Gang status. Tasks, influence, and story quality determine promotion."
                />
                <RuleBlock
                    title="Gang Wars"
                    variant="warning"
                    content="Requires Leader initiation & 4+ members online per side. Losing a turf war mandates a full retreat from the zone for the duration."
                />
                <div className="p-3 bg-slate-800/50 rounded-lg border-l-2 border-indigo-500">
                    <h4 className="text-xs font-bold text-slate-300 mb-1">Drive-By Protocol</h4>
                    <p className="text-[10px] text-slate-400">Requires RP buildup. No aimless shooting. Cannot be used to instant-initiate war.</p>
                </div>
            </PageContainer>
        )
    },

    // SHEET 4 (Last Sheet)
    {
        front: (
            <PageContainer pageNum="06" title="Legal & Misc">
                <RuleBlock
                    title="Emergency Vehicles"
                    variant="danger"
                    content="Stealing EMS vehicles is Zero Tolerance. PD cars can be stolen only with high-tier tools and valid RP reasons."
                />
                <RuleBlock
                    title="Corruption"
                    content="PD Corruption is prohibited unless explicitly approved by High Command for a specific story arc."
                />
                <RuleBlock
                    title="Economy Exploits"
                    variant="danger"
                    content="Duplicating items or abusing bugs must be reported immediately. Usage results in a wipe/ban."
                />
            </PageContainer>
        ),
        back: (setPage) => <EndPage onRestart={setPage} />
    }
];

export default Rules;
