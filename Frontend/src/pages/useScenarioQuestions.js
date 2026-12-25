import { useEffect, useState } from 'react';
import { authFetch, getAuthToken } from '../auth';

// The server assigns the prompts. Keep drafts keyed by ID so a reorder never
// attaches a previous answer to a different question.
export function useScenarioQuestions(userId, type, draft) {
    const [result, setResult] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const key = [userId, type, attempt].join(':');

    useEffect(() => {
        const controller = new AbortController();
        async function load() {
            try {
                const response = await authFetch(`${import.meta.env.VITE_API_URL || ''}/api/forms/prompts/${type}`, {
                    headers: { Authorization: 'Bearer ' + getAuthToken() },
                    cache: 'no-store',
                    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(75000)]),
                });
                if (!response.ok) throw new Error();
                const { questions } = await response.json();
                if (!Array.isArray(questions) ||
                    !questions.every(q => typeof q?.id === 'string' && q.id.trim() &&
                        typeof q.prompt === 'string' && q.prompt.trim()) ||
                    new Set(questions.map(q => q.id)).size !== questions.length) throw new Error();
                if (!controller.signal.aborted) setResult({ key, questions });
            } catch {
                if (!controller.signal.aborted) setResult({ key, error: true });
            }
        }
        load();
        return () => controller.abort();
    }, [key, type]);

    const current = result?.key === key ? result : null;
    const questions = current?.questions || [];
    const answers = Object.fromEntries(questions.map(({ id }) => [
        id, typeof draft?.[id] === 'string' ? draft[id] : '',
    ]));
    return {
        ready: Boolean(current?.questions), error: current?.error, questions, answers,
        retry: () => setAttempt(n => n + 1),
    };
}
