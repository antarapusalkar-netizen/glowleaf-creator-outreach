"use client";
// The one-page dashboard (dark "Glowleaf" look). Logic is unchanged; this file only arranges and styles it.
// ALWAYS VISIBLE (no tab click needed): upload, messages, file errors, progress, counts, status board, summary.
// TABS hold extra detail only: sheet format + SIMULATED demo, timelines, emails, summary email, Gmail & Sending.
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";

type FileError = { sheet: string; row: number | null; column: string | null; problem: string };
type StatusRow = {
  invite_id: string;
  creator_name: string;
  creator_email: string;
  campaign: string;
  status: string;
  status_text: string;
  agreed_fee: number | null;
  delivery_problem?: string | null;
};
type Draft = {
  id: string;
  invite_id: string | null;
  kind: string;
  to: string;
  subject: string;
  body: string;
  state: "Draft" | "Sent" | "Failed" | "Held";
  delivery_note: string | null;
  last_error: string | null;
  edited: boolean;
  blocked_reason: string | null;
};
type TimelineEntry = { at: string; type: string; text: string };
type View = {
  ok: boolean;
  simulated: boolean;
  batch: { id: string; file_name: string; uploaded_at: string; mode: string; valid: boolean; reminder_wait_minutes: number; no_reply_wait_minutes?: number };
  errors: FileError[];
  statuses: StatusRow[];
  drafts: Draft[];
  summary: Draft | null;
  results: { ready: boolean; text: string | null };
  timeline: Record<string, TimelineEntry[]>;
  failed_replies: { id: string; invite_id: string; body: string; error: string }[];
  automation?: { mode: "test" | "live"; paused: boolean; last_check_at?: string | null };
  unmatched?: { gmail_message_id: string; invite_id: string; from: string; subject: string | null; snippet: string | null; seen_at: string }[];
};
type BatchItem = { id: string; file_name: string; uploaded_at: string; mode: string; valid: boolean };
type Notice = { tone: "ok" | "error" | "info"; text: string } | null;
type ReplyOutcome = { ok: boolean; status?: string; reason?: string; message?: string; retryable?: boolean; replyId?: string; newDrafts: Draft[] };
type Tab = "upload" | "status" | "emails" | "summary" | "gmail";

const KIND_LABEL: Record<string, string> = {
  offer: "Offer",
  acceptance: "Confirmation",
  counter: "Revised offer",
  clarification: "Clarification",
  decline: "Polite no",
  reminder: "Reminder",
  escalation: "Escalation to manager",
  summary: "Summary to manager",
};

// One colour per status: badges, count cards, chart.
const STATUS_META: Record<string, { label: string; badge: string; bar: string; text: string }> = {
  CONFIRMED: { label: "Confirmed", badge: "bg-mint/15 text-mint ring-mint/40", bar: "bg-mint", text: "text-mint" },
  DECLINED: { label: "Declined", badge: "bg-slate/15 text-slate ring-slate/40", bar: "bg-slate", text: "text-slate" },
  NO_RESPONSE: { label: "No response", badge: "bg-amber/15 text-amber ring-amber/40", bar: "bg-amber", text: "text-amber" },
  ESCALATED: { label: "Escalated", badge: "bg-coral/15 text-coral ring-coral/40", bar: "bg-coral", text: "text-coral" },
  AWAITING_REPLY: { label: "Waiting", badge: "bg-sky/15 text-sky ring-sky/40", bar: "bg-sky", text: "text-sky" },
};
const STATUS_ORDER = ["CONFIRMED", "DECLINED", "NO_RESPONSE", "ESCALATED", "AWAITING_REPLY"];

const STATE_STYLE: Record<Draft["state"], string> = {
  Draft: "bg-white/5 text-muted ring-white/15",
  Sent: "bg-mint/15 text-mint ring-mint/40",
  Failed: "bg-coral/15 text-coral ring-coral/40",
  Held: "bg-amber/15 text-amber ring-amber/40",
};

const BTN_PRIMARY = "btn inline-flex items-center justify-center gap-2 rounded-xl bg-mint px-4 py-2 text-sm font-bold text-on-mint hover:bg-mint-strong disabled:opacity-50";
const BTN_SECONDARY = "btn inline-flex items-center justify-center gap-2 rounded-xl border border-line bg-white/5 px-4 py-2 text-sm font-medium text-fg hover:border-mint/50 disabled:opacity-50";
const INPUT = "rounded-xl border border-line bg-bg/60 px-3 py-2 text-sm text-fg placeholder:text-muted/70";

const SimTag = () => <span className="rounded-md bg-violet/15 px-2 py-0.5 text-xs font-bold tracking-wide text-violet ring-1 ring-violet/40">SIMULATED</span>;
const Spinner = () => <span className="spinner" aria-hidden="true" />;

/** fetch that never throws: always returns JSON-ish data with ok + message. */
async function call<T = Record<string, unknown>>(url: string, init?: RequestInit): Promise<T & { ok: boolean; message?: string }> {
  try {
    const res = await fetch(url, init);
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      return { ok: false, message: res.status === 413 ? "The file is too large to upload." : `The server answered unexpectedly (${res.status}). Please try again.` } as unknown as T & {
        ok: boolean;
      };
    }
  } catch {
    return { ok: false, message: "Could not reach the app. Check your connection and try again." } as unknown as T & { ok: boolean };
  }
}
const jsonInit = (method: string, body: unknown): RequestInit => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const fmtFee = (n: number | null) => (n === null ? "—" : `Rs ${n.toLocaleString("en-IN")}`);
const fmtTime = (s: string) => new Date(s).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
const ago = (s: string) => {
  const m = Math.floor((Date.now() - new Date(s).getTime()) / 60000);
  return m < 1 ? "just now" : m === 1 ? "1 minute ago" : m < 60 ? `${m} minutes ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`;
};
const delay = (i: number): CSSProperties => ({ animationDelay: `${Math.min(i, 8) * 50}ms` });

/** Count-up digits. The real value is always in the page text (sr-only); only the visible digits animate. */
const CountUp = ({ value }: { value: number }) => (
  <>
    <span className="countup" style={{ "--n": value } as CSSProperties} aria-hidden="true" />
    <span className="sr-only">{value}</span>
  </>
);

/** Simple leaf: our own shape, no copied logo. */
const LeafIcon = ({ className = "h-9 w-9" }: { className?: string }) => (
  <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
    <defs>
      <linearGradient id="leaf-g" x1="0" y1="1" x2="1" y2="0">
        <stop offset="0" stopColor="var(--mint-strong)" />
        <stop offset="1" stopColor="var(--mint)" />
      </linearGradient>
    </defs>
    <path d="M27 4C13 4 5 11 5 21c0 2.4.6 4.6 1.6 6.4C8 20 14 14.5 21 12c-6 3.8-10.5 9-12.8 15.8C10 28.6 12 29 14 29c9.4 0 14-8 13-25z" fill="url(#leaf-g)" />
  </svg>
);

export default function Dashboard() {
  const [batches, setBatches] = useState<BatchItem[]>([]);
  const [view, setView] = useState<View | null>(null);
  const [uploading, setUploading] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [sendingAll, setSendingAll] = useState(false);
  const [tab, setTab] = useState<Tab>("status");
  const fileRef = useRef<HTMLInputElement>(null);

  const loadBatches = useCallback(async () => {
    const r = await call<{ batches: BatchItem[] }>("/api/batches");
    if (r.ok) setBatches(r.batches);
    return r.ok ? r.batches : [];
  }, []);

  const loadView = useCallback(async (id: string, quiet = false) => {
    if (!quiet) setLoading(true);
    const r = await call<View>(`/api/batches/${id}`);
    if (!quiet) setLoading(false);
    if (r.batch) setView(r);
    else if (!quiet) setNotice({ tone: "error", text: r.message ?? "Could not load this upload." });
  }, []);

  useEffect(() => {
    loadBatches().then((list) => {
      if (list[0]) loadView(list[0].id);
    });
  }, [loadBatches, loadView]);

  // Opening the dashboard runs a check (read replies, reminders, send), and again every 60 s while it is open.
  // The server skips it if the last check is under a minute old. After each check the board reloads.
  const viewIdRef = useRef<string | null>(null);
  viewIdRef.current = view?.batch.id ?? null;
  const [checkTick, setCheckTick] = useState(0);
  const runCheckNow = useCallback(
    async (manual = false) => {
      const r = await call("/api/check", { method: "POST" });
      setCheckTick((t) => t + 1);
      if (manual) setNotice({ tone: r.ok ? "ok" : "error", text: r.message ?? (r.ok ? "Checked." : "The check failed.") });
      if (viewIdRef.current) loadView(viewIdRef.current, true);
    },
    [loadView],
  );
  useEffect(() => {
    runCheckNow();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") runCheckNow();
    }, 60000);
    return () => clearInterval(t);
  }, [runCheckNow]);

  async function upload(file: File) {
    setUploading(true);
    setNotice(null);
    const form = new FormData();
    form.append("file", file);
    const r = await call<View>("/api/upload", { method: "POST", body: form });
    setUploading(false);
    if (fileRef.current) fileRef.current.value = "";
    if (r.batch) {
      setView(r);
      loadBatches();
      setNotice(
        r.ok
          ? {
              tone: "ok",
              text: `File checked. ${r.statuses.length} invitation(s): ${r.drafts.filter((d) => d.state === "Sent").length} offer(s) sent, ${
                r.drafts.filter((d) => d.state === "Held").length
              } held by test mode, ${r.drafts.filter((d) => d.state === "Draft" || d.state === "Failed").length} waiting (paused or retrying).`,
            }
          : { tone: "error", text: "We couldn't use this file, so no emails were drafted. See the problems below." },
      );
    } else {
      const errs = (r as unknown as { errors?: FileError[] }).errors;
      setNotice({ tone: "error", text: errs?.[0]?.problem ?? r.message ?? "Upload failed. Please try again." });
    }
  }

  async function simulate() {
    setSimulating(true);
    setNotice(null);
    const r = await call<View>("/api/simulate", { method: "POST" });
    setSimulating(false);
    if (r.batch) {
      setView(r);
      loadBatches();
      setNotice({ tone: "info", text: "SIMULATED run finished: 6 sample creators, sample replies. It is kept separate from real uploads and no email was delivered." });
    } else setNotice({ tone: "error", text: r.message ?? "Simulation failed. Please try again." });
  }

  async function act(id: string, fn: () => Promise<{ ok: boolean; message?: string }>) {
    setBusy((b) => ({ ...b, [id]: true }));
    const r = await fn();
    setNotice({ tone: r.ok ? "ok" : "error", text: r.message ?? (r.ok ? "Done." : "Something went wrong.") });
    if (view) await loadView(view.batch.id, true);
    setBusy((b) => ({ ...b, [id]: false })); // only after the card shows the new state
    return r;
  }

  const send = (d: Draft) => act(d.id, () => call(`/api/emails/${d.id}/send`, { method: "POST" }));
  const save = (d: Draft, body: string) => act(d.id, () => call(`/api/emails/${d.id}`, jsonInit("PATCH", { body })));
  const remindNow = (inviteId: string) => act(`remind-${inviteId}`, () => call(`/api/batches/${view!.batch.id}/remind`, jsonInit("POST", { inviteId })));

  async function sendAllNow() {
    if (!view) return;
    setSendingAll(true);
    const r = await call(`/api/batches/${view.batch.id}/send-all`, { method: "POST" });
    setNotice({ tone: r.ok ? "ok" : "error", text: r.message ?? "Send all finished." });
    await loadView(view.batch.id, true);
    setSendingAll(false);
  }

  const sendable = view?.drafts.filter((d) => d.state !== "Sent" && !d.blocked_reason) ?? [];
  const counts = (view?.statuses ?? []).reduce<Record<string, number>>((acc, s) => ({ ...acc, [s.status]: (acc[s.status] ?? 0) + 1 }), {});
  const settled = (view?.statuses ?? []).filter((s) => s.status !== "AWAITING_REPLY").length;
  const total = view?.statuses.length ?? 0;
  const orderedDrafts = view
    ? [...view.drafts].filter((d) => d.kind !== "summary").sort((a, b) => Number(b.kind === "escalation") - Number(a.kind === "escalation"))
    : [];
  const sim = !!view?.simulated;
  const valid = !!view?.batch.valid;
  const working = uploading || simulating || sendingAll || loading || Object.values(busy).some(Boolean);
  const summarySent = !!view?.summary && (view.summary.state === "Sent" || (sim && !!view.results.ready));
  const celebrate = valid && total > 0 && settled === total && summarySent;

  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: "upload", label: "Upload" },
    { id: "status", label: "Status", count: view?.unmatched?.length || undefined },
    { id: "emails", label: "Emails", count: view ? orderedDrafts.length : undefined },
    { id: "summary", label: "Summary" },
    { id: "gmail", label: "Gmail & Sending" },
  ];

  return (
    <div className="min-h-screen">
      {working && <div className="loading-strip" role="progressbar" aria-label="Working" />}
      {celebrate && <Celebration key={view!.batch.id} />}

      <div className="mx-auto max-w-5xl px-4 pb-16 pt-8 sm:px-6">
        {/* Brand, centred, with a soft pulsing glow */}
        <header className="mb-8 flex flex-col items-center gap-3 text-center">
          <div className="brand-glow flex items-center gap-3">
            <LeafIcon className="h-10 w-10 sm:h-12 sm:w-12" />
            <span className="bg-gradient-to-r from-mint to-sky bg-clip-text text-4xl font-extrabold tracking-tight text-transparent sm:text-5xl">Glowleaf</span>
          </div>
          <p className="text-sm font-medium tracking-wide text-muted">Skincare · Creator outreach</p>
          {view?.automation && (
            <div className="flex flex-wrap items-center justify-center gap-2 text-xs" aria-label="Sending status">
              <span className={`rounded-full px-2.5 py-1 font-bold ring-1 ${view.automation.mode === "live" ? "bg-coral/15 text-coral ring-coral/40" : "bg-amber/15 text-amber ring-amber/40"}`}>
                {view.automation.mode === "live" ? "LIVE" : "TEST MODE"}
              </span>
              <span className={`rounded-full px-2.5 py-1 ring-1 ${view.automation.paused ? "bg-coral/15 text-coral ring-coral/40" : "bg-mint/10 text-mint ring-mint/30"}`}>
                {view.automation.paused ? "Sending PAUSED" : "Sending on"}
              </span>
              {view.automation.last_check_at && <span className="rounded-full bg-white/5 px-2.5 py-1 text-muted ring-1 ring-line">Last check {ago(view.automation.last_check_at)}</span>}
            </div>
          )}
        </header>

        {notice && (
          <div
            role="status"
            className={`mb-6 rounded-2xl px-4 py-3 text-sm ring-1 ${
              notice.tone === "ok" ? "bg-mint/10 text-mint ring-mint/30" : notice.tone === "error" ? "bg-coral/10 text-coral ring-coral/40" : "bg-violet/10 text-violet ring-violet/40"
            }`}
          >
            {notice.text}
          </div>
        )}

        {/* Upload (always visible) */}
        <section id="overview" className="glass anim-rise relative overflow-hidden p-6 sm:p-8">
          <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
            <div className="max-w-xl">
              <h1 className="text-3xl font-extrabold tracking-tight text-fg sm:text-4xl">Creator outreach</h1>
              <p className="mt-2 text-muted">Upload the creator list. Offers go out automatically through Gmail, and creators&apos; replies are read and answered by the rules.</p>
            </div>
            <div className="flex flex-col items-stretch gap-3 sm:items-end">
              <input
                ref={fileRef}
                type="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="hidden"
                id="file"
                data-testid="file-input"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) upload(f);
                }}
              />
              <button onClick={() => fileRef.current?.click()} disabled={uploading || simulating} className={`${BTN_PRIMARY} px-6 py-3 text-base`}>
                {uploading ? <LeafIcon className="leaf-spin h-5 w-5" /> : null}
                {uploading ? "Checking your file…" : "Upload creator list (.xlsx)"}
              </button>
              {batches.length > 0 && (
                <label className="flex flex-col text-xs font-medium text-muted">
                  Upload
                  <select
                    className={`${INPUT} mt-1 max-w-full sm:max-w-xs`}
                    value={view?.batch.id ?? ""}
                    onChange={(e) => e.target.value && loadView(e.target.value)}
                  >
                    {batches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.mode === "simulated" ? "[SIMULATED] " : ""}
                        {b.file_name} · {fmtTime(b.uploaded_at)} {b.valid ? "" : "(rejected)"}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          </div>
          <p className="mt-5 rounded-xl bg-white/5 px-3 py-2 text-sm text-muted ring-1 ring-line" data-testid="how-to">
            <b className="text-fg">How to try this:</b> upload the Excel template (Creators + Invitations sheets) and every creator is emailed automatically, or
            click <b className="text-fg">Run SIMULATED demo</b> (Upload tab) to see a full run with sample replies (nothing is sent). Test mode only emails allowlisted
            addresses and holds the rest; <b className="text-fg">Pause all sending</b> stops everything.
          </p>
        </section>

        {loading && !view && (
          <p className="mt-8 flex items-center justify-center gap-2 text-muted">
            <LeafIcon className="leaf-spin h-5 w-5" /> Loading…
          </p>
        )}
        {!loading && !view && batches.length === 0 && (
          <p className="glass mt-6 p-6 text-center text-muted">No uploads yet. Upload the creator list above, or run the SIMULATED demo in the Upload tab.</p>
        )}

        {view && (
          <div className="mt-6 flex flex-col gap-6">
            {sim ? (
              <div className="rounded-2xl bg-violet/10 px-4 py-3 text-sm text-violet ring-2 ring-violet/40" data-testid="sim-banner">
                <b>SIMULATED</b>: sample creators and sample replies, run through the same rules. Not real results; no email was delivered.
              </div>
            ) : (
              <p className="text-sm text-muted">
                Showing <b className="text-fg">{view.batch.file_name}</b>, uploaded {fmtTime(view.batch.uploaded_at)}
              </p>
            )}

            {/* File errors (always visible) */}
            {!valid && (
              <section className="glass anim-rise p-6 ring-1 ring-coral/40" data-testid="errors">
                <h2 className="text-lg font-bold text-coral">This file can&apos;t be used yet. No emails were drafted.</h2>
                <p className="mt-1 text-sm text-muted">Fix these in Excel and upload again:</p>
                <ul className="mt-4 space-y-2">
                  {view.errors.map((e, i) => (
                    <li key={i} className="flex flex-col gap-1 rounded-xl bg-coral/10 px-3 py-2 text-sm ring-1 ring-coral/30 sm:flex-row sm:gap-3">
                      <span className="shrink-0 font-semibold text-coral">
                        {e.sheet === "File" ? "File" : `${e.sheet} sheet`}
                        {e.row ? `, row ${e.row}` : ""}
                      </span>
                      <span className="text-fg">{e.problem}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {valid && (
              <>
                <StepTracker view={view} settled={settled} total={total} />

                {/* Count cards + chart (always visible) */}
                <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-3">
                    {STATUS_ORDER.map((s, i) => {
                      const m = STATUS_META[s];
                      const n = counts[s] ?? 0;
                      const pct = total ? Math.round((n / total) * 100) : 0;
                      return (
                        <div key={s} className="glass anim-rise p-4" style={delay(i)}>
                          <span className="text-sm font-semibold text-muted">{m.label}</span>
                          <div className={`mt-1 text-3xl font-extrabold ${m.text}`}>
                            <CountUp value={n} />
                          </div>
                          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/5">
                            <div className={`anim-bar-x h-full rounded-full ${m.bar}`} style={{ width: `${pct}%` }} />
                          </div>
                          <div className="mt-1.5 text-xs text-muted">
                            {pct}% of {total}
                          </div>
                        </div>
                      );
                    })}
                    <div className="glass anim-rise flex flex-col justify-center p-4" style={delay(5)}>
                      <span className="text-sm font-semibold text-muted">Settled</span>
                      <div className="mt-1 text-3xl font-extrabold text-fg">
                        <CountUp value={settled} />
                        <span className="text-lg text-muted"> / {total}</span>
                      </div>
                    </div>
                  </div>
                  <StatusChart counts={counts} total={total} sim={sim} />
                </div>

                {/* Status board (always visible) */}
                <section className="glass anim-rise overflow-hidden" data-testid="status-board">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 px-6 pt-6">
                    <h2 className="flex items-center gap-2 text-lg font-bold text-fg">Status board {sim && <SimTag />}</h2>
                    <button onClick={() => setTab("status")} className="text-xs font-semibold text-mint hover:underline">
                      Timelines in the Status tab ↓
                    </button>
                  </div>
                  {view.statuses.length === 0 ? (
                    <p className="px-6 py-6 text-sm text-muted">No invitations in this upload.</p>
                  ) : (
                    <ul className="mt-3 divide-y divide-line border-t border-line">
                      {view.statuses.map((s, i) => (
                        <BoardRow key={s.invite_id} s={s} sim={sim} view={view} i={i} />
                      ))}
                    </ul>
                  )}
                </section>

                {/* Summary (always visible) */}
                <section id="results" className="flex flex-col gap-4">
                  <Results view={view} onCopied={(m) => setNotice({ tone: "ok", text: m })} />
                  {!view.results.ready && (
                    <p className="glass px-6 py-4 text-sm text-muted">
                      The summary email is sent automatically once every invitation is settled ({total - settled} still open).
                    </p>
                  )}
                </section>
              </>
            )}
          </div>
        )}

        {/* Tabs: extra detail only */}
        <div className="mt-10">
          <div role="tablist" aria-label="More detail" className="glass flex gap-1 overflow-x-auto p-1.5">
            {tabs.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={`btn shrink-0 rounded-xl px-4 py-2 text-sm font-semibold ${tab === t.id ? "bg-mint text-on-mint" : "text-muted hover:text-fg"}`}
              >
                {t.label}
                {t.count ? <span className={`ml-1.5 rounded-full px-1.5 text-xs ${tab === t.id ? "bg-on-mint/15" : "bg-white/10"}`}>{t.count}</span> : null}
              </button>
            ))}
          </div>

          <div className="mt-6" role="tabpanel">
            {tab === "upload" && (
              <div className="flex flex-col gap-6">
                <section className="glass anim-rise p-6">
                  <h2 className="text-lg font-bold text-fg">The Excel file</h2>
                  <p className="mt-2 text-sm text-muted">
                    Two sheets: <b className="text-fg">Creators</b> (creator_id, name, email, niche, standard_fee, max_fee) and <b className="text-fg">Invitations</b> (invite_id,
                    creator_id, campaign, deliverables, post_deadline, manager_email). If anything is wrong, every problem is listed by sheet and row, and no email is sent.
                  </p>
                </section>
                <section className="glass anim-rise p-6 ring-1 ring-violet/30" style={delay(1)}>
                  <h2 className="flex items-center gap-2 text-lg font-bold text-fg">
                    Try a full run <SimTag />
                  </h2>
                  <p className="mt-1 text-sm text-muted">Sample creators and sample replies, kept separate from real uploads. No email is delivered.</p>
                  <button onClick={simulate} disabled={simulating || uploading} data-testid="simulate" className={`${BTN_SECONDARY} mt-4 border-violet/50 text-violet`}>
                    {simulating && <Spinner />}
                    {simulating ? "Running SIMULATED demo…" : "Run SIMULATED demo"}
                  </button>
                </section>
              </div>
            )}

            {tab === "status" && (
              <div className="flex flex-col gap-6">
                {!view || !valid ? (
                  <p className="glass p-6 text-sm text-muted">Upload a valid file to see each invitation&apos;s timeline.</p>
                ) : (
                  <>
                    <section className="glass anim-rise overflow-hidden">
                      <h2 className="flex items-center gap-2 px-6 pt-6 text-lg font-bold text-fg">Timelines {sim && <SimTag />}</h2>
                      <p className="px-6 text-sm text-muted">Every reply, decision (with its reason) and email, in order.</p>
                      <ul className="mt-3 divide-y divide-line border-t border-line">
                        {view.statuses.map((s) => (
                          <StatusItem
                            key={s.invite_id}
                            s={s}
                            sim={sim}
                            timeline={view.timeline[s.invite_id] ?? []}
                            busy={!!busy[`remind-${s.invite_id}`]}
                            onRemind={() => remindNow(s.invite_id)}
                          />
                        ))}
                      </ul>
                    </section>

                    {(view.unmatched?.length ?? 0) > 0 && (
                      <section className="glass anim-rise p-6 ring-1 ring-amber/30" data-testid="unmatched">
                        <h2 className="text-lg font-bold text-amber">Unmatched ({view.unmatched!.length})</h2>
                        <p className="text-sm text-muted">These arrived in a creator conversation but not from the creator, so the app did not act on them. Handle them yourself.</p>
                        <ul className="mt-3 space-y-2">
                          {view.unmatched!.map((u) => (
                            <li key={u.gmail_message_id} className="rounded-xl bg-amber/10 px-3 py-2 text-sm text-fg ring-1 ring-amber/30">
                              <span className="font-mono text-xs">{u.invite_id}</span> · <b className="break-all">{u.from}</b> · {fmtTime(u.seen_at)}
                              {u.snippet && <p className="mt-1 italic text-muted">&quot;{u.snippet}&quot;</p>}
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}

                    {!sim && (
                      <section className="glass anim-rise p-6">
                        <h2 className="text-lg font-bold text-fg">Waits</h2>
                        <Waits view={view} onSaved={(m, ok) => setNotice({ tone: ok ? "ok" : "error", text: m })} />
                      </section>
                    )}

                    {!sim && view.automation?.mode === "live" && (
                      <p id="reply-tester" className="glass px-6 py-4 text-sm text-muted">
                        The Reply tester is off in live mode: real creators&apos; email replies are read automatically.
                      </p>
                    )}
                    {(sim || view.automation?.mode !== "live") && (
                      <ReplyTester key={view.batch.id} view={view} onDone={(v) => setView(v)} onMessage={(tone, text) => setNotice({ tone, text })} />
                    )}
                  </>
                )}
              </div>
            )}

            {tab === "emails" && (
              <section id="emails">
                {!view || !valid ? (
                  <p className="glass p-6 text-sm text-muted">No emails yet.</p>
                ) : (
                  <>
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="flex items-center gap-2 text-lg font-bold text-fg">Emails {sim && <SimTag />}</h2>
                        <p className="text-sm text-muted">
                          {sim
                            ? "SIMULATED: these emails were never delivered."
                            : "Emails are sent automatically through Gmail. In test mode only allowlisted addresses get them; the rest are held."}
                        </p>
                      </div>
                      {!sim && (
                        <button onClick={sendAllNow} disabled={sendingAll || sendable.length === 0} className={BTN_SECONDARY}>
                          {sendingAll && <Spinner />}
                          {sendingAll ? "Sending…" : `Send all (${sendable.length})`}
                        </button>
                      )}
                    </div>
                    <div className="space-y-3">
                      {orderedDrafts.map((d, i) => (
                        <DraftCard key={d.id} d={d} sim={sim} busy={!!busy[d.id] || sendingAll} onSend={send} onSave={save} i={i} />
                      ))}
                    </div>
                  </>
                )}
              </section>
            )}

            {tab === "summary" && (
              <section>
                {view?.summary ? (
                  <div className={`glass overflow-hidden ${celebrate ? "glow-burst" : ""}`} data-testid="summary">
                    <p className="flex flex-wrap items-center gap-2 px-5 pt-4 text-sm font-semibold text-mint">
                      All invitations are settled. Summary for the manager: {sim && <SimTag />}
                    </p>
                    <DraftCard d={view.summary} sim={sim} busy={!!busy[view.summary.id]} onSend={send} onSave={save} flat />
                  </div>
                ) : (
                  <p className="glass p-6 text-sm text-muted">
                    {view && valid ? `The summary email is sent automatically once every invitation is settled (${total - settled} still open).` : "No summary yet."}
                  </p>
                )}
              </section>
            )}

            {tab === "gmail" && (
              <div className="grid gap-6 md:grid-cols-2">
                <GmailCard onMessage={(tone, text) => setNotice({ tone, text })} />
                <SendingCard
                  onMessage={(tone, text) => setNotice({ tone, text })}
                  onChanged={() => view && loadView(view.batch.id, true)}
                  refreshKey={checkTick}
                  onCheck={() => runCheckNow(true)}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Uploaded → Offers sent → Replies in → All settled → Summary sent, from real data only. */
function StepTracker({ view, settled, total }: { view: View; settled: number; total: number }) {
  type S = "done" | "progress" | "todo";
  const offers = view.drafts.filter((d) => d.kind === "offer");
  const offersSent = offers.filter((d) => d.state === "Sent").length;
  const held = offers.filter((d) => d.state === "Held").length;
  const repliedOrSettled = view.statuses.filter((s) => s.status !== "AWAITING_REPLY" || (view.timeline[s.invite_id] ?? []).some((t) => t.type === "reply")).length;
  const summary = view.summary;
  const steps: { label: string; state: S; detail: string }[] = [
    { label: "Uploaded", state: "done", detail: `${total} invitation(s)` },
    {
      label: "Offers sent",
      state: offers.length && offersSent === offers.length ? "done" : offersSent > 0 || offers.length > 0 ? "progress" : "todo",
      detail: `${offersSent} of ${offers.length}${held ? `, ${held} held` : ""}`,
    },
    { label: "Replies in", state: total && repliedOrSettled === total ? "done" : repliedOrSettled > 0 ? "progress" : "todo", detail: `${repliedOrSettled} of ${total}` },
    { label: "All settled", state: total && settled === total ? "done" : settled > 0 ? "progress" : "todo", detail: `${settled} of ${total}` },
    {
      label: "Summary sent",
      state: summary?.state === "Sent" || (view.simulated && summary) ? "done" : summary ? "progress" : "todo",
      detail: summary ? (view.simulated ? "SIMULATED, not delivered" : summary.state === "Sent" ? "sent" : summary.state.toLowerCase()) : "not yet",
    },
  ];
  const word = { done: "Done", progress: "In progress", todo: "Not yet" } as const;
  return (
    <section className="glass anim-rise p-5" aria-label="Progress">
      <ol className="grid grid-cols-1 gap-4 sm:grid-cols-5 sm:gap-2">
        {steps.map((s, i) => (
          <li key={s.label} className="relative flex items-center gap-3 sm:flex-col sm:text-center">
            {i > 0 && <span className={`absolute -top-3 left-4 h-3 w-0.5 sm:-left-1/2 sm:top-4 sm:h-0.5 sm:w-full ${s.state === "todo" ? "bg-white/10" : "bg-mint/60"}`} aria-hidden="true" />}
            <span
              className={`relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold ring-2 ${
                s.state === "done" ? "bg-mint text-on-mint ring-mint" : s.state === "progress" ? "step-pulse bg-bg text-mint ring-mint" : "bg-bg text-muted ring-white/15"
              }`}
              aria-hidden="true"
            >
              {s.state === "done" ? "✓" : i + 1}
            </span>
            <span>
              <span className="block text-sm font-semibold text-fg">{s.label}</span>
              <span className={`block text-xs ${s.state === "done" ? "text-mint" : s.state === "progress" ? "text-sky" : "text-muted"}`}>
                {word[s.state]} · {s.detail}
              </span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Status board row: real stage of this invitation (offer sent → replied → settled). */
function BoardRow({ s, sim, view, i }: { s: StatusRow; sim: boolean; view: View; i: number }) {
  const m = STATUS_META[s.status];
  const offerSent = view.drafts.some((d) => d.invite_id === s.invite_id && d.kind === "offer" && d.state === "Sent");
  const replied = (view.timeline[s.invite_id] ?? []).some((t) => t.type === "reply");
  const isSettled = s.status !== "AWAITING_REPLY";
  const stage = isSettled ? 3 : replied ? 2 : offerSent ? 1 : 0;
  const stageLabel = ["Offer not sent yet", "Offer sent", "Replied", "Settled"][stage];
  return (
    <li className="anim-rise px-6 py-4" style={delay(i)} data-testid="status-row" data-invite={s.invite_id}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="w-16 font-mono text-xs text-muted">{s.invite_id}</span>
        <div className="min-w-[9rem] flex-1">
          <div className="flex items-center gap-2 font-semibold text-fg">
            {s.creator_name} {sim && <SimTag />}
          </div>
          <div className="text-xs text-muted">{s.campaign}</div>
        </div>
        <span className={`badge rounded-full px-2.5 py-1 text-xs font-bold ring-1 ${m?.badge ?? ""}`}>{s.status}</span>
        <span className="w-24 text-right text-sm font-semibold tabular-nums text-fg">{fmtFee(s.agreed_fee)}</span>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/5" role="progressbar" aria-valuemin={0} aria-valuemax={3} aria-valuenow={stage} aria-label={`${s.invite_id} stage`}>
          <div className={`anim-bar-x h-full rounded-full ${isSettled ? (m?.bar ?? "bg-mint") : "bg-mint"}`} style={{ width: `${(stage / 3) * 100}%` }} />
        </div>
        <span className="w-32 text-right text-xs text-muted">{stageLabel}</span>
      </div>
      <p className="mt-2 text-sm text-fg/90">{s.status_text}</p>
      {s.delivery_problem && <p className="mt-1 rounded-lg bg-coral/10 px-2 py-1 text-sm text-coral ring-1 ring-coral/30">⚠ {s.delivery_problem}</p>}
    </li>
  );
}

/** Confetti-style burst, once, when everything is settled and the summary is out. Overlay only; never blocks clicks. */
function Celebration() {
  const colours = ["var(--mint)", "var(--sky)", "var(--coral)", "var(--amber)", "var(--violet)"];
  return (
    <div className="confetti" aria-hidden="true">
      {Array.from({ length: 28 }, (_, i) => (
        <i
          key={i}
          style={
            {
              left: `${(i * 37) % 100}%`,
              background: colours[i % colours.length],
              animationDelay: `${(i % 7) * 90}ms`,
              "--dx": `${((i % 5) - 2) * 40}px`,
              "--rot": `${360 + (i % 4) * 180}deg`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}

type GmailStatus = {
  ok: boolean;
  message?: string;
  configured?: boolean;
  connected?: boolean;
  email?: string;
  connected_at?: string;
  last_ok_at?: string | null;
  last_error?: string | null;
  live_check?: { ok: boolean; message: string } | null;
};

/** Gmail connection. The admin key is typed each time and never stored in the browser. */
function GmailCard({ onMessage }: { onMessage: (tone: "ok" | "error", text: string) => void }) {
  const [status, setStatus] = useState<GmailStatus | null>(null);
  const [adminKey, setAdminKey] = useState("");
  const [working, setWorking] = useState<"" | "connect" | "check">("");

  const load = useCallback(async (check = false) => {
    const r = await call<GmailStatus>(`/api/google/status${check ? "?check=1" : ""}`);
    setStatus(r);
    return r;
  }, []);

  useEffect(() => {
    // Back from Google: show the result once, then clean the address bar.
    const p = new URLSearchParams(window.location.search);
    const g = p.get("gmail");
    if (g === "connected") onMessage("ok", `Gmail connected as ${p.get("email") ?? "your account"}.`);
    if (g === "error") onMessage("error", `Gmail was not connected: ${p.get("reason") ?? "unknown reason"}`);
    if (g) window.history.replaceState(null, "", window.location.pathname);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  async function connect() {
    setWorking("connect");
    const r = await call<{ url?: string }>("/api/google/connect", jsonInit("POST", { adminKey }));
    if (r.ok && r.url) {
      window.location.href = r.url; // go to Google's consent screen
      return;
    }
    setWorking("");
    onMessage("error", r.message ?? "Could not start the Gmail connection.");
  }

  async function check() {
    setWorking("check");
    const r = await load(true);
    setWorking("");
    if (r.live_check) onMessage(r.live_check.ok ? "ok" : "error", r.live_check.message);
    else if (!r.ok) onMessage("error", r.message ?? "Could not check Gmail.");
  }

  const connected = !!status?.connected;
  return (
    <section className="glass anim-rise p-5" data-testid="gmail-card">
      <h2 className="text-base font-bold text-fg">Gmail</h2>
      {!status ? (
        <p className="mt-1 text-sm text-muted">
          <Spinner /> Checking…
        </p>
      ) : connected ? (
        <div className="mt-1 space-y-1 text-sm">
          <p className="text-mint">
            Connected as <b className="break-all">{status.email}</b>
          </p>
          <p className="text-xs text-muted">Connected {fmtTime(status.connected_at!)}</p>
          {status.last_error && <p className="rounded-lg bg-coral/10 px-2 py-1 text-coral ring-1 ring-coral/30">{status.last_error}</p>}
        </div>
      ) : (
        <p className="mt-1 text-sm text-muted">
          {status.ok ? "Not connected yet." : status.message}
          {status.ok && status.configured === false && " The server is missing Google settings (see README)."}
        </p>
      )}
      <div className="mt-3 flex flex-col gap-2">
        <input type="password" value={adminKey} onChange={(e) => setAdminKey(e.target.value)} placeholder="Admin key" aria-label="Admin key" autoComplete="off" className={INPUT} />
        <div className="flex flex-wrap gap-2">
          <button onClick={connect} disabled={!adminKey || !!working} className={`${BTN_PRIMARY} flex-1`}>
            {working === "connect" && <Spinner />}
            {connected ? "Reconnect Gmail" : "Connect Gmail"}
          </button>
          {connected && (
            <button onClick={check} disabled={!!working} className={BTN_SECONDARY}>
              {working === "check" && <Spinner />}
              Test connection
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

type SendingState = {
  ok: boolean;
  message?: string;
  mode?: "test" | "live";
  allowlist_count?: number;
  paused?: boolean;
  last_check_at?: string | null;
  last_check_error?: string | null;
};

/** Test mode / live, the "Pause all sending" switch (no key; a pause asks to confirm), last check and Check now. */
function SendingCard({
  onMessage,
  onChanged,
  refreshKey,
  onCheck,
}: {
  onMessage: (tone: "ok" | "error", text: string) => void;
  onChanged: () => void;
  refreshKey: number;
  onCheck: () => Promise<void>;
}) {
  const [st, setSt] = useState<SendingState | null>(null);
  const [working, setWorking] = useState(false);
  const [checking, setChecking] = useState(false);
  const load = useCallback(async () => setSt(await call<SendingState>("/api/sending")), []);
  useEffect(() => {
    load();
  }, [load, refreshKey]);

  async function toggle() {
    if (!st) return;
    if (!st.paused && !window.confirm("Pause ALL sending? No email goes out until someone clicks Resume sending.")) return;
    setWorking(true);
    const r = await call<SendingState>("/api/sending", jsonInit("POST", { paused: !st.paused }));
    setWorking(false);
    onMessage(r.ok ? "ok" : "error", r.message ?? (r.ok ? "Done." : "Could not change sending."));
    if (r.ok) {
      setSt(r);
      onChanged();
    }
  }

  return (
    <section className="glass anim-rise p-5" data-testid="sending-card" style={delay(1)}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-bold text-fg">Sending</h2>
        {st?.mode && (
          <span className={`rounded-md px-2 py-0.5 text-xs font-bold ring-1 ${st.mode === "live" ? "bg-coral/15 text-coral ring-coral/40" : "bg-amber/15 text-amber ring-amber/40"}`} data-testid="send-mode">
            {st.mode === "live" ? "LIVE" : "TEST MODE"}
          </span>
        )}
      </div>
      {!st ? (
        <p className="mt-1 text-sm text-muted">
          <Spinner /> Checking…
        </p>
      ) : (
        <div className="mt-1 space-y-1 text-sm text-muted">
          <p>
            {st.mode === "live"
              ? "Emails go to the real addresses in the sheet."
              : `Only ${st.allowlist_count ?? 0} allowlisted address(es) get real email; everything else is held.`}
          </p>
          <p className={st.paused ? "font-semibold text-coral" : "text-mint"} data-testid="paused-state">
            {st.paused ? "All sending is PAUSED." : "Sending is on (automatic)."}
          </p>
          <p className="text-xs" data-testid="last-check">
            Last check: {st.last_check_at ? ago(st.last_check_at) : "never"}
          </p>
          {st.last_check_error && <p className="rounded-lg bg-coral/10 px-2 py-1 text-xs text-coral ring-1 ring-coral/30">{st.last_check_error}</p>}
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button onClick={toggle} disabled={working || !st?.ok} className={`${st?.paused ? BTN_PRIMARY : `${BTN_SECONDARY} border-coral/50 text-coral`} flex-1`}>
          {working && <Spinner />}
          {st?.paused ? "Resume sending" : "Pause all sending"}
        </button>
      </div>
      <button
        onClick={async () => {
          setChecking(true);
          await onCheck();
          setChecking(false);
        }}
        disabled={checking}
        className={`${BTN_SECONDARY} mt-2 w-full`}
      >
        {checking && <Spinner />}
        {checking ? "Checking…" : "Check now"}
      </button>
    </section>
  );
}

function StatusChart({ counts, total, sim }: { counts: Record<string, number>; total: number; sim: boolean }) {
  const max = Math.max(1, ...STATUS_ORDER.map((s) => counts[s] ?? 0));
  const summary = STATUS_ORDER.map((s) => `${STATUS_META[s].label} ${counts[s] ?? 0}`).join(", ");
  return (
    <section className="glass anim-rise p-6" style={delay(2)}>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-bold text-fg">Invitations by status {sim && <SimTag />}</h2>
        <span className="text-sm text-muted">{total} total</span>
      </div>
      {total === 0 ? (
        <p className="mt-6 text-sm text-muted">No data yet.</p>
      ) : (
        <>
          <div className="mt-5 flex h-40 items-end justify-between gap-3" role="img" aria-label={`Invitations by status: ${summary}`}>
            {STATUS_ORDER.map((s) => {
              const n = counts[s] ?? 0;
              const m = STATUS_META[s];
              return (
                <div key={s} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
                  <span className={`text-xs font-bold tabular-nums ${m.text}`}>{n}</span>
                  <div className="relative flex w-full max-w-10 flex-1 items-end overflow-hidden rounded-full bg-white/5">
                    <div className={`anim-bar-y w-full rounded-full ${m.bar}`} style={{ height: `${(n / max) * 100}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mt-2 flex justify-between gap-3">
            {STATUS_ORDER.map((s) => (
              <span key={s} className="flex-1 text-center text-[11px] leading-tight text-muted">
                {STATUS_META[s].label}
              </span>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function StatusItem({
  s,
  sim,
  timeline,
  busy,
  onRemind,
}: {
  s: StatusRow;
  sim: boolean;
  timeline: TimelineEntry[];
  busy: boolean;
  onRemind: () => void;
}) {
  const [open, setOpen] = useState(false);
  const m = STATUS_META[s.status];
  return (
    <li className="px-6 py-4" data-testid="status-detail-row" data-invite={s.invite_id}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="w-16 font-mono text-xs text-muted">{s.invite_id}</span>
        <div className="min-w-[9rem] flex-1 font-semibold text-fg">
          {s.creator_name} {sim && <SimTag />}
        </div>
        <span className={`badge rounded-full px-2.5 py-1 text-xs font-bold ring-1 ${m?.badge ?? ""}`}>{s.status}</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <button onClick={() => setOpen((o) => !o)} className="btn rounded-lg px-2.5 py-1 text-xs font-semibold text-mint hover:bg-mint/10" aria-expanded={open}>
          {open ? "Hide timeline" : `Timeline (${timeline.length})`}
        </button>
        {!sim && s.status === "AWAITING_REPLY" && (
          <button onClick={onRemind} disabled={busy} className="btn rounded-lg px-2.5 py-1 text-xs font-semibold text-muted hover:text-fg disabled:opacity-50">
            {busy && <Spinner />}
            {busy ? "Checking…" : "Send reminder now"}
          </button>
        )}
      </div>
      {open && (
        <ol className="mt-3 space-y-2 border-l-2 border-mint/40 pl-4" data-testid="timeline">
          {timeline.length === 0 && <li className="text-sm text-muted">Nothing yet.</li>}
          {timeline.map((t, i) => (
            <li key={i} className="anim-rise text-sm" style={delay(i)}>
              <span className="mr-2 text-xs text-muted">{fmtTime(t.at)}</span>
              <span className={t.type === "reply" ? "italic text-sky" : "text-fg"}>{t.text}</span>
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

function minutesToField(m: number): { value: string; unit: "minutes" | "hours" } {
  return m >= 60 && m % 60 === 0 ? { value: String(m / 60), unit: "hours" } : { value: String(m), unit: "minutes" };
}

/** The two adjustable waits, typed in minutes or hours. */
function Waits({ view, onSaved }: { view: View; onSaved: (msg: string, ok: boolean) => void }) {
  const [rem, setRem] = useState(minutesToField(view.batch.reminder_wait_minutes));
  const [nor, setNor] = useState(minutesToField(view.batch.no_reply_wait_minutes ?? 60));
  const [saving, setSaving] = useState(false);
  useEffect(() => setRem(minutesToField(view.batch.reminder_wait_minutes)), [view.batch.reminder_wait_minutes]);
  useEffect(() => setNor(minutesToField(view.batch.no_reply_wait_minutes ?? 60)), [view.batch.no_reply_wait_minutes]);
  const toMinutes = (f: { value: string; unit: string }) => Math.round(Number(f.value) * (f.unit === "hours" ? 60 : 1));
  const field = (label: string, f: { value: string; unit: "minutes" | "hours" }, set: (f: { value: string; unit: "minutes" | "hours" }) => void, id: string) => (
    <label htmlFor={id} className="flex flex-wrap items-center gap-2">
      <span className="min-w-[12rem]">{label}</span>
      <input id={id} type="number" min={0} step="any" value={f.value} onChange={(e) => set({ ...f, value: e.target.value })} className={`${INPUT} w-20 py-1`} />
      <select value={f.unit} onChange={(e) => set({ ...f, unit: e.target.value as "minutes" | "hours" })} className={`${INPUT} py-1`} aria-label={`${label} unit`}>
        <option value="minutes">minutes</option>
        <option value="hours">hours</option>
      </select>
    </label>
  );
  return (
    <form
      className="mt-3 space-y-2 text-sm text-muted"
      onSubmit={async (e) => {
        e.preventDefault();
        setSaving(true);
        const r = await call(`/api/batches/${view.batch.id}`, jsonInit("PATCH", { reminder_wait_minutes: toMinutes(rem), no_reply_wait_minutes: toMinutes(nor) }));
        setSaving(false);
        onSaved(r.message ?? (r.ok ? "Saved." : "Could not save."), r.ok);
      }}
    >
      {field("Reminder after no reply for", rem, setRem, "wait")}
      {field("Then no response after another", nor, setNor, "noreply")}
      <p className="text-xs">Counted from when our last email was actually sent. Checks run about every 5 minutes, so each wait can end up to 5 minutes late.</p>
      <button disabled={saving} className={`${BTN_SECONDARY} px-3 py-1`}>
        {saving && <Spinner />}
        {saving ? "Saving…" : "Save"}
      </button>
    </form>
  );
}

function Results({ view, onCopied }: { view: View; onCopied: (msg: string) => void }) {
  if (!view.results.ready || !view.results.text) return null;
  const text = view.results.text;
  const name = `${view.simulated ? "SIMULATED-" : ""}creator-outreach-summary.txt`;
  const summaryState = view.summary?.state;
  return (
    <div className="glass anim-rise p-6 ring-1 ring-mint/30" data-testid="results">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-bold text-fg">
          Summary {view.simulated && <SimTag />}
          {summaryState && (
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ring-1 ${STATE_STYLE[summaryState]}`}>{view.simulated ? "SIMULATED" : `Email ${summaryState}`}</span>
          )}
        </h2>
        <div className="flex gap-2">
          <button
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(text);
                onCopied("Results copied.");
              } catch {
                onCopied("Copy isn't allowed in this browser; use Download instead.");
              }
            }}
            className={`${BTN_SECONDARY} px-3 py-1.5`}
          >
            Copy
          </button>
          <button
            onClick={() => {
              const url = URL.createObjectURL(new Blob([text + "\n"], { type: "text/plain" }));
              const a = document.createElement("a");
              a.href = url;
              a.download = name;
              a.click();
              URL.revokeObjectURL(url);
            }}
            className={`${BTN_PRIMARY} px-3 py-1.5`}
          >
            Download .txt
          </button>
        </div>
      </div>
      <pre className="mt-3 overflow-x-auto rounded-xl bg-bg/70 p-3 font-mono text-sm leading-relaxed text-mint ring-1 ring-line" data-testid="results-text">
        {text}
      </pre>
    </div>
  );
}

function ReplyTester({ view, onDone, onMessage }: { view: View; onDone: (v: View) => void; onMessage: (tone: "ok" | "error", text: string) => void }) {
  const open = view.statuses.filter((s) => s.status === "AWAITING_REPLY");
  const [inviteId, setInviteId] = useState(open[0]?.invite_id ?? view.statuses[0]?.invite_id ?? "");
  const [text, setText] = useState("");
  const [working, setWorking] = useState(false);
  const [outcome, setOutcome] = useState<ReplyOutcome | null>(null);

  async function run(fn: () => Promise<{ ok: boolean; view?: View } & Record<string, unknown>>) {
    setWorking(true);
    const before = new Set(view.drafts.map((d) => d.id));
    const r = await fn();
    setWorking(false);
    const v = r.view;
    if (v?.batch) onDone(v);
    setOutcome({
      ok: r.ok,
      status: r.status as string | undefined,
      reason: r.reason as string | undefined,
      message: r.message as string | undefined,
      retryable: r.retryable as boolean | undefined,
      replyId: r.replyId as string | undefined,
      newDrafts: v?.drafts.filter((d) => !before.has(d.id)) ?? [],
    });
    if (r.ok) setText("");
    onMessage(r.ok ? "ok" : "error", r.ok ? `Reply processed: ${r.status}` : ((r.message as string) ?? "Could not process the reply."));
  }

  return (
    <section id="reply-tester" className="glass anim-rise p-6" data-testid="reply-tester">
      <h2 className="text-lg font-bold text-fg">Reply tester</h2>
      <p className="text-sm text-muted">Paste a creator&apos;s reply. OpenAI only labels it; the fee rules in code decide what happens.</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-[12rem_1fr]">
        <select value={inviteId} onChange={(e) => setInviteId(e.target.value)} className={INPUT} aria-label="Invitation">
          {view.statuses.map((s) => (
            <option key={s.invite_id} value={s.invite_id}>
              {s.invite_id} · {s.creator_name} ({s.status === "AWAITING_REPLY" ? "open" : s.status})
            </option>
          ))}
        </select>
        <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. I'd do it for 12k" aria-label="Creator reply" className={`${INPUT} h-24 p-3`} />
      </div>
      <button
        disabled={working || !text.trim() || !inviteId}
        onClick={() => run(() => call("/api/replies", jsonInit("POST", { batchId: view.batch.id, inviteId, body: text })))}
        className={`${BTN_PRIMARY} mt-3`}
      >
        {working && <Spinner />}
        {working ? "Reading reply…" : "Process reply"}
      </button>

      {outcome && (
        <div className={`mt-4 rounded-2xl p-4 text-sm ring-1 ${outcome.ok ? "bg-mint/10 ring-mint/30" : "bg-coral/10 ring-coral/30"}`} data-testid="reply-outcome">
          {outcome.ok ? (
            <>
              <p>
                <b>Decision:</b> {outcome.status}
              </p>
              <p className="mt-1">
                <b>Why:</b> {outcome.reason}
              </p>
              <p className="mt-2 font-semibold">{outcome.newDrafts.length ? "New email(s):" : "No new email."}</p>
              {outcome.newDrafts.map((d) => (
                <div key={d.id} className="mt-2 rounded-xl bg-bg/60 p-3 ring-1 ring-line">
                  <div className="text-xs text-muted">
                    {KIND_LABEL[d.kind] ?? d.kind} · To {d.to}
                  </div>
                  <div className="font-semibold">{d.subject}</div>
                  <pre className="mt-1 whitespace-pre-wrap font-sans text-fg/90">{d.body}</pre>
                </div>
              ))}
            </>
          ) : (
            <>
              <p className="text-coral">{outcome.message}</p>
              {outcome.retryable && outcome.replyId && <p className="mt-1 text-muted">The invitation was not changed. Nothing was guessed.</p>}
            </>
          )}
        </div>
      )}

      {view.failed_replies.length > 0 && (
        <div className="mt-4 space-y-2">
          <p className="text-sm font-semibold text-fg">Replies waiting for a retry:</p>
          {view.failed_replies.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-3 rounded-xl bg-amber/10 px-3 py-2 text-sm ring-1 ring-amber/30">
              <span className="font-mono text-xs">{r.invite_id}</span>
              <span className="flex-1 italic">&quot;{r.body}&quot;</span>
              <span className="text-xs text-amber">{r.error}</span>
              <button
                disabled={working}
                onClick={() => run(() => call(`/api/replies/${r.id}/retry`, { method: "POST" }))}
                className="btn rounded-lg px-2 py-1 text-xs ring-1 ring-amber/40 hover:bg-amber/10 disabled:opacity-50"
              >
                Retry
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function DraftCard({
  d,
  sim,
  busy,
  onSend,
  onSave,
  flat = false,
  i = 0,
}: {
  d: Draft;
  sim: boolean;
  busy: boolean;
  onSend: (d: Draft) => Promise<unknown>;
  onSave: (d: Draft, body: string) => Promise<{ ok: boolean }>;
  flat?: boolean;
  i?: number;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(d.body);
  useEffect(() => setText(d.body), [d.body]);
  const sent = d.state === "Sent";
  const isEscalation = d.kind === "escalation";

  return (
    <article
      className={flat ? "p-5" : `glass anim-rise p-5 ${isEscalation ? "ring-1 ring-coral/40" : ""}`}
      style={flat ? undefined : delay(i)}
      data-testid="draft"
      data-kind={d.kind}
      data-state={d.state}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {sim && <SimTag />}
        <span className={`badge rounded-full px-2.5 py-1 font-bold ring-1 ${STATE_STYLE[d.state]}`}>{d.state}</span>
        <span className={`rounded-full px-2.5 py-1 ${isEscalation ? "bg-coral/15 text-coral" : "bg-white/5 text-muted"}`}>{KIND_LABEL[d.kind] ?? d.kind}</span>
        {d.invite_id && <span className="font-mono text-muted">{d.invite_id}</span>}
        {d.edited && !sent && <span className="text-muted">edited</span>}
      </div>
      <dl className="mt-3 grid grid-cols-[4.5rem_1fr] gap-y-1 text-sm">
        <dt className="text-muted">To</dt>
        <dd className="break-all font-semibold text-fg">{d.to}</dd>
        <dt className="text-muted">Subject</dt>
        <dd className="break-words font-semibold text-fg">{d.subject}</dd>
      </dl>
      {editing ? (
        <textarea className={`${INPUT} mt-3 h-48 w-full p-3 font-mono`} value={text} onChange={(e) => setText(e.target.value)} aria-label="Email text" />
      ) : (
        <pre className="mt-3 whitespace-pre-wrap break-words rounded-xl bg-bg/60 p-3 font-sans text-sm text-fg/90 ring-1 ring-line">{d.body}</pre>
      )}

      {sent && d.delivery_note && <p className={`mt-3 text-sm font-semibold ${sim ? "text-violet" : "text-mint"}`}>✓ {d.delivery_note}</p>}
      {d.state === "Failed" && d.last_error && <p className="mt-3 text-sm text-coral">Send failed: {d.last_error} You can retry.</p>}
      {d.state === "Held" && <p className="mt-3 text-sm text-amber">Held: test mode is on and this address is not on TEST_ALLOWLIST, so it was not sent.</p>}
      {d.blocked_reason && <p className="mt-3 text-sm text-muted">{d.blocked_reason}</p>}

      {!sent && !d.blocked_reason && (
        <div className="mt-4 flex gap-2">
          {editing ? (
            <>
              <button
                disabled={busy}
                onClick={async () => {
                  const r = await onSave(d, text);
                  if (r.ok) setEditing(false);
                }}
                className={BTN_PRIMARY}
              >
                Save
              </button>
              <button onClick={() => (setEditing(false), setText(d.body))} className={BTN_SECONDARY}>
                Cancel
              </button>
            </>
          ) : (
            <>
              <button disabled={busy} onClick={() => onSend(d)} className={BTN_PRIMARY}>
                {busy && <Spinner />}
                {busy ? "Sending…" : d.state === "Failed" ? "Retry send" : "Send"}
              </button>
              <button disabled={busy} onClick={() => setEditing(true)} className={BTN_SECONDARY}>
                Edit
              </button>
            </>
          )}
        </div>
      )}
    </article>
  );
}
