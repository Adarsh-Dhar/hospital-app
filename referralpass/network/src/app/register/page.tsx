"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, SignInButton, useOrgs } from "@/components/auth";

const FIELDS = [
  ["name", "Hospital name"],
  ["legalName", "Legal name"],
  ["registrationNo", "Registration number"],
  ["city", "City"],
  ["domain", "Email domain (e.g. hospital.org)"],
] as const;

export default function Register() {
  const { orgs, reload } = useOrgs();
  const router = useRouter();
  const [error, setError] = useState("");

  if (!orgs) {
    return (
      <main>
        <h1>Register a hospital</h1>
        <SignInButton onDone={reload} />
      </main>
    );
  }

  return (
    <main>
      <h1>Register a hospital</h1>
      <p>
        <Link href="/">← Back</Link>
      </p>
      {error && <p style={{ color: "crimson" }}>{error}</p>}
      <form
        onSubmit={e => {
          e.preventDefault();
          setError("");
          api("/api/orgs", Object.fromEntries(new FormData(e.currentTarget)))
            .then(j => router.push(`/h/${(j as { id: string }).id}`))
            .catch(err => setError((err as Error).message));
        }}
      >
        {FIELDS.map(([name, label]) => (
          <p key={name}>
            <label>
              {label}:{" "}
              <input name={name} required style={{ width: "22rem" }} />
            </label>
          </p>
        ))}
        <button>Submit for verification</button>
      </form>
    </main>
  );
}
