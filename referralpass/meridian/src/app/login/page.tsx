"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Input } from "@/components/ui";

export default function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const r = await fetch("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    setBusy(false);
    if (r.ok) {
      router.push("/");
      router.refresh();
    } else {
      setError("Wrong username or password.");
    }
  }

  return (
    <div className="mx-auto mt-16 max-w-sm">
      <Card title="Clinician sign in">
        <form onSubmit={submit} className="flex flex-col gap-3">
          <label className="text-sm">
            <span className="mb-1 block text-slate-600">Username</span>
            <Input value={username} onChange={e => setUsername(e.target.value)} autoComplete="username" required />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-slate-600">Password</span>
            <Input
              type="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </label>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <Button type="submit" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </Button>
        </form>
        <p className="mt-4 rounded-lg bg-slate-50 p-2 text-xs text-slate-500">
          Demo clinician: <code>dr.smith</code> / <code>meridian-demo-1</code> · admin:{" "}
          <code>admin</code> / <code>admin-demo-1</code>
        </p>
      </Card>
    </div>
  );
}
