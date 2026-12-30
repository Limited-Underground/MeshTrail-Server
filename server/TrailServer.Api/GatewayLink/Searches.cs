using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using TrailServer.Api.Configuration;

namespace TrailServer.Api.GatewayLink;

// Search and rescue, the small version: a search with who is signed in, the teams, how long ago each team was heard from,
// and a log. The server watches the calls, not the page. A search stays, with everything in it, until an admin deletes it.
// Only for signed-in admins: nothing of it is on the open pages, and nothing of it is logged. In a file of its own.
public sealed class Searches(string file = "", Func<DateTimeOffset>? now = null)
{
    public const string Ready = "ready", Out = "out", Returned = "back";
    // A call is due this long before it counts as missed: one report of a radio that sends its place every 5 minutes.
    public static readonly TimeSpan DueBefore = TimeSpan.FromMinutes(5);
    public const int MaximumText = 80, MaximumNote = 300, MaximumPeople = 300, MaximumTeams = 60, MaximumSearches = 100, MinimumCall = 15, MaximumCall = 60;
    // Notes stop first, so that a call or a return can always be written down.
    private const int MaximumNotes = 5000, MaximumBySelf = 4500;

    // Key: made by the page for each time it is pressed, so one sent again after a lost answer counts once.
    // Member: of the radio they carry, when they have one.
    public sealed record Person(long Id, string Key, string Name, string Unit, string Phone, string? Member, DateTimeOffset InUtc, DateTimeOffset? OutUtc = null);
    // Contact: out (when they left), voice, text or position. Taken: every missed call up to this time, somebody has.
    // Was: what Contact said before the team was marked back. MissedUtc: the last missed call that is in the log.
    // Joined: who came into it while it was out; their radio counts from then. Version: goes up when the team changes, not with a contact.
    public sealed record Team(long Id, string Key, string Name, long Leader, IReadOnlyList<long> People, string Task, string Stage = Ready,
        DateTimeOffset? OutUtc = null, DateTimeOffset? BackUtc = null, DateTimeOffset? ContactUtc = null, string Contact = "", DateTimeOffset? TakenUtc = null,
        DateTimeOffset? WasUtc = null, string? Was = null, DateTimeOffset? MissedUtc = null, IReadOnlyList<Joiner>? Joined = null, int Version = 1);
    public sealed record Joiner(long Id, DateTimeOffset AtUtc);
    // What: start, calls, in, left, again, team, changed, lead (who leads it now), out, voice, text, private, asks, missed, taken, back, undone, note, end, reopen.
    // Text: a mark of the text it came with, to know it again. Who: of a team, everyone in it at that time.
    public sealed record Entry(DateTimeOffset AtUtc, string What, string Team = "", string Who = "", string Detail = "", string? Text = null, long TeamId = 0);
    public sealed record Search(long Id, string Key, string Activity, string Name, DateTimeOffset StartedUtc, int CallMinutes, long NextId,
        IReadOnlyList<Person> People, IReadOnlyList<Team> Teams, IReadOnlyList<Entry> Log, DateTimeOffset? EndedUtc = null, string EndNote = "");
    // Call: ok, due or missed; empty while the team is not out. Alarm: the missed call nobody has yet.
    public readonly record struct Standing(string Call, DateTimeOffset? NextUtc, DateTimeOffset? AlarmUtc);
    // SeenUtc: the clock when this was written. LostTakenUtc: somebody knows that an earlier file was damaged.
    // Old: places that do not count, see Tick.
    private sealed record Contents(int Version, long NextId, int CallMinutes, IReadOnlyList<Search>? Searches, DateTimeOffset? SeenUtc = null, DateTimeOffset? LostTakenUtc = null, IReadOnlyList<Place>? Old = null);
    private sealed record Place(string Member, string? Group, DateTimeOffset HeardUtc);

    private const int FileVersion = 1;
    private readonly object _gate = new();
    private readonly KeptFile _file = new(file, TimeSpan.FromDays(30));
    private readonly Func<DateTimeOffset> _now = now ?? (() => DateTimeOffset.UtcNow);
    private readonly List<Search> _searches = []; // oldest first
    private long _nextId = 1;
    private int _callMinutes = 30;
    private bool _dirty;
    private DateTimeOffset _at; // now, as last looked at
    private DateTimeOffset? _lostTaken;
    private DateTimeOffset _written; // the time that is in the file
    private bool _setBack; // the clock, since the last look at the places
    private HashSet<Place> _old = [];

    public DateTimeOffset? LostUtc { get { lock (_gate) return _file.LostUtc; } }
    // The file was damaged, and a team may be out without a clock. Until somebody knows it, or a search runs again.
    public DateTimeOffset? LostAlarmUtc { get { lock (_gate) return _file.LostUtc is { } lost && lost != _lostTaken && Running is null ? lost : null; } }
    public bool Saved { get { lock (_gate) return !_dirty; } }
    public int CallMinutes { get { lock (_gate) return _callMinutes; } }
    public Search? Running { get { lock (_gate) return _searches.Find(s => s.EndedUtc is null); } }
    public IReadOnlyList<Search> List() { lock (_gate) return _searches.ToArray(); }
    public Search? Find(long id) { lock (_gate) return _searches.Find(s => s.Id == id); }
    // Texts are not written in its log any more; calls, missed calls and notes still are.
    public static bool LogFull(Search search) => search.Log.Count >= MaximumBySelf;

    // Nobody has it: it sounds. "I've got this" is for one missed call; without a contact the next one sounds again.
    public Standing StandingOf(Search search, Team team)
    {
        if (search.EndedUtc is not null || team is not { Stage: Out, ContactUtc: { } contact }) return new("", null, null);
        var every = TimeSpan.FromMinutes(search.CallMinutes);
        var (next, past) = (contact + every, _now() - contact);
        if (past < every) return new(past >= every - DueBefore ? "due" : "ok", next, null);
        var alarm = contact + every * Math.Floor(past / every);
        return new("missed", next, team.TakenUtc >= alarm ? null : alarm);
    }

    public string? LostTaken(DateTimeOffset lost)
    {
        lock (_gate)
        {
            if (_file.LostUtc != lost || _lostTaken == lost) return null;
            (_lostTaken, _dirty) = (lost, true);
            return Kept();
        }
    }

    // ---- on the screen. Each gives null, or why not. What was pressed counts also while the disk cannot be written. ----

    public string? Start(string key, string name)
    {
        if (!Key(key) || !Named(name)) return "invalid_request";
        lock (_gate)
        {
            Look();
            if (_searches.Find(s => s.Key == key) is { } sent) return sent.EndedUtc is not null ? "sent_before" : sent.Name == name.Trim() ? null : "search_open";
            if (Running is not null) return "search_open";
            if (_searches.Count >= MaximumSearches) return "full";
            _lostTaken = _file.LostUtc; // whoever starts a search has seen that there is none
            var id = _nextId++;
            // Every search is an activity of its own.
            _searches.Add(new(id, key, "search-" + id, name.Trim(), _at, _callMinutes, 1, [], [], [new(_at, "start", Detail: name.Trim())]));
            _dirty = true;
            return Kept();
        }
    }

    // How often teams call in: for the search that is running, and for the next ones.
    public string? SetUp(int minutes)
    {
        if (minutes is < MinimumCall or > MaximumCall) return "invalid_request";
        lock (_gate)
        {
            Look();
            (_callMinutes, _dirty) = (minutes, true);
            if (Running is { } search && search.CallMinutes != minutes) Put(Log(search with { CallMinutes = minutes }, "calls", detail: minutes.ToString(System.Globalization.CultureInfo.InvariantCulture)));
            return Kept();
        }
    }

    public string? SignIn(long id, string key, string name, string unit, string phone, string? member) =>
        !Key(key) || !Named(name) || !Plain(unit) || !Plain(phone) || member is not null && !DirectMessages.ValidMember(member) ? "invalid_request"
        : Change(id, s =>
        {
            // What was changed after the first one arrived is not in the list, and must not look as if it is.
            if (s.People.FirstOrDefault(p => p.Key == key) is { } sent)
                return (s, (sent.Name, sent.Unit, sent.Phone, sent.Member) == (name.Trim(), unit.Trim(), phone.Trim(), member) ? null : "sent_before");
            if (member is not null && s.People.Any(p => p.Member == member && p.OutUtc is null)) return (s, "radio_taken");
            if (s.People.Count >= MaximumPeople) return (s, "full");
            return (Log(s with { NextId = s.NextId + 1, People = [.. s.People, new(s.NextId, key, name.Trim(), unit.Trim(), phone.Trim(), member, _at)] }, "in", who: name.Trim(), detail: unit.Trim()), null);
        });

    // Gone home. Not while their team is out: then the team comes back first.
    public string? SignOut(long id, long person) => ChangePerson(id, person, (s, p) =>
        p.OutUtc is not null ? (s, null) : s.Teams.Any(t => t.Stage == Out && t.People.Contains(p.Id)) ? (s, "team_out")
            : (Log(Replace(s, p with { OutUtc = _at }), "left", who: p.Name), null));

    // They had not left after all.
    public string? SignInAgain(long id, long person) => ChangePerson(id, person, (s, p) =>
        p.OutUtc is null ? (s, null) : p.Member is not null && s.People.Any(x => x.Member == p.Member && x.OutUtc is null) ? (s, "radio_taken")
            : (Log(Replace(s, p with { OutUtc = null }), "again", who: p.Name), null));

    // team: 0 for a new one. version: of the team the page had, so nobody undoes what somebody else changed since.
    // send: they go out now. Then the clock of their calls starts.
    public string? SaveTeam(long id, long team, int version, string key, string name, long leader, IReadOnlyList<long> people, string task, bool send) =>
        !Named(name) || !Note(task) || team == 0 && !Key(key) || people.Count == 0 || people.Distinct().Count() != people.Count || !people.Contains(leader) ? "invalid_request"
        : Change(id, s =>
        {
            bool Same(Team t) => t.Name == name.Trim() && t.Leader == leader && t.Task == task.Trim() && t.People.ToHashSet().SetEquals(people);
            if (team == 0 && s.Teams.FirstOrDefault(t => t.Key == key) is { } sent) return (s, Same(sent) && send == (sent.Stage != Ready) ? null : "sent_before");
            var before = s.Teams.FirstOrDefault(t => t.Id == team);
            if (team != 0 && before is null || !people.All(p => s.People.Any(x => x.Id == p))) return (s, "not_found");
            // Sent again after a lost answer: done already.
            if (before is not null && before.Version != version) return (s, Same(before) && (!send || before.Stage == Out) ? null : "changed");
            if (s.Teams.Any(t => t.Id != team && t.Name.Equals(name.Trim(), StringComparison.OrdinalIgnoreCase))) return (s, "name_taken");
            if (before is null && s.Teams.Count >= MaximumTeams) return (s, "full");
            var next = (before ?? new Team(s.NextId, key, "", 0, [], "", Version: 0)) with { Name = name.Trim(), Leader = leader, People = people.ToArray(), Task = task.Trim() };
            next = next with { Version = next.Version + 1 };
            // Also in one that is marked back: that may be undone.
            if (before is { Stage: not Ready })
                next = next with { Joined = [.. (next.Joined ?? []).Where(j => before.People.Contains(j.Id) && people.Contains(j.Id)), .. people.Except(before.People).Select(p => new Joiner(p, _at))] };
            // Who leads now has a line of its own: that is whom to call.
            Search Lead(Search x) => before is not null && before.Leader != leader ? Log(x, "lead", next, s.People.First(p => p.Id == leader).Name) : x;
            Search Changed(Search x) => Lead(before!.Leader == leader || !Same(before with { Leader = leader }) ? Log(x, "changed", next, Crew(s, next)) : x);
            if (next.Stage != Out && !send) return (before is null ? Log(Replace(s, next), "team", next, Crew(s, next)) : Changed(Replace(s, next)), null);
            if (CanBeOut(s, next) is { } wrong) return (s, wrong);
            if (next.Stage != Out) return (Sent(Lead(s), next), null);
            return (Changed(Replace(s, next)), null);
        });

    // As it is on the server, not as the page had it.
    public string? SendOut(long id, long team) => ChangeTeam(id, team, Ready, (s, t) => CanBeOut(s, t) is { } wrong ? (s, wrong) : (Sent(s, t with { Version = t.Version + 1 }), null));

    // Somebody spoke with them.
    public string? Called(long id, long team, string note) => !Note(note) ? "invalid_request"
        : ChangeTeam(id, team, Out, (s, t) => (Log(Replace(s, t with { ContactUtc = _at, Contact = "voice" }), "voice", t, detail: note.Trim()), null));

    public string? Back(long id, long team, string note) => !Note(note) ? "invalid_request"
        : ChangeTeam(id, team, Out, (s, t) => (Log(Replace(s, t with { Stage = Returned, Version = t.Version + 1, BackUtc = _at, ContactUtc = null, Contact = "", TakenUtc = null, WasUtc = t.ContactUtc, Was = t.Contact }), "back", t, detail: note.Trim()), null));

    // Pressed for the wrong team. Their clock goes on as it was, so a missed call shows at once.
    public string? NotBack(long id, long team) => ChangeTeam(id, team, Returned, (s, t) =>
        CanBeOut(s, t) is { } wrong ? (s, wrong) : (Log(Replace(s, t with { Stage = Out, Version = t.Version + 1, BackUtc = null, ContactUtc = t.WasUtc ?? t.OutUtc, Contact = t.Was ?? "out", WasUtc = null, Was = null }), "undone", t), null));

    // alarm: the missed call shown where it was pressed. One that came since still sounds.
    public string? Taken(long id, long team, DateTimeOffset alarm) => ChangeTeam(id, team, Out, (s, t) =>
        StandingOf(s, t).AlarmUtc is not { } open || alarm > open || t.TakenUtc >= alarm ? (s, null) : (Log(Replace(s, t with { TakenUtc = alarm }), "taken", t), null));

    public string? Write(long id, string note) => !Note(note) || note.Trim().Length == 0 ? "invalid_request"
        : Change(id, s => s.Log.Count >= MaximumNotes ? (s, "full") : (Log(s, "note", detail: note.Trim()), null));

    // reason: needed while somebody is still signed in, so nobody is forgotten without a word.
    public string? End(long id, string reason) => !Note(reason) ? "invalid_request"
        : Change(id, s => reason.Trim().Length == 0 && s.People.Any(p => p.OutUtc is null) ? (s, "still_in")
            : (Log(s with { EndedUtc = _at, EndNote = reason.Trim() }, "end", detail: reason.Trim()), null));

    // Ended too early. The clocks go on as they were.
    public string? Reopen(long id)
    {
        lock (_gate)
        {
            Look();
            if (_searches.Find(s => s.Id == id) is not { } search) return "not_found";
            if (search.EndedUtc is null) return null;
            if (Running is not null) return "search_open";
            Put(Log(search with { EndedUtc = null, EndNote = "" }, "reopen"));
            return Kept();
        }
    }

    public string? Delete(long id)
    {
        lock (_gate)
        {
            if (_searches.Find(s => s.Id == id) is not { } search) return "not_found";
            if (search.EndedUtc is null) return "search_open";
            _searches.Remove(search);
            _dirty = true;
            return Save() ? null : "deleted_not_saved"; // names and phone numbers come back after a restart
        }
    }

    // ---- by radio ----

    // Every text somebody sends. True when they are signed in to the search that is running: then "Out" and "Back" are not
    // for the board of who is out. waitedSince: it may have waited in the Gateway, and was said at some time after this.
    // The words of a private text stay out of the log, which can be printed.
    public bool Text(string member, string id, string text, bool isPrivate, DateTimeOffset? waitedSince)
    {
        lock (_gate)
        {
            Look();
            if (Running is not { } s || s.People.LastOrDefault(p => p.Member == member && p.OutUtc is null) is not { } person) return false;
            // It came again after a crash. The same id with another text is a new text.
            var mark = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(member + "\n" + id + "\n" + text)))[..16];
            if (s.Log.Any(e => e.Text == mark && _at - e.AtUtc < TimeSpan.FromDays(1))) return true;
            var team = s.Teams.FirstOrDefault(t => t.Stage == Out && t.People.Contains(person.Id));
            var said = waitedSince ?? _at;
            if (team is not null && said <= _at && said > CountsFrom(team, person.Id)) s = Replace(s, team = team with { ContactUtc = said, Contact = "text" });
            if (!LogFull(s)) s = Log(s, isPrivate ? "private" : Alarms.IsCall(text) ? "asks" : "text", team, person.Name, isPrivate || Alarms.IsCall(text) ? "" : text, mark);
            Put(s);
            Save();
            return true;
        }
    }

    // ---- by the clock ----

    // A place that was heard since restarts the clock of their team: the radio works. Whether they are well it does not say,
    // so the screen shows how contact was made.
    public void Tick(IReadOnlyList<GatewayLinkHub.Person> heard)
    {
        lock (_gate)
        {
            Look();
            // Places that were known when the clock was set back have the time of the other clock, so they say nothing any
            // more: the contact they gave is in the team already. Kept in the file, for a restart.
            var places = heard.Select(h => new Place(h.Member, h.Group, h.HeardUtc)).ToHashSet();
            var old = places.Where(p => _setBack || _old.Contains(p) || p.HeardUtc > _at + TimeSpan.FromMinutes(1)).ToHashSet();
            if (!old.SetEquals(_old)) (_old, _dirty) = (old, true);
            _setBack = false;
            if (Running is { } search)
            {
                var s = search;
                foreach (var team in search.Teams.Where(t => t.Stage == Out))
                {
                    var t = team;
                    foreach (var p in s.People.Where(p => p.Member is not null && t.People.Contains(p.Id)))
                        foreach (var h in heard.Where(h => h.Member == p.Member && !old.Contains(new(h.Member, h.Group, h.HeardUtc))))
                            if (h.HeardUtc > CountsFrom(t, p.Id)) t = t with { ContactUtc = h.HeardUtc < _at ? h.HeardUtc : _at, Contact = "position" };
                    if (!ReferenceEquals(t, team)) s = Replace(s, t);
                    var every = TimeSpan.FromMinutes(s.CallMinutes);
                    var missed = t.ContactUtc!.Value + every * Math.Floor((_at - t.ContactUtc.Value) / every);
                    if (_at - t.ContactUtc >= every && !(t.MissedUtc >= missed) && s.Log.Count < MaximumNotes) s = Log(Replace(s, t = t with { MissedUtc = missed }), "missed", t);
                }
                if (!ReferenceEquals(s, search)) Put(s);
                // So that the file knows how long they were silent, when the clock is set back while the server is off.
                if (_at - _written >= TimeSpan.FromMinutes(1) && s.Teams.Any(t => t.Stage == Out)) _dirty = true;
            }
            Save();
        }
    }

    // ---- kept ----

    public bool Save()
    {
        lock (_gate)
        {
            if (!_dirty) return true;
            if (!_file.Write(stream => JsonSerializer.Serialize(stream, new Contents(FileVersion, _nextId, _callMinutes, _searches, _at, _lostTaken, _old.ToArray())))) return false;
            (_dirty, _written) = (false, _at);
            return true;
        }
    }

    // False when there was a file that could not be used; it is set aside.
    public bool Load()
    {
        lock (_gate) return _file.Read(bytes =>
        {
            if (JsonSerializer.Deserialize<Contents>(bytes) is not { Version: FileVersion, CallMinutes: >= MinimumCall and <= MaximumCall, Searches: { } saved } contents
                || !saved.All(Usable) || saved.Count(s => s.EndedUtc is null) > 1) return false;
            _searches.AddRange(saved.OrderBy(s => s.Id));
            _callMinutes = contents.CallMinutes;
            _lostTaken = contents.LostTakenUtc;
            _at = contents.SeenUtc ?? default;
            _old = [.. contents.Old ?? []];
            _nextId = Math.Max(contents.NextId, _searches.Count == 0 ? 1 : _searches[^1].Id + 1);
            return true;
        });
    }

    private static bool Usable(Search s) =>
        s is { Id: > 0, Key: not null, Activity: not null, Name: not null, CallMinutes: >= MinimumCall and <= MaximumCall, People: not null, Teams: not null, Log.Count: > 0, EndNote: not null }
        && s.People.All(p => p is { Key: not null, Name: not null, Unit: not null, Phone: not null })
        && s.Teams.All(t => t is { Key: not null, Name: not null, People: not null, Task: not null, Contact: not null, Stage: Ready or Out or Returned } && (t.Stage != Out || t.ContactUtc is not null))
        && s.Log.All(e => e is { What: not null, Team: not null, Who: not null, Detail: not null });

    // ---- inside; the caller has the lock ----

    private static bool Key(string key) => key.Length == 32 && key.All(char.IsAsciiHexDigitLower);
    private static bool Plain(string text) => text.Length <= MaximumText && !text.Any(char.IsControl);
    private static bool Named(string text) => Plain(text) && text.Trim().Length > 0;
    private static bool Note(string text) => text.Length <= MaximumNote && !text.Any(char.IsControl);

    // Everyone in it is signed in, and in no other team that is out.
    private static string? CanBeOut(Search s, Team team) =>
        !team.People.All(id => s.People.Any(p => p.Id == id && p.OutUtc is null)) ? "person_gone"
        : s.Teams.Any(t => t.Id != team.Id && t.Stage == Out && t.People.Any(team.People.Contains)) ? "person_out" : null;

    private static string Crew(Search s, Team team) =>
        string.Join(", ", team.People.OrderBy(id => id != team.Leader).Select(id => s.People.First(p => p.Id == id).Name));

    private Search Sent(Search s, Team team)
    {
        team = team with { Stage = Out, OutUtc = _at, BackUtc = null, ContactUtc = _at, Contact = "out", TakenUtc = null, WasUtc = null, Was = null, MissedUtc = null, Joined = null };
        return Log(Replace(s, team), "out", team, Crew(s, team), team.Task);
    }

    // What their radio sent counts after this: newer than the last contact, and since they are in the team.
    private static DateTimeOffset? CountsFrom(Team team, long person) =>
        team.Joined?.FirstOrDefault(j => j.Id == person)?.AtUtc is { } joined && joined > team.ContactUtc ? joined : team.ContactUtc;

    // Before anything that uses the time. When the clock was set back, the times of the teams go back with it: how long
    // a team is silent stays as it is, and a missed call stays missed.
    private void Look()
    {
        var (seen, now) = (_at, _now());
        _at = now;
        if (seen - now < TimeSpan.FromSeconds(1)) return;
        var by = seen - now;
        for (var i = 0; i < _searches.Count; i++)
            _searches[i] = _searches[i] with { Teams = _searches[i].Teams.Select(t => t with { ContactUtc = t.ContactUtc - by, TakenUtc = t.TakenUtc - by, WasUtc = t.WasUtc - by, MissedUtc = t.MissedUtc - by, Joined = t.Joined?.Select(j => j with { AtUtc = j.AtUtc - by }).ToArray() }).ToArray() };
        _written = default;
        _dirty = _setBack = true;
    }

    private Search Log(Search s, string what, Team? team = null, string who = "", string detail = "", string? text = null) =>
        s with { Log = [.. s.Log, new(_at, what, team?.Name ?? "", who, detail, text, team?.Id ?? 0)] };

    private static Search Replace(Search s, Person person) => s with { People = s.People.Select(p => p.Id == person.Id ? person : p).ToArray() };
    private static Search Replace(Search s, Team team) => s.Teams.Any(t => t.Id == team.Id)
        ? s with { Teams = s.Teams.Select(t => t.Id == team.Id ? team : t).ToArray() }
        : s with { NextId = s.NextId + 1, Teams = [.. s.Teams, team] };

    private void Put(Search search)
    {
        _searches[_searches.FindIndex(s => s.Id == search.Id)] = search;
        _dirty = true;
    }

    private string? Change(long id, Func<Search, (Search, string?)> change)
    {
        lock (_gate)
        {
            Look();
            if (_searches.Find(s => s.Id == id) is not { } search) return "not_found";
            if (search.EndedUtc is not null) return "ended";
            var (next, wrong) = change(search);
            if (wrong is not null) return wrong;
            if (!ReferenceEquals(next, search)) Put(next);
            return Kept();
        }
    }

    private string? ChangePerson(long id, long person, Func<Search, Person, (Search, string?)> change) =>
        Change(id, s => s.People.FirstOrDefault(p => p.Id == person) is { } p ? change(s, p) : (s, "not_found"));

    // stage: what the page showed. When it is not so any more, somebody else was first.
    private string? ChangeTeam(long id, long team, string stage, Func<Search, Team, (Search, string?)> change) =>
        Change(id, s => s.Teams.FirstOrDefault(t => t.Id == team) is not { } t ? (s, "not_found") : t.Stage != stage ? (s, "changed") : change(s, t));

    private string? Kept() { Save(); return null; }
}
