using System.Net;

namespace TrailServer.Api.Security;

// The only way the admin code is checked. After a few wrong codes from one device, that device waits, longer each time.
// It is per device on purpose: somebody who guesses must not be able to keep the admin out from another one.
// In memory; a restart forgets it.
public sealed class SignInGuard(AdminAccessToken access)
{
    public const int FreeTries = 5;
    private const int MaximumDevices = 1000;
    private const long ForgetMs = 60 * 60 * 1000, FirstWaitMs = 30 * 1000, LongestWaitMs = 15 * 60 * 1000;

    private readonly object _gate = new();
    private readonly Dictionary<string, (int Wrong, long LastMs, long UntilMs)> _devices = new(StringComparer.Ordinal);

    public enum Answer { Right, Wrong, Wait }

    // The encrypted pages come through a relay, which does not say from which device. One wait for all of them would let
    // somebody who guesses keep the admin out, so there is none: the code has at least 100 random bits, which nobody guesses.
    private const string NotKnown = "encrypted";

    // nowMs: from a clock that only goes forward, so setting the server's time cannot lengthen or end a wait.
    // While a device waits its code is not looked at, so it cannot learn whether that one was right.
    public (Answer Answer, int WaitSeconds) Try(string? authorizationHeader, string device, long nowMs)
    {
        if (device == NotKnown) return (access.Authenticate(authorizationHeader) ? Answer.Right : Answer.Wrong, 0);
        lock (_gate)
        {
            var before = _devices.GetValueOrDefault(device);
            if (before.Wrong > 0 && nowMs - before.LastMs >= ForgetMs) { _devices.Remove(device); before = default; }
            if (before.UntilMs > nowMs) return (Answer.Wait, Seconds(before.UntilMs - nowMs));
            if (access.Authenticate(authorizationHeader)) { _devices.Remove(device); return (Answer.Right, 0); }
            var wrong = Math.Min(before.Wrong + 1, 1000);
            var wait = wrong < FreeTries ? 0 : Math.Min(LongestWaitMs, FirstWaitMs << Math.Min(wrong - FreeTries, 10));
            if (!_devices.ContainsKey(device) && _devices.Count >= MaximumDevices) _devices.Remove(_devices.MinBy(d => d.Value.LastMs).Key);
            _devices[device] = (wrong, nowMs, nowMs + wait);
            return wait == 0 ? (Answer.Wrong, 0) : (Answer.Wait, Seconds(wait));
        }
    }

    // On the plain port Caddy is the only way in (the service listens on the computer itself only) and names the device in X-Forwarded-For;
    // the last address is the one Caddy saw. IPv6 goes by the whole address: by network, one guesser at home would keep everybody there out.
    public static string DeviceOf(HttpContext context)
    {
        if (Web.WebPages.IsEncrypted(context)) return NotKnown;
        var named = context.Request.Headers["X-Forwarded-For"].LastOrDefault()?.Split(',')[^1].Trim();
        var address = IPAddress.TryParse(named, out var parsed) ? parsed : context.Connection.RemoteIpAddress;
        if (address is null) return "unknown";
        return (address.IsIPv4MappedToIPv6 ? address.MapToIPv4() : address).ToString();
    }

    private static int Seconds(long ms) => (int)((ms + 999) / 1000);
}
