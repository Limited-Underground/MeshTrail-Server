using System.Security.Cryptography;
using System.Text;

namespace TrailServer.Api.Security;

// Admin screen sign-in: the server's admin code is exchanged for a session cookie.
// Sessions are in memory; a server restart signs everyone out. Accounts come later.
public sealed class AdminSessions(AdminAccessToken access, SignInGuard guard)
{
    public const string Cookie = "meshtrail_admin";
    public static readonly TimeSpan Lifetime = TimeSpan.FromHours(12);
    private const int MaximumSessions = 64;

    private readonly object _gate = new();
    private readonly Dictionary<string, DateTimeOffset> _sessions = new(StringComparer.Ordinal); // by digest

    public bool Enabled => access.Enabled;

    // Key null: a wrong code, or one that was not looked at because the device has to wait.
    public (string? Key, int WaitSeconds) SignIn(string? code, string device, DateTimeOffset now)
    {
        var (answer, wait) = guard.Try(AdminAccessToken.Scheme + " " + code?.Trim(), device, Environment.TickCount64);
        if (answer != SignInGuard.Answer.Right) return (null, wait);
        var key = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
        lock (_gate)
        {
            foreach (var old in _sessions.Where(s => s.Value <= now).Select(s => s.Key).ToArray()) _sessions.Remove(old);
            if (_sessions.Count >= MaximumSessions) _sessions.Remove(_sessions.MinBy(s => s.Value).Key);
            _sessions[Digest(key)] = now + Lifetime;
        }
        return (key, 0);
    }

    public bool IsSignedIn(string? key, DateTimeOffset now)
    {
        if (!Enabled || key is not { Length: 64 }) return false;
        lock (_gate) return _sessions.TryGetValue(Digest(key), out var until) && until > now;
    }

    public void SignOut(string? key)
    {
        if (key is not { Length: 64 }) return;
        lock (_gate) _sessions.Remove(Digest(key));
    }

    private static string Digest(string key) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key)));
}
