using System.Diagnostics;

namespace TrailServer.Api.GatewayLink;

// How long this server has been running. Counted, not read from the clock, which may be
// corrected after a start.
public sealed class ServerUptime
{
    private readonly long _started = Stopwatch.GetTimestamp();

    public long Seconds => (long)Stopwatch.GetElapsedTime(_started).TotalSeconds;
}
