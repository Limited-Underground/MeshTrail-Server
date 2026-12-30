using System.Text.Json;
using Microsoft.Extensions.Options;
using TrailServer.Api.Configuration;

namespace TrailServer.Api.Maps;

// The offline maps on this server's disk, and the one download that may be running. An area has a street map and maybe satellite
// pictures, each in one file. One area is in use: that is what the map pages show. An area's name goes only to a signed-in admin.
public sealed class MapLibrary : IDisposable
{
    public const string Street = "street", Satellite = "satellite";
    public const long KeepFreeBytes = 2L * 1024 * 1024 * 1024; // for the database, the backups and the system
    public const int MostAreas = 20;

    // Date: of the map data; for pictures the day they were downloaded.
    public sealed record Layer(string File, long Bytes, string Date, int MaxZoom);
    public sealed record Area(string Id, string Name, MapBox Box, Layer? Street, Layer? Satellite, bool FromOlder = false);
    private sealed record Kept(int Version, string? Used, string First, Area[] Areas);
    // Stage: checking, streets, pictures, file; and then done, cancelled or failed with a code.
    public sealed record Work(string Area, string Name, string Stage, long Done, long Total, long Bytes, string? Code, DateTimeOffset StartedUtc, DateTimeOffset? EndedUtc);

    private static readonly TimeSpan Forever = TimeSpan.FromDays(365);
    private readonly object _gate = new();
    private readonly string _root;
    private readonly MapSources _sources;
    private readonly ILogger<MapLibrary> _log;
    private readonly KeptFile _file;
    private readonly CancellationTokenSource _stopping = new();
    private Kept _kept = new(1, null, Street, []);
    private Work? _work;
    private CancellationTokenSource? _cancel;
    private Task _running = Task.CompletedTask;

    public MapLibrary(IOptions<MapOptions> options, ILogger<MapLibrary> log) : this(options.Value, MapSources.Client(), log) { }

    public MapLibrary(MapOptions options, HttpClient http, ILogger<MapLibrary> log)
    {
        (Enabled, _root, _sources, _log) = (options.Enabled, options.RootDirectory ?? "", new(options, http), log);
        _file = new(Enabled ? Path.Combine(_root, "maps.json") : "", Forever);
        if (!Enabled) return;
        Directory.CreateDirectory(AreasRoot);
        var fresh = !File.Exists(Path.Combine(_root, "maps.json"));
        var whole = _file.Read(bytes =>
        {
            if (JsonSerializer.Deserialize<Kept>(bytes) is not { Version: 1, Areas: not null } kept || !kept.Areas.All(Valid)) return false;
            _kept = kept;
            return true;
        });
        if (!whole) _log.LogWarning("The list of maps could not be read and was set aside.");
        if (fresh || !whole) Rebuild();
        TakeOver();
        // A map whose file is gone or cut short (a full disk, a power cut) is not offered.
        var there = _kept.Areas.Select(a => a with { Street = There(a, a.Street), Satellite = There(a, a.Satellite) }).Where(a => a.Street is not null).ToArray();
        if (!there.SequenceEqual(_kept.Areas))
        {
            _log.LogWarning("Some map files are missing or damaged; those maps are not shown.");
            Change(k => k with { Areas = there });
        }
        if (whole) Tidy();
    }

    public bool Enabled { get; }
    private string AreasRoot => Path.Combine(_root, "areas");
    private string FileOf(string area, string file) => Path.Combine(AreasRoot, area, file);
    private static bool ValidName(string? name) => name is { Length: > 0 and <= 40 } && name.Trim() == name && !name.Any(char.IsControl);
    private static bool ValidId(string? id) => id is { Length: 12 } && id.All(char.IsAsciiHexDigitLower);
    private static bool ValidLayer(Layer? layer) => layer is null || (layer.File is { Length: > 0 and < 60 } file && file.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '.') && file.EndsWith(".pmtiles", StringComparison.Ordinal));
    private static bool Valid(Area? a) => a is not null && ValidId(a.Id) && ValidName(a.Name) && a.Box is { Valid: true } && ValidLayer(a.Street) && ValidLayer(a.Satellite);

    // Gone, cut short or not a map: null. When the disk only does not give it now, it stays on the list, and stays on the disk.
    private Layer? There(Area area, Layer? layer)
    {
        if (layer is null) return null;
        try
        {
            using var file = File.OpenRead(FileOf(area.Id, layer.File));
            if (file.Length != layer.Bytes) return null;
            var front = new byte[Pmtiles.HeaderBytes];
            file.ReadExactly(front);
            Pmtiles.ReadHeader(front);
            return layer;
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException or EndOfStreamException or MapFailed) { return null; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return layer; }
    }

    // Without a list, the files themselves say what is here; only the names are gone.
    private void Rebuild()
    {
        Layer? Newest(string folder, string kind, out MapBox? box)
        {
            box = null;
            foreach (var path in Directory.EnumerateFiles(folder, kind + "-*.pmtiles").OrderDescending(StringComparer.Ordinal))
                try
                {
                    using var file = File.OpenRead(path);
                    var header = CheckFile(file);
                    if ((header.Kind == Pmtiles.Vector) != (kind == Street)) continue;
                    box = header.Box;
                    return new(Path.GetFileName(path), file.Length, File.GetLastWriteTimeUtc(path).ToString("yyyy-MM-dd"), header.MaxZoom);
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException or MapFailed) { }
            return null;
        }
        var found = new List<(DateTime At, Area Area)>();
        foreach (var folder in Directory.EnumerateDirectories(AreasRoot))
            if (ValidId(Path.GetFileName(folder)) && Newest(folder, Street, out var box) is { } street)
                found.Add((File.GetLastWriteTimeUtc(Path.Combine(folder, street.File)), new(Path.GetFileName(folder), "Map", box!, street, Newest(folder, Satellite, out _))));
        if (found.Count == 0) return;
        Area[] areas = [.. found.OrderByDescending(f => f.At).Select((f, i) => i == 0 ? f.Area : f.Area with { Name = "Map " + (i + 1) })];
        Change(k => k with { Used = areas[0].Id, Areas = areas });
        _log.LogWarning("The list of maps was made again from the {Count} on the disk.", areas.Length);
    }

    // The map that an earlier version of this server showed (a package folder) becomes the first area. Its files stay, so
    // that the earlier version still has its map after going back; they go when this area is removed. Tried at every start until it worked.
    private void TakeOver()
    {
        try
        {
            var state = Path.Combine(_root, "state.json");
            if (!File.Exists(state) || _kept.Areas.Any(a => a.FromOlder)) return;
            using var selected = JsonDocument.Parse(File.ReadAllBytes(state));
            if (selected.RootElement.GetProperty("Active").GetString() is not { } package || package.Contains("..") || package.IndexOfAny(['/', '\\']) >= 0) return;
            var folder = Path.Combine(_root, "packages", package);
            using var manifest = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(folder, "manifest.json")));
            var root = manifest.RootElement;
            var name = root.GetProperty("Region").GetProperty("Id").GetString() is { Length: > 0 } id ? id[..Math.Min(40, id.Length)] : "Map";
            var from = root.GetProperty("Files").EnumerateArray().First(f => f.GetProperty("Kind").GetString() == "pmtiles").GetProperty("Path").GetString()!;
            if (from.Contains("..") || Path.IsPathRooted(from)) return;
            if (new FileInfo(Path.Combine(folder, "content", from)).Length > FreeBytes - KeepFreeBytes) throw new MapFailed("no_space");
            var (area, part) = (NewId(), Path.Combine(_root, "taken.part"));
            using (var source = File.OpenRead(Path.Combine(folder, "content", from))) using (var to = File.Create(part)) { source.CopyTo(to); to.Flush(true); }
            var layer = Admit(part, area, Street, root.GetProperty("DataDate").GetString()!, out var box);
            Change(k => k with { Used = k.Used ?? area, Areas = [.. k.Areas, new(area, ValidName(name) ? name : "Map", box, layer, null, FromOlder: true)] });
            _log.LogInformation("The map of the earlier version was taken over.");
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException or InvalidOperationException or KeyNotFoundException or MapFailed)
        { _log.LogWarning("The map of the earlier version could not be taken over ({Kind}).", error.GetType().Name); }
    }

    // What a cut-off download or an unfinished removal left behind.
    private void Tidy()
    {
        try
        {
            foreach (var part in Directory.EnumerateFiles(_root, "*.part")) File.Delete(part);
            if (!File.Exists(Path.Combine(_root, "state.json"))) DeleteOlder();
            foreach (var folder in Directory.EnumerateDirectories(AreasRoot))
            {
                var area = _kept.Areas.FirstOrDefault(a => a.Id == Path.GetFileName(folder));
                if (area is null) Directory.Delete(folder, true);
                else foreach (var file in Directory.EnumerateFiles(folder)) if (Path.GetFileName(file) is var name && name != area.Street?.File && name != area.Satellite?.File) File.Delete(file);
            }
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { /* next time */ }
    }

    // The earlier version's files. Its state goes first: without it, Tidy knows that the rest may go too.
    private void DeleteOlder()
    {
        File.Delete(Path.Combine(_root, "state.json"));
        foreach (var old in (string[])["packages", "staging"]) if (Directory.Exists(Path.Combine(_root, old))) Directory.Delete(Path.Combine(_root, old), true);
    }

    private static string NewId() => Guid.NewGuid().ToString("N")[..12];

    private bool Change(Func<Kept, Kept> change)
    {
        lock (_gate)
        {
            var next = change(_kept);
            if (next.Areas.All(a => a.Id != next.Used)) next = next with { Used = next.Areas.FirstOrDefault()?.Id };
            if (!_file.Write(stream => JsonSerializer.Serialize(stream, next))) return false;
            _kept = next;
            return true;
        }
    }

    // A finished file: checked, written through to the disk, and in its place. The list is changed by the caller.
    private Layer Admit(string part, string area, string kind, string date, out MapBox box)
    {
        Pmtiles.Header header;
        long bytes;
        using (var file = File.Open(part, FileMode.Open, FileAccess.ReadWrite))
        {
            header = CheckFile(file);
            (bytes, box) = (file.Length, header.Box);
            file.Flush(flushToDisk: true);
        }
        if ((header.Kind == Pmtiles.Vector) != (kind == Street)) throw new MapFailed("not_a_map");
        var name = $"{kind}-{DateTime.UtcNow:yyyyMMddHHmmssfff}.pmtiles";
        Directory.CreateDirectory(Path.Combine(AreasRoot, area));
        File.Move(part, FileOf(area, name));
        return new(name, bytes, date, header.MaxZoom);
    }

    // Any file may be brought here: it must be whole, and a street map must be one this server's style is for.
    private static Pmtiles.Header CheckFile(FileStream file)
    {
        byte[] Part(long at, long bytes)
        {
            if (at > file.Length - bytes || bytes > 64 * 1024 * 1024) throw new MapFailed("not_a_map");
            var part = new byte[bytes];
            file.Position = at;
            file.ReadExactly(part);
            return part;
        }
        var h = Pmtiles.ReadHeader(Part(0, Math.Min(file.Length, Pmtiles.HeaderBytes)));
        if (h.Kind is < Pmtiles.Vector or > Pmtiles.Avif || !h.Box.Valid || h.ListsAt > file.Length - h.ListsBytes || h.TilesAt > file.Length - h.TilesBytes) throw new MapFailed("not_a_map");
        Pmtiles.ReadList(Part(h.RootAt, h.RootBytes), h.ListPacking);
        if (h.Kind != Pmtiles.Vector) return h;
        try
        {
            using var about = JsonDocument.Parse(Pmtiles.Unpack(Part(h.AboutAt, h.AboutBytes), h.ListPacking));
            var layers = about.RootElement.GetProperty("vector_layers").EnumerateArray().Select(l => l.GetProperty("id").GetString()).ToHashSet();
            if (!layers.Contains("roads") || !layers.Contains("earth") || !layers.Contains("places")) throw new MapFailed("other_map");
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException or KeyNotFoundException) { throw new MapFailed("other_map"); }
        return h;
    }

    // ---- what the pages show ----

    // Without the area's name: this goes to the open map page.
    public object? Shown()
    {
        lock (_gate)
            return _kept.Areas.FirstOrDefault(a => a.Id == _kept.Used) is not { Street: { } street } area ? null : new
            {
                Version = 2,
                Region = area.Box,
                Street = new { Path = area.Id + "/" + street.File, street.MaxZoom, street.Date },
                Satellite = area.Satellite is { } pictures ? new { Path = area.Id + "/" + pictures.File, pictures.MaxZoom, pictures.Date } : null,
                First = area.Satellite is null ? Street : _kept.First,
            };
    }

    // Only the files of the map in use.
    public FileStream? Open(string area, string file)
    {
        lock (_gate)
        {
            if (_kept.Used != area || _kept.Areas.FirstOrDefault(a => a.Id == area) is not { } used || (used.Street?.File != file && used.Satellite?.File != file)) return null;
            try { return new(FileOf(area, file), new FileStreamOptions { Share = FileShare.Read | FileShare.Delete, Options = FileOptions.Asynchronous | FileOptions.RandomAccess }); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return null; }
        }
    }

    private long FreeBytes => new DriveInfo(Path.GetFullPath(_root)).AvailableFreeSpace;

    public object State()
    {
        if (!Enabled) return new { enabled = false };
        lock (_gate)
        {
            object? Told(Layer? l) => l is null ? null : new { bytes = l.Bytes, date = l.Date, maxZoom = l.MaxZoom };
            return new
            {
                enabled = true, first = _kept.First, listLost = _file.LostUtc is not null, freeBytes = Math.Max(0, FreeBytes - KeepFreeBytes),
                usedBytes = _kept.Areas.Sum(a => (a.Street?.Bytes ?? 0) + (a.Satellite?.Bytes ?? 0)),
                areas = _kept.Areas.Select(a => new
                {
                    id = a.Id, name = a.Name, used = a.Id == _kept.Used, box = a.Box, street = Told(a.Street), satellite = Told(a.Satellite),
                    // How sharp the pictures of an area of this size can be.
                    sharpest = Enumerable.Range(12, MapSources.PictureZoom - 11).LastOrDefault(z => Pmtiles.Count(a.Box, z) <= MapSources.MostPictures),
                }),
                work = _work is not { } w ? null : new { area = w.Area, name = w.Name, stage = w.Stage, done = w.Done, total = w.Total, bytes = w.Bytes, code = w.Code, waiting = w.EndedUtc is null && _sources.Waiting, startedUtc = w.StartedUtc, endedUtc = w.EndedUtc },
            };
        }
    }

    // ---- changes ----

    private Area? Find(string? id) => _kept.Areas.FirstOrDefault(a => a.Id == id);
    private string? Edit(string id, Func<Area, Area> change)
    {
        lock (_gate) return Find(id) is null ? "not_found" : Change(k => k with { Areas = [.. k.Areas.Select(a => a.Id == id ? change(a) : a)] }) ? null : "not_saved";
    }

    public string? Use(string id) { lock (_gate) return Find(id) is null ? "not_found" : Change(k => k with { Used = id }) ? null : "not_saved"; }
    public string? Rename(string id, string name) => ValidName(name) ? Edit(id, a => a with { Name = name }) : "invalid_request";
    public string? SetFirst(string first) => first is not (Street or Satellite) ? "invalid_request" : Change(k => k with { First = first }) ? null : "not_saved";

    public string? Remove(string id, bool onlyPictures)
    {
        lock (_gate)
        {
            if (Find(id) is not { } area) return "not_found";
            if (Busy && _work!.Area == id) return "busy";
            if (onlyPictures) { if (Edit(id, a => a with { Satellite = null }) is { } code) return code; Delete(area, area.Satellite); return null; }
            if (!Change(k => k with { Areas = [.. k.Areas.Where(a => a.Id != id)] })) return "not_saved";
            try
            {
                if (area.FromOlder) DeleteOlder();
                Directory.Delete(Path.Combine(AreasRoot, id), true);
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { /* Tidy does it at the next start */ }
            return null;
        }
    }

    private void Delete(Area area, Layer? layer)
    {
        try { if (layer is not null) File.Delete(FileOf(area.Id, layer.File)); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { /* Tidy does it at the next start */ }
    }

    // ---- downloads ----

    // Where: an area that is here, or a place and how far around it. Zoom 0: no pictures.
    public sealed record Wish(string? Id, string? Name, double Lat, double Lon, double Km, bool Streets, int Zoom);
    private bool Busy => _work is { EndedUtc: null };

    private string? Check(Wish w, out Area? area, out MapBox? box)
    {
        (area, box) = (null, null);
        if (w.Zoom is not 0 and (< 12 or > MapSources.PictureZoom) || (!w.Streets && w.Zoom == 0)) return "invalid_request";
        if (w.Id is not null) { lock (_gate) area = Find(w.Id); if (area is null) return "not_found"; box = area.Box; return null; }
        if (!w.Streets || !(Math.Abs(w.Lat) <= 80 && Math.Abs(w.Lon) <= 180) || !(w.Km is >= 1 and <= 200)) return "invalid_request";
        box = Pmtiles.Around(w.Lat, w.Lon, w.Km);
        return box.Valid ? null : "invalid_request";
    }

    // Asks the sources how much it would be. Nothing is kept.
    public async Task<(string? Code, object? Size)> SizeAsync(Wish wish, CancellationToken stop)
    {
        if (!Enabled) return ("off", null);
        if (Check(wish, out _, out var box) is { } code) return (code, null);
        try
        {
            var streets = wish.Streets ? _sources.PlanStreetsAsync(box!, stop) : null;
            var pictures = wish.Zoom > 0 ? _sources.PlanPicturesAsync(box!, wish.Zoom, stop) : null;
            string? noPictures = null;
            MapSources.PicturePlan? found = null;
            // A street map is of use without pictures, so then only that is told.
            if (pictures is not null) try { found = await pictures; } catch (MapFailed error) when (wish.Streets) { noPictures = error.Code; }
            var street = streets is null ? null : await streets;
            return (null, new
            {
                street = street is null ? null : new { bytes = street.Bytes, date = street.Date },
                satellite = found is null ? null : new { bytes = found.Bytes, pictures = found.Count }, noPictures,
                enough = FreeBytes - KeepFreeBytes > (street?.Bytes ?? 0) + (found?.Bytes ?? 0),
            });
        }
        catch (MapFailed error) { return (error.Code, null); }
    }

    public string? Start(Wish wish)
    {
        if (!Enabled) return "off";
        if (Check(wish, out var area, out var box) is { } code) return code;
        if (area is null && !ValidName(wish.Name)) return "invalid_request";
        return Begin(area?.Id ?? NewId(), area?.Name ?? wish.Name!, area is null, (id, stop) => DownloadAsync(id, area?.Name ?? wish.Name!, area is null, box!, wish, stop));
    }

    private string? Begin(string id, string name, bool fresh, Func<string, CancellationToken, Task<string?>> run)
    {
        lock (_gate)
        {
            if (Busy) return "busy";
            if (fresh && _kept.Areas.Length >= MostAreas) return "too_many";
            _cancel?.Dispose();
            _cancel = CancellationTokenSource.CreateLinkedTokenSource(_stopping.Token);
            _work = new(id, name, "checking", 0, 0, 0, null, DateTimeOffset.UtcNow, null);
            var stop = _cancel.Token;
            _running = Task.Run(async () =>
            {
                string stage = "done", code = "";
                try { code = await run(id, stop) ?? ""; }
                catch (OperationCanceledException) when (stop.IsCancellationRequested) { stage = "cancelled"; }
                catch (MapFailed error) { (stage, code) = ("failed", error.Code); }
                catch (Exception error)
                {
                    (stage, code) = ("failed", error is IOException or UnauthorizedAccessException ? "disk" : "failed");
                    _log.LogWarning("A map was not added ({Kind}).", error.GetType().Name); // without the place it is of
                }
                lock (_gate) _work = _work! with { Stage = stage, Code = code.Length > 0 ? code : null, EndedUtc = DateTimeOffset.UtcNow };
            }, CancellationToken.None);
            return null;
        }
    }

    private void Tell(string stage, long done, long total, long bytes) { lock (_gate) if (Busy) _work = _work! with { Stage = stage, Done = done, Total = total, Bytes = bytes }; }

    // The streets are in use as soon as they are here, also when the pictures then fail. Gives a code when it worked, but not all was there.
    private async Task<string?> DownloadAsync(string id, string name, bool fresh, MapBox box, Wish wish, CancellationToken stop)
    {
        var streets = wish.Streets ? await _sources.PlanStreetsAsync(box, stop) : null;
        MapSources.PicturePlan? pictures = null;
        MapFailed? later = null;
        if (wish.Zoom > 0) try { pictures = await _sources.PlanPicturesAsync(box, wish.Zoom, stop); } catch (MapFailed error) when (streets is not null) { later = error; }
        if (FreeBytes - KeepFreeBytes < (streets?.Bytes ?? 0) + (pictures?.Bytes ?? 0)) throw new MapFailed("no_space");
        long missing = 0;
        if (streets is not null)
            await AddAsync(id, name, fresh, box, Street, streets.Date, (to, ct) => _sources.GetStreetsAsync(streets, box, to, (done, total) => Tell("streets", done, total, done), ct), stop);
        if (later is not null) throw later;
        if (pictures is not null)
            await AddAsync(id, name, false, box, Satellite, DateTime.UtcNow.ToString("yyyy-MM-dd"), async (to, ct) => missing = await _sources.GetPicturesAsync(pictures, to, (done, total, bytes) => Tell("pictures", done, total, bytes), ct), stop);
        return missing > 0 ? "some_missing" : null;
    }

    private async Task AddAsync(string id, string name, bool fresh, MapBox? box, string kind, string date, Func<Stream, CancellationToken, Task> write, CancellationToken stop)
    {
        var part = Path.Combine(_root, NewId() + ".part");
        try
        {
            await using (var to = new FileStream(part, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 1 << 17, FileOptions.Asynchronous))
            {
                await write(new Guarded(to, this), stop);
                await to.FlushAsync(stop);
            }
            Place(part, id, name, fresh, box, kind, date);
        }
        finally { try { File.Delete(part); } catch (Exception error) when (error is IOException or UnauthorizedAccessException) { } }
    }

    private void Place(string part, string id, string name, bool fresh, MapBox? box, string kind, string date)
    {
        var layer = Admit(part, id, kind, date, out var found);
        Area? before;
        bool kept;
        lock (_gate)
        {
            before = Find(id);
            kept = fresh ? Change(k => k with { Used = id, Areas = [.. k.Areas, new(id, name, box ?? found, layer, null)] })
                : before is not null && Edit(id, a => kind == Street ? a with { Street = layer } : a with { Satellite = layer }) is null;
        }
        if (!kept) { try { File.Delete(FileOf(id, layer.File)); } catch (IOException) { } throw new MapFailed("disk"); }
        if (before is not null) Delete(before, kind == Street ? before.Street : before.Satellite);
    }

    // A file from the admin's own computer, for a server without internet. A street map is a new area; pictures go with the map in use.
    public async Task<string?> AddFileAsync(string name, Stream from, long? bytes, CancellationToken stop)
    {
        if (!Enabled) return "off";
        if (!ValidName(name)) return "invalid_request";
        if (bytes > FreeBytes - KeepFreeBytes) return "no_space";
        var part = Path.Combine(_root, NewId() + ".part");
        var ended = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        try
        {
            if (Begin(NewId(), name, true, async (id, cancel) =>
            {
                try
                {
                    using var both = CancellationTokenSource.CreateLinkedTokenSource(stop, cancel);
                    Pmtiles.Header header;
                    await using (var to = new FileStream(part, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 1 << 17, FileOptions.Asynchronous))
                    {
                        var guarded = new Guarded(to, this);
                        var buffer = new byte[1 << 17];
                        long done = 0;
                        for (int read; (read = await from.ReadAsync(buffer, both.Token)) > 0;) { await guarded.WriteAsync(buffer.AsMemory(0, read), both.Token); Tell("file", done += read, bytes ?? 0, done); }
                        await to.FlushAsync(both.Token);
                        header = CheckFile(to);
                    }
                    var today = DateTime.UtcNow.ToString("yyyy-MM-dd");
                    if (header.Kind == Pmtiles.Vector) { Place(part, id, name, true, null, Street, today); return null; }
                    Area? used;
                    lock (_gate) used = Find(_kept.Used);
                    if (used is null || !used.Box.Meets(header.Box)) throw new MapFailed("other_place");
                    Place(part, used.Id, used.Name, false, null, Satellite, today);
                    return null;
                }
                catch (Exception error) when (error is Microsoft.AspNetCore.Http.BadHttpRequestException or Microsoft.AspNetCore.Connections.ConnectionResetException || (error is OperationCanceledException && stop.IsCancellationRequested)) { throw new MapFailed("cut_off"); }
                finally { ended.TrySetResult(); }
            }) is { } busy) return busy;
            await ended.Task; // the request's body is only there while the request is
            await _running;
            lock (_gate) return _work?.Code ?? (_work?.Stage == "cancelled" ? "cancelled" : null);
        }
        finally { try { File.Delete(part); } catch (Exception error) when (error is IOException or UnauthorizedAccessException) { } }
    }

    // Stops in time when something else fills the disk meanwhile.
    private sealed class Guarded(FileStream to, MapLibrary library) : Stream
    {
        private long _next;
        public override async ValueTask WriteAsync(ReadOnlyMemory<byte> bytes, CancellationToken stop = default)
        {
            if ((_next -= bytes.Length) < 0) { if (library.FreeBytes < KeepFreeBytes) throw new MapFailed("no_space"); _next = 16 * 1024 * 1024; }
            await to.WriteAsync(bytes, stop);
        }
        public override Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken stop) => WriteAsync(buffer.AsMemory(offset, count), stop).AsTask();
        public override void Write(byte[] buffer, int offset, int count) => to.Write(buffer, offset, count);
        public override void Write(ReadOnlySpan<byte> bytes) => to.Write(bytes);
        public override int Read(byte[] buffer, int offset, int count) => to.Read(buffer, offset, count);
        public override void Flush() => to.Flush();
        public override long Seek(long offset, SeekOrigin origin) => to.Seek(offset, origin);
        public override void SetLength(long value) => to.SetLength(value);
        public override bool CanRead => true;
        public override bool CanSeek => true;
        public override bool CanWrite => true;
        public override long Length => to.Length;
        public override long Position { get => to.Position; set => to.Position = value; }
    }

    public void Cancel() { lock (_gate) if (Busy) _cancel?.Cancel(); }
    public void Dismiss() { lock (_gate) if (!Busy) _work = null; }

    public void Dispose()
    {
        _stopping.Cancel();
        try { _running.Wait(TimeSpan.FromSeconds(3)); } catch (AggregateException) { }
    }
}
