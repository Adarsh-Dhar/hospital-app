"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { HospitalNav } from "@/components/nav";

type Hold = {
  id: string;
  transferId: string;
  kind: "bed" | "resource";
  refId: string;
  qty?: number;
  detail?: string;
  startAt?: number;
  endAt?: number;
  createdAt: number;
  expiresAt: number;
  releasedAt?: number;
};
type Asset = { id: string; assetTag?: string; equipment?: string; resourceId?: string; nodeId?: string };
type Resource = { id: string; nodeId: string; label: string; kind: string };
type Bed = { id: string; nodeId: string; code?: string; label?: string };
type NodeT = { id: string; name: string; parentId?: string };
type Ops = { holds: Hold[]; holdHistory?: Hold[]; assets: Asset[] };
type StructureData = { draft?: { nodes: NodeT[]; resources?: Resource[]; beds?: Bed[] } | null };

const fmt = (ms?: number) => (ms ? new Date(ms).toLocaleString() : "—");

function statusOf(h: Hold): string {
  const now = Date.now();
  if (h.releasedAt != null) return h.releasedAt >= h.expiresAt && h.expiresAt <= now ? "expired" : "released";
  if (h.expiresAt <= now) return "expired";
  return "held";
}

type Labels = {
  pathOf: (nodeId?: string) => string;
  labelOf: (h: Hold) => { label: string; nodeId?: string };
};

function ReservationTable({ list, orgId, labels, showRelease, busy, onRelease }: {
  list: Hold[];
  orgId: string;
  labels: Labels;
  showRelease: boolean;
  busy: string;
  onRelease: (id: string) => void;
}) {
  return (
    <table style={{ borderCollapse: "collapse", width: "100%", fontSize: "0.9em" }}>
      <thead>
        <tr>
          {["Resource", "Location", "Transfer", "Window", "Qty", "Hold expires", "Status", "Created"].map(h => (
            <th key={h} style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: "0.25rem 0.5rem" }}>{h}</th>
          ))}
          {showRelease && <th style={{ borderBottom: "1px solid #ccc" }} />}
        </tr>
      </thead>
      <tbody>
        {list.map(h => {
          const { label, nodeId } = labels.labelOf(h);
          return (
            <tr key={h.id}>
              <td style={{ padding: "0.25rem 0.5rem" }}>{label} <small style={{ color: "#666" }}>({h.kind})</small></td>
              <td style={{ padding: "0.25rem 0.5rem" }}>{labels.pathOf(nodeId)}</td>
              <td style={{ padding: "0.25rem 0.5rem" }}><a href={`/h/${orgId}/transfers`}>{h.transferId}</a></td>
              <td style={{ padding: "0.25rem 0.5rem" }}>{h.startAt ? `${fmt(h.startAt)} → ${fmt(h.endAt)}` : "—"}</td>
              <td style={{ padding: "0.25rem 0.5rem" }}>{h.qty ?? 1}</td>
              <td style={{ padding: "0.25rem 0.5rem" }}>{fmt(h.expiresAt)}</td>
              <td style={{ padding: "0.25rem 0.5rem" }}>{statusOf(h)}</td>
              <td style={{ padding: "0.25rem 0.5rem" }}>{fmt(h.createdAt)}</td>
              {showRelease && (
                <td style={{ padding: "0.25rem 0.5rem" }}>
                  <button disabled={busy === h.id} onClick={() => onRelease(h.id)}>release</button>
                </td>
              )}
            </tr>
          );
        })}
        {list.length === 0 && (
          <tr><td colSpan={showRelease ? 9 : 8} style={{ padding: "0.5rem", color: "#666" }}>None</td></tr>
        )}
      </tbody>
    </table>
  );
}

export default function ReservationsPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const [ops, setOps] = useState<Ops | null>(null);
  const [structure, setStructure] = useState<StructureData | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(() => {
    Promise.all([
      fetch(`/api/orgs/${orgId}/ops?history=1`).then(r => (r.ok ? r.json() : Promise.reject(new Error(`ops ${r.status}`)))),
      fetch(`/api/orgs/${orgId}/structure`).then(r => (r.ok ? r.json() : null)),
    ])
      .then(([o, s]) => {
        setOps(o);
        setStructure(s);
      })
      .catch(e => setError(String(e instanceof Error ? e.message : e)));
  }, [orgId]);

  useEffect(load, [load]);

  const release = async (id: string) => {
    setBusy(id);
    setError("");
    try {
      const res = await fetch(`/api/orgs/${orgId}/ops`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "hold.release", id }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `release failed (${res.status})`);
      load();
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy("");
    }
  };

  const draft = structure?.draft ?? null;
  const nodes = draft?.nodes ?? [];
  const resources = draft?.resources ?? [];
  const beds = draft?.beds ?? [];
  const assets = ops?.assets ?? [];
  const pathOf = (nodeId?: string): string => {
    const names: string[] = [];
    let n = nodes.find(x => x.id === nodeId);
    const seen = new Set<string>();
    while (n && !seen.has(n.id)) {
      seen.add(n.id);
      names.unshift(n.name);
      n = n.parentId ? nodes.find(x => x.id === n!.parentId) : undefined;
    }
    return names.join(" / ") || "—";
  };
  const labelOf = (h: Hold): { label: string; nodeId?: string } => {
    if (h.kind === "bed") {
      const b = beds.find(x => x.id === h.refId);
      return { label: b?.code ?? b?.label ?? h.detail ?? h.refId, nodeId: b?.nodeId };
    }
    const asset = assets.find(a => a.id === h.refId);
    if (asset) {
      const r = asset.resourceId ? resources.find(x => x.id === asset.resourceId) : undefined;
      return { label: asset.assetTag ?? asset.equipment ?? h.refId, nodeId: asset.nodeId ?? r?.nodeId };
    }
    const r = resources.find(x => x.id === h.refId);
    return { label: r?.label ?? h.detail ?? h.refId, nodeId: r?.nodeId };
  };
  const labels: Labels = { pathOf, labelOf };

  const rows = ops?.holdHistory ?? ops?.holds ?? [];
  const active = rows.filter(h => statusOf(h) === "held");
  const history = rows.filter(h => statusOf(h) !== "held");

  return (
    <main>
      <HospitalNav orgId={orgId} />
      <h1>Resource reservations</h1>
      <p style={{ color: "#666", fontSize: "0.9em" }}>
        Live commitments made by the hospital agent on behalf of incoming transfers. <em>held</em> is a temporary
        reservation while a decision is pending; releasing frees the resource immediately. Confirmed and in-use
        states live on the transfer itself — open the transfer for the full lifecycle.
      </p>
      {error && <p style={{ color: "crimson" }}>{error}</p>}
      {!ops && !error && <p>Loading…</p>}
      {ops && (
        <>
          <h2>Active ({active.length})</h2>
          <ReservationTable list={active} orgId={orgId} labels={labels} showRelease busy={busy} onRelease={release} />
          <h2>History ({history.length})</h2>
          <ReservationTable list={history} orgId={orgId} labels={labels} showRelease={false} busy={busy} onRelease={release} />
        </>
      )}
    </main>
  );
}
