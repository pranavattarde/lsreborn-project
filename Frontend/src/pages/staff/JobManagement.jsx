import React, { useState, useEffect, useRef } from 'react';
import { ReviewAnswers } from '../../components/AIQualityHUD';
import { answerLabels } from '../answerLabels';
import Card from '../../components/Card';
import { authFetch, getAuthToken, serviceMessage } from '../../auth';
import Modal from '../../components/Modal';
import ServerModeControl from './ServerModeControl';
import { canReviewDepartments, canReviewPD } from '../../pd/access';
import { ToggleLeft, ToggleRight, Loader2, Zap, User, Clock, Shield, Heart, FileText, Briefcase, CheckCircle, XCircle, AlertCircle, ChevronDown, Settings, Calendar, Disc } from 'lucide-react';

async function applicationsFor(department, signal) {
    const timeout = AbortSignal.timeout(75000);
    const response = await authFetch(`${import.meta.env.VITE_API_URL || ''}/api/management/${department}`, {
        headers: { Authorization: `Bearer ${getAuthToken()}` }, cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    });
    const rows = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(rows)) {
        throw Object.assign(new Error(serviceMessage(response, rows, 'Applications are temporarily unavailable.')), { status: response.status });
    }
    return rows;
}

const JobManagement = ({ user }) => {
    const showPD = canReviewPD(user);
    const [activeTab, setActiveTab] = useState(showPD ? 'pd' : user.isAdmin ? 'staff' : 'ems');
    const [results, setResults] = useState(null);
    const apps = results?.department === activeTab ? results.rows : [];
    const [revision, setRevision] = useState(0);
    const [refreshing, setRefreshing] = useState(true);
    const [loading, setLoading] = useState(false);
    const [settings, setSettings] = useState({});
    const [uiMessage, setUIMessage] = useState('');
    const [selectedApp, setSelectedApp] = useState(null);
    const [isDetailModalOpen, setIsDetailModalOpen] = useState(false);
    const [interviewApp, setInterviewApp] = useState(null);
    const [interviewAt, setInterviewAt] = useState('');
    const [interviewError, setInterviewError] = useState('');
    const [needsCheck, setNeedsCheck] = useState(false);
    const [listError, setListError] = useState('');
    const [settingsError, setSettingsError] = useState('');
    const submitting = useRef(false);

    const isAdmin = user.isAdmin;
    const isAuthorized = canReviewDepartments(user);

    // Permissions for specific tabs
    const showEMS = user.isEMSLead || user.isAdmin;
    const showStaff = user.isAdmin;
    const whitelistSetting = settings.whitelist;
    const whitelistLocked = whitelistSetting?.serverMode !== 'whitelisted';
    const canEditSettings = isAdmin || user.isPDManagement === true || user.isEMSLead;
    const canToggleForm = form => form === 'pd' ? user.isPDManagement === true : isAdmin || (form === 'ems' && user.isEMSLead);

    const fetchSettings = async signal => {
        setSettingsError('');
        try {
            const res = await authFetch(`${import.meta.env.VITE_API_URL || ''}/api/management/settings`, {
                headers: { Authorization: `Bearer ${getAuthToken()}` }, cache: 'no-store',
                signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(75000)]) : AbortSignal.timeout(75000)
            });
            const data = await res.json().catch(() => null);
            if (!res.ok || !Array.isArray(data)) throw new Error(serviceMessage(res, data, 'Form settings are temporarily unavailable.'));
            if (!signal?.aborted) setSettings(Object.fromEntries(data.map(item => [item.form_name, item])));
        } catch (err) {
            if (!signal?.aborted) {
                setSettings({});
                setSettingsError(err instanceof TypeError || err.name === 'TimeoutError' ? 'Form settings are temporarily unavailable.' : err.message);
            }
        }
    };

    useEffect(() => {
        if (!canEditSettings) return;
        const controller = new AbortController();
        fetchSettings(controller.signal);
        return () => controller.abort();
    }, [canEditSettings]);

    useEffect(() => {
        if (!isAuthorized || activeTab === 'whitelist') return;
        const controller = new AbortController();
        const { signal } = controller;
        setRefreshing(true);
        setResults(previous => previous?.department === activeTab ? previous : null);
        setListError('');
        async function load() {
            try {
                const rows = await applicationsFor(activeTab, signal);
                if (!signal.aborted) setResults({ department: activeTab, rows });
            } catch (err) {
                if (!signal.aborted) {
                    if ([401, 403].includes(err.status)) {
                        setResults(null);
                        setSelectedApp(null);
                        setIsDetailModalOpen(false);
                        setInterviewApp(null);
                    }
                    setListError(err instanceof TypeError || err.name === 'TimeoutError' ?
                        'Applications are temporarily unavailable.' : err.message);
                }
            } finally {
                if (!signal.aborted) setRefreshing(false);
            }
        }
        load();
        return () => controller.abort();
    }, [activeTab, isAuthorized, revision]);

    const offerInterview = app => {
        setInterviewAt('');
        setInterviewError('');
        setNeedsCheck(false);
        setIsDetailModalOpen(false);
        setInterviewApp(app);
    };

    // A lost response can follow a committed approval. Read the decision before
    // offering another submit, keeping the original time in the open dialog.
    const checkInterview = async () => {
        if (!interviewApp || submitting.current) return;
        submitting.current = true;
        setLoading(true);
        try {
            const rows = await applicationsFor('pd');
            const current = rows.find(row => row.id === interviewApp.id);
            setResults({ department: 'pd', rows });
            if (current?.status === 'pending') {
                setNeedsCheck(false);
                setInterviewError('The application is still pending. Check the time before submitting again.');
            } else {
                setInterviewApp(null);
                setUIMessage(current?.status === 'approved' ?
                    'This interview is already scheduled. Check the application card for the time and Discord delivery.' :
                    'This application is no longer pending. Review the latest application list.');
            }
        } catch (err) {
            setInterviewError(err instanceof TypeError || err.name === 'TimeoutError' ?
                'Could not check the application. Please retry the status check.' : err.message);
        } finally {
            submitting.current = false;
            setLoading(false);
        }
    };

    const handleAction = async (id, status, date) => {
        if (loading || submitting.current) return;
        const scheduling = activeTab === 'pd' && status === 'approved';
        if (scheduling && !date) {
            const app = apps.find(item => item.id === id);
            if (app) offerInterview(app);
            return;
        }
        if (scheduling && needsCheck) return;
        submitting.current = true;
        setLoading(true);
        setInterviewError('');
        setUIMessage('');
        try {
            const res = await authFetch(`${import.meta.env.VITE_API_URL || ''}/api/management/${activeTab}/${id}`, {
                method: 'PUT',
                signal: AbortSignal.timeout(75000),
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${getAuthToken()}`
                },
                body: JSON.stringify({ status, ...(date ? { interviewAt: date } : {}) })
            });
            const data = await res.json().catch(() => null);
            if (!res.ok || !data?.success) {
                const auth = ['session_store_unavailable', 'discord_unavailable'].includes(data?.code);
                const uncertain = !auth && (res.status === 409 || res.status >= 500 || res.ok);
                throw Object.assign(new Error(serviceMessage(res, data, 'No confirmation received. Check the application before trying again.')), { uncertain });
            }
            setInterviewApp(null);
            // A confirmed decision survives a failed follow-up list request.
            // Never expose the pending approval control again on that card.
            setResults(previous => previous?.department !== activeTab ? previous : {
                ...previous,
                rows: previous.rows.map(row => row.id !== id ? row : {
                    ...row, status,
                    ...(scheduling ? {
                        interview_at: data.interviewAt || date,
                        interview_delivery: data.interviewDelivery || 'pending'
                    } : {})
                })
            });
            if (scheduling) {
                setUIMessage(data.interviewDelivery === 'sent' ? 'PD interview scheduled and Discord notification sent!' :
                    'PD interview saved. Discord delivery is ' + (data.interviewDelivery || 'pending') + '. Refresh applications to check delivery before sending anything manually.');
            } else setUIMessage(`${activeTab.toUpperCase()} application ${status} successfully!`);
            setRevision(current => current + 1);
        } catch (e) {
            const interrupted = e instanceof TypeError || e.name === 'TimeoutError';
            const message = interrupted ? 'No confirmation received. Check the application before trying again.' : e.message;
            if (scheduling) {
                setNeedsCheck(interrupted || e.uncertain === true);
                setInterviewError(message);
            } else {
                setUIMessage(`Error processing action: ${message}`);
                setRevision(current => current + 1);
            }
        } finally {
            submitting.current = false;
            setLoading(false);
        }
    };

    const toggleFormStatus = async (formName, currentStatus) => {
        if (loading || (formName === 'whitelist' && whitelistLocked)) return;
        if (!canToggleForm(formName)) {
            setUIMessage("Error: Insufficient permissions to toggle this form.");
            return;
        }

        setLoading(true);
        // currentStatus comes from DB as 0 or 1. 
        const newState = currentStatus ? 0 : 1;
        try {
            const res = await authFetch(`${import.meta.env.VITE_API_URL || ''}/api/management/settings/toggle`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${getAuthToken()}`
                },
                body: JSON.stringify({ formName, isOpen: newState })
            });
            if (!res.ok) {
                const err = await res.json();
                throw new Error(err.message || 'Toggle failed');
            }
            setUIMessage(`${formName.toUpperCase()} form is now ${newState ? 'OPEN' : 'CLOSED'}`);
            await fetchSettings(); // Refresh immediately to show new state
        } catch (e) {
            setUIMessage(`Error updating ${formName}: ${e.message}`);
        } finally {
            setLoading(false);
            setTimeout(() => setUIMessage(''), 3000);
        }
    };

    const switchWhitelistType = async (newType) => {
        if (loading || whitelistLocked) return;
        if (!isAdmin) {
            setUIMessage("Error: Only Admins can switch whitelist type.");
            return;
        }
        setLoading(true);
        try {
            const res = await authFetch(`${import.meta.env.VITE_API_URL || ''}/api/management/settings/whitelist/switch`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${getAuthToken()}`
                },
                body: JSON.stringify({ type: newType })
            });
            if (!res.ok) {
                const err = await res.json();
                throw new Error(err.message || 'Switch failed');
            }
            setUIMessage(`Whitelist type successfully switched to ${newType.toUpperCase()}`);
            await fetchSettings();
        } catch (e) {
            setUIMessage(`Error switching type: ${e.message}`);
        } finally {
            setLoading(false);
            setTimeout(() => setUIMessage(''), 3000);
        }
    };

    const currentFormSetting = settings[activeTab] || { is_open: false };

    // Determine if User can toggle CURRENT tab
    const canToggleCurrent = canToggleForm(activeTab);

    const DetailItem = ({ icon: Icon, label, value }) => (
        <div className="flex items-start space-x-3 p-3 bg-gray-900/40 rounded-lg border border-gray-800">
            <div className="p-2 bg-gray-800 rounded-md text-cyan-400">
                <Icon size={18} />
            </div>
            <div className="min-w-0 [overflow-wrap:anywhere]">
                <span className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-0.5">{label}</span>
                <span className="text-gray-200 font-medium break-words">{value}</span>
            </div>
        </div>
    );

    return (
        <div className="animate-fade-in space-y-6">
            <div className="flex flex-col xl:flex-row justify-between xl:items-end border-b border-cyan-500/20 pb-4 gap-4">
                <div>
                    <h2 className="text-3xl font-bold text-cyan-400 flex items-center gap-2">
                        {activeTab === 'pd' && <Shield className="text-blue-500" />}
                        {activeTab === 'ems' && <Heart className="text-red-500" />}
                        {activeTab === 'staff' && <Zap className="text-purple-500" />}
                        {activeTab === 'whitelist' && <Settings className="text-gray-400" />}

                        {activeTab === 'pd' ? 'Police Department' : activeTab === 'ems' ? 'EMS Department' : activeTab === 'staff' ? 'Staff Applications' : 'Whitelist Config'}
                    </h2>
                    <p className="text-gray-400 text-sm mt-1">Manage applications and status for {activeTab.toUpperCase()}.</p>
                    {activeTab === 'pd' && showPD && <a className="inline-flex mt-2 items-center gap-2 text-sm font-semibold text-cyan-300 hover:underline" href="/pd#management">
                        <Shield size={16} aria-hidden /> PD management
                    </a>}
                    {activeTab !== 'whitelist' && !listError && <button type="button" disabled={loading || refreshing}
                        onClick={() => setRevision(current => current + 1)} className="block mt-2 text-sm text-cyan-300 disabled:opacity-50">
                        {refreshing ? 'Refreshing applications…' : 'Refresh applications'}
                    </button>}
                </div>

                {/* STATUS TOGGLE */}
                {activeTab !== 'whitelist' && canToggleCurrent && settings[activeTab] && (
                    <div className="flex flex-wrap items-center gap-2 bg-gray-900/50 p-2 rounded-lg border border-gray-700">
                        <span className="text-gray-400 text-xs uppercase font-bold tracking-wider px-2">Applications Status</span>
                        <button
                            disabled={loading} onClick={() => toggleFormStatus(activeTab, currentFormSetting.is_open)}
                            className={`flex items-center gap-2 px-4 py-1.5 rounded-md font-bold text-sm transition-all shadow-lg ${currentFormSetting.is_open
                                ? 'bg-gradient-to-r from-green-600 to-green-500 text-white shadow-green-900/30 ring-1 ring-green-400/50'
                                : 'bg-gradient-to-r from-red-600 to-red-500 text-white shadow-red-900/30 ring-1 ring-red-400/50'}`}
                        >
                            {currentFormSetting.is_open ? <ToggleRight size={18} /> : <ToggleLeft size={18} />}
                            {currentFormSetting.is_open ? 'OPEN' : 'CLOSED'}
                        </button>
                    </div>
                )}
            </div>

            {/* TAB NAVIGATION */}
            <div className="flex gap-2 mb-6 overflow-x-auto pb-2">
                {showPD && <button disabled={loading} onClick={() => { setActiveTab('pd'); setSelectedApp(null); }} className={`flex items-center gap-2 px-5 py-2.5 rounded-lg border transition-all text-sm font-bold ${activeTab === 'pd' ? 'bg-blue-600/20 text-blue-400 border-blue-500/50 shadow-lg shadow-blue-900/20' : 'bg-gray-900/40 text-gray-400 border-gray-800 hover:bg-gray-800 hover:text-white'}`}><Shield size={16} /> Police Dept</button>}
                {showEMS && <button disabled={loading} onClick={() => { setActiveTab('ems'); setSelectedApp(null); }} className={`flex items-center gap-2 px-5 py-2.5 rounded-lg border transition-all text-sm font-bold ${activeTab === 'ems' ? 'bg-red-600/20 text-red-400 border-red-500/50 shadow-lg shadow-red-900/20' : 'bg-gray-900/40 text-gray-400 border-gray-800 hover:bg-gray-800 hover:text-white'}`}><Heart size={16} /> EMS</button>}
                {showStaff && <button disabled={loading} onClick={() => { setActiveTab('staff'); setSelectedApp(null); }} className={`flex items-center gap-2 px-5 py-2.5 rounded-lg border transition-all text-sm font-bold ${activeTab === 'staff' ? 'bg-purple-600/20 text-purple-400 border-purple-500/50 shadow-lg shadow-purple-900/20' : 'bg-gray-900/40 text-gray-400 border-gray-800 hover:bg-gray-800 hover:text-white'}`}><Zap size={16} /> Staff Apps</button>}

                {isAdmin && <div className="h-8 w-px bg-gray-700 mx-2 self-center"></div>}
                {isAdmin && <button disabled={loading} onClick={() => { setActiveTab('whitelist'); setSelectedApp(null); }} className={`flex items-center gap-2 px-5 py-2.5 rounded-lg border transition-all text-sm font-bold ${activeTab === 'whitelist' ? 'bg-cyan-600/20 text-cyan-400 border-cyan-500/50 shadow-lg shadow-cyan-900/20' : 'bg-gray-900/40 text-gray-400 border-gray-800 hover:bg-gray-800 hover:text-white'}`}><Settings size={16} /> Whitelist Config</button>}
            </div>

            {/* Special View for Whitelist Config Tab */}
            {activeTab === 'whitelist' && isAdmin && (
                <ServerModeControl isAdmin={isAdmin} setting={whitelistSetting} busy={loading} setBusy={setLoading}
                    reload={() => { setUIMessage(''); return fetchSettings(); }} />
            )}
            {activeTab === 'whitelist' && isAdmin && settings.whitelist && (
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 animate-fade-in">
                    <Card className="border-cyan-500/20 bg-gradient-to-br from-gray-900 to-cyan-900/10">
                        <h3 className="text-xl font-bold text-white mb-2 flex items-center gap-2"><ToggleRight className="text-cyan-400" /> Master Control</h3>
                        <p className="text-gray-400 text-sm mb-6">Global switch for the whitelist application system.</p>

                        <div className="p-4 bg-black/30 rounded-lg border border-cyan-500/10 flex flex-wrap gap-3 items-center justify-between">
                            <span className="font-bold text-gray-300">Application Access</span>
                            <button
                                disabled={loading || whitelistLocked} onClick={() => toggleFormStatus('whitelist', whitelistSetting.is_open)}
                                aria-label={whitelistSetting.is_open ? 'Close whitelist applications' : 'Open whitelist applications'}
                                className={`flex items-center gap-2 px-6 py-2 rounded-lg font-bold transition-all disabled:opacity-60 disabled:cursor-not-allowed ${whitelistSetting.is_open ? 'bg-green-600 enabled:hover:bg-green-500 text-white shadow-lg shadow-green-900/30' : 'bg-red-600 enabled:hover:bg-red-500 text-white shadow-lg shadow-red-900/30'}`}
                            >
                                {whitelistSetting.is_open ? 'ENABLED' : 'DISABLED'}
                            </button>
                        </div>
                    </Card>

                    <Card className="border-cyan-500/20 bg-gradient-to-br from-gray-900 to-blue-900/10">
                        <h3 className="text-xl font-bold text-white mb-2 flex items-center gap-2"><FileText className="text-blue-400" /> Application Mode</h3>
                        <p className="text-gray-400 text-sm mb-6">Choose how users apply for whitelisting.</p>

                        <div className="grid grid-cols-2 gap-4">
                            <button
                                disabled={loading || whitelistLocked} aria-pressed={whitelistSetting.type === 'quiz'} onClick={() => switchWhitelistType('quiz')}
                                className={`p-4 rounded-lg border flex flex-col items-center justify-center gap-2 transition-all disabled:opacity-60 disabled:cursor-not-allowed ${whitelistSetting.type === 'quiz' ? 'bg-blue-600/20 border-blue-500 text-white shadow-lg shadow-blue-900/20' : 'bg-gray-800/50 border-gray-700 text-gray-400 enabled:hover:bg-gray-800'}`}
                            >
                                <Zap size={24} className={whitelistSetting.type === 'quiz' ? 'text-blue-400' : 'text-gray-500'} />
                                <span className="font-bold">Quiz Mode</span>
                            </button>
                            <button
                                disabled={loading || whitelistLocked} aria-pressed={whitelistSetting.type === 'form'} onClick={() => switchWhitelistType('form')}
                                className={`p-4 rounded-lg border flex flex-col items-center justify-center gap-2 transition-all disabled:opacity-60 disabled:cursor-not-allowed ${whitelistSetting.type === 'form' ? 'bg-blue-600/20 border-blue-500 text-white shadow-lg shadow-blue-900/20' : 'bg-gray-800/50 border-gray-700 text-gray-400 enabled:hover:bg-gray-800'}`}
                            >
                                <FileText size={24} className={whitelistSetting.type === 'form' ? 'text-blue-400' : 'text-gray-500'} />
                                <span className="font-bold">Written Form</span>
                            </button>
                        </div>
                    </Card>
                </div>
            )}

            {settingsError && <p role="alert" className="text-red-200">{settingsError}
                <button className="ml-3 text-cyan-300" onClick={() => fetchSettings()}>Retry settings</button>
            </p>}
            {listError && activeTab !== 'whitelist' && <p role="alert" className="text-red-200">{listError}
                <button className="ml-3 text-cyan-300" onClick={() => setRevision(current => current + 1)}>Retry applications</button>
            </p>}
            {uiMessage && (
                <div role="status" className={`p-4 rounded-lg flex items-center gap-3 animate-fade-in ${uiMessage.includes('Error') ? 'bg-red-900/30 border border-red-500/50 text-red-200' : 'bg-green-900/30 border border-green-500/50 text-green-200'}`}>
                    {uiMessage.includes('Error') ? <AlertCircle size={20} /> : <CheckCircle size={20} />}
                    {uiMessage}
                </div>
            )}

            {(loading || (refreshing && results?.department !== activeTab)) && activeTab !== 'whitelist' ? (
                <div className="text-center py-20">
                    <Loader2 className="animate-spin w-10 h-10 text-cyan-500 mx-auto mb-4" />
                    <p className="text-gray-400">Loading department data...</p>
                </div>
            ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-4 md:gap-6">
                    {activeTab !== 'whitelist' && apps.map(app => (
                        <Card key={app.id} className={`group border border-transparent hover:border-cyan-500/30 transition-all ${activeTab === 'pd' ? 'hover:shadow-blue-900/10' : activeTab === 'ems' ? 'hover:shadow-red-900/10' : ''}`}>
                            <div className="flex flex-col md:flex-row justify-between items-start gap-4">
                                <div className="min-w-0 flex-1 w-full">
                                    <div className="flex flex-wrap items-center gap-4 mb-4 [overflow-wrap:anywhere]">
                                        <div className={`w-10 h-10 rounded-lg flex items-center justify-center text-lg font-bold ${activeTab === 'pd' ? 'bg-blue-600/20 text-blue-400' : activeTab === 'ems' ? 'bg-red-600/20 text-red-400' : 'bg-purple-600/20 text-purple-400'}`}>
                                            {activeTab === 'pd' ? <Shield size={20} /> : activeTab === 'ems' ? <Heart size={20} /> : <Zap size={20} />}
                                        </div>
                                        <div>
                                            <h3 className="text-xl font-bold text-white leading-tight">{app.character_name || "Applicant"}</h3>
                                            <span className="text-xs text-gray-500 flex items-center gap-1 mt-0.5"><User size={12} /> Discord: {app.discord_id || "Unknown"}</span>
                                        </div>
                                        <div className={`ml-auto px-3 py-1 rounded text-xs font-bold uppercase tracking-wider ${app.status === 'approved' ? 'bg-green-500/20 text-green-400 border border-green-500/30' : app.status === 'rejected' ? 'bg-red-500/20 text-red-400 border border-red-500/30' : 'bg-yellow-500/20 text-yellow-400 border border-yellow-500/30'}`}>
                                            {app.status}
                                        </div>
                                    </div>

                                    {activeTab === 'pd' && app.status === 'approved' && (
                                        <div className="text-sm text-gray-300 p-3 mb-3 rounded-lg border border-gray-700">
                                            <p>{app.interview_at ? 'Interview: ' + app.interview_at.replace('T', ' ') + ' IST · MRPD' : 'Interview at MRPD · time not recorded'}</p>
                                            <p className="text-xs text-gray-400">Discord: {app.interview_delivery || 'pending'}</p>
                                        </div>
                                    )}

                                    {/* Action Buttons */}
                                    <div className="flex flex-wrap items-center gap-3 mb-4">
                                        <button
                                            onClick={() => { setSelectedApp(app); setIsDetailModalOpen(true); }}
                                            className="text-cyan-400 hover:text-cyan-300 text-sm font-medium flex items-center gap-1 transition-colors"
                                        >
                                            View Full Application <ChevronDown size={16} />
                                        </button>

                                        {activeTab === 'pd' && showPD && app.status === 'approved' && (
                                            app.pdResult ? <span className="ml-auto text-sm font-bold text-cyan-300">
                                                {app.pdResult.websiteOnly && 'Website test · '}
                                                {app.pdResult.outcome === 'appoint' ? 'Appointed' : 'Interview declined'}
                                            </span> : app.discord_id === user.id ? <span>Another manager must record your result.</span> :
                                                <a className="ml-auto text-sm font-bold text-cyan-300 hover:underline"
                                                    href={'/pd#management?application=' + app.id}>Record interview result →</a>
                                        )}
                                        {app.status === 'pending' && (
                                            <div className="flex gap-2 ml-auto">
                                                <button onClick={() => handleAction(app.id, 'approved')} className="bg-green-600 hover:bg-green-500 text-white p-2 rounded-lg transition-colors" title="Approve"><CheckCircle size={18} /></button>
                                                <button onClick={() => handleAction(app.id, 'rejected')} className="bg-red-600 hover:bg-red-500 text-white p-2 rounded-lg transition-colors" title="Reject"><XCircle size={18} /></button>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        </Card>
                    ))}
                    {activeTab !== 'whitelist' && results?.department === activeTab && apps.length === 0 && (
                        <div className="text-center py-16 bg-gray-900/30 rounded-xl border border-gray-800 border-dashed">
                            <Briefcase className="mx-auto text-gray-600 mb-4" size={48} />
                            <p className="text-gray-400 text-lg">No applications found.</p>
                        </div>
                    )}
                </div>
            )}

            <Modal isOpen={Boolean(interviewApp)} onClose={() => { if (!loading) setInterviewApp(null); }} title="Schedule PD interview">
                {interviewApp && <form className="space-y-4" onSubmit={e => { e.preventDefault(); if (interviewAt && !loading) handleAction(interviewApp.id, 'approved', interviewAt); }}>
                    <p className="text-gray-300">IC Name: <strong>{interviewApp.character_name}</strong> · Discord ID: {interviewApp.discord_id}</p>
                    <label className="block text-sm text-gray-300">Interview date &amp; time (IST)
                        <input type="datetime-local" required disabled={loading || needsCheck} value={interviewAt} onChange={e => setInterviewAt(e.target.value)}
                            className="block mt-2 w-full bg-gray-800 border border-gray-600 rounded-lg p-3 text-white" />
                    </label>
                    <p className="text-sm text-gray-400">The Discord bot will tag this applicant, include their IC name, scheduled time, MRPD location and formal attire reminder.</p>
                    {interviewError && <p role="alert" className="rounded-lg border border-red-500/40 p-3 text-sm text-red-200">{interviewError}</p>}
                    {needsCheck ? <button disabled={loading} className="w-full bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg p-3 font-bold text-white" type="button" onClick={checkInterview}>
                        {loading ? 'Checking application…' : 'Check application status'}
                    </button> : <button disabled={loading || !interviewAt} className="w-full bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg p-3 font-bold text-white" type="submit">
                        {loading ? 'Saving interview…' : 'Approve & notify'}
                    </button>}
                </form>}
            </Modal>

            {/* DEPARTMENT APPLICATION DETAIL MODAL - ENHANCED */}
            <Modal
                isOpen={isDetailModalOpen}
                onClose={() => setIsDetailModalOpen(false)}
                title={`${activeTab === 'pd' ? '🛡️ Police Dept' : activeTab === 'ems' ? '❤️ EMS' : '⚡ Staff'} Application`}
                size="xl"
            >
                {selectedApp && (
                    <div className="space-y-6 max-h-[75vh] overflow-y-auto overflow-x-hidden">
                        {/* Header - Department colored */}
                        <div className={`flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6 pb-6 border-b border-gray-700/50 -mx-6 -mt-6 px-6 pt-6 mb-6 ${activeTab === 'pd' ? 'bg-gradient-to-r from-blue-900/30 to-transparent' : activeTab === 'ems' ? 'bg-gradient-to-r from-red-900/30 to-transparent' : 'bg-gradient-to-r from-purple-900/30 to-transparent'}`}>
                            <div className={`shrink-0 w-14 h-14 sm:w-20 sm:h-20 rounded-2xl flex items-center justify-center shadow-lg ${activeTab === 'pd' ? 'bg-blue-600/20 text-blue-400 ring-2 ring-blue-500/30' : activeTab === 'ems' ? 'bg-red-600/20 text-red-400 ring-2 ring-red-500/30' : 'bg-purple-600/20 text-purple-400 ring-2 ring-purple-500/30'}`}>
                                {activeTab === 'pd' ? <Shield size={36} /> : activeTab === 'ems' ? <Heart size={36} /> : <Zap size={36} />}
                            </div>
                            <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                                <h3 className="text-2xl font-bold text-white flex flex-wrap items-center gap-3 mb-1">
                                    {selectedApp.character_name || 'Applicant'}
                                    <span className={`text-xs font-extrabold px-3 py-1 rounded-full uppercase tracking-wider ${selectedApp.status === 'approved' ? 'bg-green-500/20 text-green-400 border border-green-500/30' : selectedApp.status === 'rejected' ? 'bg-red-500/20 text-red-400 border border-red-500/30' : 'bg-yellow-500/20 text-yellow-400 border border-yellow-500/30'}`}>
                                        {selectedApp.status}
                                    </span>
                                </h3>
                                <p className="text-gray-400 flex flex-wrap items-center gap-2">
                                    <Disc size={14} /> Discord ID: <span className="text-cyan-400 font-mono break-all">{selectedApp.discord_id}</span>
                                </p>
                                <p className="text-gray-500 text-sm mt-1">
                                    <Clock size={12} className="inline mr-1" /> Submitted: {new Date(selectedApp.submitted_at).toLocaleString()}
                                </p>
                            </div>
                        </div>

                        {/* Info Grid */}
                        <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
                            <DetailItem icon={User} label="IRL Name" value={selectedApp.irl_name || 'N/A'} />
                            <DetailItem icon={Calendar} label="IRL Age" value={selectedApp.irl_age || 'N/A'} />
                            <DetailItem icon={Clock} label="Weekly Hours" value={selectedApp.weekly_hours || 'N/A'} />
                        </div>

                        {selectedApp.review_reason && <p className="text-amber-200">Review note · {selectedApp.review_reason}</p>}
                        {selectedApp.responses ? <ReviewAnswers answers={selectedApp.responses} labels={answerLabels} originality={selectedApp.originality} /> : <>
                        {/* PD Specific Fields */}
                        {activeTab === 'pd' && (
                            <div className="space-y-4">
                                <div className="bg-blue-900/20 rounded-xl border border-blue-500/20 overflow-hidden">
                                    <div className="px-5 py-3 bg-blue-500/10 border-b border-blue-500/20 flex items-center gap-2">
                                        <Shield size={16} className="text-blue-400" />
                                        <h4 className="text-sm font-bold text-blue-400 uppercase tracking-wider">Previous Experience</h4>
                                    </div>
                                    <div className="p-5">
                                        <p className="text-gray-300 text-sm whitespace-pre-wrap">{selectedApp.experience || 'Not provided'}</p>
                                    </div>
                                </div>
                                <div className="grid md:grid-cols-2 gap-4">
                                    <div className="bg-blue-900/10 p-5 rounded-xl border border-blue-500/20">
                                        <h4 className="text-xs font-bold text-blue-400 uppercase mb-2 tracking-wider">Reason for Joining</h4>
                                        <p className="text-gray-300 text-sm whitespace-pre-wrap">{selectedApp.reason || 'Not provided'}</p>
                                    </div>
                                    <div className="bg-blue-900/10 p-5 rounded-xl border border-blue-500/20">
                                        <h4 className="text-xs font-bold text-blue-400 uppercase mb-2 tracking-wider">Scenario Response</h4>
                                        <p className="text-gray-300 text-sm whitespace-pre-wrap">{selectedApp.scenario_cop || 'Not provided'}</p>
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* EMS Specific Fields */}
                        {activeTab === 'ems' && (
                            <div className="space-y-4">
                                <div className="bg-red-900/20 rounded-xl border border-red-500/20 overflow-hidden">
                                    <div className="px-5 py-3 bg-red-500/10 border-b border-red-500/20 flex items-center gap-2">
                                        <Heart size={16} className="text-red-400" />
                                        <h4 className="text-sm font-bold text-red-400 uppercase tracking-wider">Medical Knowledge</h4>
                                    </div>
                                    <div className="p-5">
                                        <p className="text-gray-300 text-sm whitespace-pre-wrap">{selectedApp.medical_knowledge || 'Not provided'}</p>
                                    </div>
                                </div>
                                <div className="bg-red-900/10 p-5 rounded-xl border border-red-500/20">
                                    <h4 className="text-xs font-bold text-red-400 uppercase mb-2 tracking-wider">Scenario Responses</h4>
                                    <p className="text-gray-300 text-sm whitespace-pre-wrap">{selectedApp.scenarios || 'Not provided'}</p>
                                </div>
                            </div>
                        )}

                        {/* Staff Specific Fields */}
                        {activeTab === 'staff' && (
                            <div className="space-y-4">
                                {/* Staff Experience */}
                                <div className="bg-purple-900/20 rounded-xl border border-purple-500/20 overflow-hidden">
                                    <div className="px-5 py-3 bg-purple-500/10 border-b border-purple-500/20 flex items-center gap-2">
                                        <Zap size={16} className="text-purple-400" />
                                        <h4 className="text-sm font-bold text-purple-400 uppercase tracking-wider">Previous Staff Experience</h4>
                                    </div>
                                    <div className="p-5">
                                        <p className="text-gray-300 text-sm whitespace-pre-wrap break-words">{selectedApp.experience || 'Not provided'}</p>
                                    </div>
                                </div>

                                {/* Responsibilities */}
                                <div className="bg-purple-900/15 rounded-xl border border-purple-500/15 overflow-hidden">
                                    <div className="px-5 py-3 bg-purple-500/5 border-b border-purple-500/15 flex items-center gap-2">
                                        <FileText size={16} className="text-purple-400" />
                                        <h4 className="text-sm font-bold text-purple-400 uppercase tracking-wider">Staff Responsibilities</h4>
                                    </div>
                                    <div className="p-5">
                                        <p className="text-gray-300 text-sm whitespace-pre-wrap break-words">{selectedApp.responsibilities || 'Not provided'}</p>
                                    </div>
                                </div>

                                {/* Definitions */}
                                {selectedApp.definitions && (
                                    <div className="bg-purple-900/10 rounded-xl border border-purple-500/10 overflow-hidden">
                                        <div className="px-5 py-3 bg-purple-500/5 border-b border-purple-500/10 flex items-center gap-2">
                                            <FileText size={16} className="text-purple-300" />
                                            <h4 className="text-sm font-bold text-purple-300 uppercase tracking-wider">RP Definitions</h4>
                                        </div>
                                        <div className="p-5">
                                            <p className="text-gray-300 text-sm whitespace-pre-wrap break-words">{selectedApp.definitions}</p>
                                        </div>
                                    </div>
                                )}

                                {/* Scenarios (Combined Responses) */}
                                {selectedApp.scenarios && (
                                    <div className="bg-purple-900/10 rounded-xl border border-purple-500/10 overflow-hidden">
                                        <div className="px-5 py-3 bg-purple-500/5 border-b border-purple-500/10 flex items-center gap-2">
                                            <AlertCircle size={16} className="text-purple-300" />
                                            <h4 className="text-sm font-bold text-purple-300 uppercase tracking-wider">Situational Scenarios & Punishments</h4>
                                        </div>
                                        <div className="p-5">
                                            <p className="text-gray-300 text-sm whitespace-pre-wrap break-words">{selectedApp.scenarios}</p>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}

                        </>}
                        {/* Actions for pending */}
                        {selectedApp.status === 'pending' && (
                            <div className="flex flex-col sm:flex-row gap-4 pt-6 border-t border-gray-700/50">
                                <button onClick={() => { setIsDetailModalOpen(false); handleAction(selectedApp.id, 'approved'); }} className={`flex-1 flex items-center justify-center gap-3 text-white px-6 py-4 rounded-xl text-base font-bold transition-all shadow-lg ${activeTab === 'pd' ? 'bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-400 shadow-blue-900/30' : activeTab === 'ems' ? 'bg-gradient-to-r from-red-600 to-red-500 hover:from-red-500 hover:to-red-400 shadow-red-900/30' : 'bg-gradient-to-r from-purple-600 to-purple-500 hover:from-purple-500 hover:to-purple-400 shadow-purple-900/30'}`}>
                                    <CheckCircle size={20} /> Approve Application
                                </button>
                                <button onClick={() => { setIsDetailModalOpen(false); handleAction(selectedApp.id, 'rejected'); }} className="flex-1 flex items-center justify-center gap-3 bg-gradient-to-r from-gray-700 to-gray-600 hover:from-gray-600 hover:to-gray-500 text-white px-6 py-4 rounded-xl text-base font-bold transition-all shadow-lg shadow-gray-900/30">
                                    <XCircle size={20} /> Reject Application
                                </button>
                            </div>
                        )}
                    </div>
                )}
            </Modal>
        </div>
    );
};

export default JobManagement;
