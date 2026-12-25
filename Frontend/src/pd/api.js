import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { authFetch, getAuthToken, serviceMessage, sessionId } from '../auth';

const api = (import.meta.env.VITE_API_URL || '').trim().replace(/\/+$/, '') + '/api/pd';
export const PDContext = createContext(null);

export function useRequest() {
  const { revoke, setMdtIssue, workspace } = useContext(PDContext);
  return useCallback(async (path, { method = 'GET', body, signal } = {}) => {
    const token = getAuthToken();
    const identity = sessionId() || token;
    const timeout = AbortSignal.timeout(75000);
    if (!token) {
      revoke();
      throw new Error('Please sign in again.');
    }
    // The central API checks character and role permissions on every request.
    const response = await authFetch(api + path, {
      method, cache: 'no-store', redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        Authorization: 'Bearer ' + token,
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(workspace ? { ...body, workspace } : body) : undefined,
    });
    const data = await response.json().catch(() => null);
    const mdtDenied = path.startsWith('/mdt') && ['actor_unavailable', 'read_only', 'denied'].includes(data?.code);
    const roleLost = response.status === 403 && (path.split('?')[0] === '/workspace' || data?.code === 'pd_role_required');
    if ((sessionId() || getAuthToken()) !== identity || response.status === 401 || roleLost) {
      revoke();
      throw new Error('Your access has changed. Sign in again to check your role.');
    }
    if (!response.ok) {
      const fallback = method === 'GET' ? 'The department service is temporarily unavailable. Please retry.' :
        'No confirmation received. Check the latest record before trying again.';
      const error = new Error(serviceMessage(response, data, typeof data?.error === 'string' ? data.error : fallback));
      if (response.status === 403 && mdtDenied && method === 'GET') setMdtIssue(error.message);
      error.status = response.status;
      error.code = data?.code;
      throw error;
    }
    if (!data) throw new Error('The department service returned an unexpected response.');
    return data;
  }, [revoke, setMdtIssue, workspace]);
}

export function errorText(error, isWrite = false) {
  if (error instanceof TypeError || error?.name === 'TimeoutError') {
    return isWrite
      ? 'No confirmation received. Check the latest record before trying again.'
      : 'The department service is unreachable. Please try again.';
  }
  return error?.message || 'The department service is unavailable.';
}

// A new query may replace an older in-flight one. Never show a result under
// a heading for another record, even briefly while the next effect starts.
export function useResource(path) {
  const send = useRequest();
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState(null);
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  useEffect(() => {
    if (path == null) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    // Refresh the queue and roster in place. Never replace an interview or
    // disciplinary form a manager has already started reviewing.
    const paused = () => document.hidden || document.querySelector('[role="dialog"],dialog[open]');
    async function read(background = false) {
      let delay = 20000;
      try {
        if (background && paused()) return;
        const data = await send(path === '/workspace' && revision ? '/workspace?refresh=1' : path, { signal });
        if (!signal.aborted && (!background || !paused())) setSnapshot({ path, revision, data });
        if (data.sync?.pending) delay = 6000;
      } catch (error) {
        if (!signal.aborted && (!background || !paused())) setSnapshot({ path, revision, error });
      } finally {
        if (!signal.aborted && (path === '/state' || path === '/game-roster')) timer = setTimeout(() => read(true), delay);
      }
    }
    read();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [path, revision, send]);
  const current = snapshot?.path === path && snapshot?.revision === revision;
  return {
    data: current ? snapshot.data : null,
    error: current ? snapshot.error : null,
    loading: path != null && !current, refresh
  };
}

// One pending write per form. No automatic retry after a timeout, as the
// original request may already have completed on the server.
export function useCommand() {
  const send = useRequest();
  const locked = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  async function submit(path, body, onSuccess, method = 'POST') {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await send(path, { body, method });
      onSuccess(result);
    } catch (err) {
      setError(err);
    } finally {
      locked.current = false;
      setPending(false);
    }
  }
  return { submit, error, pending };
}
