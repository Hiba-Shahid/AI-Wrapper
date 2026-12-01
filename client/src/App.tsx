import { useEffect, useState } from 'react';

declare global {
  interface Window {
    puter?: {
      auth: {
        signIn(): Promise<{ token?: string }>;
      };
    };
  }
}

type Status = 'NOT_CONNECTED' | 'AUTHORIZING' | 'CONNECTED' | 'FAILED' | 'SKIPPED' | 'EXPIRED' | 'REVOKED' | 'PENDING_VERIFICATION';
type Provider = { id: string; label: string; status: Status; account: string | null; error: string | null; accountOptions?: { id: string; name: string }[] };

const MESSAGES: Record<string, string> = {
  cancelled: 'Authorization was cancelled. Your other links are unchanged — continue whenever you’re ready.',
  failed: 'The link didn’t complete. Try again; nothing was saved.',
  signin_required: 'Sign in first to link your accounts.',
  unavailable: 'That provider can’t be linked yet.',
  no_accounts: 'No Cloudflare accounts were returned. Make sure your OAuth client includes Account Settings Read, then relink.',
  account_discovery_failed: 'Could not retrieve your Cloudflare accounts. Check that the OAuth client includes Account Settings Read, then relink.',
  account_selection_expired: 'The Cloudflare account selection expired. Relink and choose an account.',
  choose_account: 'Choose which Cloudflare account to link.',
  authorization_failed: 'Cloudflare authorization returned an error. Check that the OAuth client has the required scopes and try again.',
  oauth_invalid_scope: 'Cloudflare rejected a requested OAuth scope. Add Account Settings Read to the OAuth client, along with ai.read and ai.write.',
  oauth_unauthorized_client: 'This Cloudflare OAuth client did not authorize this user. If it is private, sign in with a member of the account that owns the client.',
  oauth_invalid_request: 'Cloudflare rejected the OAuth request. Check that the callback URL exactly matches the one registered on the OAuth client.',
  oauth_unsupported_response_type: 'The Cloudflare OAuth client must allow the authorization code response type.',
  oauth_server_error: 'Cloudflare had an authorization error. Try again later.',
  oauth_temporarily_unavailable: 'Cloudflare authorization is temporarily unavailable. Try again later.',
  token_expired: 'This provider authorization expired. Relink the provider to continue.',
  token_refresh_failed: 'Could not refresh Cloudflare authorization. Relink Cloudflare and try again.',
};
const LABEL: Record<Status, string> = {
  NOT_CONNECTED: 'Not Linked', AUTHORIZING: 'Waiting for authorization', CONNECTED: 'Linked', FAILED: 'Failed',
  SKIPPED: 'Skipped', EXPIRED: 'Expired', REVOKED: 'Revoked', PENDING_VERIFICATION: 'Pending verification',
};
const post = (url: string, body?: object) => fetch(url, {
  method: 'POST', credentials: 'same-origin',
  ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
});

function Spinner() { return <span className="inline-block size-4 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden />; }

function GoogleMark() {
  return (<svg viewBox="0 0 48 48" className="size-5" aria-hidden><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.5l6.7-6.7C35.7 2.4 30.2 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.8 6.1C12.3 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4.1 7.1-10.1 7.1-17.5z"/><path fill="#FBBC05" d="M10.4 28.7A14.5 14.5 0 0 1 9.5 24c0-1.6.3-3.2.9-4.7l-7.8-6.1A24 24 0 0 0 0 24c0 3.9.9 7.5 2.6 10.8l7.8-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.9 2.3-8.4 2.3-6.3 0-11.7-4.1-13.6-9.8l-7.8 6.1C6.5 42.6 14.6 48 24 48z"/></svg>);
}

function Landing({ error }: { error?: string }) {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(false);
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);
  async function start() {
    setBusy(true);
    try { window.location.href = ((await (await post('/api/auth/start')).json()) as { redirectUrl: string }).redirectUrl; }
    catch { setBusy(false); }
  }
  return (
    <main className="relative grid min-h-screen place-items-center overflow-hidden px-6">
      <div aria-hidden className="pointer-events-none absolute -top-40 left-1/2 size-[42rem] -translate-x-1/2 rounded-full bg-gradient-to-br from-sky-300/30 via-indigo-300/20 to-transparent blur-3xl dark:from-sky-500/15 dark:via-indigo-500/10" />
      <section className="rise relative w-full max-w-md text-center">
        <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">One API for your AI providers</h1>
        <p className="mx-auto mt-4 max-w-sm text-stone-600 dark:text-stone-400">Sign in or create an account with Google, then link your AI providers.</p>
        {error && <p role="alert" className="mt-6 rounded-lg bg-amber-100 px-4 py-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">{MESSAGES[error] ?? MESSAGES.failed}</p>}
        <button onClick={start} disabled={busy}
          className="mt-8 inline-flex w-full items-center justify-center gap-3 rounded-full border border-stone-300 bg-white px-6 py-3.5 text-base font-medium text-stone-800 shadow-sm transition hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 disabled:opacity-70 dark:border-neutral-700 dark:bg-neutral-900 dark:text-stone-100">
          {busy ? <Spinner /> : <GoogleMark />}{busy ? 'Redirecting…' : 'Continue with Google'}
        </button>
        <p className="mt-6 text-sm text-stone-500">Your wrapper API key is created when you sign in.</p>
      </section>
    </main>
  );
}

function Row({ p, reload }: { p: Provider; reload: () => void }) {
  const linkable = p.status !== 'PENDING_VERIFICATION';
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (path: string, body?: object) => {
    setActionError(null);
    const r = await post(path, body);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setActionError(j.message ?? MESSAGES[j.error] ?? j.error ?? 'The request failed.'); return; }
    if (j.redirectUrl) window.location.href = j.redirectUrl;
    else reload();
  };
  const linkPuter = async () => {
    setActionError(null);
    setBusy(true);
    try {
      if (!window.puter) throw new Error('Puter.js did not load. Check your connection and refresh.');
      const { token } = await window.puter.auth.signIn();
      if (!token) throw new Error('Puter sign-in did not return an authorization token.');
      const r = await post('/api/auth/puter/connect', { token });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.message ?? j.error ?? 'Could not link Puter.');
      reload();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Could not link Puter.');
    } finally {
      setBusy(false);
    }
  };
  const tone = p.status === 'CONNECTED' ? 'text-emerald-600 dark:text-emerald-400' : p.status === 'FAILED' ? 'text-red-600 dark:text-red-400' : 'text-stone-500';
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-4">
      <div>
        <p className="flex items-center gap-2 font-medium">{p.id === 'cloudflare' && <svg viewBox="0 0 24 24" className="size-5 text-orange-500" fill="currentColor" aria-hidden><path d="M17.5 19H7a5 5 0 1 1 .9-9.9A6 6 0 0 1 19 11.5a3.8 3.8 0 0 1-1.5 7.5z"/></svg>}{p.label}</p>
        <p className={`text-sm ${tone}`}>{p.status === 'AUTHORIZING' && <Spinner />} {LABEL[p.status]}{p.account ? ` · ${p.account}` : ''}</p>
        {p.id === 'puter' && <p className="text-xs text-stone-500">Used as the final fallback for wrapper API requests; usage is charged to this Puter account.</p>}
        {p.status === 'PENDING_VERIFICATION' && <p className="text-xs text-stone-500">Delegated access hasn’t been verified for this provider yet.</p>}
        {p.error && <p role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">{MESSAGES[p.error] ?? 'The link failed. Try relinking.'}</p>}
        {actionError && <p role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">{actionError}</p>}
      </div>
      {linkable && (
        <div className="flex gap-2 text-sm">
          {p.status === 'CONNECTED'
            ? (<><button disabled={busy} className="rounded-full px-3 py-1.5 hover:bg-stone-200 disabled:opacity-50 dark:hover:bg-neutral-800" onClick={p.id === 'puter' ? linkPuter : () => act(`/api/auth/retry/${p.id}`)}>{busy ? 'Linking…' : 'Relink'}</button>
                <button disabled={busy} className="rounded-full px-3 py-1.5 hover:bg-stone-200 disabled:opacity-50 dark:hover:bg-neutral-800" onClick={() => act(`/api/auth/disconnect/${p.id}`)}>Unlink</button></>)
            : <button disabled={busy} className="rounded-full bg-stone-900 px-4 py-1.5 text-white disabled:opacity-50 dark:bg-stone-100 dark:text-neutral-900" onClick={p.id === 'puter' ? linkPuter : () => act(`/api/auth/retry/${p.id}`)}>{busy ? 'Linking…' : p.status === 'FAILED' ? 'Retry' : 'Link'}</button>}
        </div>)}
    </li>
  );
}


function CloudflarePanel() {
  const [models, setModels] = useState<string[]>([]); const [model, setModel] = useState(''); const [prompt, setPrompt] = useState('Explain OAuth in one sentence.');
  const [out, setOut] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { fetch('/api/providers/cloudflare/models').then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.message ?? j.error); setModels(j.map((m: { id: string }) => m.id)); }).catch((e) => setErr(`Model list unavailable: ${e.message}`)); }, []);
  async function run() {
    setBusy(true); setErr(null); setOut(null);
    const r = await fetch('/api/providers/cloudflare/inference', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, ...(model && { model }) }) });
    const j = await r.json(); setBusy(false);
    if (!r.ok) return setErr(j.message ?? j.error);
    setOut(j.result?.response ?? JSON.stringify(j.result));
  }
  return (
    <section className="mt-8 rounded-xl border border-stone-200 p-5 dark:border-neutral-800">
      <h2 className="font-medium">Run a Workers AI model</h2>
      <select value={model} onChange={(e) => setModel(e.target.value)} className="mt-3 w-full rounded-lg border border-stone-300 bg-transparent px-3 py-2 text-sm dark:border-neutral-700">
        <option value="">Default model</option>{models.map((m) => <option key={m} value={m}>{m}</option>)}
      </select>
      <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} className="mt-3 w-full rounded-lg border border-stone-300 bg-transparent px-3 py-2 text-sm dark:border-neutral-700" />
      <button onClick={run} disabled={busy || !prompt.trim()} className="mt-3 rounded-full bg-stone-900 px-4 py-1.5 text-sm text-white disabled:opacity-60 dark:bg-stone-100 dark:text-neutral-900">{busy ? 'Running…' : 'Run'}</button>
      {err && <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">{err}</p>}
      {out && <p className="mt-3 whitespace-pre-wrap text-sm">{out}</p>}
    </section>
  );
}

function CloudflareAccountSelection({ providers }: { providers: Provider[] }) {
  const provider = providers.find((p) => p.id === 'cloudflare');
  const accountOptions = provider?.accountOptions;
  const [selectedAccountId, setSelectedAccountId] = useState(accountOptions?.[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accountExpired, setAccountExpired] = useState(provider?.error === 'account_selection_expired');

  async function skip() {
    setBusy(true);
    setError(null);
    try {
      const r = await post('/api/auth/skip/cloudflare');
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.message ?? j.error ?? 'Could not skip this provider.');
      window.location.replace(j.redirectUrl);
    } catch (e) {
      setBusy(false);
      setError((e as Error).message);
    }
  }

  async function chooseAccount() {
    setBusy(true);
    setError(null);
    try {
      const r = await post('/api/auth/cloudflare/select-account', { accountId: selectedAccountId });
      const j = await r.json().catch(() => ({}));
      if (j.error === 'account_selection_expired') setAccountExpired(true);
      if (!r.ok) throw new Error(j.message ?? MESSAGES[j.error] ?? j.error ?? 'Could not select this account.');
      window.location.replace(j.redirectUrl);
    } catch (e) {
      setBusy(false);
      setError((e as Error).message);
    }
  }

  return (
    <main className="relative grid min-h-screen place-items-center overflow-hidden px-6">
      <section className="rise w-full max-w-md text-center">
        <h1 className="text-2xl font-semibold tracking-tight">{accountExpired ? 'Cloudflare selection expired' : 'Choose a Cloudflare account'}</h1>
        {accountOptions?.length && <p className="mt-2 text-stone-600 dark:text-stone-400">Select the account to link to this user.</p>}
        {accountOptions?.length && !accountExpired ? (
          <div className="mt-6 text-left">
            <label className="block text-sm font-medium">
              Cloudflare account
              <select value={selectedAccountId} onChange={(e) => setSelectedAccountId(e.target.value)}
                className="mt-2 w-full rounded-lg border border-stone-300 bg-transparent px-3 py-2 dark:border-neutral-700">
                {accountOptions.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
              </select>
            </label>
            <div className="mt-4 flex items-center justify-between">
              <button onClick={skip} disabled={busy}
                className="rounded-full px-4 py-2 text-sm underline disabled:opacity-50">{busy ? 'Skipping…' : 'Skip Cloudflare'}</button>
              <button onClick={chooseAccount} disabled={busy || !selectedAccountId}
                className="rounded-full bg-stone-900 px-4 py-2 text-sm text-white disabled:opacity-50 dark:bg-stone-100 dark:text-neutral-900">
                {busy ? 'Linking…' : 'Use account'}
              </button>
            </div>
          </div>
        ) : accountExpired ? (
          <div className="mt-5">
            <p role="alert" className="text-sm text-amber-700 dark:text-amber-300">{MESSAGES.account_selection_expired}</p>
            <button onClick={() => window.location.replace('/api/auth/cloudflare/start')}
              className="mt-3 rounded-full bg-stone-900 px-4 py-2 text-sm text-white dark:bg-stone-100 dark:text-neutral-900">
              Relink Cloudflare
            </button>
          </div>
        ) : null}
        {error && <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">{error}</p>}
      </section>
    </main>
  );
}

type Model = { id: string; name: string; provider: string };
type Msg = { role: 'user' | 'assistant'; content: string };
type Routing = { provider: string; completedRequests: number; requestLimit: number };
function Playground() {
  const [models, setModels] = useState<Model[]>([]); const [notes, setNotes] = useState<string[]>([]);
  const [defaultModels, setDefaultModels] = useState<Record<string, string>>({});
  const [model, setModel] = useState(''); const [routing, setRouting] = useState<Routing | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]); const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { fetch('/api/models').then((r) => r.json()).then((j: { models: Model[]; errors: string[]; defaultModels?: Record<string, string>; routing: Routing }) => {
    const openRouterModels = j.models.filter((m) => m.provider === 'openrouter');
    setModels(openRouterModels); setNotes(j.errors); setDefaultModels(j.defaultModels ?? {}); setRouting(j.routing);
    const first = openRouterModels[0];
    if (first) setModel(first.id);
  }).catch(() => setErr('Could not load models.')); }, []);
  async function send() {
    const next: Msg[] = [...msgs, { role: 'user', content: input.trim() }];
    setMsgs(next); setInput(''); setBusy(true); setErr(null);
    try {
      const r = await fetch('/api/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, messages: next }) });
      const j = await r.json(); if (!r.ok) throw new Error(j.message ?? j.error);
      setRouting({ provider: j.nextProvider, completedRequests: j.completedRequests, requestLimit: routing?.requestLimit ?? 50 });
      setMsgs([...next, { role: 'assistant', content: j.content }]);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  const field = 'rounded-lg border border-stone-300 bg-transparent px-3 py-2 text-sm dark:border-neutral-700';
  return (
    <section>
      <h1 className="text-3xl font-semibold tracking-tight">Playground</h1>
      <p className="mt-2 text-stone-600 dark:text-stone-400">
        {routing?.provider === 'cloudflare'
          ? 'Requests are now routed to Cloudflare Workers AI.'
          : `Requests use OpenRouter${routing ? ` (${routing.completedRequests}/${routing.requestLimit} successful requests)` : ''}, then switch automatically to Cloudflare Workers AI.`}
      </p>
      {notes.map((n) => <p key={n} className="mt-3 text-sm text-amber-700 dark:text-amber-300">{n}</p>)}
      <div className="mt-6 flex flex-wrap gap-3">
        {routing?.provider === 'cloudflare'
          ? <p className={`${field} flex-1`}>{defaultModels.cloudflare ?? 'Cloudflare Workers AI default model'}</p>
          : <>
              <input list="model-options" value={model} onChange={(e) => setModel(e.target.value)} placeholder="OpenRouter model" className={`${field} min-w-64 flex-1`} aria-label="OpenRouter model" />
              <datalist id="model-options">{models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</datalist>
            </>}
        {msgs.length > 0 && <button onClick={() => setMsgs([])} className="text-sm text-stone-500 underline">Clear</button>}
      </div>
      <div className="mt-6 space-y-4" aria-live="polite">
        {msgs.map((m, i) => <div key={i} className={m.role === 'user' ? 'ml-auto max-w-[85%] rounded-2xl bg-stone-200 px-4 py-2.5 text-sm dark:bg-neutral-800' : 'max-w-[90%] whitespace-pre-wrap text-sm leading-relaxed'}>{m.content}</div>)}
        {busy && <p className="text-sm text-stone-500"><Spinner /> Thinking…</p>}
        {err && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{err}</p>}
      </div>
      <div className="mt-6 flex gap-3">
        <textarea value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && input.trim() && (routing?.provider === 'cloudflare' || model) && !busy) send(); }} rows={3} placeholder="Ask something… (Ctrl+Enter to send)" className={`${field} flex-1`} />
        <button onClick={send} disabled={busy || !input.trim() || (routing?.provider !== 'cloudflare' && !model)} className="self-end rounded-full bg-stone-900 px-5 py-2 text-sm text-white disabled:opacity-50 dark:bg-stone-100 dark:text-neutral-900">Send</button>
      </div>
    </section>
  );
}

function ApiKeyPanel() {
  const [createdAt, setCreatedAt] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [loadingKey, setLoadingKey] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetch('/api/auth/api-key', { credentials: 'same-origin' })
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.message ?? j.error ?? 'Could not load API key status.');
        setCreatedAt(j.createdAt); setApiKey(j.apiKey ?? '');
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load API key status.'))
      .finally(() => setLoadingKey(false));
  }, []);

  async function copyKey() {
    try {
      await navigator.clipboard.writeText(apiKey);
      setCopied(true); setError(null);
    } catch {
      setError('Could not copy the key. Select and copy it manually.');
    }
  }

  return (
    <section className="mt-8 rounded-xl border border-stone-200 p-5 dark:border-neutral-800">
      <h2 className="text-lg font-semibold">Wrapper API key</h2>
      <p className="mt-2 text-sm text-stone-600 dark:text-stone-400">
        A key is generated automatically when you sign in with Google. It is specific to this account.
      </p>
      {createdAt && <p className="mt-3 text-xs text-stone-500">Active key created {new Date(createdAt).toLocaleString()}.</p>}
      {apiKey && (
        <div className="mt-4 flex flex-wrap gap-2">
          <input value={apiKey} readOnly aria-label="New wrapper API key" className="min-w-64 flex-1 rounded-lg border border-stone-300 bg-transparent px-3 py-2 font-mono text-sm dark:border-neutral-700" />
          <button onClick={copyKey} className="rounded-full border border-stone-300 px-4 py-2 text-sm dark:border-neutral-700">{copied ? 'Copied' : 'Copy key'}</button>
        </div>
      )}
      {loadingKey && <p className="mt-3 text-sm text-stone-500">Loading API key…</p>}
      {!loadingKey && !createdAt && <p className="mt-3 text-sm text-stone-500">No API key is available. Sign out and sign in with Google again.</p>}
      {!loadingKey && createdAt && !apiKey && <p className="mt-3 text-sm text-stone-500">The API key could not be loaded. Refresh this page to try again.</p>}
      {error && <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">{error}</p>}
    </section>
  );
}

function Dashboard({ providers, reload }: { providers: Provider[]; reload: () => void }) {
  const ready = providers.some((p) => p.id === 'openrouter' && p.status === 'CONNECTED');
  const requestedTab = new URLSearchParams(location.search).get('tab');
  const [tab, setTab] = useState<'chat' | 'providers'>(requestedTab === 'providers' || !ready ? 'providers' : 'chat');
  const tabs = ready && (
    <nav className="mb-8 flex gap-1 text-sm">
      {(['chat', 'providers'] as const).map((t) => <button key={t} onClick={() => setTab(t)} className={`rounded-full px-4 py-1.5 ${tab === t ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-neutral-900' : 'hover:bg-stone-200 dark:hover:bg-neutral-800'}`}>{t === 'chat' ? 'Playground' : 'Providers'}</button>)}
    </nav>);
  if (ready && tab === 'chat') return <main className="mx-auto min-h-screen max-w-3xl px-6 py-10">{tabs}<Playground /></main>;
  return (
    <main className="mx-auto min-h-screen max-w-2xl px-6 py-16">{tabs}
      <h1 className="text-3xl font-semibold tracking-tight">{ready ? 'Your AI providers' : 'Link AI providers'}</h1>
      <p className="mt-2 text-stone-600 dark:text-stone-400">{ready ? 'Providers marked pending are being verified and don’t affect the rest.' : 'Link OpenRouter, Cloudflare, or Puter to use the wrapper.'}</p>
      <ul className="mt-8 divide-y divide-stone-200 dark:divide-neutral-800">{providers.map((p) => <Row key={p.id} p={p} reload={reload} />)}</ul>
      {providers.some((p) => p.id === 'cloudflare' && p.status === 'CONNECTED') && <CloudflarePanel />}
      <ApiKeyPanel />
      {ready && <p className="mt-10 rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-500 dark:border-neutral-700">Model selection and chat arrive in Phase 4.</p>}
      <button className="mt-10 text-sm text-stone-500 underline" onClick={async () => { await post('/api/auth/logout'); location.href = '/'; }}>Sign out</button>
    </main>
  );
}

export default function App() {
  const [providers, setProviders] = useState<Provider[] | null | undefined>(undefined); // undefined=loading, null=signed out
  const error = new URLSearchParams(location.search).get('error') ?? undefined;
  const connecting = new URLSearchParams(location.search).get('connecting') ?? undefined;
  const load = () => fetch('/api/auth/status', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).then(setProviders).catch(() => setProviders(null));
  useEffect(() => { load(); }, []);
  if (providers === undefined) return <main className="grid min-h-screen place-items-center"><Spinner /></main>;
  const cloudflare = providers?.find((p) => p.id === 'cloudflare');
  const accountSelectionPending = !!cloudflare?.accountOptions?.length;
  const accountSelectionExpired = connecting === 'cloudflare' && cloudflare?.error === 'account_selection_expired';
  if (providers && (accountSelectionPending || accountSelectionExpired)) {
    return <CloudflareAccountSelection providers={providers} />;
  }
  return providers ? <Dashboard providers={providers} reload={load} /> : <Landing error={error} />;
}
