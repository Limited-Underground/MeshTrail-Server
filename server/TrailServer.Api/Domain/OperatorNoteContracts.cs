using System.Text.Json.Serialization;

namespace TrailServer.Api.Domain;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record CreateOperatorNoteRequest(
    Guid IdempotencyKey,
    string? Category,
    string? Summary,
    string? Details);

public sealed record OperatorNote(
    Guid NoteId,
    Guid IdempotencyKey,
    string Category,
    string Summary,
    string? Details,
    DateTimeOffset RecordedAtUtc);

public sealed record OperatorNoteInput(
    Guid IdempotencyKey,
    string Category,
    string Summary,
    string? Details);

public sealed record OperatorNoteError(string Code);

public sealed record OperatorNoteCreateResult(
    OperatorNote? Note,
    bool Created,
    bool Conflict);

public static class OperatorNoteContract
{
    public const int MaximumBodyBytes = 2048;
    public const int DefaultListLimit = 25;
    public const int MaximumListLimit = 100;
    public const string PrototypeRequestHeader = "X-Trail-Prototype-Request";

    private static readonly HashSet<string> Categories =
        new(StringComparer.Ordinal)
        {
            "general",
            "trail_condition",
            "maintenance",
        };

    public static bool TryNormalize(
        CreateOperatorNoteRequest? request,
        out OperatorNoteInput? input,
        out string errorCode)
    {
        input = null;
        errorCode = "invalid_request";

        if (request is null || request.IdempotencyKey == Guid.Empty)
        {
            return false;
        }

        var category = request.Category?.Trim();
        var summary = request.Summary?.Trim();
        var details = string.IsNullOrWhiteSpace(request.Details)
            ? null
            : request.Details.Trim();

        if (category is null || !Categories.Contains(category))
        {
            errorCode = "invalid_category";
            return false;
        }

        if (!IsBoundedText(summary, 160))
        {
            errorCode = "invalid_summary";
            return false;
        }

        if (details is not null && !IsBoundedText(details, 1000))
        {
            errorCode = "invalid_details";
            return false;
        }

        input = new(request.IdempotencyKey, category, summary!, details);
        errorCode = string.Empty;
        return true;
    }

    public static bool SameContent(OperatorNote existing, OperatorNoteInput requested) =>
        string.Equals(existing.Category, requested.Category, StringComparison.Ordinal)
        && string.Equals(existing.Summary, requested.Summary, StringComparison.Ordinal)
        && string.Equals(existing.Details, requested.Details, StringComparison.Ordinal);

    private static bool IsBoundedText(string? value, int maximumLength) =>
        value is { Length: > 0 }
        && value.Length <= maximumLength
        && !value.Any(char.IsControl);
}
