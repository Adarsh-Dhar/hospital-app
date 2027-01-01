import { member } from "@/lib/auth";
import { listDocuments, saveDocument, type OrgDocument } from "@/lib/documents";
import { route, text } from "@/lib/http";

const ADMINS = ["owner", "admin"] as const;
type P = { orgId: string };

// Never leak the on-disk path to clients.
const pub = (d: OrgDocument) => ({
  id: d.id, name: d.name, contentType: d.contentType, size: d.size,
  uploadedBy: d.uploadedBy, at: d.at,
});

export const GET = route<P>(async (req, { orgId }) => {
  await member(req, orgId, [...ADMINS], { wide: true });
  return { documents: (await listDocuments(orgId)).map(pub) };
});

// Upload a verification document. Accepts multipart form-data (field "file")
// or JSON { name, contentType, dataBase64 }.
export const POST = route<P>(async (req, { orgId }, body) => {
  const { email } = await member(req, orgId, [...ADMINS], { write: true, wide: true });
  let name = "";
  let contentType = "application/octet-stream";
  let data: Buffer;
  if (typeof body.data === "string" && body.data) {
    name = text(String(body.name ?? "document"), "name");
    contentType = String(body.contentType ?? contentType);
    data = Buffer.from(body.data, "base64");
  } else {
    const form = await req.formData();
    const f = form.get("file");
    if (!(f instanceof File)) throw new Error("file is required");
    name = f.name || "document";
    contentType = f.type || contentType;
    data = Buffer.from(await f.arrayBuffer());
  }
  const doc = await saveDocument(orgId, { name, contentType, data, uploadedBy: email });
  return { ok: true, document: pub(doc) };
});
