using System.Diagnostics;

namespace TrailServer.Api.GatewayLink;

// Without the internet nothing corrects this server's clock, and every "late" depends on it. The server
// cannot know the right time by itself, but it can notice two things: that its clock jumped while it was
// running, and that it is behind something it saved before it started. The admin page adds the third: it
// compares this clock with the one of the device it is open on.
public sealed class ClockCheck
{
    public static readonly TimeSpan Tolerated = TimeSpan.FromMinutes(1);
    private static readonly TimeSpan ToldFor = TimeSpan.FromHours(24);

    public sealed record Jump(DateTimeOffset AtUtc, long Seconds); // positive: ahead

    private readonly object _gate = new();
    private readonly Func<DateTimeOffset> _now;
    private readonly Func<TimeSpan> _running; // counted, so it does not change with the clock
    private readonly DateTimeOffset? _newest;
    private DateTimeOffset _lastNow;
    private TimeSpan _lastRunning, _jumpedAt;
    private Jump? _jump;

    // folder: where the server keeps what it saves.
    public ClockCheck(string folder = "", Func<DateTimeOffset>? now = null, Func<TimeSpan>? running = null)
    {
        var started = Stopwatch.GetTimestamp();
        (_now, _running) = (now ?? (() => DateTimeOffset.UtcNow), running ?? (() => Stopwatch.GetElapsedTime(started)));
        (_lastNow, _lastRunning) = (_now(), _running());
        try
        {
            if (folder.Length > 0 && Directory.Exists(folder))
                foreach (var file in Directory.EnumerateFiles(folder, "*.json"))
                    if (new DateTimeOffset(File.GetLastWriteTimeUtc(file)) is var at && (_newest is null || at > _newest)) _newest = at;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { } // then only the other two are left
    }

    // Called every few seconds. Small corrections in between are normal and not told.
    public void Tick()
    {
        lock (_gate)
        {
            var (now, running) = (_now(), _running());
            var off = now - _lastNow - (running - _lastRunning);
            (_lastNow, _lastRunning) = (now, running);
            if (off.Duration() < Tolerated) return;
            (_jump, _jumpedAt) = (new Jump(now, (long)Math.Round(off.TotalSeconds)), running);
        }
    }

    public Jump? Jumped { get { lock (_gate) return _jump is not null && _running() - _jumpedAt <= ToldFor ? _jump : null; } }

    // The time of something saved before the start, while the clock has not reached it.
    public DateTimeOffset? Behind => _newest is { } newest && _now() + Tolerated < newest ? newest : null;
}
