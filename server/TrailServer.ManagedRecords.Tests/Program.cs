using System.Text.Json;
using TrailServer.Api.Domain;

var count = 0;
void Check(bool condition, string label)
{
    if (!condition) throw new InvalidOperationException(label);
    count++;
}
var key = Guid.Parse("a8255270-4216-4b13-bebf-ddce23ca0cbe");
var device = Guid.Parse("520c1129-aabb-498d-93cc-887c0b5d285d");
Check(ManagedRecordValidation.IsValid(new CreateManagedRecord(key, "Trail team", true)), "valid record");
Check(ManagedRecordValidation.IsValid(new CreateManagedRecord(key, new string('a', 80), true)), "maximum name");
foreach (var name in new string?[] { null, "", " ", " Team", "Team ", new string('a', 81), "A\0B", "A\nB", "\tA", "A\u200bB", "A\u2028B", "A\ud800B" })
    Check(!ManagedRecordValidation.IsValid(new CreateManagedRecord(key, name!, true)), "invalid name");
Check(!ManagedRecordValidation.IsValid((CreateManagedRecord?)null), "null record");
Check(!ManagedRecordValidation.IsValid(new CreateManagedRecord(Guid.Empty, "Team", true)), "empty key");
Check(!ManagedRecordValidation.IsValid(new CreateManagedRecord(key, "Team", false)), "missing authority");
Check(ManagedRecordValidation.IsValid(new CreateMembership(key, device, true)), "valid membership");
Check(!ManagedRecordValidation.IsValid((CreateMembership?)null), "null membership");
Check(!ManagedRecordValidation.IsValid(new CreateMembership(Guid.Empty, device, true)), "membership empty key");
Check(!ManagedRecordValidation.IsValid(new CreateMembership(key, Guid.Empty, true)), "membership empty device");
Check(!ManagedRecordValidation.IsValid(new CreateMembership(key, device, false)), "membership authority");
Check(ManagedRecordValidation.SameName(" Team ", "Team"), "comparison trims");
Check(!ManagedRecordValidation.SameName("Team", "team"), "comparison ordinal");
Check(!ManagedRecordValidation.SameName("Team", "Other"), "different content");
Check(!ManagedRecordValidation.SameName("A\nB", "A\nB"), "invalid content cannot match");
Check(!ManagedRecordValidation.SameName(null, null), "null cannot match");
Check(!ManagedRecordValidation.IsValid(JsonSerializer.Deserialize<CreateManagedRecord>("{}")), "missing fields");
try
{
    JsonSerializer.Deserialize<CreateManagedRecord>("{\"HardwareAddress\":\"ignored\"}");
    throw new InvalidOperationException("unknown fields accepted");
}
catch (JsonException) { count++; }
Console.WriteLine($"Managed-record pure contracts: {count} checks passed.");
