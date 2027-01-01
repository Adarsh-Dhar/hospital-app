"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, SignInButton, useOrgs } from "@/components/auth";
import { HospitalNav } from "@/components/nav";

type Config = { name: string; status: string; services: string[]; partners: string[]; members: Record<string, { role: string; nodeId?: string }[]> };
type Structure = { published: { version: number; nodeCount: number; bedCount: number } | null };

export default function Dashboard() {
  const { orgId } = useParams<{ orgId: string }>();
  const { orgs, reload } = useOrgs();
  const [config, setConfig] = useState<Config | null>(null);
  const [structure, setStructure] = useState<Structure | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api(`/api/orgs/${orgId}/config`).then(setConfig).catch(e => setError((e as Error).message));
    api(`/api/orgs/${orgId}/structure`).then(setStructure).catch(() => setStructure(null));
  }, [orgId]);
  useEffect(load, [load]);

  if (!orgs) {
    return (
      <main>
        <SignInButton onDone={reload} />
      </main>
    );
  }
  const me = orgs.find(o => o.id === orgId);
  if (!me) return <main>Not a member of this hospital. <Link href="/">Back</Link></main>;

  const checks = [
    ["Hospital verified", config?.status === "verified"],
    ["Structure published", !!structure?.published],
    ["Staff invited", Object.keys(config?.members ?? {}).length > 1],
    ["Referral partners added", (config?.partners.length ?? 0) > 0],
  ] as const;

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
    </main>
  );
}
