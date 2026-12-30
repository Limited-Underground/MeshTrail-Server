using System.Text;
using System.Text.Json;
using TrailServer.Api.Configuration;

namespace TrailServer.Api.GatewayLink;

// The Gateways this server knows: the admin's own name and note for each, whether it may use the link, and when
// the link came and went. A Gateway goes by the name it gives in hello, so this keeps order; it does not keep out
// somebody who gives another Gateway's name. The secure link does: there the name comes from the key (GatewayKeys).
// Names and notes go only to a signed-in admin. Nothing of it is logged. The hub calls this under its own lock,
// so nothing here may call the hub.
public sealed class GatewayBook(string file = "", Func<DateTimeOffset>? now = null)
{
    public const string On = "on", Off = "off", Asking = "asking";
    public const string Came = "connected", Went = "lost", Restarted = "restarted", SwitchedOff = "off", SwitchedOn = "on", Cut = "reconnect";
    public const int Maximum = 32, MaximumLabel = 40, MaximumNote = 80, MaximumHistory = 30;
    private static readonly TimeSpan SeenEvery = TimeSpan.FromMinutes(5);

    public sealed record Event(DateTimeOffset AtUtc, string Kind);
    // Label empty: the name it gives itself. Boot: of its last start, to tell a restart of the board from a lost link.
    // Moved: it has used the secure link, so the plain one refuses its name. Also here, in case the file of the keys is lost.
    public sealed record Entry(string Name, string Label, string Note, string State, string Firmware, DateTimeOffset FirstSeenUtc, DateTimeOffset LastSeenUtc, string? Boot, IReadOnlyList<Event> History, bool Moved = false);
    public sealed record Values(bool AskFirst, IReadOnlyList<Entry> Gateways);
    private sealed record Contents(int Version, Values? Values);

    private const int FileVersion = 1;
    private readonly object _gate = new();
    private readonly KeptFile _file = new(file, TimeSpan.FromDays(30));
    private readonly Func<DateTimeOffset> _now = now ?? (() => DateTimeOffset.UtcNow);
    private Values _values = new(false, []);
    private bool _dirty;
    private DateTimeOffset? _noRoomUtc;

    public DateTimeOffset? LostUtc { get { lock (_gate) return _file.LostUtc; } }
    public bool Saved { get { lock (_gate) return !_dirty; } }
    public Values Current { get { lock (_gate) return _values; } }
    public Entry? Find(string name) => Current.Gateways.FirstOrDefault(g => g.Name == name);
    public bool Knows(string name) => Find(name) is { State: not Asking };
    public string Title(string name) => Find(name) is { Label.Length: > 0 } g ? g.Label : name;

    // There was a usable list when the server started.
    public bool Loaded { get; private set; }
    // When a new Gateway was refused because the list is full, in the last hour.
    public DateTimeOffset? NoRoomUtc { get { lock (_gate) return _noRoomUtc is { } at && _now() - at < TimeSpan.FromHours(1) ? at : null; } }

    // ---- the link ----

    // It said hello. False: it may not use the link. connected: who is on it now; those never lose their place in the list.
    public bool Enter(string name, string firmware, string? boot, IReadOnlySet<string>? connected = null)
    {
        lock (_gate)
        {
            var at = _now();
            if (Find(name) is not { } known)
            {
                if (!MakeRoom(connected)) { _noRoomUtc = at; return false; }
                known = new Entry(name, "", "", _values.AskFirst ? Asking : On, firmware, at, at, null, []);
                _values = _values with { Gateways = [.. _values.Gateways, known] };
            }
            if (known.State != On)
            {
                // It tries again every minute; that is not worth writing each time.
                Put(known with { Firmware = firmware, LastSeenUtc = at }, _dirty || known.LastSeenUtc == at || known.Firmware != firmware || at - known.LastSeenUtc >= SeenEvery);
                return false;
            }
            var again = boot is not null && known.Boot is not null && boot != known.Boot;
            Put(known with { Firmware = firmware, LastSeenUtc = at, Boot = boot ?? known.Boot, History = Add(known, again ? Restarted : Came) });
            return true;
        }
    }

    // Its last link closed.
    public void Leave(string name)
    {
        lock (_gate)
            if (Find(name) is { State: On } g) Put(g with { LastSeenUtc = _now(), History = g.History.LastOrDefault()?.Kind == Cut ? g.History : Add(g, Went) });
    }

    // While it is connected, so that after a power cut it is known when it was last there.
    public void Seen(string name, DateTimeOffset at)
    {
        lock (_gate)
            if (Find(name) is { } g && (at - g.LastSeenUtc >= SeenEvery || at < g.LastSeenUtc - SeenEvery)) Put(g with { LastSeenUtc = at });
    }

    // Before it was ever here: the admin made a key for it.
    public string? Add(string name, IReadOnlySet<string> keep)
    {
        lock (_gate)
        {
            if (Taken(name, null)) return "name_taken";
            if (!MakeRoom(keep)) return "full";
            var at = _now();
            return Store(_values with { Gateways = [.. _values.Gateways, new Entry(name, "", "", On, "", at, at, null, [])] });
        }
    }

    private bool Taken(string label, string? but) => _values.Gateways.Any(g => g.Name != but && (string.Equals(g.Label.Length > 0 ? g.Label : g.Name, label, StringComparison.OrdinalIgnoreCase) || but is null && g.Name == label));

    // Before there was a list: the Gateways that sent the positions kept from before.
    public void Learn(IEnumerable<(string Name, DateTimeOffset At)> gateways)
    {
        lock (_gate)
            foreach (var (name, at) in gateways)
                if (Find(name) is null && _values.Gateways.Count < Maximum)
                {
                    _values = _values with { Gateways = [.. _values.Gateways, new Entry(name, "", "", On, "", at, at, null, [])] };
                    _dirty = true;
                }
    }

    // Those that have a key.
    public void Learn(IReadOnlyList<GatewayKeys.Entry> keys)
    {
        lock (_gate)
        {
            var keep = keys.Select(k => k.Name).ToHashSet(StringComparer.Ordinal);
            foreach (var key in keys)
            {
                // Without room it is not let in either, so its key opens nothing.
                if (Find(key.Name) is null && MakeRoom(keep))
                {
                    _values = _values with { Gateways = [.. _values.Gateways, new Entry(key.Name, "", "", On, "", key.MadeUtc, key.UsedUtc ?? key.MadeUtc, null, [])] };
                    _dirty = true;
                }
                if (key.Moved) Move(key.Name);
            }
        }
    }

    // It is on the secure link.
    public void Move(string name)
    {
        lock (_gate)
        {
            if (Find(name) is not { Moved: false } g) return;
            Put(g with { Moved = true });
            Save(); // once for each Gateway, and it must hold after a power cut
        }
    }

    // ---- what the admin sets. Each gives null, or why not. ----

    public string? Name(string name, string label, string note)
    {
        (label, note) = (label.Trim(), note.Trim());
        if (!Plain(label, MaximumLabel) || !Plain(note, MaximumNote)) return "invalid_request";
        return Change(_ => label.Length > 0 && Taken(label, name) ? "name_taken" : null,
            name, g => g with { Label = label == g.Name ? "" : label, Note = note });
    }

    public string? Allow(string name, bool on) => Change(_ => null, name, g => g.State == (on ? On : Off) ? g : g with { State = on ? On : Off, History = Add(g, on ? SwitchedOn : SwitchedOff) });

    public string? Reconnecting(string name) => Change(_ => null, name, g => g with { History = Add(g, Cut) });

    public string? Remove(string name)
    {
        lock (_gate) return Find(name) is null ? "not_found" : Store(_values with { Gateways = _values.Gateways.Where(g => g.Name != name).ToArray() });
    }

    public string? SetAskFirst(bool on)
    {
        // Those that were waiting for an answer come in by themselves again.
        lock (_gate) return Store(new Values(on, on ? _values.Gateways : _values.Gateways.Select(g => g.State == Asking ? g with { State = On } : g).ToArray()));
    }

    private string? Change(Func<Values, string?> wrong, string name, Func<Entry, Entry> change)
    {
        lock (_gate)
        {
            if (Find(name) is null) return "not_found";
            return wrong(_values) ?? Store(_values with { Gateways = _values.Gateways.Select(g => g.Name == name ? change(g) : g).ToArray() });
        }
    }

    private string? Store(Values values)
    {
        var (before, dirty) = (_values, _dirty);
        (_values, _dirty) = (values, true);
        if (Save()) return null;
        (_values, _dirty) = (before, dirty);
        return "not_saved";
    }

    private void Put(Entry entry, bool write = true)
    {
        _values = _values with { Gateways = _values.Gateways.Select(g => g.Name == entry.Name ? entry : g).ToArray() };
        _dirty |= write;
    }

    private Event[] Add(Entry g, string kind) => [.. g.History.TakeLast(MaximumHistory - 1), new Event(_now(), kind)];

    // The list is full: one that only asked goes first, then the one seen longest ago without a name of its own.
    // One that was switched off or named stays, and one on the secure link: its name must not become free for the plain one.
    private bool MakeRoom(IReadOnlySet<string>? connected)
    {
        if (_values.Gateways.Count < Maximum) return true;
        var old = _values.Gateways.Where(g => g.State != Off && !g.Moved && connected?.Contains(g.Name) != true && g.Label.Length + g.Note.Length == 0).OrderBy(g => g.State != Asking).ThenBy(g => g.LastSeenUtc).FirstOrDefault();
        if (old is null) return false;
        _values = _values with { Gateways = _values.Gateways.Where(g => g != old).ToArray() };
        return true;
    }

    // ---- the file ----

    public bool Save()
    {
        lock (_gate)
        {
            if (!_dirty) return true;
            if (!_file.Write(stream => JsonSerializer.Serialize(stream, new Contents(FileVersion, _values)))) return false;
            _dirty = false;
            return true;
        }
    }

    // False when there was a file that could not be used; it is set aside. One that was switched off then comes in again.
    public bool Load()
    {
        lock (_gate) return _file.Read(bytes =>
        {
            if (JsonSerializer.Deserialize<Contents>(bytes) is not { Version: FileVersion, Values: { Gateways: { } list } saved } || list.Count > Maximum
                || !list.All(g => g is { Name.Length: > 0, Firmware: not null, State: On or Off or Asking, Label: { } label, Note: { } note, History: { } history } && Plain(label, MaximumLabel) && Plain(note, MaximumNote) && history.All(e => e?.Kind is not null))
                || list.DistinctBy(g => g.Name).Count() != list.Count) return false;
            _values = saved;
            Loaded = true;
            return true;
        });
    }

    private static bool Plain(string text, int longest) => text.Length <= longest && Encoding.UTF8.GetByteCount(text) <= 4 * longest && !text.Any(char.IsControl);
}
