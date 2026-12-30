using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;

namespace TrailServer.Api.Maps;

public sealed class MapOptions
{
    public const string SectionName = "TrailServer:Maps";
    public bool Enabled { get; init; }
    public string? RootDirectory { get; init; }
    // The map is a read-only view for anyone on the local network (decision 0014).
    public bool OpenOnLocalNetwork { get; init; } = true;
    // Where maps come from. {0} is the build, or the zoom, row and column of a picture.
    public string StreetList { get; init; } = "https://build-metadata.protomaps.dev/builds.json";
    public string StreetFile { get; init; } = "https://build.protomaps.com/{0}";
    public string Pictures { get; init; } = "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{0}/{1}/{2}";
    public int RetryMilliseconds { get; init; } = 1000;
}

// Gets maps over the internet, only when an admin asked for one. Whoever runs the source can tell which area it is.
// Streets: the parts of today's Protomaps world map that the area needs. Pictures: USGS The National Map, public domain, United States only.
public sealed class MapSources(MapOptions options, HttpClient http)
{
    public const int StreetZoom = 14, PictureZoom = 16;
    public const int MostPictures = 45_000, MostStreetTiles = 60_000; // USGS lets a map of up to 100,000 pictures be taken at once
    private const int AtOnce = 6, PartBytes = 4 * 1024 * 1024, GapBytes = 64 * 1024;

    public sealed record StreetPlan(string Url, string Date, Pmtiles.Header Header, (ulong Id, long At, int Bytes)[] Tiles, long Bytes);
    public sealed record PicturePlan(MapBox Box, int Zoom, long Count, long Bytes);

    public static HttpClient Client()
    {
        var http = new HttpClient(new SocketsHttpHandler { PooledConnectionLifetime = TimeSpan.FromMinutes(5), ConnectTimeout = TimeSpan.FromSeconds(15) }) { Timeout = Timeout.InfiniteTimeSpan };
        http.DefaultRequestHeaders.UserAgent.ParseAdd("offline-map-download/1.0");
        return http;
    }

    // It is trying again: the source, or the internet, has been gone for a while.
    public bool Waiting => _waiting;
    private volatile bool _waiting;
    // Three tries while somebody waits for an answer. A download that has begun is not lost to an internet that is gone for some minutes.
    private const int Quick = 3, Patient = 25;

    // Null: there is no such file.
    private async Task<byte[]?> GetAsync(string url, long at, long bytes, int most, int patience, CancellationToken stop)
    {
        for (var tries = 1; ; tries++)
        {
            try
            {
                using var limit = CancellationTokenSource.CreateLinkedTokenSource(stop);
                limit.CancelAfter(TimeSpan.FromSeconds(patience == Quick ? 25 : 120));
                using var request = new HttpRequestMessage(HttpMethod.Get, url);
                if (bytes > 0) request.Headers.Range = new RangeHeaderValue(at, at + bytes - 1);
                using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, limit.Token);
                if (response.StatusCode == HttpStatusCode.NotFound) { _waiting = false; return null; }
                if (response.StatusCode == (bytes > 0 ? HttpStatusCode.PartialContent : HttpStatusCode.OK))
                {
                    await using var body = await response.Content.ReadAsStreamAsync(limit.Token);
                    var to = new MemoryStream(bytes > 0 ? (int)bytes : 0);
                    var part = new byte[64 * 1024];
                    for (int read; (read = await body.ReadAsync(part, limit.Token)) > 0;)
                    {
                        to.Write(part, 0, read);
                        if (to.Length > most) throw new MapFailed("source_changed");
                    }
                    if (bytes == 0 || to.Length == bytes) { _waiting = false; return to.ToArray(); }
                }
                else if (response.StatusCode is not (HttpStatusCode.TooManyRequests or HttpStatusCode.RequestTimeout) && (int)response.StatusCode < 500) throw new MapFailed("source_changed");
            }
            catch (Exception error) when (error is HttpRequestException or IOException || (error is OperationCanceledException && !stop.IsCancellationRequested)) { }
            if (tries == patience) { _waiting = false; throw new MapFailed("no_internet"); }
            _waiting = tries > 2;
            await Task.Delay(options.RetryMilliseconds * Math.Min(30, 1 << Math.Min(tries - 1, 5)), stop); // some ten minutes in all
        }
    }

    private async Task<byte[]> PartAsync(string url, long at, long bytes, int patience, CancellationToken stop) =>
        bytes is > 0 and <= 64 * 1024 * 1024 && await GetAsync(url, at, bytes, (int)bytes, patience, stop) is { } part ? part : throw new MapFailed("source_changed");

    // Which parts of the newest world map the area needs. This reads only its lists of tiles.
    public async Task<StreetPlan> PlanStreetsAsync(MapBox box, CancellationToken stop)
    {
        if (Pmtiles.Count(box, StreetZoom) > MostStreetTiles) throw new MapFailed("too_large");
        string? key = null;
        try
        {
            using var builds = JsonDocument.Parse(await GetAsync(options.StreetList, 0, 0, 16 * 1024 * 1024, Quick, stop) ?? throw new MapFailed("source_changed"));
            // Only the version of the map data that this server's map style is for.
            foreach (var build in builds.RootElement.EnumerateArray())
                if (build.GetProperty("key").GetString() is { Length: 16 } name && name.EndsWith(".pmtiles", StringComparison.Ordinal) && name.AsSpan(0, 8).IndexOfAnyExceptInRange('0', '9') < 0
                    && build.GetProperty("version").GetString()?.StartsWith("4.", StringComparison.Ordinal) == true && string.CompareOrdinal(name, key) > 0) key = name;
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException or KeyNotFoundException) { throw new MapFailed("source_changed"); }
        if (key is null || !DateOnly.TryParseExact(key[..8], "yyyyMMdd", out var day)) throw new MapFailed("source_changed");

        var url = string.Format(options.StreetFile, key);
        var front = await PartAsync(url, 0, Pmtiles.FrontBytes, Quick, stop);
        var header = Pmtiles.ReadHeader(front);
        if (header.Kind != Pmtiles.Vector || header.MaxZoom < StreetZoom || header.RootAt + header.RootBytes > front.Length) throw new MapFailed("source_changed");
        var found = new List<(ulong Id, long At, int Bytes)>();
        var lists = new List<(Pmtiles.Entry[] List, ulong[] Ids)> { (Pmtiles.ReadList(front.AsSpan((int)header.RootAt, (int)header.RootBytes).ToArray(), header.ListPacking), Pmtiles.TilesOf(box, StreetZoom).Select(t => t.Id).ToArray()) };
        for (var depth = 0; lists.Count > 0; depth++)
        {
            if (depth == 4) throw new MapFailed("source_changed");
            var next = new Dictionary<long, (Pmtiles.Entry Entry, List<ulong> Ids)>();
            foreach (var (list, ids) in lists)
                foreach (var id in ids)
                {
                    if (Pmtiles.Find(list, id) is not { } entry) continue;
                    if (entry.Run > 0) found.Add((id, entry.At, entry.Bytes));
                    else if (next.TryGetValue(entry.At, out var others)) others.Ids.Add(id);
                    else next[entry.At] = (entry, [id]);
                }
            lists = (await Task.WhenAll(next.Values.Chunk(Math.Max(1, (next.Count + AtOnce - 1) / AtOnce)).Select(async some =>
            {
                var read = new List<(Pmtiles.Entry[], ulong[])>();
                foreach (var (entry, ids) in some) read.Add((Pmtiles.ReadList(await PartAsync(url, header.ListsAt + entry.At, entry.Bytes, Quick, stop), header.ListPacking), [.. ids]));
                return read;
            }))).SelectMany(x => x).ToList();
        }
        if (!found.Any(t => t.Id >= ((1UL << (2 * StreetZoom)) - 1) / 3)) throw new MapFailed("nothing_there");
        found.Sort((a, b) => a.Id.CompareTo(b.Id));
        return new(url, day.ToString("yyyy-MM-dd"), header, [.. found], found.DistinctBy(t => t.At).Sum(t => (long)t.Bytes));
    }

    public async Task GetStreetsAsync(StreetPlan plan, MapBox box, Stream to, Action<long, long> progress, CancellationToken stop)
    {
        // Tiles that are close together in the world map are read in one go.
        var parts = new List<(long At, long End)>();
        var tiles = plan.Tiles.DistinctBy(t => t.At).OrderBy(t => t.At).ToArray();
        foreach (var t in tiles)
            if (parts.Count > 0 && parts[^1] is var last && t.At >= last.At && t.At - last.End <= GapBytes && t.At + t.Bytes - last.At <= PartBytes) parts[^1] = (last.At, Math.Max(last.End, t.At + t.Bytes));
            else parts.Add((t.At, t.At + t.Bytes));
        var about = await PartAsync(plan.Url, plan.Header.AboutAt, plan.Header.AboutBytes, Patient, stop);
        var writer = new Pmtiles.Writer(to);
        var places = new Dictionary<long, long>(tiles.Length);
        var next = 0;
        await InOrderAsync(parts, (part, ct) => PartAsync(plan.Url, plan.Header.TilesAt + part.At, part.End - part.At, Patient, ct), async (part, bytes) =>
        {
            for (; next < tiles.Length && tiles[next].At < part.End; next++)
                places[tiles[next].At] = await writer.PutAsync(bytes.AsMemory((int)(tiles[next].At - part.At), tiles[next].Bytes), stop);
            progress(writer.Bytes, plan.Bytes);
        }, stop);
        foreach (var t in plan.Tiles) writer.Tile(t.Id, places[t.At], t.Bytes);
        writer.Finish(Pmtiles.Unpack(about, plan.Header.ListPacking), Pmtiles.Vector, plan.Header.TilePacking, StreetZoom, box);
    }

    // Looks at a few pictures of the area, to know whether there are any and how large they are.
    public async Task<PicturePlan> PlanPicturesAsync(MapBox box, int zoom, CancellationToken stop)
    {
        var count = Pmtiles.Count(box, zoom);
        if (count > MostPictures) throw new MapFailed("too_large");
        var tiles = Pmtiles.TilesOf(box, zoom).Where(t => t.Zoom == zoom).ToArray();
        var some = Enumerable.Range(0, Math.Min(12, tiles.Length)).Select(i => tiles[(int)((i + .5) * tiles.Length / Math.Min(12, tiles.Length))]);
        var sizes = (await Task.WhenAll(some.Select(t => PictureAsync(t.Zoom, t.X, t.Y, Quick, stop)))).Where(p => p is not null).Select(p => (long)p!.Length).ToArray();
        if (sizes.Length == 0) throw new MapFailed("no_pictures");
        return new(box, zoom, count, (long)(sizes.Average() * count * 1.05));
    }

    private async Task<byte[]?> PictureAsync(int zoom, int x, int y, int patience, CancellationToken stop)
    {
        var picture = await GetAsync(string.Format(options.Pictures, zoom, y, x), 0, 0, 2 * 1024 * 1024, patience, stop);
        if (picture is null) return null;
        // A page that asks to sign in to some Wi-Fi is not a picture.
        return picture.AsSpan().StartsWith((ReadOnlySpan<byte>)[0xFF, 0xD8]) || picture.AsSpan().StartsWith((ReadOnlySpan<byte>)[0x89, 0x50, 0x4E, 0x47]) ? picture : throw new MapFailed("source_changed");
    }

    // Gives how many there were not; the map page then shows a coarser one there.
    public async Task<long> GetPicturesAsync(PicturePlan plan, Stream to, Action<long, long, long> progress, CancellationToken stop)
    {
        var tiles = Pmtiles.TilesOf(plan.Box, plan.Zoom);
        var writer = new Pmtiles.Writer(to);
        long done = 0, missing = 0;
        await InOrderAsync(tiles, (t, ct) => PictureAsync(t.Zoom, t.X, t.Y, Patient, ct), async (t, picture) =>
        {
            if (picture is null) missing++;
            else writer.Tile(t.Id, await writer.PutAsync(picture, stop), picture.Length);
            progress(++done, tiles.Length, writer.Bytes);
        }, stop);
        writer.Finish("{\"name\":\"Satellite pictures\",\"attribution\":\"U.S. Geological Survey, National Geospatial Program\"}"u8.ToArray(), Pmtiles.Jpeg, 1, plan.Zoom, plan.Box);
        return missing;
    }

    // Gets a few at the same time and uses them in their order, so no more than a few are in memory.
    private static async Task InOrderAsync<T, TGot>(IReadOnlyList<T> list, Func<T, CancellationToken, Task<TGot>> get, Func<T, TGot, Task> use, CancellationToken stop)
    {
        using var all = CancellationTokenSource.CreateLinkedTokenSource(stop);
        var waiting = new Queue<(T Item, Task<TGot> Got)>();
        try
        {
            for (var i = 0; i < list.Count || waiting.Count > 0;)
            {
                while (i < list.Count && waiting.Count < AtOnce) { var item = list[i++]; waiting.Enqueue((item, get(item, all.Token))); }
                var (first, got) = waiting.Dequeue();
                await use(first, await got);
            }
        }
        finally
        {
            await all.CancelAsync();
            foreach (var (_, got) in waiting) try { await got; } catch { /* the first failure is the one that counts */ }
        }
    }
}
