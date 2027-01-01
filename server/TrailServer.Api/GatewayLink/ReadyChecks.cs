using System.Text.Json;
using TrailServer.Api.Configuration;

namespace TrailServer.Api.GatewayLink;

// "Ready check": before a group heads out, everyone in it is asked whether they are ready. To the radios it is an
// ordinary text, so it works with every version; who writes "I'm ready" afterwards is counted here. One per group.
public sealed class ReadyChecks(string file = "", Func<DateTimeOffset>? now = null)
{
    public const string Question = "Ready check: are you ready to go? If so, answer: I'm ready";

    // MaybeUtc: they wrote it, but perhaps before they were asked.
    public sealed record Person(string Member, string Name, DateTimeOffset? ReadyUtc = null, DateTimeOffset? MaybeUtc = null);
    // AskedUtc: the first time. AgainUtc: the last time, when they were asked more than once.
    public sealed record Check(long Id, string Activity, string Group, DateTimeOffset AskedUtc, DateTimeOffset? AgainUtc, IReadOnlyList<Person> People);
    private sealed record Contents(int Version, long NextId, IReadOnlyList<Check>? Checks);

    private const int FileVersion = 1;
    private static readonly TimeSpan KeptFor = TimeSpan.FromHours(24);

    private readonly object _gate = new();
    private readonly KeptFile _file = new(file, TimeSpan.FromDays(7));
    private readonly Func<DateTimeOffset> _now = now ?? (() => DateTimeOffset.UtcNow);
    private readonly List<Check> _checks = [];
    private readonly HashSet<string> _starting = new(StringComparer.Ordinal); // groups
    private long _nextId = 1;
    private bool _dirty;

    public bool Saved { get { lock (_gate) return !_dirty; } }
    public IReadOnlyList<Check> List() { lock (_gate) return _checks.ToArray(); }

    public static bool IsReady(string? text) => Alarms.Same(text, "I'm ready");

    // One new check at a time for a group, until it is known whether the question went out. Every true needs a Started.
    public bool Starting(string group) { lock (_gate) return _starting.Add(group); }
    public void Started(string group) { lock (_gate) _starting.Remove(group); }

    // Before the question goes out, so an answer that is quick is not missed. Before: the one it replaces, for Undo.
    public (long Id, Check? Before) Begin(string group, IEnumerable<(string Member, string Name)> people)
    {
        lock (_gate)
        {
            var before = _checks.Find(c => c.Group == group);
            _checks.RemoveAll(c => c.Group == group);
            _checks.Add(new Check(_nextId, Activities.First, group, _now(), null, people.Select(p => new Person(p.Member, p.Name)).ToArray()));
            _nextId++;
            _dirty = true;
            Save();
            return (_nextId - 1, before);
        }
    }

    // The question was not sent: as before, with what was written meanwhile, unless somebody closed it.
    public void Undo(long id, Check? before)
    {
        lock (_gate)
        {
            if (_checks.Find(c => c.Id == id) is not { } not) return;
            _checks.Remove(not);
            if (before is not null)
            {
                var said = not.People.Where(p => p.ReadyUtc is not null).ToDictionary(p => p.Member);
                _checks.Add(before with { People = [.. before.People.Select(p => p.ReadyUtc is null && said.TryGetValue(p.Member, out var now) ? now : p),
                    .. said.Values.Where(p => before.People.All(b => b.Member != p.Member))] });
            }
            _dirty = true;
            Save();
        }
    }

    public void Again(long id, IEnumerable<(string Member, string Name)> people)
    {
        lock (_gate)
        {
            var at = _checks.FindIndex(c => c.Id == id);
            if (at < 0) return;
            // Somebody may have joined since; who is ready stays so.
            var known = _checks[at].People;
            _checks[at] = _checks[at] with { AgainUtc = _now(), People = [.. known, .. people.Where(p => known.All(k => k.Member != p.Member)).Select(p => new Person(p.Member, p.Name))] };
            _dirty = true;
            Save();
        }
    }

    public void Close(long id) { lock (_gate) if (_checks.RemoveAll(c => c.Id == id) > 0) { _dirty = true; Save(); } }

    // waitedSince: set when the text may have waited since then while the Gateway was away. One that may be from
    // before the question does not count as an answer, only shows.
    public void Text(string group, string member, string name, string text, DateTimeOffset? waitedSince)
    {
        if (!IsReady(text)) return;
        lock (_gate)
        {
            var at = _checks.FindIndex(c => c.Group == group);
            if (at < 0) return;
            var (people, maybe) = (_checks[at].People, waitedSince < _checks[at].AskedUtc);
            Person Said(Person p) => maybe ? p with { Name = name, MaybeUtc = _now() } : p with { Name = name, ReadyUtc = _now() };
            if (people.FirstOrDefault(p => p.Member == member) is { ReadyUtc: not null }) return;
            _checks[at] = _checks[at] with
            {
                People = people.Any(p => p.Member == member) ? [.. people.Select(p => p.Member == member ? Said(p) : p)]
                    : [.. people, Said(new Person(member, name))],
            };
            _dirty = true;
            Save();
        }
    }

    public bool Save()
    {
        lock (_gate)
        {
            if (_checks.RemoveAll(c => _now() - (c.AgainUtc ?? c.AskedUtc) > KeptFor) > 0) _dirty = true;
            if (!_dirty) return true;
            if (!_file.Write(stream => JsonSerializer.Serialize(stream, new Contents(FileVersion, _nextId, _checks)))) return false;
            _dirty = false;
            return true;
        }
    }

    public bool Load()
    {
        lock (_gate) return _file.Read(bytes =>
        {
            if (JsonSerializer.Deserialize<Contents>(bytes) is not { Version: FileVersion, Checks: { } checks } saved
                || !checks.All(c => c is { Id: > 0, Activity: not null, Group: not null, People: not null } && c.People.All(p => p is { Name: not null } && DirectMessages.ValidMember(p.Member)))) return false;
            _checks.AddRange(checks);
            _nextId = Math.Max(saved.NextId, checks.Count == 0 ? 1 : checks.Max(c => c.Id) + 1);
            return true;
        });
    }
}
