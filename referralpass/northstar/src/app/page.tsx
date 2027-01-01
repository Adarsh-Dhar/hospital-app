"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Assistant from "@/components/Assistant";
import { Badge, Button, Card, GhostButton, Input, Select } from "@/components/ui";

interface Receipt {
  authorisedBy?: string;
  acceptedAt?: number;
  validUntil?: number;
  capacityRef?: string;
}

interface Transfer {
  id: string;
  status: string;
  patientRef?: string;
  approvedBy?: string;
  service?: string;
  bed?: string;
  urgency?: string;
  consentRef?: string;
  report?: string;
  missing?: string[];
  reason?: string;
  warning?: string;
  receipt?: Receipt;
  requestedAt?: number;
}

interface AuditEntry {
  at: string;
  event: string;
  detail: Record<string, unknown>;
}

interface AppState {
  transfers: Transfer[];
  audit: AuditEntry[];
  auditIntact: boolean;
}

const SERVICES = ["neurosurgery", "cardiology", "trauma"];

interface Receiver {
  name: string;
  url: string;
  services: string[];
}
const BEDS = ["icu", "general"];
const URGENCIES = ["routine", "high"];

async function post(path: string, body: Record<string, unknown>) {
  const r = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new Error(j.error || `request failed (${r.status})`);
  return j;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-slate-600">{label}</span>
      {children}
    </label>
  );
}

function TransferCard({ t, onChanged }: { t: Transfer; onChanged: () => void }) {
  const [consentRef, setConsentRef] = useState(t.consentRef ?? "");
  const [report, setReport] = useState(t.report ?? "");
  const [eta, setEta] = useState("30");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const etaMinutes = () => {
    const n = Number(eta);
    if (!Number.isInteger(n) || n < 1 || n > 1440) throw new Error("ETA must be 1–1440 minutes");
    return n;
  };

  return (
    <article className="rounded-lg border border-slate-200 p-4">
      <div className="flex items-center justify-between">
        <div>
          <span className="font-mono text-sm font-semibold">{t.id}</span>
          <span className="ml-2 text-sm text-slate-600">{t.patientRef}</span>
        </div>
        <Badge status={t.status} />
      </div>
      <p className="mt-1 text-xs text-slate-400">
        requested {t.requestedAt ? new Date(t.requestedAt).toLocaleString() : "—"}
      </p>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm text-slate-600 sm:grid-cols-4">
        <div><dt className="text-xs text-slate-400">service</dt><dd>{t.service}</dd></div>
        <div><dt className="text-xs text-slate-400">bed</dt><dd>{t.bed}</dd></div>
        <div><dt className="text-xs text-slate-400">urgency</dt><dd>{t.urgency}</dd></div>
        <div><dt className="text-xs text-slate-400">approved by</dt><dd>{t.approvedBy}</dd></div>
      </dl>
      {t.missing?.length ? <p className="mt-2 text-sm text-amber-700">Missing: {t.missing.join(", ")}</p> : null}
      {t.reason ? <p className="mt-2 text-sm text-red-700">{t.reason}</p> : null}
      {t.warning ? <p className="mt-2 text-sm text-amber-700">{t.warning}</p> : null}
      {t.receipt ? (
        <p className="mt-2 text-xs text-slate-500">
          accepted by {t.receipt.authorisedBy} · capacity {t.receipt.capacityRef}
        </p>
      ) : null}

      {t.status === "needs_info" && (
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <Input placeholder="Consent reference" value={consentRef} onChange={e => setConsentRef(e.target.value)} />
          <Input placeholder="Report summary" value={report} onChange={e => setReport(e.target.value)} />
          <div className="sm:col-span-2">
            <Button
              disabled={busy}
              onClick={() => run(() => post("/api/info", { id: t.id, consentRef, report }))}
            >
              Send information
            </Button>
          </div>
        </div>
      )}

      {["accepted", "en_route"].includes(t.status) && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <div className="w-32">
            <span className="mb-1 block text-xs text-slate-500">ETA (minutes)</span>
            <Input value={eta} onChange={e => setEta(e.target.value)} inputMode="numeric" />
          </div>
          <GhostButton disabled={busy} onClick={() => run(() => post("/api/eta", { id: t.id, etaMinutes: etaMinutes() }))}>
            Report ETA
          </GhostButton>
          {t.status === "accepted" && (
            <Button
              disabled={busy}
              onClick={() => {
                if (!window.confirm(`Record that the patient for ${t.id} has departed?`)) return;
                run(() => post("/api/depart", { id: t.id, etaMinutes: etaMinutes() }));
              }}
            >
              Depart
            </Button>
          )}
        </div>
      )}

      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
    </article>
  );
}

export default function Dashboard() {
  const [state, setState] = useState<AppState | null>(null);
  const [denied, setDenied] = useState(false);
  const [receivers, setReceivers] = useState<Receiver[]>([]);
  const [form, setForm] = useState({
    receiver: "",
    patientRef: "",
    approvedBy: "",
    service: SERVICES[0],
    bed: BEDS[1],
    urgency: "routine",
    consentRef: "",
    report: "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();

  const refresh = useCallback(async () => {
    const r = await fetch("/api/state");
    if (r.status === 401) {
      setDenied(true);
      router.replace("/login");
      return;
    }
    if (r.ok) setState(await r.json());
  }, [router]);

  useEffect(() => {
    const first = setTimeout(refresh, 0);
    const id = setInterval(refresh, 3000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [refresh]);

  useEffect(() => {
    fetch("/api/receivers")
      .then(r => (r.ok ? r.json() : []))
      .then(setReceivers)
      .catch(() => {});
  }, []);

  const offered = receivers.find(r => r.url === (form.receiver || receivers[0]?.url))?.services;
  const services = offered?.length ? offered : SERVICES;
  const service = services.includes(form.service) ? form.service : services[0];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await post("/api/request", { ...form, service });
      setForm(f => ({ ...f, patientRef: "", consentRef: "", report: "" }));
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (denied) return null;

  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="New transfer request">
          <form onSubmit={submit} className="flex flex-col gap-3">
            <Field label="Patient reference (SIM-…)">
              <Input value={form.patientRef} onChange={e => setForm(f => ({ ...f, patientRef: e.target.value }))} placeholder="SIM-PAT-001" required />
            </Field>
            <Field label="Approved by">
              <Input value={form.approvedBy} onChange={e => setForm(f => ({ ...f, approvedBy: e.target.value }))} placeholder="Clinician name" required />
            </Field>
            <Field label="Receiving hospital">
              <Select value={form.receiver} onChange={e => setForm(f => ({ ...f, receiver: e.target.value }))}>
                {receivers.map(r => <option key={r.url} value={r.url}>{r.name}</option>)}
              </Select>
            </Field>
            <div className="grid grid-cols-3 gap-2">
              <Field label="Service">
                <Select value={service} onChange={e => setForm(f => ({ ...f, service: e.target.value }))}>
                  {services.map(s => <option key={s}>{s}</option>)}
                </Select>
              </Field>
              <Field label="Bed">
                <Select value={form.bed} onChange={e => setForm(f => ({ ...f, bed: e.target.value }))}>
                  {BEDS.map(b => <option key={b}>{b}</option>)}
                </Select>
              </Field>
              <Field label="Urgency">
                <Select value={form.urgency} onChange={e => setForm(f => ({ ...f, urgency: e.target.value }))}>
                  {URGENCIES.map(u => <option key={u}>{u}</option>)}
                </Select>
              </Field>
            </div>
            <Field label="Consent reference (optional)">
              <Input value={form.consentRef} onChange={e => setForm(f => ({ ...f, consentRef: e.target.value }))} />
            </Field>
            <Field label="Report summary (optional)">
              <Input value={form.report} onChange={e => setForm(f => ({ ...f, report: e.target.value }))} />
            </Field>
            {error && <p className="text-sm text-red-600">{error}</p>}
            <Button type="submit" disabled={busy}>{busy ? "Sending…" : "Send request"}</Button>
          </form>
        </Card>

        <Card title={`Transfers (${state?.transfers.length ?? 0})`}>
          <div className="flex max-h-[480px] flex-col gap-2 overflow-y-auto pr-1">
            {state?.transfers.length ? (
              state.transfers.map(t => <TransferCard key={t.id} t={t} onChanged={refresh} />)
            ) : (
              <p className="text-sm text-slate-500">No transfers yet.</p>
            )}
          </div>
        </Card>

        <Card title="Audit trail">
          <p className="mb-2 text-xs text-slate-500">
            hash-chained {state?.auditIntact ? "(intact)" : "(BROKEN)"}
          </p>
          <pre className="max-h-[480px] overflow-auto rounded bg-slate-50 p-2 text-[11px] leading-4 text-slate-600">
            {state?.audit.length
              ? state.audit.map(a => `${a.at.slice(11, 19)} ${a.event} ${JSON.stringify(a.detail)}`).join("\n")
              : "empty"}
          </pre>
        </Card>
      </div>

      {state ? <Assistant /> : null}
    </div>
  );
}
