using System.Text.Json;
using TrailServer.Api.GatewayLink;

// Development Gateway link hub: message handling without a socket.
var checks = 0;
void Check(bool ok, string name) { if (!ok) throw new InvalidOperationException(name); checks++; }
var now = DateTimeOffset.Parse("2026-12-22T12:00:00Z");
var hub = new GatewayLinkHub(() => now);
string Member(char c) => new(c, 64);
JsonElement One((IReadOnlyList<string> Replies, bool KeepOpen) r) => JsonDocument.Parse(r.Replies.Single()).RootElement;
string Type((IReadOnlyList<string> Replies, bool KeepOpen) r) => One(r).GetProperty("type").GetString()!;
string Code((IReadOnlyList<string> Replies, bool KeepOpen) r) => One(r).GetProperty("code").GetString()!;

// Hello comes first; anything else first closes the link.
var c = hub.Open();
var r = hub.Handle(c, """{"type":"ping"}""", "srv");
Check(Code(r) == "hello_required" && !r.KeepOpen, "hello required");
c = hub.Open();
Check(Code(hub.Handle(c, """{"type":"hello","gateway":""}""", "srv")) == "invalid_hello", "empty gateway name refused");
c = hub.Open();
r = hub.Handle(c, """{"type":"hello","gateway":"Bench G","firmware":"trail-gw 0.1"}""", "srv");
Check(Type(r) == "welcome" && One(r).GetProperty("protocol").GetString() == "dev-0" && r.KeepOpen, "welcome");
Check(hub.Gateways().Single().Name == "Bench G", "gateway listed");

// A long firmware name is cut to 64 bytes of UTF-8 without splitting a character.
foreach (var firmware in new[] { new string('\u20AC', 22), string.Concat(Enumerable.Repeat("\U0001F600", 20)), new string('f', 80) })
{
    var fc = hub.Open();
    var fr = hub.Handle(fc, JsonSerializer.Serialize(new { type = "hello", gateway = "Long fw", firmware }), "srv");
    var kept = hub.Gateways().Single(g => g.Name == "Long fw").Firmware;
    Check(Type(fr) == "welcome" && System.Text.Encoding.UTF8.GetByteCount(kept) <= GatewayLinkHub.MaximumFirmwareBytes
        && kept.Length > 0 && firmware.StartsWith(kept, StringComparison.Ordinal) && !char.IsHighSurrogate(kept[^1]), "firmware clipped");
    hub.Close(fc);
}
Check(Type(hub.Handle(c, """{"type":"ping"}""", "srv")) == "pong", "ping");
Check(Code(hub.Handle(c, "not json", "srv")) == "invalid_json", "bad json keeps the link");

// Positions: stored per member, latest wins, bounds checked, repeats acknowledged once.
var a = Member('a');
var pos = $$"""{"type":"position","id":"p1","member":"{{a}}","name":"Sam","lat":12.3,"lon":-45.7,"heardAt":"2026-12-22T11:59:00Z","battery":80}""";
Check(Type(hub.Handle(c, pos, "srv")) == "ack", "position ack");
Check(Type(hub.Handle(c, pos.Replace("12.3", "10"), "srv")) == "ack", "repeat id acknowledged");
var sam = hub.People().Single();
Check(sam.Lat == 12.3 && sam.Battery == 80 && sam.HeardAtUtc == now.AddMinutes(-1), "repeat not applied twice");
Check(Type(hub.Handle(c, pos.Replace("\"p1\"", "\"p2\"").Replace("12.3", "12.31"), "srv")) == "ack" && hub.People().Single().Lat == 12.31, "newer position replaces");
Check(Code(hub.Handle(c, pos.Replace("\"p1\"", "\"p3\"").Replace("12.3", "91"), "srv")) == "invalid_position", "latitude bound");
Check(Code(hub.Handle(c, pos.Replace("\"p1\"", "\"p4\"").Replace(a, "ABC"), "srv")) == "invalid_member", "member id shape");
Check(Code(hub.Handle(c, pos.Replace("\"p1\"", "\"p5\"").Replace("80}", "101}"), "srv")) == "invalid_battery", "battery bound");
Check(Code(hub.Handle(c, """{"type":"position","member":"x"}""", "srv")) == "id_required", "id required");
Check(Code(hub.Handle(c, """{"type":"later","id":"u1"}""", "srv")) == "unknown_type", "unknown type");

// Group texts: newest first, 90-byte limit from Trail.
var text = $$"""{"type":"group_text","id":"t1","group":"42","member":"{{a}}","name":"Sam","text":"Back at camp"}""";
Check(Type(hub.Handle(c, text, "srv")) == "ack" && hub.Texts(10).Single().Text == "Back at camp", "text stored");
Check(Code(hub.Handle(c, text.Replace("t1", "t2").Replace("Back at camp", new string('x', 91)), "srv")) == "invalid_text", "text limit");
Check(Code(hub.Handle(c, text.Replace("t1", "t3").Replace("\"42\"", "\"g1\""), "srv")) == "invalid_group", "group id digits");

// Capacity: the oldest person makes room.
for (var i = 0; i < GatewayLinkHub.MaximumPeople + 5; i++)
{
    now = now.AddSeconds(1);
    var member = i.ToString("x64");
    hub.Handle(c, $$"""{"type":"position","id":"cap{{i}}","member":"{{member}}","name":"P{{i}}","lat":1,"lon":1}""", "srv");
}
Check(hub.People().Count == GatewayLinkHub.MaximumPeople && hub.People().All(p => p.Name != "Sam"), "people capped, oldest dropped");

// Network view: devices heard by radio node id, with signal; works without member or name (relay only).
var heard = """{"type":"heard","id":"h1","node":"0a1b2c3d","rssi":-97,"snr":6.3,"heardAt":"2026-12-22T11:58:00Z"}""";
Check(Type(hub.Handle(c, heard, "srv")) == "ack", "heard ack");
var dev = hub.Devices().Single(d => d.Node == "0a1b2c3d");
Check(dev.Member is null && dev.Name is null && dev.Rssi == -97 && dev.Snr == 6.25 && dev.Count == 1 && dev.Gateway == "Bench G", "relay-only device listed");
Check(Type(hub.Handle(c, heard, "srv")) == "ack" && hub.Devices().Single(d => d.Node == "0a1b2c3d").Count == 1, "repeat heard not counted twice");
now = now.AddSeconds(5);
Check(Type(hub.Handle(c, heard.Replace("h1", "h2").Replace("-97", "-80"), "srv")) == "ack", "second heard");
dev = hub.Devices().Single(d => d.Node == "0a1b2c3d");
Check(dev.Rssi == -80 && dev.Count == 2 && dev.ReceivedAtUtc == now, "latest signal kept, count rises");
var badCases = new (string From, string To, string Code)[] {
    ("\"0a1b2c3d\"", "\"0A1B2C3D\"", "invalid_node"), ("\"0a1b2c3d\"", "\"00000000\"", "invalid_node"), ("\"0a1b2c3d\"", "\"0a1b2c\"", "invalid_node"),
    ("-97", "-97.5", "invalid_signal"), ("-97", "5", "invalid_signal"), ("6.3", "41", "invalid_signal") };
var caseNo = 0;
foreach (var (from, to, code) in badCases)
{
    var bad = hub.Handle(c, heard.Replace("\"h1\"", "\"hb" + ++caseNo + "\"").Replace(from, to), "srv");
    Check(Code(bad) == code && bad.KeepOpen, "heard rejects " + to);
}
Check(Code(hub.Handle(c, """{"type":"heard","id":"h9","rssi":-90}""", "srv")) == "invalid_node", "heard needs a node");
Check(Code(hub.Handle(c, """{"type":"heard","id":"h10","node":"0a1b2c3e"}""", "srv")) == "invalid_signal", "heard needs rssi");
Check(Code(hub.Handle(c, """{"type":"heard","id":"h11","node":"0a1b2c3e","rssi":-90,"member":"x"}""", "srv")) == "invalid_member", "heard member shape");

// A position or text with signal fills in who the device is; a bad signal stores nothing.
var b = Member('b');
var withSignal = $$"""{"type":"position","id":"s1","member":"{{b}}","name":"Ana","lat":12.2,"lon":-45.6,"node":"0a1b2c3d","rssi":-70,"snr":9}""";
Check(Type(hub.Handle(c, withSignal, "srv")) == "ack", "position with signal");
dev = hub.Devices().Single(d => d.Node == "0a1b2c3d");
Check(dev.Member == b && dev.Name == "Ana" && dev.Rssi == -70 && dev.Count == 3, "position names the heard device");
Check(Code(hub.Handle(c, withSignal.Replace("\"s1\"", "\"s2\"").Replace("-70", "-300").Replace("12.2", "1"), "srv")) == "invalid_signal"
    && hub.People().Single(p => p.Member == b).Lat == 12.2, "bad signal does not apply the position");
Check(Type(hub.Handle(c, $$"""{"type":"group_text","id":"s3","group":"1","member":"{{b}}","name":"Ana","text":"ok","node":"0a1b2c3d","rssi":-71}""", "srv")) == "ack"
    && hub.Devices().Single(d => d.Node == "0a1b2c3d").Rssi == -71, "text with signal updates the device");
var cy = Member('c');
Check(Type(hub.Handle(c, $$"""{"type":"position","id":"s4","member":"{{cy}}","name":"Cy","lat":1,"lon":1}""", "srv")) == "ack"
    && hub.Devices().All(d => d.Member != cy), "position without node adds no device");

// Gateways seen: connected now, then remembered as disconnected.
var seenG = hub.GatewaysSeen().Single(g => g.Name == "Bench G");
Check(seenG.Connected && seenG.Messages > 10 && seenG.LastMessageUtc == now && seenG.DisconnectedAtUtc is null, "gateway seen while connected");
Check(hub.GatewaysSeen().Single(g => g.Name == "Long fw") is { Connected: false, DisconnectedAtUtc: not null }, "closed gateway remembered");

// A late resend counts, but does not replace newer signal or move someone back.
JsonElement late = One(hub.Handle(c, $$"""{"type":"position","id":"l1","member":"{{b}}","name":"Ana","lat":10,"lon":10,"heardAt":"2026-12-22T10:00:00Z","node":"0a1b2c3d","rssi":-120}""", "srv"));
dev = hub.Devices().Single(d => d.Node == "0a1b2c3d");
Check(late.GetProperty("type").GetString() == "ack" && dev.Rssi == -71 && dev.Count == 5
    && hub.People().Single(p => p.Member == b).Lat == 12.2, "late resend changes neither signal nor place");
hub.Handle(c, """{"type":"heard","id":"l2","node":"0000aaaa","rssi":-90,"heardAt":"2026-12-22T10:00:00Z"}""", "srv");
hub.Handle(c, """{"type":"heard","id":"l3","node":"0000bbbb","rssi":-90,"heardAt":"2030-01-01T00:00:00Z"}""", "srv");
Check(hub.Devices().Single(d => d.Node == "0000aaaa").LastHeardUtc == DateTimeOffset.Parse("2026-12-22T10:00:00Z"), "last heard uses the Gateway's time");
Check(hub.Devices().Single(d => d.Node == "0000bbbb").LastHeardUtc == now, "a future time counts as now");

// Another member on the same node does not inherit the old name.
hub.Handle(c, $$"""{"type":"heard","id":"m1","node":"0a1b2c3d","rssi":-70,"member":"{{cy}}"}""", "srv");
dev = hub.Devices().Single(d => d.Node == "0a1b2c3d");
Check(dev.Member == cy && dev.Name is null, "a new member does not get the old name");
Check(Code(hub.Handle(c, $$"""{"type":"position","id":"m2","member":"{{cy}}","name":"Cy","lat":2,"lon":2,"rssi":-70}""", "srv")) == "invalid_node", "rssi without node refused");

// JSON that parses but cannot be read is refused without dropping the link.
foreach (var odd in new[] { """{"type":"heard","id":"o1","node":"0000cccc","rssi":-90,"rssi":-91}""", """{"type":"heard","id":"o2","node":"0000cccc","rssi":-90,"name":"\ud800"}""" })
{
    var answer = hub.Handle(c, odd, "srv");
    Check(Code(answer) == "invalid_json" && answer.KeepOpen && hub.Devices().All(d => d.Node != "0000cccc"), "odd JSON refused, link kept");
}

// Renaming a Gateway leaves no ghosts, and the list stays bounded.
var rn = hub.Open();
for (var i = 0; i < 40; i++) hub.Handle(rn, $$"""{"type":"hello","gateway":"Name {{i}}"}""", "srv");
Check(hub.GatewaysSeen().Count(g => g.Connected && g.Name.StartsWith("Name ")) == 1 && hub.GatewaysSeen().Count <= GatewayLinkHub.MaximumGatewaysRemembered, "renamed gateway leaves no ghosts");
var twin = hub.Open();
hub.Handle(twin, """{"type":"hello","gateway":"Name 39"}""", "srv");
hub.Close(rn);
Check(hub.GatewaysSeen().Single(g => g.Name == "Name 39").Connected, "still connected while a second link uses the name");
hub.Close(twin);
Check(!hub.GatewaysSeen().Single(g => g.Name == "Name 39").Connected, "disconnected after the last link closes");

// Devices capped: the least recently heard makes room.
for (var i = 1; i <= GatewayLinkHub.MaximumDevices + 3; i++)
{
    now = now.AddSeconds(1);
    hub.Handle(c, $$"""{"type":"heard","id":"dc{{i}}","node":"{{i.ToString("x8")}}","rssi":-100}""", "srv");
}
Check(hub.Devices().Count == GatewayLinkHub.MaximumDevices && hub.Devices().All(d => d.Node != "0a1b2c3d"), "devices capped, oldest dropped");
Check(hub.Devices()[0].Node == (GatewayLinkHub.MaximumDevices + 3).ToString("x8"), "newest device first");

// A text resent after a reconnect, or by a second Gateway, is stored once.
{
    var h = new GatewayLinkHub(() => now);
    string Link(string gateway)
    {
        var link = h.Open();
        h.Handle(link, JsonSerializer.Serialize(new { type = "hello", gateway }), "srv");
        return link;
    }
    var sent = $$"""{"type":"group_text","id":"t-42-aaaa-7","group":"42","member":"{{a}}","name":"Sam","text":"At the gate","node":"0a1b2c3d","rssi":-70}""";
    var first = Link("Roof");
    Check(Type(h.Handle(first, sent, "srv")) == "ack" && Type(h.Handle(first, sent, "srv")) == "ack" && h.Texts(10).Count == 1, "text repeated on one link stored once");
    h.Close(first);
    var second = Link("Roof");
    var again = One(h.Handle(second, sent, "srv"));
    Check(again.GetProperty("type").GetString() == "ack" && again.GetProperty("id").GetString() == "t-42-aaaa-7"
        && h.Texts(10).Count == 1 && h.Devices().Single().Count == 1, "text resent after a reconnect acknowledged and stored once");
    Check(Type(h.Handle(Link("Barn"), sent.Replace("-70", "-90"), "srv")) == "ack" && h.Texts(10).Count == 1, "same text from a second Gateway stored once");
    Check(Type(h.Handle(second, sent.Replace("At the gate", "Back home"), "srv")) == "ack" && h.Texts(10).Count == 2, "new text under an old id is not lost");
    Check(Code(h.Handle(second, sent.Replace("t-42-aaaa-7", "t-x").Replace("-70", "5"), "srv")) == "invalid_signal"
        && Type(h.Handle(second, sent.Replace("t-42-aaaa-7", "t-x"), "srv")) == "ack" && h.Texts(10).Count == 3, "a refused text is not remembered");
    var place = $$"""{"type":"position","id":"p1","member":"{{a}}","name":"Sam","lat":1,"lon":1}""";
    h.Handle(second, place, "srv");
    h.Handle(Link("Roof"), place.Replace("\"lat\":1", "\"lat\":2"), "srv");
    Check(h.People().Single().Lat == 2, "a position id used again on a new link still moves the person");

    // Retention: remembered well past the texts shown, then forgotten oldest first.
    for (var i = 0; i < GatewayLinkHub.MaximumTextsRemembered - 1; i++) h.Handle(second, sent.Replace("t-42-aaaa-7", "r" + i), "srv");
    h.Handle(Link("Roof"), sent.Replace("t-42-aaaa-7", "r0"), "srv");
    Check(h.Texts(200).Count == GatewayLinkHub.MaximumTexts && h.Texts(200).All(t => t.Id != "r0"), "old text no longer shown is still remembered");
    h.Handle(second, sent, "srv");
    Check(h.Texts(1).Single().Id == "t-42-aaaa-7", "the oldest remembered text is forgotten at the limit");
}

// Closing the link removes the Gateway; positions stay for the map.
hub.Close(c);
Check(hub.Gateways().Count == 0 && hub.People().Count > 0, "close keeps positions");
Check(hub.GatewaysSeen().Single(g => g.Name == "Bench G") is { Connected: false } dg && dg.DisconnectedAtUtc == now && hub.Devices().Count > 0, "gateway marked disconnected; devices kept");
Check(hub.Handle(c, """{"type":"ping"}""", "srv").Replies.Count == 0, "closed connection ignored");

// Position ages: the Gateway repeats the last place without saying when it was heard.
{
    var at = now;
    var h = new GatewayLinkHub(() => at);
    var link = h.Open();
    h.Handle(link, """{"type":"hello","gateway":"Barn"}""", "srv");
    var n = 0;
    GatewayLinkHub.Person Place(double lat, string more = "")
    {
        h.Handle(link, $$"""{"type":"position","id":"age-{{++n}}","member":"{{a}}","name":"Sam","lat":{{lat}},"lon":1{{more}}}""", "srv");
        return h.People().Single();
    }
    Check(Place(1) is { SinceKnown: false } first && first.SinceUtc == at && !first.HeardExact && first.HeardUtc == at.AddMinutes(-12.5), "the first place may be old");
    at = at.AddMinutes(1);
    var start = at;
    Check(Place(2) is { SinceKnown: false } moved && moved.SinceUtc == at && moved.HeardUtc == at.AddMinutes(-12.5), "a change without a time may be old too");
    for (var i = 0; i < 20; i++) { at = at.AddMinutes(1); Place(2); }
    Check(h.People().Single() is { SinceKnown: false } same && same.SinceUtc == start && same.ReceivedAtUtc == at, "a repeat keeps its place's age");
    Check(h.People().Single().HeardUtc == at.AddMinutes(-12.5), "someone who sits still was heard recently, not just now");
    at = at.AddMinutes(1);
    Check(h.People().Single().HeardUtc == at.AddMinutes(-13.5), "without repeats the age grows");
    at = at.AddMinutes(-1);
    at = at.AddMinutes(10);
    Check(Place(3) is { SinceKnown: false }, "a change after a gap may be old");
    at = at.AddMinutes(1);
    Check(Place(3, ",\"heardAgo\":300") is { SinceKnown: false } kept && kept.ReceivedAtUtc == at.AddMinutes(-1), "an older report does not replace a newer one");
    at = at.AddMinutes(10);
    var here = h.People().Single().SinceUtc;
    Check(Place(3, ",\"heardAgo\":30") is { HeardExact: true } aged && aged.HeardUtc == at.AddSeconds(-30) && aged.SinceUtc == here, "heardAgo gives the age, and the place keeps its own");
    at = at.AddMinutes(1);
    Check(Place(4, ",\"heardAgo\":10") is { SinceKnown: true } went && went.SinceUtc == at.AddSeconds(-10), "a timed change");
    Check(Code(h.Handle(link, $$"""{"type":"position","id":"age-x","member":"{{a}}","name":"Sam","lat":1,"lon":1,"heardAgo":-1}""", "srv")) == "invalid_time", "heardAgo bounds");
}

// Two Gateways repeating different places for one person: the newer place stays, and it ages.
{
    var at = new DateTimeOffset(2026, 12, 23, 12, 0, 0, TimeSpan.Zero);
    var h = new GatewayLinkHub(() => at);
    var links = new[] { "g1", "g2" }.ToDictionary(g => g, _ => h.Open());
    foreach (var (g, link) in links) h.Handle(link, $$"""{"type":"hello","gateway":"{{g}}"}""", "srv");
    var n = 0;
    void From(string g, int lat) => h.Handle(links[g], $$"""{"type":"position","id":"two-{{++n}}","member":"{{a}}","name":"Sam","lat":{{lat}},"lon":1}""", "srv");
    From("g1", 1);
    From("g2", 1);
    at = at.AddMinutes(1);
    From("g1", 1);
    From("g2", 2); // g2 heard Sam move
    var moved = at;
    for (var i = 0; i < 10; i++) { at = at.AddMinutes(1); From("g1", 1); From("g2", 2); }
    Check(h.People().Single() is { Lat: 2 } two && two.SinceUtc == moved, "two gateways: the newer place stays and ages");
    at = at.AddMinutes(1);
    From("g1", 2);
    Check(h.People().Single() is { Lat: 2 } both && both.ReceivedAtUtc == at, "the same place from the other gateway is still being received");
}

// The second Gateway catches up with the same place: they have been there since the first one said so.
{
    var at = new DateTimeOffset(2026, 12, 23, 12, 0, 0, TimeSpan.Zero);
    var h = new GatewayLinkHub(() => at);
    var links = new[] { "g1", "g2" }.ToDictionary(g => g, _ => h.Open());
    foreach (var (g, link) in links) h.Handle(link, $$"""{"type":"hello","gateway":"{{g}}"}""", "srv");
    var n = 0;
    void From(string g, int lat) => h.Handle(links[g], $$"""{"type":"position","id":"late-{{++n}}","member":"{{a}}","name":"Sam","lat":{{lat}},"lon":1}""", "srv");
    for (var i = 0; i < 3; i++) { From("g1", 1); From("g2", 1); at = at.AddMinutes(1); }
    From("g1", 2);
    var moved = at;
    for (var i = 0; i < 5; i++) { at = at.AddMinutes(1); From("g2", 1); From("g1", 2); }
    at = at.AddMinutes(1);
    From("g2", 2);
    Check(h.People().Single() is { Lat: 2 } caughtUp && caughtUp.SinceUtc == moved && caughtUp.HeardUtc == at.AddMinutes(-12.5), "a later report of the same place keeps its start");
    at = at.AddMinutes(1);
    From("g1", 2);
    From("g2", 2);
    Check(h.People().Single().SinceUtc == moved, "and it stays that way");
    h.Close(links["g2"]);
    for (var i = 0; i < 5; i++) { at = at.AddMinutes(1); From("g1", 2); }
    links["g2"] = h.Open();
    h.Handle(links["g2"], """{"type":"hello","gateway":"g2"}""", "srv");
    From("g2", 1);
    Check(h.People().Single() is { Lat: 2 }, "a Gateway that comes back with an old place does not move them");
}

// Kept over a restart: positions with their age, texts, and which texts were already stored.
{
    var at = new DateTimeOffset(2026, 12, 26, 12, 0, 0, TimeSpan.Zero);
    GatewayLinkHub.Saved Copy(GatewayLinkHub x) => JsonSerializer.Deserialize<GatewayLinkHub.Saved>(JsonSerializer.Serialize(x.Save()))!;
    (GatewayLinkHub Hub, string Link) Start(GatewayLinkHub.Saved? saved)
    {
        var h = new GatewayLinkHub(() => at);
        if (saved is not null) Check(h.Restore(saved), "the saved state is usable");
        var link = h.Open();
        h.Handle(link, "{\"type\":\"hello\",\"gateway\":\"g1\"}", "srv");
        return (h, link);
    }
    string Position(string id, double lat) => $$"""{"type":"position","id":"{{id}}","member":"{{a}}","name":"Sam","lat":{{lat}},"lon":1}""";
    string TextOf(string id, string words) => $$"""{"type":"group_text","id":"{{id}}","group":"42","member":"{{a}}","name":"Sam","text":"{{words}}"}""";
    var (one, link1) = Start(null);
    one.Handle(link1, Position("p1", 1), "srv");
    one.Handle(link1, TextOf("t1", "first"), "srv");
    one.Handle(link1, TextOf("t2", "second"), "srv");
    var since = one.People().Single().SinceUtc;
    Check(one is { Changes: 3, TextChanges: 2 }, "changes counted");
    at = at.AddMinutes(1);
    var (two, link2) = Start(Copy(one));
    Check(two.People().Single() == one.People().Single(), "the position came back as it was");
    Check(two.Texts(10).Select(t => t.Text).SequenceEqual(["second", "first"]), "the texts came back, newest first");
    two.Handle(link2, TextOf("t2", "second"), "srv");
    Check(two.Texts(10).Count == 2, "a text resent after the restart is stored once");
    two.Handle(link2, Position("p2", 1), "srv");
    Check(two.People().Single().SinceUtc == since, "the same place after a restart is not a change");
    two.Handle(link2, TextOf("t3", "third"), "srv");
    Check(Copy(two).Texts[0].Text == "third" && Copy(two).TextsSeen.Count == 3, "and it is saved again");

    // A clock that was ahead must not block newer positions.
    var kept = Copy(two);
    at = at.AddDays(-2);
    var (three, link3) = Start(kept);
    three.Handle(link3, Position("p3", 5), "srv");
    Check(three.People().Single().Lat == 5, "a saved time ahead of the clock does not block the next position");
    at = at.AddDays(31);
    three.ForgetOldPositions();
    Check(three.People().Count == 0 && three.Save().Places.Count == 0 && three.Texts(10).Count == 3, "a position is forgotten after 30 days");
    Check(!new GatewayLinkHub(() => at).Restore(kept with { People = [null!] }) && !new GatewayLinkHub(() => at).Restore(new(null!, [], [], []))
        && !new GatewayLinkHub(() => at).Restore(kept with { People = [kept.People[0] with { Lat = 200 }] }), "a damaged state is refused");
}

// Positions per group: only from a Gateway whose hello says positionGroups.
{
    var at = new DateTimeOffset(2026, 12, 26, 12, 0, 0, TimeSpan.Zero);
    var h = new GatewayLinkHub(() => at);
    var n = 0;
    string Link(string name, bool named = true)
    {
        var link = h.Open();
        h.Handle(link, named ? $$"""{"type":"hello","gateway":"{{name}}","positionGroups":true}""" : $$"""{"type":"hello","gateway":"{{name}}"}""", "srv");
        return link;
    }
    (IReadOnlyList<string>, bool) Send(string link, string fields, string type = "position") =>
        h.Handle(link, $$"""{"type":"{{type}}","id":"x{{++n}}","member":"{{a}}","name":"Sam",{{fields}}}""", "srv");
    string At(double lat, string rest) => "\"lat\":" + lat + ",\"lon\":1," + rest;
    GatewayLinkHub.Person? In(string? group) => h.People().SingleOrDefault(p => p.Group == group);

    var old = Link("g1", named: false);
    Check(Type(Send(old, At(1, "\"group\":\"42\""))) == "ack" && In(null)?.Lat == 1, "an older Gateway's group is not read");
    Check(Code(Send(old, "\"group\":\"42\",\"heardAgo\":1", "position_gone")) == "unknown_type", "nor its stops");
    var other = Link("g2", named: false);
    h.Handle(other, $$"""{"type":"position","id":"o1","member":"{{b}}","name":"Ana","lat":7,"lon":1}""", "srv");
    var g1 = Link("g1");
    Check(In(null)?.Name == "Ana" && h.People().Count == 1, "with the new firmware, that Gateway's positions without a group go; another's stay");

    Check(Code(Send(g1, At(1, "\"heardAgo\":1"))) == "invalid_group" && Code(Send(g1, At(1, "\"group\":\"042\",\"heardAgo\":1"))) == "invalid_group"
        && Code(Send(g1, At(1, "\"group\":42,\"heardAgo\":1"))) == "invalid_group", "the group is needed, as decimal text");
    Check(Code(Send(g1, At(1, "\"group\":\"42\""))) == "invalid_time" && Code(Send(g1, "\"group\":\"42\"", "position_gone")) == "invalid_time", "and the age");
    Send(g1, At(1, "\"group\":\"42\",\"heardAgo\":60"));
    Send(g1, At(2, "\"group\":\"43\",\"heardAgo\":5"));
    Check(In("42") is { Lat: 1 } first && first.HeardUtc == at.AddSeconds(-60) && In("43")?.Lat == 2, "one position per group, each with its own age");

    // Stopped in one group: only that one goes, and an older position does not bring it back.
    at = at.AddSeconds(30);
    Check(Type(Send(g1, "\"group\":\"42\",\"heardAgo\":10", "position_gone")) == "ack" && In("42") is null && In("43")?.Lat == 2, "stopped in one group");
    var g3 = Link("g3");
    Send(g3, At(1, "\"group\":\"42\",\"heardAgo\":40"));
    Check(In("42") is null, "a second Gateway's older position does not bring it back");
    Send(g3, At(3, "\"group\":\"42\",\"heardAgo\":2"));
    Check(In("42")?.Lat == 3, "sharing again does");
    at = at.AddMinutes(5);
    Send(g1, "\"group\":\"42\",\"heardAgo\":310", "position_gone");
    Check(In("42")?.Lat == 3, "a repeated old stop does not remove a later position");
    Check(Type(Send(g1, "\"group\":\"99\",\"heardAgo\":1", "position_gone")) == "ack", "a stop for nothing is acknowledged");
    var same = $$"""{"type":"position","id":"same","member":"{{a}}","name":"Sam","lat":4,"lon":1,"group":"43","heardAgo":0}""";
    Check(Type(h.Handle(g1, same, "srv")) == "ack" && Type(h.Handle(g1, same.Replace("\"heardAgo\":0", "\"heardAgo\":9"), "srv")) == "ack", "the same id with another age is the same message");

    // Kept over a restart with its group; a file from before groups still loads (the checks above use it).
    var again = new GatewayLinkHub(() => at);
    Check(again.Restore(JsonSerializer.Deserialize<GatewayLinkHub.Saved>(JsonSerializer.Serialize(h.Save()))!) && again.People().SequenceEqual(h.People()), "groups are kept over a restart");

    // The groups as read: ended, gone, or no longer a member.
    GatewayCommands.Group G(string id, string state, params string[] members) => new(id, state, "G", "optional", true, 1, members.Length,
        members.Select(m => new GatewayCommands.Member(m, "x", "member", true, null)).ToArray());
    Send(g1, At(5, "\"group\":\"42\",\"heardAgo\":0"));
    Send(g1, At(5, "\"group\":\"43\",\"heardAgo\":0"));
    Send(g1, At(5, "\"group\":\"44\",\"heardAgo\":0"));
    h.KeepGroups("g1", [], at);
    Check(h.People().Count == 4, "a position received after the reading began stays");
    at = at.AddSeconds(1);
    h.KeepGroups("g2", [], at);
    Check(h.People().Count == 4, "another Gateway's groups change nothing here");
    h.KeepGroups("g1", [G("42", "active", a, b), G("43", "ended", a), G("44", "active", b)], at);
    Check(In("42") is not null && In("43") is null && In("44") is null && In(null)?.Name == "Ana", "ended and left groups go, one without a group stays");

    // Someone who is still there for one Gateway, but not for the one that runs the group.
    Send(g3, At(6, "\"group\":\"42\",\"heardAgo\":0"));
    at = at.AddSeconds(1);
    h.KeepGroups("g1", [G("42", "active", b) with { Admin = false }], at);
    Check(In("42")?.Gateway == "g3", "a Gateway that only is in the group does not decide for another");
    h.KeepGroups("g1", [G("42", "active", b)], at);
    Check(In("42") is null, "the one that runs it does");

    // Whole seconds: heard at 0.0 and sent at 0.9 with age 0; stopped at 0.5 and sent at 1.5 with age 1.
    at = at.AddSeconds(0.9);
    Send(g3, At(6, "\"group\":\"50\",\"heardAgo\":0"));
    at = at.AddSeconds(0.6);
    Send(g3, "\"group\":\"50\",\"heardAgo\":1", "position_gone");
    Check(In("50") is null, "a stop within the same second counts");

    // A repeat that looks a little older still says the Gateway goes on sending.
    Send(g3, At(6, "\"group\":\"51\",\"heardAgo\":0"));
    for (var i = 0; i < 5; i++) { at = at.AddMinutes(1); Send(g3, At(6, $"\"group\":\"51\",\"heardAgo\":{61 * (i + 1)}")); }
    at = at.AddMinutes(1);
    Send(g3, At(7, "\"group\":\"51\",\"heardAgo\":0"));
    Check(In("51") is { Lat: 7, SinceKnown: true }, "so a move after it has a known start");
}

// dev-1 (commands): only a hello with the protocol and a boot id gets a dev-1 welcome.
checks += await CommandChecks.RunAsync();
checks += await DirectChecks.RunAsync();
checks += SafetyChecks.Run() + UrgentChecks.Run();
checks += TripChecks.Run();
checks += HomeChecks.Run();
checks += SearchChecks.Run();
{
    static ServerVersion Parsed(string json) => ServerVersion.Parse(new MemoryStream(System.Text.Encoding.UTF8.GetBytes(json)));
    void Same(ServerVersion got, ServerVersion wanted, string what) { checks++; if (got != wanted) throw new Exception("Version: " + what); }
    var hash = string.Concat(Enumerable.Repeat("0123456789", 4));
    Same(Parsed($$"""{ "version": "1.0.0", "status": "dev", "commit": "{{hash}}", "date": "2026-12-28" }"""), new("1.0.0-dev", "01234567"), "from an update package");
    Same(Parsed("""{ "version": "1.0.0", "status": "test", "commit": "$Format:%H$" }"""), new("1.0.0-test", null), "straight from the source");
    Same(Parsed("""{ "version": "1.4.2", "status": "demo" }"""), new("1.4.2-demo", null), "a demo");
    Same(Parsed("""{ "version": "2.10.3", "status": "release" }"""), new("2.10.3", null), "a release");
    foreach (var bad in new[] { "", "null", "[]", "{}", """{ "version": "1.0", "status": "dev" }""", """{ "version": "1.0.0" }""", """{ "version": "1.0.0", "status": "beta" }""", """{ "version": "1.0.0-dev", "status": "dev" }""", """{ "version": "1.0.0<b>", "status": "dev" }""", """{ "version": 1, "status": "dev" }""" }) Same(Parsed(bad), ServerVersion.Unknown, bad);
    Same(ServerVersion.Read(() => throw new FileNotFoundException()), ServerVersion.Unknown, "no file");
}
checks += GatewayChecks.Run();

Console.WriteLine($"GATEWAY_LINK_RESULT=PASS checks={checks}");
