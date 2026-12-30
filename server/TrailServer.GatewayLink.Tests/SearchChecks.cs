using TrailServer.Api.GatewayLink;

// Search and rescue: a team that is silent too long is an alarm, and nobody is forgotten when a search ends.
static class SearchChecks
{
    public static int Run()
    {
        var checks = 0;
        void Check(bool ok, string what) { checks++; if (!ok) throw new Exception("Search: " + what); }
        var (ana, bo) = (new string('a', 64), new string('b', 64));
        var at = new DateTimeOffset(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);
        var keys = 0;
        string Key() => (++keys).ToString("x32");
        var folder = Path.Combine(Path.GetTempPath(), "trail-search-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        var file = Path.Combine(folder, "searches.json");
        try
        {
            var searches = new Searches(file, () => at);
            var trips = new Trips("", () => at, searches);
            var heard = new List<GatewayLinkHub.Person>();
            void Tick(double minutes = 0) { at = at.AddMinutes(minutes); trips.Tick(heard, null); searches.Tick(heard); }
            void Heard(string member, DateTimeOffset when) { heard.RemoveAll(p => p.Member == member); heard.Add(new(member, "x", 10, 20, when, when, null, "g", when, true, true)); }
            Searches.Search Now() => searches.List()[^1];
            Searches.Team Team(string name) => Now().Teams.Single(t => t.Name == name);
            Searches.Standing Call(string name) => searches.StandingOf(Now(), Team(name));
            long Who(string name) => Now().People.Last(p => p.Name == name).Id;
            string? SignIn(string name, string? member = null) => searches.SignIn(Now().Id, Key(), name, "Valley SAR", "555-0100", member);
            string? Save(string name, string[] people, bool send = true, long team = 0) => searches.SaveTeam(Now().Id, team, Now().Teams.FirstOrDefault(t => t.Id == team)?.Version ?? 0, Key(), name, Who(people[0]), people.Select(Who).ToArray(), "North ridge", send);

            // ---- start and sign in ----
            Check(searches.Load() && searches.Running is null && searches.CallMinutes == 30, "nothing at first; calls every 30 minutes");
            Check(searches.Start("x", "A") == "invalid_request" && searches.Start(Key(), " ") == "invalid_request", "a real name");
            var key = Key();
            Check(searches.Start(key, " Miller hiker ") is null && searches.Start(key, "Miller hiker") is null && searches.List().Count == 1 && Now() is { Name: "Miller hiker", Activity: "search-1" }, "started once, an activity of its own");
            Check(searches.Start(Key(), "Another") == "search_open", "one at a time");
            Check(SignIn("Ana", ana) is null && SignIn("Bo", bo) is null && SignIn("Cy") is null && SignIn("Dee") is null, "with and without a radio");
            Check(SignIn("Ana again", ana) == "radio_taken" && searches.SignIn(Now().Id, Key(), "E", "", "", "zz") == "invalid_request" && searches.SignIn(99, Key(), "E", "", "", null) == "not_found", "a radio is with one person");
            var twice = Key();
            searches.SignIn(Now().Id, twice, "Eve", "", "", null); searches.SignIn(Now().Id, twice, "Eve", "", "", null);
            Check(Now().People.Count(p => p.Name == "Eve") == 1, "sent twice, signed in once");

            // ---- teams ----
            Check(Save("Team 1", ["Ana", "Cy"], send: false) is null && Team("Team 1").Stage == "ready" && Call("Team 1").Call == "", "made, and not out yet");
            Check(Save("team 1", ["Bo"]) == "name_taken" && searches.SaveTeam(1, 0, 0, Key(), "X", 1, [2], "", true) == "invalid_request" && searches.SaveTeam(1, 0, 0, Key(), "X", 99, [99], "", false) == "not_found", "a name of its own, a leader who is in it, people there are");
            Check(Save("Team 1", ["Ana", "Cy"], team: Team("Team 1").Id) is null && Team("Team 1") is { Stage: "out", Contact: "out" }, "sent out");
            Check(Save("Team 2", ["Cy", "Bo"]) == "person_out" && Save("Team 2", ["Bo", "Dee"]) is null, "nobody is in two teams that are out");
            Check(searches.SignOut(1, Who("Cy")) == "team_out", "nobody goes home while their team is out");

            // ---- the clock ----
            Tick(24);
            Check(Call("Team 1").Call == "ok", "24 minutes");
            Tick(1);
            Check(Call("Team 1") is { Call: "due", AlarmUtc: null }, "due 5 minutes before");
            Check(searches.Called(1, Team("Team 2").Id, "all fine") is null && Team("Team 2").Contact == "voice" && Now().Log[^1] is { What: "voice", Detail: "all fine", Team: "Team 2" }, "a call by voice");
            Tick(5);
            Check(Call("Team 1") is { Call: "missed", AlarmUtc: not null } && Call("Team 2").Call == "ok" && Now().Log.Count(e => e.What == "missed") == 1, "missed at 30");
            Tick(1); Tick(1);
            Check(Now().Log.Count(e => e.What == "missed") == 1, "written once");
            var alarm = Call("Team 1").AlarmUtc!.Value;
            Check(searches.Taken(1, Team("Team 1").Id, alarm.AddMinutes(1)) is null && Call("Team 1").AlarmUtc is not null, "not for one that is not there yet");
            Check(searches.Taken(1, Team("Team 1").Id, alarm) is null && Call("Team 1") is { Call: "missed", AlarmUtc: null }, "somebody has it: quiet, still red");
            Tick(28);
            Check(Call("Team 1").AlarmUtc == alarm.AddMinutes(30), "still silent: it sounds again");
            Check(searches.Called(1, Team("Team 1").Id, "") is null && Call("Team 1").Call == "ok", "and is over with a contact");

            // ---- by radio ----
            Tick(20);
            Heard(ana, at.AddMinutes(-3)); Tick();
            Check(Team("Team 1") is { Contact: "position" } && Team("Team 1").ContactUtc == at.AddMinutes(-3), "a place counts from when it was heard");
            Heard(ana, at.AddMinutes(60)); Tick();
            Check(Team("Team 1").ContactUtc == at.AddMinutes(-3), "not one from a clock that is wrong");
            heard.Clear();
            Tick(10); trips.Text(ana, "Ana", "g 1", "At the creek");
            Check(Team("Team 1") is { Contact: "text" } && Now().Log[^1] is { What: "text", Who: "Ana", Team: "Team 1", Detail: "At the creek" }, "a text");
            var lines = Now().Log.Count;
            trips.Text(ana, "Ana", "g 1", "At the creek");
            Check(Now().Log.Count == lines, "the same one again counts once");
            var last = Team("Team 1").ContactUtc;
            trips.Text(ana, "Ana", "g 2", "Old news", waitedSince: at.AddMinutes(-15));
            Check(Team("Team 1").ContactUtc == last && Now().Log.Count == lines + 1, "one that waited does not say that they are heard now");
            trips.Text(ana, "Ana", Trips.Private + "g 3", "My knee hurts");
            Check(Now().Log[^1] is { What: "private", Detail: "" }, "the words of a private text stay out of the log");
            trips.Text(ana, "Ana", "g 4", "Need assistance");
            Check(Now().Log[^1].What == "asks", "a call for assistance is in the log");
            trips.Text(ana, "Ana", "g 5", "Out"); trips.Text(bo, "Bo", "g 5", "Back");
            Check(trips.List().Count == 0 && Team("Team 2").Stage == "out", "Out and Back do not touch the board, and nobody comes back by a word");
            trips.Text(new string('c', 64), "Neighbor", "g 6", "Out");
            Check(trips.List().Count == 1 && Now().Log.All(e => e.Who != "Neighbor"), "who is not signed in is on the board as always");

            // ---- back, and not back after all ----
            var before = Team("Team 2").ContactUtc;
            Check(searches.Back(1, Team("Team 2").Id, "Creek to road. Look again at the gully.") is null && Team("Team 2").Stage == "back" && Call("Team 2").Call == "", "back, with what they covered");
            Check(searches.Called(1, Team("Team 2").Id, "") == "changed" && searches.Back(1, Team("Team 2").Id, "") == "changed", "a page that is behind is told");
            Tick(40);
            Check(searches.NotBack(1, Team("Team 2").Id) is null && Team("Team 2").ContactUtc == before && Call("Team 2").AlarmUtc is not null, "not back: their clock went on, so the missed call shows at once");
            searches.Back(1, Team("Team 2").Id, "");
            Check(Save("Team 3", ["Bo"]) is null && searches.NotBack(1, Team("Team 2").Id) == "person_out", "not while one of them is out with another team");
            searches.Back(1, Team("Team 3").Id, "");
            Check(searches.SignOut(1, Who("Dee")) is null && Save("Team 2", ["Bo", "Dee"], team: Team("Team 2").Id) == "person_gone" && searches.SignInAgain(1, Who("Dee")) is null && Save("Team 2", ["Bo", "Dee"], team: Team("Team 2").Id) is null, "who went home is not sent out");
            Check(Team("Team 2") is { Stage: "out", BackUtc: null, Was: null } && Call("Team 2").Call == "ok", "out again: a new clock");

            // ---- the clock of the server was ahead ----
            at = at.AddHours(9); searches.Called(1, Team("Team 1").Id, ""); searches.Called(1, Team("Team 2").Id, ""); at = at.AddHours(-9); Tick(); Tick(30);
            Check(Call("Team 1").AlarmUtc is not null, "right again: a missed call is not quiet for hours");
            Check(searches.SetUp(45) is null && Now().CallMinutes == 45 && Call("Team 1").Call == "ok" && searches.SetUp(5) == "invalid_request" && searches.SetUp(90) == "invalid_request", "every 15 to 60 minutes");

            // ---- the end ----
            Check(searches.End(1, "") == "still_in" && Now().EndedUtc is null, "people are still signed in");
            Check(searches.Write(1, " ") == "invalid_request" && searches.Write(1, "Weather is turning") is null && Now().Log[^1].Detail == "Weather is turning", "a line of one's own");
            var kept = new Searches(file, () => at);
            Check(kept.Load() && kept.CallMinutes == 45 && kept.Running is { Name: "Miller hiker", People.Count: 5, Teams.Count: 3 } && kept.Running.Log.SequenceEqual(Now().Log), "the same after a restart");
            Check(searches.End(1, "Team 1 stays overnight with the sheriff") is null && Now().EndNote.Length > 0 && Call("Team 1").Call == "" && searches.Running is null, "ended with a reason: quiet");
            Check(SignIn("Late") == "ended" && !searches.Text(ana, "g 9", "Hello", false, null), "nothing more is written in it");
            Check(searches.Reopen(1) is null && Tock(60) && Call("Team 1").Call == "missed", "opened again: the clocks went on");
            Check(searches.Delete(1) == "search_open", "a running one is not deleted");
            foreach (var team in new[] { "Team 1", "Team 2" }) searches.Back(1, Team(team).Id, "");
            foreach (var person in Now().People) searches.SignOut(1, person.Id);
            Check(searches.End(1, "") is null, "everyone is home: no reason needed");
            Check(searches.Start(Key(), "Second") is null && searches.Reopen(1) == "search_open" && Now() is { Id: 2, CallMinutes: 45, People.Count: 0 }, "the next one starts empty");
            at = at.AddDays(400); Tick();
            Check(searches.List().Count == 2, "nothing is deleted by itself");
            Check(searches.Delete(1) is null && searches.Find(1) is null && !File.ReadAllText(file).Contains("Miller"), "deleted is gone from the file");

            Review();
            searches.Start(Key(), "Last");

            // ---- files ----
            Directory.Delete(folder, recursive: true); File.WriteAllText(folder, "");
            Check(SignIn("Ana", ana) is null && Now().People.Count == 1 && !searches.Saved, "on a full disk it still counts, and the screen warns");
            File.Delete(folder); Directory.CreateDirectory(folder);
            Check(searches.Save() && searches.Saved, "written once there is room");
            File.WriteAllText(file, """{"Version":1,"NextId":3,"CallMinutes":30,"Searches":[{"Id":1}]}""");
            var broken = new Searches(file, () => at);
            Check(!broken.Load() && broken.LostUtc is not null && broken.Running is null && File.Exists(file + ".unreadable"), "a damaged file is set aside, and told");
            Check(broken.LostAlarmUtc is { } lost && broken.LostTaken(lost.AddDays(-1)) is null && broken.LostAlarmUtc is not null && broken.LostTaken(lost) is null && broken.LostAlarmUtc is null, "it sounds until somebody knows");
            File.WriteAllText(file, "{"); var next = new Searches(file, () => at); next.Load(); next.Start(Key(), "New"); next.End(1, "");
            Check(next.LostUtc is not null && next.LostAlarmUtc is null, "a new search was started: it does not sound again when that ends");
            next.Delete(1);
            var after = new Searches(file, () => at); after.Load();
            Check(after.LostUtc is not null && after.LostAlarmUtc is null, "also after a restart");
            searches.End(Now().Id, "x"); Directory.Delete(folder, recursive: true); File.WriteAllText(folder, "");
            Check(searches.Delete(Now().Id) == "deleted_not_saved", "deleted here, and it says that the disk still has it");
            File.Delete(folder); Directory.CreateDirectory(folder);

            // Each on a search of its own: Team 1 is Ana and Cy, sent out now.
            void Review()
            {
                void Fresh()
                {
                    if (searches.Running is { } open) searches.End(open.Id, "next");
                    heard.Clear(); Tick(60);
                    Check(searches.Start(Key(), "Next") is null && searches.SetUp(30) is null, "a fresh search");
                    SignIn("Ana", ana); SignIn("Bo", bo); SignIn("Cy"); SignIn("Dee");
                    Check(Save("Team 1", ["Ana", "Cy"]) is null, "a fresh team");
                    Tick();
                }
                Searches.Team One() => Team("Team 1");
                int Missed() => Now().Log.Count(e => e.What == "missed");

                // ---- the clock is set back ----
                Fresh(); at = at.AddMinutes(60); searches.Called(Now().Id, One().Id, ""); Heard(ana, at); Tick(); at = at.AddMinutes(-60); Tick();
                for (var i = 0; i < 29; i++) Tick(1);
                Check(Call("Team 1").Call == "due", "the silence goes on as it was");
                Tick(1);
                Check(Call("Team 1").AlarmUtc is not null, "missed after the clock was set right");
                for (var i = 0; i < 40; i++) { Tick(1); Check(Call("Team 1").Call == "missed", "a place from the wrong clock never counts, also not when the clock gets there"); }
                Heard(ana, at); Tick();
                Check(Call("Team 1").Call == "ok" && One().ContactUtc == at, "a real one does");
                Fresh(); Tick(30); searches.Taken(Now().Id, One().Id, Call("Team 1").AlarmUtc!.Value); Tick(10); at = at.AddMinutes(-60); Tick();
                Check(Call("Team 1") is { Call: "missed", AlarmUtc: null } && at - One().ContactUtc == TimeSpan.FromMinutes(40), "missed stays missed, and taken stays taken");
                at = at.AddMinutes(-60); searches.Called(Now().Id, One().Id, ""); Tick();
                Check(Call("Team 1").Call == "ok" && One().ContactUtc == at, "a call right after the clock was set back is a call now");
                Tick(35); searches.Save(); at = at.AddMinutes(-50);
                var again = new Searches(file, () => at); again.Load(); again.Tick([]);
                Check(again.StandingOf(again.Running!, again.Running!.Teams[0]) is { Call: "missed", AlarmUtc: not null }, "also when it was set back while the server was off");
                at = at.AddMinutes(50);

                // A place that was known before counts once, whatever the clock does: in two groups, set back a little, after a restart.
                foreach (var (silent, back) in new[] { (35, 10), (35, 35.5), (35, 60), (31, 0.5) })
                {
                    Fresh(); Tick(5); Heard(ana, at.AddSeconds(-7)); heard.Add(heard[0] with { Group = "h", HeardAtUtc = at, ReceivedAtUtc = at }); Tick();
                    Check(One() is { Contact: "position" } && One().ContactUtc == at, "a place in either group");
                    Tick(silent); at = at.AddMinutes(-back); Tick();
                    Check(Call("Team 1").AlarmUtc is not null && at - One().ContactUtc == TimeSpan.FromMinutes(silent), "set back " + back + ": still missed");
                    var restarted = new Searches(file, () => at); restarted.Load();
                    foreach (var _ in Enumerable.Range(0, 70)) { at = at.AddMinutes(1); restarted.Tick(heard); Check(restarted.StandingOf(restarted.Running!, restarted.Running!.Teams[0]).Call == "missed", "also after a restart"); }
                }
                Fresh(); for (var i = 0; i < 25; i++) Tick(1);
                at = at.AddMinutes(-60);
                var off = new Searches(file, () => at); off.Load(); off.Tick([]); at = at.AddMinutes(6); off.Tick([]);
                Check(off.StandingOf(off.Running!, off.Running!.Teams[0]).AlarmUtc is not null, "a quiet team is not younger after a restart with the clock set back");
                at = at.AddMinutes(54);

                // ---- who came later ----
                Fresh(); Tick(28); Heard(bo, at); Tick(2);
                Check(Save("Team 1", ["Ana", "Cy", "Bo"], team: One().Id) is null && One().Stage == "out", "one more in a team that is out");
                Tick();
                Check(Call("Team 1").AlarmUtc is not null, "their place from before that is no contact with the team");
                Tick(1); Heard(bo, at); Tick();
                Check(Call("Team 1").Call == "ok" && One().Contact == "position", "a place from after it is");
                Check(Now().Log.Last(e => e.What == "out").Who == "Ana, Cy" && Now().Log.Last(e => e.What == "changed").Who == "Ana, Cy, Bo", "the log says who was in it");
                Check(searches.SaveTeam(Now().Id, One().Id, One().Version, "", One().Name, One().People[1], One().People, One().Task, false) is null && Now().Log[^1] is { What: "lead", Who: "Cy" } && Now().Log.Count(e => e.What == "changed") == 1, "another team lead has a line of its own");
                Check(searches.Back(Now().Id, One().Id, "") is null && Save("Team 1", ["Ana", "Cy", "Bo"], team: One().Id) is null && One().Stage == "out" && Now().Log[^2] is { What: "lead", Who: "Ana" } && Now().Log[^1].What == "out", "also when the team goes out again");

                Fresh(); Tick(28); Heard(bo, at); Tick(1); searches.Back(Now().Id, One().Id, ""); Tick(1); Save("Team 1", ["Ana", "Cy", "Bo"], send: false, team: One().Id); Tick(1);
                Check(searches.NotBack(Now().Id, One().Id) is null, "marked back by mistake, and changed meanwhile"); Tick();
                Check(Call("Team 1").AlarmUtc is not null, "that is no contact either");

                // ---- the log ----
                Fresh(); Tick(30); Tick(2); Heard(ana, at.AddMinutes(-4)); Tick();
                Check(Missed() == 1 && Call("Team 1").Call == "ok", "a place that was late");
                Tick(26);
                Check(Missed() == 2, "the next missed call is in the log");
                Tick(30); Tick(1); Tick(29);
                Check(Missed() == 4, "and every one after it");
                Fresh(); searches.Text(ana, "g 1", "At the creek", false, null); Tick(5); searches.Text(ana, "g 1", "At the lake", false, null);
                Check(One().ContactUtc == at && Now().Log[^1].Detail == "At the lake", "the same id with another text is another text");
                searches.Text(ana, "p", "Need assistance", true, null);
                Check(Now().Log[^1] is { What: "private", Detail: "" }, "of a private text only that there was one");
                for (var i = Now().Log.Count; i < 4500; i++) searches.Write(Now().Id, "x");
                searches.Text(ana, "g 2", "Hello", false, null);
                Check(Searches.LogFull(Now()) && Now().Log[^1].What == "note" && One().ContactUtc == at, "a long log takes no more texts; they still count");
                Tick(30);
                Check(Now().Log[^1].What == "missed", "but missed calls");

                // ---- sent again, and two at once ----
                Fresh(); var (id, key) = (Now().Id, Key());
                Check(searches.SignIn(id, key, "Finn", "", "", null) is null && searches.SignIn(id, key, "Gina", "", "", null) == "sent_before", "another name is not taken for the first one");
                key = Key(); long[] who = [Who("Bo")];
                Check(searches.SaveTeam(id, 0, 0, key, "Team 2", who[0], who, "", false) is null && searches.SaveTeam(id, 0, 0, key, "Team 2", who[0], who, "", false) is null
                    && searches.SaveTeam(id, 0, 0, key, "Team 2", who[0], who, "", true) == "sent_before" && Team("Team 2").Stage == "ready", "a team that is not out is not told as out");
                key = Key(); searches.End(id, "x"); Check(searches.Start(key, "A") is null && searches.Start(key, "B") == "search_open", "another name");
                searches.End(Now().Id, "");
                Check(searches.Start(key, "A") == "sent_before" && searches.Running is null, "nothing is started, and it says so");
                Fresh(); id = Now().Id; var (version, mine) = (One().Version, new[] { Who("Ana"), Who("Cy") });
                searches.Called(id, One().Id, "");
                Check(One().Version == version, "a contact does not get in the way of a change");
                Check(Save("Team 1", ["Ana", "Cy", "Bo"], team: One().Id) is null && searches.SaveTeam(id, One().Id, version, "", "Team 1", mine[0], mine, "Another task", false) == "changed" && One().People.Count == 3, "a later save does not undo another one");
                Check(searches.SaveTeam(id, One().Id, version, "", "Team 1", mine[0], [.. mine, Who("Bo")], "North ridge", false) is null, "the same one again is done already");
                Save("Team 2", ["Dee"], send: false);
                Check(searches.SendOut(id, Team("Team 2").Id) is null && Team("Team 2") is { Stage: "out", Contact: "out" } && searches.SendOut(id, Team("Team 2").Id) == "changed", "sent out as it is");
                searches.End(id, "x");
            }

            bool Tock(double minutes) { Tick(minutes); return true; }
        }
        finally { if (Directory.Exists(folder)) Directory.Delete(folder, recursive: true); }
        return checks;
    }
}
