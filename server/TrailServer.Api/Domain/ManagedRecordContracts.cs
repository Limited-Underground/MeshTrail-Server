using System.Globalization;
using System.Text.Json.Serialization;

namespace TrailServer.Api.Domain;

public sealed record ManagedGroup(Guid Id, string Name, DateTimeOffset RecordedAtUtc);
public sealed record ManagedDevice(Guid Id, string Name, DateTimeOffset RecordedAtUtc);
public sealed record DeviceMembership(Guid GroupId, Guid DeviceId, Guid ActorId, DateTimeOffset RecordedAtUtc);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record CreateManagedRecord(Guid IdempotencyKey, string Name, bool AuthorityConfirmed);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record CreateMembership(Guid IdempotencyKey, Guid DeviceId, bool AuthorityConfirmed);

public static class ManagedRecordValidation
{
    public const int MaximumNameLength = 80;

    public static bool IsValidId(Guid id) => id != Guid.Empty;

    // Normalization is available for comparison only. Request validation requires
    // the submitted name itself to be trimmed, avoiding silent content changes.
    public static bool TryNormalizeName(string? value, out string normalized)
    {
        normalized = string.Empty;
        if (value is null || value.Length > MaximumNameLength)
            return false;
        foreach (var character in value)
        {
            var category = char.GetUnicodeCategory(character);
            if (category is UnicodeCategory.Control or UnicodeCategory.Format
                or UnicodeCategory.Surrogate or UnicodeCategory.OtherNotAssigned
                or UnicodeCategory.LineSeparator or UnicodeCategory.ParagraphSeparator)
                return false;
        }
        var trimmed = value.Trim();
        if (trimmed.Length == 0)
            return false;
        normalized = trimmed;
        return true;
    }

    public static bool IsValid(CreateManagedRecord? request) =>
        request is not null && IsValidId(request.IdempotencyKey)
        && request.AuthorityConfirmed
        && TryNormalizeName(request.Name, out var normalized)
        && string.Equals(request.Name, normalized, StringComparison.Ordinal);

    public static bool IsValid(CreateMembership? request) =>
        request is not null && IsValidId(request.IdempotencyKey)
        && IsValidId(request.DeviceId) && request.AuthorityConfirmed;

    public static bool SameName(string? left, string? right) =>
        TryNormalizeName(left, out var first)
        && TryNormalizeName(right, out var second)
        && string.Equals(first, second, StringComparison.Ordinal);
}
