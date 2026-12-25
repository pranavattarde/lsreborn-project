import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { authFetch, getAuthToken, sessionId } from '../auth';

const api = (import.meta.env.VITE_API_URL || '').trim().replace(/\/+$/, '') + '/api/pd';
export const PDContext = createContext(null);

export function useRequest() {
  const { revoke, setMdtIssue, workspace, gameReader } = useContext(PDContext);
  return useCallback(async (path, { method = 'GET', body, signal } = {}) => {
    const token = getAuthToken();
    const identity = sessionId() || token;
    const timeout = AbortSignal.timeout(75000);
    if (!token) {
      revoke();
      throw new Error('Please sign in again.');
    }
    // Direct reads stay on the VPS. All edits and the roster pass through
    // the central session, role and personnel checks on the application API.
    const liveRead = gameReader && method === 'GET' && /^\/mdt(?:\/[^/?]+)?(?:\?|$)/.test(path);
    const response = await authFetch((liveRead ? '/api/pd-feed' : api) + path, {
      method, cache: 'no-store', redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        Authorization: 'Bearer ' + token,
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(workspace ? { ...body, workspace } : body) : undefined,
    });
    const data = await response.json().catch(() => null);
    const mdtDenied = path.startsWith('/mdt') && ['actor_unavailable', 'read_only'].includes(data?.code);
    if ((sessionId() || getAuthToken()) !== identity || response.status === 401 || (response.status === 403 && !mdtDenied)) {
      revoke();
      throw new Error('Your access has changed. Sign in again to check your role.');
    }
    if (!response.ok) {
      const message = data?.error || data?.message;
      const error = new Error(typeof message === 'string' ? message : 'The department service could not complete that request.');
      if (response.status === 403 && mdtDenied) setMdtIssue(error.message);
      error.status = response.status;
      error.code = data?.code;
      throw error;
    }
    if (!data) throw new Error('The department service returned an unexpected response.');
    return data;
  }, [revoke, setMdtIssue, workspace, gameReader]);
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
        const data = await send(path, { signal });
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
