-- Cloud SQL (PostgreSQL) target for the JSON stores. Every tenant table carries org_id.
CREATE TABLE organisations (
  id text PRIMARY KEY, name text NOT NULL, legal_name text NOT NULL, registration_no text NOT NULL,
  city text NOT NULL, domain text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending_verification','verified','suspended')),
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE members (org_id text REFERENCES organisations, email text, roles text[] NOT NULL, PRIMARY KEY (org_id, email));
CREATE TABLE services (org_id text REFERENCES organisations, service text, PRIMARY KEY (org_id, service));
CREATE TABLE partners (org_id text REFERENCES organisations, peer_url text, public_key text, PRIMARY KEY (org_id, peer_url));
CREATE TABLE capacity (org_id text REFERENCES organisations, bed text, free int CHECK (free >= 0), verified_at timestamptz, ref text, PRIMARY KEY (org_id, bed));
CREATE TABLE transfers (org_id text REFERENCES organisations, id text, peer_url text NOT NULL, status text NOT NULL, body jsonb NOT NULL, version int NOT NULL DEFAULT 0, PRIMARY KEY (org_id, id));
CREATE TABLE audit (org_id text REFERENCES organisations, seq bigint, at timestamptz NOT NULL, event text NOT NULL, detail jsonb NOT NULL, prev text NOT NULL, hash text NOT NULL, PRIMARY KEY (org_id, seq));
CREATE TABLE nonces (org_id text REFERENCES organisations, nonce text, seen_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (org_id, nonce));
CREATE TABLE calendar_links (org_id text PRIMARY KEY REFERENCES organisations, secret_ref text NOT NULL, availability text[] NOT NULL DEFAULT '{}', coordination_id text);
