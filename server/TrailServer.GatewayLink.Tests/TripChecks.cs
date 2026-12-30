using System.Text.Json;
using TrailServer.Api.GatewayLink;

// The board of who is out: nobody is forgotten, and late is late also when nobody looks.
static class TripChecks
{
    public static int Run()
    {
        var checks = 0;
        void Check(bool ok, string what) { checks++; if (!ok) throw new Exception("Trips: " + what); }
        var (ana, bo) = (new string('a', 64), new string('b', 64));
        var at = new DateTimeOffset(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);
        var keys = 0;
        string Key() => (++keys).ToString("x32");
        var folder = Path.Combine(Path.GetTempPath(), "trail-trips-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        var file = Path.Combine(folder, "trips.json");
        try
        {
            var trips = new Trips(file, () => at);
            Trips.Trip Last() => trips.List()[^1];
            Trips.Standing Now() => trips.StandingOf(Last());
            void Tick(double minutes = 0) { at = at.AddMinutes(minutes); trips.Tick([], null); }

            // ---- out, due, late, back ----
            var key = Key();
            Check(trips.Out(key, [], "The Millers", "Creek loop", at.AddHours(2), 0) is null && trips.Out(key, [], "The Millers", "Creek loop", at.AddHours(2), 0) is null && trips.List().Count == 1, "someone without a radio; pressed twice is once");
            Check(Last() is { Activity: Activities.First, Others: "The Millers", Where: "Creek loop", BackUtc: null } && Now() is { Stage: "out", Why: "return", AlarmUtc: null }, "out, with its activity");
            Tick(119.9);
            Check(Now().Stage == "out", "not yet");
            Tick(0.1);
            Check(Now() is { Stage: "due", AlarmUtc: null }, "due at the time");
            Tick(14.9);
            Check(Now().Stage == "due", "15 minutes of grace");
            Tick(0.1);
            var late = Now().AlarmUtc;
            Check(Now().Stage == "late" && late == at, "then late");
            Tick(5);
            Tick();
            Check(string.Join(",", Last().Log.Select(e => e.What)) == "out,due,late", "each is in the record once");
            Check(trips.Taken(Last().Id, at.AddDays(1)) is null && Now().AlarmUtc is not null, "nobody has a time that has not come");
            Check(trips.Taken(Last().Id, late!.Value) is null && Now() is { Stage: "late", AlarmUtc: null }, "somebody has it: still late, no alarm");
            Check(trips.BackBy(Last().Id, at) == "invalid_time" && trips.BackBy(Last().Id, at.AddMinutes(30)) is null && Now().Stage == "out", "more time");
            Tick(45);
            Check(Now() is { Stage: "late", AlarmUtc: not null }, "late again is an alarm again");
            Check(trips.Back(Last().Id) is null && Now().Stage == "back" && trips.Back(Last().Id) is null && Last().Log.Count(e => e.What == "back") == 1, "back, once");
            Check(trips.Heard(Last().Id) == "not_found" && trips.BackBy(Last().Id, null) == "not_found" && trips.Back(99) == "not_found", "nothing more for a closed one");
            Check(trips.Undo(Last().Id) is null && Now().Stage == "late", "not back after all: as before");
            Check(trips.BackBy(Last().Id, null) is null && Now() is { Stage: "out", NextUtc: null }, "no time to be back");
            trips.Back(Last().Id);

            // ---- checking in, beside the time to be back ----
            Check(trips.Out(Key(), [new(ana, "Ana")], "", "", at.AddHours(6), 120) is null && Now() is { Stage: "out", Why: "checkin" }, "the check-in is next");
            Check(trips.Out(Key(), [new(ana, "Ana")], "", "", null, 0) == "already_out", "out once");
            Tick(136);
            Check(Now() is { Stage: "late", Why: "checkin", AlarmUtc: not null }, "a missed check-in");
            var (missed, confirmed) = (Now().AlarmUtc, Last().ConfirmedUtc);
            trips.Back(Last().Id);
            Tick(3);
            Check(trips.Undo(Last().Id) is null && Now().AlarmUtc == missed && Last().ConfirmedUtc == confirmed && Last().Confirmed == "out", "marked back by mistake: the alarm is there again");
            at = at.AddHours(6);
            trips.Heard(Last().Id);
            at = at.AddHours(-6);
            Tick();
            Check(Last().ConfirmedUtc == at, "a clock that was ahead does not keep a check-in quiet");
            trips.Undo(Last().Id);
            Tick(136);
            trips.Taken(Last().Id, Now().AlarmUtc!.Value);
            Tick(4 * 60);
            Check(Now() is { Stage: "late", Why: "return", AlarmUtc: not null }, "and late for the return is an alarm of its own");
            trips.BackBy(Last().Id, at.AddHours(3));
            Check(trips.Heard(Last().Id) is null && Last() is { Confirmed: "screen" } && Now() is { Stage: "out", Why: "checkin" }, "heard from: the check-in starts again");
            trips.Back(Last().Id);

            // ---- sent again after a lost answer, but changed ----
            var twice = Key();
            var until = at.AddHours(2);
            trips.Out(twice, [new(ana, "Ana")], "", "Ridge", until, 0);
            Check(trips.Out(twice, [new(ana, "Ana")], "", "Ridge", until, 0) is null, "the same again");
            Check(trips.Out(twice, [new(ana, "Ana"), new(bo, "Bo")], "", "Ridge", until, 0) == "sent_before" && trips.Out(twice, [new(ana, "Ana")], "", "Ridge", at.AddHours(1), 0) == "sent_before" && Last().Members.Count == 1, "changed: refused, not dropped");
            trips.Back(Last().Id);

            // ---- by text, through the hub ----
            foreach (var yes in new[] { "Out", " out. ", "OUT!" }) Check(Trips.IsOut(yes), yes);
            foreach (var no in new[] { null, "", "Out of milk", "I'm out", "Back" }) Check(!Trips.IsOut(no), "not out: " + no);
            Check(Trips.IsBack("back") && !Trips.IsBack("Back soon") && !Trips.IsBack("On my way back"), "back");
            var alarms = new Alarms("", () => at);
            var direct = new DirectMessages(new SafetyChecks.NoGateway(), "", () => at);
            var secure = new TestKeys();
            GatewayLinkHub Hub() => new(() => at, new GatewayCommands(), direct, alarms, trips: trips, keys: secure.Keys);
            var hub = Hub();
            string Join()
            {
                var link = hub.Open(secure: true);
                hub.Handle(link, $$"""{"type":"hello","gateway":"West","protocol":"dev-1","boot":"0011aabb","directMessages":true,"key":"{{secure.Of("West")}}"}""", "srv");
                return link;
            }
            var g = Join();
            var said = 0;
            IReadOnlyList<string> Say(string who, string name, string text, string? id = null) =>
                hub.Handle(g, JsonSerializer.Serialize(new { type = "group_text", id = id ?? "t" + ++said, group = "42", member = who, name, text }), "srv").Replies;
            var before = trips.List().Count;
            Say(bo, "Bo", "Back");
            Say(bo, "Bo", "Hello");
            Check(trips.List().Count == before, "someone who is not out");
            Say(bo, "Bo", "Out");
            Check(Last() is { Members: [{ Name: "Bo" }], Where: "" } && Last().BackByUtc == at.AddHours(4) && hub.Texts(5)[0].Text == "Out", "out by text, with the usual time, and still a message");
            Tick(10);
            Say(bo, "Bo", "Out!");
            Check(trips.List().Count == before + 1 && Last().ConfirmedUtc == at && Last().BackByUtc == at.AddMinutes(230), "again: heard from, with the same time");
            Tick(10);
            Say(bo, "Bo", "Nice view");
            Say(bo, "Bo", "Very nice");
            Check(Last() is { Confirmed: "text" } t1 && t1.ConfirmedUtc == at && t1.Log.Count(e => e.What == "heard") == 2, "any text says they were there; many are one line");
            var heard = Last().ConfirmedUtc;
            Tick(1);
            Say(bo, "Bo", "Need assistance");
            Check(Last().ConfirmedUtc == heard && alarms.AnyOpen, "a call for assistance is not a sign that all is well");
            Say(bo, "Bo", "Back.", "same");
            Check(Now().Stage == "back" && Last().Confirmed == "text", "back by text");
            Say(bo, "Bo", "Out", "o2");
            Check(trips.Undo(trips.List()[^2].Id) == "already_out", "not reopened while they are out again");
            hub.Handle(g, JsonSerializer.Serialize(new { type = "direct_text", id = "d1", group = "42", member = bo, name = "Bo", chat = "aaaaaaaa", number = "1", missing = 0, text = "Back" }), "srv");
            Check(Now().Stage == "back", "also in a private message");

            // The server stopped after it was written, before the text counted as received: it comes again.
            hub = Hub();
            g = Join();
            Say(bo, "Bo", "Out", "o2");
            Check(Now().Stage == "back" && trips.List().Count(t => t.BackUtc is null) == 0, "the same text again changes nothing");

            // ---- a text that waited in the Gateway while the link was away ----
            Tick(24 * 60 + 1);
            trips.Out(Key(), [new(bo, "Bo")], "", "First", at.AddHours(8), 120);
            Tick(1);
            hub.Handle(g, """{"type":"ping"}""", "srv");
            hub.Close(g);
            var away = at;
            Tick(60);
            g = Join();
            hub.Close(g);
            Tick(0.1);
            g = Join();
            Say(bo, "Bo", "Nice view");
            Check(Last().ConfirmedUtc == away, "heard from: not later than it can have been, also when the link dropped again at once");
            Tick(1);
            Say(bo, "Bo", "Nice view");
            Check(Last().ConfirmedUtc == at, "a minute later nothing waits any more");

            // ---- a "Back" that may be about an earlier time out ----
            trips.Back(Last().Id);
            trips.Out(Key(), [new(bo, "Bo")], "", "Second", at.AddHours(4), 0);
            Tick(30);
            Say(bo, "Bo", "Back");
            Check(Now().Stage == "out" && Last().Hint == "old " + bo && Last().Confirmed == "out", "somebody here closed the one before: asked, not closed");
            trips.Back(Last().Id);
            Tick(24 * 60 + 1);
            Say(bo, "Bo", "Out");
            Say(bo, "Bo", "Back");
            Check(Now().Stage == "back", "a day later it can only be about this one");
            Say(bo, "Bo", "Out");
            Say(bo, "Bo", "Back");
            Check(Now().Stage == "back", "and the one before was closed by its own Back");

            trips.Out(Key(), [new(bo, "Bo")], "", "Third", at.AddHours(4), 0);
            Say(bo, "Bo", "Back");
            Check(Now().Stage == "out" && Last().Hint == "old " + bo, "a second Back, after they were signed out here: asked");
            trips.Back(Last().Id);
            Tick(24 * 60 + 1);
            hub.Handle(g, """{"type":"ping"}""", "srv");
            hub.Close(g);
            Tick(60);
            trips.Out(Key(), [new(bo, "Bo")], "", "Fourth", at.AddHours(4), 0);
            Tick(30);
            g = Join();
            Say(bo, "Bo", "Out");
            Say(bo, "Bo", "Back");
            Check(Now().Stage == "out" && Last().Hint == "old " + bo, "both waited since before they were signed out here: asked, also without another line");
            trips.Back(Last().Id);

            // ---- out again, and the line of yesterday was never closed ----
            foreach (var friends in new[] { "", "2 friends" })
            {
                Tick(24 * 60 + 1);
                trips.Out(Key(), [new(bo, "Bo")], friends, "", at.AddHours(4), 0);
                Tick(4 * 60 + 15);
                trips.Taken(Last().Id, Now().AlarmUtc!.Value);
                Tick(18 * 60);
                Check(Now() is { Stage: "late", AlarmUtc: null }, "somebody had it");
                Say(bo, "Bo", "Out");
                Check(Now() is { Stage: "late", AlarmUtc: not null } && Last().Hint == "out " + bo, "it sounds again, and asks");
                trips.BackBy(Last().Id, at.AddHours(2));
                Check(Now().Stage == "out" && Last().Hint is null, "with a new time that is settled");
                trips.Back(Last().Id);
            }
            Tick(24 * 60 + 1);
            var count = trips.List().Count;
            Say(bo, "Bo", "Out", "again");
            Say(bo, "Bo", "Back", "again");
            Check(trips.List().Count == count + 1 && Now().Stage == "back", "an id used again with other words is another text");
            at = at.AddDays(2);
            Say(bo, "Bo", "Out");
            at = at.AddDays(-2);
            Tick();
            Check(Last().OutUtc == at && Last().BackByUtc == at.AddHours(4), "signed out by text while the clock was ahead: the usual time from now");
            trips.Back(Last().Id);

            // ---- several people, one radio ----
            trips.Out(Key(), [new(ana, "Ana")], "2 friends", "Ridge", at.AddHours(1), 0);
            Say(ana, "Ana", "Back");
            Check(Now().Stage == "out" && Last().Hint == "text " + ana, "one of several says so: asked, not closed");
            Check(trips.NotBack(Last().Id) is null && Last().Hint is null, "not yet");

            // ---- a radio that comes near again ----
            var home = (Lat: 10.0, Lon: 20.0);
            trips.Tick([new(bo, "Bo", 10.0001, 20, at, at, null, "West", at, true, false)], home);
            IReadOnlyList<GatewayLinkHub.Person> At(double lat) => [new(ana, "Ana", lat, 20, at, at, null, "West", at, true, false)];
            at = at.AddMinutes(1);
            trips.Tick(At(10.0001), home);
            Check(Last() is { Hint: null, Away: null }, "never away: it says nothing");
            at = at.AddMinutes(1);
            trips.Tick(At(10.01), home);
            trips.Tick(At(10.0001), null);
            Check(Last() is { Hint: null, Away.Count: 1 }, "away; without the server's place nothing is guessed");
            at = at.AddMinutes(1);
            trips.Tick(At(10.0001), home);
            Check(Last().Hint == "near " + ana && Now().Stage == "out", "near again: asked, not closed");
            trips.NotBack(Last().Id);
            trips.Tick(At(10.0001), home);
            Check(Last().Hint is null, "and not asked again until it was away again");

            trips.Back(Last().Id);
            trips.Out(Key(), [new(ana, "Ana"), new(bo, "Bo")], "2 friends", "Ridge", at.AddHours(1), 0);
            at = at.AddMinutes(1);
            trips.Tick([.. At(10.01), .. At(10.0001).Select(p => p with { Member = bo, Name = "Bo" })], home);
            trips.Tick([.. At(10.01), .. At(10.0001).Select(p => p with { Member = bo, Name = "Bo" })], home);
            Check(Last() is { Hint: null, Away: [var gone] } && gone == ana, "a radio that stayed here says nothing about the one that went");

            // ---- what it takes ----
            foreach (var (members, others, where, by, every) in new (Trips.Who[], string, string, DateTimeOffset?, int)[] {
                ([], " ", "", null, 0), ([new("x", "Ana")], "", "", null, 0), ([new(bo, "")], "", "", null, 0), ([new(bo, "Bo"), new(bo, "Bo")], "", "", null, 0),
                ([], "A\nB", "", null, 0), ([], "A", new string('w', 81), null, 0), ([], "A", "", null, 5) })
                Check(trips.Out(Key(), members, others, where, by, every) == "invalid_request", "refused: " + others + where);
            Check(trips.Out("short", [], "A", "", null, 0) == "invalid_request" && trips.Out(Key(), [], "A", "", at.AddMinutes(-1), 0) == "invalid_time", "refused: key, time");
            Check(trips.SetUp(new(60, [" Call. ", "", "Look."])) is null && trips.Current is { UsualMinutes: 60, Steps: ["Call.", "Look."] }, "own steps");
            Check(trips.SetUp(new(5, [])) == "invalid_request" && trips.SetUp(new(60, Enumerable.Repeat("x", 9).ToArray())) == "invalid_request" && trips.SetUp(new(60, [new string('x', 161)])) == "invalid_request", "within limits");

            // ---- kept ----
            Check(trips.Save() && trips.Saved, "written");
            var again = new Trips(file, () => at);
            Check(again.Load() && JsonSerializer.Serialize(again.List()) == JsonSerializer.Serialize(trips.List()) && again.Current.UsualMinutes == 60, "the same after a restart");
            at = at.AddDays(31);
            again.Tick([], null);
            Check(again.List() is [{ Others: "2 friends", BackUtc: null }] && again.StandingOf(again.List()[0]) is { Stage: "late", AlarmUtc: not null }, "after 30 days only the one still out is left, and late although the server was off");
            Check(again.Out(Key(), [], "New", "", null, 0) is null && again.List()[^1].Id > trips.List()[^1].Id, "numbers are not used twice");
            File.WriteAllText(file, """{"Version":1,"NextId":5,"Setup":{"UsualMinutes":60,"Steps":[]},"Trips":[{"Id":1}]}""");
            var broken = new Trips(file, () => at);
            Check(!broken.Load() && broken.List().Count == 0 && broken.LostUtc is not null && File.Exists(file + ".unreadable"), "a damaged file is set aside, and told");

            // "Out" must not be lost: no answer to the text until it is written, so the board sends it again.
            var blocked = Path.Combine(folder, "blocked", "trips.json"); // its folder is not there
            trips = new Trips(blocked, () => at);
            hub = Hub();
            g = Join();
            Check(Say(bo, "Bo", "Out", "x1").Count == 0 && trips.List().Count == 1 && !trips.Saved && hub.Texts(5).Count == 0, "not written: on the board, and not acknowledged");
            Directory.CreateDirectory(Path.GetDirectoryName(blocked)!);
            Check(Say(bo, "Bo", "Out", "x1").Single().Contains("ack") && trips.List().Count == 1 && trips.Saved, "when it comes again it is written, once");
        }
        finally { Directory.Delete(folder, recursive: true); }
        return checks;
    }
}
