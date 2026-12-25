import { useEffect, useState } from 'react';
import { authFetch, getAuthToken } from '../auth';

export function Originality({ report }) {
    if (!report) return null;
    const { aiStyle, words, matches, overlap, sourceCount } = report;
    return <div className="mt-2 rounded-lg border border-cyan-400/20 bg-cyan-950/20 p-3 text-sm text-slate-300 space-y-1">
        <div className="flex flex-wrap gap-x-5 gap-y-2 font-medium">
            <span>{words} words</span>
            <span className="text-cyan-300">Source overlap {overlap == null ? '—' : overlap + '%'}</span>
            <span>AI style {aiStyle == null ? '—' : aiStyle + '/100'}</span>
        </div>
        {matches?.map(m => <div key={m.name}>{m.url ?
            <a className="text-cyan-300 underline" href={m.url} target="_blank" rel="noopener noreferrer">{m.name} ↗</a> : m.name}
            {' · '}{m.matchedWords} matching words</div>)}
        <p className="text-xs text-slate-400">Exact phrases of 8+ words across {sourceCount} rulebooks. {aiStyle == null
            ? 'AI style needs at least 60 words of supported English text.'
            : 'Experimental similarity to AI writing. This score cannot establish authorship.'} Human review decides.</p>
    </div>;
}

export function ReviewAnswers({ answers, originality, labels }) {
    function read(value) {
        try { return typeof value === 'string' ? JSON.parse(value) : value; } catch { return null; }
    }
    const data = read(answers);
    const reports = read(originality);
    if (!data || typeof data !== 'object') return <p className="text-slate-400">Answers are unavailable.</p>;
    return <div className="space-y-4">{Object.entries(data).map(([key, value]) =>
        typeof value === 'string' && <section key={key} className="rounded-xl border border-slate-700 bg-slate-900/60 p-4">
            <h4 className="text-sm font-semibold text-cyan-300 break-words">{Object.hasOwn(labels, key) ? labels[key] : key}</h4>
            <p className="text-sm text-slate-200 mt-2 whitespace-pre-wrap break-words">{value}</p>
            <Originality report={reports && Object.hasOwn(reports, key) ? reports[key] : null} />
        </section>)}
        {!reports && <p className="text-sm text-slate-400">No originality report was saved for this submission.</p>}
    </div>;
}

export default function AIQualityHUD({ inputText = '' }) {
    const [last, setLast] = useState(null);
    const words = inputText.trim().split(/\s+/).filter(Boolean).length;
    useEffect(() => {
        if (words < 8) return;
        const controller = new AbortController();
        const timer = setTimeout(async () => {
            try {
                const response = await authFetch((import.meta.env.VITE_API_URL || '') + '/api/analysis', {
                    method: 'POST', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
                    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + getAuthToken() },
                    body: JSON.stringify({ text: inputText })
                });
                if (!response.ok) throw new Error();
                const data = await response.json();
                if (!controller.signal.aborted) setLast({ text: inputText, data });
            } catch {
                if (!controller.signal.aborted) setLast({ text: inputText, data: null });
            }
        }, 800);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [inputText, words]);
    if (words < 8) return <p className="text-xs text-slate-400 mt-1">{words} words · Phrase matching starts at 8 words.</p>;
    if (last?.text !== inputText) return <p className="text-xs text-cyan-300 mt-1">{words} words · Checking…</p>;
    if (!last.data) return <p className="text-xs text-amber-200">Live check unavailable. You can still submit.</p>;
    return <Originality report={last.data} />;
}
