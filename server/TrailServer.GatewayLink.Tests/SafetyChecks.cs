using System.Text.Json;
using TrailServer.Api.GatewayLink;

// What must not be missed: someone needs assistance, the radio is gone, the clock is wrong.
static class SafetyChecks
{
    public static int Run()
    {
        var checks = 0;
        void Check(bool ok, string what) { checks++; if (!ok) throw new Exception("Safety: " + what); }
        var (ana, bo) = (new string('a', 64), new string('b', 64));
        var at = new DateTimeOffset(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);
        var folder = Path.Combine(Path.GetTempPath(), "trail-safety-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        var file = Path.Combine(folder, "alarms.json");
        try
        {
            // ---- the words ----
            foreach (var yes in new[] { "Need assistance", "need assistance", " Need assistance. ", "NEED ASSISTANCE!!" }) Check(Alarms.IsCall(yes), "a call: " + yes);
            foreach (var no in new[] { null, "", "I don't need assistance", "Need assistance with dinner?", "Assistance", "Need  assistance" }) Check(!Alarms.IsCall(no), "not a call: " + no);

            // ---- from a group text to an alarm, through the hub ----
            var alarms = new Alarms(file, () => at);
            var direct = new DirectMessages(new NoGateway(), "", () => at);
            var secure = new TestKeys(); // private texts are only on the secure link
            var hub = new GatewayLinkHub(() => at, new GatewayCommands(), direct, alarms, keys: secure.Keys);
            string Join(string name, string more = "")
            {
                var link = hub.Open(secure: true);
                hub.Handle(link, $$"""{"type":"hello","gateway":"{{name}}","protocol":"dev-1","boot":"0011aabb","directMessages":true,"key":"{{secure.Of(name)}}"{{more}}}""", "srv");
                return link;
            }
            string Say(string link, string who, string name, string id, string text, string group = "42") =>
                hub.Handle(link, JsonSerializer.Serialize(new { type = "group_text", id, group, member = who, name, text }), "srv").Replies.Single();
            string Whisper(string link, string who, string name, string id, string text) =>
                hub.Handle(link, JsonSerializer.Serialize(new { type = "direct_text", id, group = "42", member = who, name, chat = "aaaaaaaa", number = "1", missing = 0, text }), "srv").Replies.Single();

            var g1 = Join("West");
            Say(g1, ana, "Ana", "t1", "On my way");
            Check(alarms.List().Count == 0 && !alarms.AnyOpen, "an ordinary text is no alarm");
            Say(g1, ana, "Ana", "t2", "Need assistance");
            var a = alarms.List().Single();
            Check(a is { Activity: Activities.First, Name: "Ana", Group: "42", Gateway: "West", Private: false, Count: 1, ConfirmedAtUtc: null } && a.AtUtc == at && alarms.AnyOpen, "an alarm, with its activity");
            Check(hub.Texts(10).Any(t => t.Text == "Need assistance"), "and still a message in the group");
            at = at.AddMinutes(1);
            Say(g1, ana, "Ana", "t2", "Need assistance");
            var g2 = Join("East");
            Say(g2, ana, "Ana", "t2", "Need assistance");
            Check(alarms.List().Single().Count == 1, "sent again, or heard by a second Gateway: once");
            Say(g1, ana, "Ana", "t3", "need assistance!");
            a = alarms.List().Single();
            Check(a.Count == 2 && a.LastAtUtc == at && a.AtUtc == at.AddMinutes(-1), "asked twice: one alarm that says so");
            Say(g1, bo, "Bo", "t2", "Need assistance");
            Check(alarms.List().Count == 2, "someone else with the same id is another alarm");

            // ---- having it ----
            Check(!alarms.Confirm(a.Id, 1), "not while they have asked again since");
            Check(!alarms.Confirm(99, 1), "nor one that is not there");
            Check(alarms.Confirm(a.Id, 2) && alarms.Confirm(a.Id, 2), "had; twice is fine");
            Check(alarms.List()[0].Name == "Bo" && alarms.List()[1].ConfirmedAtUtc == at, "the open one is first");
            Say(g1, ana, "Ana", "t3", "need assistance!");
            Check(alarms.List().Count == 2, "the same text once more does not raise it again");
            at = at.AddMinutes(5);
            Say(g1, ana, "Ana", "t4", "Need assistance");
            Check(alarms.List().Count == 3 && alarms.List()[0] is { Name: "Ana", Count: 1 }, "a new call is a new alarm");

            // ---- kept ----
            Check(alarms.Save() && alarms.Saved, "written");
            var again = new Alarms(file, () => at);
            Check(again.Load() && JsonSerializer.Serialize(again.List()) == JsonSerializer.Serialize(alarms.List()), "the same after a restart");
            again.Raise("West", "42", ana, "Ana", "t4", false);
            Check(again.List().Count == 3, "the text comes again after a crash: counted already");
            again.Confirm(again.List()[0].Id, 1);
            again.Raise("West", "42", bo, "Bo", "t9", false);
            at = at.AddDays(31);
            again.Save();
            Check(again.List() is [{ Name: "Bo", Count: 2, ConfirmedAtUtc: null }], "after 30 days only the one nobody had is left");
            File.WriteAllText(file, "{");
            var broken = new Alarms(file, () => at);
            Check(!broken.Load() && broken.List().Count == 0 && File.Exists(file + ".unreadable"), "a broken file is set aside");
            broken.Raise("West", "42", ana, "Ana", "t1", false);
            Check(broken.Save() && new Alarms(file, () => at).Load(), "and it goes on");
            Check(broken.LostUtc is not null && new Alarms(file).LostUtc is not null, "and it is told, also after another restart");
            File.SetLastWriteTimeUtc(file + ".unreadable", DateTime.UtcNow.AddDays(-8));
            Check(broken.LostUtc is null && new Alarms("").LostUtc is null, "for a week");
            // A folder of that name cannot be replaced by a file, so the file stays where it is.
            File.Delete(file + ".unreadable");
            Directory.CreateDirectory(file + ".unreadable");
            File.WriteAllText(file, "{");
            broken = new Alarms(file, () => at);
            Check(!broken.Load() && broken.LostUtc is not null, "one that cannot be set aside is told too");
            broken.Raise("West", "42", ana, "Ana", "9", false);
            Check(!broken.Save() && !broken.Saved && File.ReadAllText(file) == "{", "and not written over");
            Directory.Delete(file + ".unreadable");
            Check(broken.Save() && broken.LostUtc is not null && File.ReadAllText(file + ".unreadable") == "{" && new Alarms(file, () => at) is var after && after.Load() && after.List().Count == 1, "until it is out of the way");

            // ---- private: only for admins, and never lost ----
            alarms = new Alarms("", () => at);
            hub = new GatewayLinkHub(() => at, new GatewayCommands(), direct, alarms, keys: secure.Keys);
            g1 = Join("West");
            Check(Whisper(g1, bo, "Bo", "d1", "Need assistance").Contains("ack") && alarms.List().Single() is { Private: true, Name: "Bo" } && !alarms.AnyOpen, "a private call is an alarm the open pages do not know of");
            Check(!alarms.AskedIn(bo, new HashSet<string> { "42", "43" }), "nor does the open map mark them");
            Whisper(g1, bo, "Bo", "d1", "Need assistance");
            Check(alarms.List().Single().Count == 1, "once");
            Say(g1, bo, "Bo", "t1", "Need assistance", "43");
            Check(alarms.AnyOpen && alarms.List().Single() is { Private: false, Group: "43", Count: 2 }, "asked in a group too: now they do");
            Whisper(g1, bo, "Bo", "d2", "Need assistance");
            Check(alarms.List().Single() is { Private: false, Group: "43", Count: 3 }, "and it stays that group's");
            Check(alarms.AskedIn(bo, new HashSet<string> { "43" }) && !alarms.AskedIn(bo, new HashSet<string> { "42" }) && !alarms.AskedIn(ana, new HashSet<string> { "43" }), "the open map marks them for the group they asked in, and nobody else");
            Say(g1, bo, "Bo", "t9", "Need assistance", "44");
            Check(alarms.AskedIn(bo, new HashSet<string> { "43" }), "also after they asked in one that is kept from it");
            Check(alarms.Confirm(alarms.List()[0].Id, 4) && !alarms.AskedIn(bo, new HashSet<string> { "43" }), "until someone has it");
            var blocked = Path.Combine(folder, "blocked", "alarms.json"); // its folder is not there, so nothing can be written
            alarms = new Alarms(blocked, () => at);
            hub = new GatewayLinkHub(() => at, new GatewayCommands(), new DirectMessages(new NoGateway(), "", () => at), alarms, keys: secure.Keys);
            g1 = Join("West");
            Check(Whisper(g1, bo, "Bo", "d1", "Need assistance").Contains("not_saved") && !alarms.Saved && alarms.List().Count == 1, "not written: shown, and not acknowledged");
            Directory.CreateDirectory(Path.GetDirectoryName(blocked)!);
            Check(Whisper(g1, bo, "Bo", "d1", "Need assistance").Contains("ack") && alarms.Saved && alarms.List().Single().Count == 1, "when it comes again it is written, once");

            // The same for a group: no answer at all, because a board drops a text that gets an error. It must not count
            // as seen either, or the alarm is lost when the server stops before it is written.
            Directory.Delete(Path.GetDirectoryName(blocked)!, recursive: true);
            alarms = new Alarms(blocked, () => at);
            hub = new GatewayLinkHub(() => at, new GatewayCommands(), direct, alarms, keys: secure.Keys);
            g1 = Join("West");
            string Call() => JsonSerializer.Serialize(new { type = "group_text", id = "t1", group = "42", member = bo, name = "Bo", text = "Need assistance" });
            var (replies, open) = hub.Handle(g1, Call(), "srv");
            Check(replies.Count == 0 && open && alarms.List().Count == 1 && hub.Save() is { Texts.Count: 0, TextsSeen.Count: 0 }, "not written: shown, not answered, and not seen");
            var kept = hub.Save();
            Directory.CreateDirectory(Path.GetDirectoryName(blocked)!);
            alarms = new Alarms(blocked, () => at);
            hub = new GatewayLinkHub(() => at, new GatewayCommands(), direct, alarms, keys: secure.Keys);
            hub.Restore(kept);
            Check(hub.Handle(Join("West"), Call(), "srv").Replies.Single().Contains("ack") && alarms.List().Single().Count == 1 && hub.Texts(5).Count == 1, "after a crash it comes again: there it is");
            var written = new Alarms(blocked, () => at);
            Check(written.Load() && written.List().Count == 1, "and it was written before the answer");

            // ---- the radio ----
            hub = new GatewayLinkHub(() => at);
            at = at.AddHours(1);
            Check(hub.Radio() is { LostUtc: null, Part.Count: 0 }, "a server that never had a Gateway lost nothing");
            string Hello(string name) { var link = hub.Open(); hub.Handle(link, $$"""{"type":"hello","gateway":"{{name}}"}""", "srv"); return link; }
            void Seen(string link, string who, string name, string id) => hub.Handle(link, $$"""{"type":"position","id":"{{id}}","member":"{{who}}","name":"{{name}}","lat":1,"lon":2}""", "srv");
            (g1, g2) = (Hello("West"), Hello("East"));
            Seen(g1, ana, "Ana", "p1");
            Seen(g2, bo, "Bo", "p1");
            Check(hub.Radio() is { LostUtc: null, Part.Count: 0 }, "both there");
            hub.Close(g1);
            var gone = at;
            at = at.AddSeconds(19);
            Check(hub.Radio().Part.Count == 0, "a short break is not told");
            at = at.AddSeconds(2);
            Check(hub.Radio() is { LostUtc: null, Part: [{ Name: "West" } west] } && west.SinceUtc == gone, "one of two gone, and since when");
            Seen(g2, ana, "Ana", "p2");
            Check(hub.Radio().Part.Count == 0, "the other one hears the same people: no place is old");
            hub.Close(g2);
            gone = at;
            at = at.AddMinutes(3);
            Check(hub.Radio() is { SinceStart: false, LostUtc: { } lost } && lost == gone, "no radio, since the last one went");
            g1 = Hello("West");
            Check(hub.Radio().LostUtc is null, "back");
            var ofAna = hub.People().Single(p => p.Name == "Ana") with { Gateway = "West" };
            Check(!hub.Hears("West") && !hub.Hears("East") && !hub.Hears("North") && !hub.Hears(ofAna), "nobody can say yet that someone was not heard");
            hub.KeepGroups("West", [new("42", "active", "Home", "optional", true, 1, 1, [new(bo, "Bo", "member", true, null)])], at);
            at = at.AddMinutes(11);
            Check(hub.Hears("West") && hub.Hears(ofAna) && !hub.Hears(ofAna with { Gateway = "East" }), "ten minutes later the one that is back can");
            Check(hub.Hears(ofAna with { Member = bo, Gateway = "East" }), "someone in its group too, whoever sent their place");
            Check(!hub.Hears(ofAna with { Member = bo, Gateway = "East" }, new HashSet<string>()) && hub.Hears(ofAna with { Member = bo, Gateway = "East" }, new HashSet<string> { "42" }), "but not through a group the open pages may not know of");
            at = at.AddDays(-1);
            Check(hub.Hears("West"), "also when the clock was set back since");
            at = at.AddDays(1).AddMinutes(-11);
            Check(hub.GatewaysSeen().Single(g => g.Name == "West").BackUtc == at && hub.GatewaysSeen().Single(g => g.Name == "East").BackUtc is null, "it was gone for a while, so it needs time to hear everyone");
            var back = at;
            hub.Close(g1);
            at = at.AddSeconds(30);
            g1 = Hello("West");
            Check(hub.GatewaysSeen().Single(g => g.Name == "West").BackUtc == back, "a short break does not start that again");
            at = at.AddHours(25);
            Check(hub.Radio().Part.Count == 0, "places of more than a day ago are not worth a bar");
            kept = hub.Save();
            var up = TimeSpan.Zero;
            hub = new GatewayLinkHub(() => at, running: () => up);
            hub.Restore(kept);
            Check(hub.Radio().LostUtc is null, "after a start a Gateway gets a minute");
            var started = at;
            (at, up) = (at.AddSeconds(61), TimeSpan.FromSeconds(61));
            Check(hub.Radio() is { SinceStart: true, LostUtc: { } none } && none == started, "then: none since the start");
            at = at.AddDays(-1);
            Check(hub.Radio() is { SinceStart: true, LostUtc: { } setBack } && setBack == started.AddDays(-1), "also when the clock was set back since the start");
            at = at.AddDays(1);
            Hello("West");
            Check(!hub.Hears("West"), "nobody knows how long the server was off, so it needs time too");
            hub.Close(g1);
            at = at.AddHours(-3);
            Check(hub.Radio().LostUtc is null, "connected, whatever the clock does");

            // ---- the clock ----
            var ran = TimeSpan.Zero;
            void Pass(double seconds, double off = 0) { ran += TimeSpan.FromSeconds(seconds); at = at.AddSeconds(seconds + off); }
            var clock = new ClockCheck("", () => at, () => ran);
            for (var i = 0; i < 100; i++) { Pass(2, 1); clock.Tick(); }
            Check(clock.Jumped is null && clock.Behind is null, "small corrections are normal");
            Pass(2, 7200);
            clock.Tick();
            Check(clock.Jumped is { Seconds: 7200 } ahead && ahead.AtUtc == at, "ahead by two hours");
            Pass(2, -300);
            clock.Tick();
            Pass(2);
            clock.Tick();
            Check(clock.Jumped is { Seconds: -300 }, "back by five minutes");
            Pass(25 * 3600);
            clock.Tick();
            Check(clock.Jumped is null, "told for a day");
            File.SetLastWriteTimeUtc(file, at.UtcDateTime.AddHours(2));
            foreach (var other in Directory.GetFiles(folder)) if (other != file) File.SetLastWriteTimeUtc(other, at.UtcDateTime.AddDays(-1));
            clock = new ClockCheck(folder, () => at, () => ran);
            Check(clock.Behind is { } newest && Math.Abs((newest - at).TotalHours - 2) < 0.01, "behind something it saved");
            Pass(2 * 3600);
            Check(clock.Behind is null, "until it has caught up");
            Check(new ClockCheck(Path.Combine(folder, "none"), () => at, () => ran).Behind is null, "no folder yet");
        }
        finally { Directory.Delete(folder, recursive: true); }
        return checks;
    }

    internal sealed class NoGateway : IDirectGateway
    {
        public IReadOnlyList<DirectPlace> Places() => [];
        public bool IsRead(string gateway) => false;
        public Task<(string?, string?, string?, long)> StatusAsync(string gateway, string group, string member, int order) => Task.FromResult<(string?, string?, string?, long)>(("offline", null, null, 0));
        public Task<(string?, string?)> SendAsync(string gateway, string group, string member, string chat, string text) => Task.FromResult<(string?, string?)>(("offline", null));
        public Task<(string?, string?, string?)> DeliveryAsync(string gateway, string group, string member, string chat, string number) => Task.FromResult<(string?, string?, string?)>(("offline", null, null));
    }
}
