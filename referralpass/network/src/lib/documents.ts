// Verification documents hospitals upload for the platform admin to review
// (licences, registrations, signed letters). Files live under
// DATA/orgs/<orgId>/documents/ with metadata in DATA/documents.json, so this
// works the same with or without Postgres.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA } from "./store";

export interface OrgDocument {
  id: string;
  orgId: string;
  name: string;
  file: string;
  contentType: string;
  size: number;
  uploadedBy: string;
  at: number;
}

const metaFile = path.join(DATA, "documents.json");
const MAX_BYTES = 10 * 1024 * 1024;

async function loadAll(): Promise<Record<string, OrgDocument>> {
  try {
    return JSON.parse(fs.readFileSync(metaFile, "utf8")) as Record<string, OrgDocument>;
  } catch {
    return {};
  }
}

async function saveAll(all: Record<string, OrgDocument>) {
  fs.mkdirSync(DATA, { recursive: true });
  const tmp = `${metaFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, metaFile);
}

const safeName = (name: string) =>
  name.replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "document";

export async function listDocuments(orgId: string): Promise<OrgDocument[]> {
  return Object.values(await loadAll())
    .filter(d => d.orgId === orgId)
    .sort((a, b) => b.at - a.at);
}

export async function saveDocument(
  orgId: string,
  input: { name: string; contentType: string; data: Buffer; uploadedBy: string },
): Promise<OrgDocument> {
  if (!input.data.length) throw new Error("empty file");
  if (input.data.length > MAX_BYTES) throw new Error("file too large (max 10 MB)");
  const id = `doc-${crypto.randomUUID().slice(0, 8)}`;
  const name = safeName(input.name);
  const file = path.join(orgId, "documents", `${id}-${name}`);
  const abs = path.join(DATA, "orgs", file);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, input.data, { mode: 0o600 });
  const doc: OrgDocument = {
    id,
    orgId,
    name,
    file,
    contentType: input.contentType || "application/octet-stream",
    size: input.data.length,
    uploadedBy: input.uploadedBy,
    at: Date.now(),
  };
  const all = await loadAll();
  all[id] = doc;
  await saveAll(all);
  return doc;
}

export async function getDocument(orgId: string, docId: string): Promise<OrgDocument | null> {
  const d = (await loadAll())[docId];
  return d && d.orgId === orgId ? d : null;
}

export async function removeDocument(orgId: string, docId: string): Promise<void> {
  const all = await loadAll();
  const d = all[docId];
  if (!d || d.orgId !== orgId) throw new Error("unknown document");
  fs.rmSync(path.join(DATA, "orgs", d.file), { force: true });
  delete all[docId];
  await saveAll(all);
}
