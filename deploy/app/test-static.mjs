import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

const requiredFiles = [
  "server/TrailServer.Api/TrailServer.Api.csproj",
  "server/TrailServer.Api/Program.cs",
  "server/TrailServer.Api/Configuration/TrailServerOptions.cs",
  "server/TrailServer.Api/Configuration/OperatorNotesOptions.cs",
  "server/TrailServer.Api/Configuration/AdminAccessOptions.cs",
  "server/TrailServer.Api/Domain/OperatorNoteContracts.cs",
  "server/TrailServer.Api/Security/AdminAccessToken.cs",
  "server/TrailServer.Api/Persistence/DatabaseOptions.cs",
  "server/TrailServer.Api/Persistence/DatabaseStatus.cs",
  "server/TrailServer.Api/Persistence/DatabaseConnectionFactory.cs",
  "server/TrailServer.Api/Persistence/PostgresDatabaseStatusProvider.cs",
  "server/TrailServer.Api/Persistence/DatabaseStartupProbe.cs",
  "server/TrailServer.Api/Persistence/OperatorNoteStore.cs",
  "server/TrailServer.Api/Radio/IServerRadioStatus.cs",
  "server/TrailServer.Api/Radio/UnavailableServerRadioStatus.cs",
  "server/TrailServer.Api/Dockerfile",
  "deploy/app/compose.yaml",
  "deploy/app/migrations/V001__foundation.sql",
  "deploy/app/migrations/V002__operator_notes.sql",
  "deploy/app/migrations/bootstrap-roles.sh",
  "deploy/app/migrations/run-migrations.sh",
  "deploy/app/docker-nftables.conf",
  "deploy/app/install-app.sh",
  "deploy/app/app-profile.sh",
  "deploy/app/test-app-profile.sh",
  "deploy/app/verify-app.sh",
  "deploy/app/verify-persistence.sh",
  "deploy/app/backup-database.sh",
  "deploy/app/verify-backup-restore.sh",
];

for (const file of requiredFiles) {
  assert.ok(fs.existsSync(path.join(root, file)), `missing ${file}`);
}

const project = read("server/TrailServer.Api/TrailServer.Api.csproj");
const program = read("server/TrailServer.Api/Program.cs");
const databaseOptions = read("server/TrailServer.Api/Persistence/DatabaseOptions.cs");
const databaseConnection = read("server/TrailServer.Api/Persistence/DatabaseConnectionFactory.cs");
const databaseStatus = read("server/TrailServer.Api/Persistence/PostgresDatabaseStatusProvider.cs");
const databaseProbe = read("server/TrailServer.Api/Persistence/DatabaseStartupProbe.cs");
const operatorNoteContract = read("server/TrailServer.Api/Domain/OperatorNoteContracts.cs");
const operatorNoteStore = read("server/TrailServer.Api/Persistence/OperatorNoteStore.cs");
const operatorNoteOptions = read("server/TrailServer.Api/Configuration/OperatorNotesOptions.cs");
const adminAccessOptions = read("server/TrailServer.Api/Configuration/AdminAccessOptions.cs");
const adminAccessToken = read("server/TrailServer.Api/Security/AdminAccessToken.cs");
const radio = read("server/TrailServer.Api/Radio/UnavailableServerRadioStatus.cs");
const appsettings = read("server/TrailServer.Api/appsettings.json");
const dockerfile = read("server/TrailServer.Api/Dockerfile");
const compose = read("deploy/app/compose.yaml");
const apiCompose = compose.slice(
  compose.indexOf("  trail-server-api:"),
  compose.indexOf("\nvolumes:")
);
const migration = read("deploy/app/migrations/V001__foundation.sql");
const migrationSha256 = crypto.createHash("sha256").update(migration).digest("hex");
const operatorNotesMigration = read("deploy/app/migrations/V002__operator_notes.sql");
const operatorNotesMigrationSha256 = crypto.createHash("sha256").update(operatorNotesMigration).digest("hex");
const roleBootstrap = read("deploy/app/migrations/bootstrap-roles.sh");
const migrationRunner = read("deploy/app/migrations/run-migrations.sh");
const installer = read("deploy/app/install-app.sh");
const dockerNftables = read("deploy/app/docker-nftables.conf");
const caddy = read("deploy/host/files/Caddyfile");
const verifier = read("deploy/app/verify-app.sh");
const persistenceVerifier = read("deploy/app/verify-persistence.sh");
const databaseBackup = read("deploy/app/backup-database.sh");
const restoreVerifier = read("deploy/app/verify-backup-restore.sh");
const consolePage = read("deploy/host/files/index.html");

assert.ok(project.includes("<TargetFramework>net10.0</TargetFramework>"), "service must target net10.0");
assert.ok(dockerfile.includes("dotnet/sdk:10.0-noble") && dockerfile.includes("dotnet/aspnet:10.0-noble"), "container images must match the target framework");
assert.ok(project.includes('<PackageReference Include="Npgsql" Version="10.0.4"'), "service must pin the .NET 10 Npgsql dependency");
assert.ok(program.includes('app.MapGet("/api/health"'), "service health endpoint is missing");
assert.ok(program.includes("operational = false"), "service must reject an operational claim");
assert.ok(program.includes("PostgresDatabaseStatusProvider"), "database status provider is not registered");
assert.ok(program.includes("DatabaseStartupProbe"), "database restart probe is not registered");
assert.ok(program.includes("schemaVersion = databaseStatus.SchemaVersion"), "health response omits the schema version");
assert.ok(program.includes('app.MapPost("/api/admin/v1/operator-notes"'), "versioned operator-note write endpoint is missing");
assert.ok(program.includes('app.MapGet("/api/admin/v1/operator-notes"'), "versioned operator-note list endpoint is missing");
assert.ok(program.includes('app.MapGet("/api/admin/v1/operator-notes/{noteId:guid}"'), "versioned operator-note read endpoint is missing");
assert.ok(!program.includes("/api/development/operator-notes"), "legacy anonymous operator-note route must be removed");
assert.ok(program.includes("GetRequiredService<SignInGuard>().Try(") && !program.includes("configuredAdminAccess.Authenticate"), "operator-note routes must require administrator authentication");
assert.ok(program.includes("StatusCodes.Status401Unauthorized"), "invalid administrator credentials must fail closed");
assert.ok(program.includes("UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow"), "operator-note JSON must reject unknown fields");
assert.ok(program.includes("MaxRequestBodySize = OperatorNoteContract.MaximumBodyBytes"), "operator-note request body must be bounded by Kestrel");
assert.ok(program.includes('response.Headers.CacheControl = "no-store"'), "operator-note responses must disable caching");
assert.ok(!program.includes("AddCors") && !program.includes("UseCors"), "operator-note prototype must not enable permissive CORS");
assert.ok(databaseOptions.includes("Path.IsPathFullyQualified"), "enabled database password path must be absolute");
assert.ok(databaseOptions.includes('Username { get; init; } = "trail_server_api"'), "API database options must default to the runtime role");
assert.ok(databaseOptions.includes('PasswordFile { get; init; } = "/run/secrets/trail_server_db_api_password"'), "API database options must default to the runtime credential");
assert.ok(databaseConnection.includes("File.ReadAllTextAsync"), "database password must be read from a mounted file");
assert.ok(databaseConnection.includes("IncludeErrorDetail = false"), "database errors must omit server detail");
assert.ok(databaseConnection.includes("GssEncryptionMode = GssEncryptionMode.Disable"), "database connections must not probe for Kerberos");
assert.ok(databaseConnection.includes("LogParameters = false"), "database parameters must not be logged");
assert.ok(databaseStatus.includes('Unavailable("connection-or-schema-unavailable")'), "database failure reason must be privacy-safe");
assert.ok(databaseProbe.includes("startup_count = startup_count + 1"), "database restart probe must record application starts");
assert.ok(radio.includes('Availability: "unavailable"'), "radio must default unavailable");
assert.ok(radio.includes('Reason: "not-configured"'), "radio must explain unavailable state");
assert.ok(compose.includes('"127.0.0.1:5080:8080"'), "container port must bind only to host loopback");
assert.ok(compose.includes('"127.0.0.1:5443:8443"') && !/^\s+- "(?!127\.0\.0\.1:)[\d.:]+:\d+"/m.test(compose), "the secure Gateway link must bind only to host loopback");
assert.ok(compose.includes('"127.0.0.1:5444:8444"'), "the encrypted pages must bind only to host loopback");
assert.ok(compose.includes("postgis/postgis:17-3.5@sha256:01a6a70e41e6c4467c8f55f6063555ed72db2d6662cd0d571040d42eadaeb6f6"), "PostGIS image must use the accepted immutable digest");
assert.ok(compose.includes("name: trail-server-postgres-data"), "database volume must have a stable explicit name");
assert.ok(compose.includes("database:\n    internal: true"), "database network must be internal");
assert.ok(!compose.match(/trail-server-db:[\s\S]{0,700}\n\s+ports:/), "database must not publish a host port");
assert.ok(compose.includes("POSTGRES_PASSWORD_FILE: /run/secrets/trail_server_db_bootstrap_password"), "database bootstrap password must use its own mounted secret");
assert.ok(compose.includes("PGUSER: trail_server_migration"), "migration service must use the migration-owner role");
assert.ok(compose.includes("trail-server-backup:"), "Compose must provide a bounded backup client");
assert.ok(compose.includes('profiles: ["maintenance"]'), "backup client must be opt-in");
assert.ok(compose.includes('PGOPTIONS: "-c default_transaction_read_only=on -c lock_timeout=5000"'), "backup client must enforce read-only bounded database access");
assert.ok(compose.includes("TrailServer__Database__Username: trail_server_api"), "API must use the bounded runtime role");
assert.ok(compose.includes("TrailServer__Database__PasswordFile: /run/secrets/trail_server_db_api_password"), "API must use the bounded runtime credential");
assert.ok(compose.includes('TrailServer__OperatorNotes__WritesEnabled: "true"'), "deployment must explicitly enable operator-note writes");
assert.ok(appsettings.includes('"OperatorNotes"') && appsettings.includes('"WritesEnabled": false'), "operator-note writes must default disabled");
assert.ok(appsettings.includes('"AdminAccess"') && appsettings.includes('"Enabled": false'), "administrator access must default disabled");
assert.ok(adminAccessOptions.includes("TokenFile"), "administrator access must use a mounted token file");
assert.ok(adminAccessToken.includes("CryptographicOperations.FixedTimeEquals"), "administrator token comparison must be fixed-time");
assert.ok(adminAccessToken.includes("SHA256.HashData"), "administrator token comparison must not retain plaintext comparison state");
assert.ok(compose.includes('TrailServer__AdminAccess__Enabled: "true"'), "deployment must explicitly enable administrator authentication");
assert.ok(compose.includes("TrailServer__AdminAccess__TokenFile: /run/secrets/trail_server_admin_token"), "API must read the administrator token from its mounted secret");
assert.ok(compose.includes("trail_server_admin_token:"), "Compose must define the administrator token secret");
assert.ok(compose.includes("condition: service_completed_successfully"), "role bootstrap and migrations must fail closed before the API starts");
assert.ok(!apiCompose.includes("trail_server_db_bootstrap_password"), "API must not receive the bootstrap credential");
assert.ok(!apiCompose.includes("trail_server_db_migration_password"), "API must not receive the migration credential");
assert.ok(compose.includes('user: "1654:1654"'), "API container identity must match the bounded secret-reader group");
assert.ok(!compose.match(/POSTGRES_PASSWORD:\s*[^\n$]/), "Compose must not contain a literal database password");
assert.ok(!compose.includes("network_mode: host"), "service must retain its network namespace");
assert.ok(!compose.match(/\/dev\/|devices:|privileged:/), "the containers get no hardware access");
assert.ok(compose.includes("no-new-privileges:true"), "container must reject privilege escalation");
assert.ok(compose.includes("cap_drop:\n      - ALL"), "container must drop Linux capabilities");
assert.ok(dockerNftables.includes("After=nftables.service"), "Docker must start after nftables");
assert.ok(dockerNftables.includes("PartOf=nftables.service"), "Docker restart must follow nftables restart");
assert.match(caddy, /handle \/api\/\* \{\s+reverse_proxy 127\.0\.0\.1:5080\s+\}/, "Caddy API proxy is missing");
assert.ok(verifier.startsWith("#!/usr/bin/env bash\nset -Eeuo pipefail"), "app verifier is not fail-closed");
assert.ok(verifier.includes('"operational":false'), "app verifier must reject an operational claim");
assert.ok(verifier.includes('"database":{"status":"ready"'), "app verifier must require database readiness");
assert.ok(verifier.includes('schemaVersion\\":$app_schema,'), "app verifier must require the selected schema version");
assert.ok(verifier.includes("operator-notes?limit=1"), "app verifier must exercise the bounded operator-note read route");
assert.ok(verifier.includes("operator-note route must reject anonymous access"), "app verifier must prove anonymous operator-note refusal");
assert.ok(verifier.includes('--config -') && verifier.includes('Authorization: Bearer ${token}'), "app verifier must pass the mounted administrator token outside process arguments");
assert.ok(verifier.includes("stat --format='%u:%g:%a'") && verifier.includes("'0:1654:440'"), "app verifier must require exact administrator-token ownership and mode");
assert.ok(verifier.includes("operator-note route must reject an incorrect administrator token"), "app verifier must reject a syntactically valid incorrect token");
assert.ok(verifier.includes("operator-note route prefix must authenticate before endpoint processing"), "app verifier must cover collection methods and item routes");
assert.ok(verifier.includes("matching same-origin operator-note console"), "app verifier must prove the matching console release");
assert.ok(verifier.includes("docker port trail-server-db 5432/tcp"), "app verifier must reject a published database port");
assert.ok(installer.includes("/etc/trail-server/secrets"), "installer must store generated secrets outside the repository");
assert.ok(installer.includes("openssl rand -hex 32") && installer.includes('ADMIN_TOKEN_FILE="${SECRET_DIR}/admin-token"'), "installer must generate the administrator token outside the repository");
assert.ok(installer.includes('chown root:1654 "${DATABASE_API_PASSWORD_FILE}" "${ADMIN_TOKEN_FILE}"'), "administrator token must be readable only by root and the API group");
assert.ok(installer.includes('"${admin_token}" != "${api_password}"'), "administrator token must remain distinct from database credentials");
assert.ok(installer.includes('install -m 0644 "${CONSOLE_SOURCE}" /var/www/trail-server/index.html'), "application upgrades must publish their matching console file");
assert.ok(installer.includes('"${MAP_PAGE_SOURCE}/map.html" "${MAP_PAGE_SOURCE}/map.js" "${MAP_PAGE_SOURCE}/map.css" "${MAP_PAGE_SOURCE}/bars.js" "${MAP_PAGE_SOURCE}/wall.js" /var/www/trail-server/') && installer.includes('"${MAP_PAGE_SOURCE}/vendor/pmtiles-4.2.1.js" "${MAP_PAGE_SOURCE}/vendor/qrcode-generator-2.0.4.js" "${MAP_PAGE_SOURCE}/vendor/esptool-js-0.8.1.js" /var/www/trail-server/vendor/'), "application upgrades must publish the read-only map page and its local browser files");
assert.ok(installer.includes("rm -f /var/www/trail-server/network.html /var/www/trail-server/network.js"), "an upgrade must take the old open network page away");
assert.ok(compose.includes("- /var/lib/trail-server/settings:/var/lib/trail-server/settings:rw") && compose.includes("TrailServer__Settings__File: /var/lib/trail-server/settings/settings.json")
  && installer.includes('install -d -o 1654 -g 1654 -m 0700 "${SETTINGS_ROOT}"'), "the admin settings must persist in a folder only the API reads");
assert.ok(installer.includes('"${MAP_PAGE_SOURCE}/setup.html" "${MAP_PAGE_SOURCE}/setup.js" "${MAP_PAGE_SOURCE}/admin.html" "${MAP_PAGE_SOURCE}/admin.js" "${MAP_PAGE_SOURCE}/calls.js" "${MAP_PAGE_SOURCE}/urgent.js" "${MAP_PAGE_SOURCE}/demo.html" "${MAP_PAGE_SOURCE}/demo.js" "${MAP_PAGE_SOURCE}/board.js" "${MAP_PAGE_SOURCE}/home.js" "${MAP_PAGE_SOURCE}/search.js" "${MAP_PAGE_SOURCE}/maps.js" "${MAP_PAGE_SOURCE}/gateways.js" "${MAP_PAGE_SOURCE}/firmware.js" "${MAP_PAGE_SOURCE}/admin.css" "${MAP_PAGE_SOURCE}/signin-terrain.svg" "${MAP_PAGE_SOURCE}/version.json" /var/www/trail-server/'), "application upgrades must publish the admin screen");
assert.ok(compose.includes("- /var/lib/trail-server/firmware:/var/lib/trail-server/firmware:ro") && compose.includes("TrailServer__Firmware__RootDirectory: /var/lib/trail-server/firmware")
  && installer.includes('install -d -o root -g root -m 0755 "${FIRMWARE_ROOT}"'), "the API may only read the board firmware");
assert.ok(read(".gitattributes").includes("server/TrailServer.Api/wwwroot/version.json export-subst"), "an update package must carry its version");
const { version, status, ...stamp } = JSON.parse(read("server/TrailServer.Api/wwwroot/version.json"));
assert.match(version, /^\d+\.\d+\.\d+$/, "the version people see has three parts");
assert.ok(["dev", "test", "demo", "release"].includes(status), "only the labels of the version tracker");
assert.deepEqual(stamp, { commit: "$" + "Format:%H$", date: "$" + "Format:%cs$" }, "git archive fills in the version");
assert.ok(read("deploy/app/compose.yaml").includes('TrailServer__Maps__OpenOnLocalNetwork: "${TRAIL_SERVER_MAPS_OPEN_ON_LOCAL_NETWORK:-true}"'), "the map is a read-only view for the local network by default");
assert.ok(installer.includes('install -m 0400 "${LEGACY_DATABASE_PASSWORD_FILE}"'), "installer must copy the deployed bootstrap credential during upgrade");
assert.ok(installer.indexOf('install -m 0400 "${LEGACY_DATABASE_PASSWORD_FILE}"') < installer.indexOf('app_compose pull'), "legacy credential must remain available during pre-deployment work");
assert.ok(installer.includes("Legacy and bootstrap database credentials do not match"), "installer must reject an ambiguous credential transition");
assert.ok(installer.includes('readonly LEGACY_DATABASE_PGPASS_FILE="${SECRET_DIR}/database-pgpass"'), "installer must track the credential-bearing first pgpass path");
assert.ok(installer.includes("Legacy and bootstrap database pgpass files do not match"), "installer must reject an ambiguous pgpass transition");
assert.ok(installer.includes('cmp --silent "${LEGACY_DATABASE_PGPASS_FILE}"'), "installer must compare the legacy and bootstrap pgpass files");
assert.ok(installer.indexOf("Legacy and bootstrap database pgpass files do not match") < installer.indexOf('app_compose pull'), "legacy pgpass must remain verified during pre-deployment work");
assert.ok(!installer.includes('rm -f -- "${LEGACY_DATABASE_PASSWORD_FILE}"'), "installer must retain legacy credentials until persistence verification");
const legacyRemoval = persistenceVerifier.indexOf('rm -f -- "${LEGACY_DATABASE_PASSWORD_FILE}" "${LEGACY_DATABASE_PGPASS_FILE}"');
assert.ok(legacyRemoval > persistenceVerifier.indexOf("starts_after > starts_before"), "legacy credentials may be removed only after persistence continuity");
assert.ok(legacyRemoval > persistenceVerifier.indexOf("volume_name"), "legacy credentials may be removed only after named-volume verification");
assert.ok(persistenceVerifier.lastIndexOf('cmp --silent "${LEGACY_DATABASE_PASSWORD_FILE}"') < legacyRemoval, "legacy password must be compared immediately before retirement");
assert.ok(persistenceVerifier.lastIndexOf('cmp --silent "${LEGACY_DATABASE_PGPASS_FILE}"') < legacyRemoval, "legacy pgpass must be compared immediately before retirement");
assert.ok(persistenceVerifier.includes("Refusing to remove a mismatched legacy database credential"), "persistence verifier must fail closed before retiring the legacy path");
assert.ok(persistenceVerifier.includes("Refusing to remove a mismatched legacy database pgpass"), "persistence verifier must fail closed before retiring the legacy pgpass path");
assert.ok(persistenceVerifier.includes("for method in PUT PATCH DELETE"), "persistence verifier must reject operator-note mutation methods");
assert.ok(persistenceVerifier.includes("admin_curl") && persistenceVerifier.includes('--config -'), "persistence verifier must authenticate operator-note requests without exposing the token in process arguments");
assert.ok(persistenceVerifier.includes("for worker in 1 2 3 4"), "persistence verifier must exercise concurrent idempotent replays");
assert.ok(persistenceVerifier.includes("operator-note verifier record did not survive container recreation unchanged"), "persistence verifier must require exact operator-note survival");
assert.ok(persistenceVerifier.includes("TRAIL_SERVER_PERSISTENCE_RESULT=PASS schema=%s"), "persistence verifier must report the selected schema version");
assert.ok(databaseBackup.startsWith("#!/usr/bin/env bash\nset -Eeuo pipefail"), "database backup must be fail-closed");
assert.ok(databaseBackup.includes("/var/backups/trail-server"), "database backup must use the bounded root-only directory");
assert.ok(databaseBackup.includes("--format=custom") && databaseBackup.includes("--schema=\"${DATABASE_SCHEMA}\""), "database backup must use a schema-scoped custom dump");
assert.ok(databaseBackup.includes("--no-owner --no-privileges"), "database backup must not capture deployment role ownership or grants");
assert.ok(databaseBackup.includes("stop trail-server-api") && databaseBackup.includes("start trail-server-api"), "database backup must quiesce and restore the only application writer");
assert.ok(databaseBackup.includes("trail-server-backup"), "database backup must use the bounded migration-role client");
assert.ok(databaseBackup.includes("flock --nonblock"), "database backup must reject concurrent capture");
assert.ok(databaseBackup.includes("mv --no-clobber"), "database backup must publish one bundle without overwriting");
assert.ok(databaseBackup.includes("BACKUP_RECOVERY_FAIL"), "database backup must report API recovery failure");
assert.ok(databaseBackup.includes("source_state_sha256"), "database backup must bind a privacy-safe source-state digest");
assert.ok(databaseBackup.includes("chmod 0600"), "database backup artifacts must remain root-only");
assert.ok(!databaseBackup.includes("database-bootstrap-password") && !databaseBackup.includes("database-migration-password"), "database backup must not read credential files");
assert.ok(restoreVerifier.startsWith("#!/usr/bin/env bash\nset -Eeuo pipefail"), "restore verifier must be fail-closed");
assert.ok(restoreVerifier.includes("--network none"), "restore verifier must deny all network access");
assert.ok(restoreVerifier.includes("trail-server-restore-${PROOF_TOKEN}"), "restore verifier resources must be disposable and uniquely scoped");
assert.ok(restoreVerifier.includes("org.limitedunderground.trail-server.restore-proof"), "restore verifier must label resources for guarded cleanup");
assert.ok(restoreVerifier.includes("docker volume rm \"${RESTORE_VOLUME}\""), "restore verifier must clean only its disposable volume");
assert.ok(!restoreVerifier.includes("docker volume rm \"${LIVE_VOLUME}\"") && !restoreVerifier.includes("down -v"), "restore verifier must never remove the live volume");
assert.ok(restoreVerifier.includes("live database volume attachment changed during restore proof"), "restore verifier must prove the live volume attachment is unchanged");
assert.ok(restoreVerifier.includes("--role trail_server_migration"), "restore verifier must restore objects as the migration owner");
assert.ok(restoreVerifier.includes("restored runtime grants are not least privilege"), "restore verifier must dynamically check restored runtime grants");
assert.ok(restoreVerifier.includes("backup manifest keys are not exact"), "restore verifier must reject unknown or missing manifest keys");
assert.ok(restoreVerifier.includes("REVOKE ALL PRIVILEGES ON DATABASE trail_restore FROM PUBLIC"), "restore verifier must remove default public database privileges");
assert.ok(restoreVerifier.includes("restored schema definition does not match"), "restore verifier must compare the schema definition digest");
assert.ok(restoreVerifier.includes("TRAIL_SERVER_RESTORE_RESULT=PASS schema=%s"), "restore verifier must emit a bounded PASS marker");
assert.ok(installer.includes('chown root:1654 "${DATABASE_API_PASSWORD_FILE}"'), "API credential must grant only the API group read access");
assert.ok(installer.includes('chmod 0440 "${DATABASE_API_PASSWORD_FILE}"'), "API credential must reject world access");
assert.ok(installer.includes('chmod 0400'), "bootstrap and migration credentials must remain root-only");
assert.ok(installer.includes('"${migration_password}" != "${api_password}"'), "installer must reject reused database credentials");
assert.ok(installer.indexOf("select_app_profile ") >= 0 && installer.indexOf("select_app_profile ") < installer.indexOf("install -d"), "select host profile before writing");
assert.ok(installer.includes('app_compose up --detach') && persistenceVerifier.includes('app_compose up --detach'), "preserve profile on recreation");
assert.doesNotMatch(installer, /install .*\/etc\/caddy\/Caddyfile/, "application update must not replace the host Caddyfile");
assert.ok(installer.includes('verify-app.sh" "$app_profile"'), "verify selected profile after update");
if (process.platform === "linux") {
  execFileSync("bash", ["deploy/app/test-app-profile.sh"], { stdio: "inherit" });
}
const imagePull = installer.indexOf('app_compose pull');
assert.ok(imagePull >= 0 && imagePull < installer.indexOf("systemctl restart docker"), "database images must be fetched before Docker restart");
assert.ok(installer.includes("trail-server-db trail-server-db-bootstrap trail-server-migrate"), "installer must fetch every database service image before interruption");
assert.ok(installer.indexOf("build trail-server-api") < installer.indexOf("systemctl restart docker"), "API must build before Docker restart");
assert.ok(migration.includes("CREATE EXTENSION IF NOT EXISTS postgis"), "foundation migration must enable PostGIS");
assert.ok(migration.includes("trail_server.schema_migrations"), "foundation migration must create schema history");
assert.ok(migration.includes("trail_server.runtime_probe"), "foundation migration must create the restart probe");
assert.ok(migration.includes("__MIGRATION_CHECKSUM__"), "foundation migration must record its source checksum");
assert.equal(migrationSha256, "fbc62fdb231b40e157cfb44f59fc37bab790786d169c365d2901ebdc0f8f02e9", "foundation migration source hash changed");
assert.ok(migrationRunner.includes("readonly expected_v001_sha256='fbc62fdb231b40e157cfb44f59fc37bab790786d169c365d2901ebdc0f8f02e9'"), "migration runner must pin the accepted V001 source hash");
assert.ok(migrationRunner.includes("foundation migration source does not match the accepted checksum"), "migration runner must reject a rewritten V001 before database work");
assert.ok(migrationRunner.includes("applied migration checksum does not match public source"), "migration runner must fail closed on source drift");
assert.ok(operatorNotesMigration.includes("trail_server.operator_notes"), "V002 must create operator notes");
assert.ok(operatorNotesMigration.includes("recorded_at_utc timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP"), "database must own the note timestamp");
assert.ok(operatorNotesMigration.includes("__MIGRATION_CHECKSUM__"), "V002 must record its source checksum");
assert.equal(operatorNotesMigrationSha256, "edcd7755f85a96f950c34d7af2ddd31f72245d90d59b4f85823e7c72b8acd70d", "operator-notes migration source hash changed");
assert.ok(migrationRunner.includes("readonly expected_v002_sha256='edcd7755f85a96f950c34d7af2ddd31f72245d90d59b4f85823e7c72b8acd70d'"), "migration runner must pin the accepted V002 source hash");
assert.ok(migrationRunner.includes("operator-notes migration source does not match the accepted checksum"), "migration runner must reject rewritten V002 source");
assert.ok(roleBootstrap.includes("CREATE ROLE trail_server_migration"), "role bootstrap must create a dedicated migration owner");
assert.ok(roleBootstrap.includes("CREATE ROLE trail_server_api"), "role bootstrap must create a dedicated API runtime role");
assert.ok(roleBootstrap.includes("ALTER SCHEMA trail_server OWNER TO trail_server_migration"), "migration role must own the application schema");
assert.ok(roleBootstrap.includes("ALTER TABLE IF EXISTS trail_server.operator_notes OWNER TO trail_server_migration"), "role bootstrap must reconcile restored operator-note ownership");
assert.ok(roleBootstrap.includes("REVOKE ALL PRIVILEGES ON DATABASE trail_server FROM PUBLIC"), "database must remove inherited public access");
assert.ok(roleBootstrap.includes("REVOKE ALL ON SCHEMA public FROM PUBLIC"), "unrelated public schema access must be removed");
assert.ok(roleBootstrap.includes("GRANT CONNECT ON DATABASE trail_server TO trail_server_migration"), "migration owner must receive database connect authority");
assert.ok(!roleBootstrap.includes("GRANT CONNECT, CREATE ON DATABASE trail_server TO trail_server_migration"), "migration owner must not create arbitrary schemas");
assert.ok(roleBootstrap.includes("NOSUPERUSER NOCREATEDB NOCREATEROLE"), "application roles must reject administrative attributes");
assert.ok(roleBootstrap.includes("LOGIN NOSUPERUSER"), "application roles must remain explicit login roles");
assert.ok(roleBootstrap.includes("application database roles have unexpected membership edges"), "role bootstrap must reject inherited privilege edges");
assert.ok(migrationRunner.includes("privileged extension and owned application schema prerequisites are missing"), "migration runner must verify bootstrap prerequisites");
assert.ok(migrationRunner.includes("/^CREATE EXTENSION IF NOT EXISTS postgis;$/d"), "migration runner must leave privileged extension creation to bootstrap");
assert.ok(migrationRunner.includes("/^CREATE SCHEMA IF NOT EXISTS trail_server;$/d"), "migration runner must stay within the owned application schema");
assert.ok(migrationRunner.includes("GRANT SELECT ON trail_server.schema_migrations TO trail_server_api"), "API must receive bounded migration-ledger access");
assert.ok(migrationRunner.includes("GRANT SELECT ON trail_server.runtime_probe TO trail_server_api"), "API must receive runtime-probe read access");
assert.ok(migrationRunner.includes("GRANT UPDATE (startup_count, last_started_at_utc)"), "API updates must be limited to mutable runtime-probe columns");
assert.ok(!migrationRunner.includes("GRANT SELECT, UPDATE ON trail_server.runtime_probe"), "API must not receive table-wide runtime-probe updates");
assert.ok(migrationRunner.includes("GRANT SELECT ON trail_server.operator_notes TO trail_server_api"), "API must receive operator-note read access");
assert.ok(migrationRunner.includes("GRANT INSERT (note_id, idempotency_key, category, summary, details)"), "API insert must omit the database-owned timestamp");
assert.ok(!migrationRunner.includes("GRANT INSERT ON trail_server.operator_notes"), "API must not receive table-wide operator-note insert");
assert.ok(verifier.includes("least-privilege API grants"), "app verifier must inspect runtime database grants");
assert.ok(verifier.includes("migration role must be confined to its owned application schema"), "app verifier must reject database-wide migration CREATE authority");
assert.ok(verifier.includes("rolcanlogin") && verifier.includes("NOT rolinherit"), "app verifier must require login without inherited role authority");
assert.ok(verifier.includes("migration and API roles must have no membership edges"), "app verifier must reject role membership edges");
assert.ok(verifier.includes("has_column_privilege") && verifier.includes("initialized_at_utc', 'UPDATE'"), "app verifier must test mutable and immutable probe columns dynamically");
assert.ok(verifier.includes("operator_notes', 'recorded_at_utc', 'INSERT'"), "app verifier must reject API timestamp insertion");
assert.ok(verifier.includes("operator notes must grant no table privileges to PUBLIC"), "app verifier must reject public note privileges");
assert.ok(persistenceVerifier.includes("down --remove-orphans"), "persistence verifier must recreate containers");
assert.ok(!persistenceVerifier.includes("down -v"), "persistence verifier must never delete volumes");
assert.ok(persistenceVerifier.includes("initialized_after") && persistenceVerifier.includes("starts_after > starts_before"), "persistence verifier must prove identity and startup continuity");
assert.ok(persistenceVerifier.includes("idempotent replay did not return the same record"), "persistence verifier must prove note idempotency");
assert.ok(persistenceVerifier.includes("conflicting replay was not rejected"), "persistence verifier must prove note conflict refusal");
assert.ok(persistenceVerifier.includes("did not survive container recreation unchanged"), "persistence verifier must prove durable operator notes");
assert.ok(operatorNoteContract.includes("JsonUnmappedMemberHandling.Disallow"), "operator-note request must reject unknown JSON fields");
assert.ok(operatorNoteContract.includes("!value.Any(char.IsControl)"), "operator-note text must reject control characters");
assert.ok(operatorNoteStore.includes("ON CONFLICT (idempotency_key) DO NOTHING"), "operator-note insert must be idempotent");
assert.ok(operatorNoteStore.includes("GetByIdempotencyKeyAsync"), "operator-note conflict resolution must use a separate read");
assert.ok(operatorNoteStore.includes("NpgsqlDbType"), "operator-note SQL values must use typed parameters");
assert.ok(operatorNoteOptions.includes("WritesEnabled"), "operator-note writes need explicit configuration authority");
assert.ok(consolePage.includes('id="database-state"'), "development console must show database status");
assert.ok(consolePage.includes("health.database.schemaVersion"), "development console must render the live schema version");
assert.ok(verifier.includes('"radio":{"status":"unavailable","reason":"not-configured"}') && verifier.includes('"radio":{"status":"connected","reason":"gateway-link"}'), "app verifier must accept a server with or without a linked Gateway");
assert.ok(verifier.includes("127.0.0.1:5080->8080/tcp"), "app verifier must require loopback publication");

assert.ok(compose.includes("TrailServer__GatewayLink__StateFile: /var/lib/trail-server/settings/live-state.json"), "positions and messages must outlive the container");
assert.ok(installer.includes("systemctl enable --now trail-server-daily-backup.timer"), "installer must switch the daily backup on");
for (const unit of [".socket", ".service"]) assert.ok(!read("deploy/host/files/trail-server-gateway-tls" + unit).includes("\r"), "the secure link's units must have Unix line endings");
for (const file of ["trail-server-web-tls.socket", "trail-server-web-tls.service", "trail-server-address", "trail-server-address.service"]) assert.ok(!read("deploy/host/files/" + file).includes("\r"), "the encrypted pages' files must have Unix line endings");
assert.ok(compose.includes("TrailServer__WebPages__AuthorityFile: /var/lib/trail-server/web/web-authority.pem") && read("deploy/host/files/trail-server-daily-backup").includes("STATE='/var/lib/trail-server/settings'"), "the private key of the encrypted pages must be outside the folder that is backed up");
assert.ok(installer.includes("systemctl enable trail-server-address.service"), "the server must be told its own address");
const newCode = read("deploy/host/files/trail-server-new-admin-code"), codeSum = "meshtrail-admin-code-v1:";
assert.ok(!newCode.includes("\r") && newCode.includes(codeSum) && read("server/TrailServer.Api/Security/AdminAccessToken.cs").includes(codeSum), "the script and the server must work out the same value from a short admin code");
assert.ok(installer.includes("/usr/local/sbin/trail-server-new-admin-code"), "the installer must put the command for a new admin code in place");
for (const file of ["", ".service", ".timer"]) assert.ok(!read("deploy/host/files/trail-server-daily-backup" + file).includes("\r"), "daily backup files must have Unix line endings");

console.log(`Trail Server service scaffold checks passed (${requiredFiles.length} files).`);
