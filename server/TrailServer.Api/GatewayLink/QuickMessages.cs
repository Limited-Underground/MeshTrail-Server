using System.Text;
using System.Text.Json;
using TrailServer.Api.Configuration;

namespace TrailServer.Api.GatewayLink;

// The quick messages beside the box: one press sends them. The same for everyone who signs in. "Need assistance" is
// not in this list: it is always first and cannot be changed or taken away. Kept beside the other messages.
public sealed class QuickMessages(string file = "")
{
    // The phone app's own.
    public static readonly IReadOnlyList<string> BuiltIn = ["I'm OK", "Stopping here", "On my way", "Please check in"];
    public const int MaximumOwn = 12;

    // Texts is null until somebody changes the list.
    private sealed record Contents(int Version, long Changes, IReadOnlyList<string>? Texts);
    private const int FileVersion = 1;

    private readonly object _gate = new();
    private readonly KeptFile _file = new(file, TimeSpan.FromDays(30));
    private Contents _now = new(FileVersion, 0, null);

    public (long Version, IReadOnlyList<string>? Texts) Current { get { lock (_gate) return (_now.Changes, _now.Texts); } }

    // version: the list the change was made from. "changed" when somebody else changed it meanwhile.
    public string? Save(long version, IReadOnlyList<string>? texts)
    {
        if (Problem(texts) is { } problem) return problem;
        lock (_gate)
        {
            if (version != _now.Changes) return "changed";
            var next = new Contents(FileVersion, _now.Changes + 1, texts!.Select(t => t.Trim()).ToArray());
            if (!_file.Write(stream => JsonSerializer.Serialize(stream, next))) return "not_saved";
            _now = next;
            return null;
        }
    }

    public bool Load()
    {
        lock (_gate) return _file.Read(bytes =>
        {
            if (JsonSerializer.Deserialize<Contents>(bytes) is not { Version: FileVersion, Changes: >= 0 } saved || saved.Texts is not null && Problem(saved.Texts) is not null) return false;
            _now = saved;
            return true;
        });
    }

    private static string? Problem(IReadOnlyList<string>? texts)
    {
        if (texts is null || texts.Any(t => string.IsNullOrWhiteSpace(t) || t.Any(char.IsControl) || Encoding.UTF8.GetByteCount(t.Trim()) > GatewayCommands.MaximumTextBytes)) return "invalid_request";
        var all = texts.Select(t => t.Trim()).ToArray();
        if (all.Any(Alarms.IsCall)) return "need_is_first";
        if (all.Distinct(StringComparer.OrdinalIgnoreCase).Count() != all.Length) return "twice";
        return all.Count(t => !BuiltIn.Contains(t)) > MaximumOwn ? "full" : null;
    }
}
