namespace TrailServer.Api.Persistence;

public sealed record DatabaseStatus(
    string Availability,
    int? SchemaVersion,
    DateTimeOffset? InitializedAtUtc,
    long? StartupCount,
    DateTimeOffset? LastStartedAtUtc,
    string Reason);

public interface IDatabaseStatusProvider
{
    Task<DatabaseStatus> GetStatusAsync(CancellationToken cancellationToken);
}
