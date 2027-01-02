-- Cloud SQL (PostgreSQL) target for the JSON stores. Every tenant table carries org_id.
CREATE TABLE organisations (
  id text PRIMARY KEY, name text NOT NULL, legal_name text NOT NULL, registration_no text NOT NULL,
  city text NOT NULL, domain text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending_verification','verified','suspended','rejected')),
  services text[] NOT NULL DEFAULT '{}', partners text[] NOT NULL DEFAULT '{}',
  timezone text,
  created_at timestamptz NOT NULL DEFAULT now());
-- One row per role+scope: a person can hold several memberships. node_id is
-- '' (not NULL) for hospital-wide memberships so it can sit in the primary key.
CREATE TABLE members (org_id text REFERENCES organisations, email text NOT NULL, role text NOT NULL,
  node_id text NOT NULL DEFAULT '', PRIMARY KEY (org_id, email, role, node_id));
CREATE TABLE member_scopes (
  org_id text REFERENCES organisations, email text NOT NULL, node_id text NOT NULL DEFAULT '',
  PRIMARY KEY (org_id, email, node_id));
CREATE TABLE verification_events (
  org_id text REFERENCES organisations, seq bigint, status text NOT NULL, decided_by text NOT NULL,
  reason text NOT NULL, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (org_id, seq));
CREATE TABLE services (org_id text REFERENCES organisations, service text, PRIMARY KEY (org_id, service));
CREATE TABLE partners (org_id text REFERENCES organisations, peer_url text, public_key text, PRIMARY KEY (org_id, peer_url));
-- Structure: one snapshot per published version plus a single draft row.
CREATE TABLE structure_versions (
  org_id text REFERENCES organisations, version int NOT NULL, snapshot jsonb NOT NULL,
  published_by text NOT NULL, published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, version));
CREATE TABLE structure_drafts (
  org_id text PRIMARY KEY REFERENCES organisations, revision int NOT NULL, snapshot jsonb NOT NULL);
CREATE TABLE bed_status (
  org_id text REFERENCES organisations, bed_id text NOT NULL, status text NOT NULL
    CHECK (status IN ('unknown','available','occupied','cleaning','blocked')),
  updated_at timestamptz NOT NULL, updated_by text NOT NULL,
  PRIMARY KEY (org_id, bed_id));
CREATE TABLE invitations (
  id text NOT NULL, token_hash text NOT NULL UNIQUE, org_id text REFERENCES organisations, email text NOT NULL,
  role text NOT NULL, node_id text, expires_at timestamptz NOT NULL, accepted_at timestamptz,
  revoked boolean NOT NULL DEFAULT false, PRIMARY KEY (org_id, id));
CREATE TABLE capacity (org_id text REFERENCES organisations, bed text, free int CHECK (free >= 0), verified_at timestamptz, ref text, PRIMARY KEY (org_id, bed));
-- direction 'out' = this hospital referred the patient; 'in' = received referral.
CREATE TABLE transfers (org_id text REFERENCES organisations, id text, peer_url text NOT NULL, direction text NOT NULL DEFAULT 'in',
  status text NOT NULL, body jsonb NOT NULL, version int NOT NULL DEFAULT 0, PRIMARY KEY (org_id, id));
CREATE TABLE audit (org_id text REFERENCES organisations, seq bigint, at timestamptz NOT NULL, event text NOT NULL, detail jsonb NOT NULL, prev text NOT NULL, hash text NOT NULL, PRIMARY KEY (org_id, seq));
CREATE TABLE nonces (org_id text REFERENCES organisations, nonce text, seen_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (org_id, nonce));
CREATE TABLE calendar_links (org_id text PRIMARY KEY REFERENCES organisations, secret_ref text NOT NULL, availability text[] NOT NULL DEFAULT '{}', coordination_id text);

-- Agent runtime state: the full signed-message ledger snapshot per hospital.
-- The protocol keeps state in memory for speed; every save() is mirrored here
-- so restarts and redeploys lose nothing. transfers/audit/nonces below are the
-- queryable projections of the same state.
CREATE TABLE agent_states (
  org_id text PRIMARY KEY REFERENCES organisations,
  state jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());

-- Both ends of every transfer, for permission checks and reporting.
CREATE TABLE transfer_participants (
  org_id text NOT NULL REFERENCES organisations,
  transfer_id text NOT NULL,
  peer_org_id text, peer_url text NOT NULL, role text NOT NULL,
  PRIMARY KEY (org_id, transfer_id, role));

-- Authorised document references attached to a transfer. Clinical content
-- itself stays in controlled per-hospital storage; only references travel.
CREATE TABLE transfer_documents (
  org_id text NOT NULL REFERENCES organisations,
  transfer_id text NOT NULL, doc_id text NOT NULL, kind text NOT NULL DEFAULT 'reference',
  PRIMARY KEY (org_id, transfer_id, doc_id));

-- De-duplicated inbound signed messages (extends `nonces` with metadata).
CREATE TABLE message_inbox (
  org_id text NOT NULL REFERENCES organisations,
  nonce text NOT NULL, transfer_id text, msg_type text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, nonce));

-- Append-only per-transfer event log, projected from the hash-chained audit
-- trail. seq is the audit entry's position; ON CONFLICT makes re-syncs no-ops.
CREATE TABLE transfer_events (
  org_id text NOT NULL REFERENCES organisations,
  transfer_id text NOT NULL, seq bigint NOT NULL,
  at timestamptz NOT NULL, event text NOT NULL, detail jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (org_id, transfer_id, seq));
CREATE INDEX transfer_events_transfer ON transfer_events(org_id, transfer_id);

-- Beds/resources committed to a transfer are projected read-only in the
-- transfer_reservations view defined after `holds` below.

-- Calendar + agent configuration (Phase 2). Refresh tokens and key material
-- are stored sealed (AES-256-GCM via TOKEN_KEY), never plaintext.
CREATE TABLE calendar_connections (
  org_id text NOT NULL REFERENCES organisations,
  id text NOT NULL, email text, sealed_refresh_token text NOT NULL,
  calendars text NOT NULL DEFAULT '[]', coordination_id text,
  created_at double precision NOT NULL,
  PRIMARY KEY (org_id, id));
-- Connection diagnostics for the calendar settings page: last successful
-- token refresh / FreeBusy call and the most recent error. Never tokens.
ALTER TABLE calendar_connections ADD COLUMN IF NOT EXISTS scopes text;
ALTER TABLE calendar_connections ADD COLUMN IF NOT EXISTS last_refresh_at double precision;
ALTER TABLE calendar_connections ADD COLUMN IF NOT EXISTS last_freebusy_at double precision;
ALTER TABLE calendar_connections ADD COLUMN IF NOT EXISTS last_error text;
CREATE TABLE calendar_mappings (
  org_id text NOT NULL REFERENCES organisations,
  connection_id text NOT NULL, calendar_id text NOT NULL,
  target_kind text NOT NULL, target_id text NOT NULL,
  PRIMARY KEY (org_id, connection_id, calendar_id, target_kind, target_id));
CREATE TABLE agent_configs (
  org_id text PRIMARY KEY REFERENCES organisations,
  instructions text, model text, manifest jsonb NOT NULL DEFAULT '{}',
  published_capabilities jsonb NOT NULL DEFAULT '{}',
  updated_by text, updated_at double precision NOT NULL);
CREATE TABLE agent_config_versions (
  org_id text NOT NULL REFERENCES organisations,
  version int NOT NULL, snapshot jsonb NOT NULL,
  updated_by text, at double precision NOT NULL,
  PRIMARY KEY (org_id, version));
CREATE TABLE agent_keys (
  org_id text NOT NULL REFERENCES organisations,
  key_id text NOT NULL, kind text NOT NULL, public_key text NOT NULL,
  sealed_key text, created_at double precision NOT NULL,
  PRIMARY KEY (org_id, key_id));

-- Test-fixture metadata: synthetic organisations created by automated tests
-- carry these so cleanup can delete exactly one run's records.
ALTER TABLE organisations ADD COLUMN IF NOT EXISTS is_synthetic boolean NOT NULL DEFAULT false;
ALTER TABLE organisations ADD COLUMN IF NOT EXISTS is_test_fixture boolean NOT NULL DEFAULT false;
ALTER TABLE organisations ADD COLUMN IF NOT EXISTS test_run_id text;
ALTER TABLE organisations ADD COLUMN IF NOT EXISTS created_by text;
CREATE INDEX IF NOT EXISTS organisations_test_run ON organisations(test_run_id) WHERE is_synthetic;
-- Operational store (mirrors network/src/lib/v2db.ts). Times are epoch-ms
-- doubles so both backends share one code path; JSON payloads stay text.
CREATE TABLE catalogue_entries (
  org_id text NOT NULL, code text NOT NULL, kind text NOT NULL,
  label text NOT NULL, parent text NOT NULL, PRIMARY KEY (org_id, code));
CREATE TABLE resource_state (
  org_id text NOT NULL, resource_id text NOT NULL, status text NOT NULL,
  usable integer, updated_at double precision NOT NULL, updated_by text NOT NULL,
  PRIMARY KEY (org_id, resource_id));
CREATE TABLE teams (
  org_id text NOT NULL, id text NOT NULL, specialty text NOT NULL,
  node_ids text NOT NULL, members text NOT NULL, PRIMARY KEY (org_id, id));
CREATE TABLE on_call (
  org_id text NOT NULL, id text NOT NULL, team_id text NOT NULL,
  member text NOT NULL, from_at double precision NOT NULL, to_at double precision NOT NULL,
  PRIMARY KEY (org_id, id));
CREATE TABLE shifts (
  org_id text NOT NULL, node_id text NOT NULL, shift text NOT NULL,
  nurses integer NOT NULL, max_ratio double precision NOT NULL,
  start_min integer, end_min integer, days text, members text,
  supervisor text, effective_from double precision, effective_to double precision,
  PRIMARY KEY (org_id, node_id, shift));
CREATE TABLE staff_credentials (
  org_id text NOT NULL, email text NOT NULL, specialty text NOT NULL,
  status text NOT NULL, credential_ref text, expires_at double precision,
  updated_at double precision NOT NULL, updated_by text NOT NULL,
  PRIMARY KEY (org_id, email, specialty));
CREATE TABLE equipment_assets (
  org_id text NOT NULL, id text NOT NULL,
  resource_id text, node_id text,
  asset_tag text NOT NULL, equipment text NOT NULL,
  manufacturer text, model text, serial text, department text,
  capabilities text NOT NULL DEFAULT '[]', location text,
  status text NOT NULL DEFAULT 'available',
  condition text, last_inspection_at double precision, next_maintenance_at double precision,
  maintenance_until double precision, responsible text,
  created_at double precision NOT NULL, updated_at double precision NOT NULL, updated_by text NOT NULL,
  PRIMARY KEY (org_id, id));
CREATE UNIQUE INDEX equipment_assets_tag ON equipment_assets(org_id, asset_tag);
CREATE TABLE holds (
  org_id text NOT NULL, id text NOT NULL, transfer_id text NOT NULL,
  kind text NOT NULL, ref_id text NOT NULL, qty integer NOT NULL DEFAULT 1,
  detail text, start_at double precision, end_at double precision,
  created_at double precision NOT NULL, expires_at double precision NOT NULL,
  released_at double precision,
  created_by text, confirmed_by text, released_by text,
  PRIMARY KEY (org_id, id));
-- Actor attribution for databases created before these columns existed.
ALTER TABLE holds ADD COLUMN IF NOT EXISTS created_by text;
ALTER TABLE holds ADD COLUMN IF NOT EXISTS confirmed_by text;
ALTER TABLE holds ADD COLUMN IF NOT EXISTS released_by text;
CREATE UNIQUE INDEX holds_one_bed ON holds(org_id, ref_id) WHERE kind = 'bed' AND released_at IS NULL;
CREATE INDEX holds_transfer ON holds(org_id, transfer_id);
CREATE TABLE audit_events (
  org_id text NOT NULL, seq integer NOT NULL, at double precision NOT NULL,
  actor text NOT NULL, action text NOT NULL, detail text,
  PRIMARY KEY (org_id, seq));

-- Read-only projection of the holds ledger for reservation reporting.
CREATE VIEW transfer_reservations AS
  SELECT org_id, transfer_id AS transfer_ref, kind AS reservation_type,
         ref_id AS resource_ref, qty, start_at, end_at, expires_at,
         released_at, created_at, detail, created_by, confirmed_by, released_by
  FROM holds;
