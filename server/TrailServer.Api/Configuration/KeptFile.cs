namespace TrailServer.Api.Configuration;

// One file of records that must not be lost quietly. When it is found damaged it is set aside, and told for a week;
// it is never written over before that. An empty name keeps nothing. The caller takes care that only one thread writes.
public sealed class KeptFile(string file, TimeSpan keptFor)
{
    private readonly string _aside = file + ".unreadable";
    // Set when the file could not be read and not be set aside either: it is not written over until it is.
    private DateTimeOffset? _inTheWayUtc;

    // When a damaged one was found, in the last week.
    public DateTimeOffset? LostUtc
    {
        get
        {
            if (file.Length == 0) return null;
            if (_inTheWayUtc is not null) return _inTheWayUtc;
            var at = File.GetLastWriteTimeUtc(_aside); // the year 1601 when there is none
            return DateTime.UtcNow - at is var since && since < TimeSpan.FromDays(7) ? at : null;
        }
    }

    public bool Write(Action<Stream> write)
    {
        if (_inTheWayUtc is not null && !SetAside()) return false;
        if (file.Length == 0) return true;
        try { PrivateFile.Replace(file, write); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return false; }
        return true;
    }

    // use: takes the content, or throws JsonException or gives false when it is not usable. False when there was a
    // file that could not be used.
    public bool Read(Func<byte[], bool> use)
    {
        if (file.Length == 0) return true;
        try { if (File.GetLastWriteTimeUtc(_aside) < DateTime.UtcNow - keptFor) File.Delete(_aside); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        if (!File.Exists(file)) return true;
        try { if (use(Bytes())) return true; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or System.Text.Json.JsonException or NotSupportedException) { }
        if (!SetAside()) _inTheWayUtc = DateTimeOffset.UtcNow;
        return false;
    }

    private bool SetAside()
    {
        try
        {
            File.Move(file, _aside, overwrite: true);
            File.SetLastWriteTimeUtc(_aside, DateTime.UtcNow);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return false; }
        _inTheWayUtc = null;
        return true;
    }

    // The disk may be busy for a moment; that must not cost the records.
    private byte[] Bytes()
    {
        for (var tries = 1; ; tries++)
            try { return File.ReadAllBytes(file); }
            catch (IOException) when (tries < 5) { Thread.Sleep(200); }
    }
}
