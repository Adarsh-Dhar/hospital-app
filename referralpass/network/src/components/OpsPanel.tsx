"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/components/auth";

type Node = { id: string; parentId: string | null; type: string; name: string };
type Resource = { id: string; nodeId: string; kind: string; label: string; mode?: string; active: boolean };
type Ops = {
  catalogue: { code: string; kind: string; label: string; parent: string }[];
  resourceState: { resourceId: string; status: string; usable?: number; updatedAt: number; updatedBy: string }[];
  teams: { id: string; specialty: string; nodeIds: string[]; members: string[] }[];
  onCall: { id: string; teamId: string; member: string; fromAt: number; toAt: number }[];
  shifts: { nodeId: string; shift: string; nurses: number; maxRatio: number }[];
  holds: { id: string; transferId: string; kind: string; refId: string; expiresAt: number }[];
  audit: { seq: number; at: number; actor: string; action: string }[];
  members: { email: string; roles: string[] }[];
};

const input = { marginRight: "0.3rem" } as const;
const btn = { marginRight: "0.3rem", fontSize: "0.85em" } as const;

export function OpsPanel(props: { orgId: string; nodes: Node[]; resources: Resource[]; run: (fn: () => Promise<unknown>) => void }) {
  const { orgId, nodes, resources } = props;
  const [ops, setOps] = useState<Ops | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api(`/api/orgs/${orgId}/ops`).then(setOps).catch(e => setError((e as Error).message));
  }, [orgId]);
  useEffect(load, [load]);

  const act = (body: Record<string, unknown>) =>
    api(`/api/orgs/${orgId}/ops`, body).then(load).catch(e => setError((e as Error).message));

  if (!ops) return <p>{error || "Loading…"}</p>;

  const pathOf = (nodeId: string): string => {
    const names: string[] = [];
    let n = nodes.find(x => x.id === nodeId);
    const seen = new Set<string>();
    while (n && !seen.has(n.id)) {
      seen.add(n.id);
      names.unshift(n.name);
      n = n.parentId ? nodes.find(x => x.id === n!.parentId) : undefined;
    }
    return names.join(" / ");
  };
  const nodeName = (id: string) => nodes.find(n => n.id === id)?.name ?? id;
  const stateOf = (resourceId: string) => ops.resourceState.find(r => r.resourceId === resourceId);

  return (
    <div>
      {error && <p style={{ color: "crimson" }}>{error}</p>}

      <h3>Live resource state</h3>
      <ul>
        {resources.filter(r => r.active).map(r => {
          const st = stateOf(r.id);
          return (
            <li key={r.id}>
              {r.label} <span style={{ color: "#666" }}>({r.kind}{r.mode ? `/${r.mode}` : ""})</span>{" "}
              <small>{pathOf(r.nodeId)}</small>{" "}
              status <input defaultValue={st?.status ?? "unknown"} id={`rs-${r.id}`} style={{ width: "7rem" }} />{" "}
              usable <input defaultValue={st?.usable ?? ""} id={`ru-${r.id}`} style={{ width: "4rem" }} />{" "}
              <button
                style={btn}
                onClick={() => {
                  const el = document.getElementById(`rs-${r.id}`) as HTMLInputElement;
                  const ue = document.getElementById(`ru-${r.id}`) as HTMLInputElement;
                  act({ action: "resource-state", resourceId: r.id, status: el.value, usable: ue.value === "" ? undefined : Number(ue.value) });
                }}
              >
                set
              </button>
              <span style={{ color: "#666" }}> {st ? `${st.status}${st.usable !== undefined ? ` (${st.usable} usable)` : ""} · ${st.updatedBy}` : "never confirmed"}</span>
            </li>
          );
        })}
        {!resources.some(r => r.active) && <li>No active resources</li>}
      </ul>

      <h3>Teams & on-call</h3>
      <ul>
        {ops.teams.map(t => (
          <li key={t.id}>
            <strong>{t.specialty}</strong> — {t.nodeIds.map(nodeName).join(", ") || "hospital-wide"} — {t.members.join(", ") || "no members"}{" "}
            <button style={btn} onClick={() => act({ action: "team.delete", id: t.id })}>remove</button>
          </li>
        ))}
        {!ops.teams.length && <li>None yet</li>}
      </ul>
      <TeamForm nodes={nodes} teams={ops.teams} members={ops.members} act={act} />
      <ul>
        {ops.onCall.map(o => (
          <li key={o.id}>
            {ops.teams.find(t => t.id === o.teamId)?.specialty ?? o.teamId}: {o.member},{" "}
            {new Date(o.fromAt).toLocaleString()} → {new Date(o.toAt).toLocaleString()}{" "}
            <button style={btn} onClick={() => act({ action: "oncall.delete", id: o.id })}>remove</button>
          </li>
        ))}
      </ul>
      <OnCallForm teams={ops.teams} act={act} />

      <h3>Nurse shifts</h3>
      <ul>
        {ops.shifts.map((s, i) => (
          <li key={i}>
            {nodeName(s.nodeId)} {s.shift}: {s.nurses} nurses, max {s.maxRatio}:1{" "}
            <button style={btn} onClick={() => act({ action: "shift.delete", nodeId: s.nodeId, shift: s.shift })}>remove</button>
          </li>
        ))}
        {!ops.shifts.length && <li>None configured — staffing is unverified</li>}
      </ul>
      <ShiftForm nodes={nodes} act={act} />

      <h3>Local catalogue</h3>
      <ul>
        {ops.catalogue.map(c => (
          <li key={c.code}>
            local:{c.code} ({c.kind}) → {c.parent} — {c.label}{" "}
            <button style={btn} onClick={() => act({ action: "catalogue.delete", code: c.code })}>remove</button>
          </li>
        ))}
        {!ops.catalogue.length && <li>None — only core codes are in use</li>}
      </ul>
      <CatalogueForm act={act} />

      {ops.holds.length > 0 && (
        <>
          <h3>Active holds</h3>
          <ul>
            {ops.holds.map(h => (
              <li key={h.id}>{h.kind} {h.refId} — transfer {h.transferId} until {new Date(h.expiresAt).toLocaleString()}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function TeamForm(props: { nodes: Node[]; teams: Ops["teams"]; members: Ops["members"]; act: (b: Record<string, unknown>) => Promise<unknown> }) {
  const { nodes, teams, members, act } = props;
  const [f, setF] = useState({ id: "", specialty: "", nodeId: "", members: [] as string[] });
  const toggle = (email: string) =>
    setF({ ...f, members: f.members.includes(email) ? f.members.filter(m => m !== email) : [...f.members, email] });
  return (
    <div style={{ fontSize: "0.9em" }}>
      <p>
        <input placeholder="team id" value={f.id} onChange={e => setF({ ...f, id: e.target.value })} style={input} />
        <input placeholder="specialty" value={f.specialty} onChange={e => setF({ ...f, specialty: e.target.value })} style={input} />
        <select value={f.nodeId} onChange={e => setF({ ...f, nodeId: e.target.value })} style={input}>
          <option value="">hospital-wide</option>
          {nodes.map(n => <option key={n.id} value={n.id}>{n.name} ({n.type})</option>)}
        </select>{" "}
        <button
          style={btn}
          onClick={() => act({
            action: "team.put", id: f.id, specialty: f.specialty,
            nodeIds: f.nodeId ? [f.nodeId] : [],
            members: f.members,
          }).then(() => setF({ id: "", specialty: "", nodeId: "", members: [] }))}
        >
          Add team
        </button>
      </p>
      <p>
        members:{" "}
        {members.length === 0 && <span style={{ color: "#666" }}>no staff yet — invite members first</span>}
        {members.map(m => (
          <label key={m.email} style={{ marginRight: "0.5rem" }} title={m.roles.join(", ")}>
            <input type="checkbox" checked={f.members.includes(m.email)} onChange={() => toggle(m.email)} />
            {m.email}
          </label>
        ))}
      </p>
      {teams.length > 0 && <p style={{ color: "#666" }}>{teams.map(t => t.id).join(", ")}</p>}
    </div>
  );
}

function OnCallForm(props: { teams: Ops["teams"]; act: (b: Record<string, unknown>) => Promise<unknown> }) {
  const { teams, act } = props;
  const [f, setF] = useState({ id: "", teamId: "", member: "", from: "", to: "" });
  const toMs = (v: string) => (v ? new Date(v).getTime() : NaN);
  const team = teams.find(t => t.id === f.teamId);
  return (
    <p style={{ fontSize: "0.9em" }}>
      <input placeholder="entry id" value={f.id} onChange={e => setF({ ...f, id: e.target.value })} style={input} />
      <select value={f.teamId} onChange={e => setF({ ...f, teamId: e.target.value, member: "" })} style={input}>
        <option value="">team…</option>
        {teams.map(t => <option key={t.id} value={t.id}>{t.specialty}</option>)}
      </select>
      <select value={f.member} onChange={e => setF({ ...f, member: e.target.value })} style={input}>
        <option value="">member…</option>
        {(team?.members ?? []).map(m => <option key={m} value={m}>{m}</option>)}
      </select>
      {f.teamId && !team?.members.length && <span style={{ color: "#666" }}> team has no members</span>}
      <input type="datetime-local" value={f.from} onChange={e => setF({ ...f, from: e.target.value })} style={input} />–
      <input type="datetime-local" value={f.to} onChange={e => setF({ ...f, to: e.target.value })} style={input} />
      <button
        style={btn}
        onClick={() => act({ action: "oncall.put", id: f.id, teamId: f.teamId, member: f.member, fromAt: toMs(f.from), toAt: toMs(f.to) })}
      >
        Add on-call
      </button>
    </p>
  );
}

function ShiftForm(props: { nodes: Node[]; act: (b: Record<string, unknown>) => Promise<unknown> }) {
  const { nodes, act } = props;
  const [f, setF] = useState({ nodeId: "", shift: "day", nurses: "", maxRatio: "4" });
  return (
    <p style={{ fontSize: "0.9em" }}>
      <select value={f.nodeId} onChange={e => setF({ ...f, nodeId: e.target.value })} style={input}>
        <option value="">unit…</option>
        {nodes.filter(n => n.type === "unit" || n.type === "ward").map(n => <option key={n.id} value={n.id}>{n.name}</option>)}
      </select>
      <select value={f.shift} onChange={e => setF({ ...f, shift: e.target.value })} style={input}>
        <option value="day">day</option>
        <option value="night">night</option>
      </select>
      nurses <input value={f.nurses} onChange={e => setF({ ...f, nurses: e.target.value })} style={{ ...input, width: "4rem" }} />
      max ratio <input value={f.maxRatio} onChange={e => setF({ ...f, maxRatio: e.target.value })} style={{ ...input, width: "4rem" }} />:1{" "}
      <button style={btn} onClick={() => act({ action: "shift.put", nodeId: f.nodeId, shift: f.shift, nurses: Number(f.nurses), maxRatio: Number(f.maxRatio) })}>
        Set shift
      </button>
    </p>
  );
}

function CatalogueForm(props: { act: (b: Record<string, unknown>) => Promise<unknown> }) {
  const { act } = props;
  const [f, setF] = useState({ code: "", kind: "service", label: "", parent: "cardiology" });
  return (
    <p style={{ fontSize: "0.9em" }}>
      code <input placeholder="slug" value={f.code} onChange={e => setF({ ...f, code: e.target.value })} style={input} />
      <select value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })} style={input}>
        {["service", "bed_category", "resource_type", "capability"].map(k => <option key={k} value={k}>{k}</option>)}
      </select>
      <input placeholder="label" value={f.label} onChange={e => setF({ ...f, label: e.target.value })} style={input} />
      core parent <input value={f.parent} onChange={e => setF({ ...f, parent: e.target.value })} style={input} />
      <button style={btn} onClick={() => act({ action: "catalogue.put", ...f })}>Add local code</button>
      <span style={{ color: "#666" }}> local codes are shown to partners under their core parent</span>
    </p>
  );
}
