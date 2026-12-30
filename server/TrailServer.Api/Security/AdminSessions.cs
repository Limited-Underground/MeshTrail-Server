using System.Security.Cryptography;
using System.Text;

namespace TrailServer.Api.Security;

// Admin screen sign-in: the server's admin code is exchanged for a session cookie.
// Sessions are in memory; a server restart signs everyone out. Accounts come later.
public sealed class AdminSessions(AdminAccessToken access, SignInGuard guard)
{
    // Two names: a browser keeps a page without encryption from replacing the cookie of one with it, and signing in there would then not work.
    public static string Cookie(bool encrypted) => encrypted ? "__Secure-meshtrail_admin" : "meshtrail_admin";
    public static readonly TimeSpan Lifetime = TimeSpan.FromHours(12);
    private const int MaximumSessions = 64;

    private readonly object _gate = new();
    private readonly Dictionary<string, (DateTimeOffset Until, bool Encrypted)> _sessions = new(StringComparer.Ordinal); // by digest

    public bool Enabled => access.Enabled;

    // Key null: a wrong code, or one that was not looked at because the device has to wait.
    public (string? Key, int WaitSeconds) SignIn(string? code, string device, bool encrypted, DateTimeOffset now)
    {
        var (answer, wait) = guard.Try(AdminAccessToken.Scheme + " " + code?.Trim(), device, Environment.TickCount64);
        if (answer != SignInGuard.Answer.Right) return (null, wait);
        var key = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
        lock (_gate)
        {
            foreach (var old in _sessions.Where(s => s.Value.Until <= now).Select(s => s.Key).ToArray()) _sessions.Remove(old);
            if (_sessions.Count >= MaximumSessions) _sessions.Remove(_sessions.MinBy(s => s.Value.Until).Key);
            _sessions[Digest(key)] = (now + Lifetime, encrypted);
        }
        return (key, 0);
    }

    // A session from a page without encryption may have been read on the Wi-Fi, so it is not taken on the encrypted pages.
    public bool IsSignedIn(string? key, bool encrypted, DateTimeOffset now)
    {
        if (!Enabled || key is not { Length: 64 }) return false;
        lock (_gate) return _sessions.TryGetValue(Digest(key), out var session) && session.Until > now && session.Encrypted == encrypted;
    }

    public void SignOut(string? key)
    {
        if (key is not { Length: 64 }) return;
        lock (_gate) _sessions.Remove(Digest(key));
    }

    private static string Digest(string key) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key)));
}
