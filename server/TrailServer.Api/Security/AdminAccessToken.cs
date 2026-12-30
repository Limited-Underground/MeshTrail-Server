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
    public const int ShortCodeCharacters = 20; // 100 random bits
    private const string ShortCodeLetters = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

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
        token = FromShortCode(token) ?? token;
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

    // The code people type: 20 letters and digits, from trail-server-new-admin-code. The file holds only this value
    // worked out from it, so the code itself is nowhere on the server. The same sum is in that script.
    public static string? FromShortCode(string typed)
    {
        if (typed.Length > 40) return null;
        var code = string.Concat(typed.Where(c => c is not ('-' or ' '))).ToUpperInvariant().Replace('O', '0').Replace('I', '1').Replace('L', '1');
        return code.Length == ShortCodeCharacters && code.All(ShortCodeLetters.Contains)
            ? Convert.ToHexStringLower(SHA256.HashData(Encoding.ASCII.GetBytes("meshtrail-admin-code-v1:" + code)))
            : null;
    }

    private static string RemoveSingleLineEnding(string value)
    {
        if (value.EndsWith("\r\n", StringComparison.Ordinal))
        {
            return value[..^2];
        }

        return value.EndsWith('\n') ? value[..^1] : value;
    }
}
