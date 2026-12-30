using Microsoft.Extensions.Options;
using TrailServer.Api.Configuration;
using TrailServer.Api.Persistence;
using TrailServer.Api.Security;

internal static class NamedAccountChecks
{
    public static void Run()
    {
        foreach (var value in new string?[] { null, "ab", new('a',65), "a b", "éclair", "abc\n" })
            Check(NamedAccounts.NormalizeUsername(value) is null, "invalid username accepted");
        Check(NamedAccounts.NormalizeUsername("Admin.Test_1-2") == "admin.test_1-2", "username normalization");
        Check(NamedAccounts.NormalizeUsername(new('a',64)) is not null, "maximum username rejected");
        Check(!NamedAccounts.ValidPassword(null) && !NamedAccounts.ValidPassword(new('x',11)) && !NamedAccounts.ValidPassword(new('x',129)), "password bounds");
        Check(NamedAccounts.ValidPassword(new('x',12)) && NamedAccounts.ValidPassword(new('x',128)), "valid password bounds");
        const string password = "test-only-password-123";
        var hash = NamedAccounts.HashPassword(password);
        Check(hash != NamedAccounts.HashPassword(password), "password salt reused");
        Check(NamedAccounts.VerifyPassword(hash,password), "password did not verify");
        Check(!NamedAccounts.VerifyPassword(hash,"other-password-123"), "wrong password accepted");
        Check(!NamedAccounts.VerifyPassword("invalid hash",password), "malformed hash accepted");
        var disabled = new NamedAccounts(new DatabaseConnectionFactory(Options.Create(new DatabaseOptions())), Options.Create(new NamedAccountOptions()));
        Check(!disabled.Enabled, "enabled by default");
        Check(disabled.LoginAsync("admin",password,default).GetAwaiter().GetResult() is null, "disabled login");
        foreach (var auth in new string?[] { null, "", "Bearer malformed", "Basic abc", "Bearer " + new string('A',43) })
            Check(disabled.AuthenticateAsync(auth,default).GetAwaiter().GetResult() is null, "disabled authentication");
        Check(!disabled.LogoutAsync("Bearer " + new string('A',43),default).GetAwaiter().GetResult(), "disabled logout confirmed");
        var enabled = new NamedAccounts(
            new DatabaseConnectionFactory(Options.Create(new DatabaseOptions { Enabled = true, PasswordFile = "" })),
            Options.Create(new NamedAccountOptions { Enabled = true }));
        foreach (var auth in new string?[] { null, "", "Bearer malformed", "Basic abc", "Bearer " + new string('!',43) })
            Check(!enabled.LogoutAsync(auth,default).GetAwaiter().GetResult(), "invalid logout confirmed");
    }
    private static void Check(bool condition,string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }
}
