import React, { useEffect, useState, useMemo } from 'react';
import Card from '../../components/Card';
import { Search } from 'lucide-react';

import { authFetch, getAuthToken } from '../../auth';

const AuditLogs = () => {
    const [logs, setLogs] = useState([]);
    const [error, setError] = useState(false);
    const [isLoading, setIsLoading] = useState(true);
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        async function load() {
            try {
                const res = await authFetch((import.meta.env.VITE_API_URL || '') + '/api/management/audit', {
                    headers: { Authorization: 'Bearer ' + getAuthToken() }, signal
                });
                if (!res.ok) throw new Error();
                const rows = await res.json();
                if (!signal.aborted) setLogs(rows);
            } catch {
                if (!signal.aborted) setError(true);
            } finally {
                if (!signal.aborted) setIsLoading(false);
            }
        }
        load();
        return () => controller.abort();
    }, []);
    const [searchTerm, setSearchTerm] = useState('');


    const filteredLogs = useMemo(() => {
        return logs.filter(log => 
            log.user.toLowerCase().includes(searchTerm.toLowerCase()) || 
            log.action.toLowerCase().includes(searchTerm.toLowerCase())
        );
    }, [logs, searchTerm]);

    return (
        <div className="animate-fade-in">
            <h2 className="text-3xl font-bold text-cyan-400 mb-6">Audit Logs</h2>
            <p className="text-gray-400 mb-3">Showing up to 200 recent staff actions recorded by this portal.</p>
            <div className="relative mb-6">
                <input 
                    type="text" 
                    placeholder="Search logs by user or action..." 
                    value={searchTerm} 
                    onChange={(e) => setSearchTerm(e.target.value)} 
                    className="w-full bg-gray-900/70 border border-cyan-500/30 rounded-lg px-4 py-3 pl-12 text-white focus:ring-2 focus:ring-cyan-400 focus:outline-none" 
                />
                <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-cyan-400/70" />
            </div>
            {isLoading ? <p>Loading logs...</p> : error ? <p role="alert">Audit logs are unavailable.</p> : !filteredLogs.length ? <p>No matching actions.</p> : (
                <Card>
                    <div className="overflow-x-auto">
                        <table className="w-full text-left">
                            <thead>
                                <tr className="border-b border-cyan-500/20">
                                    <th className="p-4 text-cyan-300">Timestamp</th>
                                    <th className="p-4 text-cyan-300">User</th>
                                    <th className="p-4 text-cyan-300">Action</th>
                                </tr>
                            </thead>
                            <tbody>
                                {filteredLogs.map(log => (
                                    <tr key={log.id} className="border-b border-gray-800 hover:bg-gray-800/50">
                                        <td className="p-4 text-gray-400 whitespace-nowrap">{new Date(log.timestamp).toLocaleString()}</td>
                                        <td className="p-4 text-white">{log.user}</td>
                                        <td className="p-4 text-gray-300">{log.action}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </Card>
            )}
        </div>
    );
};

export default AuditLogs;
