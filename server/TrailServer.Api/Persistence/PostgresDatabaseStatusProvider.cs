using Npgsql;

namespace TrailServer.Api.Persistence;

public sealed class PostgresDatabaseStatusProvider(DatabaseConnectionFactory connections) : IDatabaseStatusProvider
{
    public async Task<DatabaseStatus> GetStatusAsync(CancellationToken cancellationToken)
    {
        if (!connections.Enabled)
        {
            return Unavailable("not-configured");
        }

        try
        {
            await using var connection = await connections.OpenAsync(cancellationToken);
            await using var command = new NpgsqlCommand(
                """
                SELECT m.version,
                       p.initialized_at_utc,
                       p.startup_count,
                       p.last_started_at_utc
                FROM trail_server.schema_migrations AS m
                CROSS JOIN trail_server.runtime_probe AS p
                WHERE p.id = 1
                ORDER BY m.version DESC
                LIMIT 1
                """,
                connection)
            {
                CommandTimeout = connections.CommandTimeoutSeconds,
            };

            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            if (!await reader.ReadAsync(cancellationToken))
            {
                return Unavailable("schema-not-initialized");
            }

            return new(
                Availability: "ready",
                SchemaVersion: reader.GetInt32(0),
                InitializedAtUtc: reader.GetFieldValue<DateTimeOffset>(1),
                StartupCount: reader.GetInt64(2),
                LastStartedAtUtc: reader.GetFieldValue<DateTimeOffset>(3),
                Reason: "available");
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch
        {
            return Unavailable("connection-or-schema-unavailable");
        }
    }

    private static DatabaseStatus Unavailable(string reason) => new(
        Availability: "unavailable",
        SchemaVersion: null,
        InitializedAtUtc: null,
        StartupCount: null,
        LastStartedAtUtc: null,
        Reason: reason);
}
