using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.Options;
using Npgsql;
using TrailServer.Api.Configuration;
using TrailServer.Api.Persistence;

namespace TrailServer.Api.Security;

public sealed record NamedAccountPrincipal(Guid Id, string Username, string Role);
public sealed record NamedLoginResult(string Token, DateTime ExpiresAtUtc, NamedAccountPrincipal Account);

public sealed class NamedAccounts(DatabaseConnectionFactory connections, IOptions<NamedAccountOptions> options)
{
    private static readonly PasswordHasher<string> Hasher = new(Options.Create(new PasswordHasherOptions
    {
        CompatibilityMode = PasswordHasherCompatibilityMode.IdentityV3,
        IterationCount = 210_000,
    }));
    // Unknown accounts still perform one password verification; this hash is never an account credential.
    private static readonly string DummyHash = Hasher.HashPassword("", Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)));
    public bool Enabled => options.Value.Enabled && connections.Enabled;

    public static string? NormalizeUsername(string? value)
    {
        if (value is null || value.Length is < 3 or > 64 ||
            value.Any(c => !char.IsAsciiLetterOrDigit(c) && c is not '.' and not '_' and not '-')) return null;
        return value.ToLowerInvariant();
    }

    public static bool ValidPassword(string? value) => value is { Length: >= 12 and <= 128 };

    public static string HashPassword(string password)
    {
        if (!ValidPassword(password)) throw new ArgumentException("Password must contain 12 to 128 characters.", nameof(password));
        return Hasher.HashPassword("", password);
    }

    public static bool VerifyPassword(string hash, string password)
    {
        if (!ValidPassword(password)) return false;
        try { return Hasher.VerifyHashedPassword("", hash, password) != PasswordVerificationResult.Failed; }
        catch (FormatException) { return false; }
        catch (ArgumentException) { return false; }
    }

    public async Task<NamedLoginResult?> LoginAsync(string? username, string? password, CancellationToken cancellationToken)
    {
        if (!Enabled) return null;
        var normalized = NormalizeUsername(username);
        if (normalized is null || !ValidPassword(password)) return null;
        await using var connection = await connections.OpenAsync(cancellationToken);
        await using var lookup = new NpgsqlCommand("SELECT account_id, username, password_hash, role, disabled FROM trail_server.named_accounts WHERE username = $1", connection)
        { CommandTimeout = connections.CommandTimeoutSeconds };
        lookup.Parameters.AddWithValue(normalized);
        NamedAccountPrincipal? account = null;
        string hash = DummyHash;
        bool disabled = true;
        await using (var reader = await lookup.ExecuteReaderAsync(cancellationToken))
        {
            if (await reader.ReadAsync(cancellationToken))
            {
                account = new(reader.GetGuid(0), reader.GetString(1), reader.GetString(3));
                hash = reader.GetString(2);
                disabled = reader.GetBoolean(4);
            }
        }
        var valid = VerifyPassword(hash, password!);
        if (!valid || disabled || account is null || account.Role is not ("admin" or "viewer")) return null;
        await using (var prune = new NpgsqlCommand("DELETE FROM trail_server.named_sessions WHERE account_id = $1 AND expires_at_utc <= clock_timestamp()", connection)
        { CommandTimeout = connections.CommandTimeoutSeconds })
        {
            prune.Parameters.AddWithValue(account.Id);
            await prune.ExecuteNonQueryAsync(cancellationToken);
        }
        var token = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
        await using var insert = new NpgsqlCommand("""
            INSERT INTO trail_server.named_sessions(token_hash, account_id, expires_at_utc)
            SELECT $1, account_id, clock_timestamp() + interval '8 hours'
            FROM trail_server.named_accounts
            WHERE account_id = $2 AND NOT disabled AND password_hash = $3 AND role = $4
            RETURNING expires_at_utc
            """, connection) { CommandTimeout = connections.CommandTimeoutSeconds };
        insert.Parameters.AddWithValue(TokenHash(token));
        insert.Parameters.AddWithValue(account.Id);
        insert.Parameters.AddWithValue(hash);
        insert.Parameters.AddWithValue(account.Role);
        var expiry = await insert.ExecuteScalarAsync(cancellationToken);
        return expiry is DateTime expiresAt ? new(token, expiresAt, account) : null;
    }

    public async Task<NamedAccountPrincipal?> AuthenticateAsync(string? authorization, CancellationToken cancellationToken)
    {
        var token = BearerToken(authorization);
        if (!Enabled || token is null) return null;
        await using var connection = await connections.OpenAsync(cancellationToken);
        await using var query = new NpgsqlCommand("""
            SELECT a.account_id, a.username, a.role
            FROM trail_server.named_sessions s JOIN trail_server.named_accounts a USING(account_id)
            WHERE s.token_hash = $1 AND s.expires_at_utc > clock_timestamp()
              AND NOT a.disabled AND a.role IN ('admin', 'viewer')
            """, connection) { CommandTimeout = connections.CommandTimeoutSeconds };
        query.Parameters.AddWithValue(TokenHash(token));
        await using var reader = await query.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken) ? new(reader.GetGuid(0), reader.GetString(1), reader.GetString(2)) : null;
    }

    public async Task<bool> LogoutAsync(string? authorization, CancellationToken cancellationToken)
    {
        var token = BearerToken(authorization);
        if (!Enabled || token is null) return false;
        await using var connection = await connections.OpenAsync(cancellationToken);
        await using var delete = new NpgsqlCommand("DELETE FROM trail_server.named_sessions WHERE token_hash = $1", connection)
        { CommandTimeout = connections.CommandTimeoutSeconds };
        delete.Parameters.AddWithValue(TokenHash(token));
        await delete.ExecuteNonQueryAsync(cancellationToken);
        // An already absent session is also signed out. Only confirm after the DELETE completes.
        return true;
    }

    private static string TokenHash(string token) => Convert.ToHexString(SHA256.HashData(Encoding.ASCII.GetBytes(token))).ToLowerInvariant();
    private static string? BearerToken(string? authorization)
    {
        if (authorization is null || authorization.Length != 50 || !authorization.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase)) return null;
        var token = authorization[7..];
        return token.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_') ? token : null;
    }
}
