"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { api, SignInButton, useOrgs } from "@/components/auth";

function Invite() {
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  const { orgs, reload } = useOrgs();
  const [done, setDone] = useState<{ orgId: string } | null>(null);
  const [error, setError] = useState("");

  if (done) {
    return (
      <main>
        <h1>Welcome aboard</h1>
        <p>
          <Link href={`/h/${done.orgId}`}>Open your hospital dashboard</Link>
        </p>
      </main>
    );
  }
  if (!orgs) {
    return (
      <main>
        <h1>Accept invitation</h1>
        <p>Sign in with the Google account the invitation was sent to.</p>
        <SignInButton onDone={reload} />
      </main>
    );
  }
  return (
    <main>
      <h1>Accept invitation</h1>
      {error && <p style={{ color: "crimson" }}>{error}</p>}
      <button
        onClick={() => {
          setError("");
          api("/api/invitations/accept", { token })
            .then(j => setDone(j as { orgId: string }))
            .catch(e => setError((e as Error).message));
        }}
      >
        Accept invitation
      </button>
    </main>
  );
}

export default function Page() {
  return (
    <Suspense>
      <Invite />
    </Suspense>
  );
}
