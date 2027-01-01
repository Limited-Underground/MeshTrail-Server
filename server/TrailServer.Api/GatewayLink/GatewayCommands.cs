using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace TrailServer.Api.GatewayLink;

// Runs a gateway's groups over the dev-1 link: sends commands, matches results, and keeps
// what the board last said about its groups. Contract: Trail docs/firmware/GATEWAY_LINK_COMMANDS.md.
// The board is the truth; this is a copy, in memory, read again after every welcome.
// Only the sent texts and the events are kept over a restart (LiveStore).
// Invite codes only pass through to the caller. They are never kept or logged.
public sealed class GatewayCommands
{
    public const int MaximumGroups = 4;
    public const int MaximumMembers = 6;       // the gateway included
    public const int MaximumTextBytes = 80;
    public const int MaximumLabelBytes = 47;
    public const int MaximumCommandBytes = 1000;
    private const int MaximumSent = 200;
    private const int MaximumEvents = 50;
    private const int MaximumGateways = GatewayBook.Maximum;
    private const int MaximumEventIds = 1024;

    public sealed record Timing(TimeSpan Resend, TimeSpan GiveUp, TimeSpan RefreshRetry, TimeSpan RosterAge)
    {
        public static readonly Timing Default = new(TimeSpan.FromSeconds(10), TimeSpan.FromSeconds(35),
            TimeSpan.FromSeconds(5), TimeSpan.FromSeconds(15));
    }

    public sealed record Member(string Key, string Name, string Role, bool? Connected, DateTimeOffset? LastHeardUtc,
        Signal? Signal = null,
        // Whether private texts reach them, as the gateway says it; null when it does not.
        string? Direct = null);
    // The last message the board received directly from the member. AtUtc is null when the board gave no age.
    public sealed record Signal(int Rssi, double? Snr, DateTimeOffset? AtUtc);
    public sealed record Group(string Id, string State, string? Name, string? Rule, bool Admin, long? Version,
        int? MemberCount, IReadOnlyList<Member>? Members);
    public sealed record View(string Name, string Boot, bool Connected, IReadOnlyList<string> Unsupported,
        IReadOnlyList<Group>? Groups, DateTimeOffset? ReadAtUtc,
        // Direct: its hello offered private texts. Fresh: the groups were read since it connected.
        bool Direct = false, bool Fresh = false);
    public sealed record SentText(string Id, string Gateway, string Group, string Text, DateTimeOffset AtUtc, string? Boot,
        string? Number, bool Uncertain, int? SentTo, int? NoPair, int? Delivered, int? Total, int? Failed);
    public sealed record GroupEvent(DateTimeOffset AtUtc, string Gateway, string Event, string Group, string? Name);

    // Code is null when the board said ok. "offline", "no_answer" and "uncertain" can also come from the server.
    public sealed record Outcome(string? Code, JsonObject? Result)
    {
        public bool Ok => Code is null;
    }

    private sealed class Pending(string id)
    {
        public readonly string Id = id;
        public readonly TaskCompletionSource<JsonObject> Result = new(TaskCreationOptions.RunContinuationsAsynchronously);
    }

    private sealed record Link(string Connection, string Boot, Func<string, Task> Send, bool Direct);

    private sealed class Gateway(string name)
    {
        public readonly string Name = name;
        // Newest last. An older one stays as the fallback: a board that reconnects can leave a
        // half-open link behind, and two boards can be given the same name.
        public readonly List<Link> Links = [];
        public string Boot = "";
        public bool Direct, Fresh;
        public string? Connection => Links.LastOrDefault()?.Connection;
        public Func<string, Task>? Send => Links.LastOrDefault()?.Send;
        public TaskCompletionSource LinkChanged = NewSignal();
        public readonly Turns Turn = new(); // the board runs commands one at a time
        public int Waiting;
        public Pending? Pending;
        public readonly HashSet<string> Unsupported = new(StringComparer.Ordinal);
        public IReadOnlyList<Group>? Groups;
        public DateTimeOffset? ReadAtUtc;
        public bool Refreshing, RefreshAgain;
    }

    private static readonly HashSet<string> Changing = new(StringComparer.Ordinal)
        { "group.create", "group.remove", "group.send", "group.end", "group.forget", "direct.send" };

    private readonly object _gate = new();
    private readonly Func<DateTimeOffset> _now;
    private readonly Timing _timing;
    private readonly Dictionary<string, Gateway> _gateways = new(StringComparer.Ordinal);
    private readonly LinkedList<SentText> _sent = new();
    private readonly LinkedList<GroupEvent> _events = new();
    private readonly Queue<string> _eventIds = new();
    private readonly HashSet<string> _eventIdSet = new(StringComparer.Ordinal);
    private long _changes;

    // Called after a gateway's groups were read: its name, the groups, and when the reading began.
    // Never under this class's lock: the hub calls OnEvent under its own.
    public Action<string, IReadOnlyList<Group>, DateTimeOffset>? GroupsRead { get; set; }

    // The same, but only the first time after it connected.
    public Action<string>? Connected { get; set; }

    public GatewayCommands(Func<DateTimeOffset>? now = null, Timing? timing = null)
    {
        _now = now ?? (() => DateTimeOffset.UtcNow);
        _timing = timing ?? Timing.Default;
    }

    private static TaskCompletionSource NewSignal() => new(TaskCreationOptions.RunContinuationsAsynchronously);

    // ---- the link ----

    // Called after a dev-1 welcome went out. The newest link with a name is the one used.
    public void Attach(string connection, string name, string boot, Func<string, Task> send, bool direct = false)
    {
        lock (_gate)
        {
            foreach (var other in _gateways.Values)
                if (other.Name != name) Drop(other, connection);
            if (!_gateways.TryGetValue(name, out var gateway))
            {
                if (_gateways.Count >= MaximumGateways
                    && _gateways.Values.FirstOrDefault(g => g.Connection is null && g.Waiting == 0) is { } old) _gateways.Remove(old.Name);
                _gateways[name] = gateway = new Gateway(name);
            }
            gateway.Links.RemoveAll(l => l.Connection == connection);
            gateway.Links.Add(new Link(connection, boot, send, direct));
            Use(gateway);
        }
        Refresh(name);
    }

    // Taken off the list on the admin screen. Not while it is connected or something waits for it.
    public void Forget(string name)
    {
        lock (_gate)
            if (_gateways.GetValueOrDefault(name) is { Links.Count: 0, Waiting: 0 }) _gateways.Remove(name);
    }

    public void Detach(string connection)
    {
        string[] fellBack;
        lock (_gate)
            fellBack = _gateways.Values.Where(g => Drop(g, connection) && g.Send is not null).Select(g => g.Name).ToArray();
        foreach (var name in fellBack) Refresh(name);
    }

    // True when the link in use went.
    private static bool Drop(Gateway gateway, string connection)
    {
        var used = gateway.Connection == connection;
        gateway.Links.RemoveAll(l => l.Connection == connection);
        if (used) Use(gateway);
        return used;
    }

    // The hub got something that does not fit the groups as last read.
    public void ReadAgain(string gateway) => Refresh(gateway);

    // Moves to the newest link, if any, and wakes a command that is waiting.
    private static void Use(Gateway gateway)
    {
        if (gateway.Links.LastOrDefault() is { } link)
        {
            gateway.Boot = link.Boot;
            gateway.Direct = link.Direct;
            gateway.Fresh = false;
            gateway.Unsupported.Clear();
        }
        gateway.LinkChanged.TrySetResult();
        gateway.LinkChanged = NewSignal();
    }

    public void OnResult(string connection, string? id, JsonObject body)
    {
        lock (_gate)
            foreach (var gateway in _gateways.Values)
                if (gateway.Connection == connection && gateway.Pending is { } pending && pending.Id == id)
                    pending.Result.TrySetResult(body);
    }

    // An event says something changed; the lists are then read again. Returns an error code or null.
    public string? OnEvent(string connection, string id, string? kind, string? group, string? name)
    {
        string? gatewayName = null;
        lock (_gate)
        {
            if (!ValidGroup(group)) return "invalid_group";
            foreach (var gateway in _gateways.Values)
                if (gateway.Connection == connection) gatewayName = gateway.Name;
            if (gatewayName is not null && _eventIdSet.Add(id))
            {
                _eventIds.Enqueue(id);
                if (_eventIds.Count > MaximumEventIds) _eventIdSet.Remove(_eventIds.Dequeue());
                if (kind is "member.joined" or "member.left" or "group.ended")
                {
                    _events.AddFirst(new GroupEvent(_now(), gatewayName, kind, group!, ValidText(name, 32) ? name : null));
                    if (_events.Count > MaximumEvents) _events.RemoveLast();
                    _changes++;
                }
            }
        }
        if (gatewayName is not null) Refresh(gatewayName);
        return null;
    }

    // ---- what the admin screen shows ----

    public IReadOnlyList<View> Views()
    {
        lock (_gate)
            return _gateways.Values.Select(g => new View(g.Name, g.Boot, g.Send is not null,
                g.Unsupported.Order(StringComparer.Ordinal).ToArray(), g.Groups, g.ReadAtUtc, g.Direct, g.Fresh)).ToArray();
    }

    public IReadOnlyList<SentText> Sent() { lock (_gate) return _sent.ToArray(); }

    public IReadOnlyList<GroupEvent> Events() { lock (_gate) return _events.ToArray(); }

    // Kept over a restart (LiveStore). Changes goes up when either list does.
    // EventIds stops an event resent after the restart from showing twice.
    public sealed record Saved(IReadOnlyList<SentText> Sent, IReadOnlyList<GroupEvent> Events, IReadOnlyList<string> EventIds);

    public long Changes { get { lock (_gate) return _changes; } }

    public Saved Save() { lock (_gate) return new(_sent.ToArray(), _events.ToArray(), _eventIds.ToArray()); }

    public static bool Usable(Saved saved) =>
        saved is { Sent.Count: <= MaximumSent, Events.Count: <= MaximumEvents, EventIds.Count: <= MaximumEventIds }
        && saved.Sent.All(s => s is { Id: not null, Gateway: not null, Group: not null, Text: not null })
        && saved.EventIds.All(id => id is not null)
        && saved.Events.All(e => e is { Gateway: not null, Event: not null, Group: not null });

    public void Restore(Saved saved)
    {
        lock (_gate)
        {
            foreach (var sent in saved.Sent) _sent.AddLast(sent);
            foreach (var e in saved.Events) _events.AddLast(e);
            foreach (var id in saved.EventIds)
                if (_eventIdSet.Add(id)) _eventIds.Enqueue(id);
        }
    }

    // "Last heard" and "connected" only move when the roster is read, so an open admin screen keeps it fresh.
    public void RefreshIfOld()
    {
        string[] old;
        lock (_gate)
            old = _gateways.Values.Where(g => g.Send is not null && !g.Refreshing
                && (g.ReadAtUtc is null || _now() - g.ReadAtUtc > _timing.RosterAge)).Select(g => g.Name).ToArray();
        foreach (var name in old) Refresh(name);
    }

    // ---- commands ----

    // Checks a command's fields the way the contract does. Null when it can be sent.
    public static string? Check(string command, IReadOnlyDictionary<string, string> fields)
    {
        string? Field(string key) => fields.GetValueOrDefault(key);
        var allowed = command switch
        {
            "group.list" => Array.Empty<string>(),
            "group.create" => ["name", "rule"],
            "group.invite" => ["group", "label"],
            "group.roster" or "group.end" or "group.forget" => ["group"],
            "group.remove" => ["group", "member"],
            "group.send" => ["group", "text"],
            "group.delivery" => ["group", "number"],
            _ => null,
        };
        if (allowed is null) return "unknown_command";
        if (fields.Keys.Any(k => !allowed.Contains(k))) return "invalid_field";
        if (allowed.Contains("group") && !ValidGroup(Field("group"))) return "invalid_group";
        return command switch
        {
            "group.create" when !ValidText(Field("name"), MaximumLabelBytes) => "invalid_name",
            "group.create" when Field("rule") is not ("off" or "optional" or "required") => "invalid_rule",
            "group.invite" when Field("label") is { } label && !ValidText(label, MaximumLabelBytes) => "invalid_label",
            "group.remove" when Field("member") is not { Length: 64 } member || !member.All(char.IsAsciiHexDigitLower) => "invalid_member",
            "group.send" when !ValidText(Field("text"), MaximumTextBytes) => "invalid_text",
            "group.delivery" when Field("number") is not { Length: > 0 and <= 20 } number || !number.All(char.IsAsciiDigit) => "invalid_number",
            _ => null,
        };
    }

    public async Task<Outcome> RunAsync(string gatewayName, string command, IReadOnlyDictionary<string, string> fields)
    {
        if (Check(command, fields) is { } problem) return new Outcome(problem, null);
        var outcome = await SendAsync(gatewayName, command, fields);
        if (command == "group.send" && (outcome.Ok || outcome.Code == "uncertain")) RecordSent(gatewayName, fields, outcome);
        if (command == "group.delivery" && outcome.Ok) RecordDelivery(gatewayName, fields, outcome.Result!);
        if ((Changing.Contains(command) && command != "group.send") || outcome.Code is "uncertain" or "not_found" or "refused" or "not_admin")
            Refresh(gatewayName);
        return outcome;
    }

    // For DirectOverLink only. The admin API's commands go through Check, which does not know these.
    internal async Task<(string? Code, JsonObject? Result)> RunDirectAsync(string gatewayName, string command, Dictionary<string, string> fields, int? order = null)
    {
        var outcome = await SendAsync(gatewayName, command, fields, order);
        if (outcome.Code is "not_found" or "refused" or "not_admin") Refresh(gatewayName);
        return (outcome.Code, outcome.Result);
    }

    private async Task<Outcome> SendAsync(string gatewayName, string command, IReadOnlyDictionary<string, string> fields, int? order = null)
    {
        // A call and its answers go before what waits, and are not turned away because much does.
        var turn = order ?? SendOrder.Of(fields.GetValueOrDefault("text"));
        Gateway gateway;
        lock (_gate)
        {
            if (!_gateways.TryGetValue(gatewayName, out gateway!) || gateway.Send is null) return new Outcome("offline", null);
            if (gateway.Unsupported.Contains(command)) return new Outcome("unsupported", null);
            if (gateway.Waiting >= (turn == SendOrder.Usual ? 8 : 16)) return new Outcome("busy", null);
            gateway.Waiting++;
        }
        await gateway.Turn.WaitAsync(turn);
        try
        {
            var pending = new Pending("c-" + Guid.NewGuid().ToString("N"));
            var message = new JsonObject { ["type"] = "command", ["id"] = pending.Id, ["command"] = command };
            foreach (var (key, value) in fields) message[key] = value;
            var json = message.ToJsonString();
            if (Encoding.UTF8.GetByteCount(json) > MaximumCommandBytes) return new Outcome("invalid", null);
            lock (_gate) gateway.Pending = pending;
            var answer = await ExchangeAsync(gateway, pending, json, Changing.Contains(command), command.StartsWith("direct.", StringComparison.Ordinal));
            if (answer.Code == "unsupported") lock (_gate) gateway.Unsupported.Add(command);
            return answer;
        }
        finally
        {
            lock (_gate) { gateway.Pending = null; gateway.Waiting--; }
            gateway.Turn.Release();
        }
    }

    // Sends, and sends again with the same id after 10 s or a new link. The board repeats the result
    // instead of the work. That memory ends when the board restarts (a new boot), so a change that
    // was already sent is then unknown and never sent again.
    private async Task<Outcome> ExchangeAsync(Gateway gateway, Pending pending, string json, bool changing, bool direct)
    {
        var giveUp = Task.Delay(_timing.GiveUp);
        string? sentBoot = null;
        while (true)
        {
            Func<string, Task>? send;
            string boot;
            Task linkChanged;
            bool offered;
            lock (_gate) { send = gateway.Send; boot = gateway.Boot; linkChanged = gateway.LinkChanged.Task; offered = gateway.Direct || !direct; }
            // A private text goes only over a link that offers them, also when it is sent again on a new one.
            if (!offered && send is not null) return new Outcome(sentBoot is null ? "offline" : changing ? "uncertain" : "no_answer", null);
            if (sentBoot is not null && changing && send is not null && boot != sentBoot) return new Outcome("uncertain", null);
            var resend = Task.Delay(Timeout.InfiniteTimeSpan);
            if (send is not null)
            {
                sentBoot ??= boot;
                try { await send(json); }
                catch (Exception) { /* the link is going away; wait for the next one */ }
                resend = Task.Delay(_timing.Resend);
            }
            else if (sentBoot is null) return new Outcome("offline", null);
            var first = await Task.WhenAny(pending.Result.Task, giveUp, linkChanged, resend);
            if (pending.Result.Task.IsCompletedSuccessfully) return Read(pending.Result.Task.Result);
            if (first == giveUp) return new Outcome(changing ? "uncertain" : "no_answer", null);
        }
    }

    private static Outcome Read(JsonObject result)
    {
        if (result["ok"] is JsonValue ok && ok.TryGetValue<bool>(out var yes) && yes) return new Outcome(null, result);
        var code = Text(result, "code");
        return new Outcome(code is { Length: > 0 and <= 32 } && code.All(c => char.IsAsciiLetterLower(c) || c == '_') ? code : "invalid_result", null);
    }

    // ---- reading the board's groups ----

    private void Refresh(string gatewayName)
    {
        lock (_gate)
        {
            if (!_gateways.TryGetValue(gatewayName, out var gateway)) return;
            if (gateway.Refreshing) { gateway.RefreshAgain = true; return; }
            gateway.Refreshing = true;
        }
        _ = Task.Run(() => RefreshLoopAsync(gatewayName));
    }

    private async Task RefreshLoopAsync(string gatewayName)
    {
        for (var failures = 0; ;)
        {
            bool done;
            try { done = await ReadGroupsAsync(gatewayName); }
            catch (Exception error) when (error is InvalidOperationException or ArgumentException or FormatException) { done = false; }
            if (!done) failures++;
            lock (_gate)
            {
                if (!_gateways.TryGetValue(gatewayName, out var gateway)) return;
                var again = gateway.RefreshAgain;
                gateway.RefreshAgain = false;
                if (gateway.Send is null || (!again && (done || failures >= 5))) { gateway.Refreshing = false; return; }
                if (again) failures = 0;
            }
            if (!done) await Task.Delay(_timing.RefreshRetry);
        }
    }

    private async Task<bool> ReadGroupsAsync(string gatewayName)
    {
        var began = _now();
        string? link;
        lock (_gate) link = _gateways.GetValueOrDefault(gatewayName)?.Connection;
        var none = new Dictionary<string, string>();
        var list = await SendAsync(gatewayName, "group.list", none);
        if (list.Code == "unsupported") return true;
        if (!list.Ok || list.Result!["groups"] is not JsonArray rows) return false;
        var groups = new List<Group>();
        foreach (var row in rows.OfType<JsonObject>().Take(MaximumGroups))
        {
            var id = Text(row, "group");
            var state = Text(row, "state");
            if (!ValidGroup(id) || state is not ("active" or "ended" or "left")) return false;
            var group = new Group(id!, state, Text(row, "name"), Text(row, "rule"), Flag(row, "admin") ?? false,
                Whole(row, "version"), (int?)Whole(row, "members"), null);
            if (state != "left")
            {
                var roster = await SendAsync(gatewayName, "group.roster", new Dictionary<string, string> { ["group"] = id! });
                if (roster.Code == "not_found") return false; // gone since the list was read
                if (roster.Ok) group = WithRoster(group, roster.Result!);
                else if (roster.Code != "unsupported") return false;
            }
            groups.Add(group);
        }
        var first = false;
        lock (_gate)
            if (_gateways.TryGetValue(gatewayName, out var gateway))
            {
                gateway.Groups = groups;
                gateway.ReadAtUtc = _now();
                first = !gateway.Fresh && link is not null && gateway.Connection == link;
                gateway.Fresh |= first;
            }
        GroupsRead?.Invoke(gatewayName, groups, began);
        if (first) Connected?.Invoke(gatewayName);
        return true;
    }

    private Group WithRoster(Group group, JsonObject roster)
    {
        var now = _now();
        var members = new List<Member>();
        foreach (var row in (roster["members"] as JsonArray ?? []).OfType<JsonObject>().Take(MaximumMembers))
        {
            var key = Text(row, "member");
            var name = Text(row, "name");
            if (key is not { Length: 64 } || !key.All(char.IsAsciiHexDigitLower) || string.IsNullOrEmpty(name)) continue;
            // Battery and device type are reserved in the contract and not sent yet.
            DateTimeOffset? Ago(string field) => Whole(row, field) is { } ago and >= 0 and < 315_360_000 ? now.AddSeconds(-ago) : null;
            var signal = Whole(row, "rssi") is { } rssi and >= -200 and < 0
                ? new Signal((int)rssi, row["snr"] is JsonValue s && s.TryGetValue<double>(out var snr) && snr is >= -40 and <= 40 ? snr : null, Ago("signalAgo")) : null;
            members.Add(new Member(key, name, Text(row, "role") == "admin" ? "admin" : "member", Flag(row, "connected"), Ago("heardAgo"), signal, Text(row, "direct")));
        }
        return group with
        {
            Name = Text(roster, "name") ?? group.Name, Rule = Text(roster, "rule") ?? group.Rule,
            State = Text(roster, "state") is "active" or "ended" ? Text(roster, "state")! : group.State,
            Version = Whole(roster, "version") ?? group.Version, MemberCount = members.Count, Members = members,
        };
    }

    // ---- texts sent from the admin screen ----

    private void RecordSent(string gatewayName, IReadOnlyDictionary<string, string> fields, Outcome outcome)
    {
        var r = outcome.Result;
        lock (_gate)
        {
            _sent.AddFirst(new SentText(Guid.NewGuid().ToString("N"), gatewayName, fields["group"], fields["text"], _now(),
                _gateways.GetValueOrDefault(gatewayName)?.Boot, r is null ? null : Text(r, "number"), !outcome.Ok,
                r is null ? null : (int?)Whole(r, "sentTo"), r is null ? null : (int?)Whole(r, "noPair"), null, null, null));
            if (_sent.Count > MaximumSent) _sent.RemoveLast();
            _changes++;
        }
    }

    private void RecordDelivery(string gatewayName, IReadOnlyDictionary<string, string> fields, JsonObject result)
    {
        if (fields["number"] == "0") return; // how far the group's end went, not a text
        lock (_gate)
        {
            for (var node = _sent.First; node is not null; node = node.Next)
            {
                var text = node.Value;
                if (text.Gateway != gatewayName || text.Group != fields["group"] || text.Number != fields["number"]) continue;
                node.Value = text with
                {
                    Delivered = (int?)Whole(result, "delivered"), Total = (int?)Whole(result, "total"),
                    Failed = (int?)Whole(result, "failed"), NoPair = (int?)Whole(result, "noPair") ?? text.NoPair,
                };
                _changes++;
                return;
            }
        }
    }

    // ---- small readers ----

    public static bool ValidGroup(string? group) =>
        group is { Length: > 0 and <= 20 } && group[0] != '0' && group.All(char.IsAsciiDigit)
        && ulong.TryParse(group, NumberStyles.None, CultureInfo.InvariantCulture, out var number) && number != 0;

    private static bool ValidText(string? text, int maximumBytes) =>
        !string.IsNullOrWhiteSpace(text) && Encoding.UTF8.GetByteCount(text) <= maximumBytes && !text.Any(char.IsControl);

    private static string? Text(JsonObject body, string key) =>
        body[key] is JsonValue value && value.TryGetValue<string>(out var text) ? text : null;

    private static bool? Flag(JsonObject body, string key) =>
        body[key] is JsonValue value && value.TryGetValue<bool>(out var flag) ? flag : null;

    private static long? Whole(JsonObject body, string key) =>
        body[key] is JsonValue value && value.TryGetValue<long>(out var number) ? number : null;
}
