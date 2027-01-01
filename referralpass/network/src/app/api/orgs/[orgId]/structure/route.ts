import { member } from "@/lib/auth";
import { route } from "@/lib/http";
import { validate } from "@/lib/structure";
import { storeFor, published } from "@/lib/structure-store";
import { hospitalServices, bedCategories } from "@/lib/structure";

// Draft + published summary for the structure editor.
export const GET = route<{ orgId: string }>((req, { orgId }) => {
  member(req, orgId);
  const store = storeFor(orgId);
  const data = store.load();
  const pub = published(store);
  const latest = Math.max(0, ...Object.keys(data.versions).map(Number));
  return {
    draft: data.draft,
    revision: data.revision,
    published: pub ? { version: pub.version, nodeCount: pub.nodes.length, bedCount: pub.beds.length } : null,
    versions: Object.keys(data.versions).map(Number).sort((a, b) => b - a),
    services: pub ? hospitalServices(pub) : [],
    bedCategories: pub ? bedCategories(pub) : [],
    errors: data.draft ? validate(data.draft) : [],
    latestVersion: latest,
  };
});
