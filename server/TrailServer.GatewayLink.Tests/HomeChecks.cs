using TrailServer.Api.GatewayLink;

// A family's "home and out": who is home follows the board and the home area, and nothing opens by itself.
static class HomeChecks
{
    public static int Run()
    {
        var checks = 0;
        void Check(bool ok, string what) { checks++; if (!ok) throw new Exception("Home: " + what); }
        var (ana, bo) = (new string('a', 64), new string('b', 64));
        var at = new DateTimeOffset(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);
        var keys = 0;
        string Key() => (++keys).ToString("x32");
        var folder = Path.Combine(Path.GetTempPath(), "trail-home-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        var file = Path.Combine(folder, "household.json");
        try
        {
            var trips = new Trips("", () => at) { Family = true };
            var home = new Household(file, () => at);
            var heard = new List<GatewayLinkHub.Person>();
            // A place that many metres north of the middle of the area.
            void Place(string member, double metres)
            {
                heard.RemoveAll(p => p.Member == member);
                heard.Add(new(member, "x", 10 + metres / 111195, 20, at, at, null, "g", at, true, true));
            }
            void Tick(double minutes = 1) { at = at.AddMinutes(minutes); trips.Tick(heard, null); home.Tick(heard, trips); }
            Household.Resident Of(string name) => home.Current.People.Single(p => p.Name == name);
            void Said(string member, string name, string id, string text) { at = at.AddMinutes(1); trips.Text(member, name, id, text); }

            // ---- General until somebody chooses ----
            Check(home.Load() && home.Current is { Setup: "general", Open: false, People.Count: 0 } && !home.IsFamily, "it starts as General, closed");
            Check(home.SetOpen(true) is null && !home.OnOpenPages, "General has nothing for the open pages");
            Check(home.Choose("club", [], null, false) == "invalid_request", "only setups there are");
            Check(home.Choose("family", [new(ana, " Ana "), new(bo, "Bo"), new("", "Cy")], new("21:00", "America/New_York"), false) is null
                && home.IsFamily && !home.OnOpenPages && home.Current.People.All(p => p.Home) && Of("Ana").Radio && !Of("Cy").Radio && DirectMessages.ValidMember(Of("Cy").Id), "everybody starts at home; not open without a yes");

            // ---- on the board ----
            Check(trips.Out(Key(), [new(Of("Cy").Id, "Cy")], "", "Shop", at.AddHours(1), 0) is null, "out without a radio");
            Tick();
            Check(Of("Cy") is { Home: false, How: "line" }, "out on the board is out");
            trips.Back(trips.OpenOf(Of("Cy").Id)!.Id);
            Tick();
            Check(Of("Cy") is { Home: true, How: "back" } && Of("Cy").SinceUtc == at, "marked back is home");
            trips.Undo(trips.List()[^1].Id);
            Tick();
            Check(!Of("Cy").Home && home.In(Of("Cy").Id, trips) is null && Of("Cy").Home && trips.OpenOf(Of("Cy").Id) is null, "not back after all; then home, which closes the line");

            // ---- the home area ----
            Check(home.SetArea(new("Home", 10, 20, 40)) == "invalid_request" && home.SetArea(new("Home", 95, 20, 200)) == "invalid_request" && home.SetArea(new("Home", 10, 20, 200)) is null, "an area within limits");
            Said(ana, "Ana", "1", "Out");
            Place(ana, 50);
            Tick(5); Place(ana, 60); Tick(5);
            Check(Of("Ana") is { Home: false, How: "line", AwayUtc: null }, "still packing: not home again before they left");
            Place(ana, 250); Tick(5);
            Check(Of("Ana").AwayUtc is null, "just over the edge is not away");
            Place(ana, 900); Tick(5);
            Check(Of("Ana").AwayUtc is not null && !Of("Ana").Home, "left");
            Place(ana, 250); Tick(5);
            Check(!Of("Ana").Home, "near is not home yet");
            Place(ana, 100); Tick(5);
            Check(Of("Ana") is { Home: true, How: "area" } && trips.List()[^1] is { BackUtc: not null, Confirmed: "area" }, "heard inside again: home, and the line is closed");
            Tick(60);
            Check(Of("Ana").Home, "the same place again changes nothing");
            Place(bo, 900); at = at.AddMinutes(1); home.Tick(heard, trips);
            Check(Of("Bo") is { Home: false, How: "area" }, "left without a word: out all the same");
            var since = Of("Bo").SinceUtc;
            Tick(30); Place(bo, 1200); Tick(5);
            Check(Of("Bo").SinceUtc == since, "still the same time out");
            Check(home.In(bo, trips) is null && Of("Bo").Home, "somebody sees that Bo is home");
            Tick();
            Check(Of("Bo").Home, "an older place does not take them out again");
            Place(bo, 1200); Tick();
            Check(!Of("Bo").Home, "a new one does");
            Place(bo, 0); Tick();
            Check(Of("Bo") is { Home: true, How: "area" }, "home by the radio");

            // ---- together ----
            Check(trips.Out(Key(), [new(ana, "Ana"), new(bo, "Bo")], "Gran", "Lake", at.AddHours(1), 0) is null, "three together");
            Tick(); Place(ana, 900); Place(bo, 900); Tick(5); Place(ana, 0); Tick(5);
            Check(Of("Ana").Home && !Of("Bo").Home && trips.OpenOf(ana) is null && trips.OpenOf(bo) is { BackUtc: null, Log: [.., { What: "in", Detail: "Ana" }] }, "one is home, the others stay out");
            Said(bo, "Bo", "2", "Back"); Tick();
            Check(Of("Bo").Home && trips.List()[^1] is { BackUtc: null, Members.Count: 0, Others: "Gran" }, "one says Back: about themselves; Gran is still out");
            Tick(80);
            Check(trips.StandingOf(trips.List()[^1]).Stage == "late", "and late");
            trips.Back(trips.List()[^1].Id);

            // ---- the evening, on the family's clock ----
            at = new(2026, 7, 2, 0, 59, 0, TimeSpan.Zero); // 20:59 in New York
            Check(home.EveningSince() is null, "before the time");
            at = at.AddMinutes(1);
            Check(home.EveningSince() == at, "at the time");
            at = at.AddHours(7.9);
            Check(home.EveningSince() == new DateTimeOffset(2026, 7, 2, 1, 0, 0, TimeSpan.Zero), "in the night it is still that evening");
            at = at.AddHours(1);
            Check(home.EveningSince() is null, "in the morning it is over");
            at = new(2026, 12, 2, 2, 30, 0, TimeSpan.Zero); // 21:30 in winter
            Check(home.EveningSince() == new DateTimeOffset(2026, 12, 2, 2, 0, 0, TimeSpan.Zero), "in winter an hour later");
            Check(home.SetEvening(new("02:30", "America/New_York")) is null, "a time that one spring night does not have");
            at = new(2027, 3, 14, 7, 45, 0, TimeSpan.Zero); // 03:45, an hour after the clock went from 02:00 to 03:00
            Check(home.EveningSince() == new DateTimeOffset(2027, 3, 14, 7, 30, 0, TimeSpan.Zero), "is an hour later then");
            Check(home.SetEvening(new("9pm", "America/New_York")) == "invalid_request" && home.SetEvening(new("21:00", "Nowhere/Land")) == "unknown_zone" && home.SetEvening(null) is null && home.EveningSince() is null, "a real time, or none");

            // ---- the list and the fridge ----
            Check(home.Add("", "Sam", at.AddDays(2)) is null && home.Add("", "Sam", at.AddDays(-1)) == "invalid_time" && home.Until(Of("Sam").Id, null) is null && Of("Sam").UntilUtc is null && home.Until("x", null) == "not_found", "a visitor");
            Check(home.Add(ana, "Ana", null) is null && home.Current.People.Count(p => p.Id == ana) == 1, "on the list once");
            Check(home.Remove(Of("Sam").Id) is null && home.Current.People.Count == 3, "gone from the list");
            Check(home.SetFridge(" Soup at 6 ") is null && home.Current.Fridge!.Text == "Soup at 6" && home.SetFridge(new string('x', 81)) == "invalid_request" && home.SetFridge("a\nb") == "invalid_request" && home.SetFridge("") is null && home.Current.Fridge is null, "one line on the fridge");
            Check(home.Add("", " ", null) == "invalid_request" && home.Add("zz", "Z", null) == "invalid_request" && home.Add("", new string('x', 41), null) == "invalid_request", "a real name");
            for (var n = 0; n < 21; n++) home.Add("", "P" + n, null);
            Check(home.Current.People.Count == 24 && home.Add("", "One more", null) == "full", "24 at most");

            // ---- open, and closed again ----
            Check(home.SetOpen(true) is null && home.OnOpenPages, "open after a yes");
            Check(home.Choose("general", null, null, true) is null && !home.OnOpenPages && !home.Current.Open && home.Current.People.Count == 24, "another use closes it; the list is kept");
            Place(ana, 5000); Tick();
            Check(Of("Ana").Home, "General does not follow anybody");
            Check(home.Choose("family", [new(ana, "Ana")], null, false) is null && home.Current is { People: [{ Name: "Ana" }], Open: false, Area: not null }, "a family again, asked again");

            // ---- a family's record is shorter ----
            trips.Family = false;
            trips.Out(Key(), [], "Old", "", null, 0);
            trips.Back(trips.List()[^1].Id);
            at = at.AddDays(8);
            trips.Save();
            Check(trips.List().Any(t => t.Others == "Old"), "30 days in General");
            trips.Family = true;
            trips.Save();
            Check(trips.List().Count == 0, "7 days for a family");

            // ---- kept ----
            home.SetOpen(true);
            var again = new Household(file, () => at);
            Check(again.Load() && again.OnOpenPages && again.Current.People.SequenceEqual(home.Current.People) && again.Current.Area == home.Current.Area, "the same after a restart");
            File.WriteAllText(file, """{"Version":1,"Values":{"Setup":"family","Open":true,"People":[{"Id":"zz"}]}}""");
            var broken = new Household(file, () => at);
            Check(!broken.Load() && !broken.OnOpenPages && broken.Current.Setup == "general" && broken.LostUtc is not null && File.Exists(file + ".unreadable"), "a damaged file: closed, and told");
            var blocked = new Household(Path.Combine(folder, "blocked", "household.json"), () => at);
            Check(blocked.Choose("family", [], null, true) == "not_saved" && !blocked.OnOpenPages && blocked.Saved, "what cannot be written is not opened");

            Hard();
        }
        finally { Directory.Delete(folder, recursive: true); }
        return checks;

        // What goes wrong in a real house: files that are lost, texts that wait, two groups, a full disk.
        void Hard()
        {
            var trips = new Trips("", () => at) { Family = true };
            var place = Path.Combine(folder, "hard");
            var home = new Household(Path.Combine(place, "household.json"), () => at);
            Directory.CreateDirectory(place);
            var heard = new List<GatewayLinkHub.Person>();
            void Heard(string member, double metres, DateTimeOffset when, string group = "g")
            {
                heard.RemoveAll(p => p.Member == member && p.Group == group);
                heard.Add(new(member, "x", 10 + metres / 111195, 20, when, when, null, group, when, true, true));
            }
            void Tick(double minutes = 1) { at = at.AddMinutes(minutes); trips.Tick(heard, null); home.Tick(heard, trips); }
            Household.Resident Of(string id) => home.Current.People.Single(p => p.Id == id);
            void Start(int metres = 200) { heard.Clear(); foreach (var t in trips.List()) if (t.BackUtc is null) trips.Back(t.Id); home.Choose("general", null, null, false); home.Choose("family", [new(ana, "Ana"), new(bo, "Bo")], null, false); home.SetArea(metres > 0 ? new("Home", 10, 20, metres) : null); }

            // The board is lost while Ana is out, and its numbers start again.
            Start();
            trips.Out(Key(), [new(ana, "Ana")], "", "Lake", null, 0); Tick();
            trips = new Trips("", () => at) { Family = true };
            Tick();
            Check(!Of(ana).Home, "a lost board does not bring anybody home");
            trips.Out(Key(), [new(bo, "Bo")], "", "", null, 0); trips.Back(trips.List()[^1].Id); Tick();
            Check(!Of(ana).Home && Of(bo).Home, "and neither does another line with the same number");
            Heard(ana, 50, at.AddSeconds(1)); Tick();
            Check(!Of(ana).Home, "inside, but not known to have left");
            Heard(ana, 900, at.AddSeconds(1)); Tick(); Heard(ana, 50, at.AddSeconds(1)); Tick();
            Check(Of(ana) is { Home: true, How: "area" }, "left and inside again is home");

            // Back and Out arrive in one go.
            Start();
            trips.Text(ana, "Ana", "1", "Out"); Tick(); Heard(ana, 900, at); Tick();
            Heard(ana, 50, at.AddSeconds(1)); at = at.AddSeconds(2);
            trips.Text(ana, "Ana", "2", "Back"); trips.Text(ana, "Ana", "3", "Out");
            Tick();
            Check(Of(ana) is { Home: false, How: "line", AwayUtc: null }, "out again on a new line: that they left before does not count for it");
            Tick(5);
            Check(!Of(ana).Home && trips.OpenOf(ana) is not null, "so an earlier place inside does not bring them home");

            // They left without a word, and write Out on the way.
            Start();
            Heard(bo, 900, at.AddSeconds(1)); Tick(); trips.Text(bo, "Bo", "1", "Out"); Tick();
            Check(Of(bo) is { Home: false, How: "line", AwayUtc: null }, "on the line from now on");
            // Bo may have come home unheard and be about to leave: then a late alarm must still come.
            Heard(bo, 50, at.AddSeconds(1)); Tick();
            Check(!Of(bo).Home && trips.OpenOf(bo) is not null, "a place inside does not close it before they left");
            Heard(bo, 900, at.AddSeconds(1)); Tick();
            Heard(bo, 50, at.AddSeconds(1)); Tick();
            Check(Of(bo).Home && trips.OpenOf(bo) is null, "home by the radio");
            // The radio was in a car without them: not back after all.
            trips.Undo(trips.List()[^1].Id); Tick(5);
            Check(Of(bo) is { Home: false, How: "line" } && trips.OpenOf(bo) is not null, "and not closed again by the same place");
            trips.Back(trips.OpenOf(bo)!.Id);

            // A place that comes with one group is older than one that came with another, and that one goes away.
            Start();
            Heard(ana, 50, at.AddSeconds(1), "old"); Heard(ana, 900, at.AddMinutes(3), "new"); Tick(5);
            Check(!Of(ana).Home, "out by the newest place");
            heard.RemoveAll(p => p.Group == "new"); Tick();
            Check(!Of(ana).Home, "the older one inside is not coming home");
            Heard(ana, 50, at.AddHours(5)); Tick();
            Check(!Of(ana).Home, "and neither is one from a clock that was wrong");

            // Added while their radio is far away, and the area comes later.
            Start(0);
            Heard(ana, 5000, at.AddHours(-2)); Tick(); home.SetArea(new("Home", 10, 20, 200)); Tick();
            Check(!Of(ana).Home, "who was just added is where their radio was last heard");
            Start(0);
            Heard(ana, 5000, at.AddDays(-3)); Tick(); home.SetArea(new("Home", 10, 20, 200)); Tick();
            Check(Of(ana).Home, "but not where it was days ago");

            // A family again after another use.
            Start();
            trips.Out(Key(), [new(ana, "Ana")], "", "", null, 0); Heard(ana, 900, at.AddSeconds(1)); Tick();
            home.Choose("general", null, null, false); trips.Back(trips.OpenOf(ana)!.Id); heard.Clear(); Tick(600);
            home.Choose("family", null, null, false); Tick();
            Check(Of(ana) is { Home: true, How: "added", AwayUtc: null }, "everyone starts afresh");

            // Several on one line who all write Back before the server looks.
            Start(0);
            trips.Out(Key(), [new(ana, "Ana"), new(bo, "Bo")], "Gran", "", null, 0); Tick();
            trips.Text(ana, "Ana", "8", "Back"); trips.Text(bo, "Bo", "8", "Back"); Tick();
            Check(trips.List()[^1] is { BackUtc: null } && trips.OpenOf(ana) is not null, "after a line that was closed here within a day it only asks");
            home.In(ana, trips); home.In(bo, trips); trips.Back(trips.List()[^1].Id); Tick(26 * 60);
            trips.Out(Key(), [new(ana, "Ana"), new(bo, "Bo")], "Gran", "", null, 60); var before = trips.List()[^1].ConfirmedUtc; Tick();
            trips.Text(ana, "Ana", "9", "Back");
            Check(trips.List()[^1].ConfirmedUtc == before, "Ana's Back does not put off the check-in of the others");
            trips.Text(bo, "Bo", "9", "Back"); Tick();
            Check(Of(ana).Home && Of(bo).Home && trips.List()[^1] is { BackUtc: null, Members.Count: 0, Hint: null }, "both are home, and Gran is still out");
            // The same text once more, and an old one after they were marked home here.
            trips.Text(ana, "Ana", "10", "Out"); trips.Text(ana, "Ana", "9", "Back");
            Check(trips.OpenOf(ana) is { Hint: null }, "a text that comes again does nothing");
            trips.Back(trips.OpenOf(ana)!.Id); Tick(26 * 60);
            trips.Out(Key(), [new(ana, "Ana")], "Gran", "", null, 0); Tick(); home.In(ana, trips);
            trips.Out(Key(), [new(ana, "Ana")], "", "", null, 0); Tick();
            trips.Text(ana, "Ana", "11", "Back"); Tick();
            Check(!Of(ana).Home && trips.OpenOf(ana)?.Hint == "old " + ana, "a Back that may be about the time before is only asked about");

            // Their radio came home with the car: the check-in goes on as it was.
            Start();
            trips.Out(Key(), [new(bo, "Bo")], "", "", null, 60); var left = at; Tick(); Heard(bo, 900, at.AddSeconds(1)); Tick(30); Heard(bo, 50, at.AddSeconds(1)); Tick();
            Check(Of(bo).Home, "home by the radio, wrongly");
            trips.Undo(trips.List()[^1].Id);
            Check(trips.OpenOf(bo)?.ConfirmedUtc == left, "not back: last known to be all right when they left");

            // The disk is full.
            home.SetOpen(true);
            Directory.Delete(place, recursive: true); File.WriteAllText(place, "");
            Check(home.In(bo, trips) is null && Of(bo).Home && trips.OpenOf(bo) is null && !home.Saved, "home counts all the same");
            Check(home.SetFridge("Pie") == "not_saved" && home.Current.Fridge is null, "a note does not");
            Check(home.SetOpen(false) == "closed_not_saved" && !home.OnOpenPages && !home.Saved, "closed is closed, and told");
            File.Delete(place); Directory.CreateDirectory(place);
            Check(home.Save() && home.Saved, "saved once there is room");
            var again = new Household(Path.Combine(place, "household.json"), () => at);
            Check(again.Load() && !again.Current.Open && again.Current.People.SequenceEqual(home.Current.People), "and closed after a restart");
        }
    }
}
