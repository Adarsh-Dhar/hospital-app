"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, SignInButton, useOrgs } from "@/components/auth";

type Pending = {
  id: string; name: string; legalName: string; registrationNo: string;
  city: string; domain: string; status: string; createdAt?: number;
  verification: { status: string; by: string; reason: string; at: number }[];
  documents: { id: string; name: string; size: number; uploadedBy: string; at: number }[];
};

export default function Verification() {
  const { orgs, reload } = useOrgs();
  const [list, setList] = useState<Pending[] | null>(null);
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api("/api/admin/orgs").then(setList).catch(e => {
      setError((e as Error).message);
      setDenied(true);
    });
  }, []);
  useEffect(load, [load]);

  const decide = (id: string, decision: string) => {
    const reason = prompt(`${decision} — reason (recorded)`);
    if (!reason) return;
    api(`/api/orgs/${id}/verify`, { decision, reason })
      .then(load)
      .catch(e => setError((e as Error).message));
  };

  return (
    <main>
      <p><Link href="/">← Network</Link></p>
      <h1>Hospital verification</h1>
      {error && <p style={{ color: "crimson" }}>{error}</p>}
      {!orgs ? (
        <SignInButton onDone={reload} />
      ) : denied ? (
        <p>Platform administrator access required.</p>
      ) : list === null ? (
        <p>Loading…</p>
      ) : (
        <table border={1} cellPadding={6} style={{ borderCollapse: "collapse" }}>
          <thead>
            <tr><th>Hospital</th><th>Reg no</th><th>Domain</th><th>City</th><th>Status</th><th>Documents</th><th>History</th><th>Actions</th></tr>
          </thead>
          <tbody>
            {list.map(o => (
              <tr key={o.id}>
                <td>{o.name}<br /><small>{o.legalName}</small></td>
                <td>{o.registrationNo}</td>
                <td>{o.domain}</td>
                <td>{o.city}</td>
                <td>{o.status}</td>
                <td>
                  {(o.documents ?? []).map(d => (
                    <div key={d.id}>
                      <a href={`/api/orgs/${o.id}/documents/${d.id}`}>{d.name}</a>
                      <br /><small>{Math.ceil(d.size / 1024)} KB · {d.uploadedBy}</small>
                    </div>
                  ))}
                  {!(o.documents ?? []).length && <small>none</small>}
                </td>
                <td>
                  {o.verification.slice(-2).map((v, i) => (
                    <div key={i}><small>{v.status} by {v.by}: {v.reason}</small></div>
                  ))}
                </td>
                <td>
                  {o.status === "pending_verification" && (
                    <>
                      <button onClick={() => decide(o.id, "verify")}>approve</button>{" "}
                      <button onClick={() => decide(o.id, "reject")}>reject</button>
                    </>
                  )}
                  {o.status === "rejected" && <button onClick={() => decide(o.id, "verify")}>reconsider</button>}
                  {o.status === "verified" && <button onClick={() => decide(o.id, "suspend")}>suspend</button>}
                  {o.status === "suspended" && <button onClick={() => decide(o.id, "reinstate")}>reinstate</button>}
                </td>
              </tr>
            ))}
            {list.length === 0 && <tr><td colSpan={8}>No hospitals registered</td></tr>}
          </tbody>
        </table>
      )}
    </main>
  );
}
