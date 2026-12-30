using System.Text.Json;
using System.Text.RegularExpressions;

namespace TrailServer.Api.GatewayLink;

// The version of this server, from the one place that holds it: wwwroot/version.json. Number has the label of its status, as
// in the MeshTrail version tracker: 1.0.0-dev, 1.0.0-test, 1.0.0-demo, and 1.0.0 for a release. The commit is written into
// that file when an update package is made; a copy run straight from the source has none.
public sealed partial record ServerVersion(string? Number, string? Build)
{
    public static readonly ServerVersion Unknown = new(null, null);

    public static ServerVersion Read(Func<Stream> open)
    {
        try
        {
            using var stream = open();
            return Parse(stream);
        }
        catch (IOException) { return Unknown; }
        catch (UnauthorizedAccessException) { return Unknown; }
    }

    public static ServerVersion Parse(Stream json)
    {
        try
        {
            var file = JsonSerializer.Deserialize<File>(json, JsonSerializerOptions.Web);
            if (file?.Version is not { } number || !ThreeParts().IsMatch(number)) return Unknown;
            // Without a known status it is not told as a release.
            var label = file.Status switch { "dev" => "-dev", "test" => "-test", "demo" => "-demo", "release" => "", _ => null };
            if (label is null) return Unknown;
            return new(number + label, file.Commit is { } commit && Hash().IsMatch(commit) ? commit[..8] : null);
        }
        catch (JsonException) { return Unknown; }
    }

    private sealed record File(string? Version, string? Status, string? Commit);

    [GeneratedRegex(@"\A[0-9]+\.[0-9]+\.[0-9]+\z")] private static partial Regex ThreeParts();
    [GeneratedRegex(@"\A[0-9a-f]{40}\z")] private static partial Regex Hash();
}
