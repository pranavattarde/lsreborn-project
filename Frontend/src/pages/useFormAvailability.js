import { useEffect, useState } from 'react';

const url = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '') + '/api/forms/availability';

// Public labels only. The application center and every submission check access separately.
export function useFormAvailability() {
    const [availability, setAvailability] = useState(null);
    useEffect(() => {
        let controller;
        async function refresh() {
            if (document.visibilityState === 'hidden') return;
            controller?.abort();
            controller = new AbortController();
            const { signal } = controller;
            try {
                const response = await fetch(url, { signal, cache: 'no-store' });
                const data = response.ok ? await response.json() : null;
                if (!signal.aborted) setAvailability(data);
            } catch {
                if (!signal.aborted) setAvailability(null);
            }
        }
        refresh();
        document.addEventListener('visibilitychange', refresh);
        return () => {
            controller?.abort();
            document.removeEventListener('visibilitychange', refresh);
        };
    }, []);
    return availability;
}
