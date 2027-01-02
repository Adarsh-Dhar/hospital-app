"use client";

import Link from "next/link";
import { SignInButton, useOrgs } from "@/components/auth";

export default function Page() {
  const { orgs, reload } = useOrgs();

  return (
    <main>
      <h1>ReferralPass</h1>
      <p>Connect your hospital to the open transfer network.</p>
      {!orgs ? (
        <p>
          <SignInButton onDone={reload} />
        </p>
      ) : (
        <>
          <p>
            <Link href="/register">Register a hospital</Link> ·{" "}
            <Link href="/invite">Accept an invitation</Link> ·{" "}
            <Link href="/admin/verification">Verification console</Link>
          </p>
          <h2>Your hospitals</h2>
          {orgs.length === 0 && <p>No hospitals yet — register one to get started.</p>}
          <ul>
            {orgs.map(o => (
              <li key={o.id}>
                <Link href={`/h/${o.id}`}>{o.name}</Link> ({o.status}) · {o.roles.join(", ")}
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}
