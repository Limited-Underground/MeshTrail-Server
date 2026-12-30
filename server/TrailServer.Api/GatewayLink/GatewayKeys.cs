using System.Security.Cryptography;
using System.Text.Json;
using TrailServer.Api.Configuration;

namespace TrailServer.Api.GatewayLink;

// One key per Gateway for the secure link (docs/contracts/gateway-link-dev.md). The key itself is shown once and never
// kept: here is only its SHA-256, and which Gateway it is for. In a file of its own, so that going back to an older
// release, which writes its list of Gateways without them, does not lose the keys. Nothing of it is logged.
// The hub calls this under its own lock, so nothing here may call the hub.
public sealed class GatewayKeys(string file = "", Func<DateTimeOffset>? now = null)
{
    public const int KeyBytes = 32, Maximum = GatewayBook.Maximum;

    // Sha256 null: withdrawn. UsedUtc: the first link with this key. Moved: this Gateway once used a key, so its name is
    // no longer taken from the plain port, where anybody could give it.
    public sealed record Entry(string Name, string? Sha256, DateTimeOffset MadeUtc, DateTimeOffset? UsedUtc, bool Moved);
    private sealed record Contents(int Version, IReadOnlyList<Entry>? Gateways);

    private const int FileVersion = 1;
    private readonly object _gate = new();
    private readonly KeptFile _file = new(file, TimeSpan.FromDays(30));
    private readonly Func<DateTimeOffset> _now = now ?? (() => DateTimeOffset.UtcNow);
    private IReadOnlyList<Entry> _entries = [];
    private bool _dirty;

    public DateTimeOffset? LostUtc { get { lock (_gate) return _file.LostUtc; } }
    public bool Saved { get { lock (_gate) return !_dirty; } }
    public IReadOnlyList<Entry> Entries { get { lock (_gate) return _entries; } }
    public Entry? Find(string name) => Entries.FirstOrDefault(e => e.Name == name);
    public bool Moved(string name) => Find(name) is { Moved: true };

    // The key, only here and only now; or why not.
    public (string? Key, string? Code) Make(string name)
    {
        lock (_gate)
        {
            var before = Find(name);
            if (before?.Sha256 is not null) return (null, "has_key");
            if (before is null && _entries.Count >= Maximum) return (null, "full");
            var key = RandomNumberGenerator.GetBytes(KeyBytes);
            var entry = new Entry(name, Hash(key), _now(), null, before?.Moved ?? false);
            return Store([.. _entries.Where(e => e.Name != name), entry]) is { } code ? (null, code) : (Convert.ToHexStringLower(key), null);
        }
    }

    // From here on the key is refused. One that was never used leaves nothing behind.
    public string? Withdraw(string name)
    {
        lock (_gate)
            return Find(name) is not { Sha256: not null } entry ? "no_key"
                : Store(entry.Moved ? [.. _entries.Select(e => e == entry ? e with { Sha256 = null } : e)] : [.. _entries.Where(e => e != entry)]);
    }

    public string? Remove(string name)
    {
        lock (_gate) return Find(name) is null ? null : Store([.. _entries.Where(e => e.Name != name)]);
    }

    // Its Gateway could not be taken off the list after all.
    public void Back(Entry entry)
    {
        lock (_gate)
        {
            if (Find(entry.Name) is not null) return;
            (_entries, _dirty) = ([.. _entries, entry], true);
            Save(); // or with the next one
        }
    }

    // Whose key this is. Null: wrong, missing or withdrawn; which of them is not told.
    public string? NameOf(string? key)
    {
        if (key is not { Length: 2 * KeyBytes } || !key.All(char.IsAsciiHexDigitLower)) return null;
        var hash = Convert.FromHexString(Hash(Convert.FromHexString(key)));
        lock (_gate) return _entries.FirstOrDefault(e => e.Sha256 is { } kept && CryptographicOperations.FixedTimeEquals(hash, Convert.FromHexString(kept)))?.Name;
    }

    // It said hello with its key.
    public void Used(string name)
    {
        lock (_gate)
        {
            if (Find(name) is not { Sha256: not null, UsedUtc: null } entry) return;
            _entries = [.. _entries.Select(e => e == entry ? e with { UsedUtc = _now(), Moved = true } : e)];
            _dirty = true;
            Save(); // rare, and what follows from it must hold after a power cut
        }
    }

    public static string Hash(byte[] key) => Convert.ToHexStringLower(SHA256.HashData(key));

    private string? Store(IReadOnlyList<Entry> entries)
    {
        var (before, dirty) = (_entries, _dirty);
        (_entries, _dirty) = (entries, true);
        if (Save()) return null;
        (_entries, _dirty) = (before, dirty);
        return "not_saved";
    }

    public bool Save()
    {
        lock (_gate)
        {
            if (!_dirty) return true;
            if (!_file.Write(stream => JsonSerializer.Serialize(stream, new Contents(FileVersion, _entries)))) return false;
            _dirty = false;
            return true;
        }
    }

    // False when there was a file that could not be used; it is set aside. Then every key is refused.
    public bool Load()
    {
        lock (_gate) return _file.Read(bytes =>
        {
            if (JsonSerializer.Deserialize<Contents>(bytes) is not { Version: FileVersion, Gateways: { } list } || list.Count > Maximum
                || !list.All(e => e is { Name.Length: > 0 } && (e.Sha256 is null || e.Sha256.Length == 2 * SHA256.HashSizeInBytes && e.Sha256.All(char.IsAsciiHexDigitLower)))
                || list.DistinctBy(e => e.Name).Count() != list.Count) return false;
            _entries = list;
            return true;
        });
    }
}
