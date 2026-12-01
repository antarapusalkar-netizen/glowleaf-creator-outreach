"use client";
// The one-page dashboard: upload → plain-language errors → status board (+ timeline) → results → summary →
// Reply tester → drafts with Send / Edit. Simulation mode creates a separate batch, marked SIMULATED everywhere.
// Every network call is wrapped so the page never breaks; problems show as messages.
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
};
type Draft = {
  id: string;
  invite_id: string | null;
  kind: string;
  to: string;
  subject: string;
  body: string;
  state: "Draft" | "Sent" | "Failed";
  delivery_note: string | null;
  last_error: string | null;
  edited: boolean;
  blocked_reason: string | null;
};
type TimelineEntry = { at: string; type: string; text: string };
type View = {
  ok: boolean;
  simulated: boolean;
  batch: { id: string; file_name: string; uploaded_at: string; mode: string; valid: boolean; reminder_wait_minutes: number };
  errors: FileError[];
  statuses: StatusRow[];
  drafts: Draft[];
  summary: Draft | null;
  results: { ready: boolean; text: string | null };
  timeline: Record<string, TimelineEntry[]>;
  failed_replies: { id: string; invite_id: string; body: string; error: string }[];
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

const STATUS_STYLE: Record<string, string> = {
  CONFIRMED: "bg-emerald-100 text-emerald-800",
  DECLINED: "bg-stone-200 text-stone-700",
  NO_RESPONSE: "bg-amber-100 text-amber-800",
  ESCALATED: "bg-rose-100 text-rose-800",
  AWAITING_REPLY: "bg-sky-100 text-sky-800",
};

const STATE_STYLE: Record<Draft["state"], string> = {
  Draft: "bg-stone-100 text-stone-700 ring-stone-300",
  Sent: "bg-emerald-50 text-emerald-700 ring-emerald-300",
  Failed: "bg-rose-50 text-rose-700 ring-rose-300",
};

const SimTag = () => <span className="rounded bg-violet-100 px-2 py-0.5 text-xs font-bold tracking-wide text-violet-800">SIMULATED</span>;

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

  // Live board: refresh every 60 s while the page is visible. Opening a batch also runs the no-reply check.
  const viewId = view?.batch.id;
  const viewIsLive = !!view && view.batch.valid && !view.simulated;
  useEffect(() => {
    if (!viewId || !viewIsLive) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") loadView(viewId, true);
    }, 60000);
    return () => clearInterval(t);
  }, [viewId, viewIsLive, loadView]);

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
          ? { tone: "ok", text: `File checked. ${r.statuses.length} invitation(s), ${r.drafts.length} offer email(s) drafted. Nothing is sent until you click Send.` }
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

  return (
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-10">
      <header className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm font-medium uppercase tracking-wider text-emerald-700">Glowleaf Skincare</p>
          <h1 className="text-3xl font-semibold tracking-tight">Creator outreach</h1>
          <p className="mt-1 text-stone-500">Upload the creator list. Every email is drafted here and only goes out when you click Send.</p>
        </div>
        {batches.length > 0 && (
          <label className="flex flex-col text-sm text-stone-500">
            Upload
            <select
              className="mt-1 max-w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-stone-800 shadow-sm sm:max-w-xs"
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

      {/* Upload */}
      <section className="rounded-2xl border border-dashed border-emerald-300 bg-white p-6 text-center shadow-sm">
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
        <button
          onClick={() => fileRef.current?.click()}
          disabled={uploading || simulating}
          className="rounded-xl bg-emerald-700 px-6 py-3 text-base font-semibold text-white shadow hover:bg-emerald-800 disabled:opacity-60"
        >
          {uploading ? "Checking your file…" : "Upload creator list (.xlsx)"}
        </button>
        <p className="mt-3 text-sm text-stone-500">
          Two sheets: <b>Creators</b> (creator_id, name, email, niche, standard_fee, max_fee) and <b>Invitations</b> (invite_id, creator_id, campaign,
          deliverables, post_deadline, manager_email).
        </p>
        <div className="mt-4 border-t border-stone-100 pt-4">
          <button
            onClick={simulate}
            disabled={simulating || uploading}
            data-testid="simulate"
            className="rounded-lg border border-violet-300 bg-violet-50 px-4 py-2 text-sm font-semibold text-violet-800 hover:bg-violet-100 disabled:opacity-60"
          >
            {simulating ? "Running SIMULATED demo…" : "Run SIMULATED demo"}
          </button>
          <p className="mt-1 text-xs text-stone-400">Sample creators and sample replies, kept separate from real uploads. No email is delivered.</p>
        </div>
      </section>

      <div className="mt-4 rounded-xl bg-white/60 px-4 py-3 text-sm text-stone-600" data-testid="how-to">
        <b className="text-stone-800">How to try this:</b> upload the Excel template (Creators + Invitations sheets) to get an offer draft for every
        invitation, or click <b>Run SIMULATED demo</b> to see a full run with sample replies. No email goes out until you click Send.
      </div>

      {notice && (
        <div
          role="status"
          className={`mt-4 rounded-xl px-4 py-3 text-sm ${
            notice.tone === "ok" ? "bg-emerald-50 text-emerald-800" : notice.tone === "error" ? "bg-rose-50 text-rose-800" : "bg-violet-50 text-violet-800"
          }`}
        >
          {notice.text}
        </div>
      )}

      {loading && !view && <p className="mt-8 text-center text-stone-500">Loading…</p>}
      {!loading && !view && batches.length === 0 && <p className="mt-8 text-center text-stone-400">No uploads yet.</p>}

      {view && (
        <>
          {sim ? (
            <div className="mt-6 rounded-xl border-2 border-violet-300 bg-violet-50 px-4 py-3 text-sm text-violet-900" data-testid="sim-banner">
              <b>SIMULATED</b>: sample creators and sample replies, run through the same rules. Not real results; no email was delivered.
            </div>
          ) : (
            <p className="mt-6 text-sm text-stone-500">
              Showing <b className="text-stone-700">{view.batch.file_name}</b>, uploaded {fmtTime(view.batch.uploaded_at)}
            </p>
          )}

          {/* Validation errors */}
          {!view.batch.valid && (
            <section className="mt-4 rounded-2xl border border-rose-200 bg-white p-6 shadow-sm" data-testid="errors">
              <h2 className="text-lg font-semibold text-rose-800">This file can&apos;t be used yet. No emails were drafted.</h2>
              <p className="mt-1 text-sm text-stone-500">Fix these in Excel and upload again:</p>
              <ul className="mt-4 space-y-2">
                {view.errors.map((e, i) => (
                  <li key={i} className="flex gap-3 rounded-lg bg-rose-50 px-3 py-2 text-sm">
                    <span className="shrink-0 font-medium text-rose-800">
                      {e.sheet === "File" ? "File" : `${e.sheet} sheet`}
                      {e.row ? `, row ${e.row}` : ""}
                    </span>
                    <span className="text-stone-700">{e.problem}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {view.batch.valid && (
            <>
              {/* Progress */}
              <section className="mt-4 rounded-2xl bg-white p-6 shadow-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="flex items-center gap-2 text-lg font-semibold">Progress {sim && <SimTag />}</h2>
                  <span className="text-sm text-stone-500">
                    {settled} of {total} settled
                  </span>
                </div>
                <div className="mt-3 h-2 overflow-hidden rounded-full bg-stone-100">
                  <div className="h-full bg-emerald-600 transition-all" style={{ width: `${total ? (settled / total) * 100 : 0}%` }} />
                </div>
                <div className="mt-4 flex flex-wrap gap-2 text-sm">
                  {["CONFIRMED", "DECLINED", "NO_RESPONSE", "ESCALATED", "AWAITING_REPLY"].map((s) => (
                    <span key={s} className={`rounded-full px-3 py-1 ${STATUS_STYLE[s]}`}>
                      {s === "AWAITING_REPLY" ? "Waiting" : s.replace("_", " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase())}: {counts[s] ?? 0}
                    </span>
                  ))}
                </div>
                {!sim && <ReminderWait view={view} onSaved={(m, ok) => setNotice({ tone: ok ? "ok" : "error", text: m })} />}
              </section>

              {/* Status board with timeline */}
              <section className="mt-4 overflow-hidden rounded-2xl bg-white shadow-sm" data-testid="status-board">
                <h2 className="flex items-center gap-2 px-6 pt-6 text-lg font-semibold">Status board {sim && <SimTag />}</h2>
                <ul className="mt-3 divide-y divide-stone-100 border-t border-stone-200">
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

              {/* Results (exact summary format) */}
              <Results view={view} onCopied={(m) => setNotice({ tone: "ok", text: m })} />

              {/* Summary */}
              {view.summary ? (
                <section className="mt-4 rounded-2xl border border-emerald-300 bg-emerald-50/50 p-1 shadow-sm" data-testid="summary">
                  <p className="flex items-center gap-2 px-5 pt-4 text-sm font-semibold text-emerald-800">
                    All invitations are settled. Summary ready for the manager: {sim && <SimTag />}
                  </p>
                  <DraftCard d={view.summary} sim={sim} busy={!!busy[view.summary.id]} onSend={send} onSave={save} />
                </section>
              ) : (
                <p className="mt-4 rounded-2xl bg-white px-6 py-4 text-sm text-stone-500 shadow-sm">
                  The summary email is drafted automatically once every invitation is settled ({total - settled} still open).
                </p>
              )}

              {/* Reply tester (real uploads only) */}
              {!sim && (
                <ReplyTester
                  key={view.batch.id}
                  view={view}
                  onDone={(v) => setView(v)}
                  onMessage={(tone, text) => setNotice({ tone, text })}
                />
              )}

              {/* Drafts */}
              <section className="mt-8">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="flex items-center gap-2 text-lg font-semibold">Emails {sim && <SimTag />}</h2>
                    <p className="text-sm text-stone-500">
                      {sim
                        ? "SIMULATED: these emails were never delivered."
                        : "Sent emails go to the test inbox only (exam safety); each card shows the real address it would go to."}
                    </p>
                  </div>
                  {!sim && (
                    <button
                      onClick={sendAllNow}
                      disabled={sendingAll || sendable.length === 0}
                      className="rounded-lg bg-stone-900 px-4 py-2 text-sm font-semibold text-white hover:bg-stone-700 disabled:opacity-40"
                    >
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
    </main>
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
  return (
    <li className="px-6 py-4" data-testid="status-row" data-invite={s.invite_id}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="w-16 font-mono text-xs">{s.invite_id}</span>
        <div className="min-w-[9rem] flex-1">
          <div className="flex items-center gap-2 font-medium">
            {s.creator_name} {sim && <SimTag />}
          </div>
          <div className="text-xs text-stone-500">{s.campaign}</div>
        </div>
        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_STYLE[s.status] ?? ""}`}>{s.status}</span>
        <span className="w-24 text-right text-sm tabular-nums">{fmtFee(s.agreed_fee)}</span>
      </div>
      <p className="mt-2 text-sm text-stone-700">{s.status_text}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button onClick={() => setOpen((o) => !o)} className="rounded-md px-2 py-1 text-xs font-medium text-emerald-800 hover:bg-emerald-50" aria-expanded={open}>
          {open ? "Hide timeline" : `Timeline (${timeline.length})`}
        </button>
        {!sim && s.status === "AWAITING_REPLY" && (
          <button onClick={onRemind} disabled={busy} className="rounded-md px-2 py-1 text-xs font-medium text-stone-600 hover:bg-stone-100 disabled:opacity-50">
            {busy ? "Checking…" : "Send reminder now"}
          </button>
        )}
      </div>
      {open && (
        <ol className="mt-3 space-y-2 border-l-2 border-emerald-200 pl-4" data-testid="timeline">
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

function ReminderWait({ view, onSaved }: { view: View; onSaved: (msg: string, ok: boolean) => void }) {
  const [minutes, setMinutes] = useState(String(view.batch.reminder_wait_minutes));
  const [saving, setSaving] = useState(false);
  useEffect(() => setMinutes(String(view.batch.reminder_wait_minutes)), [view.batch.reminder_wait_minutes]);
  return (
    <form
      className="mt-4 flex flex-wrap items-center gap-2 border-t border-stone-100 pt-4 text-sm text-stone-600"
      onSubmit={async (e) => {
        e.preventDefault();
        setSaving(true);
        const r = await call(`/api/batches/${view.batch.id}`, jsonInit("PATCH", { reminder_wait_minutes: Number(minutes) }));
        setSaving(false);
        onSaved(r.message ?? (r.ok ? "Saved." : "Could not save."), r.ok);
      }}
    >
      <label htmlFor="wait">If a creator doesn&apos;t reply, draft one reminder after</label>
      <input
        id="wait"
        type="number"
        min={1}
        step={1}
        value={minutes}
        onChange={(e) => setMinutes(e.target.value)}
        className="w-24 rounded-md border border-stone-300 px-2 py-1"
      />
      <span>minutes (counted from when you click Send).</span>
      <button disabled={saving} className="rounded-md border border-stone-300 px-3 py-1 hover:bg-stone-50 disabled:opacity-50">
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
    <section className="mt-4 rounded-2xl bg-white p-6 shadow-sm" data-testid="results">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-semibold">Results {view.simulated && <SimTag />}</h2>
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
            className="rounded-lg border border-stone-300 px-3 py-1.5 text-sm hover:bg-stone-50"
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
            className="rounded-lg bg-emerald-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-800"
          >
            Download .txt
          </button>
        </div>
      </div>
      <pre className="mt-3 overflow-x-auto rounded-lg bg-stone-50 p-3 font-mono text-sm" data-testid="results-text">
        {text}
      </pre>
    </section>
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
    <section className="mt-8 rounded-2xl bg-white p-6 shadow-sm" data-testid="reply-tester">
      <h2 className="text-lg font-semibold">Reply tester</h2>
      <p className="text-sm text-stone-500">Paste a creator&apos;s reply. OpenAI only labels it; the fee rules in code decide what happens.</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-[12rem_1fr]">
        <select value={inviteId} onChange={(e) => setInviteId(e.target.value)} className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm" aria-label="Invitation">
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
          className="h-24 rounded-lg border border-stone-300 p-3 text-sm"
        />
      </div>
      <button
        disabled={working || !text.trim() || !inviteId}
        onClick={() => run(() => call("/api/replies", jsonInit("POST", { batchId: view.batch.id, inviteId, body: text })))}
        className="mt-3 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
      >
        {working ? "Reading reply…" : "Process reply"}
      </button>

      {outcome && (
        <div className={`mt-4 rounded-xl p-4 text-sm ${outcome.ok ? "bg-emerald-50" : "bg-rose-50"}`} data-testid="reply-outcome">
          {outcome.ok ? (
            <>
              <p>
                <b>Decision:</b> {outcome.status}
              </p>
              <p className="mt-1">
                <b>Why:</b> {outcome.reason}
              </p>
              <p className="mt-2 font-medium">{outcome.newDrafts.length ? "New draft(s):" : "No new email drafted."}</p>
              {outcome.newDrafts.map((d) => (
                <div key={d.id} className="mt-2 rounded-lg bg-white p-3">
                  <div className="text-xs text-stone-500">
                    {KIND_LABEL[d.kind] ?? d.kind} · To {d.to}
                  </div>
                  <div className="font-medium">{d.subject}</div>
                  <pre className="mt-1 whitespace-pre-wrap font-sans text-stone-700">{d.body}</pre>
                </div>
              ))}
            </>
          ) : (
            <>
              <p className="text-rose-800">{outcome.message}</p>
              {outcome.retryable && outcome.replyId && (
                <p className="mt-1 text-stone-600">The invitation was not changed. Nothing was guessed.</p>
              )}
            </>
          )}
        </div>
      )}

      {view.failed_replies.length > 0 && (
        <div className="mt-4 space-y-2">
          <p className="text-sm font-medium text-stone-700">Replies waiting for a retry:</p>
          {view.failed_replies.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-3 rounded-lg bg-amber-50 px-3 py-2 text-sm">
              <span className="font-mono text-xs">{r.invite_id}</span>
              <span className="flex-1 italic">&quot;{r.body}&quot;</span>
              <span className="text-xs text-amber-800">{r.error}</span>
              <button
                disabled={working}
                onClick={() => run(() => call(`/api/replies/${r.id}/retry`, { method: "POST" }))}
                className="rounded-md border border-amber-300 px-2 py-1 text-xs hover:bg-amber-100 disabled:opacity-50"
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
}: {
  d: Draft;
  sim: boolean;
  busy: boolean;
  onSend: (d: Draft) => Promise<unknown>;
  onSave: (d: Draft, body: string) => Promise<{ ok: boolean }>;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(d.body);
  useEffect(() => setText(d.body), [d.body]);
  const sent = d.state === "Sent";

  return (
    <article className="rounded-2xl bg-white p-5 shadow-sm" data-testid="draft" data-kind={d.kind} data-state={d.state}>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {sim && <SimTag />}
        <span className={`rounded-full px-2.5 py-1 font-semibold ring-1 ${STATE_STYLE[d.state]}`}>{d.state}</span>
        <span className="rounded-full bg-stone-100 px-2.5 py-1 text-stone-600">{KIND_LABEL[d.kind] ?? d.kind}</span>
        {d.invite_id && <span className="font-mono text-stone-500">{d.invite_id}</span>}
        {d.edited && !sent && <span className="text-stone-400">edited</span>}
      </div>
      <dl className="mt-3 grid grid-cols-[4.5rem_1fr] gap-y-1 text-sm">
        <dt className="text-stone-500">To</dt>
        <dd className="break-all font-medium">{d.to}</dd>
        <dt className="text-stone-500">Subject</dt>
        <dd className="font-medium">{d.subject}</dd>
      </dl>
      {editing ? (
        <textarea
          className="mt-3 h-48 w-full rounded-lg border border-stone-300 p-3 font-mono text-sm"
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label="Email text"
        />
      ) : (
        <pre className="mt-3 whitespace-pre-wrap rounded-lg bg-stone-50 p-3 font-sans text-sm text-stone-800">{d.body}</pre>
      )}

      {sent && d.delivery_note && <p className={`mt-3 text-sm font-medium ${sim ? "text-violet-700" : "text-emerald-700"}`}>✓ {d.delivery_note}</p>}
      {d.state === "Failed" && d.last_error && <p className="mt-3 text-sm text-rose-700">Send failed: {d.last_error} You can retry.</p>}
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
                className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                Save
              </button>
              <button onClick={() => (setEditing(false), setText(d.body))} className="rounded-lg px-4 py-2 text-sm text-stone-600 hover:bg-stone-100">
                Cancel
              </button>
            </>
          ) : (
            <>
              <button
                disabled={busy}
                onClick={() => onSend(d)}
                className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                {busy ? "Sending…" : d.state === "Failed" ? "Retry send" : "Send"}
              </button>
              <button disabled={busy} onClick={() => setEditing(true)} className="rounded-lg border border-stone-300 px-4 py-2 text-sm hover:bg-stone-50 disabled:opacity-50">
                Edit
              </button>
            </>
          )}
        </div>
      )}
    </article>
  );
}
