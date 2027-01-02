"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/components/auth";

type Node = { id: string; parentId: string | null; type: string; name: string };
type Resource = { id: string; nodeId: string; kind: string; label: string; mode?: string; active: boolean; type?: string; capacity?: number; quantity?: number; hours?: { days: number[]; open: number; close: number } | "always" };
type Asset = {
  id: string; assetTag: string; equipment: string; resourceId?: string; nodeId?: string;
  manufacturer?: string; model?: string; serial?: string; department?: string;
  capabilities: string[]; location?: string; status: string; condition?: string;
  lastInspectionAt?: number; nextMaintenanceAt?: number; maintenanceUntil?: number; responsible?: string;
};
type Ops = {
  catalogue: { code: string; kind: string; label: string; parent: string }[];
  resourceState: { resourceId: string; status: string; usable?: number; updatedAt: number; updatedBy: string }[];
  teams: { id: string; specialty: string; nodeIds: string[]; members: string[] }[];
  onCall: { id: string; teamId: string; member: string; fromAt: number; toAt: number }[];
  shifts: { nodeId: string; shift: string; nurses: number; maxRatio: number; startMin?: number; endMin?: number; days?: number[]; members?: string[]; supervisor?: string; effectiveFrom?: number; effectiveTo?: number }[];
  staff: { email: string; specialty: string; status: string; credentialRef?: string; expiresAt?: number }[];
  assets: Asset[];
  holds: { id: string; transferId: string; kind: string; refId: string; qty?: number; detail?: string; startAt?: number; endAt?: number; expiresAt: number; createdBy?: string; confirmedBy?: string; releasedBy?: string }[];
  audit: { seq: number; at: number; actor: string; action: string }[];
  members: { email: string; roles: string[] }[];
};

const input = { marginRight: "0.3rem" } as const;
const btn = { marginRight: "0.3rem", fontSize: "0.85em" } as const;

export function OpsPanel(props: { orgId: string; nodes: Node[]; resources: Resource[]; run: (fn: () => Promise<unknown>) => void }) {
  const { orgId, nodes, resources } = props;
  const [ops, setOps] = useState<Ops | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(0);

  const load = useCallback(() => {
    api(`/api/orgs/${orgId}/ops`).then(o => { setOps(o); setNow(Date.now()); }).catch(e => setError((e as Error).message));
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

      <h3>Resource scheduling</h3>
      <p style={{ color: "#666", fontSize: "0.85em" }}>
        Live state, operating hours and active reservations per resource. Session resources hold a time window; quantity pools hold a count.
      </p>
      <ul>
        {resources.filter(r => r.active).map(r => {
          const st = stateOf(r.id);
          const resHolds = ops.holds.filter(h => h.kind === "resource" && h.refId === r.id);
          const assetHolds = ops.holds.filter(h => h.kind === "resource" && ops.assets.some(a => a.id === h.refId && a.resourceId === r.id));
          const linkedAssets = ops.assets.filter(a => a.resourceId === r.id);
          return (
            <li key={r.id} style={{ marginBottom: "0.4rem" }}>
              <strong>{r.label}</strong>{" "}
              <span style={{ color: "#666" }}>({r.kind}{r.mode ? `/${r.mode}` : ""}{r.type && r.type !== r.kind ? ` · ${r.type}` : ""})</span>{" "}
              <small>{pathOf(r.nodeId)}</small>
              {r.hours && r.hours !== "always" && (
                <span style={{ color: "#666" }}> · hours {r.hours.days.map(d => ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][d]).join("")} {Math.floor(r.hours.open/60)}:{String(r.hours.open%60).padStart(2,"0")}–{Math.floor(r.hours.close/60)}:{String(r.hours.close%60).padStart(2,"0")}</span>
              )}
              {" "}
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
              {linkedAssets.length > 0 && (
                <span style={{ color: "#666" }}> · {linkedAssets.filter(a => a.status === "available").length}/{linkedAssets.length} assets available</span>
              )}
              {(resHolds.length > 0 || assetHolds.length > 0) && (
                <ul style={{ margin: "0.2rem 0 0 1.2rem", fontSize: "0.85em" }}>
                  {[...resHolds, ...assetHolds].sort((a, b) => (a.startAt ?? 0) - (b.startAt ?? 0)).map(h => (
                    <li key={h.id}>
                      {h.startAt && h.endAt
                        ? `reserved ${new Date(h.startAt).toLocaleString()} → ${new Date(h.endAt).toLocaleString()}`
                        : "held (no window)"}
                      {" "}· transfer {h.transferId} · until {new Date(h.expiresAt).toLocaleString()}
                      {h.createdBy ? ` · by ${h.createdBy}` : ""}
                    </li>
                  ))}
                </ul>
              )}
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
            {nodeName(s.nodeId)} {s.shift}: {s.nurses} nurses, max {s.maxRatio}:1
            {s.startMin !== undefined && s.endMin !== undefined && (
              <span style={{ color: "#666" }}> · {Math.floor(s.startMin/60)}:{String(s.startMin%60).padStart(2,"0")}–{Math.floor(s.endMin/60)}:{String(s.endMin%60).padStart(2,"0")}</span>
            )}
            {s.days?.length ? <span style={{ color: "#666" }}> · {s.days.map(d => ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][d]).join("")}</span> : null}
            {s.supervisor ? <span style={{ color: "#666" }}> · sup {s.supervisor}</span> : null}
            {s.effectiveFrom || s.effectiveTo ? <span style={{ color: "#666" }}> · {s.effectiveFrom ? new Date(s.effectiveFrom).toLocaleDateString() : "…"}→{s.effectiveTo ? new Date(s.effectiveTo).toLocaleDateString() : "…"}</span> : null}
            {" "}
            <button style={btn} onClick={() => act({ action: "shift.delete", nodeId: s.nodeId, shift: s.shift })}>remove</button>
          </li>
        ))}
        {!ops.shifts.length && <li>None configured — staffing is unverified</li>}
      </ul>
      <ShiftForm nodes={nodes} act={act} />

      <h3>Specialist credentials</h3>
      <ul>
        {ops.staff.map((c, i) => (
          <li key={i}>
            {c.email} — {c.specialty}: <strong>{c.status}</strong>
            {c.credentialRef ? ` (${c.credentialRef})` : ""}
            {c.expiresAt ? ` · expires ${new Date(c.expiresAt).toLocaleDateString()}` : ""}{" "}
            <button style={btn} onClick={() => act({ action: "staff.delete", email: c.email, specialty: c.specialty })}>remove</button>
          </li>
        ))}
        {!ops.staff.length && <li>None recorded — specialists cannot satisfy on-call coverage until a verified credential exists</li>}
      </ul>
      <StaffForm members={ops.members} act={act} />

      <h3>Equipment assets</h3>
      <p style={{ color: "#666", fontSize: "0.85em" }}>
        Individual inventoried items. Only assets with status <em>available</em> outside a maintenance window count toward feasibility.
      </p>
      <ul>
        {ops.assets.map(a => (
          <li key={a.id} style={{ marginBottom: "0.25rem" }}>
            <strong>{a.assetTag}</strong> — {a.equipment}
            {a.manufacturer ? ` · ${a.manufacturer}` : ""}{a.model ? ` ${a.model}` : ""}
            {a.serial ? ` · s/n ${a.serial}` : ""}
            {a.department ? ` · ${a.department}` : ""}
            {a.location ? ` · ${a.location}` : ""}
            {" "}· <strong style={{ color: a.status === "available" ? "#060" : "#c00" }}>{a.status}</strong>
            {a.condition ? ` · ${a.condition}` : ""}
            {a.nextMaintenanceAt ? ` · svc due ${new Date(a.nextMaintenanceAt).toLocaleDateString()}` : ""}
            {a.maintenanceUntil && a.maintenanceUntil > now ? ` · down until ${new Date(a.maintenanceUntil).toLocaleDateString()}` : ""}
            {" "}
            <select
              value={a.status}
              onChange={e => act({ action: "asset.put", id: a.id, assetTag: a.assetTag, equipment: a.equipment, resourceId: a.resourceId, nodeId: a.nodeId, manufacturer: a.manufacturer, model: a.model, serial: a.serial, department: a.department, capabilities: a.capabilities, location: a.location, status: e.target.value, condition: a.condition, lastInspectionAt: a.lastInspectionAt, nextMaintenanceAt: a.nextMaintenanceAt, maintenanceUntil: a.maintenanceUntil, responsible: a.responsible })}
              style={{ fontSize: "0.8em" }}
            >
              {["available", "in_use", "maintenance", "out_of_service", "retired"].map(s => <option key={s} value={s}>{s}</option>)}
            </select>{" "}
            <button style={btn} onClick={() => act({ action: "asset.delete", id: a.id })}>remove</button>
          </li>
        ))}
        {!ops.assets.length && <li>None registered</li>}
      </ul>
      <AssetForm nodes={nodes} resources={resources} act={act} />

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
              <li key={h.id}>
                {h.kind} {h.refId}{h.detail ? ` (${h.detail})` : ""} — transfer {h.transferId}
                {h.startAt && h.endAt ? ` reserved ${new Date(h.startAt).toLocaleString()} → ${new Date(h.endAt).toLocaleString()}` : ""}
                {" "}until {new Date(h.expiresAt).toLocaleString()}
                {h.createdBy ? ` · reserved by ${h.createdBy}` : ""}
                {" "}
                <button style={btn} onClick={() => act({ action: "hold.release", id: h.id })}>release</button>
              </li>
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

function StaffForm(props: { members: Ops["members"]; act: (b: Record<string, unknown>) => Promise<unknown> }) {
  const { members, act } = props;
  const [f, setF] = useState({ email: "", specialty: "", status: "verified", credentialRef: "", expiresAt: "" });
  const toMs = (v: string) => (v ? new Date(v).getTime() : undefined);
  return (
    <p style={{ fontSize: "0.9em" }}>
      <select value={f.email} onChange={e => setF({ ...f, email: e.target.value })} style={input}>
        <option value="">clinician…</option>
        {members.filter(m => m.roles.includes("clinician")).map(m => <option key={m.email} value={m.email}>{m.email}</option>)}
      </select>
      <input placeholder="specialty" value={f.specialty} onChange={e => setF({ ...f, specialty: e.target.value })} style={input} />
      <select value={f.status} onChange={e => setF({ ...f, status: e.target.value })} style={input}>
        {["verified", "unverified", "expired", "revoked"].map(s => <option key={s} value={s}>{s}</option>)}
      </select>
      <input placeholder="credential ref" value={f.credentialRef} onChange={e => setF({ ...f, credentialRef: e.target.value })} style={input} />
      expires <input type="datetime-local" value={f.expiresAt} onChange={e => setF({ ...f, expiresAt: e.target.value })} style={input} />
      <button
        style={btn}
        onClick={() => act({
          action: "staff.put", email: f.email, specialty: f.specialty, status: f.status,
          credentialRef: f.credentialRef || undefined, expiresAt: toMs(f.expiresAt),
        })}
      >
        Record credential
      </button>
    </p>
  );
}

function ShiftForm(props: { nodes: Node[]; act: (b: Record<string, unknown>) => Promise<unknown> }) {
  const { nodes, act } = props;
  const [f, setF] = useState({ nodeId: "", shift: "day", nurses: "", maxRatio: "4", custom: false, start: "", end: "", days: [] as number[], supervisor: "", members: "", effectiveFrom: "", effectiveTo: "" });
  const toMin = (v: string) => {
    if (!v) return undefined;
    const [h, m] = v.split(":").map(Number);
    return h * 60 + (m || 0);
  };
  const toMs = (v: string) => (v ? new Date(v).getTime() : undefined);
  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return (
    <div style={{ fontSize: "0.9em" }}>
      <p>
        <select value={f.nodeId} onChange={e => setF({ ...f, nodeId: e.target.value })} style={input}>
          <option value="">unit…</option>
          {nodes.filter(n => n.type === "unit" || n.type === "ward").map(n => <option key={n.id} value={n.id}>{n.name}</option>)}
        </select>
        <input placeholder="shift name" value={f.shift} onChange={e => setF({ ...f, shift: e.target.value })} style={{ ...input, width: "6rem" }} />
        nurses <input value={f.nurses} onChange={e => setF({ ...f, nurses: e.target.value })} style={{ ...input, width: "4rem" }} />
        max ratio <input value={f.maxRatio} onChange={e => setF({ ...f, maxRatio: e.target.value })} style={{ ...input, width: "4rem" }} />:1{" "}
        <label><input type="checkbox" checked={f.custom} onChange={e => setF({ ...f, custom: e.target.checked })} /> custom window</label>{" "}
        <button style={btn} onClick={() => act({
          action: "shift.put", nodeId: f.nodeId, shift: f.shift, nurses: Number(f.nurses), maxRatio: Number(f.maxRatio),
          startMin: f.custom ? toMin(f.start) : undefined, endMin: f.custom ? toMin(f.end) : undefined,
          days: f.custom && f.days.length ? f.days : undefined,
          supervisor: f.supervisor || undefined,
          members: f.members ? f.members.split(",").map(s => s.trim()).filter(Boolean) : undefined,
          effectiveFrom: toMs(f.effectiveFrom), effectiveTo: toMs(f.effectiveTo),
        })}>
          Set shift
        </button>
      </p>
      {f.custom && (
        <p>
          {DAYS.map((d, i) => (
            <label key={d} style={{ marginRight: "0.3rem" }}>
              <input type="checkbox" checked={f.days.includes(i)} onChange={e => setF({ ...f, days: e.target.checked ? [...f.days, i] : f.days.filter(x => x !== i) })} />
              {d}
            </label>
          ))}{" "}
          <input type="time" value={f.start} onChange={e => setF({ ...f, start: e.target.value })} />–
          <input type="time" value={f.end} onChange={e => setF({ ...f, end: e.target.value })} />
          <span style={{ color: "#666" }}> (blank days = every day; end before start = overnight)</span>
        </p>
      )}
      <p>
        supervisor <input value={f.supervisor} onChange={e => setF({ ...f, supervisor: e.target.value })} style={input} />
        nurses (emails) <input value={f.members} onChange={e => setF({ ...f, members: e.target.value })} placeholder="a@x, b@y" style={input} />
        effective <input type="datetime-local" value={f.effectiveFrom} onChange={e => setF({ ...f, effectiveFrom: e.target.value })} style={input} />–
        <input type="datetime-local" value={f.effectiveTo} onChange={e => setF({ ...f, effectiveTo: e.target.value })} style={input} />
      </p>
    </div>
  );
}

function AssetForm(props: { nodes: Node[]; resources: Resource[]; act: (b: Record<string, unknown>) => Promise<unknown> }) {
  const { nodes, resources, act } = props;
  const [f, setF] = useState({
    assetTag: "", equipment: "", manufacturer: "", model: "", serial: "", department: "",
    location: "", nodeId: "", resourceId: "", status: "available", condition: "", nextMaintenanceAt: "", maintenanceUntil: "", responsible: "",
  });
  const toMs = (v: string) => (v ? new Date(v).getTime() : undefined);
  const nodePath = (nodeId: string): string => {
    const names: string[] = [];
    let n = nodes.find(x => x.id === nodeId);
    const seen = new Set<string>();
    while (n && !seen.has(n.id)) { seen.add(n.id); names.unshift(n.name); n = n.parentId ? nodes.find(x => x.id === n!.parentId) : undefined; }
    return names.join(" / ");
  };
  return (
    <div style={{ fontSize: "0.9em" }}>
      <p>
        tag <input placeholder="VEN-001" value={f.assetTag} onChange={e => setF({ ...f, assetTag: e.target.value })} style={input} />
        equipment <input placeholder="ventilator / code" value={f.equipment} onChange={e => setF({ ...f, equipment: e.target.value })} style={input} />
        mfr <input value={f.manufacturer} onChange={e => setF({ ...f, manufacturer: e.target.value })} style={input} />
        model <input value={f.model} onChange={e => setF({ ...f, model: e.target.value })} style={input} />
      </p>
      <p>
        serial <input value={f.serial} onChange={e => setF({ ...f, serial: e.target.value })} style={input} />
        dept <input value={f.department} onChange={e => setF({ ...f, department: e.target.value })} style={input} />
        location <input value={f.location} onChange={e => setF({ ...f, location: e.target.value })} style={input} />
        responsible <input value={f.responsible} onChange={e => setF({ ...f, responsible: e.target.value })} style={input} />
      </p>
      <p>
        <select value={f.nodeId} onChange={e => setF({ ...f, nodeId: e.target.value, resourceId: "" })} style={input}>
          <option value="">no unit (hospital-wide)</option>
          {nodes.map(n => <option key={n.id} value={n.id}>{nodePath(n.id)} ({n.type})</option>)}
        </select>
        <select value={f.resourceId} onChange={e => setF({ ...f, resourceId: e.target.value })} style={input}>
          <option value="">no resource link</option>
          {resources.filter(r => r.active && (!f.nodeId || r.nodeId === f.nodeId)).map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
        </select>
        status <select value={f.status} onChange={e => setF({ ...f, status: e.target.value })} style={input}>
          {["available", "in_use", "maintenance", "out_of_service", "retired"].map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        condition <input value={f.condition} onChange={e => setF({ ...f, condition: e.target.value })} style={input} />
      </p>
      <p>
        next service <input type="datetime-local" value={f.nextMaintenanceAt} onChange={e => setF({ ...f, nextMaintenanceAt: e.target.value })} style={input} />
        down until <input type="datetime-local" value={f.maintenanceUntil} onChange={e => setF({ ...f, maintenanceUntil: e.target.value })} style={input} />
        <button
          style={btn}
          onClick={() => act({
            action: "asset.put", assetTag: f.assetTag, equipment: f.equipment,
            manufacturer: f.manufacturer || undefined, model: f.model || undefined, serial: f.serial || undefined,
            department: f.department || undefined, location: f.location || undefined, responsible: f.responsible || undefined,
            nodeId: f.nodeId || undefined, resourceId: f.resourceId || undefined, status: f.status,
            condition: f.condition || undefined, nextMaintenanceAt: toMs(f.nextMaintenanceAt), maintenanceUntil: toMs(f.maintenanceUntil),
          }).then(() => setF({ ...f, assetTag: "", equipment: "", serial: "", model: "", manufacturer: "", department: "", location: "", responsible: "", condition: "", nextMaintenanceAt: "", maintenanceUntil: "" }))}
        >
          Register asset
        </button>
      </p>
    </div>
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
