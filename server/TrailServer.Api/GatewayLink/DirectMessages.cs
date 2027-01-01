using System.Text;
using System.Text.Json;
using TrailServer.Api.Configuration;

namespace TrailServer.Api.GatewayLink;

// All that private texts need from a gateway. One implementation: DirectOverLink.
public interface IDirectGateway
{
    // The groups this server runs that the person is in. Can: ready, off, app, unknown, unsupported or ended.
    IReadOnlyList<DirectPlace> Places();
    // Connected, and its groups were read since it connected.
    bool IsRead(string gateway);
    // Code is null when the gateway answered. Chat is null while there is none.
    Task<(string? Code, string? Direct, string? Chat, long LastSent)> StatusAsync(string gateway, string group, string member, int order);
    Task<(string? Code, string? Number)> SendAsync(string gateway, string group, string member, string chat, string text);
    Task<(string? Code, string? State, string? Reason)> DeliveryAsync(string gateway, string group, string member, string chat, string number);
}

public sealed record DirectPlace(string Gateway, string Group, string Member, string Name, bool Connected, string Can);

// Private texts between the server and one person, both ways. One chat per person: the member id is
// the same in every group and on every gateway. Only signed-in admins may see anything from here, so nothing
// from it is logged or reaches the open API. Kept in a file of its own beside the other settings, so the daily
// backup has it, and an older server version does not drop it.
public sealed class DirectMessages
{
    public const int MaximumTextBytes = 80;
    public const int MaximumWaiting = 20; // for one person; the board itself takes 4 at a time
    public const int MaximumPerChat = 200;
    public const int MaximumChats = 64;
    private const int MaximumSeen = 4096;
    private const int BoardHolds = 16, BoardHoldsForOne = 4; // texts on their way, as in the contract
    private const int FileVersion = 1;

    // As long as the board tries. After that nothing says whether it still will.
    private static readonly TimeSpan GiveUpAfter = TimeSpan.FromHours(24);
    private static readonly TimeSpan NotKnownAfter = TimeSpan.FromDays(7);
    private static readonly TimeSpan RetryingAfter = TimeSpan.FromSeconds(60);
    private static readonly TimeSpan AsideKeptFor = TimeSpan.FromDays(30);

    // A sent text: queued (the server has it), unsure (handed over, no answer yet), waiting (the board has it),
    // then delivered, failed (with a reason) or unknown. Theirs: received.
    public sealed record Text(long Seq, string Id, string Member, bool Theirs, string Body, DateTimeOffset AtUtc, string State,
        string? Reason = null, string? Gateway = null, string? Group = null, string? Chat = null, string? Number = null,
        long Before = 0, int Missing = 0);
    public sealed record Chat(string Member, string Name, long ReadTo);
    public sealed record Summary(string Member, string Name, int Unread, Text? Last);
    private sealed record Contents(int Version, long NextSeq, IReadOnlyList<Chat>? Chats, IReadOnlyList<Text>? Texts, IReadOnlyList<string>? Seen);

    private readonly object _gate = new();
    private readonly IDirectGateway _gateway;
    private readonly Func<DateTimeOffset> _now;
    private readonly string _file;
    private readonly TimeSpan _pause, _askEvery;
    private readonly Dictionary<string, Chat> _chats = new(StringComparer.Ordinal);
    private readonly List<Text> _texts = []; // in the order of Seq
    private readonly HashSet<string> _seen = new(StringComparer.Ordinal);
    private readonly Queue<string> _seenOrder = new();
    private readonly Dictionary<string, DateTimeOffset> _next = new(StringComparer.Ordinal); // text id: not before
    private readonly HashSet<string> _tried = new(StringComparer.Ordinal); // text ids that failed at least once
    private readonly HashSet<string> _busy = new(StringComparer.Ordinal); // members being worked on
    private long _nextSeq = 1;
    private bool _dirty;

    public DirectMessages(IDirectGateway gateway, string file = "", Func<DateTimeOffset>? now = null, TimeSpan? pause = null, TimeSpan? askEvery = null)
    {
        (_gateway, _file, _now) = (gateway, file, now ?? (() => DateTimeOffset.UtcNow));
        (_pause, _askEvery) = (pause ?? TimeSpan.FromSeconds(15), askEvery ?? TimeSpan.FromSeconds(60));
    }

    // False while a change could not be written.
    public bool Saving { get { lock (_gate) return !_dirty; } }

    // ---- what the admin sees ----

    public IReadOnlyList<Summary> Chats()
    {
        lock (_gate)
            return _chats.Values.Select(c => new Summary(c.Member, c.Name, _texts.Count(t => t.Theirs && t.Member == c.Member && t.Seq > c.ReadTo),
                _texts.LastOrDefault(t => t.Member == c.Member))).OrderByDescending(c => c.Last?.Seq ?? 0).ToArray();
    }

    public IReadOnlyList<Text> Texts(string member) { lock (_gate) return _texts.Where(t => t.Member == member).ToArray(); }

    // The page's words for a text that is on its way: "Sending…", or "Failed sending. Will retry."
    public bool Retrying(Text text) { lock (_gate) return Open(text) && (_tried.Contains(text.Id) || _now() - text.AtUtc > RetryingAfter); }

    // The board has it. Before that it can still fail here, or wait for a Gateway that is away.
    public bool IsOut(string member, string id) { lock (_gate) return _texts.Any(t => t.Id == id && t.Member == member && (t.State is "waiting" or "delivered")); }

    // It ended without arriving, as far as anybody knows.
    public bool IsLost(string member, string id) { lock (_gate) return _texts.Any(t => t.Id == id && t.Member == member && (t.State is "failed" or "unknown")); }

    public static bool Open(Text text) => text.State is "queued" or "unsure" or "waiting";

    // Everyone a private chat is possible with, now or once their gateway or device is ready.
    public IReadOnlyList<(string Member, string Name, string? Why)> People() =>
        _gateway.Places().Where(p => p.Can is not ("unsupported" or "ended")).GroupBy(p => p.Member)
            .Select(p => (p.Key, p.First().Name, Way(p.Key).Why)).ToArray();

    // Where a text for this person can go, or why it cannot: offline, off, app, unknown, unsupported, ended or gone.
    public (DirectPlace? Place, string? Why) Way(string member)
    {
        var last = LastWith(member);
        var places = _gateway.Places().Where(p => p.Member == member).ToArray();
        // The group they last wrote from first: that is the chat they are looking at.
        if (places.Where(p => p.Connected && p.Can == "ready").OrderByDescending(p => p.Group == last?.Group && p.Gateway == last.Gateway).FirstOrDefault() is { } way)
            return (way, null);
        var running = places.Where(p => p.Can != "ended").ToArray();
        foreach (var can in new[] { "off", "app", "unknown", "unsupported" })
            if (running.Any(p => p.Connected && p.Can == can)) return (null, can);
        // Not read from every gateway they were on: it cannot be said that they left.
        if (running.Length > 0 || !AllRead(member)) return (null, "offline");
        return (null, places.Length > 0 ? "ended" : "gone");
    }

    // Every gateway this chat went over is connected and has said which groups it has.
    private bool AllRead(string member)
    {
        string[] used;
        lock (_gate) used = _texts.Where(t => t.Member == member && t.Gateway is not null).Select(t => t.Gateway!).Distinct().ToArray();
        return used.All(_gateway.IsRead);
    }

    private Text? LastWith(string member)
    {
        lock (_gate) return _texts.LastOrDefault(t => t.Member == member && t.Theirs) ?? _texts.LastOrDefault(t => t.Member == member && t.Gateway is not null);
    }

    // ---- what the admin does ----

    // Null when the text is kept and will be sent. id comes from the page, so pressing twice sends once.
    public string? Send(string member, string id, string body)
    {
        if (string.IsNullOrWhiteSpace(body) || Encoding.UTF8.GetByteCount(body) > MaximumTextBytes || body.Any(char.IsControl)) return "invalid_text";
        lock (_gate) if (_texts.Any(t => t.Id == id)) return null;
        var (place, why) = Way(member);
        if (place is null) return why;
        lock (_gate)
        {
            if (_texts.Any(t => t.Id == id)) return null; // pressed twice at once
            if (_texts.Count(t => t.Member == member && Open(t)) >= MaximumWaiting + (SendOrder.Of(body) == SendOrder.Usual ? 0 : 10)) return "full";
            Name(member, place.Name);
            var seq = _nextSeq++;
            _texts.Add(new Text(seq, id, member, false, body, _now(), "queued", Gateway: place.Gateway, Group: place.Group));
            if (!Save())
            {
                _texts.RemoveAll(t => t.Seq == seq);
                return "not_saved";
            }
            Trim(member);
        }
        Work();
        return null;
    }

    public void Read(string member, long upTo)
    {
        lock (_gate)
        {
            if (!_chats.TryGetValue(member, out var chat) || upTo <= chat.ReadTo) return;
            _chats[member] = chat with { ReadTo = Math.Min(upTo, _nextSeq - 1) };
            Save();
        }
    }

    // ---- what the gateway says ----

    public bool Knows(string gateway, string group, string member, string id) { lock (_gate) return _seen.Contains(gateway + "\n" + group + "\n" + member + "\n" + id); }

    // False when it could not be written: then it must not be acknowledged, so the gateway sends it again.
    public bool Receive(string gateway, string group, string member, string? name, string id, string chat, string number, int missing, string body)
    {
        lock (_gate)
        {
            if (_seen.Add(gateway + "\n" + group + "\n" + member + "\n" + id))
            {
                _seenOrder.Enqueue(gateway + "\n" + group + "\n" + member + "\n" + id);
                if (_seenOrder.Count > MaximumSeen) _seen.Remove(_seenOrder.Dequeue());
                Name(member, name);
                _texts.Add(new Text(_nextSeq++, id, member, true, body, _now(), "received", null, gateway, group, chat, number, 0, missing));
                Trim(member);
                _dirty = true;
            }
            return !_dirty || Save();
        }
    }

    public bool Delivery(string gateway, string group, string member, string chat, string number, string state, string? reason)
    {
        lock (_gate)
        {
            bool Same(Text t) => !t.Theirs && t.Member == member && t.Gateway == gateway && t.Group == group && t.Chat == chat;
            var at = _texts.FindIndex(t => Same(t) && t.Number == number && (t.State is "waiting" or "unknown"));
            // The word can come before the answer to the text itself.
            if (at < 0 && long.TryParse(number, out var n)) at = _texts.FindIndex(t => Same(t) && t.State == "unsure" && n > t.Before);
            if (at >= 0 && (state is "delivered" or "failed"))
                Set(at, _texts[at] with { Number = number, State = state, Reason = state == "failed" ? reason ?? "failed" : null });
            return !_dirty || Save();
        }
    }

    // ---- sending ----

    // Starts whatever can go on now. Called often; does nothing for a person who is already being worked on.
    public void Work()
    {
        string[] members;
        lock (_gate)
        {
            if (_dirty) Save();
            var open = _texts.Where(Open).Select(t => t.Id).ToHashSet(StringComparer.Ordinal);
            foreach (var id in _next.Keys.Where(id => !open.Contains(id)).ToArray()) _next.Remove(id);
            _tried.RemoveWhere(id => !open.Contains(id));
            members = _texts.Where(t => Open(t) && !_busy.Contains(t.Member) && !(_next.TryGetValue(t.Id, out var next) && next > _now()))
                .Select(t => t.Member).Distinct().ToArray();
            foreach (var member in members) _busy.Add(member);
        }
        foreach (var member in members)
            _ = Task.Run(async () =>
            {
                try { await WorkAsync(member); }
                finally { lock (_gate) _busy.Remove(member); }
            });
    }

    // In order, but a call for assistance and the answers to one go before what still waits here. None passes one that
    // the same board may or may not have: its last number would no longer tell. Another board need not wait for it.
    private async Task WorkAsync(string member)
    {
        var held = new HashSet<(string?, string?)>(); // groups with a text that may or may not be on the board
        var done = new HashSet<long>();
        var stopped = int.MaxValue; // the order of the one that could not go: only a more urgent one is still tried
        // Looked up each time, so that one that came meanwhile need not wait for the rest.
        while (true)
        {
            Text? text;
            lock (_gate) text = _texts.Where(t => t.Member == member && Open(t) && !done.Contains(t.Seq) && (t.State != "queued" || SendOrder.Of(t.Body) < stopped))
                .OrderBy(t => t.State switch { "unsure" => -1, "queued" => SendOrder.Of(t.Body), _ => 3 }).ThenBy(t => t.Seq).FirstOrDefault();
            if (text is null) return;
            done.Add(text.Seq);
            if (text.State == "queued" && _now() - text.AtUtc > GiveUpAfter) { Finish(text, "failed", "expired"); continue; }
            bool early;
            lock (_gate) early = _next.TryGetValue(text.Id, out var next) && next > _now();
            if (text.State == "waiting") { if (!early) await AskAsync(text); }
            else if (text.State == "unsure") { if (early || !await FindOutAsync(text)) held.Add((text.Gateway, text.Group)); }
            else if (early || !await HandOverAsync(text, held))
            {
                stopped = SendOrder.Of(text.Body);
                // Handed over and no answer: nothing may pass it there.
                lock (_gate) if (_texts.Find(t => t.Seq == text.Seq) is { State: "unsure" } now) held.Add((now.Gateway, now.Group));
            }
        }
    }

    private async Task<bool> HandOverAsync(Text text, HashSet<(string?, string?)> held)
    {
        var (place, why) = Way(text.Member);
        if (place is not null && (held.Contains((place.Gateway, place.Group)) || GivesWay(text, place))) return false;
        if (place is null)
            return why switch
            {
                // Another of their gateways may still be a way, so this is final only when all of them were read.
                "off" when AllRead(text.Member) && !_gateway.Places().Any(p => p.Member == text.Member && !p.Connected && p.Can != "ended") => Finish(text, "failed", "off"),
                "ended" => Finish(text, "failed", "ended"),
                "gone" => Finish(text, "failed", "removed"),
                _ => Later(text),
            };
        var (code, direct, chat, lastSent) = await _gateway.StatusAsync(place.Gateway, place.Group, text.Member, SendOrder.Of(text.Body));
        if (code is not null || direct != "ready" || chat is null) return Later(text);
        // Written down first, so a restart in the middle asks what happened instead of sending twice.
        var handed = text with { State = "unsure", Gateway = place.Gateway, Group = place.Group, Chat = chat, Before = lastSent };
        if (!Change(text, handed, mustSave: true)) return Later(text);
        var (problem, number) = await _gateway.SendAsync(place.Gateway, place.Group, text.Member, chat, text.Body);
        if (problem is null && number is not null)
        {
            lock (_gate) _next[text.Id] = _now() + _askEvery; // the gateway says so itself; asking is for when that is lost
            return Change(handed, handed with { State = "waiting", Number = number });
        }
        if (problem == "invalid") return Finish(handed, "failed", "refused");
        // These say that the board did not take it. After anything else it may have, so that is asked first.
        if (problem is "refused" or "full" or "busy" or "not_found" or "not_admin" or "unavailable" or "offline" or "unsupported") Change(handed, text);
        return Later(text);
    }

    // The last place on a board is for somebody's more urgent text that waits for one.
    private bool GivesWay(Text text, DirectPlace place)
    {
        string[] others;
        lock (_gate)
        {
            bool Young(Text t) => _now() - t.AtUtc <= GiveUpAfter;
            var there = _texts.Where(t => t.Gateway == place.Gateway && (t.State is "waiting" or "unsure") && Young(t)).ToArray();
            if (there.Length < BoardHolds - 1) return false;
            others = _texts.Where(t => t.State == "queued" && t.Member != text.Member && Young(t) && SendOrder.Of(t.Body) < SendOrder.Of(text.Body))
                .Select(t => t.Member).Distinct().Where(m => there.Count(t => t.Member == m) < BoardHoldsForOne).ToArray();
        }
        return others.Any(m => Way(m).Place?.Gateway == place.Gateway);
    }

    // Handed over without an answer: the board's last number tells whether it has the text.
    private async Task<bool> FindOutAsync(Text text)
    {
        if (_now() - text.AtUtc > NotKnownAfter) return Finish(text, "unknown", null);
        var (code, _, chat, lastSent) = await _gateway.StatusAsync(text.Gateway!, text.Group!, text.Member, SendOrder.Of(text.Body));
        if (code is "not_found" or "not_admin") return Finish(text, "unknown", null);
        if (code is not null) return Later(text);
        if (chat != text.Chat) return Finish(text, "unknown", null);
        if (lastSent > text.Before) return Change(text, text with { State = "waiting", Number = lastSent.ToString(System.Globalization.CultureInfo.InvariantCulture) });
        Change(text, text with { State = "queued", Chat = null, Before = 0 });
        return Later(text);
    }

    private async Task<bool> AskAsync(Text text)
    {
        lock (_gate) _next[text.Id] = _now() + _askEvery;
        if (_now() - text.AtUtc > NotKnownAfter) return Finish(text, "unknown", null);
        var (code, state, reason) = await _gateway.DeliveryAsync(text.Gateway!, text.Group!, text.Member, text.Chat!, text.Number!);
        if (code == "not_found") return Finish(text, "unknown", null);
        if (code is null && (state is "delivered" or "failed")) return Finish(text, state!, state == "failed" ? reason ?? "failed" : null);
        return true;
    }

    // After a gateway connected and its groups were read: ask at once, not at the next turn.
    public void Connected(string gateway)
    {
        lock (_gate) foreach (var text in _texts.Where(t => Open(t) && (t.State == "queued" || t.Gateway == gateway))) _next.Remove(text.Id);
        Work();
    }

    private bool Later(Text text)
    {
        lock (_gate) { _next[text.Id] = _now() + _pause; _tried.Add(text.Id); }
        return false;
    }

    private bool Finish(Text text, string state, string? reason) { Change(text, text with { State = state, Reason = reason }); return true; }

    // Only when nothing else changed the text meanwhile.
    private bool Change(Text from, Text to, bool mustSave = false)
    {
        lock (_gate)
        {
            var at = _texts.FindIndex(t => t.Seq == from.Seq);
            if (at < 0 || _texts[at].State != from.State) return false;
            Set(at, to);
            if (Save() || !mustSave) return true;
            Set(at, from);
            return false;
        }
    }

    // ---- under the lock ----

    private void Set(int at, Text text)
    {
        _texts[at] = text;
        _dirty = true;
        if (Open(text)) return;
        _next.Remove(text.Id);
        _tried.Remove(text.Id);
        // A place on the board may be free now: a call and its answers try at once.
        foreach (var t in _texts.Where(t => t.State == "queued" && SendOrder.Of(t.Body) != SendOrder.Usual)) _next.Remove(t.Id);
    }

    private void Name(string member, string? name)
    {
        var known = _chats.GetValueOrDefault(member);
        _chats[member] = new Chat(member, name ?? known?.Name ?? member[..8], known?.ReadTo ?? 0);
        _dirty = true;
        if (_chats.Count <= MaximumChats) return;
        // The one quiet the longest, but never one with a text on its way or not read yet.
        var oldest = _chats.Values.Where(c => c.Member != member && !_texts.Any(t => t.Member == c.Member && (Open(t) || (t.Theirs && t.Seq > c.ReadTo))))
            .MinBy(c => _texts.LastOrDefault(t => t.Member == c.Member)?.Seq ?? 0)?.Member;
        if (oldest is null) return;
        _chats.Remove(oldest);
        _texts.RemoveAll(t => t.Member == oldest);
    }

    private void Trim(string member)
    {
        for (var over = _texts.Count(t => t.Member == member) - MaximumPerChat; over > 0; over--)
            _texts.RemoveAt(_texts.FindIndex(t => t.Member == member && !Open(t))); // at most 20 are open
    }

    private bool Save()
    {
        _dirty = true;
        if (_file.Length > 0)
            try { PrivateFile.Replace(_file, stream => JsonSerializer.Serialize(stream, new Contents(FileVersion, _nextSeq, _chats.Values.ToArray(), _texts, _seenOrder.ToArray()))); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return false; }
        _dirty = false;
        return true;
    }

    // Before the first gateway or browser. False when there was a file that could not be used; it is set aside.
    public bool Load()
    {
        if (_file.Length == 0) return true;
        var aside = _file + ".unreadable";
        try { if (File.GetLastWriteTimeUtc(aside) < DateTime.UtcNow - AsideKeptFor) File.Delete(aside); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        if (!File.Exists(_file)) return true;
        try
        {
            if (JsonSerializer.Deserialize<Contents>(File.ReadAllBytes(_file)) is { Version: FileVersion, NextSeq: > 0 and var next, Chats: { } chats, Texts: { } texts, Seen: { } seen }
                && chats.All(c => c is { Name: not null } && ValidMember(c.Member))
                && texts.All(t => t is { Id: not null, Seq: > 0, Body: not null, State: not null } && ValidMember(t.Member)
                    && (t.State is not ("unsure" or "waiting") || t is { Gateway: not null, Group: not null, Chat: not null })
                    && (t.State != "waiting" || t.Number is not null))
                && seen.All(s => s is not null))
            {
                lock (_gate)
                {
                    foreach (var chat in chats) _chats[chat.Member] = chat;
                    _texts.AddRange(texts.Where(t => _chats.ContainsKey(t.Member)).OrderBy(t => t.Seq));
                    foreach (var key in seen) if (_seen.Add(key)) _seenOrder.Enqueue(key);
                    _nextSeq = Math.Max(next, _texts.Count == 0 ? 1 : _texts[^1].Seq + 1);
                }
                return true;
            }
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException or NotSupportedException) { }
        try { File.Move(_file, aside, overwrite: true); File.SetLastWriteTimeUtc(aside, DateTime.UtcNow); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        return false;
    }

    public static bool ValidMember(string? member) => member is { Length: 64 } && member.All(char.IsAsciiHexDigitLower);
}
