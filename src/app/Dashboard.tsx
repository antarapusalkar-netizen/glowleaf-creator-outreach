"use client";
// The one-page dashboard. Layout: slim sidebar (jumps to sections) → banner with upload → status cards + chart →
// invitations list (+ timeline) → Reply tester → emails; right panel: SIMULATED demo, results and summary.
// Logic is unchanged from phase 6; this file only changes the look. Every network call is wrapped so the page never breaks.
import { useCallback, useEffect, useRef, useState } from "react";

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
  automation?: { mode: "test" | "live"; paused: boolean };
  unmatched?: { gmail_message_id: string; invite_id: string; from: string; subject: string | null; snippet: string | null; seen_at: string }[];
};
type BatchItem = { id: string; file_name: string; uploaded_at: string; mode: string; valid: boolean };
type Notice = { tone: "ok" | "error" | "info"; text: string } | null;
type ReplyOutcome = { ok: boolean; status?: string; reason?: string; message?: string; retryable?: boolean; replyId?: string; newDrafts: Draft[] };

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

// One colour per status, used by the pills, the status cards and the chart.
const STATUS_META: Record<string, { label: string; pill: string; bar: string; tint: string }> = {
  CONFIRMED: { label: "Confirmed", pill: "bg-lav-100 text-lav-800", bar: "bg-lav-600", tint: "bg-lav-100" },
  DECLINED: { label: "Declined", pill: "bg-stone-200 text-stone-700", bar: "bg-stone-400", tint: "bg-stone-100" },
  NO_RESPONSE: { label: "No response", pill: "bg-orange-100 text-orange-800", bar: "bg-orange-400", tint: "bg-orange-50" },
  ESCALATED: { label: "Escalated", pill: "bg-rose-100 text-rose-800", bar: "bg-rose-400", tint: "bg-rose-50" },
  AWAITING_REPLY: { label: "Waiting", pill: "bg-sky-100 text-sky-800", bar: "bg-sky-400", tint: "bg-sky-50" },
};
const STATUS_ORDER = ["CONFIRMED", "DECLINED", "NO_RESPONSE", "ESCALATED", "AWAITING_REPLY"];

const STATE_STYLE: Record<Draft["state"], string> = {
  Draft: "bg-lav-50 text-lav-800 ring-lav-200",
  Sent: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  Failed: "bg-rose-50 text-rose-700 ring-rose-200",
  Held: "bg-amber-50 text-amber-800 ring-amber-200",
};

const BTN_PRIMARY = "btn inline-flex items-center justify-center gap-2 rounded-xl bg-lav-700 px-4 py-2 text-sm font-semibold text-white hover:bg-lav-800 disabled:opacity-50";
const BTN_SECONDARY = "btn inline-flex items-center justify-center gap-2 rounded-xl border border-lav-200 bg-white px-4 py-2 text-sm font-medium text-lav-800 hover:bg-lav-50 disabled:opacity-50";

const SimTag = () => <span className="rounded-md bg-violet-100 px-2 py-0.5 text-xs font-bold tracking-wide text-violet-800">SIMULATED</span>;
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
const delay = (i: number) => ({ animationDelay: `${Math.min(i, 8) * 50}ms` });

const NAV = [
  { href: "#overview", label: "Overview", icon: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" },
  { href: "#invitations", label: "Invitations", icon: "M4 6h16M4 12h16M4 18h10" },
  { href: "#results", label: "Results", icon: "M5 20V10M12 20V4M19 20v-7" },
  { href: "#reply-tester", label: "Reply tester", icon: "M4 5h16v11H8l-4 4z" },
  { href: "#emails", label: "Emails", icon: "M3 6h18v12H3zM3 7l9 6 9-6" },
];
const NavIcon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
const Logo = () => (
  <span className="flex items-center gap-2 text-lg font-extrabold tracking-tight text-lav-900">
    <span className="relative inline-block h-6 w-6 rounded-full rounded-tr-none bg-lav-600" aria-hidden="true">
      <span className="absolute inset-1.5 rounded-full rounded-tr-none bg-lav-200" />
    </span>
    Glowleaf
  </span>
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
  const working = uploading || simulating || sendingAll || loading || Object.values(busy).some(Boolean);
  const valid = !!view?.batch.valid;

  return (
    <div className="min-h-screen">
      {working && <div className="loading-strip" role="progressbar" aria-label="Working" />}

      {/* Sidebar: fixed on wide screens, a sticky top bar on phones. Links only scroll this page. */}
      <aside className="sticky top-0 z-40 border-b border-lav-100 bg-white/90 backdrop-blur lg:fixed lg:inset-y-0 lg:left-0 lg:w-56 lg:border-b-0 lg:border-r">
        <div className="flex items-center gap-4 px-4 py-3 lg:flex-col lg:items-stretch lg:gap-8 lg:px-5 lg:py-8">
          <Logo />
          <nav aria-label="Sections" className="-mx-1 flex flex-1 gap-1 overflow-x-auto lg:mx-0 lg:flex-col">
            {NAV.map((n) => (
              <a
                key={n.href}
                href={n.href}
                className="btn flex shrink-0 items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium text-stone-500 hover:bg-lav-50 hover:text-lav-800"
              >
                <NavIcon d={n.icon} />
                {n.label}
              </a>
            ))}
          </nav>
        </div>
      </aside>

      <div className="lg:pl-56">
        <div className="mx-auto max-w-[1280px] px-4 py-6 sm:px-6 lg:py-8">
          {/* Header */}
          <header className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-sm font-semibold text-lav-600">Glowleaf Skincare</p>
              <h1 className="text-2xl font-bold tracking-tight text-lav-900">Hi! Let&apos;s get every creator accounted for.</h1>
            </div>
            {batches.length > 0 && (
              <label className="flex flex-col text-xs font-medium text-stone-500">
                Upload
                <select
                  className="mt-1 max-w-full rounded-xl border border-lav-200 bg-white px-3 py-2 text-sm text-stone-800 shadow-sm sm:max-w-xs"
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
          </header>

          {notice && (
            <div
              role="status"
              className={`mb-6 rounded-2xl px-4 py-3 text-sm ${
                notice.tone === "ok" ? "bg-emerald-50 text-emerald-800" : notice.tone === "error" ? "bg-rose-50 text-rose-800" : "bg-violet-50 text-violet-800"
              }`}
            >
              {notice.text}
            </div>
          )}

          <div className="flex flex-col gap-6 xl:grid xl:grid-cols-[minmax(0,1fr)_20rem] xl:items-start">
            {/* Banner with upload */}
            <section id="overview" className="anim-rise relative overflow-hidden rounded-3xl bg-lav-100 p-6 sm:p-8 xl:col-start-1 xl:row-start-1">
              <BannerArt />
              <div className="relative max-w-xl xl:max-w-[60%]">
                <h2 className="text-3xl font-extrabold tracking-tight text-lav-900 sm:text-4xl">Creator outreach</h2>
                <p className="mt-2 text-lav-700">Upload the creator list. Offers go out automatically through Gmail, and creators&apos; replies are read and answered by the rules.</p>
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
                <button onClick={() => fileRef.current?.click()} disabled={uploading || simulating} className={`${BTN_PRIMARY} mt-5 px-6 py-3 text-base`}>
                  {uploading && <Spinner />}
                  {uploading ? "Checking your file…" : "Upload creator list (.xlsx)"}
                </button>
                <p className="mt-4 text-xs text-lav-800/80">
                  Two sheets: <b>Creators</b> (creator_id, name, email, niche, standard_fee, max_fee) and <b>Invitations</b> (invite_id, creator_id, campaign,
                  deliverables, post_deadline, manager_email).
                </p>
                <p className="mt-3 rounded-xl bg-white px-3 py-2 text-sm text-stone-600" data-testid="how-to">
                  <b className="text-stone-800">How to try this:</b> upload the Excel template (Creators + Invitations sheets) and every creator is emailed
                  automatically, or click <b>Run SIMULATED demo</b> to see a full run with sample replies (nothing is sent). Test mode only emails
                  allowlisted addresses and holds the rest; <b>Pause all sending</b> stops everything.
                </p>
              </div>
            </section>

            {/* Right panel: demo, results, summary */}
            <aside className="flex flex-col gap-6 xl:col-start-2 xl:row-span-2 xl:row-start-1" aria-label="Demo, results and summary">
              <GmailCard onMessage={(tone, text) => setNotice({ tone, text })} />
              <SendingCard
                onMessage={(tone, text) => setNotice({ tone, text })}
                onChanged={() => view && loadView(view.batch.id, true)}
                refreshKey={checkTick}
                onCheck={() => runCheckNow(true)}
              />
              <section className="anim-rise rounded-3xl bg-lav-200/70 p-5" style={delay(1)}>
                <h2 className="text-base font-bold text-lav-900">Try a full run</h2>
                <p className="mt-1 text-sm text-lav-800/80">Sample creators and sample replies, kept separate from real uploads. No email is delivered.</p>
                <button onClick={simulate} disabled={simulating || uploading} data-testid="simulate" className={`${BTN_SECONDARY} mt-4 w-full border-violet-300 text-violet-800`}>
                  {simulating && <Spinner />}
                  {simulating ? "Running SIMULATED demo…" : "Run SIMULATED demo"}
                </button>
              </section>

              {view && valid && (
                <section id="results" className="anim-rise flex flex-col gap-4 rounded-3xl bg-lav-200/70 p-4" style={delay(2)}>
                  <Results view={view} onCopied={(m) => setNotice({ tone: "ok", text: m })} />
                  {view.summary ? (
                    <div className="card overflow-hidden" data-testid="summary">
                      <p className="flex flex-wrap items-center gap-2 px-5 pt-4 text-sm font-semibold text-lav-800">
                        All invitations are settled. Summary ready for the manager: {sim && <SimTag />}
                      </p>
                      <DraftCard d={view.summary} sim={sim} busy={!!busy[view.summary.id]} onSend={send} onSave={save} flat />
                    </div>
                  ) : (
                    <p className="card px-5 py-4 text-sm text-stone-500">
                      The summary email is drafted automatically once every invitation is settled ({total - settled} still open).
                    </p>
                  )}
                </section>
              )}
            </aside>

            {/* Main column */}
            <div className="flex min-w-0 flex-col gap-6 xl:col-start-1 xl:row-start-2">
              {loading && !view && (
                <p className="text-center text-stone-500">
                  <Spinner /> Loading…
                </p>
              )}
              {!loading && !view && batches.length === 0 && <p className="text-center text-stone-400">No uploads yet.</p>}

              {view && (
                <>
                  {sim ? (
                    <div className="rounded-2xl border-2 border-violet-300 bg-violet-50 px-4 py-3 text-sm text-violet-900" data-testid="sim-banner">
                      <b>SIMULATED</b>: sample creators and sample replies, run through the same rules. Not real results; no email was delivered.
                    </div>
                  ) : (
                    <p className="text-sm text-stone-500">
                      Showing <b className="text-stone-700">{view.batch.file_name}</b>, uploaded {fmtTime(view.batch.uploaded_at)}
                    </p>
                  )}

                  {/* Validation errors */}
                  {!valid && (
                    <section className="card anim-rise border border-rose-200 p-6" data-testid="errors">
                      <h2 className="text-lg font-bold text-rose-800">This file can&apos;t be used yet. No emails were drafted.</h2>
                      <p className="mt-1 text-sm text-stone-500">Fix these in Excel and upload again:</p>
                      <ul className="mt-4 space-y-2">
                        {view.errors.map((e, i) => (
                          <li key={i} className="flex flex-col gap-1 rounded-xl bg-rose-50 px-3 py-2 text-sm sm:flex-row sm:gap-3">
                            <span className="shrink-0 font-semibold text-rose-800">
                              {e.sheet === "File" ? "File" : `${e.sheet} sheet`}
                              {e.row ? `, row ${e.row}` : ""}
                            </span>
                            <span className="text-stone-700">{e.problem}</span>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}

                  {valid && (
                    <>
                      {/* Status cards */}
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                        {STATUS_ORDER.map((s, i) => {
                          const m = STATUS_META[s];
                          const n = counts[s] ?? 0;
                          const pct = total ? Math.round((n / total) * 100) : 0;
                          return (
                            <div key={s} className="card anim-rise p-4" style={delay(i)}>
                              <span className="text-sm font-semibold text-stone-600">{m.label}</span>
                              <div className="mt-2 text-3xl font-extrabold tabular-nums text-lav-900">{n}</div>
                              <div className={`mt-3 h-2 overflow-hidden rounded-full ${m.tint}`}>
                                <div className={`anim-bar-x h-full rounded-full ${m.bar}`} style={{ width: `${pct}%` }} />
                              </div>
                              <div className="mt-1.5 text-xs text-stone-500">
                                {pct}% of {total}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {/* Chart + progress */}
                      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                        <StatusChart counts={counts} total={total} sim={sim} />
                        <section className="card anim-rise flex flex-col p-6" style={delay(2)}>
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <h2 className="flex items-center gap-2 text-lg font-bold text-lav-900">Progress {sim && <SimTag />}</h2>
                            <span className="text-sm text-stone-500">
                              {settled} of {total} settled
                            </span>
                          </div>
                          <div className="mt-4 h-3 overflow-hidden rounded-full bg-lav-100">
                            <div className="anim-bar-x h-full rounded-full bg-lav-600" style={{ width: `${total ? (settled / total) * 100 : 0}%` }} />
                          </div>
                          <p className="mt-3 text-sm text-stone-600">
                            {total - settled === 0 ? "Every invitation is settled." : `${total - settled} invitation(s) still waiting for a reply or a send.`}
                          </p>
                          {!sim && <Waits view={view} onSaved={(m, ok) => setNotice({ tone: ok ? "ok" : "error", text: m })} />}
                        </section>
                      </div>

                      {/* Invitations list with timeline */}
                      <section id="invitations" className="card anim-rise overflow-hidden" data-testid="status-board" style={delay(3)}>
                        <h2 className="flex items-center gap-2 px-6 pt-6 text-lg font-bold text-lav-900">Status board {sim && <SimTag />}</h2>
                        <p className="px-6 text-sm text-stone-500">One row per invitation. Open a timeline to see every reply, decision and email.</p>
                        <ul className="mt-3 divide-y divide-lav-100 border-t border-lav-100">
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

                      {/* Unmatched: messages in our conversations that were not from the creator (not acted on) */}
                      {(view.unmatched?.length ?? 0) > 0 && (
                        <section className="card anim-rise p-6" data-testid="unmatched">
                          <h2 className="text-lg font-bold text-lav-900">Unmatched ({view.unmatched!.length})</h2>
                          <p className="text-sm text-stone-500">These arrived in a creator conversation but not from the creator, so the app did not act on them. Handle them yourself.</p>
                          <ul className="mt-3 space-y-2">
                            {view.unmatched!.map((u) => (
                              <li key={u.gmail_message_id} className="rounded-xl bg-amber-50 px-3 py-2 text-sm">
                                <span className="font-mono text-xs">{u.invite_id}</span> · <b className="break-all">{u.from}</b> · {fmtTime(u.seen_at)}
                                {u.snippet && <p className="mt-1 italic text-stone-600">&quot;{u.snippet}&quot;</p>}
                              </li>
                            ))}
                          </ul>
                        </section>
                      )}

                      {/* Reply tester: test mode or SIMULATED uploads only (the server enforces this too) */}
                      {!sim && view.automation?.mode === "live" && (
                        <p id="reply-tester" className="card px-6 py-4 text-sm text-stone-500">
                          The Reply tester is off in live mode: real creators&apos; email replies are read automatically.
                        </p>
                      )}
                      {(sim || view.automation?.mode !== "live") && (
                        <ReplyTester
                          key={view.batch.id}
                          view={view}
                          onDone={(v) => setView(v)}
                          onMessage={(tone, text) => setNotice({ tone, text })}
                        />
                      )}

                      {/* Drafts */}
                      <section id="emails">
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <h2 className="flex items-center gap-2 text-lg font-bold text-lav-900">Emails {sim && <SimTag />}</h2>
                            <p className="text-sm text-stone-500">
                              {sim
                                ? "SIMULATED: these emails were never delivered."
                                : "Emails are sent automatically through Gmail. In test mode only allowlisted addresses get them; the rest are held."}
                            </p>
                          </div>
                          {!sim && (
                            <button onClick={sendAllNow} disabled={sendingAll || sendable.length === 0} className={`${BTN_PRIMARY} bg-lav-900 hover:bg-lav-800`}>
                              {sendingAll && <Spinner />}
                              {sendingAll ? "Sending…" : `Send all (${sendable.length})`}
                            </button>
                          )}
                        </div>
                        <div className="space-y-3">
                          {orderedDrafts.map((d) => (
                            <DraftCard key={d.id} d={d} sim={sim} busy={!!busy[d.id] || sendingAll} onSend={send} onSave={save} />
                          ))}
                        </div>
                      </section>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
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

/** Gmail connection (step 1). The admin key is typed each time and never stored in the browser. */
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
    <section className="anim-rise rounded-3xl bg-white p-5 shadow-sm ring-1 ring-lav-200" data-testid="gmail-card">
      <h2 className="text-base font-bold text-lav-900">Gmail</h2>
      {!status ? (
        <p className="mt-1 text-sm text-stone-500">
          <Spinner /> Checking…
        </p>
      ) : connected ? (
        <div className="mt-1 space-y-1 text-sm">
          <p className="text-emerald-700">
            Connected as <b className="break-all">{status.email}</b>
          </p>
          <p className="text-xs text-stone-500">Connected {fmtTime(status.connected_at!)}</p>
          {status.last_error && <p className="rounded-lg bg-rose-50 px-2 py-1 text-rose-800">{status.last_error}</p>}
        </div>
      ) : (
        <p className="mt-1 text-sm text-stone-500">
          {status.ok ? "Not connected yet." : status.message}
          {status.ok && status.configured === false && " The server is missing Google settings (see README)."}
        </p>
      )}
      <div className="mt-3 flex flex-col gap-2">
        <input
          type="password"
          value={adminKey}
          onChange={(e) => setAdminKey(e.target.value)}
          placeholder="Admin key"
          aria-label="Admin key"
          autoComplete="off"
          className="rounded-xl border border-lav-200 px-3 py-2 text-sm"
        />
        <div className="flex gap-2">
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

/** Test mode / live, and the "Pause all sending" switch (admin key needed). */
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
  const [adminKey, setAdminKey] = useState("");
  const [working, setWorking] = useState(false);
  const load = useCallback(async () => setSt(await call<SendingState>("/api/sending")), []);
  useEffect(() => {
    load();
  }, [load, refreshKey]);
  const [checking, setChecking] = useState(false);

  async function toggle() {
    if (!st) return;
    setWorking(true);
    const r = await call<SendingState>("/api/sending", jsonInit("POST", { adminKey, paused: !st.paused }));
    setWorking(false);
    onMessage(r.ok ? "ok" : "error", r.message ?? (r.ok ? "Done." : "Could not change sending."));
    if (r.ok) {
      setSt(r);
      onChanged();
    }
  }

  return (
    <section className="anim-rise rounded-3xl bg-white p-5 shadow-sm ring-1 ring-lav-200" data-testid="sending-card">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-bold text-lav-900">Sending</h2>
        {st?.mode && (
          <span className={`rounded-md px-2 py-0.5 text-xs font-bold ${st.mode === "live" ? "bg-rose-100 text-rose-800" : "bg-amber-100 text-amber-800"}`} data-testid="send-mode">
            {st.mode === "live" ? "LIVE" : "TEST MODE"}
          </span>
        )}
      </div>
      {!st ? (
        <p className="mt-1 text-sm text-stone-500">
          <Spinner /> Checking…
        </p>
      ) : (
        <div className="mt-1 space-y-1 text-sm text-stone-600">
          <p>
            {st.mode === "live"
              ? "Emails go to the real addresses in the sheet."
              : `Only ${st.allowlist_count ?? 0} allowlisted address(es) get real email; everything else is held.`}
          </p>
          <p className={st.paused ? "font-semibold text-rose-700" : "text-emerald-700"} data-testid="paused-state">
            {st.paused ? "All sending is PAUSED." : "Sending is on (automatic)."}
          </p>
          <p className="text-xs text-stone-500" data-testid="last-check">
            Last check: {st.last_check_at ? ago(st.last_check_at) : "never"}
          </p>
          {st.last_check_error && <p className="rounded-lg bg-rose-50 px-2 py-1 text-xs text-rose-800">{st.last_check_error}</p>}
        </div>
      )}
      <div className="mt-3 flex gap-2">
        <input
          type="password"
          value={adminKey}
          onChange={(e) => setAdminKey(e.target.value)}
          placeholder="Admin key"
          aria-label="Admin key for pausing"
          autoComplete="off"
          className="min-w-0 flex-1 rounded-xl border border-lav-200 px-3 py-2 text-sm"
        />
        <button onClick={toggle} disabled={!adminKey || working || !st?.ok} className={st?.paused ? BTN_PRIMARY : `${BTN_SECONDARY} border-rose-300 text-rose-700`}>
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

/** Simple shapes only: an envelope, a calendar-ish card and soft circles. Decorative. */
function BannerArt() {
  return (
    <svg viewBox="0 0 260 180" className="pointer-events-none absolute -right-6 bottom-0 hidden h-48 w-auto opacity-90 xl:block" aria-hidden="true">
      <circle cx="200" cy="60" r="56" className="fill-lav-200" />
      <circle cx="70" cy="150" r="34" className="fill-lav-200/70" />
      <rect x="120" y="70" width="110" height="78" rx="12" className="fill-white" />
      <path d="M120 82 L175 118 L230 82" fill="none" strokeWidth="6" strokeLinejoin="round" className="stroke-lav-400" />
      <rect x="60" y="40" width="70" height="80" rx="12" className="fill-lav-600" />
      <rect x="72" y="58" width="46" height="7" rx="3.5" className="fill-lav-200" />
      <rect x="72" y="74" width="34" height="7" rx="3.5" className="fill-lav-300" />
      <rect x="72" y="90" width="40" height="7" rx="3.5" className="fill-orange-300" />
      <circle cx="228" cy="150" r="12" className="fill-orange-300" />
    </svg>
  );
}

function StatusChart({ counts, total, sim }: { counts: Record<string, number>; total: number; sim: boolean }) {
  const max = Math.max(1, ...STATUS_ORDER.map((s) => counts[s] ?? 0));
  const summary = STATUS_ORDER.map((s) => `${STATUS_META[s].label} ${counts[s] ?? 0}`).join(", ");
  return (
    <section className="card anim-rise p-6" style={delay(1)}>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-bold text-lav-900">Invitations by status {sim && <SimTag />}</h2>
        <span className="text-sm text-stone-500">{total} total</span>
      </div>
      <div className="mt-5 flex h-44 items-end justify-between gap-3" role="img" aria-label={`Invitations by status: ${summary}`}>
        {STATUS_ORDER.map((s) => {
          const n = counts[s] ?? 0;
          const m = STATUS_META[s];
          return (
            <div key={s} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
              <span className="text-xs font-bold tabular-nums text-lav-900">{n}</span>
              <div className={`relative flex w-full max-w-10 flex-1 items-end overflow-hidden rounded-full ${m.tint}`}>
                <div className={`anim-bar-y w-full rounded-full ${m.bar}`} style={{ height: `${(n / max) * 100}%` }} />
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex justify-between gap-3">
        {STATUS_ORDER.map((s) => (
          <span key={s} className="flex-1 text-center text-[11px] leading-tight text-stone-500">
            {STATUS_META[s].label}
          </span>
        ))}
      </div>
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
    <li className="px-6 py-4 transition-colors hover:bg-lav-50/60" data-testid="status-row" data-invite={s.invite_id}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="w-16 font-mono text-xs text-stone-500">{s.invite_id}</span>
        <div className="min-w-[9rem] flex-1">
          <div className="flex items-center gap-2 font-semibold text-stone-800">
            {s.creator_name} {sim && <SimTag />}
          </div>
          <div className="text-xs text-stone-500">{s.campaign}</div>
        </div>
        <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${m?.pill ?? ""}`}>{s.status}</span>
        <span className="w-24 text-right text-sm font-semibold tabular-nums text-lav-900">{fmtFee(s.agreed_fee)}</span>
      </div>
      <p className="mt-2 text-sm text-stone-700">{s.status_text}</p>
      {s.delivery_problem && <p className="mt-1 rounded-lg bg-rose-50 px-2 py-1 text-sm text-rose-800">⚠ {s.delivery_problem}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <button onClick={() => setOpen((o) => !o)} className="btn rounded-lg px-2.5 py-1 text-xs font-semibold text-lav-700 hover:bg-lav-100" aria-expanded={open}>
          {open ? "Hide timeline" : `Timeline (${timeline.length})`}
        </button>
        {!sim && s.status === "AWAITING_REPLY" && (
          <button onClick={onRemind} disabled={busy} className="btn rounded-lg px-2.5 py-1 text-xs font-semibold text-stone-600 hover:bg-stone-100 disabled:opacity-50">
            {busy && <Spinner />}
            {busy ? "Checking…" : "Send reminder now"}
          </button>
        )}
      </div>
      {open && (
        <ol className="mt-3 space-y-2 border-l-2 border-lav-300 pl-4" data-testid="timeline">
          {timeline.length === 0 && <li className="text-sm text-stone-400">Nothing yet.</li>}
          {timeline.map((t, i) => (
            <li key={i} className="text-sm">
              <span className="mr-2 text-xs text-stone-400">{fmtTime(t.at)}</span>
              <span className={t.type === "reply" ? "italic text-stone-600" : "text-stone-800"}>{t.text}</span>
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
      <input id={id} type="number" min={0} step="any" value={f.value} onChange={(e) => set({ ...f, value: e.target.value })} className="w-20 rounded-lg border border-lav-200 px-2 py-1" />
      <select value={f.unit} onChange={(e) => set({ ...f, unit: e.target.value as "minutes" | "hours" })} className="rounded-lg border border-lav-200 bg-white px-2 py-1" aria-label={`${label} unit`}>
        <option value="minutes">minutes</option>
        <option value="hours">hours</option>
      </select>
    </label>
  );
  return (
    <form
      className="mt-auto space-y-2 border-t border-lav-100 pt-4 text-sm text-stone-600"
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
      <p className="text-xs text-stone-500">Counted from when our last email was actually sent. Checks run about every 5 minutes, so each wait can end up to 5 minutes late.</p>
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
  return (
    <div className="card p-5" data-testid="results">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-bold text-lav-900">Results {view.simulated && <SimTag />}</h2>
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
      <pre className="mt-3 overflow-x-auto rounded-xl bg-lav-50 p-3 font-mono text-xs leading-relaxed text-lav-900" data-testid="results-text">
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
    <section id="reply-tester" className="card anim-rise p-6" data-testid="reply-tester">
      <h2 className="text-lg font-bold text-lav-900">Reply tester</h2>
      <p className="text-sm text-stone-500">Paste a creator&apos;s reply. OpenAI only labels it; the fee rules in code decide what happens.</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-[12rem_1fr]">
        <select value={inviteId} onChange={(e) => setInviteId(e.target.value)} className="rounded-xl border border-lav-200 bg-white px-3 py-2 text-sm" aria-label="Invitation">
          {view.statuses.map((s) => (
            <option key={s.invite_id} value={s.invite_id}>
              {s.invite_id} · {s.creator_name} ({s.status === "AWAITING_REPLY" ? "open" : s.status})
            </option>
          ))}
        </select>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="e.g. I'd do it for 12k"
          aria-label="Creator reply"
          className="h-24 rounded-xl border border-lav-200 p-3 text-sm"
        />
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
        <div className={`mt-4 rounded-2xl p-4 text-sm ${outcome.ok ? "bg-lav-50" : "bg-rose-50"}`} data-testid="reply-outcome">
          {outcome.ok ? (
            <>
              <p>
                <b>Decision:</b> {outcome.status}
              </p>
              <p className="mt-1">
                <b>Why:</b> {outcome.reason}
              </p>
              <p className="mt-2 font-semibold">{outcome.newDrafts.length ? "New draft(s):" : "No new email drafted."}</p>
              {outcome.newDrafts.map((d) => (
                <div key={d.id} className="mt-2 rounded-xl bg-white p-3">
                  <div className="text-xs text-stone-500">
                    {KIND_LABEL[d.kind] ?? d.kind} · To {d.to}
                  </div>
                  <div className="font-semibold">{d.subject}</div>
                  <pre className="mt-1 whitespace-pre-wrap font-sans text-stone-700">{d.body}</pre>
                </div>
              ))}
            </>
          ) : (
            <>
              <p className="text-rose-800">{outcome.message}</p>
              {outcome.retryable && outcome.replyId && <p className="mt-1 text-stone-600">The invitation was not changed. Nothing was guessed.</p>}
            </>
          )}
        </div>
      )}

      {view.failed_replies.length > 0 && (
        <div className="mt-4 space-y-2">
          <p className="text-sm font-semibold text-stone-700">Replies waiting for a retry:</p>
          {view.failed_replies.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-3 rounded-xl bg-amber-50 px-3 py-2 text-sm">
              <span className="font-mono text-xs">{r.invite_id}</span>
              <span className="flex-1 italic">&quot;{r.body}&quot;</span>
              <span className="text-xs text-amber-800">{r.error}</span>
              <button
                disabled={working}
                onClick={() => run(() => call(`/api/replies/${r.id}/retry`, { method: "POST" }))}
                className="btn rounded-lg border border-amber-300 px-2 py-1 text-xs hover:bg-amber-100 disabled:opacity-50"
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
}: {
  d: Draft;
  sim: boolean;
  busy: boolean;
  onSend: (d: Draft) => Promise<unknown>;
  onSave: (d: Draft, body: string) => Promise<{ ok: boolean }>;
  flat?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(d.body);
  useEffect(() => setText(d.body), [d.body]);
  const sent = d.state === "Sent";

  return (
    <article className={flat ? "p-5" : "card anim-rise p-5"} data-testid="draft" data-kind={d.kind} data-state={d.state}>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {sim && <SimTag />}
        <span className={`rounded-full px-2.5 py-1 font-bold ring-1 ${STATE_STYLE[d.state]}`}>{d.state}</span>
        <span className="rounded-full bg-lav-50 px-2.5 py-1 text-lav-700">{KIND_LABEL[d.kind] ?? d.kind}</span>
        {d.invite_id && <span className="font-mono text-stone-500">{d.invite_id}</span>}
        {d.edited && !sent && <span className="text-stone-400">edited</span>}
      </div>
      <dl className="mt-3 grid grid-cols-[4.5rem_1fr] gap-y-1 text-sm">
        <dt className="text-stone-500">To</dt>
        <dd className="break-all font-semibold">{d.to}</dd>
        <dt className="text-stone-500">Subject</dt>
        <dd className="break-words font-semibold">{d.subject}</dd>
      </dl>
      {editing ? (
        <textarea
          className="mt-3 h-48 w-full rounded-xl border border-lav-200 p-3 font-mono text-sm"
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label="Email text"
        />
      ) : (
        <pre className="mt-3 whitespace-pre-wrap break-words rounded-xl bg-lav-50 p-3 font-sans text-sm text-stone-800">{d.body}</pre>
      )}

      {sent && d.delivery_note && <p className={`mt-3 text-sm font-semibold ${sim ? "text-violet-700" : "text-emerald-700"}`}>✓ {d.delivery_note}</p>}
      {d.state === "Failed" && d.last_error && <p className="mt-3 text-sm text-rose-700">Send failed: {d.last_error} You can retry.</p>}
      {d.state === "Held" && (
        <p className="mt-3 text-sm text-amber-800">Held: test mode is on and this address is not on TEST_ALLOWLIST, so it was not sent.</p>
      )}
      {d.blocked_reason && <p className="mt-3 text-sm text-stone-500">{d.blocked_reason}</p>}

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
              <button onClick={() => (setEditing(false), setText(d.body))} className="btn rounded-xl px-4 py-2 text-sm text-stone-600 hover:bg-stone-100">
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
