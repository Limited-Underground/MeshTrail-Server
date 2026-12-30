using System.Text.Json;
using TrailServer.Api.Configuration;

namespace TrailServer.Api.GatewayLink;

// What a record is about: a day at home, a search, a hunt. Every record names its activity from the start,
// so that a server can later run several side by side. Until then there is one.
public static class Activities
{
    public const string First = "general";
}

// Someone sent "Need assistance" from their phone. It stays an alarm on every screen until a
// signed-in admin says they have it, also over a restart. Kept in a file of its own beside the other
// messages, so the daily backup has it. Who, where and when are for signed-in admins; the open pages learn that
// there is one, and the open map marks who it is when it shows both them and the group they asked in. Nothing
// at all about one that came as a private text.
public sealed class Alarms(string file = "", Func<DateTimeOffset>? now = null)
{
    // Private: it came only as private texts. Texts: the ids counted, so one that is sent again counts once.
    public sealed record Alarm(long Id, string Activity, string Member, string Name, string Group, string Gateway, bool Private,
        DateTimeOffset AtUtc, DateTimeOffset LastAtUtc, int Count, IReadOnlyList<string> Texts, DateTimeOffset? ConfirmedAtUtc = null);
    private sealed record Contents(int Version, long NextId, IReadOnlyList<Alarm>? Alarms);

    private const int FileVersion = 1;
    private const int MaximumTexts = 50;
    private const int MaximumConfirmed = 200;
    private static readonly TimeSpan KeptFor = TimeSpan.FromDays(30);

    private readonly object _gate = new();
    private readonly KeptFile _file = new(file, KeptFor);
    private readonly Func<DateTimeOffset> _now = now ?? (() => DateTimeOffset.UtcNow);
    private readonly List<Alarm> _alarms = []; // oldest first
    private long _nextId = 1;
    private bool _dirty;

    // What the phones send for it (Trail app, quick status "Need assistance"). Typed by hand counts too.
    public static bool IsCall(string? text) => text?.Trim().TrimEnd('.', '!').TrimEnd().Equals("Need assistance", StringComparison.OrdinalIgnoreCase) ?? false;

    // When a damaged file of alarms was found in the last week. Someone may have asked, and nobody was told.
    public DateTimeOffset? LostUtc { get { lock (_gate) return _file.LostUtc; } }

    public bool Saved { get { lock (_gate) return !_dirty; } }

    // Newest first: the ones nobody has yet, then the rest.
    public IReadOnlyList<Alarm> List()
    {
        lock (_gate) return _alarms.OrderBy(a => a.ConfirmedAtUtc is not null).ThenByDescending(a => a.LastAtUtc).ToArray();
    }

    // For the open pages.
    public bool AnyOpen { get { lock (_gate) return _alarms.Any(a => a is { ConfirmedAtUtc: null, Private: false }); } }

    // For someone the open map shows anyway: whether they asked in a group that it shows. Never for a private text
    // or a group that is kept from it.
    public bool AskedIn(string member, IReadOnlySet<string> groups)
    {
        lock (_gate) return _alarms.Any(a => a.ConfirmedAtUtc is null && a.Member == member
            && a.Texts.Any(t => !t.StartsWith("d ", StringComparison.Ordinal) && groups.Contains(t.Split(' ', 2)[0])));
    }

    // The same person again is the same alarm, until someone has it; after that it is a new one.
    public void Raise(string gateway, string group, string member, string name, string id, bool isPrivate)
    {
        lock (_gate)
        {
            var text = (isPrivate ? "d " : "") + group + " " + id;
            if (_alarms.Any(a => a.Member == member && a.Texts.Contains(text))) return;
            var at = _alarms.FindIndex(a => a.Member == member && a.ConfirmedAtUtc is null);
            if (at < 0) _alarms.Add(new Alarm(_nextId++, Activities.First, member, name, group, gateway, isPrivate, _now(), _now(), 1, [text]));
            else
            {
                var open = _alarms[at];
                _alarms[at] = open with
                {
                    // The group they asked in stays shown when a private text follows, and replaces a private one.
                    Name = name, Group = isPrivate && !open.Private ? open.Group : group, Gateway = gateway, Private = open.Private && isPrivate,
                    LastAtUtc = _now(), Count = open.Count + 1, Texts = [.. open.Texts.TakeLast(MaximumTexts - 1), text],
                };
            }
            _dirty = true;
        }
    }

    // count: how often it said they asked on the screen where it was pressed. False when they asked again since,
    // or it is not known; then the screen shows it once more.
    public bool Confirm(long id, int count)
    {
        lock (_gate)
        {
            var at = _alarms.FindIndex(a => a.Id == id);
            if (at < 0 || _alarms[at].Count != count) return false;
            if (_alarms[at].ConfirmedAtUtc is not null) return true; // someone else had it already
            _alarms[at] = _alarms[at] with { ConfirmedAtUtc = _now() };
            _dirty = true;
            Save();
            return true;
        }
    }

    // Writes what is not written yet, and forgets old ones that someone had. An open one is never forgotten.
    public bool Save()
    {
        lock (_gate)
        {
            var done = _alarms.Where(a => a.ConfirmedAtUtc is not null).ToArray();
            var old = done.Where(a => _now() - a.ConfirmedAtUtc > KeptFor).Concat(done.OrderByDescending(a => a.ConfirmedAtUtc).Skip(MaximumConfirmed)).ToHashSet();
            if (old.Count > 0) { _alarms.RemoveAll(old.Contains); _dirty = true; }
            if (!_dirty) return true;
            if (!_file.Write(stream => JsonSerializer.Serialize(stream, new Contents(FileVersion, _nextId, _alarms)))) return false;
            _dirty = false;
            return true;
        }
    }

    // Before the first Gateway or browser. False when there was a file that could not be used; it is set aside.
    public bool Load()
    {
        lock (_gate) return _file.Read(bytes =>
        {
            if (JsonSerializer.Deserialize<Contents>(bytes) is not { Version: FileVersion, Alarms: { } alarms } saved
                || !alarms.All(a => a is { Id: > 0, Count: > 0, Activity: not null, Name: not null, Group: not null, Gateway: not null, Texts: not null }
                    && DirectMessages.ValidMember(a.Member))) return false;
            _alarms.AddRange(alarms.OrderBy(a => a.Id));
            _nextId = Math.Max(saved.NextId, _alarms.Count == 0 ? 1 : _alarms[^1].Id + 1);
            return true;
        });
    }
}
