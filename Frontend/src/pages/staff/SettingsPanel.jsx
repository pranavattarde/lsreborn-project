import React, { useState, useEffect } from 'react';
import Card from '../../components/Card';
import { authFetch, getAuthToken } from '../../auth';
import ServerModeControl from './ServerModeControl';

const SettingsPanel = ({ user }) => {
    const [settings, setSettings] = useState([]);
    const [isLoading, setIsLoading] = useState(true);
    const [message, setMessage] = useState('');
    const [saving, setSaving] = useState(false);
    const whitelist = settings.find(setting => setting.form_name === 'whitelist');
    const whitelistLocked = whitelist?.serverMode !== 'whitelisted';

    useEffect(() => {
        if (!user?.isAdmin) return;
        const controller = new AbortController();
        fetchSettings(controller.signal);
        return () => controller.abort();
    }, [user?.isAdmin]);

    const fetchSettings = async signal => {
        setSaving(true);
        try {
            const res = await authFetch(`${import.meta.env.VITE_API_URL || ''}/api/management/settings?t=${Date.now()}`, {
                headers: { 'Authorization': `Bearer ${getAuthToken()}` },
                signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(75000)]) : AbortSignal.timeout(75000)
            });
            if (!res.ok) throw new Error();
            const rows = await res.json();
            if (!Array.isArray(rows)) throw new Error();
            if (!signal?.aborted) setSettings(rows);
        } catch {
            if (!signal?.aborted) {
                setSettings([]);
                setMessage('Settings unavailable. Please refresh.');
            }
        } finally {
            if (!signal?.aborted) {
                setIsLoading(false);
                setSaving(false);
            }
        }
    };

    const handleToggle = async (formName, currentStatus) => {
        if (saving || (formName === 'whitelist' && whitelistLocked) || (formName === 'pd' && user.isPDManagement !== true)) return;
        setSaving(true);
        try {
            const res = await authFetch(`${import.meta.env.VITE_API_URL || ''}/api/management/settings/toggle`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${getAuthToken()}`
                },
                body: JSON.stringify({ formName, isOpen: !currentStatus ? 1 : 0 })
            });
            const data = await res.json();
            if (res.ok) {
                setMessage(data.message);
                await fetchSettings();
            } else {
                setMessage("Failed: " + data.message);
            }
        } catch (e) {
            console.error(e);
            setMessage("Error toggling form.");
        }
        setSaving(false);
    };

    const handleSwitchType = async (type) => {
        if (saving || whitelistLocked) return;
        setSaving(true);
        try {
            const res = await authFetch(`${import.meta.env.VITE_API_URL || ''}/api/management/settings/whitelist/switch`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${getAuthToken()}`
                },
                body: JSON.stringify({ type })
            });
            if (res.ok) {
                setMessage(`Whitelist switched to ${type.toUpperCase()}`);
                await fetchSettings();
            } else {
                setMessage("Unable to switch whitelist mode.");
            }
        } catch {
            setMessage('Unable to switch whitelist mode.');
        }
        setSaving(false);
    };

    if (!user?.isAdmin) return null;
    if (isLoading) return <div className="text-center text-cyan-400">Loading Settings...</div>;

    return (
        <div className="animate-fade-in">
            <h2 className="text-3xl font-bold text-cyan-400 mb-6">System Settings</h2>

            {message && <div role="status" className="bg-cyan-500/20 text-cyan-300 p-3 rounded mb-4 border border-cyan-500/50">{message}</div>}

            <div className="grid gap-6">
                <ServerModeControl isAdmin={user.isAdmin} setting={whitelist} busy={saving} setBusy={setSaving}
                    reload={() => { setMessage(''); return fetchSettings(); }} />
                <Card className="min-w-0">
                    <h3 className="text-xl font-bold text-white mb-4 border-b border-gray-700 pb-2">Application Toggles</h3>
                    <div className="space-y-4">
                        {settings.filter(setting => setting.form_name !== 'pd' || user.isPDManagement === true).map((setting) => (
                            <div key={setting.form_name} className="flex flex-wrap gap-3 items-center justify-between bg-gray-800/50 p-4 rounded-lg">
                                <div>
                                    <h4 className="text-lg font-bold text-gray-200 capitalize">{setting.form_name} Applications</h4>
                                    <p className="text-sm text-gray-400">
                                        Current Status: <span className={setting.is_open ? "text-green-400" : "text-red-400"}>{setting.is_open ? "OPEN" : "CLOSED"}</span>
                                    </p>
                                </div>
                                <div className="flex flex-wrap items-center gap-3">
                                    {setting.form_name === 'whitelist' && (
                                        <div className="flex bg-gray-900 rounded p-1">
                                            <button disabled={saving || whitelistLocked} aria-pressed={setting.type === 'quiz'} onClick={() => handleSwitchType('quiz')} className={`px-3 py-1 rounded text-sm disabled:opacity-60 disabled:cursor-not-allowed ${setting.type === 'quiz' ? 'bg-cyan-600 text-white' : 'text-gray-400 enabled:hover:text-white'}`}>Quiz</button>
                                            <button disabled={saving || whitelistLocked} aria-pressed={setting.type === 'form'} onClick={() => handleSwitchType('form')} className={`px-3 py-1 rounded text-sm disabled:opacity-60 disabled:cursor-not-allowed ${setting.type === 'form' ? 'bg-cyan-600 text-white' : 'text-gray-400 enabled:hover:text-white'}`}>Form</button>
                                        </div>
                                    )}

                                    <button disabled={saving || (setting.form_name === 'whitelist' && whitelistLocked)}
                                        aria-label={`${setting.is_open ? 'Close' : 'Open'} ${setting.form_name} applications`}
                                        onClick={() => handleToggle(setting.form_name, setting.is_open)}
                                        className={`px-4 py-2 rounded font-bold transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${setting.is_open ? 'bg-red-500/20 text-red-400 enabled:hover:bg-red-500/40' : 'bg-green-500/20 text-green-400 enabled:hover:bg-green-500/40'}`}
                                    >
                                        {setting.is_open ? 'Close Applications' : 'Open Applications'}
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                </Card>
            </div>
        </div>
    );
};

export default SettingsPanel;
