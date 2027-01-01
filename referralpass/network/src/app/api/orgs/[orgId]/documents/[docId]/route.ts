import fs from "node:fs";
import path from "node:path";
import { isPlatformAdmin, member, user } from "@/lib/auth";
import { DATA } from "@/lib/store";
import { getDocument, removeDocument } from "@/lib/documents";
import { route } from "@/lib/http";

const ADMINS = ["owner", "admin"] as const;
type P = { orgId: string; docId: string };

// Org admins manage their own documents; platform admins can download any.
async function guard(req: Request, orgId: string, write = false) {
  const email = user(req);
  if (isPlatformAdmin(email) && !write) return;
  await member(req, orgId, [...ADMINS], { write, wide: true });
}

export const GET = route<P>(async (req, { orgId, docId }) => {
  await guard(req, orgId);
  const doc = await getDocument(orgId, docId);
  if (!doc) throw new Error("unknown document");
  const abs = path.join(DATA, "orgs", doc.file);
  if (!fs.existsSync(abs)) throw new Error("file missing");
  return new Response(fs.readFileSync(abs), {
    headers: {
      "content-type": doc.contentType,
      "content-disposition": `attachment; filename="${doc.name.replace(/"/g, "")}"`,
    },
  });
});

export const DELETE = route<P>(async (req, { orgId, docId }) => {
  await guard(req, orgId, true);
  await removeDocument(orgId, docId);
  return { ok: true };
});
