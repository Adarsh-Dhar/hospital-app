"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, SignInButton, useOrgs } from "@/components/auth";
import { HospitalNav } from "@/components/nav";

type Config = {
  name: string; status: string; services: string[]; partners: string[];
  members: Record<string, { role: string; nodeId?: string }[]>;
  details?: { legalName: string; registrationNo: string; city: string; domain: string };
};
type Doc = { id: string; name: string; size: number; uploadedBy: string; at: number };
type Structure = { published: { version: number; nodeCount: number; bedCount: number } | null };

const STRUCTURE_ROLES = ["owner", "admin", "structure_manager"];

export default function Dashboard() {
  const { orgId } = useParams<{ orgId: string }>();
  const { orgs, reload } = useOrgs();
  const [config, setConfig] = useState<Config | null>(null);
  const [structure, setStructure] = useState<Structure | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [details, setDetails] = useState({ name: "", legalName: "", registrationNo: "", city: "", domain: "" });
  const [docs, setDocs] = useState<Doc[] | null>(null);

  const me = orgs?.find(o => o.id === orgId);
  const canStructure = !!me?.roles.some(r => STRUCTURE_ROLES.includes(r));
  const isAdmin = !!me?.roles.some(r => r === "owner" || r === "admin");

  const load = useCallback(() => {
    api(`/api/orgs/${orgId}/config`).then(setConfig).catch(e => setError((e as Error).message));
    if (canStructure) api(`/api/orgs/${orgId}/structure`).then(setStructure).catch(() => setStructure(null));
    if (isAdmin) api<{ documents: Doc[] }>(`/api/orgs/${orgId}/documents`).then(j => setDocs(j.documents)).catch(() => setDocs([]));
  }, [orgId, canStructure, isAdmin]);
  useEffect(load, [load]);

  const runDoc = (docId: string, method: string) => {
    setError("");
    api(`/api/orgs/${orgId}/documents/${docId}`, undefined, method)
      .then(load)
      .catch(e => setError((e as Error).message));
  };

  if (!orgs) {
    return (
      <main>
        <SignInButton onDone={reload} />
      </main>
    );
  }
  if (!me) return <main>Not a member of this hospital. <Link href="/">Back</Link></main>;

  const checks: [string, boolean][] = [
    ["Hospital verified", config?.status === "verified"],
    ...(canStructure ? [["Structure published", !!structure?.published] as [string, boolean]] : []),
    ...(isAdmin ? [["Staff invited", Object.keys(config?.members ?? {}).length > 1] as [string, boolean]] : []),
    ["Referral partners added", (config?.partners.length ?? 0) > 0],
  ];

  return (
    <main>
      <HospitalNav orgId={orgId} />
      <h1>{config?.name ?? me.name}</h1>
      <p>
        Status: {config?.status ?? me.status} · Roles: {me.roles.join(", ")}
      </p>
      {error && <p style={{ color: "crimson" }}>{error}</p>}
      <h2>Setup checklist</h2>
      <ul>
        {checks.map(([label, ok]) => (
          <li key={label}>
            {ok ? "✅" : "⬜"} {label}
            {label === "Structure published" && structure?.published && (
              <> — v{structure.published.version} ({structure.published.nodeCount} units, {structure.published.bedCount} beds)</>
            )}
          </li>
        ))}
      </ul>
      <p>
        Services offered: {(config?.services ?? []).join(", ") || "none yet — publish a structure"}
      </p>
      {me.status === "pending_verification" && (
        <p>A platform administrator must verify the hospital before it can send or receive referrals.</p>
      )}

      {isAdmin && config?.details && (
        <section style={{ border: "1px solid #ccc", padding: "0.6rem", marginTop: "1rem", maxWidth: "30rem" }}>
          <h2>Hospital details</h2>
          {!editing ? (
            <p>
              <button
                onClick={() => {
                  setDetails({
                    name: config.name,
                    legalName: config.details!.legalName,
                    registrationNo: config.details!.registrationNo,
                    city: config.details!.city,
                    domain: config.details!.domain,
                  });
                  setEditing(true);
                }}
              >
                Edit details
              </button>
            </p>
          ) : (
            <form
              onSubmit={e => {
                e.preventDefault();
                setError("");
                api(`/api/orgs/${orgId}/config`, { details })
                  .then(() => { setEditing(false); load(); })
                  .catch(err => setError((err as Error).message));
              }}
            >
              {([["name", "Hospital name"], ["legalName", "Legal name"], ["registrationNo", "Registration number"], ["city", "City"], ["domain", "Email domain"]] as const).map(([k, label]) => (
                <p key={k}>
                  <label>{label}:{" "}
                    <input required value={details[k]} onChange={e => setDetails({ ...details, [k]: e.target.value })} style={{ width: "20rem" }} />
                  </label>
                </p>
              ))}
              <button>Save</button>{" "}
              <button type="button" onClick={() => setEditing(false)}>cancel</button>
              <p style={{ color: "#666", fontSize: "0.85em" }}>
                Changing the legal name or registration number sends the hospital back for verification.
              </p>
            </form>
          )}
        </section>
      )}

      {isAdmin && (
        <section style={{ border: "1px solid #ccc", padding: "0.6rem", marginTop: "1rem", maxWidth: "40rem" }}>
          <h2>Verification documents</h2>
          <p style={{ color: "#666", fontSize: "0.85em" }}>
            Upload licences or registration documents for the platform administrator to review.
          </p>
          <form
            onSubmit={e => {
              e.preventDefault();
              const input = e.currentTarget.elements.namedItem("file") as HTMLInputElement;
              const f = input.files?.[0];
              if (!f) return;
              setError("");
              const fd = new FormData();
              fd.append("file", f);
              fetch(`/api/orgs/${orgId}/documents`, { method: "POST", body: fd })
                .then(async r => {
                  const j = (await r.json().catch(() => ({}))) as { error?: string };
                  if (!r.ok) throw new Error(j.error || String(r.status));
                  input.value = "";
                  load();
                })
                .catch(err => setError((err as Error).message));
            }}
          >
            <input type="file" name="file" required />{" "}
            <button>Upload</button>
          </form>
          <ul>
            {(docs ?? []).map(d => (
              <li key={d.id}>
                <a href={`/api/orgs/${orgId}/documents/${d.id}`}>{d.name}</a>{" "}
                <small>({Math.ceil(d.size / 1024)} KB, by {d.uploadedBy})</small>{" "}
                <button onClick={() => runDoc(d.id, "DELETE")}>remove</button>
              </li>
            ))}
            {docs !== null && docs.length === 0 && <li>None uploaded</li>}
          </ul>
        </section>
      )}
    </main>
  );
}
