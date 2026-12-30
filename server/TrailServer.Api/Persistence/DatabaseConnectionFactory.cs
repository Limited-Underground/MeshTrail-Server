using Microsoft.Extensions.Options;
using Npgsql;

namespace TrailServer.Api.Persistence;

public sealed class DatabaseConnectionFactory(IOptions<DatabaseOptions> options)
{
    private readonly DatabaseOptions _options = options.Value;

    public bool Enabled => _options.Enabled;

    public int CommandTimeoutSeconds => _options.CommandTimeoutSeconds;

    public async Task<NpgsqlConnection> OpenAsync(CancellationToken cancellationToken)
    {
        if (!_options.Enabled)
        {
            throw new InvalidOperationException("Database is disabled.");
        }

        var password = (await File.ReadAllTextAsync(_options.PasswordFile, cancellationToken)).Trim();
        if (string.IsNullOrWhiteSpace(password))
        {
            throw new InvalidOperationException("Database password file is empty.");
        }

        var connectionString = new NpgsqlConnectionStringBuilder
        {
            Host = _options.Host,
            Port = _options.Port,
            Database = _options.Name,
            Username = _options.Username,
            Password = password,
            Timeout = _options.ConnectionTimeoutSeconds,
            CommandTimeout = _options.CommandTimeoutSeconds,
            IncludeErrorDetail = false,
            LogParameters = false,
            SslMode = SslMode.Disable,
            // Npgsql 10 tries Kerberos (GSSAPI) encryption first; it is not used here or in the image.
            GssEncryptionMode = GssEncryptionMode.Disable,
        }.ConnectionString;

        var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        return connection;
    }
}
