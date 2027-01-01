"use client";

import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider, signInWithPopup } from "firebase/auth";
import { useCallback, useEffect, useState } from "react";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON API responses are untyped
export async function api<T = any>(path: string, body?: unknown, method?: string): Promise<T> {
  const r = await fetch(path, {
    method: method ?? (body !== undefined ? "POST" : "GET"),
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const j = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new Error(j.error || String(r.status));
  return j as T;
}

let app: ReturnType<typeof initializeApp> | null = null;

export async function signInWithGoogle() {
  app ??= initializeApp({
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  });
  const { user } = await signInWithPopup(getAuth(app), new GoogleAuthProvider());
  await api("/api/session", { idToken: await user.getIdToken() });
}

// null while unknown or signed out; array (possibly empty) when signed in.
export function useOrgs() {
  const [orgs, setOrgs] = useState<{ id: string; name: string; status: string; roles: string[] }[] | null>(null);
  const load = useCallback(() => api("/api/orgs").then(setOrgs).catch(() => setOrgs(null)), []);
  useEffect(() => {
    load();
  }, [load]);
  return { orgs, reload: load };
}

export async function signOut() {
  await api("/api/session", {}, "DELETE");
}

export function SignInButton({ onDone }: { onDone?: () => void }) {
  const [error, setError] = useState("");
  return (
    <span>
      <button
        onClick={() => {
          setError("");
          signInWithGoogle().then(onDone).catch(e => setError((e as Error).message));
        }}
      >
        Continue with Google
      </button>
      {error && <span style={{ color: "crimson" }}> {error}</span>}
    </span>
  );
}
