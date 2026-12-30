SELECT pg_advisory_xact_lock(1414677809);

CREATE TABLE IF NOT EXISTS trail_server.operator_notes (
    note_id uuid PRIMARY KEY,
    idempotency_key uuid NOT NULL UNIQUE,
    category text NOT NULL
        CHECK (category IN ('general', 'trail_condition', 'maintenance')),
    summary text NOT NULL
        CHECK (summary = btrim(summary) AND char_length(summary) BETWEEN 1 AND 160),
    details text NULL
        CHECK (details IS NULL OR (details = btrim(details) AND char_length(details) BETWEEN 1 AND 1000)),
    recorded_at_utc timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO trail_server.schema_migrations (
    version,
    migration_name,
    source_sha256
)
VALUES (2, 'V002__operator_notes.sql', '__MIGRATION_CHECKSUM__')
ON CONFLICT (version) DO NOTHING;
