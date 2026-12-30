using System.ComponentModel.DataAnnotations;
using Microsoft.Extensions.Options;

namespace TrailServer.Api.Persistence;

public sealed class DatabaseOptions
{
    public const string SectionName = "TrailServer:Database";

    public bool Enabled { get; init; }

    [Required]
    [RegularExpression("^[a-zA-Z0-9.-]+$")]
    public string Host { get; init; } = "trail-server-db";

    [Range(1, 65535)]
    public int Port { get; init; } = 5432;

    [Required]
    [RegularExpression("^[a-z][a-z0-9_]{0,62}$")]
    public string Name { get; init; } = "trail_server";

    [Required]
    [RegularExpression("^[a-z][a-z0-9_]{0,62}$")]
    public string Username { get; init; } = "trail_server_api";

    [Required]
    public string PasswordFile { get; init; } = "/run/secrets/trail_server_db_api_password";

    [Range(1, 30)]
    public int ConnectionTimeoutSeconds { get; init; } = 3;

    [Range(1, 30)]
    public int CommandTimeoutSeconds { get; init; } = 3;
}

public sealed class DatabaseOptionsValidator : IValidateOptions<DatabaseOptions>
{
    public ValidateOptionsResult Validate(string? name, DatabaseOptions options)
    {
        if (!options.Enabled)
        {
            return ValidateOptionsResult.Success;
        }

        if (!Path.IsPathFullyQualified(options.PasswordFile))
        {
            return ValidateOptionsResult.Fail("Enabled database password file must use an absolute path.");
        }

        return ValidateOptionsResult.Success;
    }
}
