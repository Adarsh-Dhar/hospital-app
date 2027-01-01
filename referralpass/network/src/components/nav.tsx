"use client";

import Link from "next/link";

export function HospitalNav({ orgId }: { orgId: string }) {
  const base = `/h/${orgId}`;
  const links: [string, string][] = [
    ["Dashboard", base],
    ["Structure", `${base}/structure`],
    ["Beds", `${base}/beds`],
    ["Staff", `${base}/staff`],
    ["Partners", `${base}/partners`],
    ["Transfers", `${base}/transfers`],
  ];
  return (
    <nav style={{ display: "flex", gap: "1rem", flexWrap: "wrap", marginBottom: "1rem" }}>
      {links.map(([label, href]) => (
        <Link key={href} href={href}>
          {label}
        </Link>
      ))}
      <Link href="/">← Network</Link>
    </nav>
  );
}
