import { member } from "@/lib/auth";
import { route } from "@/lib/http";
import { validate, hospitalServices, bedCategories } from "@/lib/structure";
import { storeFor, published } from "@/lib/structure-store";
import { catalogue, codeResolver } from "@/lib/v2db";

// Draft + published summary for the structure editor. Restricted to roles
// that manage structure — the draft is not general staff data.
export const GET = route<{ orgId: string }>(async (req, { orgId }) => {
  await member(req, orgId, ["owner", "admin", "structure_manager"]);
  const store = storeFor(orgId);
  const data = await store.load();
  const pub = await published(store);
  const latest = Math.max(0, ...Object.keys(data.versions).map(Number));
  const resolve = await codeResolver(orgId);
  return {
    draft: data.draft,
    revision: data.revision,
    published: pub ? { version: pub.version, nodeCount: pub.nodes.length, bedCount: pub.beds.length } : null,
    versions: Object.keys(data.versions).map(Number).sort((a, b) => b - a),
    services: pub ? hospitalServices(pub, resolve) : [],
    bedCategories: pub ? bedCategories(pub, resolve) : [],
    catalogue: await catalogue(orgId),
    errors: data.draft ? validate(data.draft) : [],
    latestVersion: latest,
  };
});
