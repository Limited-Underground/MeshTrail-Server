SELECT pg_advisory_xact_lock(1414677809);

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE SCHEMA IF NOT EXISTS trail_server;

CREATE TABLE IF NOT EXISTS trail_server.schema_migrations (
    version integer PRIMARY KEY,
    migration_name text NOT NULL UNIQUE,
    source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
    applied_at_utc timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS trail_server.runtime_probe (
    id smallint PRIMARY KEY CHECK (id = 1),
    initialized_at_utc timestamptz NOT NULL,
    startup_count bigint NOT NULL DEFAULT 0 CHECK (startup_count >= 0),
    last_started_at_utc timestamptz NOT NULL
);

INSERT INTO trail_server.runtime_probe (
    id,
    initialized_at_utc,
    startup_count,
    last_started_at_utc
)
VALUES (1, CURRENT_TIMESTAMP, 0, CURRENT_TIMESTAMP)
ON CONFLICT (id) DO NOTHING;

INSERT INTO trail_server.schema_migrations (
    version,
    migration_name,
    source_sha256
)
VALUES (1, 'V001__foundation.sql', '__MIGRATION_CHECKSUM__')
ON CONFLICT (version) DO NOTHING;
