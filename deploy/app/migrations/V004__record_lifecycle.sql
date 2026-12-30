SELECT pg_advisory_xact_lock(1414677809);
ALTER TABLE trail_server.record_requests ADD COLUMN retired boolean NOT NULL DEFAULT false;
ALTER TABLE trail_server.record_requests ADD COLUMN resource_kind text NULL;
ALTER TABLE trail_server.record_requests ADD COLUMN resource_group uuid NULL;
CREATE TABLE trail_server.record_deletions (
 kind text NOT NULL CHECK(kind IN ('group','device')), target_id uuid NOT NULL,
 deleted_at_utc timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(kind,target_id)
);
ALTER TABLE trail_server.record_audit DROP CONSTRAINT record_audit_action_check;
ALTER TABLE trail_server.record_audit ADD CONSTRAINT record_audit_action_check
 CHECK(action IN ('group.create','device.create','membership.create','group.delete','device.delete'));
REVOKE ALL ON trail_server.record_deletions FROM PUBLIC;
GRANT SELECT,INSERT ON trail_server.record_deletions TO trail_server_api;
GRANT DELETE ON trail_server.managed_groups,trail_server.managed_devices,trail_server.device_memberships,trail_server.record_audit TO trail_server_api;
GRANT UPDATE(retired,payload_hash) ON trail_server.record_requests TO trail_server_api;
GRANT INSERT(resource_kind,resource_group,retired) ON trail_server.record_requests TO trail_server_api;
INSERT INTO trail_server.schema_migrations(version,migration_name,source_sha256)
VALUES(4,'V004__record_lifecycle.sql','__MIGRATION_CHECKSUM__');
CREATE FUNCTION trail_server.lock_record_target(text,uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF $1='group' THEN PERFORM id FROM trail_server.managed_groups WHERE id=$2 FOR UPDATE;
 ELSIF $1='device' THEN PERFORM id FROM trail_server.managed_devices WHERE id=$2 FOR UPDATE;
 ELSE RETURN false;
 END IF;
 RETURN FOUND;
END
$$;
REVOKE ALL ON FUNCTION trail_server.lock_record_target(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION trail_server.lock_record_target(text,uuid) TO trail_server_api;
