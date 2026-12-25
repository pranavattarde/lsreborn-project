import React, { useState, useEffect, useCallback, useRef } from 'react';
import Card from '../components/Card';
import AnimatedButton from '../components/AnimatedButton';
import AIQualityHUD from '../components/AIQualityHUD';
import { ArrowDown, ArrowLeft, ArrowUpRight, BadgeCheck, Siren, HeartPulse, BrainCircuit, LockKeyhole, UserCog, Loader2, Sparkles } from 'lucide-react';
import { authFetch, getAuthToken } from '../auth';
import { useApplicationDraft } from './useApplicationDraft';
import { useScenarioQuestions } from './useScenarioQuestions';
import ScenarioQuestions from '../components/ScenarioQuestions';

// Whitelist Form Application (Written Application UI)
const WhitelistForm = ({ user, onBack }) => {
    const [formData, setFormData] = useApplicationDraft(user.id, 'whitelist');
    const scenarios = useScenarioQuestions(user.id, 'whitelist', formData.scenarioAnswers);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);
    const [success, setSuccess] = useState(false);

    useEffect(() => {
        if (success || error) window.scrollTo(0, 0);
        if (!success) return;
        const timer = setTimeout(onBack, 2000);
        return () => clearTimeout(timer);
    }, [success, error, onBack]);

    const handleChange = e => setFormData({ ...formData, [e.target.name]: e.target.value });
    const handleSubmit = async e => {
        e.preventDefault();
        if (loading || success || !scenarios.ready) return;
        setLoading(true);
        setError(null);
        // Client-side validation for word count
        const backstory = formData.backstory || "";
        const wordCount = backstory.trim().split(/\s+/).length;
        if (wordCount < 200) {
            setError(`Backstory is too short (${wordCount}/200 words). Please provide more detail.`);
            setLoading(false);
            return;
        }

        const payload = {
            ...formData,
            scenarioAnswers: scenarios.answers,
            questions: {
                foundUs: formData.foundUs || "",
                experience: formData.experience || ""
            }
        };

        try {
            const res = await authFetch(`${import.meta.env.VITE_API_URL || ''}/api/applications`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${getAuthToken()}`
                },
                body: JSON.stringify(payload)
            });

            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || 'Unable to save your application. Please retry.');
            setFormData({});
            setSuccess(true);
        } catch (e) {
            console.error("Submission Error:", e);
            setError(e.message);
        }
        setLoading(false);
    };

    return (
        <Card className="max-w-4xl mx-auto pt-10 pb-20">
            <h2 className="text-3xl font-bold text-cyan-400 mb-4">Citizenship <em>Application</em><span className="sr-only"> (Written)</span></h2>
            <p className="text-gray-400 mb-6">Use your own words. LSReborn checks your answers as you type without sending them to outside services. Draft answers stay in this tab.</p>

            {error && (
                <div role="alert" className="mb-6 p-4 bg-red-500/20 border border-red-500/50 rounded-lg text-red-200 animate-fade-in">
                    <strong>Submission Failed:</strong> {error}
                </div>
            )}

            {success && (
                <div role="status" className="mb-6 p-4 bg-green-500/20 border border-green-500/50 rounded-lg text-green-200 animate-fade-in">
                    <strong>Success!</strong> Application submitted successfully. Redirecting...
                </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-6">
                <div className="grid md:grid-cols-2 gap-6">
                    <div>
                        <label htmlFor="irlName" className="block text-sm font-medium text-cyan-300 mb-1">IRL Name</label>
                        <input id="irlName" name="irlName" maxLength={100} onChange={handleChange} className="w-full bg-slate-900 text-white border border-slate-700 p-3 rounded-lg focus:outline-none focus:border-cyan-500 caret-cyan-500 relative z-10 placeholder-slate-500" required />
                    </div>
                    <div>
                        <label htmlFor="irlAge" className="block text-sm font-medium text-cyan-300 mb-1">IRL Age</label>
                        <input id="irlAge" name="irlAge" type="number" min="1" max="120" onChange={handleChange} className="w-full bg-slate-900 text-white border border-slate-700 p-3 rounded-lg focus:outline-none focus:border-cyan-500 caret-cyan-500 relative z-10 placeholder-slate-500" required />
                    </div>
                    <div>
                        <label htmlFor="characterName" className="block text-sm font-medium text-cyan-300 mb-1">Character Name</label>
                        <input id="characterName" name="characterName" maxLength={100} value={formData.characterName || ''} onChange={handleChange} className="w-full bg-slate-900 text-white border border-slate-700 p-3 rounded-lg focus:outline-none focus:border-cyan-500 caret-cyan-500 relative z-10 placeholder-slate-500" required />
                    </div>
                    <div>
                        <label htmlFor="characterAge" className="block text-sm font-medium text-cyan-300 mb-1">Character Age</label>
                        <input id="characterAge" name="characterAge" value={formData.characterAge || ''} type="number" min="1" max="120" onChange={handleChange} className="w-full bg-slate-900 text-white border border-slate-700 p-3 rounded-lg focus:outline-none focus:border-cyan-500 caret-cyan-500 relative z-10 placeholder-slate-500" required />
                    </div>
                </div>

                {/* Backstory with inline AI analysis */}
                <div className="relative">
                    <label htmlFor="backstory" className="block text-sm font-medium text-cyan-300 mb-1">Character Backstory (Min 200 words)</label>
                    <textarea id="backstory" name="backstory" maxLength={12000} value={formData.backstory || ""} rows="8" onChange={handleChange} className="w-full bg-slate-900 text-white border border-slate-700 p-3 rounded-lg focus:outline-none focus:border-cyan-500 caret-cyan-500 relative z-10 resize-none placeholder-slate-500" required />
                    <AIQualityHUD inputText={formData.backstory || ''} />
                </div>

                <div>
                    <label htmlFor="foundUs" className="block text-sm font-medium text-cyan-300 mb-1">Where did you find us?</label>
                    <input id="foundUs" name="foundUs" value={formData.foundUs || ""} maxLength={500} onChange={handleChange} className="w-full bg-slate-900 text-white border border-slate-700 p-3 rounded-lg focus:outline-none focus:border-cyan-500 caret-cyan-500 relative z-10 placeholder-slate-500" required />
                </div>

                <div>
                    <label htmlFor="experience" className="block text-sm font-medium text-cyan-300 mb-1">Previous RP Experience</label>
                    <textarea id="experience" name="experience" value={formData.experience || ""} maxLength={4000} rows="3" onChange={handleChange} className="w-full bg-slate-900 text-white border border-slate-700 p-3 rounded-lg focus:outline-none focus:border-cyan-500 caret-cyan-500 relative z-10 resize-none placeholder-slate-500" required />
                </div>

                <AIQualityHUD inputText={formData.experience || ''} />
                <ScenarioQuestions assignment={scenarios}
                    onChange={scenarioAnswers => setFormData({ ...formData, scenarioAnswers })} />
                <button
                    type="submit"
                    disabled={success || loading || !scenarios.ready}
                    className={`w-full py-3 px-6 rounded-lg font-medium text-white transition-all flex items-center justify-center gap-2 ${success || loading || !scenarios.ready ? 'bg-slate-700 cursor-not-allowed opacity-50' : 'bg-cyan-600 hover:opacity-90'
                        }`}
                >
                    {loading ? (
                        <><Loader2 className="w-4 h-4 animate-spin" /> Submitting...</>
                    ) : (
                        <><Sparkles className="w-4 h-4" /> Submit Application</>
                    )}
                </button>
            </form>
        </Card>
    );
};


const departments = [
    { id: 'pd', title: 'Police Department', icon: Siren, action: 'Apply for LSPD',
        description: 'Join the LSPD and patrol Los Santos with a partner.' },
    { id: 'ems', title: 'Emergency Medical Services', icon: HeartPulse, action: 'Apply for EMS',
        description: 'Respond to calls and care for patients with EMS.' },
    { id: 'staff', title: 'Staff Team', icon: UserCog, action: 'Apply for Staff',
        description: 'Help new players, review reports and keep scenes fair.' }
];

const isOpen = status => status?.is_open === true || Number(status?.is_open) === 1;

const usesAllowlist = whitelist => whitelist.serverMode === 'allowlisted';

function BackToApplications({ setPage }) {
    useEffect(() => {
        setPage('apply', { replace: true });
    }, [setPage]);
    return null;
}

function WhitelistCard({ alreadyWhitelisted, pending, open, writtenMode, startApplication }) {
    const available = open && !alreadyWhitelisted && !pending;
    let title = writtenMode ? 'Start Form' : 'Start Exam';
    let message = 'Start your first character and get whitelisted.';
    if (alreadyWhitelisted) {
        title = 'Already Whitelisted';
        message = 'You are already a citizen of Los Santos.';
    } else if (pending) {
        title = 'Application Pending';
        message = 'Your application is currently pending review.';
    } else if (!open) {
        title = 'Applications Closed';
        message = 'Citizenship applications are currently closed for review.';
    }

    return (
        <Card className="citizenship-card">
            <div>
                <div className="citizenship-label">
                    {alreadyWhitelisted ? <BadgeCheck size={23} /> : open ? <BrainCircuit size={23} /> : <LockKeyhole size={21} />}
                    Citizenship
                </div>
                <h2>Citizenship Application</h2>
                <p>{message}</p>
            </div>
            <AnimatedButton className={available ? 'bg-cyan-600' : 'bg-gray-600'} disabled={!available} onClick={startApplication}>
                {title}
            </AnimatedButton>
        </Card>
    );
}

function AllowlistCard({ isCitizen, hasForms, focusDepartment }) {
    return (
        <Card className="citizenship-card">
            <div>
                <div className="citizenship-label">
                    {isCitizen ? <BadgeCheck size={23} /> : <LockKeyhole size={21} />}
                    Citizenship
                </div>
                {isCitizen ? (
                    <>
                        <h2>You’re already an eligible citizen of LSR.</h2>
                        <p>Open <strong>FiveM</strong>, search for <strong>LSReborn</strong>, then select <strong>Connect</strong>.</p>
                    </>
                ) : (
                    <>
                        <h2>Citizenship applications are temporarily paused.</h2>
                        <p>Check your roles in the LSReborn Discord. If you’re missing the Allowlisted role, contact staff there.</p>
                    </>
                )}
            </div>
            {!isCitizen ? (
                <a href={import.meta.env.VITE_DISCORD_INVITE || 'https://discord.gg/5C8xvCC66x'}
                    className="apply-btn" target="_blank" rel="noopener noreferrer">
                    Open Discord <ArrowUpRight size={18} />
                </a>
            ) : hasForms ? (
                <AnimatedButton className="bg-cyan-600" onClick={focusDepartment}>
                    View department forms <ArrowDown size={18} />
                </AnimatedButton>
            ) : <span className="text-gray-400">No department forms available right now.</span>}
        </Card>
    );
}

const ApplicationPage = ({ user, setPage, directPage, children }) => {
    const [statuses, setStatuses] = useState(null);
    const tiles = useRef(null);
    const [showWritten, setShowWritten] = useState(false);
    const [loadingStatus, setLoadingStatus] = useState(true);
    const [userAppStatus, setUserAppStatus] = useState(null);

    const [statusError, setStatusError] = useState(false);
    const [retry, setRetry] = useState(0);
    const inGuild = user?.inGuild === true;
    const isWhitelisted = inGuild && user.isWhitelisted === true;
    const isAdmin = Boolean(user?.isAdmin);
    const needsWhitelist = inGuild && (!isWhitelisted || isAdmin);

    // Check if user has PD or EMS role to disable the buttons
    const hasDeptRoles = Array.isArray(user?.roles) && (
        user.roles.includes(import.meta.env.VITE_POLICE_ROLE_ID || import.meta.env.VITE_SALE_ROLE_ID || '1409962915091578920') ||
        user.roles.includes(import.meta.env.VITE_EMS_ROLE_ID || '1409963165751574618')
    );

    useEffect(() => {
        const controller = new AbortController();
        setLoadingStatus(true);
        setStatusError(false);
        const load = async path => {
            const res = await authFetch((import.meta.env.VITE_API_URL || '') + '/api/forms/' + path, {
                headers: { Authorization: 'Bearer ' + getAuthToken() },
                signal: AbortSignal.any([controller.signal, AbortSignal.timeout(75000)])
            });
            if (!res.ok) throw new Error();
            return res.json();
        };
        load('all-status').then(async current => {
            const whitelist = current?.whitelist;
            if (!whitelist || !['allowlisted', 'whitelisted'].includes(whitelist.serverMode ?? 'whitelisted')) throw new Error();
            const checkApplicant = !directPage || (directPage === 'quiz' && (isAdmin || whitelist.type === 'quiz'));
            if (checkApplicant && !usesAllowlist(whitelist) && !['quiz', 'form'].includes(whitelist.type)) throw new Error();
            const own = checkApplicant && !usesAllowlist(whitelist) && needsWhitelist && (isAdmin || isOpen(whitelist))
                ? await load('status/whitelist') : null;
            if (!controller.signal.aborted) {
                setStatuses(current);
                setUserAppStatus(own?.status ?? null);
            }
        }).catch(() => { if (!controller.signal.aborted) setStatusError(true); })
            .finally(() => { if (!controller.signal.aborted) setLoadingStatus(false); });
        return () => controller.abort();
    }, [user?.id, needsWhitelist, isAdmin, directPage, retry]);

    useEffect(() => {
        // Refresh the hub without remounting an in-progress form or quiz.
        if (directPage || showWritten) return;
        const refresh = () => {
            if (document.visibilityState === 'visible') setRetry(n => n + 1);
        };
        document.addEventListener('visibilitychange', refresh);
        return () => document.removeEventListener('visibilitychange', refresh);
    }, [directPage, showWritten]);

    const backToHub = useCallback(() => {
        setShowWritten(false);
        setRetry(n => n + 1);
        window.scrollTo(0, 0);
    }, []);

    if (loadingStatus) {
        return <div className="text-center text-cyan-400 pt-20 animate-pulse">Loading Application Status...</div>;
    }

    if (statusError || !statuses) {
        return <Card className="max-w-lg mx-auto text-center space-y-5">
            <p role="alert" className="text-slate-200">Application status is temporarily unavailable. If your session expired, sign in again.</p>
            <AnimatedButton onClick={() => setRetry(n => n + 1)}>Retry</AnimatedButton>
        </Card>;
    }

    const allowlistedMode = usesAllowlist(statuses.whitelist);
    const isCitizen = isWhitelisted || (allowlistedMode && inGuild && user.isAllowlisted === true);
    const canApplyJobs = inGuild && (isCitizen || isAdmin || user.isStaff);
    const whitelistOpen = !allowlistedMode && (isAdmin || isOpen(statuses.whitelist));
    const pending = userAppStatus === 'pending';
    const canApplyWhitelist = whitelistOpen && needsWhitelist && !pending;
    const writtenMode = statuses.whitelist.type === 'form';

    const forms = departments.map(dept => {
        const open = isAdmin || isOpen(statuses[dept.id]);
        const conflict = dept.id !== 'staff' && hasDeptRoles && !isAdmin;
        return { ...dept, open, conflict, available: canApplyJobs && open && !conflict };
    });

    if (directPage) {
        const permitted = directPage === 'quiz'
            ? canApplyWhitelist && (isAdmin || statuses.whitelist.type === 'quiz')
            : forms.some(form => directPage === 'apply-' + form.id && form.available);
        return permitted ? children : <BackToApplications setPage={setPage} />;
    }

    if (showWritten && writtenMode && canApplyWhitelist) {
        return (
            <div className="form-view">
                <button type="button" className="crumb w-full" onClick={backToHub}>
                    <ArrowLeft size={16} /> Application Center
                </button>
                <WhitelistForm key={user.id} user={user} onBack={backToHub} />
            </div>
        );
    }

    const startApplication = () => {
        if (!canApplyWhitelist) return;
        if (!writtenMode) return setPage('quiz');
        setShowWritten(true);
        window.scrollTo(0, 0);
    };

    const focusDepartment = () => {
        const first = tiles.current?.querySelector('.department-card button:enabled');
        if (!first) return;
        first.focus({ preventScroll: true });
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        first.closest('.department-card').scrollIntoView({ block: 'center', behavior: reduced ? 'instant' : 'smooth' });
    };

    return (
        <div className="animate-fade-in max-w-7xl mx-auto px-4 py-10">
            <div className="text-center mb-12">
                <h1 className="text-4xl font-bold text-white mb-4">Application <em>Center</em></h1>
                <p className="text-gray-400 max-w-2xl mx-auto">Check your citizenship status and explore department openings.</p>
            </div>

            <div ref={tiles} className="app-tiles application-grid">
                {allowlistedMode ? (
                    <AllowlistCard isCitizen={isCitizen} hasForms={forms.some(form => form.available)} focusDepartment={focusDepartment} />
                ) : (
                    <WhitelistCard alreadyWhitelisted={isWhitelisted && !isAdmin} pending={pending} open={whitelistOpen}
                        writtenMode={writtenMode} startApplication={startApplication} />
                )}
                {forms.map(({ id, title, icon: Icon, action, description, available, open, conflict }) => (
                    <Card key={id} className="department-card group">
                        <div className="flex items-center gap-3 mb-3">
                            <Icon size={30} />
                            <h3 className="font-bold text-white group-hover:text-cyan-300 transition-colors">{title}</h3>
                        </div>
                        <p className="text-gray-400 mb-6">{open ? description : 'Applications are currently closed.'}</p>
                        {canApplyJobs ? (
                            <AnimatedButton onClick={() => setPage('apply-' + id)}
                                className={available ? 'bg-cyan-600' : 'bg-gray-600'} disabled={!available}>
                                {!open ? 'Closed' : conflict ? 'Already PD/EMS' : action}
                            </AnimatedButton>
                        ) : (
                            <div className="flex items-center gap-2 text-gray-400 bg-gray-800/50 p-3 rounded-lg text-sm">
                                <LockKeyhole size={18} /> Citizenship Required
                            </div>
                        )}
                    </Card>
                ))}
            </div>
        </div>
    );
};

export default ApplicationPage;
