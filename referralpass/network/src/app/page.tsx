"use client";

import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider, signInWithPopup } from "firebase/auth";
import { useCallback, useEffect, useState } from "react";

const FIELDS = ["name", "legalName", "registrationNo", "city", "domain"];
type Org = { id: string; name: string; status: string; roles: string[] };

async function api(path: string, body?: unknown) {
  const r = await fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
}

export default function Page() {
  const [list, setList] = useState<Org[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => api("/api/orgs").then(setList).catch(() => setList(null)), []);
  useEffect(() => { load(); }, [load]);

  const run = (fn: () => Promise<unknown>) => () => {
    setError("");
    fn().then(load).catch(e => setError((e as Error).message));
  };

  async function signIn() {
    const app = initializeApp({
      apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
      authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
    });
    const { user } = await signInWithPopup(getAuth(app), new GoogleAuthProvider());
    await api("/api/session", { idToken: await user.getIdToken() });
  }

  return (
    <main>
      <h1>Join ReferralPass</h1>
      {error && <p style={{ color: "crimson" }}>{error}</p>}
      {!list ? (
        <button onClick={run(signIn)}>Continue with Google</button>
      ) : (
        <>
          <ul>
            {list.map(o => (
              <li key={o.id}>
                {o.name} ({o.status}) · <a href={`/api/orgs/${o.id}/config`}>config</a> ·{" "}
                <a href={`/api/orgs/${o.id}/calendar?connect=1`}>connect Google Calendar</a>
              </li>
            ))}
          </ul>
          <h2>Register a hospital</h2>
          <form
            onSubmit={e => {
              e.preventDefault();
              run(() => api("/api/orgs", Object.fromEntries(new FormData(e.currentTarget))))();
            }}
          >
            {FIELDS.map(f => (
              <p key={f}><input name={f} placeholder={f} required /></p>
            ))}
            <button>Submit for verification</button>
          </form>
        </>
      )}
    </main>
  );
}
