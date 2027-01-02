"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { signOut } from "@/components/auth";

export function HospitalNav({ orgId }: { orgId: string }) {
  const router = useRouter();
  const base = `/h/${orgId}`;
  const links: [string, string][] = [
    ["Dashboard", base],
    ["Structure", `${base}/structure`],
    ["Beds", `${base}/beds`],
    ["Staff", `${base}/staff`],
    ["Partners", `${base}/partners`],
    ["Transfers", `${base}/transfers`],
    ["Reservations", `${base}/reservations`],
    ["Calendar", `${base}/calendar`],
  ];
  return (
    <nav style={{ display: "flex", gap: "1rem", flexWrap: "wrap", marginBottom: "1rem" }}>
      {links.map(([label, href]) => (
        <Link key={href} href={href}>
          {label}
        </Link>
      ))}
      <Link href="/">← Network</Link>
      <button
        onClick={() => signOut().then(() => router.push("/"))}
        style={{ marginLeft: "auto" }}
      >
        Sign out
      </button>
    </nav>
  );
}
