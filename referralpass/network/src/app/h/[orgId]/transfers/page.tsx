"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, SignInButton, useOrgs } from "@/components/auth";
import Assistant from "@/components/Assistant";
import { HospitalNav } from "@/components/nav";
import { BED_CATEGORIES } from "@referralpass/protocol/vocab";

type T = {
  id: string; status: string; patientRef?: string; service?: string; bed?: string;
  receiver?: string; reason?: string; warning?: string; missing?: string[];
  receipt?: { authorisedBy?: string; unit?: string; validUntil?: number };
  unit?: string; requestedAt?: number;
};
type Receiver = { name: string; url: string; services: string[]; bedCategories?: string[]; schemaVersion?: number; serviceCapabilities?: Record<string, string[]> };
type View = {
  transfers: T[];
  outgoing: { transfers: T[] };
  receivers: Receiver[];
  sendUnits?: { id: string; label: string }[];
  sendUnitRequired?: boolean;
  capacity: { beds?: { id: string; code: string; free: boolean }[] } | Record<string, unknown>;
};

const STATUS_COLOR: Record<string, string> = {
  awaiting_clinician: "#b45309", accepted: "#15803d", en_route: "#1d4ed8",
  arrived: "#15803d", handed_over: "#6b7280", rejected: "#b91c1c", revoked: "#b91c1c",
  cancelled: "#6b7280",
  needs_info: "#7c3aed", expired: "#6b7280", sending: "#6b7280",
};

export default function TransfersPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const { orgs, reload } = useOrgs();
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ receiver: "", patientRef: "", service: "", bed: "icu", urgency: "routine", consentRef: "", report: "", unitNodeId: "", requires: "" });
  const [pick, setPick] = useState<{ id: string; mode: "accept" | "arrive" } | null>(null);
  const [bedChoice, setBedChoice] = useState("");
  const [specialistConfirmed, setSpecialistConfirmed] = useState(false);

  const load = useCallback(() => {
    api(`/api/orgs/${orgId}/transfers`).then(setView).catch(e => setError((e as Error).message));
  }, [orgId]);
  useEffect(load, [load]);
  useEffect(() => {
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  const run = (body: Record<string, unknown>) => {
    setError("");
    api(`/api/orgs/${orgId}/transfers`, body).then(load).catch(e => setError((e as Error).message));
  };

  if (!orgs) return <main><SignInButton onDone={reload} /></main>;
  if (!view) return <main>{error || "Loading…"}</main>;

  const me = orgs.find(o => o.id === orgId);
  const suspended = me?.status === "suspended";
  const pending = me?.status === "pending_verification";
  const canSend = !!me?.roles.some(r => ["clinician", "coordinator", "owner", "admin"].includes(r));
  const canDecide = !!me?.roles.includes("clinician");

  const target = view.receivers.find(r => r.url === form.receiver);
  const bedCats = target?.bedCategories?.length ? target.bedCategories : [...BED_CATEGORIES];
  const services = target?.services.length ? target.services : [];
  const freeBeds = Array.isArray((view.capacity as { beds?: unknown[] }).beds)
    ? ((view.capacity as { beds: { id: string; code: string; free: boolean; category?: string; path?: string[] }[] }).beds)
    : [];

  // Beds a clinician can pick for a given request: free, and matching the
  // requested bed category when the capacity data says what it is.
  const pickableBeds = (t: T) =>
    freeBeds.filter(b => b.free && (!t.bed || !b.category || b.category === t.bed));

  const picking = pick ? view.transfers.find(t => t.id === pick.id) : undefined;

  const Status = ({ t }: { t: T }) => (
    <span style={{ color: STATUS_COLOR[t.status] ?? "#000", fontWeight: 600 }}>{t.status}</span>
  );

  return (
    <main>
      <HospitalNav orgId={orgId} />
      <h1>Transfers</h1>
      {error && <p style={{ color: "crimson" }}>{error}</p>}

      <h2>Outgoing referrals</h2>
      {canSend && !suspended && !pending && (
      <form
        onSubmit={e => {
          e.preventDefault();
          run({
            action: "request", ...form, unitNodeId: form.unitNodeId || undefined,
            requires: form.requires.split(",").map(s => s.trim()).filter(Boolean),
          });
        }}
        style={{ border: "1px solid #ccc", padding: "0.6rem", marginBottom: "1rem" }}
      >
        <p>
          <select required value={form.receiver} onChange={e => setForm({ ...form, receiver: e.target.value, service: "", bed: "" })}>
            <option value="">receiving hospital…</option>
            {view.receivers.map(r => <option key={r.url} value={r.url}>{r.name}</option>)}
          </select>{" "}
          service{" "}
          <select required value={form.service} onChange={e => setForm({ ...form, service: e.target.value })}>
            <option value="">…</option>
            {services.map(s => <option key={s}>{s}</option>)}
          </select>{" "}
          bed{" "}
          <select required value={form.bed} onChange={e => setForm({ ...form, bed: e.target.value })}>
            {bedCats.map(c => <option key={c}>{c}</option>)}
          </select>{" "}
          {(view.sendUnits?.length ?? 0) > 0 && (
            <>
              from unit{" "}
              <select required={!!view.sendUnitRequired} value={form.unitNodeId} onChange={e => setForm({ ...form, unitNodeId: e.target.value })}>
                <option value="">auto</option>
                {view.sendUnits!.map(u => <option key={u.id} value={u.id}>{u.label}</option>)}
              </select>{" "}
            </>
          )}
          urgency{" "}
          <select value={form.urgency} onChange={e => setForm({ ...form, urgency: e.target.value })}>
            {["routine", "urgent", "emergency"].map(u => <option key={u}>{u}</option>)}
          </select>
        </p>
        <p>
          patient ref (SIM-…) <input required value={form.patientRef} onChange={e => setForm({ ...form, patientRef: e.target.value })} />{" "}
          approved by you (signed in)
        </p>
        <p>
          consent ref <input value={form.consentRef} onChange={e => setForm({ ...form, consentRef: e.target.value })} />{" "}
          report <input value={form.report} onChange={e => setForm({ ...form, report: e.target.value })} />
        </p>
        <p>
          requires (capabilities, comma-separated){" "}
          <input value={form.requires} onChange={e => setForm({ ...form, requires: e.target.value })} placeholder="e.g. ventilator, isolation_capable" />{" "}
          {target && form.requires.trim() && (
            <small>
              {(target.schemaVersion ?? 0) >= 2
                ? `receiver supports capability checks; advertised for ${form.service || "service"}: ${(target.serviceCapabilities?.[form.service] ?? []).join(", ") || "none"}`
                : "receiver cannot check capability requirements automatically"}
            </small>
          )}
        </p>
        <button disabled={!view.receivers.length}>Send referral</button>
        {!view.receivers.length && <span> — add a partner first</span>}
      </form>
      )}

      <table border={1} cellPadding={6} style={{ borderCollapse: "collapse", marginBottom: "2rem" }}>
        <thead><tr><th>ID</th><th>To</th><th>Patient</th><th>Service</th><th>Bed</th><th>Status</th><th>Unit</th><th>Actions</th></tr></thead>
        <tbody>
          {view.outgoing.transfers.map(t => (
            <tr key={t.id}>
              <td>{t.id}</td>
              <td>{view.receivers.find(r => r.url === t.receiver)?.name ?? t.receiver}</td>
              <td>{t.patientRef}</td>
              <td>{t.service}</td>
              <td>{t.bed}</td>
              <td><Status t={t} />{t.warning ? ` ⚠ ${t.warning}` : ""}{t.reason ? ` — ${t.reason}` : ""}</td>
              <td>{t.unit ?? t.receipt?.unit ?? ""}</td>
              <td>
                {canSend && !suspended && t.status === "needs_info" && (
                  <button onClick={() => {
                    const consentRef = prompt("consent ref");
                    const report = prompt("report summary");
                    if (consentRef !== null && report !== null) run({ action: "info", id: t.id, consentRef, report });
                  }}>send info</button>
                )}
                {canSend && !suspended && t.status === "accepted" && (
                  <button onClick={() => {
                    const eta = Number(prompt("ETA minutes", "30"));
                    if (eta) run({ action: "depart", id: t.id, etaMinutes: eta });
                  }}>depart</button>
                )}
                {canSend && !suspended && t.status === "en_route" && (
                  <button onClick={() => {
                    const eta = Number(prompt("new ETA minutes"));
                    if (eta) run({ action: "eta", id: t.id, etaMinutes: eta });
                  }}>update ETA</button>
                )}
                {canSend && !suspended && !["handed_over", "rejected", "cancelled"].includes(t.status) && (
                  <button onClick={() => {
                    const reason = prompt("cancel reason");
                    if (reason !== null) run({ action: "cancel", id: t.id, reason });
                  }}>cancel</button>
                )}
              </td>
            </tr>
          ))}
          {view.outgoing.transfers.length === 0 && <tr><td colSpan={8}>No outgoing referrals</td></tr>}
        </tbody>
      </table>

      <h2>Incoming referrals</h2>
      <table border={1} cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <thead><tr><th>ID</th><th>From</th><th>Patient</th><th>Service</th><th>Bed</th><th>Status</th><th>Unit</th><th>Actions</th></tr></thead>
        <tbody>
          {view.transfers.map(t => (
            <tr key={t.id}>
              <td>{t.id}</td>
              <td>{t.receiver ? "" : String((t as unknown as { from?: string }).from ?? "").replace(/^https?:\/\//, "").split("/")[0]}</td>
              <td>{t.patientRef}<br /><small>{t.warning ? `⚠ ${t.warning} ` : ""}{t.missing?.length ? `missing: ${t.missing.join(", ")}` : ""}{t.reason ? ` — ${t.reason}` : ""}</small></td>
              <td>{t.service}</td>
              <td>{t.bed}</td>
              <td><Status t={t} /></td>
              <td>{t.unit ?? t.receipt?.unit ?? ""}</td>
              <td>
                {canDecide && !suspended && ["awaiting_clinician", "expired", "revoked"].includes(t.status) && (
                  <>
                    <button onClick={() => {
                      const reason = prompt("question for the referrer");
                      if (reason) run({ action: "ask", id: t.id, reason });
                    }}>ask</button>{" "}
                    <button onClick={() => { setPick({ id: t.id, mode: "accept" }); setBedChoice(""); setSpecialistConfirmed(false); }}>accept</button>{" "}
                    <button onClick={() => {
                      const reason = prompt("rejection reason");
                      if (reason) run({ action: "reject", id: t.id, reason });
                    }}>reject</button>
                  </>
                )}
                {canDecide && !suspended && t.status === "accepted" && (
                  <button onClick={() => run({ action: "revoke", id: t.id, reason: "revoked by receiving clinician" })}>revoke</button>
                )}{" "}
                {canDecide && !suspended && t.status === "en_route" && (
                  <button onClick={() => run({ action: "revoke", id: t.id, reason: "revoked in transit" })}>revoke</button>
                )}{" "}
                {canDecide && ["accepted", "en_route"].includes(t.status) && (
                  <button onClick={() => run({ action: "arrive", id: t.id })}>arrived</button>
                )}
                {canDecide && ["expired", "revoked"].includes(t.status) && (
                  <button onClick={() => { setPick({ id: t.id, mode: "arrive" }); setBedChoice(""); setSpecialistConfirmed(false); }}>arrived</button>
                )}
                {canDecide && t.status === "arrived" && <button onClick={() => run({ action: "handover", id: t.id })}>handed over</button>}
              </td>
            </tr>
          ))}
          {picking && (
            <tr>
              <td colSpan={8}>
                choose a free bed for {picking.id}:{" "}
                <select value={bedChoice} onChange={e => setBedChoice(e.target.value)}>
                  {pick?.mode === "accept" && <option value="">auto-assign</option>}
                  {pickableBeds(picking).map(b => (
                    <option key={b.id} value={b.id}>{b.code}{b.path?.length ? ` — ${b.path.join(" / ")}` : ""}</option>
                  ))}
                </select>{" "}
                {pick?.mode === "accept" && (
                  <label>
                    <input
                      type="checkbox"
                      checked={specialistConfirmed}
                      onChange={e => setSpecialistConfirmed(e.target.checked)}
                    />{" "}
                    I confirm specialist review
                  </label>
                )}{" "}
                <button
                  disabled={(pick!.mode === "arrive" && !bedChoice) || (pick!.mode === "accept" && !specialistConfirmed)}
                  title={pick!.mode === "arrive" && !bedChoice ? "a lapsed acceptance needs an explicit free bed" : undefined}
                  onClick={() => {
                    const bedId = bedChoice || undefined;
                    const mode = pick!.mode;
                    const confirmed = specialistConfirmed;
                    setPick(null); setBedChoice(""); setSpecialistConfirmed(false);
                    if (mode === "accept") run({ action: "accept", id: picking.id, specialistConfirmed: confirmed, bedId });
                    else run({ action: "arrive", id: picking.id, bedId });
                  }}
                >
                  confirm
                </button>{" "}
                <button onClick={() => { setPick(null); setBedChoice(""); setSpecialistConfirmed(false); }}>cancel</button>
              </td>
            </tr>
          )}
          {view.transfers.length === 0 && <tr><td colSpan={8}>No incoming referrals</td></tr>}
        </tbody>
      </table>

      <Assistant orgId={orgId} />
    </main>
  );
}
