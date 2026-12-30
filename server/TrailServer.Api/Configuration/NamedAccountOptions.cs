namespace TrailServer.Api.Configuration;

public sealed class NamedAccountOptions
{
    public const string SectionName = "TrailServer:NamedAccounts";
    public bool Enabled { get; init; } = false;
}
