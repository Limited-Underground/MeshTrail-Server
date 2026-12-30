using Npgsql;

namespace TrailServer.Api.Persistence;

public sealed class DatabaseStartupProbe(
    DatabaseConnectionFactory connections,
    ILogger<DatabaseStartupProbe> logger) : IHostedService
{
    public async Task StartAsync(CancellationToken cancellationToken)
    {
        if (!connections.Enabled)
        {
            return;
        }

        try
        {
            await using var connection = await connections.OpenAsync(cancellationToken);
            await using var command = new NpgsqlCommand(
                """
                UPDATE trail_server.runtime_probe
                SET startup_count = startup_count + 1,
                    last_started_at_utc = CURRENT_TIMESTAMP
                WHERE id = 1
                """,
                connection)
            {
                CommandTimeout = connections.CommandTimeoutSeconds,
            };

            if (await command.ExecuteNonQueryAsync(cancellationToken) != 1)
            {
                logger.LogWarning("Database startup probe row is unavailable.");
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch
        {
            logger.LogWarning("Database startup probe could not be recorded.");
        }
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
}
