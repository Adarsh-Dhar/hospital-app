"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, SignInButton, useOrgs } from "@/components/auth";
import { HospitalNav } from "@/components/nav";

type Config = { partners: string[]; timezone?: string };
type Directory = { name: string; url: string; services: string[]; city: string }[];

export default function PartnersPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const { orgs, reload } = useOrgs();
  const [config, setConfig] = useState<Config | null>(null);
  const [directory, setDirectory] = useState<Directory>([]);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api(`/api/orgs/${orgId}/config`).then(setConfig).catch(e => setError((e as Error).message));
    api("/api/network").then(setDirectory).catch(() => setDirectory([]));
  }, [orgId]);
  useEffect(load, [load]);

  const setPartners = (partners: string[]) =>
    api(`/api/orgs/${orgId}/config`, { partners }).then(load).catch(e => setError((e as Error).message));

  if (!orgs) return <main><SignInButton onDone={reload} /></main>;
  if (!config) return <main>{error || "Loading…"}</main>;

  const candidates = directory.filter(d => !config.partners.includes(d.url));

  return (
    <main>
      <HospitalNav orgId={orgId} />
      <h1>Referral partners</h1>
      <p style={{ color: "#666" }}>
        Both hospitals must add each other before referrals work.
      </p>
      {error && <p style={{ color: "crimson" }}>{error}</p>}
      <h2>Current partners</h2>
      <ul>
        {config.partners.map(p => (
          <li key={p}>
            {directory.find(d => d.url === p)?.name ?? p} <code>{p}</code>{" "}
            <button onClick={() => setPartners(config.partners.filter(x => x !== p))}>remove</button>
          </li>
        ))}
        {config.partners.length === 0 && <li>None</li>}
      </ul>
      <h2>Hospital time zone</h2>
      <p style={{ color: "#666" }}>
        Opening hours, nursing shifts and on-call windows are evaluated in this zone.
      </p>
      <p>
        <input
          defaultValue={config.timezone ?? ""}
          placeholder="e.g. Asia/Kolkata (blank = server time)"
          id="tz-input"
          style={{ width: "22rem" }}
        />{" "}
        <button onClick={() => api(`/api/orgs/${orgId}/config`, { timezone: (document.getElementById("tz-input") as HTMLInputElement).value }).then(load).catch(e => setError((e as Error).message))}>
          save
        </button>
      </p>
      <h2>Verified hospitals</h2>
      <ul>
        {candidates.map(d => (
          <li key={d.url}>
            {d.name} — {d.city} · services: {d.services.join(", ")}{" "}
            <button onClick={() => setPartners([...config.partners, d.url])}>add</button>
          </li>
        ))}
        {candidates.length === 0 && <li>None available</li>}
      </ul>
    </main>
  );
}
