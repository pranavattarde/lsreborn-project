import React, { useState } from 'react';
import { Check, Loader2, ShieldCheck, UsersRound } from 'lucide-react';
import Card from '../../components/Card';
import { authFetch, getAuthToken } from '../../auth';

const modes = [
    { id: 'allowlisted', name: 'Allowlisted', icon: UsersRound, detail: 'Pause whitelist applications. Members with either Discord role can apply to open departments.' },
    { id: 'whitelisted', name: 'Whitelisted', icon: ShieldCheck, detail: 'Restore the saved whitelist settings. Department applicants need the Whitelisted role.' }
];

export default function ServerModeControl({ isAdmin, setting, busy, setBusy, reload }) {
    const [pending, setPending] = useState(null);
    const [notice, setNotice] = useState(null);
    if (!isAdmin) return null;

    const current = setting?.serverMode;
    const knownMode = modes.some(mode => mode.id === current);
    const savedType = setting?.type === 'quiz' ? 'quiz' : 'written form';

    async function changeMode(mode) {
        if (busy || pending || !knownMode || mode.id === current) return;
        setBusy(true);
        setPending(mode.id);
        setNotice(null);
        try {
            const response = await authFetch(`${import.meta.env.VITE_API_URL || ''}/api/management/settings/server-mode`, {
                method: 'POST',
                signal: AbortSignal.timeout(75000),
                headers: {
                    Authorization: `Bearer ${getAuthToken()}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ serverMode: mode.id })
            });
            const result = await response.json();
            if (!response.ok || result.serverMode !== mode.id) {
                setNotice({ error: true, text: result.message || 'Unable to change server mode.' });
            } else {
                setNotice({ text: `${mode.name} mode saved.` });
            }
        } catch {
            setNotice({ error: true, text: 'Could not confirm the change. Check the active mode before trying again.' });
        } finally {
            // A lost response can still mean the server committed the change.
            await reload();
            setPending(null);
            setBusy(false);
        }
    }

    return (
        <Card className="min-w-0">
            <h3 className="text-xl font-bold text-white">Server mode</h3>
            <p className="mt-1 text-sm text-slate-400">Department forms keep their own open and closed settings.</p>
            {knownMode ? (
                <>
                    <div role="group" aria-label="Server mode" aria-busy={!!pending}
                        className="mt-5 grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr))]">
                        {modes.map(mode => {
                            const { id, name, icon: Icon, detail } = mode;
                            const active = id === current;
                            return (
                                <button key={id} type="button" aria-pressed={active} aria-label={name}
                                    disabled={busy || active} onClick={() => changeMode(mode)}
                                    className={`rounded-xl border p-4 text-left transition-colors focus-visible:ring-2 focus-visible:ring-cyan-300 ${active
                                        ? 'border-cyan-400/70 bg-cyan-400/10 text-cyan-200'
                                        : 'border-slate-700 bg-slate-950/40 text-slate-100 enabled:hover:border-cyan-300/60 enabled:hover:bg-slate-800 disabled:opacity-70'}`}>
                                    <span className="flex flex-wrap items-center gap-2 font-semibold">
                                        <Icon size={19} aria-hidden="true" /> {name}
                                        {pending === id ? <Loader2 size={16} className="ml-auto animate-spin" aria-hidden="true" /> :
                                            active && <span className="ml-auto inline-flex items-center gap-1 text-xs"><Check size={14} /> Active</span>}
                                    </span>
                                    <span className="mt-2 block text-sm leading-5 text-slate-300">{detail}</span>
                                </button>
                            );
                        })}
                    </div>
                    {current === 'allowlisted' && (
                        <p className="mt-4 text-sm leading-6 text-slate-300">
                            {setting.configuredOpen
                                ? <>Select <strong className="text-cyan-200">Whitelisted</strong> to reopen the saved {savedType}.</>
                                : <>Select <strong className="text-cyan-200">Whitelisted</strong>, then open whitelist applications below to resume the {savedType}.</>}
                        </p>
                    )}
                    {pending ? <p role="status" className="mt-3 text-sm text-cyan-200">Updating server mode…</p> :
                        notice && <p role={notice.error ? 'alert' : 'status'} className={`mt-3 text-sm ${notice.error ? 'text-rose-300' : 'text-cyan-200'}`}>{notice.text}</p>}
                </>
            ) : (
                <p role="alert" className="mt-4 text-sm text-amber-200">
                    Server mode is unavailable. <button type="button" className="underline" disabled={busy} onClick={() => reload()}>Retry</button>
                </p>
            )}
        </Card>
    );
}
