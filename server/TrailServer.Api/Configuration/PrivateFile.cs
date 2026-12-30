namespace TrailServer.Api.Configuration;

public static class PrivateFile
{
    // Replaces a file in one step, readable only by this account. A power cut leaves the old or the new one, whole.
    public static void Replace(string file, Action<Stream> write)
    {
        var next = file + ".new";
        File.Delete(next);
        var how = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write };
        if (!OperatingSystem.IsWindows()) how.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        using (var stream = new FileStream(next, how))
        {
            write(stream);
            stream.Flush(flushToDisk: true);
        }
        File.Move(next, file, overwrite: true);
    }
}
