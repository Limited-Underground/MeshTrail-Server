using System.Buffers.Binary;
using System.IO.Compression;

namespace TrailServer.Api.Maps;

public sealed record MapBox(double West, double South, double East, double North)
{
    public bool Valid => double.IsFinite(West + South + East + North) && West >= -180 && East <= 180 && South >= -85.06 && North <= 85.06 && West < East && South < North;
    public bool Meets(MapBox other) => West < other.East && other.West < East && South < other.North && other.South < North;
}

// Something about a map that can be told to the admin by its code.
public sealed class MapFailed(string code) : Exception(code) { public string Code => Message; }

// One file with all tiles of an area, PMTiles version 3: https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md
public static class Pmtiles
{
    public const int HeaderBytes = 127, FrontBytes = 16384; // the header and the first list of tiles are in the front
    public const byte Vector = 1, Png = 2, Jpeg = 3, Webp = 4, Avif = 5;
    private const int MaximumListBytes = 64 * 1024 * 1024;

    public sealed record Header(long RootAt, long RootBytes, long AboutAt, long AboutBytes, long ListsAt, long ListsBytes, long TilesAt, long TilesBytes,
        byte ListPacking, byte TilePacking, byte Kind, int MinZoom, int MaxZoom, MapBox Box);

    // Run: how many tiles in a row are this same one; 0: not a tile but another list.
    public readonly record struct Entry(ulong Id, long At, int Bytes, uint Run);

    public static Header ReadHeader(ReadOnlySpan<byte> b)
    {
        if (b.Length < HeaderBytes || !b[..7].SequenceEqual("PMTiles"u8) || b[7] != 3) throw new MapFailed("not_a_map");
        var n = new long[8];
        for (var i = 0; i < 8; i++) if ((n[i] = BinaryPrimitives.ReadInt64LittleEndian(b[(8 + 8 * i)..])) < 0) throw new MapFailed("not_a_map");
        double Degrees(ReadOnlySpan<byte> at) => BinaryPrimitives.ReadInt32LittleEndian(at) / 1e7;
        var header = new Header(n[0], n[1], n[2], n[3], n[4], n[5], n[6], n[7], b[97], b[98], b[99], b[100], b[101],
            new(Degrees(b[102..]), Degrees(b[106..]), Degrees(b[110..]), Degrees(b[114..])));
        if (header.RootBytes is < 1 or > MaximumListBytes || header.AboutBytes > MaximumListBytes || header.ListPacking is not (1 or 2) || header.MinZoom > header.MaxZoom || header.MaxZoom > 24)
            throw new MapFailed("not_a_map");
        return header;
    }

    public static byte[] Unpack(byte[] bytes, byte packing)
    {
        if (packing == 1) return bytes;
        try
        {
            using var from = new GZipStream(new MemoryStream(bytes), CompressionMode.Decompress);
            using var to = new MemoryStream();
            var part = new byte[64 * 1024];
            for (int read; (read = from.Read(part)) > 0;)
            {
                to.Write(part, 0, read);
                if (to.Length > MaximumListBytes) throw new MapFailed("not_a_map");
            }
            return to.ToArray();
        }
        catch (InvalidDataException) { throw new MapFailed("not_a_map"); }
    }

    private static byte[] Pack(byte[] bytes)
    {
        using var to = new MemoryStream();
        using (var gzip = new GZipStream(to, CompressionLevel.Optimal)) gzip.Write(bytes);
        return to.ToArray();
    }

    public static Entry[] ReadList(byte[] packed, byte packing)
    {
        var bytes = Unpack(packed, packing);
        var at = 0;
        ulong Next()
        {
            ulong value = 0;
            for (var shift = 0; shift < 64; shift += 7)
            {
                if (at >= bytes.Length) throw new MapFailed("not_a_map");
                var part = bytes[at++];
                value |= (ulong)(part & 127) << shift;
                if (part < 128) return value;
            }
            throw new MapFailed("not_a_map");
        }
        var count = Next();
        if (count > (ulong)bytes.Length) throw new MapFailed("not_a_map"); // each takes more than a byte
        var (ids, runs, sizes, list) = (new ulong[count], new uint[count], new int[count], new Entry[count]);
        ulong id = 0;
        for (var i = 0; i < ids.Length; i++) ids[i] = id += Next();
        for (var i = 0; i < ids.Length; i++) runs[i] = (uint)Math.Min(Next(), uint.MaxValue);
        for (var i = 0; i < ids.Length; i++) if ((sizes[i] = (int)Math.Min(Next(), int.MaxValue)) is < 1 or > MaximumListBytes) throw new MapFailed("not_a_map");
        for (var i = 0; i < ids.Length; i++)
        {
            var place = (long)Math.Min(Next(), long.MaxValue);
            if (place == 0 && i == 0) throw new MapFailed("not_a_map");
            list[i] = new(ids[i], place == 0 ? list[i - 1].At + list[i - 1].Bytes : place - 1, sizes[i], runs[i]);
        }
        return list;
    }

    private static byte[] WriteList(ReadOnlySpan<Entry> list)
    {
        var to = new MemoryStream();
        void Put(ulong value) { for (; value > 127; value >>= 7) to.WriteByte((byte)(value | 128)); to.WriteByte((byte)value); }
        Put((ulong)list.Length);
        ulong before = 0;
        foreach (var e in list) { Put(e.Id - before); before = e.Id; }
        foreach (var e in list) Put(e.Run);
        foreach (var e in list) Put((ulong)e.Bytes);
        for (var i = 0; i < list.Length; i++) Put(i > 0 && list[i].At == list[i - 1].At + list[i - 1].Bytes ? 0 : (ulong)list[i].At + 1);
        return Pack(to.ToArray());
    }

    // The entry a tile is in: the tile itself, or the list to look in next. Null: there is no such tile.
    public static Entry? Find(Entry[] list, ulong id)
    {
        int low = 0, high = list.Length - 1;
        while (low <= high)
        {
            var middle = (low + high) / 2;
            if (list[middle].Id <= id) low = middle + 1; else high = middle - 1;
        }
        return high >= 0 && (list[high].Run == 0 || id < list[high].Id + list[high].Run) ? list[high] : null;
    }

    // Tiles are numbered along a curve that keeps neighbours together, all of one zoom after those of the zoom before.
    public static ulong Id(int zoom, int x, int y)
    {
        ulong id = ((1UL << (2 * zoom)) - 1) / 3;
        for (var side = 1L << zoom >> 1; side > 0; side >>= 1)
        {
            int rx = (x & side) != 0 ? 1 : 0, ry = (y & side) != 0 ? 1 : 0;
            id += (ulong)(side * side * ((3 * rx) ^ ry));
            if (ry == 0)
            {
                if (rx == 1) (x, y) = ((int)(side - 1 - (x & (side - 1))), (int)(side - 1 - (y & (side - 1))));
                (x, y) = (y, x);
            }
            x &= (int)side - 1; y &= (int)side - 1;
        }
        return id;
    }

    private static (int X, int Y) At(double lon, double lat, int zoom)
    {
        double n = 1L << zoom, y = (1 - Math.Asinh(Math.Tan(lat * Math.PI / 180)) / Math.PI) / 2 * n;
        return (Math.Clamp((int)Math.Floor((lon + 180) / 360 * n), 0, (int)n - 1), Math.Clamp((int)Math.Floor(y), 0, (int)n - 1));
    }

    private static (int Left, int Top, int Right, int Bottom) Range(MapBox box, int zoom)
    {
        const double inside = 1e-7; // an edge on a border between tiles does not take in the next one
        var (left, top) = At(box.West + inside, box.North - inside, zoom);
        var (right, bottom) = At(box.East - inside, box.South + inside, zoom);
        return (left, top, right, bottom);
    }

    public static long Count(MapBox box, int maxZoom) =>
        Enumerable.Range(0, maxZoom + 1).Select(z => Range(box, z)).Sum(r => (r.Right - r.Left + 1L) * (r.Bottom - r.Top + 1));

    // In the order of their numbers.
    public static (ulong Id, int Zoom, int X, int Y)[] TilesOf(MapBox box, int maxZoom)
    {
        var list = new List<(ulong Id, int Zoom, int X, int Y)>();
        for (var zoom = 0; zoom <= maxZoom; zoom++)
        {
            var r = Range(box, zoom);
            for (var x = r.Left; x <= r.Right; x++) for (var y = r.Top; y <= r.Bottom; y++) list.Add((Id(zoom, x, y), zoom, x, y));
        }
        list.Sort((a, b) => a.Id.CompareTo(b.Id));
        return [.. list];
    }

    // An area around a place, in whole tiles of zoom 13 (4 km wide at 40 degrees from the equator, less farther away). The area is on the open map page, and its middle must
    // not give away the place itself: all that can be told from it is which of those tiles the place is in.
    public static MapBox Around(double lat, double lon, double km)
    {
        const int zoom = 13;
        double n = 1 << zoom, wide = 40075.017 * Math.Cos(lat * Math.PI / 180) / n;
        var steps = (int)Math.Ceiling(km / wide);
        var (x, y) = At(lon, lat, zoom);
        double Lon(double at) => Math.Clamp(at, 0, n) / n * 360 - 180;
        double Lat(double at) => Math.Atan(Math.Sinh(Math.PI * (1 - 2 * Math.Clamp(at, 0, n) / n))) * 180 / Math.PI;
        return new(Lon(x - steps), Lat(y + steps + 1), Lon(x + steps + 1), Lat(y - steps));
    }

    // Writes a map file. The tiles come right after the front, the lists and the description after the tiles,
    // so that nothing has to be known before the first tile.
    public sealed class Writer
    {
        private readonly Stream _to;
        private readonly List<Entry> _entries = [];
        private long _bytes;
        private ulong _tiles;

        public Writer(Stream to) { _to = to; to.SetLength(FrontBytes); to.Position = FrontBytes; }

        public long Bytes => _bytes;

        // Bytes that hold one or more tiles; gives their place, for Tile.
        public async Task<long> PutAsync(ReadOnlyMemory<byte> bytes, CancellationToken stop)
        {
            var at = _bytes;
            await _to.WriteAsync(bytes, stop);
            _bytes += bytes.Length;
            return at;
        }

        // In the order of their numbers.
        public void Tile(ulong id, long at, int bytes)
        {
            _tiles++;
            if (_entries.Count > 0 && _entries[^1] is var last && last.At == at && last.Bytes == bytes && last.Id + last.Run == id) _entries[^1] = last with { Run = last.Run + 1 };
            else _entries.Add(new(id, at, bytes, 1));
        }

        public void Finish(byte[] about, byte kind, byte packing, int maxZoom, MapBox box)
        {
            if (_entries.Count == 0) throw new MapFailed("nothing_there");
            var all = _entries.ToArray();
            byte[] root = WriteList(all), lists = [];
            for (var each = 4096; root.Length > FrontBytes - HeaderBytes; each *= 2)
            {
                var parts = new MemoryStream();
                var top = new List<Entry>();
                for (var i = 0; i < all.Length; i += each)
                {
                    var part = WriteList(all.AsSpan(i, Math.Min(each, all.Length - i)));
                    top.Add(new(all[i].Id, parts.Length, part.Length, 0));
                    parts.Write(part);
                }
                (root, lists) = (WriteList([.. top]), parts.ToArray());
            }
            about = Pack(about);
            _to.Write(lists);
            _to.Write(about);
            var h = new byte[HeaderBytes];
            "PMTiles"u8.CopyTo(h);
            h[7] = 3;
            long[] n = [HeaderBytes, root.Length, FrontBytes + _bytes + lists.Length, about.Length, FrontBytes + _bytes, lists.Length, FrontBytes, _bytes,
                (long)_tiles, all.Length, all.Select(e => e.At).Distinct().Count()];
            for (var i = 0; i < n.Length; i++) BinaryPrimitives.WriteInt64LittleEndian(h.AsSpan(8 + 8 * i), n[i]);
            (h[96], h[97], h[98], h[99], h[100], h[101]) = (1, 2, packing, kind, 0, (byte)maxZoom);
            double[] corners = [box.West, box.South, box.East, box.North];
            // A hair inside the edges, so that rounding never makes a reader ask for the tiles beside them.
            for (var i = 0; i < 4; i++) BinaryPrimitives.WriteInt32LittleEndian(h.AsSpan(102 + 4 * i), (int)Math.Round(corners[i] * 1e7) + (i < 2 ? 1 : -1));
            h[118] = (byte)Math.Min(9, maxZoom);
            BinaryPrimitives.WriteInt32LittleEndian(h.AsSpan(119), (int)Math.Round((box.West + box.East) / 2 * 1e7));
            BinaryPrimitives.WriteInt32LittleEndian(h.AsSpan(123), (int)Math.Round((box.South + box.North) / 2 * 1e7));
            _to.Position = 0;
            _to.Write(h);
            _to.Write(root);
        }
    }
}
