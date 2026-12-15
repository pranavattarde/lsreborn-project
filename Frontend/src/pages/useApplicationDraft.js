import { useState } from 'react';

export function useApplicationDraft(userId, type) {
    const key = 'lsr.draft.' + userId + '.' + type;
    const [draft, setDraft] = useState(() => {
        try { return JSON.parse(sessionStorage.getItem(key)) || {}; } catch { return {}; }
    });
    function update(next) {
        setDraft(next);
        try {
            // Keep long-form answers only, scoped to the applicant and the current tab.
            const saved = { ...next };
            for (const name of ['irlName','irlAge','age','discordId','discordTag']) delete saved[name];
            if (Object.keys(saved).length) sessionStorage.setItem(key, JSON.stringify(saved));
            else sessionStorage.removeItem(key);
        } catch { /* Storage can be disabled. The in-memory form still works. */ }
    }
    return [draft, update];
}
