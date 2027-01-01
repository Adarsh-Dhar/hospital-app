import { auth, SESSION_ROLES } from "@/lib/auth";
import { requireSession, unauthorized } from "@referralpass/protocol";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

// Persists assistant chat turns in a local SQLite database (data/chats.db),
// separate per hospital app. Staff session required.
export const dynamic = "force-dynamic";

const dir = process.env.DATA_DIR || path.join(process.cwd(), "data");
fs.mkdirSync(dir, { recursive: true });
const db = new DatabaseSync(path.join(dir, "chats.db"));
db.exec(`
  PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS chats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    user_text TEXT NOT NULL,
    assistant_text TEXT NOT NULL,
    turn_id TEXT
  );
`);

const MAX_FIELD = 20000;

export function GET(req: Request) {
  if (!requireSession(req, auth, SESSION_ROLES)) return unauthorized();
  const rows = db
    .prepare("SELECT at, user_text, assistant_text, turn_id FROM chats ORDER BY id DESC LIMIT 100")
    .all() as { at: string; user_text: string; assistant_text: string; turn_id: string | null }[];
  return Response.json(rows.reverse());
}

export async function POST(req: Request) {
  if (!requireSession(req, auth, SESSION_ROLES)) return unauthorized();
  const body = (await req.json().catch(() => ({}))) as {
    user?: string;
    assistant?: string;
    turnId?: string;
  };
  const user = String(body.user || "").slice(0, MAX_FIELD);
  const assistant = String(body.assistant || "").slice(0, MAX_FIELD);
  if (!user || !assistant) return Response.json({ error: "user and assistant text required" }, { status: 400 });
  db.prepare("INSERT INTO chats (at, user_text, assistant_text, turn_id) VALUES (?, ?, ?, ?)").run(
    new Date().toISOString(),
    user,
    assistant,
    body.turnId ? String(body.turnId).slice(0, 200) : null,
  );
  return Response.json({ ok: true });
}
