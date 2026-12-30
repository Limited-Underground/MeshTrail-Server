using System.Text.Json;
using Microsoft.Extensions.Options;
using TrailServer.Api.Configuration;
using TrailServer.Api.Domain;
using TrailServer.Api.Security;

var tests = new (string Name, Action Run)[]
{
    ("named credentials and disabled boundaries", NamedAccountChecks.Run),
    ("named role boundaries", () => {
        foreach(var role in new string?[]{null,"","member","viewer"}) {
            if(TrailServer.Api.Endpoints.ManagedRecordEndpoints.CanAccess(role,"POST",false)) throw new Exception("write escalation");
            if(TrailServer.Api.Endpoints.ManagedRecordEndpoints.CanAccess(role,"GET",true)) throw new Exception("audit escalation");
        }
        if(!TrailServer.Api.Endpoints.ManagedRecordEndpoints.CanAccess("viewer","GET",false)||!TrailServer.Api.Endpoints.ManagedRecordEndpoints.CanAccess("admin","POST",true)) throw new Exception("valid role refused");
    }),
    ("valid note input is canonicalized", ValidInputIsCanonicalized),
    ("blank details canonicalize to null", BlankDetailsCanonicalizeToNull),
    ("idempotency key is required", IdempotencyKeyIsRequired),
    ("category allowlist fails closed", CategoryAllowlistFailsClosed),
    ("summary bounds fail closed", SummaryBoundsFailClosed),
    ("details bounds fail closed", DetailsBoundsFailClosed),
    ("control characters fail closed", ControlCharactersFailClosed),
    ("idempotent content comparison is exact", IdempotentContentComparisonIsExact),
    ("unknown JSON properties fail closed", UnknownJsonPropertiesFailClosed),
    ("request and list bounds stay finite", RequestAndListBoundsStayFinite),
    ("administrator token authentication fails closed", AdministratorTokenAuthenticationFailsClosed),
};

foreach (var test in tests)
{
    try
    {
        test.Run();
        Console.WriteLine($"PASS: {test.Name}");
    }
    catch (Exception exception)
    {
        Console.Error.WriteLine($"FAIL: {test.Name}: {exception.Message}");
        return 1;
    }
}

Console.WriteLine();
Console.WriteLine("OPERATOR_NOTES_SIMULATOR_RESULT=PASS");
return 0;

static void ValidInputIsCanonicalized()
{
    var request = new CreateOperatorNoteRequest(
        Guid.NewGuid(),
        " maintenance ",
        "  Inspect enclosure seal  ",
        "  Local bench note only.  ");
    Require(OperatorNoteContract.TryNormalize(request, out var input, out _), "valid input rejected");
    Require(input!.Category == "maintenance", "category not trimmed");
    Require(input.Summary == "Inspect enclosure seal", "summary not trimmed");
    Require(input.Details == "Local bench note only.", "details not trimmed");
}

static void BlankDetailsCanonicalizeToNull()
{
    var request = ValidRequest() with { Details = "  " };
    Require(OperatorNoteContract.TryNormalize(request, out var input, out _), "blank details rejected");
    Require(input!.Details is null, "blank details did not canonicalize to null");
}

static void IdempotencyKeyIsRequired()
{
    var request = ValidRequest() with { IdempotencyKey = Guid.Empty };
    Require(!OperatorNoteContract.TryNormalize(request, out _, out var code), "empty key accepted");
    Require(code == "invalid_request", "unexpected empty-key error");
}

static void CategoryAllowlistFailsClosed()
{
    var request = ValidRequest() with { Category = "radio_message" };
    Require(!OperatorNoteContract.TryNormalize(request, out _, out var code), "unknown category accepted");
    Require(code == "invalid_category", "unexpected category error");
}

static void SummaryBoundsFailClosed()
{
    foreach (var summary in new[] { "", "   ", new string('a', 161) })
    {
        var request = ValidRequest() with { Summary = summary };
        Require(!OperatorNoteContract.TryNormalize(request, out _, out var code), "invalid summary accepted");
        Require(code == "invalid_summary", "unexpected summary error");
    }

    var maximum = ValidRequest() with { Summary = new string('a', 160) };
    Require(OperatorNoteContract.TryNormalize(maximum, out _, out _), "maximum summary rejected");
}

static void DetailsBoundsFailClosed()
{
    var excessive = ValidRequest() with { Details = new string('a', 1001) };
    Require(!OperatorNoteContract.TryNormalize(excessive, out _, out var code), "excessive details accepted");
    Require(code == "invalid_details", "unexpected details error");
}

static void ControlCharactersFailClosed()
{
    var summary = ValidRequest() with { Summary = "Hidden\0content" };
    Require(!OperatorNoteContract.TryNormalize(summary, out _, out _), "summary NUL accepted");
    var details = ValidRequest() with { Details = "Unexpected\nline" };
    Require(!OperatorNoteContract.TryNormalize(details, out _, out _), "details control character accepted");
}

static void IdempotentContentComparisonIsExact()
{
    var key = Guid.NewGuid();
    var note = new OperatorNote(Guid.NewGuid(), key, "general", "Local check", null, DateTimeOffset.UtcNow);
    var same = new OperatorNoteInput(key, "general", "Local check", null);
    var changed = same with { Summary = "Different local check" };
    Require(OperatorNoteContract.SameContent(note, same), "identical content did not match");
    Require(!OperatorNoteContract.SameContent(note, changed), "changed content matched");
}

static void UnknownJsonPropertiesFailClosed()
{
    const string json = """
        {"idempotencyKey":"00000000-0000-0000-0000-000000000001","category":"general","summary":"test","unexpected":true}
        """;
    try
    {
        JsonSerializer.Deserialize<CreateOperatorNoteRequest>(json);
        throw new InvalidOperationException("unknown property accepted");
    }
    catch (JsonException)
    {
    }
}

static void RequestAndListBoundsStayFinite()
{
    Require(OperatorNoteContract.MaximumBodyBytes == 2048, "body bound drifted");
    Require(OperatorNoteContract.DefaultListLimit == 25, "default list bound drifted");
    Require(OperatorNoteContract.MaximumListLimit == 100, "maximum list bound drifted");
}

static void AdministratorTokenAuthenticationFailsClosed()
{
    var token = new string('a', AdminAccessToken.TokenCharacters);
    var tokenFile = Path.GetTempFileName();
    try
    {
        File.WriteAllText(tokenFile, token + Environment.NewLine);
        var authenticator = new AdminAccessToken(Options.Create(new AdminAccessOptions
        {
            Enabled = true,
            TokenFile = tokenFile,
        }));

        Require(authenticator.Authenticate($"Bearer {token}"), "exact bearer token rejected");
        Require(authenticator.Authenticate($"bearer {token}"), "case-insensitive bearer scheme rejected");
        Require(!authenticator.Authenticate(null), "missing authorization accepted");
        Require(!authenticator.Authenticate(token), "token without bearer scheme accepted");
        Require(!authenticator.Authenticate($"Bearer {new string('b', 64)}"), "wrong token accepted");
        Require(!authenticator.Authenticate($"Bearer {token} "), "token with trailing whitespace accepted");
        Require(!authenticator.Authenticate($"Bearer {token.ToUpperInvariant()}"), "non-canonical token accepted");

        const string kept = "82839443e50dc4b85aec749ef161364b5c7526aa13202915cbdcb9c974cb6220"; // printf 'meshtrail-admin-code-v1:%s' 0123456789ABCDEFGHJK | sha256sum
        foreach (var typed in new[] { "01234-56789-ABCDE-FGHJK", "0123456789abcdefghjk", " o1234 56789 abcde fghjk ", "0I234-56789-ABCDE-FGHJK", "0l234-56789-ABCDE-FGHJK" })
            Require(AdminAccessToken.FromShortCode(typed) == kept, "a short code must be the same however it is typed");
        foreach (var typed in new[] { "", "01234-56789-ABCDE-FGHJ", "01234-56789-ABCDE-FGHJKM", "01234-56789-ABCDE-FGHJU", "01234_56789_ABCDE_FGHJK", kept, new string(' ', 5000) })
            Require(AdminAccessToken.FromShortCode(typed) is null, "something else must not count as a short code");
        File.WriteAllText(tokenFile, kept + "\n");
        var shorter = new AdminAccessToken(Options.Create(new AdminAccessOptions { Enabled = true, TokenFile = tokenFile }));
        Require(shorter.Authenticate("Bearer 01234-56789-abcde-fghjk") && shorter.Authenticate("Bearer " + kept), "the short code or the kept value was refused");
        Require(!shorter.Authenticate("Bearer 01234-56789-abcde-fghjm") && !authenticator.Authenticate("Bearer 01234-56789-abcde-fghjk"), "a wrong short code was accepted");

        var guard = new SignInGuard(authenticator);
        const long minute = 60_000;
        (SignInGuard.Answer Answer, int WaitSeconds) Guess(long at, bool right = false, string device = "a") => guard.Try($"Bearer {(right ? token : new string('b', 64))}", device, at);
        for (var i = 1; i < SignInGuard.FreeTries; i++) Require(Guess(0) == (SignInGuard.Answer.Wrong, 0), "a few wrong codes must not wait");
        Require(Guess(0, right: true) == (SignInGuard.Answer.Right, 0) && Guess(0) == (SignInGuard.Answer.Wrong, 0), "the right code must start the count again");
        for (var i = 2; i < SignInGuard.FreeTries; i++) Guess(0);
        long now = 0;
        foreach (var wait in new[] { 30, 60, 120, 240, 480, 900, 900 })
        {
            Require(Guess(now) == (SignInGuard.Answer.Wait, wait), $"the wait must grow to {wait} seconds");
            Require(Guess(now + 1000, right: true) == (SignInGuard.Answer.Wait, wait - 1), "a code sent while waiting must not be looked at or make the wait longer");
            Require(Guess(now, right: true, device: "b").Answer == SignInGuard.Answer.Right, "another device must not wait");
            now += wait * 1000;
        }
        Require(Guess(now, right: true).Answer == SignInGuard.Answer.Right, "the right code must work once the wait is over");
        for (var i = 1; i < SignInGuard.FreeTries; i++) Guess(now);
        Require(Guess(now + 60 * minute) == (SignInGuard.Answer.Wrong, 0), "wrong codes must be forgotten after an hour");
        for (var i = 0; i < 1200; i++) Guess(now, device: "device " + i);
        Require(Guess(now + 60 * minute) == (SignInGuard.Answer.Wrong, 0), "many devices must not break it");
    }
    finally
    {
        File.Delete(tokenFile);
    }
}

static CreateOperatorNoteRequest ValidRequest() => new(
    Guid.NewGuid(),
    "general",
    "Local prototype note",
    null);

static void Require(bool condition, string message)
{
    if (!condition)
    {
        throw new InvalidOperationException(message);
    }
}
