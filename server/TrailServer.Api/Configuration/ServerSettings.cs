using System.Text.Json;
using Microsoft.Extensions.Options;

namespace TrailServer.Api.Configuration;

public sealed class ServerSettingsOptions
{
    public const string SectionName = "TrailServer:Settings";

    // Empty: settings last until the server restarts.
    public string File { get; init; } = "";
}

// What the admin sets on the admin screen. The location says where the owner lives:
// it stays in this file, goes only to a signed-in admin, and is never logged.
public sealed class ServerSettings
{
    public sealed record Place(double Lat, double Lon);
    // PositionsAdminsOnly: the read-only map then shows no people.
    public sealed record Values(Place? Location, string Units, bool PositionsAdminsOnly = false,
        // Null until a Gateway's groups were read for the first time.
        IReadOnlyList<GroupSetting>? Groups = null,
        // Off: signing in works only on the encrypted pages.
        bool PlainSignIn = true);
    // One group on the map. Mark picks its color and shape and stays the same; ReadOnly shows
    // its people on the read-only map.
    public sealed record GroupSetting(string Id, int Mark, bool ReadOnly);
    public const int Marks = 4;
    private const int MaximumGroups = 64;

    private readonly object _gate = new();
    private readonly string _file;
    private readonly ILogger<ServerSettings> _log;
    private Values _values = new(null, "miles");
    private bool _lost;
    private IReadOnlyList<string>? _first; // the groups of the very first reading, until they are saved

    public ServerSettings(IOptions<ServerSettingsOptions> options, ILogger<ServerSettings> log)
    {
        _file = options.Value.File;
        _log = log;
        if (_file.Length == 0 || !File.Exists(_file)) return;
        try
        {
            if (JsonSerializer.Deserialize<Values>(File.ReadAllText(_file)) is { } saved && Valid(saved)) _values = saved;
            else
            {
                Lose();
                _log.LogWarning("The server settings file is not valid and was ignored.");
            }
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException)
        {
            // Only the kind of error: a parser message can quote the file.
            Lose();
            _log.LogWarning("The server settings file could not be read ({Kind}).", error.GetType().Name);
        }
    }

    // The file is there but not usable. It may have said "only admins", so nobody shows until an admin saves again.
    private void Lose() => (_values, _lost) = (_values with { PositionsAdminsOnly = true, Groups = [] }, true);

    public bool Lost { get { lock (_gate) return _lost; } }

    // The daily backup (deploy/host/files/trail-server-daily-backup) leaves this file beside the settings.
    public DateTimeOffset? LastBackupUtc
    {
        get
        {
            if (_file.Length == 0) return null;
            var mark = new FileInfo(Path.Combine(Path.GetDirectoryName(_file) ?? "", "last-backup"));
            return mark.Exists ? new DateTimeOffset(mark.LastWriteTimeUtc) : null;
        }
    }

    public Values Current { get { lock (_gate) return _values; } }

    public static bool Valid(Values values) =>
        values.Units is "miles" or "km"
        && (values.Location is not { } place || (place.Lat is >= -90 and <= 90 && place.Lon is >= -180 and <= 180))
        && (values.Groups is not { } groups || (groups.Count <= MaximumGroups && groups.All(g => g is { Mark: >= 0 and < Marks } && GatewayLink.GatewayCommands.ValidGroup(g.Id))));

    // True once per server. When the mark cannot be written, it counts as done: closed is the safe side.
    private bool FirstReading()
    {
        if (_file.Length == 0) return true;
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(_file))!);
            using var mark = new FileStream(_file + ".groups-read", FileMode.CreateNew);
            return true;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return false; }
    }

    public GroupSetting? Group(string id) => Current.Groups?.FirstOrDefault(g => g.Id == id);

    public static Values WithReadOnly(Values values, string id, bool on) =>
        values with { Groups = values.Groups?.Select(g => g.Id == id ? g with { ReadOnly = on } : g).ToArray() };

    // Groups a Gateway has. New ones stay off the read-only map; those there at the very first reading
    // were on it before this setting existed, so they stay on. A mark beside the settings says that reading was
    // done: settings that went missing or came back from an older copy must not open every group again. inUse: every group any Gateway has.
    public void Learn(IReadOnlyList<string> active, IReadOnlyList<string> inUse)
    {
        lock (_gate)
        {
            if (_lost) return; // saving would hide that the settings were lost
            var known = _values.Groups;
            var fresh = active.Where(id => known?.Any(g => g.Id == id) != true).Distinct().ToArray();
            if (known is not null && fresh.Length == 0) return;
            if (known is null && _first is null) _first = FirstReading() ? active : [];
            Save(values =>
            {
                var list = (known ?? []).ToList();
                foreach (var id in fresh)
                {
                    var used = list.Where(g => inUse.Contains(g.Id)).Select(g => g.Mark).ToArray();
                    list.Add(new(id, Enumerable.Range(0, Marks).MinBy(mark => used.Count(m => m == mark)), known is null && _first!.Contains(id)));
                }
                while (list.Count > MaximumGroups) list.Remove(list.FirstOrDefault(g => !inUse.Contains(g.Id)) ?? list[0]);
                return values with { Groups = list };
            });
        }
    }

    // False when it could not be stored; the old settings then stay in use.
    // Takes the change, not the values: two admins may each change something else.
    public bool Save(Func<Values, Values> change)
    {
        lock (_gate)
        {
            var values = change(_values);
            if (!Valid(values)) return false;
            if (_file.Length > 0)
            {
                try
                {
                    PrivateFile.Replace(_file, stream => JsonSerializer.Serialize(stream, values));
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                {
                    _log.LogWarning("The server settings could not be saved ({Kind}).", error.GetType().Name);
                    return false;
                }
            }
            (_values, _lost) = (values, false);
            return true;
        }
    }
}
