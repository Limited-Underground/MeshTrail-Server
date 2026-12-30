using System.ComponentModel.DataAnnotations;

namespace TrailServer.Api.Configuration;

public sealed class OperatorNotesOptions
{
    public const string SectionName = "TrailServer:OperatorNotes";

    public bool WritesEnabled { get; init; }

    [Range(1, 100)]
    public int MaximumListLimit { get; init; } = 100;
}
