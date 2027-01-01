using System.Text.Json;
using TrailServer.Api.Configuration;

namespace TrailServer.Api.GatewayLink;

// What a record is about: a day at home, a search, a hunt. Every record names its activity from the start,
// so that a server can later run several side by side. Until then there is one.
public static class Activities
{
    public const string First = "general";
}

// Someone sent "Need assistance" from their phone. It stays on every screen until a signed-in admin clears it, also
// over a restart. An answer from this server stops the sound, and "On my way" or "Help is on the way" makes it calm.
// What members write only shows beside it: a text from before the call can arrive after it, so words alone never
// calm or end one. Kept in a file of its own beside the other
// messages, so the daily backup has it. Who, where and when are for signed-in admins; the open pages learn that
// there is one, and the open map marks who it is when it shows both them and the group they asked in. Nothing
// at all about one that came as a private text.
public sealed class Alarms(string file = "", Func<DateTimeOffset>? now = null)
{
    // OpenCount: how often they had asked when they last asked in a group; the open pages know of no later one.
    // Private: it came only as private texts. Texts: the ids counted, so one that is sent again counts once.
    public sealed record Alarm(long Id, string Activity, string Member, string Name, string Group, string Gateway, bool Private,
        DateTimeOffset AtUtc, DateTimeOffset LastAtUtc, int Count, IReadOnlyList<string> Texts, DateTimeOffset? ConfirmedAtUtc = null,
        IReadOnlyList<Answer>? Answers = null, int? OpenCount = null);
    // Member: null for this server. Count: how often they had asked by then; an answer counts until they ask again.
    // Ref: the message it went out as, a number in the group or the id of the private text.
    public sealed record Answer(string? Member, string Name, string Text, DateTimeOffset AtUtc, int Count, string? Ref = null);
    private sealed record Contents(int Version, long NextId, IReadOnlyList<Alarm>? Alarms);

    private const int FileVersion = 1;
    private const int MaximumTexts = 50;
    private const int MaximumConfirmed = 200;
    private const int MaximumAnswers = 20;

    // What can be answered with one press. The first two say that somebody comes.
    public static readonly IReadOnlyList<string> ServerAnswers = ["On my way", "Help is on the way", "I got your message", "Where are you?"];
    // Somebody here takes care of it, and nothing could be sent.
    public const string Taken = "taken";
    private static readonly string[] MemberAnswers = ["On my way", "Help is on the way", "I got your message"], CallerAnswers = ["I'm OK", "I'm OK now"];
    private static readonly TimeSpan KeptFor = TimeSpan.FromDays(30);

    private readonly object _gate = new();
    private readonly KeptFile _file = new(file, KeptFor);
    private readonly Func<DateTimeOffset> _now = now ?? (() => DateTimeOffset.UtcNow);
    private readonly List<Alarm> _alarms = []; // oldest first
    private readonly HashSet<(long, int, string)> _answering = [];
    private long _nextId = 1;
    private bool _dirty;

    // What the phones send for it (Trail app, quick status "Need assistance"). Typed by hand counts too.
    public static bool IsCall(string? text) => Same(text, "Need assistance");
    internal static bool Same(string? text, string words) => text?.Trim().TrimEnd('.', '!').TrimEnd().Replace('\u2019', '\'').Equals(words, StringComparison.OrdinalIgnoreCase) ?? false;

    // When a damaged file of alarms was found in the last week. Someone may have asked, and nobody was told.
    public DateTimeOffset? LostUtc { get { lock (_gate) return _file.LostUtc; } }

    public bool Saved { get { lock (_gate) return !_dirty; } }

    // Whether a private text (member, id) has left this server. Until then an answer that went out as one does not count.
    public Func<string, string, bool>? IsOut { get; set; }

    // Newest first: the ones nobody has yet, then the rest.
    public IReadOnlyList<Alarm> List()
    {
        lock (_gate) return _alarms.OrderBy(a => a.ConfirmedAtUtc is not null).ThenByDescending(a => a.LastAtUtc).ToArray();
    }

    // For the open pages.
    public bool AnyOpen { get { lock (_gate) return _alarms.Any(a => a is { ConfirmedAtUtc: null, Private: false }); } }

    // Also for the open pages: "coming" when somebody is on the way to each of them, "taken" when each has somebody, or null.
    public string? OpenHelp
    {
        get
        {
            lock (_gate)
            {
                var open = _alarms.Where(a => a is { ConfirmedAtUtc: null, Private: false }).Select(a => Help(a, a.OpenCount ?? a.Count)).ToArray();
                return open.Length == 0 || open.Contains(null) ? null : open.Contains(Taken) ? Taken : "coming";
            }
        }
    }

    // What this server said about it since they last asked, as far as it was sent.
    public string? Help(Alarm a) => Help(a, a.Count);
    private string? Help(Alarm a, int since)
    {
        var now = (a.Answers ?? []).Where(x => x.Member is null && x.Count >= since && Sent(a, x)).Select(x => x.Text).ToArray();
        return now.Any(t => t == ServerAnswers[0] || t == ServerAnswers[1]) ? "coming" : now.Contains(Taken) ? Taken : null;
    }

    public bool Sent(Alarm a, Answer x) => x.Ref?.StartsWith("d ", StringComparison.Ordinal) != true || IsOut is null || IsOut(a.Member, x.Ref[2..]);

    // The same answer a moment ago, from another screen or a second press.
    public static readonly TimeSpan SameAnswerFor = TimeSpan.FromSeconds(10);
    public Answer? JustSaid(Alarm a, string text) => (a.Answers ?? []).LastOrDefault(x => x.Member is null && x.Count == a.Count && x.Text == text && _now() - x.AtUtc < SameAnswerFor);

    // While one is being sent, the same one does not go out from another screen. Every true needs an Answered.
    public bool Answering(long id, int count, string text) { lock (_gate) return _answering.Add((id, count, text)); }
    public void Answered(long id, int count, string text) { lock (_gate) _answering.Remove((id, count, text)); }

    public Alarm? Find(long id) { lock (_gate) return _alarms.Find(a => a.Id == id); }

    // An answer from this server, after it was sent. count: as shown where it was pressed. Null when it answers the call.
    // "asked_again": they asked once more since, and it is no answer to that. "cleared": somebody cleared it meanwhile.
    // It is kept with both, because it was sent.
    public string? AnswerFromHere(long id, int count, string text, string? reference)
    {
        lock (_gate)
        {
            var at = _alarms.FindIndex(a => a.Id == id);
            if (at < 0 || count < 1 || _alarms[at].Count < count) return "unknown";
            Add(at, new Answer(null, "", text, _now(), count, reference));
            Save();
            return _alarms[at].ConfirmedAtUtc is not null ? "cleared" : _alarms[at].Count == count ? null : "asked_again";
        }
    }

    // What a member wrote in a group where somebody asked, or the one who asked wrote anywhere. Only shown.
    public void Heard(string group, string member, string name, string text, bool isPrivate)
    {
        bool Is(string[] words) => words.Any(w => Same(text, w));
        var (own, others) = (Is(CallerAnswers), !isPrivate && Is(MemberAnswers));
        if (!own && !others) return;
        lock (_gate)
            for (var at = 0; at < _alarms.Count; at++)
            {
                var a = _alarms[at];
                if (a.ConfirmedAtUtc is null && (a.Member == member ? own : others && a.Texts.Any(t => t.StartsWith(group + " ", StringComparison.Ordinal))))
                    Add(at, new Answer(member, name, text.Trim(), _now(), a.Count));
            }
        Save();
    }

    // The newest of each member is enough; what this server said stays.
    private void Add(int at, Answer answer)
    {
        var a = _alarms[at];
        var kept = (a.Answers ?? []).Where(x => answer.Member is null || x.Member != answer.Member).ToList();
        // The last that says somebody comes is never the one to go.
        while (kept.Count >= MaximumAnswers) kept.RemoveAt(kept.Count > 1 && kept[0] == kept.FindLast(x => x.Member is null && (x.Text == Taken || x.Text == ServerAnswers[0] || x.Text == ServerAnswers[1]) && Sent(a, x)) ? 1 : 0);
        _alarms[at] = a with { Answers = [.. kept, answer] };
        _dirty = true;
    }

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
            if (at < 0) _alarms.Add(new Alarm(_nextId++, Activities.First, member, name, group, gateway, isPrivate, _now(), _now(), 1, [text], OpenCount: isPrivate ? null : 1));
            else
            {
                var open = _alarms[at];
                _alarms[at] = open with
                {
                    // The group they asked in stays shown when a private text follows, and replaces a private one.
                    Name = name, Group = isPrivate && !open.Private ? open.Group : group, Gateway = gateway, Private = open.Private && isPrivate,
                    LastAtUtc = _now(), Count = open.Count + 1, OpenCount = !isPrivate ? open.Count + 1 : open.Private ? null : open.OpenCount ?? open.Count, Texts = [.. open.Texts.TakeLast(MaximumTexts - 1), text],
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
                    && DirectMessages.ValidMember(a.Member) && (a.Answers ?? []).All(x => x is { Name: not null, Text: not null }))) return false;
            _alarms.AddRange(alarms.OrderBy(a => a.Id));
            _nextId = Math.Max(saved.NextId, _alarms.Count == 0 ? 1 : _alarms[^1].Id + 1);
            return true;
        });
    }
}
