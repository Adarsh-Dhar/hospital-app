import crypto from "node:crypto";
import { user } from "@/lib/auth";
import { route, text } from "@/lib/http";
import { orgs, saveOrg, type Org } from "@/lib/store";

export const GET = route(async req => {
  const email = user(req);
  return Object.values(await orgs())
    .filter(o => Object.hasOwn(o.members, email))
    .map(o => ({
      id: o.id,
      name: o.name,
      status: o.status,
      roles: (o.members[email] ?? []).map(m => m.role),
      scopes: (o.members[email] ?? []).map(m => m.nodeId).filter(Boolean),
    }));
});

// Register a hospital. The creator owns it; nothing is published until verified.
// Test fixtures may pass {synthetic, testRunId, createdBy}: re-registering the
// same registration number under the same run returns the existing org, so
// repeated test runs stay idempotent instead of accumulating duplicates.
export const POST = route(async (req, _p, body) => {
  const email = user(req);
  const registrationNo = text(body.registrationNo, "registrationNo");
  const testRunId = body.testRunId ? String(body.testRunId) : undefined;
  const synthetic = body.synthetic === true || !!testRunId;
  const existing = Object.values(await orgs()).find(
    o => o.registrationNo.toLowerCase() === registrationNo.toLowerCase(),
  );
  if (existing) {
    const sameFixture = synthetic && existing.isSynthetic && existing.testRunId === testRunId;
    if (sameFixture) return { id: existing.id, status: existing.status, reused: true };
    throw new Error("registration number already registered");
  }
  const org: Org = {
    id: `ORG-${crypto.randomUUID().slice(0, 8)}`,
    name: text(body.name, "name"),
    legalName: text(body.legalName, "legalName"),
    registrationNo,
    city: text(body.city, "city"),
    domain: text(body.domain, "domain").toLowerCase(),
    status: "pending_verification",
    services: [],
    partners: [],
    members: { [email]: [{ role: "owner" }, { role: "admin" }] },
    createdAt: Date.now(),
    isSynthetic: synthetic || undefined,
    isTestFixture: body.isTestFixture === true || synthetic || undefined,
    testRunId,
    createdBy: body.createdBy ? String(body.createdBy) : email,
  };
  await saveOrg(org);
  return { id: org.id, status: org.status };
});
