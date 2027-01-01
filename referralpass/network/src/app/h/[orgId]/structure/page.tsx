"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, SignInButton, useOrgs } from "@/components/auth";
import { HospitalNav } from "@/components/nav";
import { BED_CATEGORIES, SERVICE_CODES } from "@referralpass/protocol/vocab";

type Node = { id: string; parentId: string | null; type: string; name: string; code?: string; serviceCodes: string[]; active: boolean; order: number };
type BedType = { id: string; label: string; category: string };
type Bed = { id: string; nodeId: string; code: string; bedTypeId: string; active: boolean };
type Structure = { version: number; revision: number; nodes: Node[]; bedTypes: BedType[]; beds: Bed[] };
type Draft = {
  draft: Structure | null;
  revision: number;
  published: { version: number; nodeCount: number; bedCount: number } | null;
  versions: number[];
  services: string[];
  bedCategories: string[];
  errors: string[];
};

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

  return (
    <main>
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

      {!draft || !draft.nodes.length ? (
        <p>
          No structure yet. <button onClick={addRoot}>Create main campus</button>
        </p>
      ) : (
        <>
          <Tree
            orgId={orgId}
            nodes={childrenOf(null)}
            allNodes={draft.nodes}
            depth={0}
            childrenOf={childrenOf}
            bedsOf={bedsOf}
            typeLabel={typeLabel}
            bedTypes={draft.bedTypes}
            run={run}
            revision={revision}
          />
        </>
      )}

      <p><button onClick={addRoot}>Add campus</button></p>
      <h2>Bed types</h2>
      <BedTypes orgId={orgId} bedTypes={draft?.bedTypes ?? []} run={run} revision={revision} />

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
    </main>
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
  run: (fn: () => Promise<unknown>) => void;
  revision: number;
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
  run: (fn: () => Promise<unknown>) => void;
  revision: number;
}) {
  const { orgId, node, allNodes, bedsOf, typeLabel, bedTypes, run, revision } = props;
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: node.name, parentId: node.parentId ?? "", order: node.order, active: node.active, services: node.serviceCodes });
  const [child, setChild] = useState({ type: childTypes(node.type)[0] ?? "", name: "", services: [] as string[] });
  const [bedForm, setBedForm] = useState({ bedTypeId: bedTypes[0]?.id ?? "", codes: "", prefix: "", from: "", to: "", pad: "2" });

  const moveTargets = allNodes.filter(n => n.id !== node.id && LEVEL[n.type] < LEVEL[node.type]);

  return (
    <div style={{ border: "1px solid #ccc", borderRadius: 4, padding: "0.4rem 0.6rem", display: "inline-block", minWidth: "24rem" }}>
      <strong>{node.name}</strong>{" "}
      <span style={{ color: "#666" }}>({node.type}{node.active ? "" : ", inactive"})</span>{" "}
      {node.serviceCodes.length > 0 && <span>· {node.serviceCodes.join(", ")}</span>}{" "}
      <button style={btn} onClick={() => setEditing(!editing)}>edit</button>
      <button style={btn} onClick={() => setAdding(!adding)}>+ unit</button>

      {editing && (
        <div style={{ marginTop: "0.4rem" }}>
          <p>
            <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} style={{ width: "12rem" }} />{" "}
            <label>order <input type="number" value={form.order} onChange={e => setForm({ ...form, order: Number(e.target.value) })} style={{ width: "4rem" }} /></label>{" "}
            <label><input type="checkbox" checked={form.active} onChange={e => setForm({ ...form, active: e.target.checked })} /> active</label>
          </p>
          <p>
            Move under:{" "}
            <select value={form.parentId} onChange={e => setForm({ ...form, parentId: e.target.value })}>
              <option value="">(root)</option>
              {moveTargets.map(n => <option key={n.id} value={n.id}>{n.name} ({n.type})</option>)}
            </select>
          </p>
          <p>
            Services:{" "}
            {SERVICE_CODES.map(c => (
              <label key={c} style={{ marginRight: "0.5rem" }}>
                <input
                  type="checkbox"
                  checked={form.services.includes(c)}
                  onChange={e =>
                    setForm({ ...form, services: e.target.checked ? [...form.services, c] : form.services.filter(x => x !== c) })
                  }
                />
                {c}
              </label>
            ))}
          </p>
          <button
            style={btn}
            onClick={() =>
              run(async () => {
                await api(`/api/orgs/${orgId}/structure/nodes/${node.id}`, {
                  name: form.name, order: form.order, active: form.active, serviceCodes: form.services,
                  parentId: form.parentId || null, revision,
                });
                setEditing(false);
              })
            }
          >
            Save
          </button>
          <button style={btn} onClick={() => setEditing(false)}>cancel</button>
        </div>
      )}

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
            {SERVICE_CODES.map(c => (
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
          <span key={b.id} style={{ marginRight: "0.6rem", fontSize: "0.9em" }}>
            {b.code} ({typeLabel(b.bedTypeId)})
            <button
              style={{ ...btn, fontSize: "0.8em" }}
              onClick={() => run(() => api(`/api/orgs/${orgId}/structure/beds/${b.id}`, { active: !b.active, revision }, "PATCH"))}
            >
              {b.active ? "deactivate" : "activate"}
            </button>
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
                      revision,
                    });
                    setBedForm({ ...bedForm, codes: "", prefix: "", from: "", to: "" });
                  })
                }
              >
                Add beds
              </button>
            </p>
          </details>
        )}
      </div>
    </div>
  );
}

function BedTypes(props: { orgId: string; bedTypes: BedType[]; run: (fn: () => Promise<unknown>) => void; revision: number }) {
  const { orgId, bedTypes, run, revision } = props;
  const [form, setForm] = useState({ label: "", category: "general" });
  return (
    <div>
      <ul>
        {bedTypes.map(t => (
          <li key={t.id}>
            {t.label} <span style={{ color: "#666" }}>({t.category})</span>{" "}
            <button
              onClick={() => run(() => api(`/api/orgs/${orgId}/structure/bed-types/${t.id}`, { revision }, "DELETE"))}
            >
              remove
            </button>
          </li>
        ))}
      </ul>
      <p>
        <input placeholder="label (e.g. ICU bed)" value={form.label} onChange={e => setForm({ ...form, label: e.target.value })} />{" "}
        <select value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}>
          {BED_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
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
