-- Cloud SQL (PostgreSQL) target for the JSON stores. Every tenant table carries org_id.
CREATE TABLE organisations (
  id text PRIMARY KEY, name text NOT NULL, legal_name text NOT NULL, registration_no text NOT NULL,
  city text NOT NULL, domain text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending_verification','verified','suspended','rejected')),
  services text[] NOT NULL DEFAULT '{}', partners text[] NOT NULL DEFAULT '{}',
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
