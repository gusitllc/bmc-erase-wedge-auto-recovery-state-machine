-- schema.sql — erase-attempt ledger for the BMC Erase-Wedge Auto-Recovery
-- automaton. Stores OUTCOMES and METADATA only — never credentials, never a
-- raw authenticated URL. Illustrative reference; portable ANSI-ish SQL.
-- SPDX-License-Identifier: AGPL-3.0-or-later

-- One row per invocation of the automaton.
CREATE TABLE erase_campaign (
  campaign_id        TEXT PRIMARY KEY,
  target_hosts       TEXT        NOT NULL,           -- comma/JSON list of host ids
  requested_component TEXT       NOT NULL,           -- as requested by the operator
  effective_component TEXT       NOT NULL,           -- after the crypto-erase guard
  mode               TEXT        NOT NULL            -- 'trigger' | 'wait-only'
                       CHECK (mode IN ('trigger','wait-only')),
  min_elapsed_ms     BIGINT      NOT NULL,           -- floor snapshot (withheld in prod)
  timeout_ms         BIGINT      NOT NULL,
  started_at         TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ended_at           TIMESTAMP,
  result             TEXT        CHECK (result IN ('complete','indeterminate','failed'))
);

-- One row per (host, attempt). Classification is the primary analytic dimension.
CREATE TABLE erase_attempt (
  attempt_id         TEXT PRIMARY KEY,
  campaign_id        TEXT NOT NULL REFERENCES erase_campaign(campaign_id),
  host               TEXT NOT NULL,
  attempt_ordinal    INTEGER NOT NULL,
  response_fingerprint TEXT,                         -- hash of body; NEVER the URL
  classification     TEXT NOT NULL                   -- accepted | stale-wipe | error
                       CHECK (classification IN ('accepted','stale-wipe','error')),
  recovery_ran       BOOLEAN NOT NULL DEFAULT FALSE,
  recovery_outcome   TEXT    CHECK (recovery_outcome IN ('recovered','failed')),
  created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (campaign_id, host, attempt_ordinal)
);
CREATE INDEX ix_attempt_classification ON erase_attempt (classification);
CREATE INDEX ix_attempt_campaign_host  ON erase_attempt (campaign_id, host);

-- One row per exported framebuffer (rich sensing channel). Image bytes live
-- outside the DB; only metadata + a storage reference are recorded here.
CREATE TABLE progress_artifact (
  artifact_id        TEXT PRIMARY KEY,
  campaign_id        TEXT NOT NULL REFERENCES erase_campaign(campaign_id),
  host               TEXT NOT NULL,
  elapsed_ms         BIGINT NOT NULL,
  byte_length        INTEGER NOT NULL,
  image_type         TEXT NOT NULL,                  -- e.g. 'png'
  storage_ref        TEXT NOT NULL,                  -- object-store key / path
  captured_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX ix_artifact_campaign_host ON progress_artifact (campaign_id, host);
