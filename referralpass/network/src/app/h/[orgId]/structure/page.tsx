"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, SignInButton, useOrgs } from "@/components/auth";
import { HospitalNav } from "@/components/nav";
import { BED_CATEGORIES, CAPABILITY_CODES, RESOURCE_KINDS, RESOURCE_MODES, SERVICE_CODES } from "@referralpass/protocol/vocab";
import { OpsPanel } from "@/components/OpsPanel";

type Node = { id: string; parentId: string | null; type: string; name: string; displayLabel?: string; code?: string; serviceCodes: string[]; active: boolean; order: number };
type BedType = { id: string; label: string; category: string };
type Bed = { id: string; nodeId: string; code: string; bedTypeId: string; capabilities?: string[]; active: boolean };
type Resource = { id: string; nodeId: string; kind: string; label: string; capacity: number; active: boolean; mode?: string; type?: string; capabilities?: string[]; quantity?: number; hours?: { days: number[]; open: number; close: number } | "always"; prepBufferMin?: number; cleanBufferMin?: number; turnoverBufferMin?: number; closedDays?: number[] };
type Offering = { id: string; nodeId: string; service: string; hours: unknown; needsTeam?: string; needsResources?: string[] };
type CatalogueEntry = { code: string; kind: string; label: string; parent: string };
type Structure = { version: number; revision: number; nodes: Node[]; bedTypes: BedType[]; beds: Bed[]; resources?: Resource[]; offerings?: Offering[] };
type Preview = { services: string[]; bedCategories: string[]; serviceCapabilities: Record<string, string[]> } | null;
type Draft = {
  draft: Structure | null;
  revision: number;
  published: { version: number; nodeCount: number; bedCount: number; structure?: Structure } | null;
  versions: number[];
  services: string[];
  bedCategories: string[];
  publishedPreview: Preview;
  draftPreview: Preview;
  catalogue: CatalogueEntry[];
  errors: string[];
};

// Core vocab plus the hospital's local catalogue codes (shown as local:<slug>).
const localCodes = (catalogue: CatalogueEntry[], kind: string) =>
  catalogue.filter(c => c.kind === kind).map(c => `local:${c.code}`);
const withLocal = (core: readonly string[], catalogue: CatalogueEntry[], kind: string) => [
  ...core,
  ...localCodes(catalogue, kind),
];

const LEVEL: Record<string, number> = { campus: 0, building: 1, floor: 2, department: 3, ward: 4, unit: 5, room: 6 };
const TYPES = Object.keys(LEVEL);
const childTypes = (parentType: string | null) =>
  TYPES.filter(t => parentType === null || LEVEL[t] > LEVEL[parentType]);

const btn = { marginRight: "0.4rem" } as const;

export default function StructurePage() {
  const { orgId } = useParams<{ orgId: string }>();
  const { orgs, reload } = useOrgs();
  const [data, setData] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");

  const load = useCallback(() => {
    api(`/api/orgs/${orgId}/structure`).then(setData).catch(e => setError((e as Error).message));
  }, [orgId]);
  useEffect(load, [load]);

  const run = (fn: () => Promise<unknown>) => {
    setError("");
    setMsg("");
    fn().then(load).catch(e => setError((e as Error).message));
  };

  if (!orgs) return <main><SignInButton onDone={reload} /></main>;
  if (!data) return <main>{error || "Loading…"}</main>;

  const draft = data.draft;
  const revision = data.revision;

  const childrenOf = (parentId: string | null) =>
    (draft?.nodes ?? []).filter(n => n.parentId === parentId).sort((a, b) => a.order - b.order);
  const bedsOf = (nodeId: string) => (draft?.beds ?? []).filter(b => b.nodeId === nodeId);
  const typeLabel = (id: string) => draft?.bedTypes.find(t => t.id === id)?.label ?? id;

  const addRoot = () =>
    run(() => api(`/api/orgs/${orgId}/structure/nodes`, { parentId: null, type: "campus", name: "Main campus", serviceCodes: [], revision }));

  // Search: keep nodes that match or have a matching descendant, plus all
  // their ancestors so the tree stays navigable.
  const q = query.trim().toLowerCase();
  const match = (n: Node): boolean =>
    !q || n.name.toLowerCase().includes(q) || n.type.includes(q) ||
    (n.displayLabel ?? "").toLowerCase().includes(q) || n.serviceCodes.some(c => c.includes(q));
  const visible = new Set<string>();
  if (draft && q) {
    const byId = new Map(draft.nodes.map(n => [n.id, n]));
    for (const n of draft.nodes) {
      if (!match(n)) continue;
      let cur: Node | undefined = n;
      const seen = new Set<string>();
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        visible.add(cur.id);
        cur = cur.parentId ? byId.get(cur.parentId) : undefined;
      }
    }
    // Matching nodes keep their whole subtree visible.
    const markSubtree = (id: string) => {
      for (const c of draft.nodes.filter(x => x.parentId === id)) { visible.add(c.id); markSubtree(c.id); }
    };
    for (const n of draft.nodes) if (match(n)) markSubtree(n.id);
  }
  const shownChildren = (parentId: string | null) =>
    childrenOf(parentId).filter(n => !q || visible.has(n.id));

  // Drag-and-drop: drop a node onto a valid parent (level above, not a
  // descendant) or onto the root zone for campuses.
  const dropOn = (targetId: string | null) => (e: React.DragEvent) => {
    e.preventDefault();
    const nodeId = e.dataTransfer.getData("text/plain");
    if (!nodeId || !draft) return;
    const node = draft.nodes.find(n => n.id === nodeId);
    if (!node) return;
    const target = targetId ? draft.nodes.find(n => n.id === targetId) : null;
    if (targetId && (!target || LEVEL[target.type] >= LEVEL[node.type])) {
      setError(`cannot move ${node.type} under ${target?.type ?? "that node"}`);
      return;
    }
    if (!targetId && node.type !== "campus") {
      setError("only campuses can sit at the root");
      return;
    }
    if ((node.parentId ?? null) === (targetId ?? null)) return;
    run(() => api(`/api/orgs/${orgId}/structure/nodes/${nodeId}`, { parentId: targetId, revision }, "PATCH"));
  };

  const selectedNode = selected ? draft?.nodes.find(n => n.id === selected) : undefined;

  return (
    <main style={{ display: "flex", gap: "1rem" }}>
      <div style={{ flex: 1, minWidth: 0 }}>
      <HospitalNav orgId={orgId} />
      <h1>Hospital structure</h1>
      {error && <p style={{ color: "crimson" }}>{error}</p>}
      {msg && <p>{msg}</p>}
      <p>
        Published: {data.published ? `v${data.published.version} (${data.published.nodeCount} units, ${data.published.bedCount} beds)` : "nothing yet"}
        {" · "}Services: {data.services.join(", ") || "none"}
      </p>
      {data.errors.length > 0 && (
        <div style={{ border: "1px solid #c00", padding: "0.5rem" }}>
          <strong>Draft problems:</strong>
          <ul>{data.errors.map(e => <li key={e}>{e}</li>)}</ul>
        </div>
      )}

      <p>
        <input
          placeholder="Search units, services, types…"
          value={query}
          onChange={e => setQuery(e.target.value)}
          style={{ width: "20rem" }}
        />
        {q && <span style={{ color: "#666" }}> {visible.size} match{visible.size === 1 ? "" : "es"}</span>}
      </p>

      {!draft || !draft.nodes.length ? (
        <p>
          No structure yet. <button onClick={addRoot}>Create main campus</button>
        </p>
      ) : (
        <>
          <div
            onDragOver={e => e.preventDefault()}
            onDrop={dropOn(null)}
            style={{ border: "1px dashed #bbb", padding: "0.3rem", marginBottom: "0.5rem", color: "#666", fontSize: "0.85em" }}
          >
            Drop a campus here to move it to the root
          </div>
          <Tree
            orgId={orgId}
            nodes={shownChildren(null)}
            allNodes={draft.nodes}
            depth={0}
            childrenOf={shownChildren}
            bedsOf={bedsOf}
            typeLabel={typeLabel}
            bedTypes={draft.bedTypes}
            offerings={draft.offerings ?? []}
            catalogue={data.catalogue ?? []}
            run={run}
            revision={revision}
            selected={selected}
            onSelect={setSelected}
            onDropNode={dropOn}
          />
        </>
      )}

      <p><button onClick={addRoot}>Add campus</button></p>
      <h2>Bed types</h2>
      <BedTypes orgId={orgId} bedTypes={draft?.bedTypes ?? []} catalogue={data.catalogue ?? []} run={run} revision={revision} />

      <h2>Resources</h2>
      <Resources orgId={orgId} nodes={draft?.nodes ?? []} resources={draft?.resources ?? []} catalogue={data.catalogue ?? []} run={run} revision={revision} />

      <h2>Operations</h2>
      <OpsPanel orgId={orgId} nodes={draft?.nodes ?? []} resources={draft?.resources ?? []} run={run} />

      <h2>Publish</h2>
      <button
        onClick={() =>
          run(async () => {
            const j = await api(`/api/orgs/${orgId}/structure/publish`, { revision });
            setMsg(`Published version ${(j as { version: number }).version}`);
          })
        }
      >
        Publish structure
      </button>
      {data.versions.length > 0 && <p>Versions: {data.versions.join(", ")}</p>}

      <Compare data={data} />
      <AgentPreview data={data} />
      </div>

      {selectedNode && draft && (
        <NodePanel
          orgId={orgId}
          node={selectedNode}
          allNodes={draft.nodes}
          childrenOf={childrenOf}
          bedsOf={bedsOf}
          offerings={draft.offerings ?? []}
          resources={draft.resources ?? []}
          catalogue={data.catalogue ?? []}
          revision={revision}
          run={run}
          onClose={() => setSelected("")}
        />
      )}
    </main>
  );
}

// Draft vs published: count deltas plus the capability codes the agent
// would advertise for each.
function Compare(props: { data: Draft }) {
  const { data } = props;
  const pub = data.published?.structure ?? null;
  const draft = data.draft;
  const [open, setOpen] = useState(false);
  if (!draft || !pub) return null;
  const count = (s: Structure | null, k: "nodes" | "beds" | "resources" | "offerings") => s?.[k]?.length ?? 0;
  const diff = (a: string[], b: string[]) => ({
    added: a.filter(x => !b.includes(x)),
    removed: b.filter(x => !a.includes(x)),
  });
  const svc = diff(data.draftPreview?.services ?? [], data.publishedPreview?.services ?? []);
  const caps = diff(
    Object.entries(data.draftPreview?.serviceCapabilities ?? {}).flatMap(([s, c]) => c.map(x => `${s}:${x}`)),
    Object.entries(data.publishedPreview?.serviceCapabilities ?? {}).flatMap(([s, c]) => c.map(x => `${s}:${x}`)),
  );
  const rows: [string, number, number][] = [
    ["units", count(draft, "nodes"), count(pub, "nodes")],
    ["beds", count(draft, "beds"), count(pub, "beds")],
    ["resources", count(draft, "resources"), count(pub, "resources")],
    ["offerings", count(draft, "offerings"), count(pub, "offerings")],
  ];
  return (
    <div style={{ border: "1px solid #ccc", padding: "0.5rem", marginTop: "1rem" }}>
      <button onClick={() => setOpen(!open)}>{open ? "▾" : "▸"} Draft vs published (v{data.published!.version})</button>
      {open && (
        <div style={{ marginTop: "0.5rem", fontSize: "0.9em" }}>
          <table style={{ borderCollapse: "collapse" }}>
            <thead><tr><th style={{ textAlign: "left", paddingRight: "1rem" }}> </th><th>draft</th><th>published</th></tr></thead>
            <tbody>
              {rows.map(([label, d, p]) => (
                <tr key={label}><td>{label}</td><td>{d}{d !== p ? " (changed)" : ""}</td><td>{p}</td></tr>
              ))}
            </tbody>
          </table>
          {(svc.added.length + svc.removed.length + caps.added.length + caps.removed.length) > 0 && (
            <div style={{ marginTop: "0.4rem" }}>
              <div>Services added: {svc.added.join(", ") || "—"} · removed: {svc.removed.join(", ") || "—"}</div>
              <div>Capabilities added: {caps.added.join(", ") || "—"} · removed: {caps.removed.join(", ") || "—"}</div>
            </div>
          )}
          {!svc.added.length && !svc.removed.length && !caps.added.length && !caps.removed.length && (
            <div style={{ color: "#060" }}>Draft advertises the same capabilities as the published version.</div>
          )}
        </div>
      )}
    </div>
  );
}

function Tree(props: {
  orgId: string;
  nodes: Node[];
  allNodes: Node[];
  depth: number;
  childrenOf: (id: string | null) => Node[];
  bedsOf: (id: string) => Bed[];
  typeLabel: (id: string) => string;
  bedTypes: BedType[];
  offerings: Offering[];
  catalogue: CatalogueEntry[];
  run: (fn: () => Promise<unknown>) => void;
  revision: number;
  selected: string;
  onSelect: (id: string) => void;
  onDropNode: (targetId: string | null) => (e: React.DragEvent) => void;
}) {
  const { nodes, depth, childrenOf } = props;
  return (
    <ul style={{ listStyle: "none", paddingLeft: depth ? "1.2rem" : 0 }}>
      {nodes.map(n => (
        <li key={n.id} style={{ margin: "0.3rem 0" }}>
          <NodeRow {...props} node={n} />
          <Tree {...props} nodes={childrenOf(n.id)} depth={depth + 1} />
        </li>
      ))}
    </ul>
  );
}

function NodeRow(props: {
  orgId: string;
  node: Node;
  allNodes: Node[];
  childrenOf: (id: string | null) => Node[];
  bedsOf: (id: string) => Bed[];
  typeLabel: (id: string) => string;
  bedTypes: BedType[];
  offerings: Offering[];
  catalogue: CatalogueEntry[];
  run: (fn: () => Promise<unknown>) => void;
  revision: number;
  selected: string;
  onSelect: (id: string) => void;
  onDropNode: (targetId: string | null) => (e: React.DragEvent) => void;
}) {
  const { orgId, node, allNodes, bedsOf, typeLabel, bedTypes, offerings, catalogue, run, revision, selected, onSelect, onDropNode } = props;
  const serviceOptions = withLocal(SERVICE_CODES, catalogue, "service");
  const capabilityOptions = withLocal(CAPABILITY_CODES, catalogue, "capability");
  const [adding, setAdding] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [child, setChild] = useState({ type: childTypes(node.type)[0] ?? "", name: "", services: [] as string[] });
  const [bedForm, setBedForm] = useState({ bedTypeId: bedTypes[0]?.id ?? "", codes: "", prefix: "", from: "", to: "", pad: "2", capabilities: [] as string[] });
  const [bedEdit, setBedEdit] = useState("");
  const [bedDraft, setBedDraft] = useState({ code: "", bedTypeId: "", nodeId: "", capabilities: [] as string[] });

  return (
    <div
      draggable
      onDragStart={e => { e.dataTransfer.setData("text/plain", node.id); e.dataTransfer.effectAllowed = "move"; }}
      onDragOver={e => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={e => { setDragOver(false); onDropNode(node.id)(e); }}
      onClick={() => onSelect(node.id)}
      style={{
        border: `1px solid ${selected === node.id ? "#36c" : dragOver ? "#36c" : "#ccc"}`,
        borderRadius: 4, padding: "0.4rem 0.6rem", display: "inline-block", minWidth: "24rem",
        cursor: "grab", background: selected === node.id ? "#f0f6ff" : undefined,
        outline: dragOver ? "2px dashed #36c" : undefined,
      }}
      title="drag onto another node to move it"
    >
      <strong>{node.name}</strong>{" "}
      <span style={{ color: "#666" }}>({node.type}{node.active ? "" : ", inactive"})</span>{" "}
      {node.serviceCodes.length > 0 && <span>· {node.serviceCodes.join(", ")}</span>}{" "}
      <button style={btn} onClick={e => { e.stopPropagation(); onSelect(node.id); }}>edit</button>
      <button style={btn} onClick={e => { e.stopPropagation(); setAdding(!adding); }}>+ unit</button>

      {adding && (
        <div style={{ marginTop: "0.4rem" }}>
          <p>
            <select value={child.type} onChange={e => setChild({ ...child, type: e.target.value })}>
              {childTypes(node.type).map(t => <option key={t} value={t}>{t}</option>)}
            </select>{" "}
            <input placeholder="name" value={child.name} onChange={e => setChild({ ...child, name: e.target.value })} style={{ width: "10rem" }} />{" "}
            <button
              style={btn}
              onClick={() =>
                run(async () => {
                  await api(`/api/orgs/${orgId}/structure/nodes`, {
                    parentId: node.id, type: child.type, name: child.name, serviceCodes: child.services, revision,
                  });
                  setAdding(false);
                })
              }
            >
              Add
            </button>
            <button onClick={() => setAdding(false)}>cancel</button>
          </p>
          <p>
            Services:{" "}
            {serviceOptions.map(c => (
              <label key={c} style={{ marginRight: "0.5rem" }}>
                <input
                  type="checkbox"
                  checked={child.services.includes(c)}
                  onChange={e =>
                    setChild({ ...child, services: e.target.checked ? [...child.services, c] : child.services.filter(x => x !== c) })
                  }
                />
                {c}
              </label>
            ))}
          </p>
        </div>
      )}

      <div style={{ marginTop: "0.3rem" }}>
        {bedsOf(node.id).map(b => (
          <span key={b.id} style={{ marginRight: "0.6rem", fontSize: "0.9em", display: "inline-block" }}>
            {b.code} ({typeLabel(b.bedTypeId)})
            <button
              style={{ ...btn, fontSize: "0.8em" }}
              onClick={() => {
                setBedEdit(bedEdit === b.id ? "" : b.id);
                setBedDraft({ code: b.code, bedTypeId: b.bedTypeId, nodeId: b.nodeId, capabilities: b.capabilities ?? [] });
              }}
            >
              edit
            </button>
            <button
              style={{ ...btn, fontSize: "0.8em" }}
              onClick={() => run(() => api(`/api/orgs/${orgId}/structure/beds/${b.id}`, { active: !b.active, revision }, "PATCH"))}
            >
              {b.active ? "deactivate" : "activate"}
            </button>
            {bedEdit === b.id && (
              <span style={{ display: "block", marginTop: "0.2rem" }}>
                <input value={bedDraft.code} onChange={e => setBedDraft({ ...bedDraft, code: e.target.value })} style={{ width: "6rem" }} />{" "}
                <select value={bedDraft.bedTypeId} onChange={e => setBedDraft({ ...bedDraft, bedTypeId: e.target.value })}>
                  {bedTypes.map(t => <option key={t.id} value={t.id}>{t.label} ({t.category})</option>)}
                </select>{" "}
                <select value={bedDraft.nodeId} onChange={e => setBedDraft({ ...bedDraft, nodeId: e.target.value })}>
                  {allNodes.map(n => <option key={n.id} value={n.id}>{n.name} ({n.type})</option>)}
                </select>{" "}
                <span title="capabilities">
                  {capabilityOptions.map(c => (
                    <label key={c} style={{ marginRight: "0.3rem", fontSize: "0.8em" }}>
                      <input
                        type="checkbox"
                        checked={bedDraft.capabilities.includes(c)}
                        onChange={e =>
                          setBedDraft({ ...bedDraft, capabilities: e.target.checked ? [...bedDraft.capabilities, c] : bedDraft.capabilities.filter(x => x !== c) })
                        }
                      />
                      {c}
                    </label>
                  ))}
                </span>{" "}
                <button
                  style={{ fontSize: "0.8em" }}
                  onClick={() =>
                    run(async () => {
                      await api(`/api/orgs/${orgId}/structure/beds/${b.id}`, {
                        code: bedDraft.code, bedTypeId: bedDraft.bedTypeId, nodeId: bedDraft.nodeId,
                        capabilities: bedDraft.capabilities, revision,
                      }, "PATCH");
                      setBedEdit("");
                    })
                  }
                >
                  save
                </button>
              </span>
            )}
          </span>
        ))}
        {bedTypes.length > 0 && (
          <details>
            <summary style={{ cursor: "pointer", fontSize: "0.85em" }}>+ beds</summary>
            <p>
              <select value={bedForm.bedTypeId} onChange={e => setBedForm({ ...bedForm, bedTypeId: e.target.value })}>
                {bedTypes.map(t => <option key={t.id} value={t.id}>{t.label} ({t.category})</option>)}
              </select>{" "}
              codes (comma-separated){" "}
              <input value={bedForm.codes} onChange={e => setBedForm({ ...bedForm, codes: e.target.value })} style={{ width: "10rem" }} />{" "}
              or range{" "}
              <input placeholder="prefix" value={bedForm.prefix} onChange={e => setBedForm({ ...bedForm, prefix: e.target.value })} style={{ width: "4rem" }} />
              <input placeholder="from" value={bedForm.from} onChange={e => setBedForm({ ...bedForm, from: e.target.value })} style={{ width: "3rem" }} />–
              <input placeholder="to" value={bedForm.to} onChange={e => setBedForm({ ...bedForm, to: e.target.value })} style={{ width: "3rem" }} />
              <button
                style={btn}
                onClick={() =>
                  run(async () => {
                    await api(`/api/orgs/${orgId}/structure/beds`, {
                      nodeId: node.id,
                      bedTypeId: bedForm.bedTypeId || bedTypes[0]?.id,
                      codes: bedForm.codes.split(",").map(s => s.trim()).filter(Boolean),
                      prefix: bedForm.prefix || undefined,
                      from: bedForm.from ? Number(bedForm.from) : undefined,
                      to: bedForm.to ? Number(bedForm.to) : undefined,
                      pad: Number(bedForm.pad),
                      capabilities: bedForm.capabilities,
                      revision,
                    });
                    setBedForm({ ...bedForm, codes: "", prefix: "", from: "", to: "" });
                  })
                }
              >
                Add beds
              </button>
            </p>
            <p style={{ fontSize: "0.85em" }}>
              capabilities:{" "}
              {capabilityOptions.map(c => (
                <label key={c} style={{ marginRight: "0.4rem" }}>
                  <input
                    type="checkbox"
                    checked={bedForm.capabilities.includes(c)}
                    onChange={e =>
                      setBedForm({ ...bedForm, capabilities: e.target.checked ? [...bedForm.capabilities, c] : bedForm.capabilities.filter(x => x !== c) })
                    }
                  />
                  {c}
                </label>
              ))}
            </p>
          </details>
        )}
      </div>

      <Offerings orgId={orgId} node={node} offerings={offerings.filter(o => o.nodeId === node.id)} catalogue={catalogue} run={run} revision={revision} />
    </div>
  );
}

// Service offerings on a node: the service plus the conditions the agent
// verifies — opening hours, an on-call specialty and required resources.
function Offerings(props: {
  orgId: string;
  node: Node;
  offerings: Offering[];
  catalogue: CatalogueEntry[];
  run: (fn: () => Promise<unknown>) => void;
  revision: number;
}) {
  const { orgId, node, offerings, catalogue, run, revision } = props;
  const serviceOptions = withLocal(SERVICE_CODES, catalogue, "service");
  const resourceOptions = [
    ...withLocal(RESOURCE_KINDS, catalogue, "resource_type"),
    ...withLocal(CAPABILITY_CODES, catalogue, "capability"),
  ];
  const [form, setForm] = useState({ service: SERVICE_CODES[0] as string, needsTeam: "", needsResources: "", hours: "always" as "always" | "custom" });
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [open, setOpen] = useState("08:00");
  const [close, setClose] = useState("18:00");

  const toMinutes = (v: string) => {
    const [h, m] = v.split(":").map(Number);
    return h * 60 + (m || 0);
  };

  return (
    <div style={{ marginTop: "0.3rem", fontSize: "0.9em" }}>
      {offerings.map(o => (
        <div key={o.id} style={{ marginBottom: "0.2rem" }}>
          offering: <strong>{o.service}</strong>
          {o.needsTeam ? ` · needs ${o.needsTeam} on call` : ""}
          {o.needsResources?.length ? ` · needs ${o.needsResources.join(", ")}` : ""}
          {" "}
          <button style={{ fontSize: "0.8em" }} onClick={() => run(() => api(`/api/orgs/${orgId}/structure/offerings/${o.id}`, { revision }, "DELETE"))}>
            remove
          </button>
        </div>
      ))}
      <details>
        <summary style={{ cursor: "pointer" }}>+ service offering</summary>
        <p>
          <select value={form.service} onChange={e => setForm({ ...form, service: e.target.value })}>
            {serviceOptions.map(c => <option key={c} value={c}>{c}</option>)}
          </select>{" "}
          needs team <input value={form.needsTeam} onChange={e => setForm({ ...form, needsTeam: e.target.value })} style={{ width: "8rem" }} placeholder="specialty" />{" "}
          needs resources <input value={form.needsResources} onChange={e => setForm({ ...form, needsResources: e.target.value })} style={{ width: "8rem" }} placeholder="codes" list="needs-resources" />{" "}
          hours{" "}
          <select value={form.hours} onChange={e => setForm({ ...form, hours: e.target.value as "always" | "custom" })}>
            <option value="always">always</option>
            <option value="custom">weekly window</option>
          </select>
        </p>
        {form.hours === "custom" && (
          <p>
            {(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const).map((d, i) => (
              <label key={d} style={{ marginRight: "0.3rem" }}>
                <input
                  type="checkbox"
                  checked={days.includes(i)}
                  onChange={e => setDays(e.target.checked ? [...days, i] : days.filter(x => x !== i))}
                />
                {d}
              </label>
            ))}{" "}
            <input type="time" value={open} onChange={e => setOpen(e.target.value)} />–
            <input type="time" value={close} onChange={e => setClose(e.target.value)} />
          </p>
        )}
        <datalist id="needs-resources">
          {resourceOptions.map(c => <option key={c} value={c} />)}
        </datalist>
        <button
          style={{ fontSize: "0.85em" }}
          onClick={() =>
            run(async () => {
              await api(`/api/orgs/${orgId}/structure/offerings`, {
                nodeId: node.id,
                service: form.service,
                needsTeam: form.needsTeam || undefined,
                needsResources: form.needsResources.split(",").map(s => s.trim()).filter(Boolean),
                hours: form.hours === "always" ? "always" : { days, open: toMinutes(open), close: toMinutes(close) },
                revision,
              });
              setForm({ ...form, needsTeam: "", needsResources: "" });
            })
          }
        >
          Add offering
        </button>
      </details>
    </div>
  );
}

function BedTypes(props: { orgId: string; bedTypes: BedType[]; catalogue: CatalogueEntry[]; run: (fn: () => Promise<unknown>) => void; revision: number }) {
  const { orgId, bedTypes, catalogue, run, revision } = props;
  const categoryOptions = withLocal(BED_CATEGORIES, catalogue, "bed_category");
  const [form, setForm] = useState({ label: "", category: "general" });
  const [editId, setEditId] = useState("");
  const [edit, setEdit] = useState({ label: "", category: "general" });
  return (
    <div>
      <ul>
        {bedTypes.map(t => (
          <li key={t.id}>
            {t.label} <span style={{ color: "#666" }}>({t.category})</span>{" "}
            <button
              onClick={() => {
                setEditId(editId === t.id ? "" : t.id);
                setEdit({ label: t.label, category: t.category });
              }}
            >
              edit
            </button>{" "}
            <button
              onClick={() => run(() => api(`/api/orgs/${orgId}/structure/bed-types/${t.id}`, { revision }, "DELETE"))}
            >
              remove
            </button>
            {editId === t.id && (
              <span>
                {" "}
                <input value={edit.label} onChange={e => setEdit({ ...edit, label: e.target.value })} style={{ width: "10rem" }} />{" "}
                <select value={edit.category} onChange={e => setEdit({ ...edit, category: e.target.value })}>
                  {categoryOptions.map(c => <option key={c} value={c}>{c}</option>)}
                </select>{" "}
                <button
                  onClick={() =>
                    run(async () => {
                      await api(`/api/orgs/${orgId}/structure/bed-types/${t.id}`, { ...edit, revision }, "PATCH");
                      setEditId("");
                    })
                  }
                >
                  save
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
      <p>
        <input placeholder="label (e.g. ICU bed)" value={form.label} onChange={e => setForm({ ...form, label: e.target.value })} />{" "}
        <select value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}>
          {categoryOptions.map(c => <option key={c} value={c}>{c}</option>)}
        </select>{" "}
        <button
          onClick={() =>
            run(async () => {
              await api(`/api/orgs/${orgId}/structure/bed-types`, { ...form, revision });
              setForm({ label: "", category: "general" });
            })
          }
        >
          Add bed type
        </button>
      </p>
    </div>
  );
}

function Resources(props: {
  orgId: string;
  nodes: Node[];
  resources: Resource[];
  catalogue: CatalogueEntry[];
  run: (fn: () => Promise<unknown>) => void;
  revision: number;
}) {
  const { orgId, nodes, resources, catalogue, run, revision } = props;
  const capabilityOptions = withLocal(CAPABILITY_CODES, catalogue, "capability");
  const typeOptions = [
    ...withLocal(RESOURCE_KINDS, catalogue, "resource_type"),
    ...capabilityOptions,
  ];
  const [form, setForm] = useState({ nodeId: "", kind: "theatre", label: "", capacity: "1", mode: "", type: "", quantity: "", capabilities: [] as string[], hours: "always" as "always" | "custom", prep: "", clean: "", turnover: "" });
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5, 6]);
  const [open, setOpen] = useState("08:00");
  const [close, setClose] = useState("20:00");
  const [editId, setEditId] = useState("");
  const [edit, setEdit] = useState({ nodeId: "", kind: "theatre", label: "", capacity: "1", mode: "", type: "", quantity: "", capabilities: [] as string[], hours: "always" as "always" | "custom", prep: "", clean: "", turnover: "", closedDays: [] as number[] });
  const [editDays, setEditDays] = useState<number[]>([1, 2, 3, 4, 5, 6]);
  const [editOpen, setEditOpen] = useState("08:00");
  const [editClose, setEditClose] = useState("20:00");

  const toMinutes = (v: string) => {
    const [h, m] = v.split(":").map(Number);
    return h * 60 + (m || 0);
  };
  const toTime = (mins: number) => `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
  const hoursPayload = (mode: "always" | "custom", d: number[], o: string, c: string) =>
    mode === "always" ? "always" : { days: d, open: toMinutes(o), close: toMinutes(c) };

  const capPicker = (value: string[], set: (v: string[]) => void) => (
    <span style={{ fontSize: "0.85em" }}>
      {capabilityOptions.map(c => (
        <label key={c} style={{ marginRight: "0.3rem" }}>
          <input
            type="checkbox"
            checked={value.includes(c)}
            onChange={e => set(e.target.checked ? [...value, c] : value.filter(x => x !== c))}
          />
          {c}
        </label>
      ))}
    </span>
  );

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

  const nodeOptions = nodes.map(n => <option key={n.id} value={n.id}>{pathOf(n.id)} ({n.type})</option>);

  return (
    <div>
      <ul>
        {resources.map(r => (
          <li key={r.id}>
            {r.label} <span style={{ color: "#666" }}>({r.kind}{r.mode ? `/${r.mode}` : ""}{r.capacity > 1 ? ` ×${r.capacity}` : ""}{r.active ? "" : ", inactive"})</span>{" "}
            <small>{pathOf(r.nodeId)}</small>{" "}
            <button
              onClick={() => {
                setEditId(editId === r.id ? "" : r.id);
                const h = r.hours;
                setEdit({
                  nodeId: r.nodeId, kind: r.kind, label: r.label, capacity: String(r.capacity),
                  mode: r.mode ?? "", type: r.type ?? "", quantity: r.quantity ? String(r.quantity) : "",
                  capabilities: r.capabilities ?? [],
                  hours: h && h !== "always" ? "custom" : "always",
                  prep: r.prepBufferMin != null ? String(r.prepBufferMin) : "",
                  clean: r.cleanBufferMin != null ? String(r.cleanBufferMin) : "",
                  turnover: r.turnoverBufferMin != null ? String(r.turnoverBufferMin) : "",
                  closedDays: r.closedDays ?? [],
                });
                if (h && h !== "always") {
                  setEditDays([...h.days]);
                  setEditOpen(toTime(h.open));
                  setEditClose(toTime(h.close));
                }
              }}
            >
              edit
            </button>{" "}
            <button
              onClick={() => run(() => api(`/api/orgs/${orgId}/structure/resources/${r.id}`, { active: !r.active, revision }, "PATCH"))}
            >
              {r.active ? "deactivate" : "activate"}
            </button>
            {editId === r.id && (
              <p>
                <input value={edit.label} onChange={e => setEdit({ ...edit, label: e.target.value })} style={{ width: "12rem" }} />{" "}
                <select value={edit.kind} onChange={e => setEdit({ ...edit, kind: e.target.value })}>
                  {RESOURCE_KINDS.map(k => <option key={k} value={k}>{k}</option>)}
                </select>{" "}
                <select value={edit.nodeId} onChange={e => setEdit({ ...edit, nodeId: e.target.value })}>
                  {nodeOptions}
                </select>{" "}
                capacity <input type="number" min={1} value={edit.capacity} onChange={e => setEdit({ ...edit, capacity: e.target.value })} style={{ width: "4rem" }} />{" "}
                mode <select value={edit.mode} onChange={e => setEdit({ ...edit, mode: e.target.value })}>
                  <option value="">default</option>
                  {RESOURCE_MODES.map(m => <option key={m} value={m}>{m}</option>)}
                </select>{" "}
                type <input value={edit.type} onChange={e => setEdit({ ...edit, type: e.target.value })} style={{ width: "7rem" }} list="resource-types" />{" "}
                qty <input type="number" min={1} value={edit.quantity} onChange={e => setEdit({ ...edit, quantity: e.target.value })} style={{ width: "4rem" }} />{" "}
                <div>{capPicker(edit.capabilities, v => setEdit({ ...edit, capabilities: v }))}</div>{" "}
                hours <select value={edit.hours} onChange={e => setEdit({ ...edit, hours: e.target.value as "always" | "custom" })}>
                  <option value="always">always</option>
                  <option value="custom">weekly window</option>
                </select>
                {edit.hours === "custom" && (
                  <span>
                    {(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const).map((d, i) => (
                      <label key={d} style={{ marginRight: "0.2rem" }}>
                        <input type="checkbox" checked={editDays.includes(i)} onChange={e => setEditDays(e.target.checked ? [...editDays, i] : editDays.filter(x => x !== i))} />
                        {d}
                      </label>
                    ))}{" "}
                    <input type="time" value={editOpen} onChange={e => setEditOpen(e.target.value)} />–
                    <input type="time" value={editClose} onChange={e => setEditClose(e.target.value)} />
                  </span>
                )}{" "}
                buffers (min){" "}
                prep <input type="number" min={0} value={edit.prep} onChange={e => setEdit({ ...edit, prep: e.target.value })} style={{ width: "3.5rem" }} />{" "}
                clean <input type="number" min={0} value={edit.clean} onChange={e => setEdit({ ...edit, clean: e.target.value })} style={{ width: "3.5rem" }} />{" "}
                turnover <input type="number" min={0} value={edit.turnover} onChange={e => setEdit({ ...edit, turnover: e.target.value })} style={{ width: "3.5rem" }} />{" "}
                closed{" "}
                {(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const).map((d, i) => (
                  <label key={d} style={{ marginRight: "0.2rem" }}>
                    <input type="checkbox" checked={edit.closedDays.includes(i)} onChange={e => setEdit({ ...edit, closedDays: e.target.checked ? [...edit.closedDays, i] : edit.closedDays.filter(x => x !== i) })} />
                    {d}
                  </label>
                ))}{" "}
                <button
                  onClick={() =>
                    run(async () => {
                      await api(`/api/orgs/${orgId}/structure/resources/${r.id}`, {
                        label: edit.label, kind: edit.kind, nodeId: edit.nodeId, capacity: Number(edit.capacity),
                        mode: edit.mode || undefined, type: edit.type || undefined,
                        quantity: edit.quantity ? Number(edit.quantity) : undefined,
                        capabilities: edit.capabilities,
                        hours: hoursPayload(edit.hours, editDays, editOpen, editClose),
                        prepBufferMin: edit.prep === "" ? 0 : Number(edit.prep),
                        cleanBufferMin: edit.clean === "" ? 0 : Number(edit.clean),
                        turnoverBufferMin: edit.turnover === "" ? 0 : Number(edit.turnover),
                        closedDays: edit.closedDays,
                        revision,
                      }, "PATCH");
                      setEditId("");
                    })
                  }
                >
                  save
                </button>
              </p>
            )}
          </li>
        ))}
        {resources.length === 0 && <li>None yet</li>}
      </ul>
      <p>
        <select value={form.nodeId} onChange={e => setForm({ ...form, nodeId: e.target.value })}>
          <option value="">attach to unit…</option>
          {nodeOptions}
        </select>{" "}
        <select value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value })}>
          {RESOURCE_KINDS.map(k => <option key={k} value={k}>{k}</option>)}
        </select>{" "}
        <input placeholder="label (e.g. Theatre 2)" value={form.label} onChange={e => setForm({ ...form, label: e.target.value })} style={{ width: "12rem" }} />{" "}
        capacity <input type="number" min={1} value={form.capacity} onChange={e => setForm({ ...form, capacity: e.target.value })} style={{ width: "4rem" }} />{" "}
        mode <select value={form.mode} onChange={e => setForm({ ...form, mode: e.target.value })}>
          <option value="">default</option>
          {RESOURCE_MODES.map(m => <option key={m} value={m}>{m}</option>)}
        </select>{" "}
        type <input value={form.type} onChange={e => setForm({ ...form, type: e.target.value })} style={{ width: "7rem" }} list="resource-types" />{" "}
        qty <input type="number" min={1} value={form.quantity} onChange={e => setForm({ ...form, quantity: e.target.value })} style={{ width: "4rem" }} />{" "}
        hours <select value={form.hours} onChange={e => setForm({ ...form, hours: e.target.value as "always" | "custom" })}>
          <option value="always">always</option>
          <option value="custom">weekly window</option>
        </select>
        {form.hours === "custom" && (
          <span>
            {(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const).map((d, i) => (
              <label key={d} style={{ marginRight: "0.2rem" }}>
                <input type="checkbox" checked={days.includes(i)} onChange={e => setDays(e.target.checked ? [...days, i] : days.filter(x => x !== i))} />
                {d}
              </label>
            ))}{" "}
            <input type="time" value={open} onChange={e => setOpen(e.target.value)} />–
            <input type="time" value={close} onChange={e => setClose(e.target.value)} />
          </span>
        )}{" "}
        buffers (min){" "}
        prep <input type="number" min={0} value={form.prep} onChange={e => setForm({ ...form, prep: e.target.value })} style={{ width: "3.5rem" }} />{" "}
        clean <input type="number" min={0} value={form.clean} onChange={e => setForm({ ...form, clean: e.target.value })} style={{ width: "3.5rem" }} />{" "}
        turnover <input type="number" min={0} value={form.turnover} onChange={e => setForm({ ...form, turnover: e.target.value })} style={{ width: "3.5rem" }} />{" "}
        <button
          onClick={() =>
            run(async () => {
              await api(`/api/orgs/${orgId}/structure/resources`, {
                nodeId: form.nodeId, kind: form.kind, label: form.label, capacity: Number(form.capacity),
                mode: form.mode || undefined, type: form.type || undefined,
                quantity: form.quantity ? Number(form.quantity) : undefined,
                capabilities: form.capabilities,
                hours: hoursPayload(form.hours, days, open, close),
                prepBufferMin: form.prep === "" ? undefined : Number(form.prep),
                cleanBufferMin: form.clean === "" ? undefined : Number(form.clean),
                turnoverBufferMin: form.turnover === "" ? undefined : Number(form.turnover),
                revision,
              });
              setForm({ ...form, label: "", type: "", quantity: "", prep: "", clean: "", turnover: "" });
            })
          }
        >
          Add resource
        </button>
      </p>
      <p style={{ fontSize: "0.85em" }}>{capPicker(form.capabilities, v => setForm({ ...form, capabilities: v }))}</p>
      <datalist id="resource-types">
        {typeOptions.map(c => <option key={c} value={c} />)}
      </datalist>
    </div>
  );
}

// Side-panel editor for the selected node: name/label/order/active, service
// codes and reparenting, plus a summary of what hangs off it. Saves through
// the same PATCH endpoint as before; the server validates level and cycle
// rules on every move.
function NodePanel(props: {
  orgId: string;
  node: Node;
  allNodes: Node[];
  childrenOf: (id: string | null) => Node[];
  bedsOf: (id: string) => Bed[];
  offerings: Offering[];
  resources: { id: string; nodeId: string; label: string; active: boolean }[];
  catalogue: CatalogueEntry[];
  revision: number;
  run: (fn: () => Promise<unknown>) => void;
  onClose: () => void;
}) {
  const { orgId, node, allNodes, childrenOf, bedsOf, offerings, resources, catalogue, revision, run, onClose } = props;
  const serviceOptions = withLocal(SERVICE_CODES, catalogue, "service");
  const [form, setForm] = useState({
    name: node.name, displayLabel: node.displayLabel ?? "", order: node.order,
    active: node.active, services: node.serviceCodes, parentId: node.parentId ?? "",
  });
  // Re-sync the form when the underlying node changes (adjust-state-during-
  // render pattern; an effect would cascade an extra render).
  const nodeKey = JSON.stringify([node.id, node.name, node.displayLabel, node.order, node.active, node.serviceCodes, node.parentId]);
  const [prevKey, setPrevKey] = useState(nodeKey);
  if (prevKey !== nodeKey) {
    setPrevKey(nodeKey);
    setForm({
      name: node.name, displayLabel: node.displayLabel ?? "", order: node.order,
      active: node.active, services: node.serviceCodes, parentId: node.parentId ?? "",
    });
  }

  const moveTargets = allNodes.filter(n => n.id !== node.id && LEVEL[n.type] < LEVEL[node.type]);
  // Descendants of this node cannot be parents (would create a cycle).
  const descendants = new Set<string>();
  const walk = (id: string) => {
    for (const c of allNodes.filter(n => n.parentId === id)) { descendants.add(c.id); walk(c.id); }
  };
  walk(node.id);
  const validTargets = moveTargets.filter(n => !descendants.has(n.id));

  const pathNames: string[] = [];
  let cur: Node | undefined = node;
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    pathNames.unshift(`${cur.name} (${cur.type})`);
    cur = cur.parentId ? allNodes.find(n => n.id === cur!.parentId) : undefined;
  }

  const childCount = childrenOf(node.id).length;
  const bedCount = bedsOf(node.id).length;
  const resHere = resources.filter(r => r.nodeId === node.id && r.active);
  const offHere = offerings.filter(o => o.nodeId === node.id);

  return (
    <aside style={{ width: "22rem", flexShrink: 0, border: "1px solid #ccc", borderRadius: 6, padding: "0.8rem", position: "sticky", top: "1rem", alignSelf: "flex-start", fontSize: "0.9em" }}>
      <div style={{ display: "flex", justifyContent: "space-between" }}>
        <strong>{node.name}</strong>
        <button onClick={onClose}>✕</button>
      </div>
      <div style={{ color: "#666" }}>{pathNames.join(" / ")}</div>
      <p style={{ color: "#666" }}>
        {childCount} sub-units · {bedCount} beds · {resHere.length} resources · {offHere.length} offerings
      </p>

      <p>
        <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} style={{ width: "100%" }} placeholder="name" />
      </p>
      <p>
        display label <input value={form.displayLabel} onChange={e => setForm({ ...form, displayLabel: e.target.value })} style={{ width: "100%" }} />
      </p>
      <p>
        order <input type="number" value={form.order} onChange={e => setForm({ ...form, order: Number(e.target.value) })} style={{ width: "4rem" }} />{" "}
        <label><input type="checkbox" checked={form.active} onChange={e => setForm({ ...form, active: e.target.checked })} /> active</label>
      </p>
      <p>
        move under{" "}
        <select value={form.parentId} onChange={e => setForm({ ...form, parentId: e.target.value })} style={{ maxWidth: "100%" }}>
          <option value="">(root — campuses only)</option>
          {validTargets.map(n => <option key={n.id} value={n.id}>{n.name} ({n.type})</option>)}
        </select>
      </p>
      <p>
        services:{" "}
        {serviceOptions.map(c => (
          <label key={c} style={{ display: "block" }}>
            <input
              type="checkbox"
              checked={form.services.includes(c)}
              onChange={e => setForm({ ...form, services: e.target.checked ? [...form.services, c] : form.services.filter(x => x !== c) })}
            />
            {c}
          </label>
        ))}
      </p>
      <button
        onClick={() =>
          run(async () => {
            await api(`/api/orgs/${orgId}/structure/nodes/${node.id}`, {
              name: form.name, displayLabel: form.displayLabel, order: form.order, active: form.active,
              serviceCodes: form.services, parentId: form.parentId || null, revision,
            });
          })
        }
      >
        Save node
      </button>{" "}
      <button onClick={onClose}>close</button>
      <p style={{ color: "#666", fontSize: "0.8em" }}>Tip: you can also drag the node onto another unit in the tree.</p>
    </aside>
  );
}

// What the hospital agent would advertise right now if the draft were live:
// resolved service codes, bed categories and per-service capability codes.
function AgentPreview(props: { data: Draft }) {
  const { data } = props;
  const [open, setOpen] = useState(false);
  const p = data.draftPreview;
  if (!p) return null;
  return (
    <div style={{ border: "1px solid #ccc", padding: "0.5rem", marginTop: "0.5rem" }}>
      <button onClick={() => setOpen(!open)}>{open ? "▾" : "▸"} What the agent advertises (draft)</button>
      {open && (
        <div style={{ marginTop: "0.5rem", fontSize: "0.85em" }}>
          <div><strong>Services:</strong> {p.services.join(", ") || "none"}</div>
          <div><strong>Bed categories:</strong> {p.bedCategories.join(", ") || "none"}</div>
          <div>
            <strong>Capabilities:</strong>
            <ul style={{ margin: "0.2rem 0" }}>
              {Object.entries(p.serviceCapabilities).map(([svc, caps]) => (
                <li key={svc}>{svc}: {caps.join(", ") || "—"}</li>
              ))}
              {!Object.keys(p.serviceCapabilities).length && <li>none</li>}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
