using Npgsql;
using NpgsqlTypes;
using TrailServer.Api.Domain;

namespace TrailServer.Api.Persistence;

public sealed class OperatorNoteStore(DatabaseConnectionFactory connections)
{
    public bool Enabled => connections.Enabled;

    public async Task<OperatorNoteCreateResult> CreateAsync(
        OperatorNoteInput input,
        CancellationToken cancellationToken)
    {
        await using var connection = await connections.OpenAsync(cancellationToken);
        await using var insert = new NpgsqlCommand(
            """
            INSERT INTO trail_server.operator_notes (
                note_id,
                idempotency_key,
                category,
                summary,
                details
            )
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (idempotency_key) DO NOTHING
            RETURNING note_id, idempotency_key, category, summary, details, recorded_at_utc
            """,
            connection)
        {
            CommandTimeout = connections.CommandTimeoutSeconds,
        };

        insert.Parameters.Add(new() { NpgsqlDbType = NpgsqlDbType.Uuid, Value = Guid.NewGuid() });
        insert.Parameters.Add(new() { NpgsqlDbType = NpgsqlDbType.Uuid, Value = input.IdempotencyKey });
        insert.Parameters.Add(new() { NpgsqlDbType = NpgsqlDbType.Text, Value = input.Category });
        insert.Parameters.Add(new() { NpgsqlDbType = NpgsqlDbType.Text, Value = input.Summary });
        insert.Parameters.Add(new()
        {
            NpgsqlDbType = NpgsqlDbType.Text,
            Value = input.Details is null ? DBNull.Value : input.Details,
        });

        await using (var reader = await insert.ExecuteReaderAsync(cancellationToken))
        {
            if (await reader.ReadAsync(cancellationToken))
            {
                return new(ReadNote(reader), Created: true, Conflict: false);
            }
        }

        var existing = await GetByIdempotencyKeyAsync(connection, input.IdempotencyKey, cancellationToken);
        if (existing is null)
        {
            throw new InvalidOperationException("Idempotent insert result was unavailable.");
        }

        return OperatorNoteContract.SameContent(existing, input)
            ? new(existing, Created: false, Conflict: false)
            : new(existing, Created: false, Conflict: true);
    }

    public async Task<OperatorNote?> GetAsync(Guid noteId, CancellationToken cancellationToken)
    {
        await using var connection = await connections.OpenAsync(cancellationToken);
        await using var command = new NpgsqlCommand(
            """
            SELECT note_id, idempotency_key, category, summary, details, recorded_at_utc
            FROM trail_server.operator_notes
            WHERE note_id = $1
            """,
            connection)
        {
            CommandTimeout = connections.CommandTimeoutSeconds,
        };
        command.Parameters.Add(new() { NpgsqlDbType = NpgsqlDbType.Uuid, Value = noteId });

        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken) ? ReadNote(reader) : null;
    }

    public async Task<IReadOnlyList<OperatorNote>> ListAsync(
        int limit,
        CancellationToken cancellationToken)
    {
        await using var connection = await connections.OpenAsync(cancellationToken);
        await using var command = new NpgsqlCommand(
            """
            SELECT note_id, idempotency_key, category, summary, details, recorded_at_utc
            FROM trail_server.operator_notes
            ORDER BY recorded_at_utc DESC, note_id DESC
            LIMIT $1
            """,
            connection)
        {
            CommandTimeout = connections.CommandTimeoutSeconds,
        };
        command.Parameters.Add(new() { NpgsqlDbType = NpgsqlDbType.Integer, Value = limit });

        var notes = new List<OperatorNote>(limit);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            notes.Add(ReadNote(reader));
        }

        return notes;
    }

    private async Task<OperatorNote?> GetByIdempotencyKeyAsync(
        NpgsqlConnection connection,
        Guid idempotencyKey,
        CancellationToken cancellationToken)
    {
        await using var command = new NpgsqlCommand(
            """
            SELECT note_id, idempotency_key, category, summary, details, recorded_at_utc
            FROM trail_server.operator_notes
            WHERE idempotency_key = $1
            """,
            connection)
        {
            CommandTimeout = connections.CommandTimeoutSeconds,
        };
        command.Parameters.Add(new() { NpgsqlDbType = NpgsqlDbType.Uuid, Value = idempotencyKey });

        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken) ? ReadNote(reader) : null;
    }

    private static OperatorNote ReadNote(NpgsqlDataReader reader) => new(
        reader.GetGuid(0),
        reader.GetGuid(1),
        reader.GetString(2),
        reader.GetString(3),
        reader.IsDBNull(4) ? null : reader.GetString(4),
        reader.GetFieldValue<DateTimeOffset>(5));
}
