// Storage for structure drafts, published versions and live bed status.
// JSON files under DATA/orgs/<orgId>/ for local development; swap the backend
// for the PostgreSQL tables in db/schema.sql before deploying to Cloud Run.
import fs from "node:fs";
import path from "node:path";
import { DATA } from "./store";
import type { StructureStoreData } from "./structure-types";

export interface StructureStore {
  load(): StructureStoreData;
  save(data: StructureStoreData): void;
}

const empty = (): StructureStoreData => ({
  revision: 0,
  draft: null,
  versions: {},
  bedStatus: {},
});

function jsonStore(orgId: string): StructureStore {
  const file = path.join(DATA, "orgs", orgId, "structure.json");
  return {
    load() {
      try {
        return { ...empty(), ...(JSON.parse(fs.readFileSync(file, "utf8")) as StructureStoreData) };
      } catch {
        return empty();
      }
    },
    save(data) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 });
      fs.renameSync(tmp, file);
    },
  };
}

// Single backend today; the interface is the seam for the Postgres version.
export function storeFor(orgId: string): StructureStore {
  return jsonStore(orgId);
}

export function published(store: StructureStore): import("./structure-types").Structure | null {
  const data = store.load();
  const latest = Math.max(0, ...Object.keys(data.versions).map(Number));
  return latest ? data.versions[latest] : null;
}
