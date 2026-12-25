// File: src/pages/QueuePage.jsx
import React, { useState, useEffect } from 'react';
import Card from '../components/Card';
import AnimatedButton from '../components/AnimatedButton';
import { ShieldCheck, Crown, HeartPulse, Siren, Users } from 'lucide-react';

import { authFetch, getAuthToken } from '../auth';
import { useFormAvailability } from './useFormAvailability';

const endpoint = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '') + '/api/queue/';
const configuredUrl = import.meta.env.VITE_FIVEM_CONNECT_URL || '';
const connectUrl = /^(fivem:\/\/connect\/[\w.-]+(:\d{1,5})?|https:\/\/cfx\.re\/join\/[\w-]+)$/i.test(configuredUrl)
    ? configuredUrl : null;

async function queueRequest(path, queueType, signal) {
    const response = await authFetch(endpoint + path, {
        method: path === 'status' ? 'GET' : 'POST',
        headers: { Authorization: 'Bearer ' + getAuthToken(), 'Content-Type': 'application/json' },
        body: queueType ? JSON.stringify({ queueType }) : undefined,
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(75000)]) : AbortSignal.timeout(75000)
    });
    const data = await response.json();
    if (!response.ok) {
        const error = new Error(data.message || 'Queue request failed.');
        error.status = response.status;
        throw error;
    }
    return data;
}

const QueueCard = ({ title, icon: Icon, description, allowed, busy, onJoin }) => (
    <Card className={`text-center flex flex-col justify-between transition-opacity duration-300 ${!allowed ? 'opacity-50' : ''}`}>
        <div>
            <Icon className={`mx-auto h-12 w-12 mb-4 ${allowed ? 'text-cyan-400' : 'text-gray-500'}`} />
            <h3 className="text-xl font-bold text-white">{title}</h3>
            <p className="text-gray-400 mt-2 text-sm h-10">{description}</p>
        </div>
        <AnimatedButton onClick={onJoin} disabled={!allowed || busy} className={`w-full mt-6 ${allowed ? 'bg-cyan-500' : 'bg-gray-700 cursor-not-allowed'}`}>
            {allowed ? 'Join Queue' : 'Not Eligible'}
        </AnimatedButton>
    </Card>
);

const QueuePage = ({ user }) => {
    const availability = useFormAvailability();
    const [status, setStatus] = useState(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [refresh, setRefresh] = useState(0);

    useEffect(() => {
        if (!user || busy) return;
        const controller = new AbortController();
        let timer;
        const poll = async () => {
            try {
                const data = await queueRequest('status', null, controller.signal);
                if (!controller.signal.aborted) {
                    setStatus(data);
                    setError('');
                }
            } catch (err) {
                if (!controller.signal.aborted) setError([401, 403].includes(err.status)
                    ? err.message : 'Queue status unavailable. Retrying automatically.');
            } finally {
                if (!controller.signal.aborted) timer = setTimeout(poll, 5000);
            }
        };
        poll();
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [user, busy, refresh]);

    const [actionError, setActionError] = useState('');
    const changeQueue = async (path, type) => {
        setBusy(true);
        setActionError('');
        try {
            await queueRequest(path, type);
            setStatus(null);
        } catch (err) {
            setActionError(err.message || 'Unable to change your queue. Please try again.');
        } finally {
            setBusy(false);
        }
    };
    if (error) return (
        <div role="alert" className="text-center text-amber-300 space-y-3">
            <p>{error}</p>
            <AnimatedButton onClick={() => setRefresh(n => n + 1)}>Retry</AnimatedButton>
        </div>
    );
    if (!status) return <div role="status" className="text-center text-cyan-400">Loading queue…</div>;
    if (status.ready && status.expiresAt > Date.now()) return (
        <Card className="space-y-4 text-center">
            <h2 className="text-2xl font-bold text-green-400">Your slot is ready</h2>
            <p className="text-gray-300">Connect through FiveM before {new Date(status.expiresAt).toLocaleTimeString()}.</p>
            {connectUrl && <a href={connectUrl} className="inline-block rounded-lg px-6 py-3 bg-green-600 text-white font-bold">Connect to Server</a>}
        </Card>
    );
    if (status.inQueue) return (
        <Card className="space-y-4 text-center">
            <h2 className="text-3xl font-bold text-cyan-400">You are in the {status.type} queue</h2>
            <p className="text-gray-300">Overall position including higher priority players</p>
            <p className="text-6xl font-bold text-cyan-400">{status.position} <span className="text-3xl text-gray-400">/ {status.total}</span></p>
            <p className="text-gray-400">{status.position === 1 ? 'Waiting for your connection slot…' : 'Positions update automatically.'}</p>
            {actionError && <p role="alert" className="text-red-300">{actionError}</p>}
            <AnimatedButton onClick={() => changeQueue('leave')} disabled={busy} className="bg-red-600">Leave Queue</AnimatedButton>
        </Card>
    );

    const queueData = [
        { type: 'staff', title: 'Staff', icon: ShieldCheck, desc: "For on-duty staff members." },
        { type: 'police', title: 'PD', icon: Siren, desc: "For on-duty LSPD and BCSO officers." },
        { type: 'ems', title: 'EMS', icon: HeartPulse, desc: "For on-duty medical personnel." },
        { type: 'premium', title: 'Premium Priority', icon: Crown, desc: "Highest tier priority access." },
        { type: 'prime', title: 'Prime Priority', icon: Crown, desc: "High tier priority access." },
        { type: 'elite', title: 'Elite Priority', icon: Crown, desc: "Great priority access." },
        { type: 'pro', title: 'Pro Priority', icon: Crown, desc: "Good priority access." },
        { type: 'starter', title: 'Starter Priority', icon: Crown, desc: "Basic priority access." },
        { type: 'rookie', title: 'Rookie Priority', icon: Crown, desc: "Entry-level priority access." },
        { type: 'normal', title: 'Normal', icon: Users, desc: "Standard queue for eligible players." },
    ];


    return (
        <div className="animate-fade-in">
            <Card>
                <h2 className="text-3xl font-bold text-cyan-400 mb-6 text-center">Join a <em>Queue</em></h2>
                {actionError && <p role="alert" className="text-red-300">{actionError}</p>}
                {!status.eligible?.length && <p className="mb-4 text-gray-300">{availability?.serverMode === 'whitelisted'
                    ? 'Join the community Discord and complete whitelisting to unlock the civilian queue.'
                    : availability?.serverMode === 'allowlisted' && user.inGuild && user.isAllowlisted
                    ? 'You can join directly. Open FiveM, search for LSReborn, then select Connect.'
                    : 'No queue is available for your current Discord roles. Check the Application Center for your citizenship status.'}</p>}
                <div className="queue-grid grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-6">
                    {queueData.map(q => (
                        <QueueCard
                            key={q.type}
                            title={q.title}
                            icon={q.icon}
                            description={q.desc}
                            busy={busy}
                            allowed={status.eligible?.includes(q.type)}
                            onJoin={() => changeQueue('join', q.type)}
                        />
                    ))}
                </div>
            </Card>
        </div>
    );
};
export default QueuePage;
