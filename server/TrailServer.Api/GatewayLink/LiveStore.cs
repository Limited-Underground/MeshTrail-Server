using System.Text.Json;
using Microsoft.Extensions.Options;
using TrailServer.Api.Configuration;

namespace TrailServer.Api.GatewayLink;

// Keeps people's last positions, the group messages, the texts sent from the admin screen and the
// group events in one file, so a restart or an update does not lose them. The file says where
// people are and what they wrote: only the API account reads it, and nothing from it is logged.
public sealed class LiveStore(GatewayLinkHub hub, GatewayCommands commands, DirectMessages direct, Alarms alarms, Trips trips, Household household, Searches searches, QuickMessages quick, ReadyChecks ready, GatewayBook book, GatewayKeys keys, ServerSettings settings, ClockCheck clock, IOptions<GatewayLinkOptions> options, ILogger<LiveStore> log) : BackgroundService
{
    private const int FileVersion = 1;
    private static readonly TimeSpan Every = TimeSpan.FromSeconds(2);
    private sealed record Contents(int Version, GatewayLinkHub.Saved? Live, GatewayCommands.Saved? Admin);

    private readonly object _gate = new();
    private readonly string _file = options.Value.StateFile;
    private long _savedLive, _savedTexts, _savedAdmin;
    private volatile bool _failed;

    // False while what arrives cannot be written; the admin screen says so.
    public bool Saving => !_failed && direct.Saving && alarms.Saved && trips.Saved && household.Saved && searches.Saved && ready.Saved && book.Saved && keys.Saved;

    public void Load()
    {
        if (!direct.Load()) log.LogWarning("The saved private messages could not be read; starting without them.");
        if (!alarms.Load()) log.LogWarning("The saved alarms could not be read; starting without them.");
        if (!trips.Load()) log.LogWarning("The saved board of who is out could not be read; starting without it.");
        if (!household.Load()) log.LogWarning("The saved household could not be read; starting without it.");
        if (!searches.Load()) log.LogWarning("The saved searches could not be read; starting without them.");
        if (!quick.Load()) log.LogWarning("The saved quick messages could not be read; starting with the usual ones.");
        if (!ready.Load()) log.LogWarning("The saved ready checks could not be read; starting without them.");
        if (!book.Load()) log.LogWarning("The saved list of Gateways could not be read; starting without it.");
        trips.Family = household.IsFamily; // before the first text
        LoadLive();
        // Only when there was no list: one that was removed must not come back with its old positions.
        if (!book.Loaded) book.Learn(hub.People().GroupBy(p => p.Gateway).Select(g => (g.Key, g.Max(p => p.ReceivedAtUtc))));
        // A key whose Gateway is not in the list could not be withdrawn by anybody.
        book.Learn(keys.Entries);
    }

    private void LoadLive()
    {
        if (_file.Length == 0) return;
        var aside = _file + ".unreadable";
        try
        {
            // It holds positions too, so it is not kept longer than they are.
            if (File.GetLastWriteTimeUtc(aside) < DateTime.UtcNow - GatewayLinkHub.PositionsKeptFor) File.Delete(aside);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        if (!File.Exists(_file)) return;
        try
        {
            var saved = JsonSerializer.Deserialize<Contents>(File.ReadAllBytes(_file));
            if (saved is { Version: FileVersion, Live: not null, Admin: not null } && GatewayCommands.Usable(saved.Admin) && hub.Restore(saved.Live))
            {
                commands.Restore(saved.Admin);
                return;
            }
            log.LogWarning("The saved positions and messages are not valid; starting without them.");
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException or NotSupportedException)
        {
            // Only the kind of error: a parser message can quote the file.
            log.LogWarning("The saved positions and messages could not be read ({Kind}); starting without them.", error.GetType().Name);
        }
        // Set aside, not overwritten by the next save.
        try { File.Move(_file, aside, overwrite: true); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
    }

    // Texts and events: once acknowledged, the Gateway does not send them again.
    public void SaveBeforeAck()
    {
        if (hub.TextChanges != Interlocked.Read(ref _savedTexts) || commands.Changes != Interlocked.Read(ref _savedAdmin)) Save();
    }

    public void Save()
    {
        if (_file.Length == 0) return;
        lock (_gate)
        {
            // Read before the state: a change in between is then saved again, not missed.
            var (live, texts, admin) = (hub.Changes, hub.TextChanges, commands.Changes);
            if (live == _savedLive && admin == _savedAdmin) return;
            try
            {
                PrivateFile.Replace(_file, stream => JsonSerializer.Serialize(stream, new Contents(FileVersion, hub.Save(), commands.Save())));
                _savedLive = live;
                Interlocked.Exchange(ref _savedTexts, texts);
                Interlocked.Exchange(ref _savedAdmin, admin);
                _failed = false;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                if (!_failed) log.LogWarning("Positions and messages could not be saved ({Kind}).", error.GetType().Name);
                _failed = true;
            }
        }
    }

    // Who is out, and for a family who is home. Also before the admin screen reads it, so what was pressed shows at once.
    public void TickBoard()
    {
        var people = hub.People();
        var family = household.Current;
        trips.Family = family.Setup == Household.Family;
        // With a home area that decides, and nothing has to be asked.
        trips.Tick(people, settings.Current.Location is { } place && family is not { Setup: Household.Family, Area: not null } ? (place.Lat, place.Lon) : null);
        household.Tick(people, trips);
        searches.Tick(people);
    }

    protected override async Task ExecuteAsync(CancellationToken stop)
    {
        using var timer = new PeriodicTimer(Every);
        try
        {
            while (await timer.WaitForNextTickAsync(stop))
            {
                clock.Tick();
                hub.ForgetOldPositions();
                direct.Work();
                alarms.Save();
                ready.Save();
                TickBoard();
                foreach (var g in hub.Gateways()) book.Seen(g.Name, g.LastMessageUtc);
                book.Save();
                keys.Save();
                Save();
            }
        }
        catch (OperationCanceledException) { }
        alarms.Save();
        ready.Save();
        trips.Save();
        household.Save();
        searches.Save();
        book.Save();
        keys.Save();
        Save();
    }
}
