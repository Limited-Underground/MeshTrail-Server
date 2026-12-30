using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Options;

namespace TrailServer.Api.Firmware;

public sealed class FirmwareOptions
{
    public const string SectionName = "TrailServer:Firmware";
    public string? RootDirectory { get; init; }
}

public sealed record FirmwarePart(string File, long Address, long Size, string Sha256);
public sealed record FirmwareManifest(int Format, string Id, string Name, string Board, string Version, string Build, bool Test, string Chip, int FlashMegabytes, IReadOnlyList<FirmwarePart> Parts);

// The board firmware an admin can install from the browser (a trial, docs/INSTALL-FIRMWARE.md). One folder for each, made by
// tools/new-firmware-folder.mjs and put here by hand. The server only reads them, and never talks to a board itself.
public sealed partial class FirmwareShelf(IOptions<FirmwareOptions> options)
{
    private const int Sector = 4096, MostParts = 16, MostFolders = 32;
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    [GeneratedRegex(@"\A[a-z0-9][a-z0-9.-]{0,63}\z")] private static partial Regex Id();
    [GeneratedRegex(@"\A[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}\z")] private static partial Regex FileName();
    [GeneratedRegex(@"\A[0-9a-f]{64}\z")] private static partial Regex Sha256();

    // Unusable: folders that are there but cannot be offered, so that the page can say so instead of looking empty.
    public (IReadOnlyList<FirmwareManifest> Firmware, int Unusable) List()
    {
        if (options.Value.RootDirectory is not { } root || !Directory.Exists(root)) return ([], 0);
        var folders = Directory.EnumerateDirectories(root).Select(f => Path.GetFileName(f)!).Where(n => !n.StartsWith('.')).Order(StringComparer.Ordinal).Take(MostFolders).ToList();
        var good = folders.Select(Read).OfType<FirmwareManifest>().ToList();
        return (good, folders.Count - good.Count);
    }

    public Stream? Open(string id, int part)
    {
        if (Read(id) is not { } manifest || part < 0 || part >= manifest.Parts.Count) return null;
        try { return File.OpenRead(Path.Combine(options.Value.RootDirectory!, id, manifest.Parts[part].File)); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return null; }
    }

    private FirmwareManifest? Read(string id)
    {
        if (options.Value.RootDirectory is not { } root || !Id().IsMatch(id)) return null;
        try
        {
            var folder = Path.Combine(root, id);
            var file = new FileInfo(Path.Combine(folder, "manifest.json"));
            if (!file.Exists || file.Length > 65536) return null;
            var m = JsonSerializer.Deserialize<FirmwareManifest>(File.ReadAllText(file.FullName), Json);
            return m is not null && m.Id == id && Sound(m, folder) ? m : null;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException) { return null; }
    }

    private static bool Sound(FirmwareManifest m, string folder)
    {
        // The trial is for one model only. The page knows no other.
        if (m.Format != 1 || new[] { m.Name, m.Board, m.Version, m.Build, m.Chip }.Any(t => string.IsNullOrWhiteSpace(t) || t.Length > 80)) return false;
        if (m is not { Board: "heltec-v4.2", Chip: "ESP32-S3", FlashMegabytes: 16 } || m.Parts is not { Count: > 0 and <= MostParts }) return false;
        long end = 0;
        foreach (var part in m.Parts.OrderBy(p => p?.Address))
        {
            if (part?.File is null || part.Sha256 is null || !FileName().IsMatch(part.File) || !Sha256().IsMatch(part.Sha256)) return false;
            // A write erases whole sectors, so no two parts may share one.
            if (part.Size < 1 || part.Address % Sector != 0 || part.Address < end || part.Address + part.Size > m.FlashMegabytes * 1048576L) return false;
            end = part.Address + part.Size;
            if (new FileInfo(Path.Combine(folder, part.File)) is not { Exists: true, LinkTarget: null } file || file.Length != part.Size) return false;
        }
        return true;
    }
}

public static class FirmwareEndpoints
{
    // For a signed-in admin (the group's filter sees to that).
    public static void MapFirmwareAdmin(RouteGroupBuilder admin)
    {
        admin.MapGet("/firmware", (FirmwareShelf shelf) => { var (firmware, unusable) = shelf.List(); return Results.Ok(new { firmware, unusable }); });
        admin.MapGet("/firmware/{id}/{part:int}", (string id, int part, FirmwareShelf shelf) =>
            shelf.Open(id, part) is { } stream ? Results.Stream(stream, "application/octet-stream") : Results.NotFound());
    }
}
