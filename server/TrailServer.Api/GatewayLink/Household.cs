using System.Globalization;
using System.Text.Json;
using TrailServer.Api.Configuration;

namespace TrailServer.Api.GatewayLink;

// What the server is used for, and for a family who is home and who is out. General is the board of who is out alone;
// Rescue has its searches in a file of their own.
// The home area says where they live: it goes only to a signed-in admin. The open pages show the names only after an
// admin said yes to that. Nothing of it is logged. Kept in a file of its own beside the board.
public sealed class Household(string file = "", Func<DateTimeOffset>? now = null)
{
    public const string General = "general", Family = "family", Rescue = "rescue";
    // A family's board forgets a finished time out sooner.
    public static readonly TimeSpan TripsKeptFor = TimeSpan.FromDays(7);
    public const int MaximumPeople = 24, MaximumName = 40, MaximumFridge = 80, MinimumMetres = 50, MaximumMetres = 5000;
    // How long after the evening time it is still that evening.
    public static readonly TimeSpan EveningLasts = TimeSpan.FromHours(8);
    // Farther out than the edge by this much is away. A place is not exact, and must not go in and out at the edge.
    private const double EdgeMetres = 100;
    private static readonly TimeSpan ClockSlack = TimeSpan.FromMinutes(5);

    // Id: the member id of their radio, or one made here for somebody without a radio. Until: a visitor's last day.
    // How: added, line (out on the board), back (that line was closed), area (their radio left or came home) or screen.
    // AwayUtc: when their radio was last heard outside the area, since they went out. Line: the one they are out on.
    public sealed record Resident(string Id, string Name, bool Radio, DateTimeOffset? UntilUtc, bool Home, DateTimeOffset SinceUtc, string How, DateTimeOffset? AwayUtc = null, long Line = 0);
    public sealed record Area(string Name, double Lat, double Lon, int Metres);
    // At: 21:00, on the clock of the zone the admin's browser is in. The server itself may run on another.
    public sealed record Evening(string At, string Zone);
    public sealed record Note(string Text, DateTimeOffset AtUtc);
    public sealed record Values(string Setup, bool Open, Area? Area, Evening? Evening, Note? Fridge, IReadOnlyList<Resident> People);
    public sealed record Chosen(string Id, string Name);
    private sealed record Contents(int Version, Values? Values);

    private const int FileVersion = 1;
    private readonly object _gate = new();
    private readonly KeptFile _file = new(file, TimeSpan.FromDays(30));
    private readonly Func<DateTimeOffset> _now = now ?? (() => DateTimeOffset.UtcNow);
    private Values _values = new(General, false, null, null, null, []);
    private bool _dirty;

    public DateTimeOffset? LostUtc { get { lock (_gate) return _file.LostUtc; } }
    public bool Saved { get { lock (_gate) return !_dirty; } }
    public Values Current { get { lock (_gate) return _values; } }
    public bool IsFamily => Current.Setup == Family;
    // Only then an open page may say anything about them.
    public bool OnOpenPages => Current is { Setup: Family, Open: true };

    // ---- what the admin sets. Each gives null, or why not. ----

    // people: null leaves the list as it is. Otherwise it is the whole list; who stays on it keeps being home or out.
    // After another use nobody followed them, so everyone starts afresh.
    public string? Choose(string setup, IReadOnlyList<Chosen>? people, Evening? evening, bool open) => Change(v =>
    {
        if (setup is General or Rescue) return v with { Setup = setup, Open = false };
        var known = v.Setup == Family ? v.People : v.People.Select(p => p with { Home = true, SinceUtc = _now(), How = "added", AwayUtc = null, Line = 0 }).ToArray();
        return v with { Setup = setup, Open = open, Evening = evening, People = people?.Select(p => known.FirstOrDefault(r => r.Id == p.Id) is { } old ? old with { Name = p.Name.Trim() } : New(p.Id, p.Name, null)).ToArray() ?? known };
    });

    public string? Add(string id, string name, DateTimeOffset? until) =>
        until <= _now() ? "invalid_time" : id.Length > 0 && Current.People.Any(p => p.Id == id) ? null : Change(v => v with { People = [.. v.People, New(id, name, until)] });

    public string? Remove(string id) => Change(v => v with { People = v.People.Where(p => p.Id != id).ToArray() });

    public string? Until(string id, DateTimeOffset? until) =>
        until <= _now() ? "invalid_time" : ChangeOne(id, p => p with { UntilUtc = until });

    public string? SetArea(Area? area) => Change(v => v with { Area = area });
    public string? SetEvening(Evening? evening) => Change(v => v with { Evening = evening });
    public string? SetOpen(bool open) => Change(v => v with { Open = open });
    public string? SetFridge(string text) => Change(v => v with { Fridge = text.Trim() is { Length: > 0 } line ? new(line, _now()) : null });

    // Somebody sees that they are home. Others on the same line stay out. Like on the board, it counts also while the
    // disk cannot be written.
    public string? In(string id, Trips trips)
    {
        lock (_gate)
        {
            if (ChangeOne(id, p => p.Home ? p : p with { Home = true, SinceUtc = _now(), How = "screen", AwayUtc = null, Line = 0 }, keep: true) is { } wrong) return wrong;
            if (trips.OpenOf(id) is { } line) _ = trips.OneBack(line.Id, id, "screen");
            return null;
        }
    }

    private Resident New(string id, string name, DateTimeOffset? until) =>
        new(id.Length > 0 ? id : Convert.ToHexStringLower(System.Security.Cryptography.RandomNumberGenerator.GetBytes(32)), name.Trim(), id.Length > 0, until, true, _now(), "added");

    // ---- by the clock ----

    // Out: they are on the board, or their radio is outside the home area. Home: that line was closed, or their radio was
    // outside and is inside again. Without a radio, an area or a word from anybody they stay what they were.
    public void Tick(IReadOnlyList<GatewayLinkHub.Person> heard, Trips trips)
    {
        lock (_gate)
        {
            if (_values.Setup == Family)
            {
                var people = _values.People.Select(p => Follow(p, heard, trips)).ToArray();
                if (!people.SequenceEqual(_values.People)) (_values, _dirty) = (_values with { People = people }, true);
            }
            Save();
        }
    }

    private Resident Follow(Resident p, IReadOnlyList<GatewayLinkHub.Person> heard, Trips trips)
    {
        // The clock was ahead and is right again.
        var latest = _now() + ClockSlack;
        if (p.SinceUtc > latest) p = p with { SinceUtc = _now() };
        if (p.AwayUtc > latest) p = p with { AwayUtc = _now() };

        var line = trips.OpenOf(p.Id);
        if (line is not null)
        {
            // Out, or out again on a new line. From now on their radio must be heard outside before inside is coming home:
            // they may have come back unheard since it was, and be about to leave.
            if (p.Home || p.How != "line" || p.Line != line.Id)
                p = p with { Home = false, SinceUtc = line.OutUtc, How = "line", Line = line.Id, AwayUtc = null };
        }
        // Home only when that line says so. When the board was lost nobody knows, and they stay out until somebody does.
        else if (p is { How: "line", Home: false } && trips.CameBack(p.Line, p.Id)) p = p with { Home = true, SinceUtc = _now(), How = "back", AwayUtc = null, Line = 0 };

        // Who was just added is where their radio was heard in the last day. After that only what is newer counts.
        if (!p.Radio || _values.Area is not { } area
            || heard.Where(h => h.Member == p.Id && h.HeardUtc <= latest && (h.HeardUtc > p.SinceUtc || p.How == "added" && h.HeardUtc > _now().AddDays(-1))).MaxBy(h => h.HeardUtc) is not { } at) return p;
        var metres = Trips.Metres((area.Lat, area.Lon), at.Lat, at.Lon);
        if (metres > area.Metres + EdgeMetres)
            return p.Home ? p with { Home = false, SinceUtc = at.HeardUtc, How = "area", AwayUtc = at.HeardUtc, Line = 0 } : p.AwayUtc >= at.HeardUtc ? p : p with { AwayUtc = at.HeardUtc };
        // Before they leave, their radio is inside too. And a place of another group can be older than when they left.
        if (metres > area.Metres || p.Home || !(at.HeardUtc > p.AwayUtc)) return p;
        return line is not null && trips.OneBack(line.Id, p.Id, "area") is not null ? p : p with { Home = true, SinceUtc = at.HeardUtc, How = "area", AwayUtc = null, Line = 0 };
    }

    // Since when it is that evening: null before the time, long after it, and without one.
    public DateTimeOffset? EveningSince()
    {
        if (Current.Evening is not { } evening || !Zone(evening.Zone, out var zone) || !Time(evening.At, out var time)) return null;
        var here = TimeZoneInfo.ConvertTime(_now(), zone);
        var at = DateTime.SpecifyKind(here.Date, DateTimeKind.Unspecified) + time.ToTimeSpan();
        if (here.DateTime < at) at = at.AddDays(-1);
        if (zone.IsInvalidTime(at)) at = at.AddHours(1); // the hour that is left out in spring
        var since = new DateTimeOffset(TimeZoneInfo.ConvertTimeToUtc(at, zone));
        return _now() - since is var past && past >= TimeSpan.Zero && past < EveningLasts ? since : null;
    }

    private static bool Zone(string? name, out TimeZoneInfo zone)
    {
        zone = TimeZoneInfo.Utc;
        return name is { Length: > 0 and <= 64 } && TimeZoneInfo.TryFindSystemTimeZoneById(name, out zone!);
    }
    private static bool Time(string? text, out TimeOnly time) => TimeOnly.TryParseExact(text, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out time);

    // ---- kept ----

    public bool Save()
    {
        lock (_gate)
        {
            if (!_dirty) return true;
            if (!_file.Write(stream => JsonSerializer.Serialize(stream, new Contents(FileVersion, _values)))) return false;
            _dirty = false;
            return true;
        }
    }

    // False when there was a file that could not be used; it is set aside, and the open pages show nobody.
    public bool Load()
    {
        lock (_gate) return _file.Read(bytes =>
        {
            if (JsonSerializer.Deserialize<Contents>(bytes) is not { Version: FileVersion, Values: { } saved } || Wrong(saved) is not (null or "unknown_zone")) return false;
            _values = saved;
            return true;
        });
    }

    private static bool Plain(string? text, int longest) => text is not null && text.Length <= longest && text.Trim().Length > 0 && !text.Any(char.IsControl);

    private static string? Wrong(Values v) =>
        v.Setup is not (General or Family or Rescue) || v.People is null || v.People.Count > MaximumPeople
            || !v.People.All(p => p is not null && DirectMessages.ValidMember(p.Id) && Plain(p.Name, MaximumName) && p.How is not null) || v.People.DistinctBy(p => p.Id).Count() != v.People.Count
            || v.Area is { } area && !(Plain(area.Name, MaximumName) && area.Lat is >= -90 and <= 90 && area.Lon is >= -180 and <= 180 && area.Metres is >= MinimumMetres and <= MaximumMetres)
            || v.Fridge is { } note && !Plain(note.Text, MaximumFridge) ? "invalid_request"
        : v.Evening is { } evening && !Time(evening.At, out _) ? "invalid_request"
        : v.Evening is { } there && !Zone(there.Zone, out _) ? "unknown_zone" : null;

    private string? ChangeOne(string id, Func<Resident, Resident> change, bool keep = false)
    {
        lock (_gate) return _values.People.Any(p => p.Id == id) ? Change(v => v with { People = v.People.Select(p => p.Id == id ? change(p) : p).ToArray() }, keep) : "not_found";
    }

    // One that cannot be written does not count, so nothing looks saved that is not. Closing the open page always counts:
    // it is closed now, and the admin is told that it could be open again after a restart. keep: counts too, untold.
    private string? Change(Func<Values, Values> change, bool keep = false)
    {
        lock (_gate)
        {
            var (before, dirty) = (_values, _dirty);
            var next = change(before);
            if (next.People.Count > MaximumPeople) return "full";
            // A zone this server no longer knows must not keep anything else from being set.
            if (Wrong(next) is { } wrong && !(wrong == "unknown_zone" && next.Evening == before.Evening)) return wrong;
            (_values, _dirty) = (next, true);
            if (Save()) return null;
            if (keep) return null;
            if (before is { Setup: Family, Open: true } && next is not { Setup: Family, Open: true }) return "closed_not_saved";
            (_values, _dirty) = (before, dirty);
            return "not_saved";
        }
    }
}
