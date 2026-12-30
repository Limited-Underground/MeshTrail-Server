using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Options;
using TrailServer.Api.Configuration;

namespace TrailServer.Api.Security;

public sealed class AdminAccessToken
{
    public const string Scheme = "Bearer";
    public const string Challenge = "Bearer realm=\"trail-server-admin-v1\"";
    public const int TokenCharacters = 64;

    private readonly byte[]? _expectedDigest;

    public AdminAccessToken(IOptions<AdminAccessOptions> options)
    {
        Enabled = options.Value.Enabled;
        if (!Enabled)
        {
            return;
        }

        var rawToken = File.ReadAllText(options.Value.TokenFile);
        var token = RemoveSingleLineEnding(rawToken);
        if (!IsCanonicalToken(token))
        {
            throw new InvalidOperationException(
                "The administrator token file must contain exactly 64 lowercase hexadecimal characters and an optional final line ending.");
        }

        _expectedDigest = SHA256.HashData(Encoding.ASCII.GetBytes(token));
    }

    public bool Enabled { get; }

    public bool Authenticate(string? authorizationHeader)
    {
        if (!Enabled || _expectedDigest is null || string.IsNullOrWhiteSpace(authorizationHeader))
        {
            return false;
        }

        var separator = authorizationHeader.IndexOf(' ');
        if (separator < 1
            || !authorizationHeader[..separator].Equals(Scheme, StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        var token = authorizationHeader[(separator + 1)..];
        if (!IsCanonicalToken(token))
        {
            return false;
        }

        var suppliedDigest = SHA256.HashData(Encoding.ASCII.GetBytes(token));
        return CryptographicOperations.FixedTimeEquals(_expectedDigest, suppliedDigest);
    }

    public static bool IsCanonicalToken(string token) =>
        token.Length == TokenCharacters
        && token.All(character => character is >= '0' and <= '9' or >= 'a' and <= 'f');

    private static string RemoveSingleLineEnding(string value)
    {
        if (value.EndsWith("\r\n", StringComparison.Ordinal))
        {
            return value[..^2];
        }

        return value.EndsWith('\n') ? value[..^1] : value;
    }
}
