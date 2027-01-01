using TrailServer.Api.GatewayLink;

// Private texts against a made-up gateway behind the interface: what is sent when, and what is kept.
static class DirectChecks
{
    private sealed class Radio : IDirectGateway
    {
        public List<DirectPlace> List = [];
        public bool Fresh = true;
        public string? StatusCode, SendCode, AskCode = "no_answer";
        public string Chat = "aaaaaaaa", Direct = "ready", State = "waiting";
        public long Last;
        public bool Lost; // takes the text, loses the answer
        public readonly List<string> Sent = [];
        public IReadOnlyList<DirectPlace> Places() => List.ToArray();
        public readonly HashSet<string> Unread = [];
        public bool IsRead(string gateway) => Fresh && !Unread.Contains(gateway);
        public Task<(string?, string?, string?, long)> StatusAsync(string gateway, string group, string member, int order) =>
            Task.FromResult<(string?, string?, string?, long)>((StatusOff == gateway ? "offline" : StatusCode, Direct, Chat, Last));
        public string? StatusOff;
        public int Room = int.MaxValue; // places on the board
        public Action? Asked;
        public Task<(string?, string?)> SendAsync(string gateway, string group, string member, string chat, string text)
        {
            if (SendCode is not null && !Lost) return Task.FromResult<(string?, string?)>((SendCode, null));
            if (Room <= 0) return Task.FromResult<(string?, string?)>(("full", null));
            Room--;
            lock (Sent) Sent.Add(group + ":" + text);
            Last++;
            return Task.FromResult<(string?, string?)>(Lost ? (SendCode ?? "uncertain", null) : (null, Last.ToString()));
        }
        public Task<(string?, string?, string?)> DeliveryAsync(string gateway, string group, string member, string chat, string number)
        {
            Asked?.Invoke();
            return Task.FromResult<(string?, string?, string?)>((AskCode, State, null));
        }
    }

    public static async Task<int> RunAsync()
    {
        var checks = 0;
        void Check(bool ok, string what) { checks++; if (!ok) throw new Exception("Private texts: " + what); }
        var ana = new string('a', 64);
        var bo = new string('b', 64);
        var at = new DateTimeOffset(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);
        var file = Path.Combine(Path.GetTempPath(), "trail-direct-" + Guid.NewGuid().ToString("N"), "direct-messages.json");
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        DirectPlace Place(string group, string can = "ready", bool connected = true, string? who = null) => new("g1", group, who ?? ana, "Ana", connected, can);
        DirectMessages New(Radio r, string f = "") => new(r, f, () => at);
        async Task Settle(DirectMessages d, Func<bool> done, string what)
        {
            for (var i = 0; i < 200; i++) { d.Work(); if (done()) { checks++; await Task.Delay(30); return; } await Task.Delay(10); }
            throw new Exception("Private texts, not reached: " + what);
        }
        string Id(int n) => n.ToString("x32");
        try
        {
            // The normal way, in order, and confirmed only by the gateway's word.
            var radio = new Radio { List = [Place("42")] };
            var d = New(radio, file);
            Check(d.Send(ana, Id(1), "one") is null && d.Send(ana, Id(2), "two") is null && d.Send(ana, Id(1), "one") is null, "taken; the same one twice is one");
            await Settle(d, () => d.Texts(ana).All(t => t.State == "waiting"), "both on the board");
            Check(string.Join(",", radio.Sent) == "42:one,42:two", "in order, once each");
            Check(d.Texts(ana).Select(t => t.Number).SequenceEqual(["1", "2"]) && !d.Retrying(d.Texts(ana)[0]), "numbered, on its way");
            at = at.AddSeconds(61);
            Check(d.Retrying(d.Texts(ana)[0]), "after a minute: will retry");
            Check(d.Delivery("g1", "42", ana, "bbbbbbbb", "1", "delivered", null) && d.Texts(ana)[0].State == "waiting", "another chat's number does not count");
            Check(d.Delivery("g1", "42", bo, "aaaaaaaa", "1", "delivered", null) && d.Texts(ana)[0].State == "waiting", "nor another person's");
            Check(d.Delivery("g1", "42", ana, "aaaaaaaa", "1", "read", null) && d.Texts(ana)[0].State == "waiting", "a state it does not know changes nothing");
            d.Delivery("g1", "42", ana, "aaaaaaaa", "1", "delivered", null);
            Check(d.Texts(ana)[0].State == "delivered" && d.Texts(ana)[1].State == "waiting", "only the confirmed one is delivered");

            // Answers, unread marks, and repeats.
            Check(d.Receive("g1", "42", ana, "Ana", "d-1", "aaaaaaaa", "1", 0, "hi") && d.Receive("g1", "42", ana, "Ana", "d-1", "aaaaaaaa", "1", 0, "hi"), "both acknowledged");
            Check(d.Texts(ana).Count == 3 && d.Chats().Single() is { Unread: 1, Name: "Ana" }, "a repeat is kept once");
            Check(d.Receive("g1", "42", bo, "Bo", "d-1", "cccccccc", "1", 0, "hey") && d.Chats().Count == 2 && d.Texts(ana).Count == 3, "each person's own chat");
            d.Read(ana, d.Texts(ana)[^1].Seq);
            Check(d.Chats().Single(c => c.Member == ana).Unread == 0 && d.Chats().Single(c => c.Member == bo).Unread == 1, "read for one only");

            // A restart keeps all of it, and what was seen.
            d = New(radio, file);
            Check(d.Load() && d.Texts(ana).Count == 3 && d.Chats().Single(c => c.Member == ana).Unread == 0, "kept over a restart");
            d.Receive("g1", "42", ana, "Ana", "d-1", "aaaaaaaa", "1", 0, "hi");
            Check(d.Texts(ana).Count == 3, "a repeat after a restart too");
            Check(d.Send(ana, Id(3), "three") is null && d.Texts(ana)[^1].Seq > d.Texts(ana)[^2].Seq, "numbering goes on");
            await Settle(d, () => d.Texts(ana)[^1].State == "waiting", "sent after the restart");

            // The answer is lost: the board has it, so it is not sent again.
            radio = new Radio { List = [Place("42")], Lost = true };
            d = New(radio);
            d.Send(ana, Id(4), "lost answer");
            await Settle(d, () => d.Texts(ana)[0].State == "unsure", "unsure");
            radio.Lost = false;
            at = at.AddSeconds(20);
            await Settle(d, () => d.Texts(ana)[0].State == "waiting", "found on the board");
            Check(radio.Sent.Count == 1 && d.Texts(ana)[0].Number == "1", "not sent twice");
            // The board does not have it: sent again.
            radio = new Radio { List = [Place("42")], SendCode = "uncertain" };
            d = New(radio);
            d.Send(ana, Id(5), "never arrived");
            await Settle(d, () => d.Texts(ana)[0].State == "unsure", "unsure again");
            radio.SendCode = null;
            for (var i = 0; i < 3; i++) { at = at.AddSeconds(20); d.Work(); await Task.Delay(30); }
            await Settle(d, () => d.Texts(ana)[0].State == "waiting", "sent after all");
            Check(radio.Sent.Count == 1, "once");
            // Another chat since: nobody can say, so it is not sent again.
            radio = new Radio { List = [Place("42")], Lost = true };
            d = New(radio);
            d.Send(ana, Id(6), "which one");
            await Settle(d, () => d.Texts(ana)[0].State == "unsure", "unsure once more");
            radio.Chat = "dddddddd";
            at = at.AddSeconds(20);
            await Settle(d, () => d.Texts(ana)[0].State == "unknown", "not known");
            Check(radio.Sent.Count == 1, "and left to the person");

            // Why nothing can be sent.
            string? Why(params DirectPlace[] places) { radio.List = [.. places]; return d.Way(ana).Why; }
            Check(Why(Place("42", connected: false)) == "offline", "gateway away");
            Check(Why(Place("42", "off")) == "off" && Why(Place("42", "app")) == "app" && Why(Place("42", "unknown")) == "unknown" && Why(Place("42", "unsupported")) == "unsupported", "what the gateway says");
            Check(Why(Place("42", "ended")) == "ended" && Why() == "gone", "group ended, person gone");
            radio.Fresh = false;
            Check(Why() == "offline", "nobody is gone before the groups were read");
            radio.Fresh = true;
            Check(d.Send(ana, Id(7), "x") == "gone" && d.Texts(ana).Count == 1, "not taken");
            Check(d.People().Count == 0, "no button for someone in no group");
            // Two groups are one chat; the way is any that works, the one they wrote from first.
            Check(Why(Place("42", "off"), Place("43")) is null && d.Way(ana).Place!.Group == "43", "the group that works");
            d.Receive("g1", "44", ana, "Ana", "d-9", "eeeeeeee", "1", 0, "from the other group");
            radio.List = [Place("42"), Place("44")];
            Check(d.Way(ana).Place!.Group == "44" && d.Texts(ana).Count == 2 && d.People().Count == 1, "answers go where they wrote from");

            // Two gateways: nothing is final while one of them has not been read.
            radio = new Radio { List = [Place("42")], StatusCode = "offline" };
            d = New(radio);
            d.Send(ana, Id(20), "over the first");
            d.Receive("g2", "77", ana, "Ana", "d-1", "ffffffff", "1", 0, "over the second");
            radio.List = [];
            radio.Unread.Add("g1");
            for (var i = 0; i < 3; i++) { at = at.AddSeconds(20); d.Work(); await Task.Delay(30); }
            Check(d.Texts(ana)[0].State == "queued" && d.Way(ana).Why == "offline", "not failed before the first was read");
            radio.List = [Place("77", "off") with { Gateway = "g2" }];
            at = at.AddSeconds(20); d.Work(); await Task.Delay(30);
            Check(d.Texts(ana)[0].State == "queued", "nor because the second says off");
            radio.Unread.Clear();
            at = at.AddSeconds(20);
            await Settle(d, () => d.Texts(ana)[0] is { State: "failed", Reason: "off" }, "then it is");

            // Unsure on a gateway that went away: the next text goes over the other one.
            radio = new Radio { List = [Place("42")], Lost = true, SendCode = "something_new" };
            d = New(radio);
            d.Send(ana, Id(21), "unsure");
            await Settle(d, () => d.Texts(ana)[0].State == "unsure", "an answer it does not know is not a no");
            (radio.Lost, radio.SendCode, radio.StatusCode) = (false, null, "offline");
            d.Send(ana, Id(22), "same board");
            at = at.AddSeconds(20); d.Work(); await Task.Delay(30);
            Check(radio.Sent.Count == 1, "not past it on the same board");
            radio.List = [Place("42", connected: false), Place("77") with { Gateway = "g2" }];
            radio.StatusCode = null;
            radio.Chat = "aaaaaaaa";
            radio.StatusOff = "g1";
            at = at.AddSeconds(20);
            await Settle(d, () => d.Texts(ana)[1].State == "waiting", "over the other");
            Check(d.Texts(ana)[0].State == "unsure" && radio.Sent[^1] == "77:same board", "and the first is left alone");

            // Many people: a chat with something on its way or unread stays.
            radio = new Radio { List = [Place("42")], StatusCode = "offline" };
            d = New(radio);
            d.Send(ana, Id(23), "still to go");
            for (var i = 0; i < 100; i++)
            {
                var who = i.ToString("x64");
                d.Receive("g1", "42", who, "P" + i, "d-1", "aaaaaaaa", "1", 0, "x");
                if (i > 0) d.Read(who, long.MaxValue);
            }
            Check(d.Texts(ana).Count == 1 && d.Texts(0.ToString("x64")).Count == 1 && d.Chats().Count == DirectMessages.MaximumChats, "the oldest finished ones go");
            for (var i = 0; i < 300; i++) d.Receive("g1", "42", ana, "Ana", "n-" + i, "aaaaaaaa", (i + 1).ToString(), 0, "n");
            Check(d.Texts(ana)[0].Body == "still to go", "nor is it pushed out by answers");

            // Removed while a text waits here; and a full board is only a wait.
            radio = new Radio { List = [Place("42")], SendCode = "full" };
            d = New(radio);
            for (var i = 0; i < DirectMessages.MaximumWaiting; i++) d.Send(ana, Id(100 + i), "t" + i);
            Check(d.Send(ana, Id(200), "too many") == "full", "stops at the limit");
            await Task.Delay(50);
            Check(d.Texts(ana).All(t => t.State is "queued" or "unsure") && radio.Sent.Count == 0, "kept while the board is full");
            radio.List = [];
            at = at.AddSeconds(20);
            await Settle(d, () => d.Texts(ana).All(t => t is { State: "failed", Reason: "removed" }), "failed when removed");
            Check(d.IsLost(ana, Id(100)) && !d.IsOut(ana, Id(100)) && !d.IsLost(bo, Id(100)), "known as lost, for whom it was");
            Check(d.Texts(ana).Count == DirectMessages.MaximumWaiting, "still readable");
            // A call and the answers to one pass what waits here; the rest stays in order.
            radio = new Radio { List = [Place("42")], SendCode = "full" };
            d = New(radio);
            for (var i = 0; i < DirectMessages.MaximumWaiting; i++) d.Send(ana, Id(300 + i), "t" + i);
            Check(d.Send(ana, Id(330), "I\u2019m OK") is null && d.Send(ana, Id(331), "On my way") is null && d.Send(ana, Id(332), "Need assistance") is null && d.Send(ana, Id(333), "more") == "full", "they are also taken when much waits");
            await Task.Delay(50);
            Check(radio.Sent.Count == 0, "the board is full");
            radio.SendCode = null;
            at = at.AddSeconds(20);
            await Settle(d, () => d.Texts(ana).All(t => t.State == "waiting"), "all on the board");
            Check(radio.Sent.Take(5).SequenceEqual(["42:Need assistance", "42:I\u2019m OK", "42:On my way", "42:t0", "42:t1"]) && radio.Sent.Count == 23, "the call, then the answers, then the others as they were written");
            // The board is full with other people's texts: the next place is for the call, not for the one who tries first.
            var cy = new string('c', 64);
            string[] four = [new('0', 64), new('1', 64), new('2', 64), new('3', 64)];
            radio = new Radio { List = [Place("42"), Place("42", who: bo), Place("42", who: cy), .. four.Select(m => Place("42", who: m))], Room = 16 };
            d = New(radio);
            for (var i = 0; i < 16; i++) d.Send(four[i % 4], Id(500 + i), "t" + i);
            await Settle(d, () => radio.Sent.Count == 16 && four.All(m => d.Texts(m).All(t => t.State == "waiting")), "sixteen on the board");
            void Free() { var t = d.Texts(four[0]).First(t => t.State == "waiting"); radio.Room++; d.Delivery("g1", "42", four[0], "aaaaaaaa", t.Number!, "delivered", null); }
            d.Send(ana, Id(520), "Need assistance");
            await Settle(d, () => d.Retrying(d.Texts(ana)[0]), "no room for the call");
            d.Send(bo, Id(521), "usual");
            await Task.Delay(50);
            Check(d.Texts(bo)[0].State == "queued", "nor for another");
            at = at.AddSeconds(1);
            Free();
            d.Send(cy, Id(522), "just now");
            await Settle(d, () => d.Texts(ana)[0].State == "waiting", "the call goes at once");
            Check(radio.Sent.Count == 17 && radio.Sent[^1] == "42:Need assistance", "and nobody else before it");
            at = at.AddSeconds(20);
            Free();
            await Settle(d, () => radio.Sent.Count == 18, "then the others again");

            // One that comes while the rest is being asked about need not wait for the next round.
            radio = new Radio { List = [Place("42")], Room = 1 };
            d = New(radio);
            d.Send(ana, Id(540), "one");
            await Settle(d, () => d.Texts(ana)[0].State == "waiting", "on the board");
            radio.Asked = () => { radio.Asked = null; radio.Room = 9; d.Send(ana, Id(542), "Need assistance"); };
            at = at.AddSeconds(61);
            d.Send(ana, Id(541), "two");
            for (var i = 0; i < 100 && radio.Sent.Count < 2; i++) await Task.Delay(10);
            await Task.Delay(30);
            Check(radio.Sent.SequenceEqual(["42:one", "42:Need assistance"]), "the call at once, the other when its time comes");
            // The gateway stays away for a day.
            radio = new Radio { List = [Place("42")], StatusCode = "offline" };
            d = New(radio);
            d.Send(ana, Id(300), "old");
            at = at.AddHours(25);
            await Settle(d, () => d.Texts(ana)[0] is { State: "failed", Reason: "expired" }, "given up after a day");

            Check(d.Send(ana, Id(301), new string('x', 81)) == "invalid_text" && d.Send(ana, Id(301), " ") == "invalid_text", "80 bytes, not empty");
            for (var i = 0; i < 250; i++) d.Receive("g1", "42", ana, "Ana", "m-" + i, "aaaaaaaa", (i + 1).ToString(), 0, "m" + i);
            Check(d.Texts(ana).Count == DirectMessages.MaximumPerChat && d.Texts(ana)[^1].Body == "m249", "the newest 200");

            // A file that cannot be written: not acknowledged, and kept once when it can.
            var locked = Path.Combine(Path.GetDirectoryName(file)!, "missing", "direct-messages.json");
            d = New(radio, locked);
            Check(!d.Receive("g1", "42", ana, "Ana", "d-1", "aaaaaaaa", "1", 0, "hi") && !d.Saving, "not acknowledged");
            Check(d.Send(ana, Id(400), "x") == "not_saved" && d.Texts(ana).Count == 1, "not taken either");
            Directory.CreateDirectory(Path.GetDirectoryName(locked)!);
            Check(d.Receive("g1", "42", ana, "Ana", "d-1", "aaaaaaaa", "1", 0, "hi") && d.Saving && d.Texts(ana).Count == 1, "then acknowledged, once");
            // A damaged one is set aside.
            File.WriteAllText(file, "{\"Version\":1,");
            d = New(radio, file);
            Check(!d.Load() && File.Exists(file + ".unreadable") && d.Chats().Count == 0, "set aside");
        }
        finally { Directory.Delete(Path.GetDirectoryName(file)!, true); }
        return checks;
    }
}
