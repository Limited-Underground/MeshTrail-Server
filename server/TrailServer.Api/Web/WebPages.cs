using System.Net;
using TrailServer.Api.Configuration;
using TrailServer.Api.GatewayLink;
using TrailServer.Api.Security;

namespace TrailServer.Api.Web;

public sealed class WebPagesOptions
{
    public const string SectionName = "TrailServer:WebPages";
    // Where the encrypted pages listen, such as https://0.0.0.0:8444. Empty: there are none.
    public string SecureUrl { get; set; } = "";
    // The port people use for them. A relay on the host passes it on (trail-server-web-tls.socket).
    public int PublicPort { get; set; } = 443;
    // The certificate people add and the private key below it. Installed, it is in a folder of its own that no backup
    // copies, not even the one of an older release. Empty: beside the settings.
    public string AuthorityFile { get; set; } = "";
    // The server's own addresses, one on each line. Empty: the file "addresses" beside the settings.
    public string AddressFile { get; set; } = "";
}

// The same pages and API as on the plain port, encrypted, and what a device needs to be set up for them.
public static class WebPages
{
    public const string SecurePageNeeded = "secure_page_needed";
    private static readonly TimeSpan CodeShownFor = TimeSpan.FromMinutes(30);

    // Until when the server's own screen shows the check code: a while after somebody got the certificate.
    public sealed class SetupWatch
    {
        private long _untilTicks;
        public void Began() => Interlocked.Exchange(ref _untilTicks, (DateTimeOffset.UtcNow + CodeShownFor).UtcTicks);
        public bool Running => Interlocked.Read(ref _untilTicks) > DateTimeOffset.UtcNow.UtcTicks;
    }

    // Before the server opens its ports. Gives the certificate, for the port to be opened with.
    public static WebCertificate AddWebPages(this WebApplicationBuilder builder)
    {
        var options = builder.Configuration.GetSection(WebPagesOptions.SectionName).Get<WebPagesOptions>() ?? new();
        var settings = builder.Configuration.GetSection(ServerSettingsOptions.SectionName).Get<ServerSettingsOptions>()?.File ?? "";
        string Beside(string name) => settings.Length > 0 ? Path.Combine(Path.GetDirectoryName(Path.GetFullPath(settings))!, name) : "";
        var web = WebCertificate.Open(options.SecureUrl, options.AuthorityFile.Length > 0 ? options.AuthorityFile : Beside(WebCertificate.FileName), options.AddressFile.Length > 0 ? options.AddressFile : Beside("addresses"));
        web.Tend(DateTimeOffset.UtcNow);
        builder.Services.AddSingleton(web).AddSingleton(new SetupWatch()).AddHostedService<Keeper>();
        builder.Services.AddOptions<WebPagesOptions>().Bind(builder.Configuration.GetSection(WebPagesOptions.SectionName));
        return web;
    }

    // Looks for a new address, and renews in time.
    private sealed class Keeper(WebCertificate web, ILogger<WebCertificate> log) : BackgroundService
    {
        protected override async Task ExecuteAsync(CancellationToken stopping)
        {
            if (web.Problem is { } problem and not WebCertificate.Off) log.LogWarning("There are no encrypted pages ({Problem}).", problem);
            using var timer = new PeriodicTimer(TimeSpan.FromSeconds(15));
            try { while (await timer.WaitForNextTickAsync(stopping)) if (web.Tend(DateTimeOffset.UtcNow)) log.LogInformation("The pages have a new certificate."); }
            catch (OperationCanceledException) { }
        }
    }

    // From the connection itself, not from a header, which anybody could send to the plain port.
    public static bool IsEncrypted(HttpContext context) =>
        context.RequestServices.GetRequiredService<WebCertificate>().Port is > 0 and var port && context.Connection.LocalPort == port;

    // The request was made on the server, not over the network: on its own screen, or by one of its scripts.
    // Caddy says where a request came from; one that did not pass Caddy can only be from the host, as the port is open to nothing else.
    public static bool FromTheServer(HttpContext context)
    {
        if (IsEncrypted(context)) return false;
        if (IPAddress.TryParse(SignInGuard.DeviceOf(context), out var device) && IPAddress.IsLoopback(device)) return true;
        return !context.Request.Headers.ContainsKey("X-Forwarded-For") && Environment.GetEnvironmentVariable("DOTNET_RUNNING_IN_CONTAINER") == "true";
    }

    public static bool PlainSignIn(ServerSettings settings, WebCertificate web) => settings.Current.PlainSignIn || web.Problem is not null; // never locked out when there is no other way

    // Early, as this port does not go through Caddy: what a client says about its own address is dropped here.
    public static void UseWebPages(this WebApplication app) => app.Use((context, next) =>
    {
        var path = context.Request.Path;
        if (IsEncrypted(context))
        {
            foreach (var name in context.Request.Headers.Keys.Where(k => k.StartsWith("X-Forwarded-", StringComparison.OrdinalIgnoreCase)).ToArray()) context.Request.Headers.Remove(name);
            if (path == "/") { context.Response.Redirect("/map.html"); return Task.CompletedTask; }
            if (path.StartsWithSegments("/api/gateway")) { context.Response.StatusCode = StatusCodes.Status404NotFound; return Task.CompletedTask; } // Gateways have their own port
        }
        else if (path.StartsWithSegments("/api/admin") && !PlainSignIn(context.RequestServices.GetRequiredService<ServerSettings>(), context.RequestServices.GetRequiredService<WebCertificate>()) && !FromTheServer(context))
        {
            context.Response.Headers.CacheControl = "no-store";
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return context.Response.WriteAsJsonAsync(new { code = SecurePageNeeded });
        }
        return next(context);
    });

    public static void MapWebPages(this WebApplication app)
    {
        var web = app.MapGroup("/api/web/v1");
        web.MapGet("/secure", (HttpContext context, WebCertificate pages, ServerSettings settings, Microsoft.Extensions.Options.IOptions<WebPagesOptions> options) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            return Results.Ok(new { ready = pages.Problem is null, addresses = pages.Addresses, port = options.Value.PublicPort, plainSignIn = PlainSignIn(settings, pages) });
        });

        // Not as an attachment: Safari on an iPhone would then save it as a file and not offer to install it.
        web.MapGet("/certificate", (HttpContext context, WebCertificate pages, SetupWatch watch) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            if (pages.Authority is not { } certificate) return Results.Json(new { code = "unavailable" }, statusCode: StatusCodes.Status503ServiceUnavailable);
            watch.Began();
            context.Response.Headers.ContentDisposition = "inline; filename=\"meshtrail-server.crt\"";
            return Results.Bytes(certificate, "application/x-x509-ca-cert");
        });

        // For the screen connected to the server only. A page opened over the Wi-Fi could be somebody else's, so it must not be used to compare.
        web.MapGet("/check-code", (HttpContext context, WebCertificate pages, SetupWatch watch) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            if (!FromTheServer(context)) return Results.Json(new { code = "server_screen_only" }, statusCode: StatusCodes.Status403Forbidden);
            return Results.Ok(new { check = watch.Running && pages.CheckCodes is { } codes ? new { windows = codes.Windows, others = codes.Others } : null });
        });
    }
}
