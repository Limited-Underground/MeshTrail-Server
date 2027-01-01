using System.Collections.Concurrent;
using System.Text;
using System.Text.Json.Nodes;

namespace TrailServer.Api.GatewayLink;

// Private texts over the gateway link: the "Direct messages" part of Trail
// docs/firmware/GATEWAY_LINK_COMMANDS.md (Trail PR #719). A gateway offers them in its hello, and only on a
// link where it has checked this server's certificate; without that offer nothing here is used. The commands
// are known only in this file.
public sealed class DirectOverLink(GatewayCommands commands) : IDirectGateway
{
    private const int MaximumReceivedBytes = 320; // the contract says 80; a little more is kept, not lost
    private readonly ConcurrentDictionary<string, SemaphoreSlim> _turns = new(StringComparer.Ordinal);

    // One at a time per gateway, so they never fill the queue that group commands use too. A call and its answers do
    // not wait here: the one before them may itself be waiting behind group commands.
    private async Task<(string? Code, JsonObject? Result)> RunAsync(string gateway, string command, Dictionary<string, string> fields, int? order = null)
    {
        var turn = (order ?? SendOrder.Of(fields.GetValueOrDefault("text"))) == SendOrder.Usual ? _turns.GetOrAdd(gateway, _ => new SemaphoreSlim(1, 1)) : null;
        if (turn is not null) await turn.WaitAsync();
        try
        {
            if (commands.Views().FirstOrDefault(v => v.Name == gateway) is not { Connected: true } view) return ("offline", null);
            return view.Direct ? await commands.RunDirectAsync(gateway, command, fields, order) : ("unsupported", null);
        }
        finally { turn?.Release(); }
    }

    public IReadOnlyList<DirectPlace> Places() =>
        (from view in commands.Views()
         from g in view.Groups ?? []
         where g.Admin && (g.State is "active" or "ended")
         from m in g.Members ?? []
         where m.Role != "admin" && m.Connected is not null // the gateway itself
         select new DirectPlace(view.Name, g.Id, m.Key, m.Name, view.Connected,
             g.State == "ended" ? "ended"
             : !view.Direct || view.Unsupported.Contains("direct.send") ? "unsupported"
             : m.Direct is "ready" or "off" or "app" ? m.Direct : "unknown")).ToArray();

    public bool IsRead(string gateway) => commands.Views().Any(v => v.Name == gateway && v.Connected && v.Fresh);

    public async Task<(string? Code, string? Direct, string? Chat, long LastSent)> StatusAsync(string gateway, string group, string member, int order)
    {
        var (code, r) = await RunAsync(gateway, "direct.status", new() { ["group"] = group, ["member"] = member }, order);
        if (code is not null) return (code, null, null, 0);
        var chat = Text(r!, "chat");
        // The roster said ready; the event that it changed can be lost.
        if (Text(r!, "direct") != "ready") commands.ReadAgain(gateway);
        return ValidChat(chat) && long.TryParse(Text(r!, "lastSent"), out var last) && last >= 0 ? (null, Text(r!, "direct"), chat, last)
            : chat is null ? (null, Text(r!, "direct"), null, 0) : ("invalid_result", null, null, 0);
    }

    public async Task<(string? Code, string? Number)> SendAsync(string gateway, string group, string member, string chat, string text)
    {
        var (code, r) = await RunAsync(gateway, "direct.send", new() { ["group"] = group, ["member"] = member, ["chat"] = chat, ["text"] = text });
        return code is not null ? (code, null) : Text(r!, "number") is { } number && ValidNumber(number) ? (null, number) : ("invalid_result", null);
    }

    public async Task<(string? Code, string? State, string? Reason)> DeliveryAsync(string gateway, string group, string member, string chat, string number)
    {
        var (code, r) = await RunAsync(gateway, "direct.delivery",
            new() { ["group"] = group, ["member"] = member, ["chat"] = chat, ["number"] = number });
        return code is not null ? (code, null, null) : (null, Text(r!, "state"), Reason(r!));
    }

    // ---- what the gateway sends by itself. True: acknowledge it. ----

    // A text that can never be used is acknowledged too, because it would hold up the ones after it.
    public static bool OnText(DirectMessages direct, Alarms? alarms, Trips? trips, string gateway, string id, JsonObject body, Func<string?, bool> validName, DateTimeOffset? waitedSince = null)
    {
        var (group, member, name, chat, number, text) = (Text(body, "group"), Text(body, "member"), Text(body, "name"), Text(body, "chat"), Text(body, "number"), Text(body, "text"));
        if (!GatewayCommands.ValidGroup(group) || !DirectMessages.ValidMember(member) || !ValidChat(chat) || !ValidNumber(number) || string.IsNullOrEmpty(text)
            || Encoding.UTF8.GetByteCount(text) > MaximumReceivedBytes) return true;
        var missing = body["missing"] is JsonValue value && value.TryGetValue<int>(out var count) && count > 0 ? count : 0;
        if (alarms is not null && Alarms.IsCall(text))
        {
            // First the alarm: once the text is known, it does not raise one again.
            if (!direct.Knows(gateway, group!, member!, id)) alarms.Raise(gateway, group!, member!, validName(name) ? name! : member![..8], id, isPrivate: true);
            if (!alarms.Save()) return false;
        }
        if (!direct.Knows(gateway, group!, member!, id)) alarms?.Heard(group!, member!, validName(name) ? name! : member![..8], text, isPrivate: true);
        if (trips is not null && !direct.Knows(gateway, group!, member!, id) && !trips.Text(member!, validName(name) ? name! : member![..8], Trips.Private + group + " " + id, text, waitedSince)) return false;
        return direct.Receive(gateway, group!, member!, validName(name) ? name : null, id, chat!, number!, missing, text);
    }

    public static bool OnDelivery(DirectMessages direct, string gateway, JsonObject body)
    {
        var (group, member, chat, number, state) = (Text(body, "group"), Text(body, "member"), Text(body, "chat"), Text(body, "number"), Text(body, "state"));
        return group is null || member is null || chat is null || state is null || !ValidNumber(number)
            || direct.Delivery(gateway, group, member, chat, number!, state, Reason(body));
    }

    // Shown by the page in its own words, so only a short plain word gets through.
    private static string? Reason(JsonObject body) =>
        Text(body, "reason") is { Length: > 0 and <= 32 } reason && reason.All(char.IsAsciiLetterLower) ? reason : null;

    private static bool ValidChat(string? chat) => chat is { Length: 8 } && chat.All(char.IsAsciiHexDigitLower);
    private static bool ValidNumber(string? number) => number is { Length: > 0 and <= 10 } && number.All(char.IsAsciiDigit);
    private static string? Text(JsonObject body, string key) => body[key] is JsonValue value && value.TryGetValue<string>(out var text) ? text : null;
}
