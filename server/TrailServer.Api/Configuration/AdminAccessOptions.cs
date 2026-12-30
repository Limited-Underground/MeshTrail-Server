using System.ComponentModel.DataAnnotations;

namespace TrailServer.Api.Configuration;

public sealed class AdminAccessOptions
{
    public const string SectionName = "TrailServer:AdminAccess";

    public bool Enabled { get; init; }

    [Required]
    public string TokenFile { get; init; } = "/run/secrets/trail_server_admin_token";
}
