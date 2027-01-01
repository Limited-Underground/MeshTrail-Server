using System.Text.Json;
using TrailServer.Api.GatewayLink;

// Answers to a call for assistance, the quick messages and "Ready check".
static class UrgentChecks
{
    public static int Run()
    {
        var checks = 0;
        void Check(bool ok, string what) { checks++; if (!ok) throw new Exception("Urgent: " + what); }
        var (ana, bo, cy) = (new string('a', 64), new string('b', 64), new string('c', 64));
        var at = new DateTimeOffset(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);
        var folder = Path.Combine(Path.GetTempPath(), "trail-urgent-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        try
        {
            var file = Path.Combine(folder, "alarms.json");
            var alarms = new Alarms(file, () => at);
            var ready = new ReadyChecks(Path.Combine(folder, "ready-checks.json"), () => at);
            var direct = new DirectMessages(new SafetyChecks.NoGateway(), "", () => at);
            var secure = new TestKeys();
            var hub = new GatewayLinkHub(() => at, new GatewayCommands(), direct, alarms, keys: secure.Keys, ready: ready);
            var link = hub.Open(secure: true);
            hub.Handle(link, $$"""{"type":"hello","gateway":"West","protocol":"dev-1","boot":"0011aabb","directMessages":true,"key":"{{secure.Of("West")}}"}""", "srv");
            var next = 0;
            void Say(string who, string name, string text, string group = "42") => hub.Handle(link, JsonSerializer.Serialize(new { type = "group_text", id = "t" + ++next, group, member = who, name, text }), "srv");
            void Whisper(string who, string name, string text) => hub.Handle(link, JsonSerializer.Serialize(new { type = "direct_text", id = "d" + ++next, group = "42", member = who, name, chat = "aaaaaaaa", number = next.ToString(), missing = 0, text }), "srv");
            Alarms.Alarm Now() => alarms.List()[0];

            // ---- what members write never calms or ends a call ----
            Say(bo, "Bo", "On my way");
            Say(ana, "Ana", "Need assistance");
            Check(Now().Answers is null && alarms.OpenHelp is null, "what was written before the call is no answer to it");
            Say(ana, "Ana", "I'm OK");
            Say(bo, "Bo", "on my way!");
            Say(cy, "Cy", "On my way", "43");
            Say(cy, "Cy", "On my way home");
            Check(Now() is { ConfirmedAtUtc: null, Answers: [{ Name: "Ana", Text: "I'm OK" }, { Name: "Bo", Text: "on my way!" }] }, "shown: the caller, and who is in that group");
            Check(alarms.Help(Now()) is null && alarms is { OpenHelp: null, AnyOpen: true }, "but the call stays as it was: they may have been written before it");
            Say(bo, "Bo", "I got your message");
            Check(Now().Answers is [{ Name: "Ana" }, { Name: "Bo", Text: "I got your message" }], "the newest of each");
            Whisper(ana, "Ana", "I\u2019m OK now");
            Whisper(bo, "Bo", "On my way");
            Check(Now().Answers is [{ Name: "Bo" }, { Name: "Ana", Text: "I\u2019m OK now" }], "the caller also in private, with a phone's apostrophe; somebody else's private text is about something else");

            // ---- this server's answers ----
            var id = Now().Id;
            Check(alarms.AnswerFromHere(id, 1, "Where are you?", "g West 5") is null && alarms.Help(Now()) is null, "a question does not say that somebody comes");
            Check(alarms.AnswerFromHere(id, 1, Alarms.Taken, null) is null && alarms.OpenHelp == Alarms.Taken, "taken");
            Check(alarms.AnswerFromHere(id, 1, "Help is on the way", "g West 6") is null && alarms.Help(Now()) == "coming" && alarms.OpenHelp == "coming", "help comes, also on the open pages");
            Check(alarms.AnyOpen && Now().ConfirmedAtUtc is null, "and it stays until it is cleared");
            at = at.AddMinutes(1);
            Say(ana, "Ana", "Need assistance");
            Check(Now() is { Count: 2 } && alarms.Help(Now()) is null && alarms.OpenHelp is null, "they ask again: red again");
            Check(alarms.AnswerFromHere(id, 1, "On my way", "g West 7") == "asked_again" && alarms.Help(Now()) is null, "an answer that was on its way then is no answer to that");
            Check(alarms.AnswerFromHere(id, 2, "On my way", "g West 8") is null && alarms.Help(Now()) == "coming", "this one is");
            Check(alarms.AnswerFromHere(99, 1, "On my way", null) == "unknown" && alarms.AnswerFromHere(id, 3, "On my way", null) == "unknown", "not one that is not there");
            Whisper(bo, "Bo", "Need assistance");
            Check(alarms.OpenHelp == "coming", "the open pages do not learn of a private call");
            Say(cy, "Cy", "Need assistance");
            Check(alarms.OpenHelp is null, "one of two without an answer: nobody may think that all is taken care of");

            // ---- kept, and as older releases know it ----
            Check(alarms.Save(), "written");
            var again = new Alarms(file, () => at);
            Check(again.Load() && JsonSerializer.Serialize(again.List()) == JsonSerializer.Serialize(alarms.List()), "the same after a restart, with the answers");
            using (var json = JsonDocument.Parse(File.ReadAllText(file))) Check(json.RootElement.GetProperty("Version").GetInt32() == 1 && json.RootElement.GetProperty("Alarms").EnumerateArray().All(a => a.GetProperty("ConfirmedAtUtc").ValueKind == JsonValueKind.Null), "an older release shows them all as open");
            File.WriteAllText(file, $$"""{"Version":1,"NextId":4,"Alarms":[{"Id":3,"Activity":"general","Member":"{{ana}}","Name":"Ana","Group":"42","Gateway":"West","Private":false,"AtUtc":"2026-01-01T12:00:00+00:00","LastAtUtc":"2026-01-01T12:00:00+00:00","Count":1,"Texts":["42 t1"],"ConfirmedAtUtc":null}]}""");
            again = new Alarms(file, () => at);
            Check(again.Load() && again.AnswerFromHere(3, 1, "On my way", null) is null && again.OpenHelp == "coming", "and one from an older release can be answered");
            Check(again.Confirm(3, 1) && again.AnswerFromHere(3, 1, "On my way", null) == "cleared" && !again.AnyOpen, "sent while somebody cleared it: kept, and it stays cleared");
            for (var i = 0; i < 60; i++) alarms.AnswerFromHere(id, 2, "Where are you?", null);
            Check(Now().Answers!.Count <= 20 && alarms.List().Single(a => a.Id == id).Answers!.Count == 20, "not without end");
            Check(alarms.Help(alarms.List().Single(a => a.Id == id)) == "coming", "and the one that says somebody comes stays");

            // ---- an answer that went out as a private text counts once the board has it ----
            var gone = new HashSet<string>();
            var some = new Alarms("", () => at) { IsOut = (_, text) => gone.Contains(text) };
            some.Raise("West", "42", ana, "Ana", "1", isPrivate: false);
            Check(some.AnswerFromHere(1, 1, "Help is on the way", "d x") is null && some.Help(some.List()[0]) is null && some.OpenHelp is null, "not while it waits here");
            gone.Add("x");
            Check(some.Help(some.List()[0]) == "coming" && some.OpenHelp == "coming", "now it does");
            gone.Clear();
            Check(some.OpenHelp is null, "and no more when it failed");
            gone.Add("x");
            some.Raise("West", "42", ana, "Ana", "2", isPrivate: true);
            Check(some.List()[0] is { Count: 2, Private: false } && some.Help(some.List()[0]) is null && some.OpenHelp == "coming", "asked again in private: red here, and the open pages do not change");
            some.Raise("West", "42", ana, "Ana", "3", isPrivate: false);
            Check(some.OpenHelp is null, "asked again in the group: red there too");
            Check(some.JustSaid(some.List()[0], "On my way") is null && some.AnswerFromHere(1, 3, "On my way", null) is null && some.JustSaid(some.List()[0], "On my way") is not null
                && some.Answering(1, 3, "On my way") && !some.Answering(1, 3, "On my way") && some.Answering(1, 3, "Where are you?"), "the same from two screens at once goes out once");

            // ---- "Ready check" ----
            Say(ana, "Ana", "I'm ready");
            Check(ready.List().Count == 0, "nobody asked");
            var check = ready.Begin("42", [(ana, "Ana"), (bo, "Bo")]).Id;
            Say(ana, "Ana", "I\u2019m ready!");
            Say(bo, "Bo", "I'm ready", "43");
            Say(bo, "Bo", "I'm ready soon");
            Check(ready.List() is [{ People: [{ Name: "Ana", ReadyUtc: not null }, { Name: "Bo", ReadyUtc: null }] }], "who wrote it in that group");
            ready.Text("42", bo, "Bo", "I'm ready", at.AddMinutes(-5));
            Check(ready.List()[0].People[1] is { ReadyUtc: null, MaybeUtc: not null }, "one that may have waited since before the question is no answer, and it is said");
            at = at.AddMinutes(2);
            ready.Again(check, [(ana, "Ana"), (bo, "Bo"), (cy, "Cy")]);
            Say(bo, "Bo", "I'm ready");
            Check(ready.List() is [{ AgainUtc: not null, People: [{ ReadyUtc: not null }, { ReadyUtc: { } when }, { Name: "Cy", ReadyUtc: null }] }] && when == at, "asked again: who was ready stays so");
            Check(ready.Save() && new ReadyChecks(Path.Combine(folder, "ready-checks.json"), () => at) is var kept && kept.Load() && JsonSerializer.Serialize(kept.List()) == JsonSerializer.Serialize(ready.List()), "kept over a restart");
            var (second, before) = ready.Begin("42", [(bo, "Bo")]);
            Check(second > check && ready.List().Count == 1, "a new one takes the place of the last");
            ready.Undo(second, before);
            Check(ready.List() is [{ } back] && back.Id == check && back.People[0].ReadyUtc is not null, "the question was not sent: the last one is there again");
            at = at.AddMinutes(1);
            (second, before) = ready.Begin("42", [(bo, "Bo"), (new string('c', 64), "Cy")]);
            ready.Text("42", new string('c', 64), "Cy", "I'm ready", null);
            ready.Undo(second, before);
            Check(ready.List() is [{ } merged] && merged.Id == check && merged.People.Count == 3 && merged.People.All(p => p.ReadyUtc is not null), "an answer that came meanwhile is kept");
            Check(ready.Starting("42") && !ready.Starting("42") && ready.Starting("43"), "one start at a time in a group");
            ready.Started("42");
            Check(ready.Starting("42"), "then the next");
            ready.Begin("42", [(bo, "Bo")]);
            ready.Close(check);
            Check(ready.List().Count == 1, "an old page cannot close the new one");
            at = at.AddHours(25);
            Check(ready.Save() && ready.List().Count == 0, "forgotten after a day");

            // ---- what goes first ----
            Check(new[] { "need assistance!", "On my way", "Help is on the way.", "I got your message", "Where are you?", "I'm OK", "On my way home", "Hi" }.Select(SendOrder.Of).SequenceEqual([0, 1, 1, 1, 1, 1, 2, 2]), "a call, then the answers, then the rest");
            var turns = new Turns();
            var order = new List<string>();
            Check(turns.WaitAsync(2).IsCompleted, "nobody before it");
            var waits = new[] { ("a", 2), ("b", 1), ("c", 2), ("d", 0), ("e", 1) }.Select(w => (w.Item1, Turn: turns.WaitAsync(w.Item2))).ToList();
            for (var i = 0; i < 5; i++) { turns.Release(); var now = waits.Single(w => w.Turn.IsCompleted); order.Add(now.Item1); waits.Remove(now); }
            turns.Release();
            Check(string.Join("", order) == "dbeac" && turns.WaitAsync(2).IsCompleted, "by order, then by who came first");

            // ---- the quick messages ----
            file = Path.Combine(folder, "quick-messages.json");
            var quick = new QuickMessages(file);
            Check(quick.Load() && quick.Current is (0, null), "the usual ones until somebody changes them");
            Check(quick.Save(0, ["Dinner at six ", "I'm OK"]) is null && quick.Current is (1, ["Dinner at six", "I'm OK"]), "changed");
            Check(quick.Save(0, []) == "changed" && quick.Current.Texts!.Count == 2, "not over somebody else's change");
            Check(quick.Save(1, ["need assistance"]) == "need_is_first" && quick.Save(1, ["Hi", "hi"]) == "twice", "no second \"Need assistance\", nothing twice");
            foreach (var bad in new[] { "", " ", "a\nb", new string('x', 81), new string('\u00e9', 41) }) Check(quick.Save(1, [bad]) == "invalid_request", "not one the radio cannot send");
            var twelve = Enumerable.Range(1, 12).Select(i => "Own " + i).ToArray();
            Check(quick.Save(1, [.. twelve, "Own 13"]) == "full" && quick.Save(1, [.. QuickMessages.BuiltIn, .. twelve]) is null, "twelve own ones beside the app's");
            var loaded = new QuickMessages(file);
            Check(loaded.Load() && loaded.Current is (2, { Count: 16 }), "kept");
            File.WriteAllText(file, """{"Version":1,"Changes":3,"Texts":["Need assistance"]}""");
            Check(!new QuickMessages(file).Load() && File.Exists(file + ".unreadable"), "one that cannot be right is set aside");
        }
        finally { Directory.Delete(folder, recursive: true); }
        return checks;
    }
}
