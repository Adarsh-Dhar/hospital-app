"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, SignInButton, useOrgs } from "@/components/auth";
import { HospitalNav } from "@/components/nav";

type Bed = {
  id: string; code: string; category?: string; label?: string;
  nodeId: string; path: string[]; status: string; fresh: boolean; held: boolean; free: boolean;
};

export default function BedsPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const { orgs, reload } = useOrgs();
  const [data, setData] = useState<{ published: boolean; version?: number; beds: Bed[] } | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api(`/api/orgs/${orgId}/beds`).then(setData).catch(e => setError((e as Error).message));
  }, [orgId]);
  useEffect(load, [load]);

  const run = (fn: () => Promise<unknown>) => {
    setError("");
    fn().then(load).catch(e => setError((e as Error).message));
  };

  if (!orgs) return <main><SignInButton onDone={reload} /></main>;
  if (!data) return <main>{error || "Loading…"}</main>;

  const units = [...new Map(data.beds.map(b => [b.nodeId, b.path.join(" / ")])).entries()];

  return (
    <main>
      <HospitalNav orgId={orgId} />
      <h1>Beds</h1>
      {error && <p style={{ color: "crimson" }}>{error}</p>}
      {!data.published && <p>No published structure yet — <a href={`/h/${orgId}/structure`}>build one</a> first.</p>}
      {units.length > 0 && (
        <p>
          Confirm unit:{" "}
          {units.map(([nodeId, path]) => (
            <button key={nodeId} style={{ marginRight: "0.4rem" }} onClick={() => run(() => api(`/api/orgs/${orgId}/units/${nodeId}/confirm`, {}))}>
              {path}
            </button>
          ))}
        </p>
      )}
      <table border={1} cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <thead>
          <tr><th>Bed</th><th>Type</th><th>Unit</th><th>Status</th><th>Fresh</th><th>Held</th><th></th></tr>
        </thead>
        <tbody>
          {data.beds.map(b => (
            <tr key={b.id}>
              <td>{b.code}</td>
              <td>{b.label ?? b.category}</td>
              <td>{b.path.join(" / ")}</td>
              <td>
                <select
                  value={b.status}
                  onChange={e => run(() => api(`/api/orgs/${orgId}/beds/${b.id}/status`, { status: e.target.value }, "PATCH"))}
                >
                  {["unknown", "available", "occupied", "cleaning", "blocked"].map(s => <option key={s}>{s}</option>)}
                </select>
              </td>
              <td>{b.fresh ? "yes" : "stale"}</td>
              <td>{b.held ? "held" : ""}</td>
              <td>{b.free ? "free" : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p style={{ color: "#666" }}>Add or move beds in the <a href={`/h/${orgId}/structure`}>structure editor</a>.</p>
    </main>
  );
}
