import type { ResolvedConfig } from './config'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DEFAULT_CHECKIN_INTERVAL_SECONDS, DEFAULT_RENEWAL_FRACTION } from '@graft/contract'
import { Database } from 'bun:sqlite'

/**
 * Schema migrations. Each entry runs once, in order, guarded by
 * `PRAGMA user_version`. Only append new entries; never edit an existing one.
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    username      TEXT NOT NULL UNIQUE,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'admin',
    created_at    INTEGER NOT NULL,
    disabled      INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE sessions (
    id         TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    ip         TEXT,
    user_agent TEXT
  );
  CREATE INDEX idx_sessions_user ON sessions(user_id);
  CREATE INDEX idx_sessions_expires ON sessions(expires_at);

  CREATE TABLE issuers (
    id                     TEXT PRIMARY KEY,
    name                   TEXT NOT NULL,
    kind                   TEXT NOT NULL,
    environment            TEXT NOT NULL,
    directory_url          TEXT,
    email                  TEXT,
    eab_kid                TEXT,
    eab_hmac_enc           TEXT,
    account_url            TEXT,
    account_private_key_enc TEXT,
    key_thumbprint         TEXT,
    ca_cert_pem            TEXT,
    ca_private_key_enc     TEXT,
    ca_fingerprint         TEXT,
    ca_not_after           INTEGER,
    status                 TEXT NOT NULL DEFAULT 'valid',
    created_at             INTEGER NOT NULL
  );

  CREATE TABLE dns_providers (
    id                 TEXT PRIMARY KEY,
    name               TEXT NOT NULL,
    type               TEXT NOT NULL,
    zones              TEXT NOT NULL DEFAULT '[]',
    credentials_enc    TEXT NOT NULL,
    last_verified_at   INTEGER,
    last_verify_status TEXT NOT NULL DEFAULT 'untested',
    created_at         INTEGER NOT NULL
  );

  CREATE TABLE certificates (
    id                 TEXT PRIMARY KEY,
    name               TEXT NOT NULL,
    common_name        TEXT NOT NULL,
    subject_alt_names  TEXT NOT NULL DEFAULT '[]',
    issuer_id          TEXT NOT NULL REFERENCES issuers(id) ON DELETE RESTRICT,
    dns_provider_id    TEXT REFERENCES dns_providers(id) ON DELETE RESTRICT,
    challenge_type     TEXT NOT NULL,
    key_type           TEXT NOT NULL DEFAULT 'ec-p256',
    validity_days      INTEGER NOT NULL DEFAULT 90,
    auto_renew         INTEGER NOT NULL DEFAULT 1,
    created_at         INTEGER NOT NULL,
    deleted_at         INTEGER
  );
  CREATE INDEX idx_certs_issuer ON certificates(issuer_id);
  CREATE INDEX idx_certs_cn ON certificates(common_name);

  CREATE TABLE certificate_versions (
    id                 TEXT PRIMARY KEY,
    certificate_id     TEXT NOT NULL REFERENCES certificates(id) ON DELETE CASCADE,
    version_number     INTEGER NOT NULL,
    serial             TEXT NOT NULL,
    issuer_cn          TEXT,
    key_type           TEXT NOT NULL,
    not_before         INTEGER NOT NULL,
    not_after          INTEGER NOT NULL,
    fingerprint_sha256 TEXT NOT NULL,
    cert_pem           TEXT NOT NULL,
    chain_pem          TEXT NOT NULL,
    fullchain_pem      TEXT NOT NULL,
    private_key_enc    TEXT NOT NULL,
    status             TEXT NOT NULL DEFAULT 'active',
    reason             TEXT,
    created_at         INTEGER NOT NULL
  );
  CREATE INDEX idx_versions_cert ON certificate_versions(certificate_id, version_number DESC);
  CREATE INDEX idx_versions_fp ON certificate_versions(fingerprint_sha256);
  CREATE UNIQUE INDEX idx_versions_active ON certificate_versions(certificate_id) WHERE status = 'active';

  CREATE TABLE hosts (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    labels        TEXT NOT NULL DEFAULT '[]',
    platform      TEXT,
    arch          TEXT,
    agent_version TEXT,
    ip            TEXT,
    last_seen_at  INTEGER,
    created_at    INTEGER NOT NULL
  );

  CREATE TABLE tokens (
    id          TEXT PRIMARY KEY,
    prefix      TEXT NOT NULL,
    type        TEXT NOT NULL,
    host_id     TEXT REFERENCES hosts(id) ON DELETE CASCADE,
    label       TEXT,
    scope       TEXT NOT NULL,
    token_hash  TEXT NOT NULL UNIQUE,
    created_at  INTEGER NOT NULL,
    last_used_at INTEGER,
    expires_at  INTEGER,
    revoked_at  INTEGER,
    spent_at    INTEGER
  );
  CREATE INDEX idx_tokens_host ON tokens(host_id);
  CREATE INDEX idx_tokens_hash ON tokens(token_hash);

  CREATE TABLE host_grants (
    id                 TEXT PRIMARY KEY,
    host_id            TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
    certificate_id     TEXT NOT NULL REFERENCES certificates(id) ON DELETE CASCADE,
    pinned_version_id  TEXT REFERENCES certificate_versions(id) ON DELETE SET NULL,
    pulled_fingerprint TEXT,
    applied_fingerprint TEXT,
    last_pull_at       INTEGER,
    last_applied_at    INTEGER,
    last_hook_exit_code INTEGER,
    last_hook_output   TEXT,
    created_at         INTEGER NOT NULL,
    UNIQUE (host_id, certificate_id)
  );
  CREATE INDEX idx_grants_cert ON host_grants(certificate_id);
  CREATE INDEX idx_grants_host ON host_grants(host_id);

  CREATE TABLE pull_events (
    id                     TEXT PRIMARY KEY,
    host_id                TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
    certificate_id         TEXT REFERENCES certificates(id) ON DELETE SET NULL,
    certificate_version_id TEXT REFERENCES certificate_versions(id) ON DELETE SET NULL,
    event_type             TEXT NOT NULL,
    http_status            INTEGER,
    fingerprint            TEXT,
    message                TEXT,
    created_at             INTEGER NOT NULL
  );
  CREATE INDEX idx_pull_events_host ON pull_events(host_id, created_at DESC);
  CREATE INDEX idx_pull_events_cert ON pull_events(certificate_id, created_at DESC);

  CREATE TABLE audit_logs (
    id           TEXT PRIMARY KEY,
    actor_type   TEXT NOT NULL,
    actor_id     TEXT,
    actor_name   TEXT NOT NULL,
    event        TEXT NOT NULL,
    target_type  TEXT,
    target_id    TEXT,
    target_label TEXT,
    source_ip    TEXT,
    result       TEXT NOT NULL,
    payload      TEXT NOT NULL DEFAULT '{}',
    created_at   INTEGER NOT NULL
  );
  CREATE INDEX idx_audit_actor ON audit_logs(actor_type, actor_id, created_at DESC);
  CREATE INDEX idx_audit_event ON audit_logs(event, created_at DESC);
  CREATE INDEX idx_audit_created ON audit_logs(created_at DESC);

  CREATE TABLE renewal_jobs (
    id             TEXT PRIMARY KEY,
    certificate_id TEXT NOT NULL REFERENCES certificates(id) ON DELETE CASCADE,
    scheduled_at   INTEGER NOT NULL,
    status         TEXT NOT NULL DEFAULT 'pending',
    attempts       INTEGER NOT NULL DEFAULT 0,
    max_attempts   INTEGER NOT NULL DEFAULT 3,
    locked_by      TEXT,
    locked_at      INTEGER,
    error          TEXT,
    created_at     INTEGER NOT NULL,
    started_at     INTEGER,
    completed_at   INTEGER
  );
  CREATE INDEX idx_jobs_due ON renewal_jobs(status, scheduled_at);

  CREATE TABLE settings (
    id                      INTEGER PRIMARY KEY CHECK (id = 1),
    public_url              TEXT NOT NULL,
    default_locale          TEXT NOT NULL DEFAULT 'en',
    renewal_fraction        REAL NOT NULL DEFAULT ${DEFAULT_RENEWAL_FRACTION},
    retry_backoff_seconds   INTEGER NOT NULL DEFAULT 3600,
    checkin_interval_seconds INTEGER NOT NULL DEFAULT ${DEFAULT_CHECKIN_INTERVAL_SECONDS},
    webhook_url             TEXT,
    webhook_events          TEXT NOT NULL DEFAULT '[]',
    audit_retention_days    INTEGER NOT NULL DEFAULT 90
  );
  `,
]

export interface SettingsRow {
  id: number
  public_url: string
  default_locale: string
  renewal_fraction: number
  retry_backoff_seconds: number
  checkin_interval_seconds: number
  webhook_url: string | null
  webhook_events: string
  audit_retention_days: number
}

export function openDatabase(config: ResolvedConfig): Database {
  if (config.dbPath !== ':memory:') {
    mkdirSync(dirname(config.dbPath), { recursive: true })
  }
  const db = new Database(config.dbPath)
  db.run('PRAGMA journal_mode = WAL')
  db.run('PRAGMA foreign_keys = ON')
  db.run('PRAGMA busy_timeout = 5000')
  migrate(db)
  return db
}

function migrate(db: Database): void {
  const current = (db.query('PRAGMA user_version').get() as { user_version: number })
    .user_version
  for (let i = current; i < MIGRATIONS.length; i++) {
    const apply = db.transaction(() => {
      db.run(MIGRATIONS[i]!)
      db.run(`PRAGMA user_version = ${i + 1}`)
    })
    apply()
  }
}
