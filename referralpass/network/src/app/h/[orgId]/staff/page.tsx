"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, SignInButton, useOrgs } from "@/components/auth";
import { HospitalNav } from "@/components/nav";

const ROLE_OPTIONS = ["admin", "structure_manager", "coordinator", "clinician", "bed_manager", "calendar_admin", "auditor"];

type Member = { role: string; nodeId?: string };
type Config = { members: Record<string, Member[]> };
type DraftMember = { role: string; nodeId: string };
type Invite = { id: string; email: string; role: string; nodeId?: string; pending: boolean; expiresAt: number };
type Structure = { draft: { nodes: { id: string; name: string; type: string }[] } | null };

export default function StaffPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const { orgs, reload } = useOrgs();
  const [config, setConfig] = useState<Config | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [structure, setStructure] = useState<Structure | null>(null);
  const [form, setForm] = useState({ email: "", role: "clinician", nodeId: "" });
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  const [editing, setEditing] = useState("");
  const [draft, setDraft] = useState<DraftMember[]>([]);

  const load = useCallback(() => {
    api(`/api/orgs/${orgId}/config`).then(setConfig).catch(e => setError((e as Error).message));
    api(`/api/orgs/${orgId}/invitations`).then(j => setInvites((j as { invitations: Invite[] }).invitations)).catch(() => {});
    api(`/api/orgs/${orgId}/structure`).then(setStructure).catch(() => {});
  }, [orgId]);
  useEffect(load, [load]);

  const run = (fn: () => Promise<unknown>) => {
    setError("");
    setLink("");
    fn().then(load).catch(e => setError((e as Error).message));
  };

  if (!orgs) return <main><SignInButton onDone={reload} /></main>;
  if (!config) return <main>{error || "Loading…"}</main>;

  const nodes = structure?.draft?.nodes ?? [];

  const startEdit = (email: string, ms: Member[]) => {
    setEditing(email);
    setDraft(ms.map(m => ({ role: m.role, nodeId: m.nodeId ?? "" })));
  };

  const unitOptions = (
    <>
      <option value="">hospital-wide</option>
      {nodes.map(n => <option key={n.id} value={n.id}>{n.name} ({n.type})</option>)}
    </>
  );

  return (
    <main>
      <HospitalNav orgId={orgId} />
      <h1>Staff</h1>
      {error && <p style={{ color: "crimson" }}>{error}</p>}

      <h2>Members</h2>
      <table border={1} cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <thead><tr><th>Email</th><th>Roles</th><th>Unit scope</th><th></th></tr></thead>
        <tbody>
          {Object.entries(config.members).map(([email, ms]) => (
            <tr key={email}>
              <td>{email}</td>
              <td>{ms.map(m => m.role).join(", ")}</td>
              <td>{ms.map(m => (m.nodeId ? nodes.find(n => n.id === m.nodeId)?.name ?? m.nodeId : "hospital-wide")).join("; ")}</td>
              <td>
                <button onClick={() => startEdit(email, ms)}>edit</button>{" "}
                <button onClick={() => run(() => api(`/api/orgs/${orgId}/config`, { member: { email, roles: [] } }))}>remove</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {editing && (
        <div style={{ border: "1px solid #ccc", padding: "0.6rem", margin: "0.6rem 0" }}>
          <h3>Roles &amp; units — {editing}</h3>
          {draft.map((m, i) => (
            <p key={i}>
              <select value={m.role} onChange={e => setDraft(draft.map((x, j) => j === i ? { ...x, role: e.target.value } : x))}>
                {ROLE_OPTIONS.map(r => <option key={r}>{r}</option>)}
              </select>{" "}
              <select value={m.nodeId} onChange={e => setDraft(draft.map((x, j) => j === i ? { ...x, nodeId: e.target.value } : x))}>
                {unitOptions}
              </select>{" "}
              <button onClick={() => setDraft(draft.filter((_, j) => j !== i))}>remove</button>
            </p>
          ))}
          <p>
            <select value="" onChange={e => e.target.value && setDraft([...draft, { role: e.target.value, nodeId: "" }])}>
              <option value="">+ add role…</option>
              {ROLE_OPTIONS.map(r => <option key={r}>{r}</option>)}
            </select>{" "}
            <button
              onClick={() =>
                run(async () => {
                  await api(`/api/orgs/${orgId}/config`, {
                    member: { email: editing, memberships: draft.map(m => ({ role: m.role, nodeId: m.nodeId || undefined })) },
                  });
                  setEditing("");
                })
              }
            >
              Save
            </button>{" "}
            <button onClick={() => setEditing("")}>cancel</button>
          </p>
        </div>
      )}

      <h2>Invite staff</h2>
      <p>
        <input placeholder="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} />{" "}
        <select value={form.role} onChange={e => setForm({ ...form, role: e.target.value })}>
          {ROLE_OPTIONS.map(r => <option key={r}>{r}</option>)}
        </select>{" "}
        <select value={form.nodeId} onChange={e => setForm({ ...form, nodeId: e.target.value })}>
          <option value="">hospital-wide</option>
          {nodes.map(n => <option key={n.id} value={n.id}>{n.name} ({n.type})</option>)}
        </select>{" "}
        <button
          onClick={() =>
            run(async () => {
              const j = await api(`/api/orgs/${orgId}/invitations`, { ...form, nodeId: form.nodeId || undefined });
              setLink(String((j as { link?: string }).link ?? ""));
            })
          }
        >
          Create invite link
        </button>
      </p>
      {link && (
        <p>
          Share this link (expires in 7 days): <code>{link}</code>{" "}
          <button onClick={() => navigator.clipboard?.writeText(link)}>copy</button>
        </p>
      )}

      <h3>Pending invitations</h3>
      <ul>
        {invites.filter(i => i.pending).map(i => (
          <li key={i.id}>
            {i.email} — {i.role}{i.nodeId ? ` @ ${nodes.find(n => n.id === i.nodeId)?.name ?? i.nodeId}` : ""}{" "}
            <button onClick={() => run(() => api(`/api/orgs/${orgId}/invitations/${i.id}`, undefined, "DELETE"))}>revoke</button>
          </li>
        ))}
        {invites.filter(i => i.pending).length === 0 && <li>None</li>}
      </ul>
    </main>
  );
}
