using TrailServer.Api.GatewayLink;

// The list of Gateways: what a full list drops, and what the clock and the board's starts do to it.
static class GatewayChecks
{
    public static int Run()
    {
        var checks = 0;
        void Check(bool ok, string name) { if (!ok) throw new InvalidOperationException(name); checks++; }
        var now = DateTimeOffset.Parse("2026-12-28T12:00:00Z");
        var book = new GatewayBook(now: () => now);
        Check(book.Enter("Off", "", null) && book.Allow("Off", false) is null && !book.Enter("Off", "", null), "switched off is refused");
        Check(book.Enter("Named", "", null) && book.Name("Named", "Barn", "") is null && book.Title("Named") == "Barn", "named");
        book.SetAskFirst(true);
        for (var i = 0; i < 2 * GatewayBook.Maximum; i++) { now = now.AddSeconds(1); Check(!book.Enter("New " + i, "", null), "a new one waits"); }
        Check(book.Current.Gateways.Count == GatewayBook.Maximum && book.Find("Off")?.State == GatewayBook.Off && book.Knows("Named"), "strangers do not push out the ones the admin decided about");
        Check(!book.Knows("New 60") && book.Find("New 63") is not null && book.Find("New 0") is null, "the oldest that asked goes first");
        book.SetAskFirst(false);
        Check(book.Current.Gateways.All(g => g.State != GatewayBook.Asking) && !book.Enter("Off", "", null), "nobody waits any more, and off stays off");

        var starts = new GatewayBook(now: () => now);
        starts.Enter("A", "1", "00000001"); starts.Leave("A"); starts.Enter("A", "1", "00000001"); starts.Enter("A", "1", "00000002");
        Check(starts.Find("A")!.History.Select(h => h.Kind).SequenceEqual([GatewayBook.Came, GatewayBook.Went, GatewayBook.Came, GatewayBook.Restarted]), "a lost link is not a restart");
        for (var i = 0; i < 50; i++) starts.Leave("A");
        Check(starts.Find("A")!.History.Count == GatewayBook.MaximumHistory, "the history is limited");
        Check(starts.Name("A", "Bad\nname", "") == "invalid_request" && starts.Remove("B") == "not_found" && starts.Remove("A") is null && !starts.Knows("A"), "names and removing");
        var moved = new GatewayBook();
        moved.Enter("Moved", "", null);
        moved.Move("Moved");
        for (var i = 0; i < 2 * GatewayBook.Maximum; i++) moved.Enter("Other " + i, "", null);
        Check(moved.Knows("Moved") && moved.Current.Gateways.Count == GatewayBook.Maximum, "made-up names do not push out one on the secure link");
        var full = new GatewayBook(now: () => now);
        full.Enter("Real", "", null);
        for (var i = 0; i < 2 * GatewayBook.Maximum; i++) { now = now.AddSeconds(1); full.Enter("New " + i, "", null, new HashSet<string> { "Real" }); }
        Check(full.Knows("Real") && full.NoRoomUtc is null, "a connected one keeps its place");
        foreach (var g in full.Current.Gateways) full.Allow(g.Name, false);
        Check(!full.Enter("One more", "", null) && full.NoRoomUtc == now, "no room is told");

        // As many Gateways as the list holds are remembered everywhere, and one that is gone makes room first.
        var hub = new GatewayLinkHub(now: () => now);
        var commands = new GatewayCommands(null);
        string Member(int i) => i.ToString("x64");
        void Join(int i)
        {
            var link = hub.Open();
            hub.Handle(link, $$"""{"type":"hello","gateway":"G {{i}}"}""", "srv");
            hub.Handle(link, $$"""{"type":"position","id":"p","member":"{{Member(i)}}","name":"P","lat":1,"lon":1}""", "srv");
            hub.KeepGroups("G " + i, [new("1", "active", "One", "optional", true, 1, 1, [new(Member(i), "P", "member", null, null)])], now);
            commands.Attach(link, "G " + i, "00000001", _ => Task.CompletedTask);
            if (i == 5) { hub.Close(link); commands.Detach(link); }
        }
        for (var i = 0; i < GatewayBook.Maximum; i++) Join(i);
        Check(hub.GatewaysSeen().Count == GatewayBook.Maximum && commands.Views().Count == GatewayBook.Maximum, "all of them are remembered");
        Join(GatewayBook.Maximum);
        Check(hub.GatewaysSeen().Count == GatewayBook.Maximum && hub.GatewaysSeen().All(g => g.Connected), "the one that is gone makes room");
        now = now.AddHours(1);
        // Somebody whose position came through a Gateway that is off is still heard by the connected one that runs their group.
        Check(Enumerable.Range(0, GatewayBook.Maximum + 1).Where(i => i != 5).All(i => hub.Hears(hub.People().First(p => p.Member == Member(i)) with { Gateway = "G 5" })), "the groups of the connected ones are kept");
        return checks + Secure();
    }

    // The secure link: keys, and what the hub does with them.
    private static int Secure()
    {
        var checks = 0;
        void Check(bool ok, string name) { if (!ok) throw new InvalidOperationException("Secure: " + name); checks++; }
        var folder = Directory.CreateTempSubdirectory("trail-keys-").FullName;
        try
        {
            // The made-up key and its hash from the contract; never a real one.
            const string example = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", hash = "630dcd2966c4336691125448bbb25b4ff412a49c732db2c8abc1b8581bd710dd";
            Check(GatewayKeys.Hash(Convert.FromHexString(example)) == hash, "the example of the contract");
            var file = Path.Combine(folder, "gateway-keys.json");
            File.WriteAllText(file, $$"""{"Version":1,"Gateways":[{"Name":"Barn","Sha256":"{{hash}}","MadeUtc":"2026-12-28T12:00:00Z","UsedUtc":null,"Moved":false}]}""");
            var keys = new GatewayKeys(file);
            Check(keys.Load() && keys.NameOf(example) == "Barn", "the key belongs to Barn");
            foreach (var wrong in new[] { null, "", example[..63], example + "0", example.ToUpperInvariant(), hash, new string('0', 64), "g" + example[1..] }) Check(keys.NameOf(wrong) is null, "not a key: " + wrong);

            var book = new GatewayBook();
            var hub = new GatewayLinkHub(book: book, keys: keys);
            string Hello(string name, string? key = null) => $$"""{"type":"hello","gateway":"{{name}}"{{(key is null ? "" : $",\"key\":\"{key}\"")}}}""";
            const string refused = """{"type":"error","id":null,"code":"key_refused"}""";
            foreach (var body in new[] { Hello("Barn"), Hello("Barn", hash), """{"type":"hello","gateway":"Barn","key":7}""", """{"type":"hello","id":"x","gateway":"Barn"}""" })
            {
                var (replies, stays) = hub.Handle(hub.Open(secure: true), body, "srv");
                Check(replies.Single() == refused && !stays, "refused: " + body);
            }
            var plain = hub.Open();
            Check(hub.Handle(plain, Hello("Barn"), "srv").KeepOpen && !hub.GatewaysSeen().Single().Secure, "a key that was never used does not touch the plain link");
            Check(hub.Handle(hub.Open(), Hello("Hill", example), "srv").KeepOpen && hub.GatewaysSeen().Any(g => g is { Name: "Hill", Secure: false }), "on the plain port a key says nothing");
            using var closed = new CountdownEvent(1);
            var first = hub.Open(() => closed.Signal(), secure: true);
            Check(hub.Handle(first, Hello("Somebody", example), "srv").KeepOpen && hub.SessionOf(first)!.Name == "Barn", "its name comes from the key");
            Check(hub.GatewaysSeen().Single(g => g.Name == "Barn") is { Secure: true, Connected: true } && keys.Moved("Barn"), "secure from here on");
            Check(!hub.Handle(plain, """{"type":"ping"}""", "srv").KeepOpen, "the plain link of the same Gateway is over");
            Check(hub.Handle(hub.Open(), Hello("Barn"), "srv") is { KeepOpen: false } no && no.Replies.Single().Contains("not_allowed"), "and nobody can take its name there any more");
            var second = hub.Open(secure: true);
            Check(hub.Handle(second, Hello("Barn", example), "srv").KeepOpen && closed.Wait(5000), "the same key again closes the first link");
            Check(!hub.Handle(first, """{"type":"ping"}""", "srv").KeepOpen && hub.Handle(second, """{"type":"ping"}""", "srv").KeepOpen, "only the new one counts");
            hub.Close(first);
            Check(hub.GatewaysSeen().Single(g => g.Name == "Barn").Connected, "the old one going does not make it gone");

            Check(keys.Withdraw("Barn") is null && keys.NameOf(example) is null && keys.Withdraw("Barn") == "no_key", "withdrawn");
            hub.CutSecure("Barn");
            Check(!hub.Handle(second, """{"type":"ping"}""", "srv").KeepOpen && hub.Handle(hub.Open(secure: true), Hello("Barn", example), "srv").Replies.Single() == refused, "at once, also for the link that is open");
            Check(!hub.Handle(hub.Open(), Hello("Barn"), "srv").KeepOpen, "and the plain port does not take it back");
            var (key, code) = keys.Make("Barn");
            Check(code is null && key!.Length == 64 && keys.NameOf(key) == "Barn" && keys.Make("Barn").Code == "has_key", "a new key for it");
            var text = File.ReadAllText(file);
            Check(!text.Contains(key!) && text.Contains(GatewayKeys.Hash(Convert.FromHexString(key!))), "only the hash is kept");
            var again = new GatewayKeys(file);
            Check(again.Load() && again.NameOf(key) == "Barn" && again.Moved("Barn"), "after a restart");
            Check(again.Remove("Barn") is null && again.NameOf(key) is null && !again.Moved("Barn"), "removed with its Gateway");
            Check(again.Make("New").Key != again.Make("Newer").Key && again.Withdraw("New") is null && again.Find("New") is null, "one never used leaves nothing");
            File.WriteAllText(file, "{");
            Check(!new GatewayKeys(file).Load() && new GatewayKeys(file).LostUtc is not null, "a damaged file is told");
            Check(book.Add("Barn", new HashSet<string>()) == "name_taken" && book.Add("Shed", new HashSet<string>()) is null && book.Knows("Shed"), "added before it was here");
        }
        finally { Directory.Delete(folder, true); }
        return checks;
    }
}

// Keys for the checks that need a secure link.
sealed class TestKeys
{
    public GatewayKeys Keys { get; } = new();
    private readonly Dictionary<string, string> _made = [];
    public string Of(string name) => _made.TryGetValue(name, out var key) ? key : _made[name] = Keys.Make(name).Key!;
}
