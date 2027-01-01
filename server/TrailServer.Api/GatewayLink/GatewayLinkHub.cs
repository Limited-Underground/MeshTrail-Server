using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace TrailServer.Api.GatewayLink;

// Development Gateway link (docs/contracts/gateway-link-dev.md): plain JSON
// messages from a Trail gateway build over a LAN WebSocket. LiveStore keeps positions and
// texts in a file; what the network view shows is in memory and a restart forgets it.
public sealed class GatewayLinkHub
{
    public const string Protocol = "dev-0";
    public const string CommandProtocol = "dev-1"; // commands and events (docs/contracts/gateway-link-dev.md)
    public const int MaximumMessageBytes = 8192;
    public const int MaximumPeople = 256;
    public const int MaximumTexts = 200;
    public const int MaximumNameBytes = 32;
    public const int MaximumTextBytes = 90;
    public const int MaximumFirmwareBytes = 64;
    public const int MaximumDevices = 512;
    public const int MaximumGatewaysRemembered = GatewayBook.Maximum;
    public const int MaximumTextsRemembered = 4096;
    private const int RememberedIds = 1024;
    private const int MaximumPlaces = 4 * MaximumPeople;

    private readonly object _gate = new();
    private readonly Func<DateTimeOffset> _now;
    // One position per member and group. Group is null from a Gateway that does not name it.
    private readonly Dictionary<(string Member, string? Group), Person> _people = [];
    // The last place each Gateway sent for each person, to tell a repeat from a change.
    private readonly Dictionary<(string Gateway, string Member, string? Group), Place> _places = [];
    // When someone stopped sharing in a group, so an older position from a second Gateway does not bring
    // them back. In memory: a Gateway says it again after every welcome.
    private readonly Dictionary<(string Member, string Group), DateTimeOffset> _stops = [];
    // Each Gateway's groups as last read, to notice a position that no longer belongs.
    private readonly Dictionary<string, IReadOnlyList<GatewayCommands.Group>> _groups = new(StringComparer.Ordinal);
    private readonly LinkedList<GroupText> _texts = new();
    // Texts already stored, for every link and Gateway, so a text resent after a
    // reconnect (or heard by two Gateways) is stored once. Always saved with
    // the texts: remembering ids longer than the texts would lose a resent text.
    private readonly HashSet<SeenText> _textsSeen = new();
    private readonly Queue<SeenText> _textsSeenOrder = new();
    private long _changes, _textChanges;
    private readonly Dictionary<string, Connection> _connections = new(StringComparer.Ordinal);
    private readonly Dictionary<string, Device> _devices = new(StringComparer.Ordinal);
    private readonly Dictionary<string, GatewaySeen> _gatewaysSeen = new(StringComparer.Ordinal);

    private readonly Dictionary<string, (DateTimeOffset Since, DateTimeOffset Hello)> _gone = new(StringComparer.Ordinal); // per Gateway: Connection.GoneSince, and when it said hello

    private readonly GatewayCommands? _commands;
    private readonly DirectMessages? _direct; // null: private texts are off, and a gateway is not told otherwise
    private readonly Alarms? _alarms;
    private readonly Trips? _trips;
    private readonly ReadyChecks? _ready;
    private readonly GatewayBook? _book; // null: every Gateway may use the link
    private readonly GatewayKeys? _keys; // of the secure link
    private readonly Func<TimeSpan> _running; // counted, so it does not change with the clock

    public GatewayLinkHub(Func<DateTimeOffset>? now = null, GatewayCommands? commands = null, DirectMessages? direct = null, Alarms? alarms = null, Func<TimeSpan>? running = null, Trips? trips = null, GatewayBook? book = null, GatewayKeys? keys = null, ReadyChecks? ready = null)
    {
        (_direct, _alarms, _trips, _book, _keys, _ready) = (direct, alarms, trips, book, keys, ready);
        _now = now ?? (() => DateTimeOffset.UtcNow);
        var (at, ticks) = (_now(), Stopwatch.GetTimestamp());
        _running = running ?? (now is null ? () => Stopwatch.GetElapsedTime(ticks) : () => _now() - at);
        _commands = commands;
    }

    // Who said hello on a link. Hello counts the hellos, so a new one can be told from the last.
    public sealed record Session(string Name, string? Boot, int Hello, bool Direct = false);

    public Session? SessionOf(string connection)
    {
        lock (_gate) return _connections.TryGetValue(connection, out var c) && c.Info is not null ? new(c.Info.Name, c.Boot, c.Hellos, c.Direct) : null;
    }

    public sealed record Person(string Member, string Name, double Lat, double Lon,
        DateTimeOffset? HeardAtUtc, DateTimeOffset ReceivedAtUtc, int? Battery, string Gateway,
        // When the person was first known to be in this place. False: it may have been long before that.
        DateTimeOffset SinceUtc, bool SinceKnown,
        // The Gateway was already sending this person's positions when the place changed.
        bool Changed,
        string? Group = null)
    {
        // When the Gateway last heard this position from the person. Without a time from the Gateway this
        // is the earliest it can have been: a board repeats a position until it is 12.5 minutes old, and
        // even a changed one may be old (a second group's position, once the first group's is gone).
        public DateTimeOffset HeardUtc => HeardAtUtc is { } heard ? LastHeard(heard, ReceivedAtUtc) : ReceivedAtUtc - RepeatedFor;
        public bool HeardExact => HeardAtUtc is not null;
    }
    public sealed record GroupText(string Id, string Group, string Member, string Name, string Text,
        DateTimeOffset ReceivedAtUtc, string Gateway);
    public sealed record GatewayInfo(string Name, string Firmware, DateTimeOffset ConnectedAtUtc, DateTimeOffset LastMessageUtc);

    // Network view: every Gateway seen since the server started, and every device
    // a Gateway heard. A device is keyed by its Trail radio node id, so devices from
    // groups the server cannot read still show (relay only); member and name are
    // filled in when the Gateway knows them. Never a MAC, BLE or USB address.
    public sealed record Device(string Node, string? Member, string? Name, int Rssi, double? Snr,
        DateTimeOffset LastHeardUtc, DateTimeOffset ReceivedAtUtc, string Gateway, int Count);
    public sealed record GatewaySeen(string Name, string Firmware, bool Connected, DateTimeOffset FirstConnectedUtc,
        DateTimeOffset LastMessageUtc, DateTimeOffset? DisconnectedAtUtc, long Messages,
        // Its positions name their group (hello said positionGroups).
        bool PositionGroups = false,
        // When it came back after being gone for a while, or for a time nobody knows because the server was off.
        // Until it has had time to hear people again, nobody is "not heard".
        DateTimeOffset? BackUtc = null,
        // Its link, or its last one, was the secure one.
        bool Secure = false);
    private sealed record Signal(string Node, int Rssi, double? Snr);
    public sealed record SeenText(string Id, string Group, string Member, string Text);
    public sealed record SavedPlace(string Gateway, string Member, Place Place, string? Group = null);
    public sealed record Saved(IReadOnlyList<Person> People, IReadOnlyList<SavedPlace> Places,
        IReadOnlyList<GroupText> Texts, IReadOnlyList<SeenText> TextsSeen);

    private sealed class Connection
    {
        public GatewayInfo? Info;
        public Action? Cut; // closes the socket
        public bool Secure; // came in on the TLS port
        public bool Over; // being closed: nothing more is taken from it
        public string? Boot; // set only for a dev-1 gateway
        public bool PositionGroups;
        public bool Direct; // private texts, agreed in hello and welcome
        public int Hellos;
        public DateTimeOffset GoneSince; // the last this Gateway sent before it connected
        public readonly Queue<string> Seen = new();
        public readonly HashSet<string> SeenSet = new(StringComparer.Ordinal);
    }

    public string Open(Action? cut = null, bool secure = false)
    {
        var id = Guid.NewGuid().ToString("N");
        lock (_gate) _connections[id] = new Connection { Cut = cut, Secure = secure };
        return id;
    }

    // Closes every link of a Gateway. The board then connects again by itself, unless the book says it may not.
    public bool Cut(string gateway)
    {
        Action?[] links;
        lock (_gate) links = _connections.Values.Where(c => c.Info?.Name == gateway).Select(End).ToArray();
        foreach (var cut in links) cut?.Invoke(); // not under the lock: closing a link comes back here
        return links.Length > 0;
    }

    // Its key was withdrawn. A link on the plain port does not hang on the key.
    public void CutSecure(string gateway)
    {
        Action?[] links;
        lock (_gate) links = _connections.Values.Where(c => c.Secure && c.Info?.Name == gateway).Select(End).ToArray();
        foreach (var cut in links) cut?.Invoke();
    }

    private static Action? End(Connection connection) { connection.Over = true; return connection.Cut; }

    // Its groups no longer say who is reached through it.
    public void ForgetGroups(string gateway) { lock (_gate) _groups.Remove(gateway); }

    public void Close(string connection)
    {
        lock (_gate)
        {
            if (!_connections.Remove(connection, out var closed) || closed.Info is null) return;
            MarkGone(closed.Info.Name, _now());
        }
    }

    // A Gateway name is disconnected once no open link uses it.
    private void MarkGone(string name, DateTimeOffset now)
    {
        if (_connections.Values.Any(c => c.Info?.Name == name)) return;
        if (_gatewaysSeen.TryGetValue(name, out var seen))
            _gatewaysSeen[name] = seen with { Connected = false, DisconnectedAtUtc = now };
        _book?.Leave(name);
    }

    public IReadOnlyList<GatewaySeen> GatewaysSeen()
    {
        lock (_gate) return _gatewaysSeen.Values.OrderByDescending(g => g.Connected).ThenByDescending(g => g.LastMessageUtc).ToArray();
    }

    private static readonly TimeSpan GoneForAWhile = TimeSpan.FromMinutes(2);
    // A short break is not worth a bar, and after a start of the server a Gateway needs a moment to find it.
    private static readonly TimeSpan BreakAllowed = TimeSpan.FromSeconds(20), StartAllowed = TimeSpan.FromSeconds(60);
    private static readonly TimeSpan HearsAgainAfter = TimeSpan.FromMinutes(10);
    private static readonly TimeSpan PlacesMatterFor = TimeSpan.FromHours(24);

    // Radio. LostUtc: since when no Gateway is connected; null while one is, or while there never was one.
    // SinceStart: none came since the server started, so it may be longer. Part: Gateways that are gone while
    // another one is connected, when they gave someone's place in the last day.
    public sealed record RadioStatus(DateTimeOffset? LostUtc, bool SinceStart, IReadOnlyList<GatewayGone> Part);
    public sealed record GatewayGone(string Name, DateTimeOffset SinceUtc);

    public RadioStatus Radio()
    {
        lock (_gate)
        {
            var (now, running) = (_now(), _running());
            var connected = Connected();
            // A time after now is from before the clock was set back.
            DateTimeOffset? Gone(string name) => _gatewaysSeen.TryGetValue(name, out var seen)
                ? seen.DisconnectedAtUtc is { } at && (at > now || now - at >= BreakAllowed) ? (at > now ? now : at) : null
                : running >= StartAllowed ? now - running : null;
            if (connected.Count == 0)
            {
                if (_gatewaysSeen.Count == 0)
                    return new((_people.Count > 0 || _texts.Count > 0) && running >= StartAllowed ? now - running : null, true, []);
                var last = _gatewaysSeen.Values.MaxBy(g => g.DisconnectedAtUtc)!;
                return new(Gone(last.Name), false, []);
            }
            var part = _people.Values.Where(p => !connected.Contains(p.Gateway) && _book?.Knows(p.Gateway) != false && now - p.ReceivedAtUtc <= PlacesMatterFor).Select(p => p.Gateway).Distinct()
                .Select(name => (Name: name, Since: Gone(name))).Where(g => g.Since is not null).Select(g => new GatewayGone(g.Name, g.Since!.Value)).ToArray();
            return new(null, false, part);
        }
    }

    private HashSet<string> Connected() => _connections.Values.Where(c => c.Info is not null).Select(c => c.Info!.Name).ToHashSet(StringComparer.Ordinal);

    // Whether a Gateway can say that someone was not heard: it is connected, and was not off until just now.
    // A time later than now is from before the clock was set back, and says nothing.
    public bool Hears(string gateway)
    {
        lock (_gate)
            return Connected().Contains(gateway) && !(_gatewaysSeen.GetValueOrDefault(gateway)?.BackUtc is { } back && _now() - back is var since && since >= TimeSpan.Zero && since < HearsAgainAfter);
    }

    // Whether any Gateway this person is reached through can say so: one that runs a group they are in,
    // or, when no group is known, the one that sent this position. groups: count only these, for the open pages,
    // which must not learn that there are others.
    public bool Hears(Person person, IReadOnlySet<string>? groups = null)
    {
        lock (_gate)
        {
            var through = _groups.Where(g => g.Value.Any(x => x.State == "active" && groups?.Contains(x.Id) != false && x.Members?.Any(m => m.Key == person.Member) == true)).Select(g => g.Key).ToArray();
            return (through.Length > 0 ? through : [person.Gateway]).Any(Hears);
        }
    }

    public IReadOnlyList<Device> Devices()
    {
        lock (_gate) return _devices.Values.OrderByDescending(d => d.LastHeardUtc).ThenBy(d => d.Node, StringComparer.Ordinal).ToArray();
    }

    public IReadOnlyList<GatewayInfo> Gateways()
    {
        lock (_gate) return _connections.Values.Where(c => c.Info is not null).Select(c => c.Info!).ToArray();
    }

    public IReadOnlyList<Person> People()
    {
        lock (_gate) return _people.Values.OrderBy(p => p.Name, StringComparer.OrdinalIgnoreCase).ToArray();
    }

    public IReadOnlyList<GroupText> Texts(int limit)
    {
        lock (_gate) return _texts.Take(Math.Clamp(limit, 1, MaximumTexts)).ToArray();
    }

    // ---- kept over a restart (LiveStore) ----

    // A position nobody has sent again for this long is forgotten, so someone who left is not shown for ever.
    public static readonly TimeSpan PositionsKeptFor = TimeSpan.FromDays(30);

    // Goes up with every stored position or text; TextChanges with texts only.
    public long Changes { get { lock (_gate) return _changes; } }
    public long TextChanges { get { lock (_gate) return _textChanges; } }

    public Saved Save()
    {
        lock (_gate)
            return new(_people.Values.ToArray(), _places.Select(p => new SavedPlace(p.Key.Gateway, p.Key.Member, p.Value, p.Key.Group)).ToArray(),
                _texts.ToArray(), _textsSeenOrder.ToArray());
    }

    // Before the first link opens. False, with nothing applied, when the saved state is not usable.
    public bool Restore(Saved saved)
    {
        if (saved.People is null || saved.Places is null || saved.Texts is null || saved.TextsSeen is null
            || saved.People.Count > MaximumPeople || saved.Texts.Count > MaximumTexts || saved.TextsSeen.Count > MaximumTextsRemembered
            || !saved.People.All(p => p is { Gateway: not null } && ValidMember(p.Member) && ValidName(p.Name)
                && p.Lat is >= -90 and <= 90 && p.Lon is >= -180 and <= 180 && (p.Group is null || GatewayCommands.ValidGroup(p.Group)))
            || !saved.Places.All(p => p is { Gateway: not null, Place: not null } && ValidMember(p.Member))
            || !saved.Texts.All(t => t is { Id: not null, Group: not null, Text: not null, Gateway: not null } && ValidMember(t.Member) && ValidName(t.Name))
            || !saved.TextsSeen.All(t => t is { Id: not null, Group: not null, Member: not null, Text: not null })) return false;
        lock (_gate)
        {
            foreach (var p in saved.People) _people[(p.Member, p.Group)] = p;
            foreach (var p in saved.Places)
                if (_people.ContainsKey((p.Member, p.Group)) && _places.Count < MaximumPlaces) _places[(p.Gateway, p.Member, p.Group)] = p.Place;
            foreach (var text in saved.Texts) _texts.AddLast(text);
            foreach (var seen in saved.TextsSeen)
                if (_textsSeen.Add(seen)) _textsSeenOrder.Enqueue(seen);
        }
        ForgetOldPositions();
        return true;
    }

    public void ForgetOldPositions()
    {
        lock (_gate)
        {
            var old = _people.Values.Where(p => _now() - p.ReceivedAtUtc > PositionsKeptFor).ToArray();
            foreach (var person in old) Forget(person);
        }
    }

    private void Forget(Person person)
    {
        _people.Remove((person.Member, person.Group));
        foreach (var place in _places.Keys.Where(k => k.Member == person.Member && k.Group == person.Group).ToArray()) _places.Remove(place);
        _changes++;
    }

    // A Gateway's groups were read. Positions for a group that is over, or for someone no longer in it, go,
    // also when a second Gateway in the group sent them. One received after the reading began stays, because the
    // person may have joined since, and the groups are read once more.
    public void KeepGroups(string gateway, IReadOnlyList<GatewayCommands.Group> groups, DateTimeOffset readFrom)
    {
        lock (_gate)
        {
            _groups[gateway] = groups;
            if (_groups.Count > MaximumGatewaysRemembered)
            {
                var connected = Connected();
                _groups.Remove(_groups.Keys.Where(name => name != gateway).OrderBy(connected.Contains).First());
            }
            var again = false;
            foreach (var p in _people.Values.Where(p => p.Group is not null && Over(groups, p.Member, p.Group, p.Gateway == gateway)).ToArray())
                if (p.ReceivedAtUtc < readFrom) Forget(p); else again = true;
            if (again) _commands?.ReadAgain(gateway);
        }
    }

    // own: the Gateway that sent the position. Another one may only say what it knows for sure: the group
    // ended, or it runs the group and the person is not in it.
    private static bool Over(IReadOnlyList<GatewayCommands.Group> groups, string member, string group, bool own)
    {
        if (groups.FirstOrDefault(g => g.Id == group) is not { } known || known.State == "left") return own;
        return known.State != "active" || ((own || known.Admin) && known.Members is { Count: > 0 } members && members.All(m => m.Key != member));
    }

    // Handles one text frame and returns the replies to send, in order.
    // KeepOpen false means the connection must close after the replies.
    public (IReadOnlyList<string> Replies, bool KeepOpen) Handle(string connection, string message, string serverName)
    {
        try
        {
            return HandleMessage(connection, message, serverName);
        }
        catch (Exception error) when (error is InvalidOperationException or ArgumentException)
        {
            // JSON that parses but cannot be read: a repeated key or a broken \u escape.
            // Fields are read before anything is stored, so nothing was applied.
            return ([Error(null, "invalid_json")], Hello(connection) is not null);
        }
    }

    private (IReadOnlyList<string> Replies, bool KeepOpen) HandleMessage(string connection, string message, string serverName)
    {
        JsonObject body;
        try
        {
            body = JsonNode.Parse(message) as JsonObject ?? throw new JsonException();
        }
        catch (JsonException)
        {
            return ([Error(null, "invalid_json")], Hello(connection) is not null);
        }

        var type = Text(body, "type");
        var id = Text(body, "id");
        lock (_gate)
        {
            if (!_connections.TryGetValue(connection, out var state) || state.Over) return ([], false);
            var now = _now();
            if (type == "hello")
            {
                var gateway = Text(body, "gateway");
                string? owner = null;
                if (state.Secure && (owner = _keys?.NameOf(Text(body, "key"))) is null) return ([Error(null, "key_refused")], false);
                if (!ValidName(gateway)) return ([Error(id, "invalid_hello")], false);
                // Its name comes from its key. On the plain port a name that belongs to a key is not taken.
                if (owner is not null) gateway = owner;
                else if (_keys?.Moved(gateway!) == true || _book?.Find(gateway!) is { Moved: true }) return ([Error(id, "not_allowed")], false);
                var firmware = Text(body, "firmware") ?? "";
                firmware = ClipUtf8(firmware, MaximumFirmwareBytes);
                var boot = Text(body, "protocol") == CommandProtocol && Text(body, "boot") is { Length: 8 } start && start.All(char.IsAsciiHexDigitLower) ? start : null;
                if (_book?.Enter(gateway!, firmware, boot, Connected().Concat(_keys?.Entries.Select(k => k.Name) ?? []).ToHashSet(StringComparer.Ordinal)) == false) return ([Error(id, "not_allowed")], false);
                if (owner is not null)
                {
                    _keys!.Used(owner);
                    _book?.Move(owner);
                    // The new link takes the place of the old one. Closed elsewhere: closing a link comes back here.
                    foreach (var old in _connections.Values.Where(c => c != state && c.Info?.Name == owner && !c.Over).ToArray())
                        if (End(old) is { } cut) _ = Task.Run(cut);
                }
                var oldName = state.Info?.Name;
                state.Info = new GatewayInfo(gateway!, firmware, now, now);
                // dev-1 needs both fields; anything else gets the plain dev-0 link.
                state.Boot = _commands is null ? null : boot;
                state.Hellos++;
                state.PositionGroups = body["positionGroups"] is JsonValue names && names.TryGetValue<bool>(out var named) && named;
                state.Direct = state.Secure && _direct is not null && state.Boot is not null && body["directMessages"] is JsonValue offers && offers.TryGetValue<bool>(out var offered) && offered;
                // Its older positions had no group, so nobody could say who may see them. It sends the current ones again.
                if (state.PositionGroups)
                    foreach (var p in _people.Values.Where(p => p.Group is null && p.Gateway == gateway).ToArray()) Forget(p);
                if (oldName is not null && oldName != gateway) MarkGone(oldName, now);
                // A link that dropped again at once may not have brought the kept texts yet; then it is as if it never was there.
                var heardLast = _gatewaysSeen.TryGetValue(gateway!, out var earlier) ? earlier.LastMessageUtc : DateTimeOffset.MinValue;
                state.GoneSince = _gone.TryGetValue(gateway!, out var last) && heardLast - last.Hello < KeptTextsFor ? last.Since : heardLast;
                _gone[gateway!] = (state.GoneSince, now);
                _gatewaysSeen[gateway!] = _gatewaysSeen.TryGetValue(gateway!, out var before)
                    ? before with { Firmware = firmware, Connected = true, LastMessageUtc = now, DisconnectedAtUtc = null, Messages = before.Messages + 1, PositionGroups = state.PositionGroups, Secure = state.Secure,
                        BackUtc = !before.Connected && now - before.DisconnectedAtUtc >= GoneForAWhile ? now : before.BackUtc }
                    : new GatewaySeen(gateway!, firmware, true, now, now, null, 1, state.PositionGroups, _people.Count > 0 ? now : null, state.Secure);
                if (_gatewaysSeen.Count > MaximumGatewaysRemembered)
                    _gatewaysSeen.Remove(_gatewaysSeen.Values.Where(g => !g.Connected).MinBy(g => g.LastMessageUtc)?.Name ?? "");
                foreach (var name in _gone.Keys.Where(name => !_gatewaysSeen.ContainsKey(name)).ToArray()) _gone.Remove(name);
                var welcome = new JsonObject { ["type"] = "welcome", ["server"] = serverName, ["protocol"] = state.Boot is null ? Protocol : CommandProtocol };
                if (state.Direct) welcome["directMessages"] = true;
                return ([Json(welcome)], true);
            }
            if (state.Info is null) return ([Error(id, "hello_required")], false);
            state.Info = state.Info with { LastMessageUtc = now };
            // Count and time are on the Gateways page, so private texts and answers to the admin's commands change neither.
            var counts = type is not ("result" or "direct_text") && !(type == "event" && Text(body, "event") is { } about && about.StartsWith("direct.", StringComparison.Ordinal));
            if (counts && _gatewaysSeen.TryGetValue(state.Info.Name, out var seenNow))
                _gatewaysSeen[state.Info.Name] = seenNow with { LastMessageUtc = now, Messages = seenNow.Messages + 1 };
            if (type == "ping") return ([Json(new JsonObject { ["type"] = "pong" })], true);

            if (type == "result" && state.Boot is not null)
            {
                _commands!.OnResult(connection, id, body); // a result is not acknowledged
                return ([], true);
            }

            if (id is null || id.Length is 0 or > 64) return ([Error(null, "id_required")], true);
            // Private texts and how far they got: DirectMessages drops repeats itself, and nothing is acknowledged before it is written.
            if (state.Direct && type == "direct_text")
                return ([DirectOverLink.OnText(_direct!, _alarms, _trips, state.Info.Name, id, body, ValidName, WaitedSince(state, now)) ? Ack(id) : Error(id, "not_saved")], true);
            if (state.Direct && type == "event" && Text(body, "event") == "direct.delivery")
                return ([DirectOverLink.OnDelivery(_direct!, state.Info.Name, body) ? Ack(id) : Error(id, "not_saved")], true);
            // A repeat is acknowledged, not applied twice. Texts are checked server-wide in
            // ApplyText; other ids only per link, because a Gateway may reuse them after a restart.
            if (type != "group_text" && state.SeenSet.Contains(id)) return ([Ack(id)], true);

            var error = type switch
            {
                "position" => ApplyPosition(body, now, state.Info.Name, state.PositionGroups),
                "position_gone" when state.PositionGroups => ApplyGone(body, now),
                "group_text" => ApplyText(body, id, now, state.Info.Name, WaitedSince(state, now)),
                "heard" => ApplyHeard(body, now, state.Info.Name),
                "event" when state.Boot is not null => _commands!.OnEvent(connection, id, Text(body, "event"), Text(body, "group"), Text(body, "name")),
                _ => "unknown_type",
            };
            // No answer: a board drops a message that is answered with an error, and sends one without an answer again.
            if (error == NotSaved) return ([], true);
            if (error is not null) return ([Error(id, error)], true);
            if (type == "group_text") return ([Ack(id)], true);
            state.SeenSet.Add(id);
            state.Seen.Enqueue(id);
            if (state.Seen.Count > RememberedIds) state.SeenSet.Remove(state.Seen.Dequeue());
            return ([Ack(id)], true);
        }
    }

    private GatewayInfo? Hello(string connection)
    {
        lock (_gate) return _connections.TryGetValue(connection, out var c) ? c.Info : null;
    }

    public sealed record Place(double Lat, double Lon, DateTimeOffset SinceUtc, bool SinceKnown, bool Changed, DateTimeOffset ReceivedAtUtc);

    private static readonly TimeSpan PositionGap = TimeSpan.FromMinutes(3);

    // Trail firmware, kSharedStalePinMs: older positions are not repeated.
    private static readonly TimeSpan RepeatedFor = TimeSpan.FromMinutes(12.5);

    private string? ApplyPosition(JsonObject body, DateTimeOffset now, string gateway, bool named)
    {
        var group = named ? Text(body, "group") : null;
        var member = Text(body, "member");
        var name = Text(body, "name");
        if (!ValidMember(member) || !ValidName(name)) return "invalid_member";
        if (!Number(body, "lat", out var lat) || !Number(body, "lon", out var lon)
            || lat is < -90 or > 90 || lon is < -180 or > 180) return "invalid_position";
        if (named && !GatewayCommands.ValidGroup(group)) return "invalid_group";
        if (!ReadHeard(body, now, out var heard) || (named && heard is null)) return "invalid_time";
        int? battery = null;
        if (body.ContainsKey("battery"))
        {
            if (!Number(body, "battery", out var b) || b is < 0 or > 100) return "invalid_battery";
            battery = (int)b;
        }
        var signalError = ReadSignal(body, required: false, out var signal);
        if (signalError is not null) return signalError;
        if (signal is not null) RecordDevice(signal, member, name, heard, now, gateway);
        if (group is not null && _stops.TryGetValue((member!, group), out var stopped) && stopped <= now && LastHeard(heard, now) < stopped) return null;
        // A late resend must not move someone back to an older place. One kept from when the clock was ahead blocks nothing.
        var key = (member!, group);
        if (_people.TryGetValue(key, out var known) && known.ReceivedAtUtc <= now
            && LastHeard(known.HeardAtUtc, known.ReceivedAtUtc) > LastHeard(heard, now))
        {
            // Whole seconds make a repeat look a little older; it still says the Gateway goes on sending this place.
            if (_places.TryGetValue((gateway, member!, group), out var kept) && kept.Lat == Math.Round(lat, 7) && kept.Lon == Math.Round(lon, 7))
                _places[(gateway, member!, group)] = kept with { ReceivedAtUtc = now };
            return null;
        }
        if (!_people.ContainsKey(key) && _people.Count >= MaximumPeople)
            Forget(_people.Values.MinBy(p => p.ReceivedAtUtc)!);
        lat = Math.Round(lat, 7);
        lon = Math.Round(lon, 7);
        // Since when they are in this place. The Gateway repeats the last position every minute,
        // so the same place again is not a change. The start is known only for a change that came with a
        // time while this Gateway was sending this person's positions; otherwise it may be earlier.
        var last = _places.GetValueOrDefault((gateway, member!, group));
        var changed = last is not null && now - last.ReceivedAtUtc <= PositionGap;
        var place = last is not null && last.Lat == lat && last.Lon == lon ? last with { ReceivedAtUtc = now }
            : new Place(lat, lon, LastHeard(heard, now), changed && heard is not null, changed, now);
        var other = known is not null && known.Gateway != gateway ? known : null;
        var otherCurrent = other is not null && now - other.ReceivedAtUtc <= PositionGap;
        var same = other is not null && other.Lat == lat && other.Lon == lon;
        // The same place from two Gateways: they have been there since the first of them said so.
        if (same && otherCurrent && other!.SinceUtc < place.SinceUtc)
            place = place with { SinceUtc = other.SinceUtc, SinceKnown = other.SinceKnown, Changed = other.Changed };
        _places[(gateway, member!, group)] = place;
        if (_places.Count > MaximumPlaces) _places.Remove(_places.MinBy(p => p.Value.ReceivedAtUtc).Key);
        _changes++;
        var next = new Person(member!, name!, lat, lon, heard, now, battery, gateway, place.SinceUtc, place.SinceKnown, place.Changed, group);
        // Without a time, another Gateway's repeat of an older place, or a first place that may be old
        // while the other Gateway's is current, does not replace what is shown.
        if (heard is null && other is not null
            && ((other.HeardExact && other.HeardUtc > next.HeardUtc)
                || (!same && (place.SinceUtc < other.SinceUtc || (other.Changed && !place.Changed && otherCurrent))))) return null;
        _people[key] = next;
        if (group is not null && _groups.TryGetValue(gateway, out var groups) && Over(groups, member!, group, own: true)) _commands?.ReadAgain(gateway);
        return null;
    }

    // Ages come in whole seconds, so a position can look up to a second newer than it was.
    private static readonly TimeSpan WholeSecond = TimeSpan.FromSeconds(1);

    // The member stopped sharing in one group. A position heard after that stays.
    private string? ApplyGone(JsonObject body, DateTimeOffset now)
    {
        var (member, group) = (Text(body, "member"), Text(body, "group"));
        if (!ValidMember(member)) return "invalid_member";
        if (!GatewayCommands.ValidGroup(group)) return "invalid_group";
        if (!ReadHeard(body, now, out var heard) || heard is null) return "invalid_time";
        var stopped = LastHeard(heard, now);
        var key = (member!, group!);
        if (!_stops.TryGetValue(key, out var before) || before < stopped || before > now)
        {
            _stops[key] = stopped;
            if (_stops.Count > MaximumPeople) _stops.Remove(_stops.MinBy(s => s.Value).Key);
        }
        if (_people.TryGetValue((member!, group), out var known) && (known.HeardUtc <= stopped + WholeSecond || known.ReceivedAtUtc > now)) Forget(known);
        return null;
    }

    // heardAt, or heardAgo for a Gateway without a clock. False when either is there but not usable.
    private static bool ReadHeard(JsonObject body, DateTimeOffset now, out DateTimeOffset? heard)
    {
        heard = null;
        if (Text(body, "heardAt") is { } text)
        {
            if (!DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var parsed)) return false;
            heard = parsed.ToUniversalTime();
        }
        if (!body.ContainsKey("heardAgo")) return true;
        if (heard is not null || !Number(body, "heardAgo", out var ago) || ago is < 0 or > 315_360_000) return false;
        heard = now.AddSeconds(-ago);
        return true;
    }

    private const string NotSaved = "not_saved";

    // Right after it connects a Gateway sends the texts it kept while the link was away. It does not say how old they
    // are: only that they came after what it sent last. The first time since the server started, nothing is known.
    public static readonly TimeSpan KeptTextsFor = TimeSpan.FromSeconds(20);
    private static DateTimeOffset? WaitedSince(Connection state, DateTimeOffset now) => now - state.Info!.ConnectedAtUtc < KeptTextsFor ? state.GoneSince : null;

    private string? ApplyText(JsonObject body, string id, DateTimeOffset now, string gateway, DateTimeOffset? waitedSince)
    {
        var member = Text(body, "member");
        var name = Text(body, "name");
        var group = body["group"]?.ToString();
        var text = Text(body, "text");
        if (!ValidMember(member) || !ValidName(name)) return "invalid_member";
        if (string.IsNullOrEmpty(group) || group.Length > 20 || !group.All(char.IsAsciiDigit)) return "invalid_group";
        if (string.IsNullOrEmpty(text) || Encoding.UTF8.GetByteCount(text) > MaximumTextBytes) return "invalid_text";
        var signalError = ReadSignal(body, required: false, out var signal);
        if (signalError is not null) return signalError;
        // The content is part of the key: if a sender's numbering ever starts again, a new
        // text under an old id is stored rather than lost.
        var key = new SeenText(id, group, member!, text);
        if (_textsSeen.Contains(key)) return null;
        if (_alarms is not null && Alarms.IsCall(text))
        {
            // Written before the text counts as seen or is acknowledged. Otherwise a crash could lose the alarm,
            // and the text that comes again would be dropped as a repeat. The alarm shows meanwhile, and counts once.
            _alarms.Raise(gateway, group, member!, name!, id, isPrivate: false);
            if (!_alarms.Save()) return NotSaved;
        }
        // The same for "Out" and "Back".
        if (_trips is not null && !_trips.Text(member!, name!, group + " " + id, text, waitedSince)) return NotSaved;
        _alarms?.Heard(group, member!, name!, text, isPrivate: false);
        _ready?.Text(group, member!, name!, text, waitedSince);
        _textsSeen.Add(key);
        _textsSeenOrder.Enqueue(key);
        if (_textsSeenOrder.Count > MaximumTextsRemembered) _textsSeen.Remove(_textsSeenOrder.Dequeue());
        _texts.AddFirst(new GroupText(id, group, member!, name!, text, now, gateway));
        if (signal is not null) RecordDevice(signal, member, name, null, now, gateway);
        if (_texts.Count > MaximumTexts) _texts.RemoveLast();
        _changes++;
        _textChanges++;
        return null;
    }

    // A device the Gateway heard: radio node id and signal, member and name when known.
    private string? ApplyHeard(JsonObject body, DateTimeOffset now, string gateway)
    {
        var signalError = ReadSignal(body, required: true, out var signal);
        if (signalError is not null) return signalError;
        var member = Text(body, "member");
        var name = Text(body, "name");
        if ((body.ContainsKey("member") && !ValidMember(member)) || (body.ContainsKey("name") && !ValidName(name))) return "invalid_member";
        if (!ReadTime(body, out var heard)) return "invalid_time";
        RecordDevice(signal!, member, name, heard, now, gateway);
        return null;
    }

    // node: the Trail frame's source node id, 8 lowercase hex characters (32 bits, not zero).
    // rssi: whole dBm, -200 to 0. snr: dB, -40 to 40, optional.
    private static string? ReadSignal(JsonObject body, bool required, out Signal? signal)
    {
        signal = null;
        if (!body.ContainsKey("node"))
            return required || body.ContainsKey("rssi") || body.ContainsKey("snr") ? "invalid_node" : null;
        var node = Text(body, "node");
        if (node is not { Length: 8 } || !node.All(char.IsAsciiHexDigitLower) || node == "00000000") return "invalid_node";
        if (!Number(body, "rssi", out var rssi) || rssi != Math.Floor(rssi) || rssi is < -200 or > 0) return "invalid_signal";
        double? snr = null;
        if (body.ContainsKey("snr"))
        {
            if (!Number(body, "snr", out var s) || s is < -40 or > 40) return "invalid_signal";
            snr = Math.Round(s * 4) / 4;
        }
        signal = new Signal(node, (int)rssi, snr);
        return null;
    }

    private static bool ReadTime(JsonObject body, out DateTimeOffset? heard)
    {
        heard = null;
        var heardText = Text(body, "heardAt");
        if (heardText is null) return !body.ContainsKey("heardAt");
        if (!DateTimeOffset.TryParse(heardText, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var parsed)) return false;
        heard = parsed.ToUniversalTime();
        return true;
    }

    private void RecordDevice(Signal signal, string? member, string? name, DateTimeOffset? heard, DateTimeOffset now, string gateway)
    {
        var lastHeard = LastHeard(heard, now);
        if (_devices.TryGetValue(signal.Node, out var before))
        {
            // A late resend counts, but does not replace a newer signal or name.
            if (lastHeard < before.LastHeardUtc)
            {
                _devices[signal.Node] = before with { Count = before.Count + 1 };
                return;
            }
            var sameMember = member is null || before.Member is null || member == before.Member;
            _devices[signal.Node] = new Device(signal.Node, member ?? before.Member, name ?? (sameMember ? before.Name : null),
                signal.Rssi, signal.Snr, lastHeard, now, gateway, before.Count + 1);
            return;
        }
        if (_devices.Count >= MaximumDevices) _devices.Remove(_devices.Values.MinBy(d => d.LastHeardUtc)!.Node);
        _devices[signal.Node] = new Device(signal.Node, member, name, signal.Rssi, signal.Snr, lastHeard, now, gateway, 1);
    }

    // The Gateway's own time when it sent one, never later than when the server got the message.
    private static DateTimeOffset LastHeard(DateTimeOffset? heard, DateTimeOffset received) =>
        heard is { } time && time < received ? time : received;

    private static bool ValidMember(string? member) =>
        member is { Length: 64 } && member.All(char.IsAsciiHexDigitLower);

    public static bool ValidName(string? name) =>
        !string.IsNullOrWhiteSpace(name) && Encoding.UTF8.GetByteCount(name) <= MaximumNameBytes
        && !name.Any(char.IsControl);

    private static string? Text(JsonObject body, string key) =>
        body[key] is JsonValue value && value.TryGetValue<string>(out var text) ? text : null;

    private static bool Number(JsonObject body, string key, out double result)
    {
        result = 0;
        return body[key] is JsonValue value && value.TryGetValue(out result) && double.IsFinite(result);
    }

    // Cuts a string to at most maxBytes of UTF-8 without splitting a character.
    private static string ClipUtf8(string value, int maxBytes)
    {
        if (Encoding.UTF8.GetByteCount(value) <= maxBytes) return value;
        int used = 0, end = 0;
        while (end < value.Length)
        {
            var step = char.IsSurrogatePair(value, end) ? 2 : 1;
            var bytes = Encoding.UTF8.GetByteCount(value.AsSpan(end, step));
            if (used + bytes > maxBytes) break;
            used += bytes;
            end += step;
        }
        return value[..end];
    }

    private static string Ack(string id) => Json(new JsonObject { ["type"] = "ack", ["id"] = id });
    private static string Error(string? id, string code) => Json(new JsonObject { ["type"] = "error", ["id"] = id, ["code"] = code });
    private static string Json(JsonObject value) => value.ToJsonString();
}
