"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Assistant from "@/components/Assistant";
import { Badge, Button, Card, GhostButton, Input } from "@/components/ui";

interface Receipt {
  authorisedBy?: string;
  acceptedAt?: number;
  validUntil?: number;
  capacityRef?: string;
}

interface Transfer {
  id: string;
  patientRef?: string;
  approvedBy?: string;
  service?: string;
  bed?: string;
  urgency?: string;
  consentRef?: string;
  report?: string;
  status: string;
  reason?: string;
  warning?: string;
  missing?: string[];
  receipt?: Receipt;
  eta?: number;
  receivedAt?: number;
}

interface CapacityInfo {
  state: string;
  free?: number;
  held?: number;
}

interface AuditEntry {
  at: string;
  event: string;
  detail: Record<string, unknown>;
}

interface AppState {
  transfers: Transfer[];
  capacity: Record<string, CapacityInfo>;
  audit: AuditEntry[];
  auditIntact: boolean;
}

const BEDS = ["icu", "general"];
const ACTIONS = ["accept", "reject", "ask", "revoke", "arrive", "handover"] as const;
type Action = (typeof ACTIONS)[number];

// Mirrors the transition rules in lib/core.ts decide(): only these actions are
// valid from each status, so the UI does not offer buttons the server would reject.
const ACTIONS_BY_STATUS: Record<string, Action[]> = {
  awaiting_clinician: ["accept", "reject", "ask"],
  needs_info: ["reject"],
  accepted: ["accept", "revoke", "arrive"],
  expired: ["accept", "arrive"],
  revoked: ["accept", "arrive"],
  en_route: ["accept", "revoke", "arrive"],
  arrived: ["handover"],
  handed_over: [],
  rejected: [],
};

const CAPACITY_TONE: Record<string, string> = {
  verified: "text-emerald-700",
  unavailable: "text-red-700",
  stale: "text-amber-700",
  unknown: "text-slate-500",
};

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

function TransferCard({
  t,
  decision,
  onChanged,
}: {
  t: Transfer;
  decision: { action: Action; clinician: string; reason: string; specialist: boolean };
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(action: Action) {
    if (["reject", "revoke", "ask"].includes(action) && !decision.reason.trim() && action !== "ask") {
      setError("A reason is required for this action.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await post("/api/decide", {
        id: t.id,
        action,
        clinician: decision.clinician,
        reason: decision.reason,
        specialistConfirmed: decision.specialist,
      });
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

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
        received {t.receivedAt ? new Date(t.receivedAt).toLocaleString() : "—"}
      </p>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm text-slate-600 sm:grid-cols-4">
        <div><dt className="text-xs text-slate-400">service</dt><dd>{t.service}</dd></div>
        <div><dt className="text-xs text-slate-400">bed</dt><dd>{t.bed}</dd></div>
        <div><dt className="text-xs text-slate-400">urgency</dt><dd>{t.urgency}</dd></div>
        <div><dt className="text-xs text-slate-400">referrer</dt><dd>{t.approvedBy}</dd></div>
      </dl>
      {t.consentRef ? <p className="mt-1 text-xs text-slate-500">consent {t.consentRef}</p> : null}
      {t.report ? <p className="mt-1 text-xs text-slate-500">report: {t.report}</p> : null}
      {t.missing?.length ? <p className="mt-2 text-sm text-amber-700">Missing: {t.missing.join(", ")}</p> : null}
      {t.reason ? <p className="mt-2 text-sm text-red-700">{t.reason}</p> : null}
      {t.warning ? <p className="mt-2 text-sm text-amber-700">{t.warning}</p> : null}
      {t.receipt ? (
        <p className="mt-2 text-xs text-slate-500">
          accepted by {t.receipt.authorisedBy} · capacity {t.receipt.capacityRef}
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        {(ACTIONS_BY_STATUS[t.status] ?? []).map(a => (
          <GhostButton key={a} disabled={busy} onClick={() => run(a)}>
            {a}
          </GhostButton>
        ))}
      </div>
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
    </article>
  );
}

export default function Dashboard() {
  const [state, setState] = useState<AppState | null>(null);
  const [denied, setDenied] = useState(false);
  const [free, setFree] = useState<Record<string, string>>({ icu: "", general: "" });
  const [clinician, setClinician] = useState("");
  const [reason, setReason] = useState("");
  const [specialist, setSpecialist] = useState(false);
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

  async function setBedCapacity(bed: string) {
    setBusy(true);
    setError("");
    try {
      await post("/api/capacity", { bed, free: Number(free[bed]) });
      setFree(f => ({ ...f, [bed]: "" }));
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (denied) return null;

  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Capacity">
          <div className="flex flex-col gap-3">
            {BEDS.map(bed => {
              const c = state?.capacity[bed];
              return (
                <div key={bed} className="rounded-lg border border-slate-200 p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold capitalize">{bed} beds</span>
                    <span className={`text-sm font-medium ${CAPACITY_TONE[c?.state ?? "unknown"]}`}>
                      {c?.state ?? "unknown"}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    free: {c?.free ?? "—"} · held: {c?.held ?? 0}
                  </p>
                  <div className="mt-2 flex gap-2">
                    <Input
                      placeholder="free beds"
                      inputMode="numeric"
                      value={free[bed]}
                      onChange={e => setFree(f => ({ ...f, [bed]: e.target.value }))}
                    />
                    <Button disabled={busy} onClick={() => setBedCapacity(bed)}>
                      Set
                    </Button>
                  </div>
                </div>
              );
            })}
            {error && <p className="text-sm text-red-600">{error}</p>}
          </div>
        </Card>

        <Card title="Clinician review">
          <div className="flex flex-col gap-3">
            <Field label="Clinician name">
              <Input value={clinician} onChange={e => setClinician(e.target.value)} placeholder="Dr. …" />
            </Field>
            <Field label="Reason / question (reject, revoke, ask)">
              <Input value={reason} onChange={e => setReason(e.target.value)} />
            </Field>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={specialist}
                onChange={e => setSpecialist(e.target.checked)}
                className="h-4 w-4"
              />
              Specialist review confirmed (required to accept)
            </label>
            <p className="text-xs text-slate-500">
              Apply these details with the action buttons on each transfer below. The agent never decides — only
              you do.
            </p>
          </div>
        </Card>

        <Card title={`Incoming transfers (${state?.transfers.length ?? 0})`}>
          <div className="flex max-h-[480px] flex-col gap-2 overflow-y-auto pr-1">
            {state?.transfers.length ? (
              state.transfers.map(t => (
                <TransferCard key={t.id} t={t} decision={{ action: "accept", clinician, reason, specialist }} onChanged={refresh} />
              ))
            ) : (
              <p className="text-sm text-slate-500">No transfers yet.</p>
            )}
          </div>
        </Card>
      </div>

      <Card title="Audit trail">
        <p className="mb-2 text-xs text-slate-500">
          hash-chained {state?.auditIntact ? "(intact)" : "(BROKEN)"}
        </p>
        <pre className="max-h-64 overflow-auto rounded bg-slate-50 p-2 text-[11px] leading-4 text-slate-600">
          {state?.audit.length
            ? state.audit.map(a => `${a.at.slice(11, 19)} ${a.event} ${JSON.stringify(a.detail)}`).join("\n")
            : "empty"}
        </pre>
      </Card>

      {state ? <Assistant /> : null}
    </div>
  );
}
