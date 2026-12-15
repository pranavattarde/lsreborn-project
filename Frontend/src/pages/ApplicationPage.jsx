import React, { useState, useEffect } from 'react';
import Card from '../components/Card';
import AnimatedButton from '../components/AnimatedButton';
import AIQualityHUD from '../components/AIQualityHUD';
import { Siren, HeartPulse, BrainCircuit, LockKeyhole, UserCog, Loader2, Sparkles } from 'lucide-react';
import { getAuthToken } from '../auth';
import { useApplicationDraft } from './useApplicationDraft';
import { useScenarioQuestions } from './useScenarioQuestions';
import ScenarioQuestions from '../components/ScenarioQuestions';
import DepartmentApp from './DepartmentApps';
import QuizPage from './QuizPage';

// Whitelist Form Application (Written Application UI)
const WhitelistForm = ({ user }) => {
    const [formData, setFormData] = useApplicationDraft(user.id, 'whitelist');
    const scenarios = useScenarioQuestions(user.id, 'whitelist', formData.scenarioAnswers);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);
    const [success, setSuccess] = useState(false);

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
            const res = await fetch(`${import.meta.env.VITE_API_URL || ''}/api/applications`, {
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
            setTimeout(() => window.location.reload(), 2000);
        } catch (e) {
            console.error("Submission Error:", e);
            setError(e.message);
        }
        setLoading(false);
    };

    return (
        <Card className="max-w-4xl mx-auto pt-10 pb-20">
            <h2 className="text-3xl font-bold text-cyan-400 mb-4">Citizenship Application (Written)</h2>
            <p className="text-gray-400 mb-6">Use your own words. LSReborn checks your answers as you type without sending them to outside services. Draft answers stay in this tab.</p>

            {error && (
                <div className="mb-6 p-4 bg-red-500/20 border border-red-500/50 rounded-lg text-red-200 animate-fade-in">
                    <strong>Submission Failed:</strong> {error}
                </div>
            )}

            {success && (
                <div className="mb-6 p-4 bg-green-500/20 border border-green-500/50 rounded-lg text-green-200 animate-fade-in">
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


const ApplicationPage = ({ user, setPage }) => {
    const [statuses, setStatuses] = useState({
        whitelist: { is_open: 0, type: 'quiz' },
        pd: { is_open: 0 },
        ems: { is_open: 0 },
        staff: { is_open: 0 }
    });
    const [pageType, setPageType] = useState('hub'); // 'hub', 'quiz', 'form', 'department'
    const [selectedDept, setSelectedDept] = useState(null);
    const [loadingStatus, setLoadingStatus] = useState(true);
    const [userAppStatus, setUserAppStatus] = useState(null);

    const [statusError, setStatusError] = useState(false);
    const [retry, setRetry] = useState(0);
    const isWhitelisted = user?.isWhitelisted || (Array.isArray(user?.roles) && user?.roles?.includes(import.meta.env.VITE_WHITELISTED_ROLE_ID || "1322674155107127458")) || user?.isAdmin || user?.isStaff;
    const isAdmin = Boolean(user?.isAdmin);
    const isStaff = user && (user.isStaff || user.isAdmin);

    // Check if user has PD or EMS role to disable the buttons
    const hasDeptRoles = Array.isArray(user?.roles) && (user?.roles?.includes(import.meta.env.VITE_SALE_ROLE_ID || "1409962915091578920") || user?.roles?.includes(import.meta.env.VITE_EMS_ROLE_ID || "1409963165751574618"));

    // Whitelisted or Admin can see job forms
    const canApplyJobs = isWhitelisted || isAdmin || isStaff;

    // Helper to check if a specific form is open
    const isFormOpen = (name) => statuses[name]?.is_open || isAdmin;

    useEffect(() => {
        const controller = new AbortController();
        setLoadingStatus(true);
        setStatusError(false);
        const load = async path => {
            const res = await fetch((import.meta.env.VITE_API_URL || '') + '/api/forms/' + path, {
                headers: { Authorization: 'Bearer ' + getAuthToken() },
                signal: AbortSignal.any([controller.signal, AbortSignal.timeout(75000)])
            });
            if (!res.ok) throw new Error();
            return res.json();
        };
        Promise.all([load('all-status'), load('status/whitelist')]).then(([current, own]) => {
            if (!controller.signal.aborted) {
                setStatuses(current);
                setUserAppStatus(own.status);
            }
        }).catch(() => { if (!controller.signal.aborted) setStatusError(true); })
            .finally(() => { if (!controller.signal.aborted) setLoadingStatus(false); });
        return () => controller.abort();
    }, [user?.id, retry]);

    // Logic for Whitelist flow
    const handleWhitelistClick = () => {
        const wlStatus = statuses.whitelist || { is_open: 1, type: 'quiz' };
        if (!wlStatus.is_open && !isAdmin) return; // Blocked if closed
        if (userAppStatus === 'pending') return; // Blocked if pending

        if (isWhitelisted && !isAdmin) {
            // Whitelisted users cannot retake quiz/form unless testing
            return;
        }

        // Admin or user who hasn't applied: Check active type
        if (wlStatus.type === 'quiz') {
            setPageType('quiz');
        } else {
            setPageType('form'); // Directs to the written form
        }
    };

    // --- APP LIST CONFIG ---
    const apps = [
        {
            id: 'whitelist',
            title: 'Citizenship Application',
            icon: BrainCircuit,
            color: 'text-cyan-400',
            borderColor: 'border-cyan-500/50',
            desc: isWhitelisted && !isAdmin
                ? 'You are already a citizen of Los Santos.'
                : (userAppStatus === 'pending'
                    ? 'Your application is currently pending review.'
                    : ((statuses.whitelist?.is_open || isAdmin)
                        ? `Current Method: ${statuses.whitelist?.type?.charAt(0).toUpperCase() + statuses.whitelist?.type?.slice(1)}.`
                        : 'Currently closed for review.')),
            action: handleWhitelistClick,
            // Locked if closed AND not admin AND not whitelisted (if whitelisted, we just disable button, not lock with keyhole)
            locked: (!statuses.whitelist?.is_open && !isAdmin && !isWhitelisted && userAppStatus !== 'pending'),
            btnText: (isWhitelisted && !isAdmin) ? 'Already Whitelisted' : (userAppStatus === 'pending' ? 'Application Pending' : (statuses.whitelist?.type === 'quiz' ? 'Start Exam' : 'Start Form')),
            // Disable if: (Whitelisted & not admin) OR (Closed & not admin) OR (Pending)
            disabled: (isWhitelisted && !isAdmin) || (!statuses.whitelist?.is_open && !isAdmin) || userAppStatus === 'pending'
        },
        {
            id: 'pd',
            title: 'Police Department',
            icon: Siren,
            color: 'text-blue-500',
            borderColor: 'border-blue-500/50',
            desc: isFormOpen('pd') ? 'Apply to join the LSPD. Requires Whitelisted status.' : 'Applications are currently closed.',
            action: () => { if (canApplyJobs && (isAdmin || !hasDeptRoles) && isFormOpen('pd')) { setSelectedDept('pd'); setPageType('department'); } },
            locked: !canApplyJobs, // Locked if not whitelisted
            btnText: !isFormOpen('pd') ? 'Closed' : (hasDeptRoles && !isAdmin ? 'Already PD/EMS' : 'Apply for LSPD'),
            disabled: (hasDeptRoles && !isAdmin) || !isFormOpen('pd') || !canApplyJobs
        },
        {
            id: 'ems',
            title: 'Emergency Medical Services',
            icon: HeartPulse,
            color: 'text-red-500',
            borderColor: 'border-red-500/50',
            desc: isFormOpen('ems') ? 'Apply to join the EMS team. Requires Whitelisted status.' : 'Applications are currently closed.',
            action: () => { if (canApplyJobs && (isAdmin || !hasDeptRoles) && isFormOpen('ems')) { setSelectedDept('ems'); setPageType('department'); } },
            locked: !canApplyJobs, // Locked if not whitelisted
            btnText: !isFormOpen('ems') ? 'Closed' : (hasDeptRoles && !isAdmin ? 'Already PD/EMS' : 'Apply for EMS'),
            disabled: (hasDeptRoles && !isAdmin) || !isFormOpen('ems') || !canApplyJobs
        },
        {
            id: 'staff',
            title: 'Staff Team',
            icon: UserCog,
            color: 'text-purple-500',
            borderColor: 'border-purple-500/50',
            desc: isFormOpen('staff') ? 'Apply to become a building block of LSReborn. Requires Whitelisted status.' : 'Applications are currently closed.',
            action: () => { if (canApplyJobs && isFormOpen('staff')) { setSelectedDept('staff'); setPageType('department'); } },
            locked: !canApplyJobs, // Locked if not whitelisted
            btnText: !isFormOpen('staff') ? 'Closed' : 'Apply for Staff',
            disabled: !isFormOpen('staff') || !canApplyJobs
        }
    ];


    if (loadingStatus) {
        return <div className="text-center text-cyan-400 pt-20 animate-pulse">Loading Application Status...</div>;
    }

    if (statusError) return <Card className="max-w-lg mx-auto text-center space-y-5">
        <p role="alert" className="text-slate-200">Application status is temporarily unavailable. If your session expired, sign in again.</p>
        <AnimatedButton onClick={() => setRetry(n => n + 1)}>Retry</AnimatedButton>
    </Card>;

    // 1. Department Form Routing
    if (pageType === 'department') {
        return <DepartmentApp type={selectedDept} user={user} setPageType={setPageType} />;
    }

    // 2. Quiz Routing
    if (pageType === 'quiz') {
        return <QuizPage user={user} setPage={setPage} />;
    }

    // 3. Written Whitelist Form Routing
    if (pageType === 'form') {
        return <WhitelistForm key={user.id} user={user} />;
    }

    // 4. MAIN HUB RENDER
    return (
        <div className="animate-fade-in max-w-7xl mx-auto px-4 py-10">
            <div className="text-center mb-12">
                <h1 className="text-4xl font-bold text-white mb-4">Application Center</h1>
                <p className="text-gray-400 max-w-2xl mx-auto">
                    Welcome to LSReborn. Here you can apply for citizenship or join one of our whitelisted departments.
                </p>
                {(isAdmin) && (
                    <p className="mt-4 text-sm text-yellow-400 border border-yellow-500/30 bg-yellow-500/10 inline-block px-4 py-1 rounded-full">
                        Admin Mode: Recurring Applications Enabled
                    </p>
                )}
            </div>

            {/* Main Application Grid */}
            <div className="grid md:grid-cols-2 gap-8">
                {apps.map((app) => (
                    <Card key={app.id} className={`hover:border-opacity-100 transition-all duration-300 group border-l-4 ${app.borderColor}`}>
                        <div className="flex items-start justify-between">
                            <div className="flex-1">
                                <div className="flex items-center gap-3 mb-3">
                                    <app.icon className={`w-8 h-8 ${app.color}`} />
                                    <h3 className="text-2xl font-bold text-white group-hover:text-cyan-300 transition-colors">{app.title}</h3>
                                </div>
                                <p className="text-gray-400 mb-6 min-h-[3rem]">{app.desc}</p>

                                {app.locked && !isAdmin ? (
                                    <div className="flex items-center gap-2 text-gray-500 bg-gray-800/50 p-3 rounded-lg w-fit">
                                        <LockKeyhole size={18} />
                                        <span className="text-sm font-medium">
                                            {app.id === 'whitelist' && !statuses.whitelist?.is_open
                                                ? 'Applications Closed'
                                                : (app.id !== 'whitelist' && !isWhitelisted ? 'Citizenship Required' : 'Locked')}
                                        </span>
                                    </div>
                                ) : (
                                    <AnimatedButton
                                        onClick={app.action}
                                        className={`w-full sm:w-auto ${app.id === 'whitelist' && isWhitelisted && !isAdmin ? 'bg-green-600/50' : (app.disabled ? 'bg-gray-600' : 'bg-cyan-600')} ${app.disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                                        disabled={app.disabled}
                                    >
                                        {app.btnText}
                                    </AnimatedButton>
                                )}
                            </div>
                        </div>
                    </Card>
                ))}
            </div>
        </div>
    );
};

export default ApplicationPage;
