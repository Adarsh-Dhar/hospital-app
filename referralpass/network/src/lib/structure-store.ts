// Storage for structure drafts, published versions and live bed status.
// Postgres (db/schema.sql) when DATABASE_URL is set; otherwise JSON files
// under DATA/orgs/<orgId>/ for local development without Docker.
import fs from "node:fs";
import path from "node:path";
import { DATA } from "./store";
import { dbEnabled, q, tx } from "./db";
import type { BedStatus, Structure, StructureStoreData } from "./structure-types";

export interface StructureStore {
  load(): Promise<StructureStoreData>;
  save(data: StructureStoreData): Promise<void>;
  // Merge bed-status entries without touching draft/versions. Bed status is
  // live data written on every confirmation, so it gets its own write path
  // that cannot clobber concurrent updates the way a whole-store save can.
  saveBeds(entries: BedStatus[]): Promise<void>;
}

const empty = (): StructureStoreData => ({
  revision: 0,
  draft: null,
  versions: {},
  bedStatus: {},
});

// ---------------------------------------------------------------------------
// JSON file backend

function jsonStore(orgId: string): StructureStore {
  const file = path.join(DATA, "orgs", orgId, "structure.json");
  const read = async (): Promise<StructureStoreData> => {
    try {
      return { ...empty(), ...(JSON.parse(fs.readFileSync(file, "utf8")) as StructureStoreData) };
    } catch {
      return empty();
    }
  };
  const write = async (data: StructureStoreData) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  return {
    load: read,
    // A structure save preserves whatever bed status is on disk: bed state is
    // written through saveBeds and must not be rolled back by a stale draft.
    async save(data) {
      await write({ ...data, bedStatus: (await read()).bedStatus });
    },
    async saveBeds(entries) {
      const data = await read();
      for (const st of entries) data.bedStatus[st.bedId] = st;
      await write(data);
    },
  };
}

// ---------------------------------------------------------------------------
// Postgres backend

interface DraftRow { revision: number; snapshot: Structure | null }
interface VersionRow { version: number; snapshot: Structure; published_by: string; published_at: Date }
interface BedRow { bed_id: string; status: BedStatus["status"]; updated_at: Date; updated_by: string }

async function loadPg(orgId: string): Promise<StructureStoreData> {
  const [draftRows, versionRows, bedRows] = await Promise.all([
    q<DraftRow>("SELECT revision, snapshot FROM structure_drafts WHERE org_id = $1", [orgId]),
    q<VersionRow>(
      "SELECT version, snapshot, published_by, published_at FROM structure_versions WHERE org_id = $1 ORDER BY version",
      [orgId],
    ),
    q<BedRow>(
      "SELECT bed_id, status, updated_at, updated_by FROM bed_status WHERE org_id = $1",
      [orgId],
    ),
  ]);
  const data = empty();
  const draft = draftRows[0];
  if (draft) {
    data.revision = draft.revision;
    data.draft = draft.snapshot;
  }
  for (const v of versionRows) data.versions[v.version] = v.snapshot;
  if (!data.revision) {
    // No draft row: the revision counter continues from the newest version so
    // a fresh draft cannot collide with a stale client's revision check.
    data.revision = Math.max(0, ...versionRows.map(v => Number(v.snapshot?.revision ?? v.version)));
  }
  for (const b of bedRows) {
    data.bedStatus[b.bed_id] = {
      bedId: b.bed_id,
      status: b.status,
      updatedAt: new Date(b.updated_at).getTime(),
      updatedBy: b.updated_by,
    };
  }
  return data;
}

async function savePg(orgId: string, data: StructureStoreData): Promise<void> {
  await tx(async query => {
    if (data.draft) {
      await query(
        `INSERT INTO structure_drafts (org_id, revision, snapshot) VALUES ($1,$2,$3)
         ON CONFLICT (org_id) DO UPDATE SET revision=$2, snapshot=$3`,
        [orgId, data.revision, JSON.stringify(data.draft)],
      );
    } else {
      await query("DELETE FROM structure_drafts WHERE org_id = $1", [orgId]);
    }
    for (const [version, s] of Object.entries(data.versions)) {
      await query(
        `INSERT INTO structure_versions (org_id, version, snapshot, published_by, published_at)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (org_id, version) DO UPDATE SET snapshot=$3, published_by=$4, published_at=$5`,
        [
          orgId, Number(version), JSON.stringify(s),
          s.publishedBy ?? "", s.publishedAt ? new Date(s.publishedAt) : new Date(),
        ],
      );
    }
    // bed_status is deliberately untouched here: live bed state is written
    // through saveBeds so concurrent confirmations cannot be lost to a
    // stale whole-store rewrite.
  });
}

async function saveBedsPg(orgId: string, entries: BedStatus[]): Promise<void> {
  if (!entries.length) return;
  await tx(async query => {
    for (const st of entries) {
      await query(
        `INSERT INTO bed_status (org_id, bed_id, status, updated_at, updated_by) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (org_id, bed_id) DO UPDATE SET status=$3, updated_at=$4, updated_by=$5`,
        [orgId, st.bedId, st.status, new Date(st.updatedAt), st.updatedBy],
      );
    }
  });
}

// ---------------------------------------------------------------------------

// Single backend chosen per process; the interface is the seam for swapping.
export function storeFor(orgId: string): StructureStore {
  return dbEnabled() ? pgStore(orgId) : jsonStore(orgId);
}

function pgStore(orgId: string): StructureStore {
  return {
    load: () => loadPg(orgId),
    save: data => savePg(orgId, data),
    saveBeds: entries => saveBedsPg(orgId, entries),
  };
}

export async function published(store: StructureStore): Promise<Structure | null> {
  const data = await store.load();
  const latest = Math.max(0, ...Object.keys(data.versions).map(Number));
  return latest ? data.versions[latest] : null;
}
