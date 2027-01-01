using System.Net.WebSockets;
using System.Text;
using Microsoft.Extensions.Options;
using TrailServer.Api.Configuration;
using TrailServer.Api.Radio;
using TrailServer.Api.Security;
using TrailServer.Api.Web;

namespace TrailServer.Api.GatewayLink;

public sealed class GatewayLinkOptions
{
    public const string SectionName = "TrailServer:GatewayLink";
    // On by default in development. The LAN firewall is the boundary.
    public bool Enabled { get; set; } = true;
    // A Gateway that lost power never closes its link, so silence closes it.
    public int IdleSeconds { get; set; } = 90;
    // Where the secure link listens, such as https://0.0.0.0:8443. Empty: there is none.
    public string SecureUrl { get; set; } = "";
    // On the secure port: how long a connection may take from its start until its key is accepted.
    public int HelloSeconds { get; set; } = 20;
    // Where positions and messages are kept (LiveStore). Empty: they last until the server restarts.
    public string StateFile { get; set; } = "";
    // Private texts with one person (DirectOverLink), with gateways that offer them. Off: no gateway is told
    // that this server has them, as with an older server.
    public bool DirectMessages { get; set; } = true;
}

// /api/health reports the radio as connected while a Gateway is on the link;
// otherwise it reports the radio as not configured.
public sealed class LinkAwareRadioStatus(GatewayLinkHub hub) : IServerRadioStatus
{
    private static readonly UnavailableServerRadioStatus None = new();
    public ServerRadioStatus GetStatus() =>
        hub.Gateways().Count > 0 ? new("connected", "gateway-link") : None.GetStatus();
}

public static class GatewayLinkEndpoints
{
    // Its certificate has to be there before the server opens its ports, so this does not wait for the others.
    public static void AddSecureGatewayLink(this WebApplicationBuilder builder, WebCertificate web)
    {
        var options = builder.Configuration.GetSection(GatewayLinkOptions.SectionName).Get<GatewayLinkOptions>() ?? new();
        string Kept(string name) => options.StateFile.Length > 0 ? Path.Combine(Path.GetDirectoryName(Path.GetFullPath(options.StateFile))!, name) : "";
        var keys = new GatewayKeys(Kept("gateway-keys.json"));
        keys.Load();
        var link = SecureLink.Open(options.Enabled ? options.SecureUrl : "", Kept(SecureLink.FileName), keys.Entries.Count > 0 || keys.LostUtc is not null);
        link.Listen(builder, TimeSpan.FromSeconds(Math.Clamp(options.HelloSeconds, 1, 120)), web);
        builder.Services.AddSingleton(keys);
        builder.Services.AddSingleton(link);
    }

    public static IServiceCollection AddGatewayLink(this IServiceCollection services, IConfiguration configuration)
    {
        services.AddOptions<GatewayLinkOptions>().Bind(configuration.GetSection(GatewayLinkOptions.SectionName));
        services.AddSingleton(new GatewayCommands());
        // The other files are beside the kept messages, so the daily backup has them.
        static string Beside(IServiceProvider provider, string name) => provider.GetRequiredService<IOptions<GatewayLinkOptions>>().Value.StateFile is { Length: > 0 } state
            ? Path.Combine(Path.GetDirectoryName(Path.GetFullPath(state))!, name) : "";
        services.AddSingleton(provider => new Alarms(Beside(provider, "alarms.json")) { IsOut = provider.GetRequiredService<DirectMessages>().IsOut });
        services.AddSingleton(provider => new QuickMessages(Beside(provider, "quick-messages.json")));
        services.AddSingleton(provider => new ReadyChecks(Beside(provider, "ready-checks.json")));
        services.AddSingleton(provider => new Searches(Beside(provider, "searches.json")));
        services.AddSingleton(provider => new Trips(Beside(provider, "trips.json"), searches: provider.GetRequiredService<Searches>()));
        services.AddSingleton(provider => new GatewayBook(Beside(provider, "gateways.json")));
        services.AddSingleton(provider => new Household(Beside(provider, "household.json")));
        services.AddSingleton(provider => new ClockCheck(Path.GetDirectoryName(Beside(provider, "alarms.json")) ?? ""));
        services.AddSingleton(provider => new DirectMessages(new DirectOverLink(provider.GetRequiredService<GatewayCommands>()),
            Beside(provider, "direct-messages.json")));
        services.AddSingleton(provider => new GatewayLinkHub(null, provider.GetRequiredService<GatewayCommands>(),
            provider.GetRequiredService<IOptions<GatewayLinkOptions>>().Value.DirectMessages ? provider.GetRequiredService<DirectMessages>() : null,
            provider.GetRequiredService<Alarms>(), trips: provider.GetRequiredService<Trips>(), book: provider.GetRequiredService<GatewayBook>(), keys: provider.GetRequiredService<GatewayKeys>(), ready: provider.GetRequiredService<ReadyChecks>()));
        services.AddSingleton<LiveStore>();
        services.AddHostedService(provider => provider.GetRequiredService<LiveStore>());
        services.AddSingleton<AdminSessions>();
        services.AddOptions<ServerSettingsOptions>().Bind(configuration.GetSection(ServerSettingsOptions.SectionName));
        services.AddSingleton<ServerSettings>();
        services.AddSingleton<IServerRadioStatus, LinkAwareRadioStatus>();
        return services;
    }

    // The secure port is for the Gateways' link only: no page, no other API. It has to come first: this port does not
    // go through Caddy, so what a client says there about its own address is not to be believed by anything after it.
    public static void UseSecureLinkOnly(this WebApplication app) => app.Use((context, next) =>
    {
        if (!SecureLink.IsSecure(context) || context.Request.Path == "/api/gateway/link") return next(context);
        context.Response.StatusCode = StatusCodes.Status404NotFound;
        return Task.CompletedTask;
    });

    public static void MapGatewayLink(this WebApplication app)
    {
        app.Services.GetRequiredService<ClockCheck>(); // looks at the files as the last run left them
        app.Services.GetRequiredService<LiveStore>().Load(); // before the first Gateway or browser
        var (links, kept) = (app.Services.GetRequiredService<GatewayLinkHub>(), app.Services.GetRequiredService<ServerSettings>());
        var board = app.Services.GetRequiredService<GatewayCommands>();
        board.GroupsRead = (gateway, groups, began) =>
        {
            links.KeepGroups(gateway, groups, began);
            kept.Learn(groups.Where(g => g.State == "active").Select(g => g.Id).ToArray(),
                board.Views().SelectMany(v => v.Groups ?? []).Select(g => g.Id).ToArray());
        };
        board.Connected = app.Services.GetRequiredService<DirectMessages>().Connected;
        if (app.Services.GetRequiredService<SecureLink>() is { Problem: not (null or SecureLink.Off) and var problem })
            app.Logger.LogWarning("There is no secure Gateway link ({Problem}).", problem);
        app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = TimeSpan.FromSeconds(20) });

        app.Map("/api/gateway/link", async (HttpContext context, GatewayLinkHub hub, GatewayCommands commands, LiveStore store,
            IOptions<GatewayLinkOptions> options, IOptions<TrailServerOptions> server, ILoggerFactory logs) =>
        {
            if (!options.Value.Enabled) return Results.StatusCode(StatusCodes.Status503ServiceUnavailable);
            if (!context.WebSockets.IsWebSocketRequest) return Results.BadRequest(new { code = "websocket_required" });
            using var socket = await context.WebSockets.AcceptWebSocketAsync();
            var log = logs.CreateLogger("GatewayLink");
            using var cut = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted);
            var connection = hub.Open(() => { try { cut.Cancel(); } catch (ObjectDisposedException) { /* it closed meanwhile */ } }, SecureLink.IsSecure(context));
            log.LogInformation("Gateway link opened.");
            try
            {
                await RunAsync(socket, hub, commands, store, connection, server.Value.InstanceName,
                    TimeSpan.FromSeconds(Math.Clamp(options.Value.IdleSeconds, 1, 3600)), () => SecureLink.Accepted(context), cut.Token);
            }
            catch (Exception error) when (error is WebSocketException or OperationCanceledException)
            {
                // The Gateway went away; nothing to clean up beyond the hub entry.
            }
            finally
            {
                commands.Detach(connection);
                hub.Close(connection);
                log.LogInformation("Gateway link closed.");
            }
            return Results.Empty;
        });

        // Read-only, no sign-in on the LAN: people's last positions for the map,
        // unless the admin has limited them to admins.
        app.MapGet("/api/live/v1/positions", (GatewayLinkHub hub, ServerUptime uptime, ServerSettings settings, Alarms alarms, Household household) =>
            Positions(hub, uptime, settings.Current, alarms, household.OnOpenPages || household.Current.Setup == Household.Rescue));

        // A family's "home and out" screen. Only after an admin said yes to that; otherwise not even that there is one.
        // Never the home area, and nothing of anybody else on the board.
        app.MapGet("/api/live/v1/home", (GatewayLinkHub hub, Household household, Trips trips, ServerSettings settings, Alarms alarms) =>
        {
            if (!household.OnOpenPages) return Results.Ok(new { shown = false });
            var family = household.Current;
            var open = (settings.Current.Groups ?? []).Where(g => g.ReadOnly).Select(g => g.Id).ToHashSet(StringComparer.Ordinal);
            return Results.Ok(new
            {
                shown = true,
                serverTimeUtc = DateTimeOffset.UtcNow,
                eveningAt = family.Evening?.At,
                eveningUtc = household.EveningSince(),
                fridge = family.Fridge is { } note ? new { text = note.Text, atUtc = note.AtUtc } : null,
                people = family.People.Select(p =>
                {
                    var line = p.Home ? null : trips.OpenOf(p.Id);
                    return new
                    {
                        id = p.Id[..8], name = p.Name, home = p.Home, sinceUtc = p.SinceUtc, byRadio = p.How == "area",
                        where = line?.Where, backByUtc = line?.BackByUtc, stage = line is null ? null : trips.StandingOf(line).Stage,
                        assistance = alarms.AskedIn(p.Id, open),
                    };
                }),
            });
        });
    }

    // For the bars on the open pages: that someone needs assistance and that places are old, not who or which Gateway.
    private static object OpenRadio(GatewayLinkHub hub)
    {
        var radio = hub.Radio();
        return new { lostUtc = radio.LostUtc, sinceStart = radio.SinceStart, partUtc = radio.Part.Count == 0 ? (DateTimeOffset?)null : radio.Part.Min(g => g.SinceUtc) };
    }

    // What the map page shows. Hidden: only that there are positions it may not see, not whose or how many.
    // Settings null: a signed-in admin, who gets every position with its group. The read-only map gets one
    // position per person, from the groups that may show there, and never learns that there are others. A position that
    // names no group (older Gateway firmware) stays off it: nobody said that it may show. Calm: a family,
    // whose radios are often off, so nobody is shown as missing.
    public static IResult Positions(GatewayLinkHub hub, ServerUptime uptime, ServerSettings.Values? settings, Alarms? alarms = null, bool calm = false)
    {
        var hidden = settings?.PositionsAdminsOnly ?? false;
        IEnumerable<GatewayLinkHub.Person> people = hidden ? [] : hub.People();
        HashSet<string>? open = null;
        if (settings is not null)
        {
            open = (settings.Groups ?? []).Where(g => g.ReadOnly).Select(g => g.Id).ToHashSet(StringComparer.Ordinal);
            people = people.Where(p => p.Group is not null && open.Contains(p.Group)).GroupBy(p => p.Member).Select(p => p.MaxBy(x => x.HeardUtc)!);
        }
        return Results.Ok(new
        {
            positionsHidden = hidden,
            gatewayConnected = hub.Gateways().Count > 0,
            assistance = alarms?.AnyOpen ?? false,
            help = alarms?.OpenHelp, // "coming" or "taken": that somebody answered, never who or what they wrote
            radio = OpenRadio(hub),
            upSeconds = uptime.Seconds,
            serverTimeUtc = DateTimeOffset.UtcNow, // read after the list, so ages are never negative
            people = people.Select(p => new
            {
                group = settings is null ? p.Group : null,
                id = p.Member[..8],
                name = p.Name,
                lat = p.Lat,
                lon = p.Lon,
                heardAtUtc = p.HeardAtUtc,
                receivedAtUtc = p.ReceivedAtUtc,
                sinceUtc = p.SinceUtc,
                sinceKnown = p.SinceKnown,
                heardUtc = p.HeardUtc,
                heardExact = p.HeardExact,
                hears = !calm && hub.Hears(p, open), // false: nobody can say now that they were not heard
                battery = p.Battery,
                assistance = open is not null && (alarms?.AskedIn(p.Member, open) ?? false), // the admin screen has the alarms themselves
            }),
        });
    }

    private static async Task RunAsync(WebSocket socket, GatewayLinkHub hub, GatewayCommands commands, LiveStore store, string connection, string serverName, TimeSpan idle, Action accepted, CancellationToken stop)
    {
        var buffer = new byte[GatewayLinkHub.MaximumMessageBytes];
        // Commands go out from other threads; a WebSocket takes one send at a time.
        using var sending = new SemaphoreSlim(1, 1);
        async Task SendAsync(string text)
        {
            await sending.WaitAsync(stop);
            try
            {
                using var limit = CancellationTokenSource.CreateLinkedTokenSource(stop);
                limit.CancelAfter(TimeSpan.FromSeconds(10));
                await socket.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, limit.Token);
            }
            finally { sending.Release(); }
        }
        var hello = 0;
        using var silence = CancellationTokenSource.CreateLinkedTokenSource(stop);
        while (socket.State == WebSocketState.Open)
        {
            var length = 0;
            WebSocketReceiveResult result;
            silence.CancelAfter(idle); // for the whole message, so pieces of one do not keep a link open
            do
            {
                if (length == buffer.Length)
                {
                    await socket.CloseAsync(WebSocketCloseStatus.MessageTooBig, "message too big", stop);
                    return;
                }
                var received = await socket.ReceiveAsync(buffer.AsMemory(length), silence.Token);
                result = new WebSocketReceiveResult(received.Count, received.MessageType, received.EndOfMessage);
                length += result.Count;
            } while (!result.EndOfMessage);

            if (result.MessageType == WebSocketMessageType.Close)
            {
                await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, null, stop);
                return;
            }
            if (result.MessageType != WebSocketMessageType.Text)
            {
                await socket.CloseAsync(WebSocketCloseStatus.InvalidMessageType, "text frames only", stop);
                return;
            }
            var (replies, keepOpen) = hub.Handle(connection, Encoding.UTF8.GetString(buffer, 0, length), serverName);
            store.SaveBeforeAck();
            foreach (var reply in replies)
                await SendAsync(reply);
            if (!keepOpen)
            {
                await socket.CloseAsync(WebSocketCloseStatus.PolicyViolation, "not allowed", stop);
                return;
            }
            // The welcome is out: a dev-1 gateway can take commands from here on.
            if (hub.SessionOf(connection) is { } session && session.Hello != hello)
            {
                if (hello == 0) accepted();
                hello = session.Hello;
                if (session.Boot is null) commands.Detach(connection);
                else commands.Attach(connection, session.Name, session.Boot, SendAsync, session.Direct);
            }
        }
    }
}
