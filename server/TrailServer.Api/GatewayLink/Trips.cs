using System.Text.Json;
using TrailServer.Api.Configuration;

namespace TrailServer.Api.GatewayLink;

// The board of who is out: a person or a party, where they went and when they are due back, also without a radio.
// The server watches the time, not the page, so a line turns late also when nobody looks. Only for signed-in admins:
// nothing of it is on the open pages, and nothing of it is logged. Kept in a file of its own beside the alarms.
public sealed class Trips(string file = "", Func<DateTimeOffset>? now = null, Searches? searches = null)
{
    // Late this long after the time: three reports of a radio that sends its place every 5 minutes.
    public static readonly TimeSpan Grace = TimeSpan.FromMinutes(15);
    public static readonly TimeSpan KeptFor = TimeSpan.FromDays(30);
    public const int MaximumText = 80, MaximumSteps = 8, MaximumStep = 160, MaximumPeople = 20;
    private const int MaximumOpen = 200, MaximumClosed = 2000, MaximumLog = 200;
    // Farther than this is away, and nearer than this is near again. Between them nothing changes.
    private static readonly TimeSpan ClockSlack = TimeSpan.FromMinutes(5);
    private const double AwayMetres = 300, NearMetres = 150;

    public sealed record Who(string Member, string Name);
    // What: out, due, late, taken, heard, said ("Back"), said-out, more, in (one of several is back), back, undone. For: the time it is about. Text: the id of the text it came with.
    public sealed record Entry(DateTimeOffset AtUtc, string What, string? Detail = null, DateTimeOffset? ForUtc = null, string? Text = null);
    // Others: anyone without a radio, or the name of a party. Confirmed: when and how they were last known to be all right.
    // Taken: every late time up to this one, somebody has. Hint: it looks as if they are back, but nobody said so.
    // Away: whose radio was away from the server. Was: what Confirmed said before somebody here, or their radio, marked them back.
    // Left: who came back before the others.
    public sealed record Trip(long Id, string Key, string Activity, IReadOnlyList<Who> Members, string Others, string Where,
        DateTimeOffset OutUtc, DateTimeOffset? BackByUtc, int EveryMinutes, DateTimeOffset ConfirmedUtc, string Confirmed, IReadOnlyList<Entry> Log,
        DateTimeOffset? TakenUtc = null, IReadOnlyList<string>? Away = null, string? Hint = null, DateTimeOffset? BackUtc = null, DateTimeOffset? WasUtc = null, string? Was = null, IReadOnlyList<Gone>? Left = null);
    // Text: the id of the text they said it with.
    public sealed record Gone(string Member, DateTimeOffset AtUtc, string? Text);
    public sealed record Setup(int UsualMinutes, IReadOnlyList<string> Steps);
    // Stage: out, due, late or back. Why: return or checkin, the time that Next is about. Alarm: the late time nobody has yet.
    public readonly record struct Standing(string Stage, string Why, DateTimeOffset? NextUtc, DateTimeOffset? AlarmUtc);
    private sealed record Contents(int Version, long NextId, Setup? Setup, IReadOnlyList<Trip>? Trips);

    public static readonly Setup FirstSetup = new(240, [
        "Call or text them.",
        "Ask the people they went with, and anyone at home.",
        "Look at their last place on the map, and how old it is.",
        "Ask someone nearby to look where they parked or were going.",
        "Still nothing: call the emergency number. Say who it is, where they went, when they left and when they were due back.",
    ]);

    private const int FileVersion = 1;
    private readonly object _gate = new();
    private readonly KeptFile _file = new(file, KeptFor);
    private readonly Func<DateTimeOffset> _now = now ?? (() => DateTimeOffset.UtcNow);
    private readonly List<Trip> _trips = []; // oldest first
    private Setup _setup = FirstSetup;
    private long _nextId = 1;
    private bool _dirty;

    // For a family a finished line is kept shorter, and of several who are out together each comes back alone.
    public bool Family { get; set; }
    public TimeSpan Keep => Family ? Household.TripsKeptFor : KeptFor;

    public DateTimeOffset? LostUtc { get { lock (_gate) return _file.LostUtc; } }
    public bool Saved { get { lock (_gate) return !_dirty; } }
    public Setup Current { get { lock (_gate) return _setup; } }
    public IReadOnlyList<Trip> List() { lock (_gate) return _trips.ToArray(); }

    public Standing StandingOf(Trip trip) => At(trip, _now());

    // The time to be back and the time to check in, each on its own: whoever has the one still hears of the other.
    public static Standing At(Trip trip, DateTimeOffset now)
    {
        if (trip.BackUtc is not null) return new("back", "", null, null);
        var times = Times(trip);
        var late = times.Where(t => t.At + Grace <= now).ToArray();
        var due = times.Where(t => t.At <= now).ToArray();
        var alarm = late.Select(t => t.At + Grace).Where(at => trip.TakenUtc is not { } taken || at > taken).OrderDescending().Cast<DateTimeOffset?>().FirstOrDefault();
        return late.Length > 0 ? new("late", late[0].Why, late[0].At, alarm)
            : due.Length > 0 ? new("due", due[0].Why, due[0].At, null)
            : times.OrderBy(t => t.At).Select(t => new Standing("out", t.Why, t.At, null)).FirstOrDefault(new Standing("out", "", null, null));
    }

    private static List<(string Why, DateTimeOffset At)> Times(Trip trip)
    {
        var times = new List<(string, DateTimeOffset)>();
        if (trip.BackByUtc is { } back) times.Add(("return", back));
        if (trip.EveryMinutes > 0) times.Add(("checkin", trip.ConfirmedUtc.AddMinutes(trip.EveryMinutes)));
        return times;
    }

    // ---- on the screen. Each gives null, or why not. ----

    // key: made by the page for each time it is pressed, so one sent again after a lost answer counts once.
    public string? Out(string key, IReadOnlyList<Who> members, string others, string where, DateTimeOffset? backBy, int everyMinutes)
    {
        (others, where) = (others.Trim(), where.Trim());
        if (key.Length != 32 || !key.All(char.IsAsciiHexDigitLower) || (members.Count == 0 && others.Length == 0) || members.Count > MaximumPeople
            || !members.All(m => m is { Member: not null, Name: not null } && DirectMessages.ValidMember(m.Member) && Plain(m.Name) && m.Name.Trim().Length > 0)
            || members.DistinctBy(m => m.Member).Count() != members.Count || !Plain(others) || !Plain(where) || everyMinutes is < 0 or > 24 * 60 or (> 0 and < 15)) return "invalid_request";
        lock (_gate)
        {
            // What was changed after the first one arrived is not on the board, and must not look as if it is.
            if (_trips.Find(t => t.Key == key) is { } sent)
                return sent.Others == others && sent.Where == where && sent.EveryMinutes == everyMinutes && sent.Log[0].ForUtc == backBy
                    && sent.Members.Select(m => m.Member).ToHashSet().SetEquals(members.Select(m => m.Member)) ? null : "sent_before";
            if (backBy is { } by && (by <= _now() || by > _now().AddDays(30))) return "invalid_time";
            if (members.Any(m => OpenOf(m.Member) is not null)) return "already_out";
            if (_trips.Count(t => t.BackUtc is null) >= MaximumOpen) return "full";
            Add(key, members, others, where, backBy, everyMinutes, "screen", null);
            return Kept();
        }
    }

    // One of them is back; the line goes on for the others. how: screen, text or area (their radio is home again).
    public string? OneBack(long id, string member, string how) => ChangeOpen(id, t =>
        t.Members.All(m => m.Member != member) ? t : t is { Members.Count: 1, Others: "" } ? Closed(t, how, null) : Without(t, member, null));

    // They were on that line, and it is closed or goes on without them.
    public bool CameBack(long id, string member)
    {
        lock (_gate) return _trips.Find(t => t.Id == id) is { } trip && (trip.BackUtc is not null && trip.Members.Any(m => m.Member == member) || LeftOf(trip, member) is not null);
    }

    public string? Back(long id) => Change(id, t => t.BackUtc is not null ? t : Closed(t, "screen", null));

    // They were not back after all. Pressing the wrong line says nothing about them, so a check-in goes on as it was.
    public string? Undo(long id)
    {
        lock (_gate)
        {
            var trip = _trips.Find(t => t.Id == id);
            if (trip is { BackUtc: not null } && trip.Members.Any(m => OpenOf(m.Member) is not null)) return "already_out";
        }
        return Change(id, t => t.BackUtc is null ? t : Log(t with { BackUtc = null, Hint = null, Away = null, ConfirmedUtc = t.WasUtc ?? t.ConfirmedUtc, Confirmed = t.Was ?? t.Confirmed, WasUtc = null, Was = null }, "undone"));
    }

    // Somebody heard from them some other way: by phone, or from someone who met them.
    public string? Heard(long id) => ChangeOpen(id, t => Log(t with { ConfirmedUtc = _now(), Confirmed = "screen", Hint = null, Away = null }, "heard", "screen"));

    // It looked as if they were back, and they are not.
    public string? NotBack(long id) => ChangeOpen(id, t => t with { Hint = null, Away = null });

    // null: no time to be back.
    public string? BackBy(long id, DateTimeOffset? backBy) =>
        backBy is { } by && (by <= _now() || by > _now().AddDays(30)) ? "invalid_time"
            : ChangeOpen(id, t => Log(t with { BackByUtc = backBy, Hint = t.Hint?.StartsWith("out ", StringComparison.Ordinal) == true ? null : t.Hint }, "more", null, backBy));

    // alarm: the late time shown where it was pressed. One that came since still sounds.
    public string? Taken(long id, DateTimeOffset alarm) =>
        ChangeOpen(id, t => At(t, _now()).AlarmUtc is not { } open || alarm > open || t.TakenUtc >= alarm ? t : Log(t with { TakenUtc = alarm }, "taken"));

    public string? SetUp(Setup setup)
    {
        var steps = setup.Steps?.Select(s => s?.Trim() ?? "").Where(s => s.Length > 0).ToArray();
        if (steps is null || steps.Length > MaximumSteps || !steps.All(s => s.Length <= MaximumStep && !s.Any(char.IsControl)) || setup.UsualMinutes is < 15 or > 7 * 24 * 60) return "invalid_request";
        lock (_gate)
        {
            _setup = new(setup.UsualMinutes, steps);
            _dirty = true;
            return Kept();
        }
    }

    // ---- by radio ----

    public static bool IsOut(string? text) => Says(text, "Out");
    public static bool IsBack(string? text) => Says(text, "Back");
    private static bool Says(string? text, string word) => text?.Trim().TrimEnd('.', '!').TrimEnd().Equals(word, StringComparison.OrdinalIgnoreCase) ?? false;

    // Before the id of a text that was not to a group.
    public const string Private = "d ";

    // Every text somebody sends, in a group or to the server. id: the same when it comes again. False when it said
    // Out or Back and that is not written yet; then it must not count as received.
    // waitedSince: it may have waited in the Gateway, and was said at some time after this. null: it was just said.
    public bool Text(string member, string name, string id, string text, DateTimeOffset? waitedSince = null)
    {
        // Whoever is signed in to a search is with their team. Only when they were on the board before, they still are.
        if ((searches?.Text(member, id, text, id.StartsWith(Private, StringComparison.Ordinal), waitedSince) ?? false) && OpenOf(member) is null) return true;
        lock (_gate)
        {
            var (isOut, isBack) = (IsOut(text), IsBack(text));
            var trip = OpenOf(member);
            var said = waitedSince ?? _now();
            // Heard from: never later than it can have been, and never earlier than what is known.
            Trip Confirm(Trip t) => said > t.ConfirmedUtc ? t with { ConfirmedUtc = said, Confirmed = "text" } : t;
            if (isOut || isBack)
            {
                id = member[..8] + " " + id + " " + text; // everyone has a numbering of their own, and it may start again
                // It came again after a crash: done already.
                if (_trips.Any(t => (t.Members.Any(m => m.Member == member) || LeftOf(t, member) is not null) && t.Log.Any(e => e.Text == id && _now() - e.AtUtc < TimeSpan.FromDays(1)))) return Save();
                if (isOut && trip is null)
                {
                    if (_trips.Count(t => t.BackUtc is null) >= MaximumOpen) return true;
                    Add("", [new(member, name)], "", "", _now().AddMinutes(_setup.UsualMinutes), 0, "text", id);
                    return Save();
                }
                if (trip is null) return true;
                // A radio keeps a text for up to a day until it gets through, and nobody can see how old it is. So whenever
                // it could be about an earlier time out, or about one of several people, the board only asks.
                // Texts of one person come in order, so after their own "Out" only a line closed here leaves a doubt.
                var here = trip.Log[0].Text is null;
                var earlier = here && said < trip.OutUtc
                    || _trips.Any(t => t.BackUtc > _now().AddDays(-1) && (here || t.Log[^1].Text is null) && t.Members.Any(m => m.Member == member))
                    || _trips.Any(t => LeftOf(t, member) is { } gone && gone.AtUtc > _now().AddDays(-1) && (here || gone.Text is null));
                if (isBack) Put(trip, earlier ? Log(trip with { Hint = "old " + member }, "said", name, null, id)
                    : trip is { Members.Count: 1, Others: "" } ? Closed(trip, "text", id) : Family ? Without(trip, member, id)
                    : Log(Confirm(trip) with { Hint = "text " + member }, "said", name, null, id));
                // Out again, and the line of last time was never closed? It sounds again, also when somebody had it: with
                // the old time nobody would ever be told about this time out.
                else if (trip.BackByUtc <= _now()) Put(trip, Log(Confirm(trip) with { Hint = "out " + member, TakenUtc = null }, "said-out", name, null, id));
                else Put(trip, Log(Confirm(trip), "heard", name, null, id));
                return Save();
            }
            // Who needs assistance has an alarm of their own, and is not "all right".
            if (trip is null || Alarms.IsCall(text) || said <= trip.ConfirmedUtc) return true;
            var next = Confirm(trip);
            // Someone who writes a lot gets one line, with the last time.
            Put(trip, trip.Log[^1] is { What: "heard" } last && last.Detail == name && last.Text is null
                ? next with { Log = [.. trip.Log.SkipLast(1), last with { AtUtc = _now() }] } : Log(next, "heard", name));
            return true;
        }
    }

    // ---- by the clock ----

    // home: where the server is, when that is known. Someone whose radio was away and is near again looks back; the
    // radio may be in a car without them, so it is only asked.
    public void Tick(IReadOnlyList<GatewayLinkHub.Person> people, (double Lat, double Lon)? home)
    {
        lock (_gate)
        {
            foreach (var trip in _trips.Where(t => t.BackUtc is null).ToArray())
            {
                var t = trip;
                // The clock was ahead and is right again. What was noted then would keep a missed check-in, or an alarm, quiet.
                if (t.ConfirmedUtc > _now() + ClockSlack) t = t with { ConfirmedUtc = _now() };
                if (t.TakenUtc > _now() + ClockSlack) t = t with { TakenUtc = null };
                if (t.OutUtc - _now() is var ahead && ahead > ClockSlack)
                {
                    // By text the time to be back was counted from that clock. One set on the screen was chosen by somebody.
                    var by = t.Log[0].Text is not null && t.BackByUtc == t.Log[0].ForUtc ? t.BackByUtc - ahead : t.BackByUtc;
                    t = t with { OutUtc = _now(), BackByUtc = by, Log = [t.Log[0] with { AtUtc = _now(), ForUtc = by }, .. t.Log.Skip(1)] };
                }
                foreach (var (why, at) in Times(t))
                    foreach (var (what, since) in new[] { ("due", at), ("late", at + Grace) })
                        if (since <= _now() && !t.Log.Any(e => e.What == what && e.Detail == why && e.ForUtc == at)) t = Log(t, what, why, at);
                if (home is { } from && t.Hint is null)
                    foreach (var p in people.Where(p => p.HeardUtc > t.OutUtc && t.Members.Any(m => m.Member == p.Member)).OrderByDescending(p => p.HeardUtc).DistinctBy(p => p.Member))
                    {
                        var far = Metres(from, p.Lat, p.Lon);
                        // Each on their own: the radio of one of them may have been here all the time.
                        var away = t.Away?.Contains(p.Member) ?? false;
                        if (far > AwayMetres && !away) t = t with { Away = [.. t.Away ?? [], p.Member] };
                        else if (far < NearMetres && away) t = t with { Hint = "near " + p.Member };
                    }
                if (!ReferenceEquals(t, trip)) Put(trip, t);
            }
            Save();
        }
    }

    internal static double Metres((double Lat, double Lon) from, double lat, double lon)
    {
        static double Rad(double degrees) => degrees * Math.PI / 180;
        var a = Math.Pow(Math.Sin(Rad(lat - from.Lat) / 2), 2) + Math.Cos(Rad(from.Lat)) * Math.Cos(Rad(lat)) * Math.Pow(Math.Sin(Rad(lon - from.Lon) / 2), 2);
        return 2 * 6371008.8 * Math.Asin(Math.Min(1, Math.Sqrt(a)));
    }

    // ---- kept ----

    // Forgets what is closed for that long. Someone who is out is never forgotten.
    public bool Save()
    {
        lock (_gate)
        {
            var closed = _trips.Where(t => t.BackUtc is not null).ToArray();
            var old = closed.Where(t => _now() - t.BackUtc > Keep).Concat(closed.OrderByDescending(t => t.BackUtc).Skip(MaximumClosed)).Select(t => t.Id).ToHashSet();
            if (old.Count > 0) { _trips.RemoveAll(t => old.Contains(t.Id)); _dirty = true; }
            if (!_dirty) return true;
            if (!_file.Write(stream => JsonSerializer.Serialize(stream, new Contents(FileVersion, _nextId, _setup, _trips)))) return false;
            _dirty = false;
            return true;
        }
    }

    // Before the first Gateway or browser. False when there was a file that could not be used; it is set aside.
    public bool Load()
    {
        lock (_gate) return _file.Read(bytes =>
        {
            if (JsonSerializer.Deserialize<Contents>(bytes) is not { Version: FileVersion, Setup: { Steps: not null, UsualMinutes: > 0 } setup, Trips: { } trips } saved
                || !trips.All(t => t is { Id: > 0, Key: not null, Activity: not null, Members: not null, Others: not null, Where: not null, Confirmed: not null, Log.Count: > 0 }
                    && t.Members.All(m => m is { Name: not null } && DirectMessages.ValidMember(m.Member)) && t.Log.All(e => e is { What: not null }) && (t.Left ?? []).All(g => g is { Member: not null }))) return false;
            _setup = setup;
            _trips.AddRange(trips.OrderBy(t => t.Id));
            _nextId = Math.Max(saved.NextId, _trips.Count == 0 ? 1 : _trips[^1].Id + 1);
            return true;
        });
    }

    // ---- inside; the caller has the lock ----

    private static bool Plain(string text) => text.Length <= MaximumText && !text.Any(char.IsControl);
    public Trip? OpenOf(string member) { lock (_gate) return _trips.Find(t => t.BackUtc is null && t.Members.Any(m => m.Member == member)); }
    private Trip Closed(Trip t, string how, string? text) => Log(t with { BackUtc = _now(), ConfirmedUtc = _now(), Confirmed = how, Hint = null,
        WasUtc = how != "text" ? t.ConfirmedUtc : null, Was = how != "text" ? t.Confirmed : null }, "back", how, null, text);
    private static Gone? LeftOf(Trip t, string member) => t.Left?.LastOrDefault(g => g.Member == member);
    // The line goes on for the others.
    private Trip Without(Trip t, string member, string? text) => Log(t with { Members = t.Members.Where(m => m.Member != member).ToArray(), Away = t.Away?.Where(m => m != member).ToArray(),
        Left = [.. t.Left ?? [], new(member, _now(), text)], Hint = t.Hint?.EndsWith(" " + member, StringComparison.Ordinal) == true ? null : t.Hint }, "in", t.Members.First(m => m.Member == member).Name, null, text);
    private Trip Log(Trip t, string what, string? detail = null, DateTimeOffset? about = null, string? text = null) =>
        // The first line says when and how they went out, so it stays.
        t with { Log = [.. t.Log.Take(1), .. t.Log.Skip(1).TakeLast(MaximumLog - 2), new(_now(), what, detail, about, text)] };

    private void Add(string key, IReadOnlyList<Who> members, string others, string where, DateTimeOffset? backBy, int every, string how, string? text)
    {
        _trips.Add(new(_nextId++, key, Activities.First, members, others, where, _now(), backBy, every, _now(), "out", [new(_now(), "out", how, backBy, text)]));
        _dirty = true;
    }

    private void Put(Trip before, Trip after)
    {
        _trips[_trips.FindIndex(t => t.Id == before.Id)] = after;
        _dirty = true;
    }

    private string? ChangeOpen(long id, Func<Trip, Trip> change)
    {
        lock (_gate) return _trips.Find(t => t.Id == id) is { BackUtc: null } ? Change(id, change) : "not_found";
    }

    private string? Change(long id, Func<Trip, Trip> change)
    {
        lock (_gate)
        {
            if (_trips.Find(t => t.Id == id) is not { } trip) return "not_found";
            var next = change(trip);
            if (!ReferenceEquals(next, trip)) Put(trip, next);
            return Kept();
        }
    }

    // What was pressed counts also while the disk cannot be written: the board must show it. The screen warns.
    private string? Kept() { Save(); return null; }
}
