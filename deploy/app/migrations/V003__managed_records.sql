-- Candidate schema extension: apply only through an independently validated migration run.
-- V001/V002 remain immutable. No existing notes, privileges or records are deleted.
SELECT pg_advisory_xact_lock(1414677809);
CREATE TABLE trail_server.named_accounts (
 account_id uuid PRIMARY KEY, username text NOT NULL UNIQUE,
 password_hash text NOT NULL, role text NOT NULL CHECK(role IN ('admin','viewer')),
 disabled boolean NOT NULL DEFAULT false
);
CREATE TABLE trail_server.named_sessions (
 token_hash text PRIMARY KEY CHECK(token_hash ~ '^[0-9a-f]{64}$'),
 account_id uuid NOT NULL REFERENCES trail_server.named_accounts(account_id),
 expires_at_utc timestamptz NOT NULL
);
CREATE TABLE trail_server.managed_groups (
 id uuid PRIMARY KEY, name text NOT NULL CHECK(name=btrim(name) AND char_length(name) BETWEEN 1 AND 80),
 recorded_at_utc timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE trail_server.managed_devices (
 id uuid PRIMARY KEY, name text NOT NULL CHECK(name=btrim(name) AND char_length(name) BETWEEN 1 AND 80),
 recorded_at_utc timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE trail_server.device_memberships (
 group_id uuid NOT NULL REFERENCES trail_server.managed_groups(id),
 device_id uuid NOT NULL REFERENCES trail_server.managed_devices(id),
 actor_id uuid NOT NULL REFERENCES trail_server.named_accounts(account_id),
 recorded_at_utc timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(group_id,device_id)
);
CREATE TABLE trail_server.record_requests (
 actor_id uuid NOT NULL REFERENCES trail_server.named_accounts(account_id),
 request_id uuid NOT NULL, payload_hash text NOT NULL, result_id uuid NOT NULL,
 PRIMARY KEY(actor_id,request_id)
);
CREATE TABLE trail_server.record_audit (
 audit_id uuid PRIMARY KEY, actor_id uuid NOT NULL REFERENCES trail_server.named_accounts(account_id),
 action text NOT NULL CHECK(action IN ('group.create','device.create','membership.create')),
 target_id uuid NOT NULL, group_id uuid NULL, authority_confirmed boolean NOT NULL CHECK(authority_confirmed),
 recorded_at_utc timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
REVOKE ALL ON trail_server.named_accounts,trail_server.named_sessions,trail_server.managed_groups,trail_server.managed_devices,trail_server.device_memberships,trail_server.record_requests,trail_server.record_audit FROM PUBLIC;
GRANT SELECT ON trail_server.named_accounts TO trail_server_api;
GRANT SELECT,INSERT,DELETE ON trail_server.named_sessions TO trail_server_api;
GRANT SELECT ON trail_server.managed_groups,trail_server.managed_devices,trail_server.device_memberships,trail_server.record_requests,trail_server.record_audit TO trail_server_api;
GRANT INSERT(id,name) ON trail_server.managed_groups,trail_server.managed_devices TO trail_server_api;
GRANT INSERT(group_id,device_id,actor_id) ON trail_server.device_memberships TO trail_server_api;
GRANT INSERT(actor_id,request_id,payload_hash,result_id) ON trail_server.record_requests TO trail_server_api;
GRANT INSERT(audit_id,actor_id,action,target_id,group_id,authority_confirmed) ON trail_server.record_audit TO trail_server_api;
INSERT INTO trail_server.schema_migrations(version,migration_name,source_sha256)
VALUES(3,'V003__managed_records.sql','__MIGRATION_CHECKSUM__');

-- Runtime cannot update accounts. This narrow owner function acquires the row lock
-- needed to serialize admitted writes with administrator revocation.
CREATE FUNCTION trail_server.lock_record_actor(uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT role='admin' AND NOT disabled FROM trail_server.named_accounts WHERE account_id=$1 FOR SHARE
$$;
REVOKE ALL ON FUNCTION trail_server.lock_record_actor(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION trail_server.lock_record_actor(uuid) TO trail_server_api;