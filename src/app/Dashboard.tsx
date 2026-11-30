"use client";
// The one-page dashboard: upload → plain-language errors → status board → summary → drafts with Send / Edit.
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
type View = {
  ok: boolean;
  batch: { id: string; file_name: string; uploaded_at: string; mode: string; valid: boolean };
  errors: FileError[];
  statuses: StatusRow[];
  drafts: Draft[];
  summary: Draft | null;
};
type BatchItem = { id: string; file_name: string; uploaded_at: string; mode: string; valid: boolean };
type Notice = { tone: "ok" | "error" | "info"; text: string } | null;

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

/** fetch that never throws: always returns JSON-ish data with ok + message. */
async function call<T = Record<string, unknown>>(url: string, init?: RequestInit): Promise<T & { ok: boolean; message?: string }> {
  try {
    const res = await fetch(url, init);
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      return { ok: false, message: res.status === 413 ? "The file is too large to upload." : `The server answered unexpectedly (${res.status}). Please try again.` } as unknown as T & { ok: boolean };
    }
  } catch {
    return { ok: false, message: "Could not reach the app. Check your connection and try again." } as unknown as T & { ok: boolean };
  }
}

const fmtFee = (n: number | null) => (n === null ? "—" : `Rs ${n.toLocaleString("en-IN")}`);
const fmtTime = (s: string) => new Date(s).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });

export default function Dashboard() {
  const [batches, setBatches] = useState<BatchItem[]>([]);
  const [view, setView] = useState<View | null>(null);
  const [uploading, setUploading] = useState(false);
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

  const loadView = useCallback(async (id: string) => {
    setLoading(true);
    const r = await call<View>(`/api/batches/${id}`);
    setLoading(false);
    if (r.batch) setView(r);
    else setNotice({ tone: "error", text: r.message ?? "Could not load this upload." });
  }, []);

  useEffect(() => {
    loadBatches().then((list) => {
      if (list[0]) loadView(list[0].id);
    });
  }, [loadBatches, loadView]);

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

  async function act(id: string, fn: () => Promise<{ ok: boolean; message?: string }>) {
    setBusy((b) => ({ ...b, [id]: true }));
    const r = await fn();
    setNotice({ tone: r.ok ? "ok" : "error", text: r.message ?? (r.ok ? "Done." : "Something went wrong.") });
    if (view) await loadView(view.batch.id);
    setBusy((b) => ({ ...b, [id]: false })); // only after the card shows the new state
    return r;
  }

  const send = (d: Draft) => act(d.id, () => call(`/api/emails/${d.id}/send`, { method: "POST" }));
  const save = (d: Draft, body: string) =>
    act(d.id, () => call(`/api/emails/${d.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ body }) }));

  async function sendAllNow() {
    if (!view) return;
    setSendingAll(true);
    const r = await call(`/api/batches/${view.batch.id}/send-all`, { method: "POST" });
    setSendingAll(false);
    setNotice({ tone: r.ok ? "ok" : "error", text: r.message ?? "Send all finished." });
    await loadView(view.batch.id);
  }

  const sendable = view?.drafts.filter((d) => d.state !== "Sent" && !d.blocked_reason) ?? [];
  const counts = (view?.statuses ?? []).reduce<Record<string, number>>((acc, s) => ({ ...acc, [s.status]: (acc[s.status] ?? 0) + 1 }), {});
  const settled = (view?.statuses ?? []).filter((s) => s.status !== "AWAITING_REPLY").length;
  const total = view?.statuses.length ?? 0;
  const orderedDrafts = view
    ? [...view.drafts].filter((d) => d.kind !== "summary").sort((a, b) => Number(b.kind === "escalation") - Number(a.kind === "escalation"))
    : [];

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
              className="mt-1 rounded-lg border border-stone-300 bg-white px-3 py-2 text-stone-800 shadow-sm"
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
          disabled={uploading}
          className="rounded-xl bg-emerald-700 px-6 py-3 text-base font-semibold text-white shadow hover:bg-emerald-800 disabled:opacity-60"
        >
          {uploading ? "Checking your file…" : "Upload creator list (.xlsx)"}
        </button>
        <p className="mt-3 text-sm text-stone-500">
          Two sheets: <b>Creators</b> (creator_id, name, email, niche, standard_fee, max_fee) and <b>Invitations</b> (invite_id, creator_id, campaign,
          deliverables, post_deadline, manager_email).
        </p>
      </section>

      {notice && (
        <div
          role="status"
          className={`mt-4 rounded-xl px-4 py-3 text-sm ${
            notice.tone === "ok" ? "bg-emerald-50 text-emerald-800" : notice.tone === "error" ? "bg-rose-50 text-rose-800" : "bg-sky-50 text-sky-800"
          }`}
        >
          {notice.text}
        </div>
      )}

      {loading && !view && <p className="mt-8 text-center text-stone-500">Loading…</p>}
      {!loading && !view && batches.length === 0 && <p className="mt-8 text-center text-stone-400">No uploads yet.</p>}

      {view && (
        <>
          <p className="mt-6 text-sm text-stone-500">
            {view.batch.mode === "simulated" && <span className="mr-2 rounded bg-violet-100 px-2 py-0.5 font-semibold text-violet-800">SIMULATED</span>}
            Showing <b className="text-stone-700">{view.batch.file_name}</b>, uploaded {fmtTime(view.batch.uploaded_at)}
          </p>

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
                  <h2 className="text-lg font-semibold">Progress</h2>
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
              </section>

              {/* Status board */}
              <section className="mt-4 overflow-hidden rounded-2xl bg-white shadow-sm" data-testid="status-board">
                <h2 className="px-6 pt-6 text-lg font-semibold">Status board</h2>
                <div className="overflow-x-auto">
                  <table className="mt-3 w-full min-w-[640px] text-left text-sm">
                    <thead className="border-b border-stone-200 text-stone-500">
                      <tr>
                        <th className="px-6 py-2 font-medium">Invite</th>
                        <th className="px-3 py-2 font-medium">Creator</th>
                        <th className="px-3 py-2 font-medium">Status</th>
                        <th className="px-3 py-2 font-medium">What&apos;s happening</th>
                        <th className="px-6 py-2 text-right font-medium">Fee</th>
                      </tr>
                    </thead>
                    <tbody>
                      {view.statuses.map((s) => (
                        <tr key={s.invite_id} className="border-b border-stone-100 last:border-0">
                          <td className="px-6 py-3 font-mono text-xs">{s.invite_id}</td>
                          <td className="px-3 py-3">
                            <div className="font-medium">{s.creator_name}</div>
                            <div className="text-xs text-stone-500">{s.campaign}</div>
                          </td>
                          <td className="px-3 py-3">
                            <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_STYLE[s.status] ?? ""}`}>{s.status}</span>
                          </td>
                          <td className="px-3 py-3 text-stone-700">{s.status_text}</td>
                          <td className="px-6 py-3 text-right tabular-nums">{fmtFee(s.agreed_fee)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Summary */}
              {view.summary ? (
                <section className="mt-4 rounded-2xl border border-emerald-300 bg-emerald-50/50 p-1 shadow-sm" data-testid="summary">
                  <p className="px-5 pt-4 text-sm font-semibold text-emerald-800">All invitations are settled. Summary ready for the manager:</p>
                  <DraftCard d={view.summary} busy={!!busy[view.summary.id]} onSend={send} onSave={save} />
                </section>
              ) : (
                <p className="mt-4 rounded-2xl bg-white px-6 py-4 text-sm text-stone-500 shadow-sm">
                  The summary email is drafted automatically once every invitation is settled ({total - settled} still open).
                </p>
              )}

              {/* Drafts */}
              <section className="mt-8">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-semibold">Emails</h2>
                    <p className="text-sm text-stone-500">Sent emails go to the test inbox only (exam safety); each card shows the real address it would go to.</p>
                  </div>
                  <button
                    onClick={sendAllNow}
                    disabled={sendingAll || sendable.length === 0}
                    className="rounded-lg bg-stone-900 px-4 py-2 text-sm font-semibold text-white hover:bg-stone-700 disabled:opacity-40"
                  >
                    {sendingAll ? "Sending…" : `Send all (${sendable.length})`}
                  </button>
                </div>
                <div className="space-y-3">
                  {orderedDrafts.map((d) => (
                    <DraftCard key={d.id} d={d} busy={!!busy[d.id] || sendingAll} onSend={send} onSave={save} />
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

function DraftCard({
  d,
  busy,
  onSend,
  onSave,
}: {
  d: Draft;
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

      {sent && d.delivery_note && <p className="mt-3 text-sm font-medium text-emerald-700">✓ {d.delivery_note}</p>}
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
