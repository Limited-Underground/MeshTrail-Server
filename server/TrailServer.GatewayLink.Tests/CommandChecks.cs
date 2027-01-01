using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.Json.Nodes;
using TrailServer.Api.GatewayLink;

// Group commands over the dev-1 link (Trail docs/firmware/GATEWAY_LINK_COMMANDS.md), without a socket.
static class CommandChecks
{
    private static readonly Dictionary<string, string> None = [];
    private static Dictionary<string, string> F(params string[] pairs) =>
        pairs.Chunk(2).ToDictionary(p => p[0], p => p[1]);

    // A board on one link. Answer decides each result; null means no answer.
    private sealed class Board(GatewayLinkHub hub, GatewayCommands commands)
    {
        public readonly ConcurrentQueue<JsonObject> Got = new();
        public Func<JsonObject, JsonObject?> Answer = DefaultAnswer;
        public string Link = "";

        public string Connect(string boot, string name = "Barn", bool direct = false)
        {
            Link = hub.Open();
            var (replies, _) = hub.Handle(Link, JsonSerializer.Serialize(new { type = "hello", gateway = name, protocol = "dev-1", boot }), "srv");
            var link = Link;
            commands.Attach(link, name, hub.SessionOf(link)!.Boot!, text =>
            {
                var command = JsonNode.Parse(text)!.AsObject();
                Got.Enqueue(command);
                if (Answer(command) is { } result)
                {
                    result["type"] = "result";
                    result["id"] = (string)command["id"]!;
                    _ = Task.Run(() => hub.Handle(link, result.ToJsonString(), "srv"));
                }
                return Task.CompletedTask;
            }, direct);
            return replies.Single();
        }

        public void Drop() { commands.Detach(Link); hub.Close(Link); }
        public int Count(string command) => Got.Count(c => (string)c["command"]! == command);
    }

    public static JsonObject? DefaultAnswer(JsonObject command) => (string)command["command"]! switch
    {
        "group.list" => JsonNode.Parse("""{"ok":true,"groups":[{"group":"42","name":"Family","rule":"optional","state":"active","admin":true,"version":3,"members":2},{"group":"43","state":"left"}]}""")!.AsObject(),
        "group.roster" => JsonNode.Parse($$"""{"ok":true,"group":"42","name":"Family","rule":"optional","state":"active","version":3,"members":[{"member":"{{new string('a', 64)}}","name":"Barn","role":"admin"},{"member":"{{new string('b', 64)}}","name":"Ana","role":"member","connected":true,"heardAgo":42}]}""")!.AsObject(),
        "group.send" => JsonNode.Parse("""{"ok":true,"group":"42","number":"17","sentTo":1,"noPair":0}""")!.AsObject(),
        "group.delivery" => JsonNode.Parse("""{"ok":true,"group":"42","number":"17","delivered":1,"total":1,"failed":0,"noPair":0}""")!.AsObject(),
        _ => new JsonObject { ["ok"] = true, ["group"] = "42", ["version"] = 4 },
    };

    private static async Task Until(Func<bool> done, string name)
    {
        for (var i = 0; i < 300; i++) { if (done()) return; await Task.Delay(20); }
        throw new InvalidOperationException("timed out: " + name);
    }

    public static async Task<int> RunAsync()
    {
        var checks = 0;
        void Check(bool ok, string name) { if (!ok) throw new InvalidOperationException(name); checks++; }
        var fast = new GatewayCommands.Timing(TimeSpan.FromMilliseconds(300), TimeSpan.FromMilliseconds(1500), TimeSpan.FromMilliseconds(100), TimeSpan.FromSeconds(15));
        (GatewayLinkHub, GatewayCommands, Board) New()
        {
            var commands = new GatewayCommands(null, fast);
            var hub = new GatewayLinkHub(null, commands);
            return (hub, commands, new Board(hub, commands));
        }

        // Which welcome.
        var (hub, commands, board) = New();
        string Welcome(string hello) => (string)JsonNode.Parse(hub.Handle(hub.Open(), hello, "srv").Replies.Single())!["protocol"]!;
        Check(Welcome("""{"type":"hello","gateway":"C"}""") == "dev-0", "a dev-0 gateway keeps dev-0");
        Check(Welcome("""{"type":"hello","gateway":"C","protocol":"dev-1","boot":"0a1b2c3d"}""") == "dev-1", "a dev-1 gateway gets dev-1");
        Check(Welcome("""{"type":"hello","gateway":"C","protocol":"dev-1"}""") == "dev-0", "dev-1 without a boot id is dev-0");
        Check(Welcome("""{"type":"hello","gateway":"C","protocol":"dev-1","boot":"0A1B2C3D"}""") == "dev-0", "boot id is lowercase hex");
        Check(Welcome("""{"type":"hello","gateway":"C","protocol":"dev-2","boot":"0a1b2c3d"}""") == "dev-0", "an unknown protocol gets dev-0");
        var old = hub.Open();
        hub.Handle(old, """{"type":"hello","gateway":"C"}""", "srv");
        Check(hub.Handle(old, """{"type":"event","id":"e1","event":"group.ended","group":"42"}""", "srv").Replies.Single().Contains("unknown_type"), "a dev-0 link has no events");
        Check((await commands.RunAsync("C", "group.list", None)).Code == "offline", "no commands go to a dev-0 gateway");

        // After the welcome the lists are read, before anyone asks.
        board.Connect("00000001");
        await Until(() => commands.Views().Single().Groups is not null, "groups read after the welcome");
        var view = commands.Views().Single();
        var family = view.Groups!.Single(g => g.Id == "42");
        Check(board.Count("group.list") == 1 && board.Count("group.roster") == 1, "list and roster read; a left group has no roster");
        Check(family is { Name: "Family", Admin: true, Members.Count: 2 } && view.Groups![1].State == "left", "groups kept");
        Check(family.Members![0] is { Role: "admin", Connected: null, LastHeardUtc: null }, "what the board leaves out stays unknown");
        Check(family.Members![1] is { Name: "Ana", Connected: true, LastHeardUtc: not null }, "member details");

        // A position for a group the board no longer has makes the server read the groups again.
        commands.GroupsRead = (name, groups, began) => hub.KeepGroups(name, groups, began);
        var listed = board.Count("group.list");
        commands.ReadAgain("Barn");
        await Until(() => board.Count("group.list") > listed, "read once");
        var spare = hub.Open();
        hub.Handle(spare, """{"type":"hello","gateway":"Barn","positionGroups":true}""", "srv");
        hub.Handle(spare, $$"""{"type":"position","id":"p1","member":"{{new string('d', 64)}}","name":"Dee","lat":1,"lon":1,"group":"77","heardAgo":0}""", "srv");
        await Until(() => hub.People().Count == 0, "a late position for an old group goes");
        checks++;
        hub.Close(spare);
        commands.GroupsRead = null;

        // A text and its delivery.
        var sent = await commands.RunAsync("Barn", "group.send", F("group", "42", "text", "Meet at the gate"));
        Check(sent.Ok && commands.Sent().Single() is { Number: "17", SentTo: 1, Uncertain: false, Delivered: null }, "text sent and listed");
        Check((await commands.RunAsync("Barn", "group.delivery", F("group", "42", "number", "17"))).Ok && commands.Sent().Single() is { Delivered: 1, Total: 1 }, "delivery kept with the text");

        // Results: not acknowledged; an unknown one is ignored.
        Check(hub.Handle(board.Link, """{"type":"result","id":"c-x","ok":true}""", "srv").Replies.Count == 0, "a result gets no answer");

        // Events are acknowledged, listed once and make the server read again.
        var lists = board.Count("group.list");
        var joined = """{"type":"event","id":"e-1","event":"member.joined","group":"42","version":4,"member":"x","name":"Bo"}""";
        Check(hub.Handle(board.Link, joined, "srv").Replies.Single().Contains("\"ack\""), "event acknowledged");
        await Until(() => board.Count("group.list") > lists, "an event reads the groups again");
        var before = board.Link;
        board.Drop();
        board.Connect("00000001");
        Check(before != board.Link && hub.Handle(board.Link, joined, "srv").Replies.Single().Contains("\"ack\"") && commands.Events().Count == 1, "an event resent on a new link is listed once");
        Check(hub.Handle(board.Link, joined.Replace("\"42\"", "\"x\"").Replace("e-1", "e-2"), "srv").Replies.Single().Contains("invalid_group"), "event group checked");

        // A private call for assistance waits for what the board is doing now, and for nothing else.
        (hub, commands, board) = New();
        board.Connect("00000001", direct: true);
        await Until(() => commands.Views().Single().Groups is not null, "ready for private texts");
        board.Answer = c => (string)c["command"]! == "group.delivery" ? null : DefaultAnswer(c);
        var (link, them) = (new DirectOverLink(commands), new string('b', 64));
        var slow = new List<Task> { commands.RunAsync("Barn", "group.delivery", F("group", "42", "number", "1")) };
        await Until(() => board.Count("group.delivery") == 1, "the board is busy");
        foreach (var text in new[] { "one", "two", "three" }) slow.Add(commands.RunAsync("Barn", "group.send", F("group", "42", "text", text)));
        slow.Add(link.DeliveryAsync("Barn", "42", them, "aaaaaaaa", "1"));
        slow.Add(link.SendAsync("Barn", "42", them, "aaaaaaaa", "usual"));
        slow.Add(link.SendAsync("Barn", "42", them, "aaaaaaaa", "On my way"));
        slow.Add(link.SendAsync("Barn", "42", them, "aaaaaaaa", "Need assistance"));
        await Task.WhenAll(slow);
        var went = board.Got.SkipWhile(c => (string)c["command"]! != "group.delivery").Where(c => (string)c["command"]! is "group.send" or "direct.send" or "direct.delivery").Select(c => (string?)c["text"] ?? "asks").ToArray();
        Check(went.SequenceEqual(["Need assistance", "On my way", "one", "two", "three", "asks", "usual"]), "the order was " + string.Join(", ", went));

        // No answer: the same command with the same id.
        (hub, commands, board) = New();
        var lost = 1;
        board.Answer = c => (string)c["command"]! == "group.send" && lost-- > 0 ? null : DefaultAnswer(c);
        board.Connect("00000001");
        await Until(() => commands.Views().Single().Groups is not null, "ready");
        Check((await commands.RunAsync("Barn", "group.send", F("group", "42", "text", "hi"))).Ok, "answered on the second try");
        var ids = board.Got.Where(c => (string)c["command"]! == "group.send").Select(c => (string)c["id"]!).ToArray();
        Check(ids.Length == 2 && ids[0] == ids[1], "resent with the same id");

        // Link drop, same boot: sent again on the new link.
        board.Answer = c => (string)c["command"]! == "group.create" ? null : DefaultAnswer(c);
        var running = commands.RunAsync("Barn", "group.create", F("name", "Hike", "rule", "off"));
        await Until(() => board.Count("group.create") == 1, "create sent");
        board.Drop();
        board.Answer = DefaultAnswer;
        board.Connect("00000001");
        Check((await running).Ok && board.Count("group.create") == 2, "a dropped link repeats the command");

        // Link drop, new boot: never sent again.
        foreach (var command in new[] { "group.create", "group.send" })
        {
            var sends = board.Count(command);
            board.Answer = c => (string)c["command"]! == command ? null : DefaultAnswer(c);
            running = commands.RunAsync("Barn", command, command == "group.create" ? F("name", "Hike", "rule", "off") : F("group", "42", "text", "once"));
            await Until(() => board.Count(command) == sends + 1, command + " sent");
            board.Drop();
            board.Answer = DefaultAnswer;
            board.Connect(command == "group.create" ? "00000002" : "00000003");
            Check((await running).Code == "uncertain" && board.Count(command) == sends + 1, command + " is not resent after a restart");
        }
        Check(commands.Sent().First() is { Text: "once", Uncertain: true, Number: null }, "the unsure text says so");

        // Never answered.
        board.Answer = c => (string)c["command"]! is "group.end" or "group.invite" ? null : DefaultAnswer(c);
        Check((await commands.RunAsync("Barn", "group.end", F("group", "42"))).Code == "uncertain", "an unanswered change is uncertain");
        Check((await commands.RunAsync("Barn", "group.invite", F("group", "42"))).Code == "no_answer", "an unanswered invite changed nothing");

        // Refusals pass through; an unsupported command is remembered until the next welcome.
        board.Answer = c => (string)c["command"]! switch
        {
            "group.invite" => new JsonObject { ["ok"] = false, ["code"] = "full" },
            "group.remove" => new JsonObject { ["ok"] = false, ["code"] = "unsupported" },
            "group.end" => new JsonObject { ["ok"] = false, ["code"] = "<b>" },
            _ => DefaultAnswer(c),
        };
        Check((await commands.RunAsync("Barn", "group.invite", F("group", "42"))).Code == "full", "the board's code is passed on");
        Check((await commands.RunAsync("Barn", "group.end", F("group", "42"))).Code == "invalid_result", "a malformed code is not passed on");
        var remove = F("group", "42", "member", new string('b', 64));
        await commands.RunAsync("Barn", "group.remove", remove);
        var removes = board.Count("group.remove");
        Check((await commands.RunAsync("Barn", "group.remove", remove)).Code == "unsupported" && board.Count("group.remove") == removes
            && commands.Views().Single().Unsupported.Single() == "group.remove", "an unsupported command is not asked again");
        board.Drop();
        Check((await commands.RunAsync("Barn", "group.list", None)).Code == "offline" && commands.Views().Single() is { Connected: false, Groups.Count: 2 }, "offline keeps the last lists");
        board.Connect("00000004");
        Check(commands.Views().Single().Unsupported.Count == 0, "a new welcome starts over");

        // The newest link with a name goes away while an older one is still open: use that one again.
        var older = board.Link;
        board.Connect("00000005");
        board.Drop();
        var reads = board.Count("group.list");
        Check(older != board.Link && commands.Views().Single() is { Connected: true, Boot: "00000004" }, "falls back to the older link");
        Check((await commands.RunAsync("Barn", "group.list", None)).Ok && board.Count("group.list") > reads, "and commands run on it");

        // Field checks before anything is sent.
        string? Bad(string command, params string[] pairs) => GatewayCommands.Check(command, F(pairs));
        Check(Bad("group.send", "group", "42", "text", new string('x', 80)) is null && Bad("group.send", "group", "42", "text", new string('x', 81)) == "invalid_text", "80 byte texts");
        Check(Bad("group.send", "group", "42", "text", string.Concat(Enumerable.Repeat("\u20AC", 27))) == "invalid_text", "bytes, not characters");
        Check(Bad("group.create", "name", new string('n', 48), "rule", "off") == "invalid_name" && Bad("group.create", "name", "A", "rule", "maybe") == "invalid_rule", "create fields");
        Check(Bad("group.invite", "group", "42") is null && Bad("group.invite", "group", "42", "label", "") == "invalid_label", "the label is optional");
        Check(Bad("group.remove", "group", "42", "member", "abc") == "invalid_member" && Bad("group.end", "group", "x") == "invalid_group", "ids");
        Check(Bad("group.end", "group", "42", "id", "mine") == "invalid_field" && Bad("reboot") == "unknown_command", "nothing else gets through");
        return checks;
    }
}
