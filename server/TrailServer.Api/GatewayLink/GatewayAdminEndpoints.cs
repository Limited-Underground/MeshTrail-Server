using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using TrailServer.Api.Configuration;
using TrailServer.Api.Security;
using TrailServer.Api.Web;

namespace TrailServer.Api.GatewayLink;

// The admin screen's API. Everything here except signing in needs an admin session, and
// this is the only way to run a gateway command. The public map API never can.
public static class GatewayAdminEndpoints
{
    // A page on another site or port cannot set this header without asking first.
    public const string RequestHeader = "X-MeshTrail-Admin";

    public static void MapGatewayAdmin(this WebApplication app)
    {
        app.MapPost("/api/admin/v1/session", async (HttpContext context, AdminSessions sessions) =>
        {
            NoStore(context);
            if (!sessions.Enabled) return Problem(StatusCodes.Status503ServiceUnavailable, "admin_unavailable");
            if (!FromAdminPage(context.Request)) return Problem(StatusCodes.Status400BadRequest, "admin_header_required");
            var fields = await ReadFieldsAsync(context);
            var (key, wait) = fields is { Count: 1 } ? sessions.SignIn(fields.GetValueOrDefault("code"), SignInGuard.DeviceOf(context), WebPages.IsEncrypted(context), DateTimeOffset.UtcNow) : (null, 0);
            if (wait > 0)
            {
                context.Response.Headers.RetryAfter = wait.ToString(System.Globalization.CultureInfo.InvariantCulture);
                return Results.Json(new { code = "too_many_tries", waitSeconds = wait }, statusCode: StatusCodes.Status429TooManyRequests);
            }
            if (key is null) return Problem(StatusCodes.Status401Unauthorized, "wrong_code");
            context.Response.Cookies.Append(AdminSessions.Cookie(WebPages.IsEncrypted(context)), key, new CookieOptions
            {
                HttpOnly = true, SameSite = SameSiteMode.Strict, Path = "/api/admin", MaxAge = AdminSessions.Lifetime,
                Secure = WebPages.IsEncrypted(context),
            });
            return Results.Ok(new { signedIn = true });
        });

        app.MapDelete("/api/admin/v1/session", (HttpContext context, AdminSessions sessions) =>
        {
            NoStore(context);
            if (!FromAdminPage(context.Request)) return Problem(StatusCodes.Status400BadRequest, "admin_header_required");
            var name = AdminSessions.Cookie(WebPages.IsEncrypted(context));
            sessions.SignOut(context.Request.Cookies[name]);
            context.Response.Cookies.Delete(name, new CookieOptions { Path = "/api/admin", Secure = WebPages.IsEncrypted(context) });
            return Results.NoContent();
        });

        var admin = app.MapGroup("/api/admin/v1").AddEndpointFilter(async (call, next) =>
        {
            var context = call.HttpContext;
            NoStore(context);
            var sessions = context.RequestServices.GetRequiredService<AdminSessions>();
            if (!sessions.Enabled) return Problem(StatusCodes.Status503ServiceUnavailable, "admin_unavailable");
            if (!sessions.IsSignedIn(context.Request.Cookies[AdminSessions.Cookie(WebPages.IsEncrypted(context))], WebPages.IsEncrypted(context), DateTimeOffset.UtcNow))
                return Problem(StatusCodes.Status401Unauthorized, "sign_in_required");
            if (!FromAdminPage(context.Request)) return Problem(StatusCodes.Status400BadRequest, "admin_header_required");
            return await next(call);
        });

        admin.MapPut("/settings", async (HttpContext context, ServerSettings settings) =>
        {
            if (await ReadSettingsAsync(context) is not { } change) return Problem(StatusCodes.Status400BadRequest, "invalid_settings");
            // Only somebody who can sign in with encryption may switch the other way off.
            if (settings.Current.PlainSignIn && !change(settings.Current).PlainSignIn && !WebPages.IsEncrypted(context)) return Problem(StatusCodes.Status403Forbidden, WebPages.SecurePageNeeded);
            return settings.Save(change) ? Results.Ok(new { ok = true }) : Problem(StatusCodes.Status500InternalServerError, "not_saved");
        });

        // The map inside the admin screen: always with people's positions.
        admin.MapGet("/positions", (GatewayLinkHub hub, ServerUptime uptime, Household household) => GatewayLinkEndpoints.Positions(hub, uptime, settings: null, calm: household.Current.Setup != Household.General));

        // Every device the Gateways heard, newest first, with its name, signal and when last heard. Names, so never on an open page.
        admin.MapGet("/network", (GatewayLinkHub hub) => Results.Ok(new
        {
            devices = hub.Devices().Select(d => new
            {
                node = d.Node, member = d.Member?[..8], name = d.Name, rssi = d.Rssi, snr = d.Snr,
                lastHeardUtc = d.LastHeardUtc, receivedAtUtc = d.ReceivedAtUtc, gateway = d.Gateway, count = d.Count,
            }),
        }));

        Maps.MapEndpoints.MapMapAdmin(admin);
        Firmware.FirmwareEndpoints.MapFirmwareAdmin(admin);

        // Private texts. Who it is about is in the body, not the address: addresses can end up in a log.
        var direct = admin.MapGroup("/direct");
        direct.MapGet("", (DirectMessages messages) => Results.Ok(new
        {
            // Everyone a private chat is possible with; empty while no gateway can do it.
            people = messages.People().Select(p => new { member = p.Member, why = p.Why }),
            chats = messages.Chats().Select(c => new
            {
                member = c.Member, name = c.Name, unread = c.Unread, seq = c.Last?.Seq ?? 0, atUtc = c.Last?.AtUtc, last = c.Last?.Body, theirs = c.Last?.Theirs ?? false,
            }),
        }));
        direct.MapPost("/chat", async (HttpContext context, DirectMessages messages) =>
        {
            if (await ReadFieldsAsync(context) is not { Count: 1 } fields || !DirectMessages.ValidMember(fields.GetValueOrDefault("member")))
                return Problem(StatusCodes.Status400BadRequest, "invalid_request");
            var member = fields["member"];
            var (place, why) = messages.Way(member);
            return Results.Ok(new
            {
                member, why, group = place?.Group,
                texts = messages.Texts(member).Select(t => new
                {
                    seq = t.Seq, theirs = t.Theirs, text = t.Body, atUtc = t.AtUtc, group = t.Group, chat = t.Chat, missing = t.Missing,
                    state = DirectMessages.Open(t) ? "sending" : t.State, reason = t.Reason, retrying = messages.Retrying(t),
                }),
            });
        });
        direct.MapPost("/read", async (HttpContext context, DirectMessages messages) =>
        {
            if (await ReadFieldsAsync(context) is not { Count: 2 } fields || !DirectMessages.ValidMember(fields.GetValueOrDefault("member"))
                || !long.TryParse(fields.GetValueOrDefault("upTo"), out var upTo)) return Problem(StatusCodes.Status400BadRequest, "invalid_request");
            messages.Read(fields["member"], upTo);
            return Results.Ok(new { ok = true });
        });
        // id: 32 hex characters the page makes for each text, so one sent again after a lost answer is kept once.
        direct.MapPost("/send", async (HttpContext context, DirectMessages messages) =>
        {
            if (await ReadFieldsAsync(context) is not { Count: 3 } fields || !DirectMessages.ValidMember(fields.GetValueOrDefault("member"))
                || fields.GetValueOrDefault("id") is not { Length: 32 } id || !id.All(char.IsAsciiHexDigitLower) || fields.GetValueOrDefault("text") is not { } text)
                return Problem(StatusCodes.Status400BadRequest, "invalid_request");
            var code = messages.Send(fields["member"], id, text);
            return Results.Ok(new { ok = code is null, code });
        });

        // Takes an alarm off every screen here. count: how often they had asked, as shown where it was pressed.
        admin.MapPost("/alarms/confirm", async (HttpContext context, Alarms alarms) =>
        {
            if (await ReadFieldsAsync(context) is not { Count: 2 } fields || !long.TryParse(fields.GetValueOrDefault("id"), out var id)
                || !int.TryParse(fields.GetValueOrDefault("count"), out var count)) return Problem(StatusCodes.Status400BadRequest, "invalid_request");
            return Results.Ok(new { ok = alarms.Confirm(id, count) });
        });

        // One press on a ready-made answer: it goes to the group where they asked, or to them alone when no gateway is named,
        // and only then counts. "taken": nothing is sent, somebody here takes care of it.
        admin.MapPost("/alarms/answer", async (HttpContext context, Alarms alarms, GatewayCommands commands, DirectMessages messages) =>
        {
            if (await ReadAsync<AnswerBody>(context) is not { } b || b.Key is not { Length: 32 } || !b.Key.All(char.IsAsciiHexDigitLower)
                || b.Text != Alarms.Taken && !Alarms.ServerAnswers.Contains(b.Text)) return Problem(StatusCodes.Status400BadRequest, "invalid_request");
            if (!alarms.Answering(b.Id, b.Count, b.Text)) return Results.Ok(new { ok = false, code = "same_now" });
            try { return await AnswerAsync(b, alarms, commands, messages); }
            finally { alarms.Answered(b.Id, b.Count, b.Text); }
        });
        static async Task<IResult> AnswerAsync(AnswerBody b, Alarms alarms, GatewayCommands commands, DirectMessages messages)
        {
            if (alarms.Find(b.Id) is not { ConfirmedAtUtc: null } alarm) return Results.Ok(new { ok = false, code = "cleared" });
            if (alarm.Count != b.Count) return Results.Ok(new { ok = false, code = "asked_again" });
            if (alarms.JustSaid(alarm, b.Text) is { } same && !(same.Ref?[0] == 'd' && messages.IsLost(alarm.Member, same.Ref[2..]))) return Results.Ok(new { ok = true, sent = alarms.Sent(alarm, same) });
            string? reference = null;
            if (b.Text == Alarms.Taken) { }
            else if (b.Gateway is { Length: > 0 } gateway && !alarm.Private)
            {
                var sent = await commands.RunAsync(gateway, "group.send", new Dictionary<string, string> { ["group"] = alarm.Group, ["text"] = b.Text });
                if (!sent.Ok) return Results.Ok(new { ok = false, code = sent.Code });
                reference = GroupReference(alarm.Group, sent.Result!["number"]?.ToString(), gateway);
            }
            else
            {
                if (messages.Send(alarm.Member, b.Key, b.Text) is { } problem) return Results.Ok(new { ok = false, code = "private", why = problem });
                reference = "d " + b.Key;
                // Usually it is on its way within a second. Otherwise it goes out later, and only then counts.
                for (var i = 0; i < 20 && !messages.IsOut(alarm.Member, b.Key); i++) await Task.Delay(150);
            }
            var late = alarms.AnswerFromHere(b.Id, b.Count, b.Text, reference);
            return Results.Ok(new { ok = late is null, code = late is null || b.Text == Alarms.Taken ? late : "sent_" + late, sent = reference?[0] != 'd' || messages.IsOut(alarm.Member, b.Key) });
        }

        // The quick messages, the whole list at once.
        admin.MapPost("/quick", async (HttpContext context, QuickMessages quick) =>
        {
            var code = await ReadAsync<QuickBody>(context) is { } b ? quick.Save(b.Version, b.Texts) : "invalid_request";
            return code == "invalid_request" ? Problem(StatusCodes.Status400BadRequest, code) : Results.Ok(new { ok = code is null, code });
        });

        // "Ready check" for a group. id 0: a new one; otherwise the same one asked again.
        admin.MapPost("/ready/ask", async (HttpContext context, ReadyChecks ready, GatewayCommands commands) =>
        {
            if (await ReadAsync<ReadyBody>(context) is not { Group: { } group, Gateway: { } name } b || !GatewayCommands.ValidGroup(group)) return Problem(StatusCodes.Status400BadRequest, "invalid_request");
            if (b.Id != 0 && ready.List().All(c => c.Id != b.Id || c.Group != group)) return Results.Ok(new { ok = false, code = "closed" });
            var found = commands.Views().FirstOrDefault(v => v.Name == name)?.Groups?.FirstOrDefault(g => g.Id == group);
            // Not the Gateway itself: it is the one that asks.
            var people = (found?.Members ?? []).Where(m => m.Connected is not null && !(found!.Admin && m.Role == "admin")).Select(m => (m.Key, m.Name)).ToArray();
            if (people.Length == 0) return Results.Ok(new { ok = false, code = "nobody" });
            if (!ready.Starting(group)) return Results.Ok(new { ok = false, code = "starting" });
            try
            {
                var (id, before) = b.Id == 0 ? ready.Begin(group, people) : (b.Id, null);
                var sent = await commands.RunAsync(name, "group.send", new Dictionary<string, string> { ["group"] = group, ["text"] = ReadyChecks.Question });
                if (!sent.Ok && sent.Code != "uncertain") { if (b.Id == 0) ready.Undo(id, before); }
                else if (b.Id != 0) ready.Again(id, people);
                return Results.Ok(new { ok = sent.Ok, code = sent.Code });
            }
            finally { ready.Started(group); }
        });
        admin.MapPost("/ready/close", async (HttpContext context, ReadyChecks ready) =>
        {
            if (await ReadAsync<TripBody>(context) is not { } b) return Problem(StatusCodes.Status400BadRequest, "invalid_request");
            ready.Close(b.Id);
            return Results.Ok(new { ok = true });
        });

        // The board of who is out. GET: everything kept, for the record; the state below has what is on the board now.
        var board = admin.MapGroup("/trips");
        board.MapGet("", (Trips trips) => Results.Ok(new { trips = trips.List().Reverse().Select(t => Shown(trips, t)) }));
        void Post<TStore, T>(RouteGroupBuilder routes, string path, Func<TStore, T, string?> change) where TStore : class where T : class => routes.MapPost(path, async (HttpContext context) =>
        {
            var code = await ReadAsync<T>(context) is { } body ? change(context.RequestServices.GetRequiredService<TStore>(), body) : "invalid_request";
            return code == "invalid_request" ? Problem(StatusCodes.Status400BadRequest, code) : Results.Ok(new { ok = code is null, code });
        });
        void Board<T>(string path, Func<Trips, T, string?> change) where T : class => Post(board, path, change);
        Board<OutBody>("/out", (trips, b) => trips.Out(b.Key, b.Members, b.Others, b.Where, b.BackByUtc, b.EveryMinutes));
        Board<TripBody>("/back", (trips, b) => trips.Back(b.Id));
        Board<TripBody>("/undo", (trips, b) => trips.Undo(b.Id));
        Board<TripBody>("/heard", (trips, b) => trips.Heard(b.Id));
        Board<TripBody>("/not-back", (trips, b) => trips.NotBack(b.Id));
        Board<TimeBody>("/time", (trips, b) => trips.BackBy(b.Id, b.BackByUtc));
        Board<TakenBody>("/taken", (trips, b) => trips.Taken(b.Id, b.AlarmUtc));
        Board<Trips.Setup>("/setup", (trips, b) => trips.SetUp(b));

        // What the server is for, and a family's household. Who it is about is in the body, not the address.
        var home = admin.MapGroup("/home");
        void Home<T>(string path, Func<Household, T, string?> change) where T : class => Post(home, path, change);
        home.MapPost("/setup", async (HttpContext context, Household h, Searches searches) =>
        {
            // A search that is running, with its alarms, must not go out of sight.
            var code = await ReadAsync<SetupBody>(context) is not { } b ? "invalid_request" : b.Setup != Household.Rescue && searches.Running is not null ? "search_open" : h.Choose(b.Setup, b.People, b.Evening, b.Open);
            return code == "invalid_request" ? Problem(StatusCodes.Status400BadRequest, code) : Results.Ok(new { ok = code is null, code });
        });
        Home<PersonBody>("/add", (h, b) => h.Add(b.Id, b.Name, b.UntilUtc));
        Home<UntilBody>("/until", (h, b) => h.Until(b.Id, b.UntilUtc));
        Home<IdBody>("/remove", (h, b) => h.Remove(b.Id));
        Home<AreaBody>("/area", (h, b) => h.SetArea(b.Area));
        Home<EveningBody>("/evening", (h, b) => h.SetEvening(b.Evening));
        Home<TextBody>("/fridge", (h, b) => h.SetFridge(b.Text));
        Home<OnBody>("/open", (h, b) => h.SetOpen(b.On));
        home.MapPost("/in", async (HttpContext context, Household h, Trips trips) =>
        {
            var code = await ReadAsync<IdBody>(context) is { } body ? h.In(body.Id, trips) : "invalid_request";
            return code == "invalid_request" ? Problem(StatusCodes.Status400BadRequest, code) : Results.Ok(new { ok = code is null, code });
        });

        // Search and rescue. GET: one search with its whole log; the state below has the newest lines of the one that is running.
        var search = admin.MapGroup("/search");
        search.MapGet("/{id:long}", (long id, Searches searches) => searches.Find(id) is { } s ? Results.Ok(Shown(searches, s, s.Log.Count)) : Problem(StatusCodes.Status404NotFound, "not_found"));
        void Rescue<T>(string path, Func<Searches, T, string?> change) where T : class => Post(search, path, change);
        Rescue<StartBody>("/start", (s, b) => s.Start(b.Key, b.Name));
        Rescue<CallsBody>("/calls", (s, b) => s.SetUp(b.Minutes));
        Rescue<SignInBody>("/in", (s, b) => s.SignIn(b.Id, b.Key, b.Name, b.Unit, b.Phone, b.Member));
        Rescue<WhoBody>("/left", (s, b) => s.SignOut(b.Id, b.Person));
        Rescue<WhoBody>("/again", (s, b) => s.SignInAgain(b.Id, b.Person));
        Rescue<TeamBody>("/team", (s, b) => s.SaveTeam(b.Id, b.Team, b.Version, b.Key, b.Name, b.Leader, b.People, b.Task, b.Send));
        Rescue<WhichTeamBody>("/send", (s, b) => s.SendOut(b.Id, b.Team));
        Rescue<LostBody>("/lost-taken", (s, b) => s.LostTaken(b.LostUtc));
        Rescue<TeamNoteBody>("/called", (s, b) => s.Called(b.Id, b.Team, b.Note));
        Rescue<TeamNoteBody>("/back", (s, b) => s.Back(b.Id, b.Team, b.Note));
        Rescue<WhichTeamBody>("/not-back", (s, b) => s.NotBack(b.Id, b.Team));
        Rescue<TeamTakenBody>("/taken", (s, b) => s.Taken(b.Id, b.Team, b.AlarmUtc));
        Rescue<NoteBody>("/note", (s, b) => s.Write(b.Id, b.Note));
        Rescue<NoteBody>("/end", (s, b) => s.End(b.Id, b.Note));
        Rescue<TripBody>("/reopen", (s, b) => s.Reopen(b.Id));
        Rescue<TripBody>("/delete", (s, b) => s.Delete(b.Id));

        var gateway = admin.MapGroup("/gateway");
        gateway.MapGet("/state", (GatewayLinkHub hub, GatewayCommands commands, ServerSettings settings, ServerUptime uptime, ServerVersion version, LiveStore store, Alarms alarms, QuickMessages quick, ReadyChecks ready, DirectMessages messages, Trips trips, Household household, Searches searches, ClockCheck clock, GatewayBook book, GatewayKeys keys, SecureLink secure, WebCertificate web, HttpContext context) =>
        {
            store.TickBoard();
            var family = household.Current;
            commands.RefreshIfOld();
            var views = commands.Views().ToDictionary(v => v.Name, StringComparer.Ordinal);
            var (seen, texts, sent, events) = (hub.GatewaysSeen(), hub.Texts(GatewayLinkHub.MaximumTexts), commands.Sent(), commands.Events());
            var (listed, links) = (book.Current, hub.Gateways().GroupBy(g => g.Name).ToDictionary(g => g.Key, g => g.Max(x => x.ConnectedAtUtc), StringComparer.Ordinal));
            var (positions, set, radio) = (hub.People(), settings.Current, hub.Radio());
            return Results.Ok(new
            {
                settings = new { location = set.Location is { } place ? new { lat = place.Lat, lon = place.Lon } : null, units = set.Units, positionsAdminsOnly = set.PositionsAdminsOnly, plainSignIn = set.PlainSignIn },
                // The check code only where it can be trusted: on an encrypted page.
                web = new { problem = web.Problem, encrypted = WebPages.IsEncrypted(context), check = WebPages.IsEncrypted(context) && web.CheckCodes is { } codes ? new { windows = codes.Windows, others = codes.Others } : null },
                storage = new { saving = store.Saving, lastBackupUtc = settings.LastBackupUtc, settingsLost = settings.Lost, alarmsLostUtc = alarms.LostUtc, tripsLostUtc = trips.LostUtc, gatewaysLostUtc = book.LostUtc, keysLostUtc = keys.LostUtc, homeLostUtc = household.LostUtc, searchLostUtc = searches.LostUtc },
                positions = positions.Select(p => new { member = p.Member, group = p.Group, name = p.Name, lat = p.Lat, lon = p.Lon, sinceUtc = p.SinceUtc, sinceKnown = p.SinceKnown, heardUtc = p.HeardUtc, heardExact = p.HeardExact, hears = hub.Hears(p) }),
                alarms = alarms.List().Where(a => a.ConfirmedAtUtc is not { } at || DateTimeOffset.UtcNow - at < TimeSpan.FromDays(7)).Select(a => new
                {
                    id = a.Id, activity = a.Activity, member = a.Member, name = a.Name, group = a.Group, onlyPrivate = a.Private,
                    atUtc = a.AtUtc, lastAtUtc = a.LastAtUtc, count = a.Count, confirmedAtUtc = a.ConfirmedAtUtc,
                    help = alarms.Help(a),
                    answers = (a.Answers ?? []).Select(x => new { from = x.Member is null ? null : x.Name, caller = x.Member == a.Member, text = x.Text, atUtc = x.AtUtc, current = x.Count == a.Count, sent = alarms.Sent(a, x), arrived = Arrived(x.Ref, a.Member, sent, messages) }),
                }),
                quick = new { version = quick.Current.Version, texts = quick.Current.Texts, builtIn = QuickMessages.BuiltIn, maximumOwn = QuickMessages.MaximumOwn },
                ready = ready.List().Select(c => new { id = c.Id, group = c.Group, askedUtc = c.AskedUtc, againUtc = c.AgainUtc, people = c.People.Select(p => new { member = p.Member, name = p.Name, readyUtc = p.ReadyUtc, maybeUtc = p.MaybeUtc }) }),
                board = new
                {
                    usualMinutes = trips.Current.UsualMinutes, steps = trips.Current.Steps, graceMinutes = Trips.Grace.TotalMinutes, keptDays = trips.Keep.TotalDays,
                    trips = trips.List().Where(t => t.BackUtc is not { } at || DateTimeOffset.UtcNow - at < TimeSpan.FromHours(24)).Select(t => Shown(trips, t)),
                },
                setup = family.Setup,
                search = new
                {
                    callMinutes = searches.CallMinutes, lostAlarmUtc = searches.LostAlarmUtc, dueMinutes = Searches.DueBefore.TotalMinutes, running = searches.Running is { } running ? Shown(searches, running, 80) : null,
                    past = searches.List().Reverse().Where(s => s.EndedUtc is not null).Select(s => new { id = s.Id, name = s.Name, startedUtc = s.StartedUtc, endedUtc = s.EndedUtc, people = s.People.Count, teams = s.Teams.Count }),
                },
                // Also while the server is used for something else: it is there again when they choose it again.
                home = new
                {
                    open = family.Open, area = family.Area, evening = family.Evening, eveningUtc = household.EveningSince(), fridge = family.Fridge,
                    people = family.People.Select(p => new { id = p.Id, name = p.Name, radio = p.Radio, untilUtc = p.UntilUtc, home = p.Home, sinceUtc = p.SinceUtc, how = p.How }),
                },
                radio = new { lostUtc = radio.LostUtc, sinceStart = radio.SinceStart, part = radio.Part.Select(g => new { name = book.Title(g.Name), sinceUtc = g.SinceUtc }) },
                clock = new { jumped = clock.Jumped is { } jump ? new { atUtc = jump.AtUtc, seconds = jump.Seconds } : null, behindUtc = clock.Behind },
                version = new { number = version.Number, build = version.Build },
                upSeconds = uptime.Seconds,
                serverTimeUtc = DateTimeOffset.UtcNow,
                limits = new
                {
                    groups = GatewayCommands.MaximumGroups, members = GatewayCommands.MaximumMembers,
                    textBytes = GatewayCommands.MaximumTextBytes, nameBytes = GatewayCommands.MaximumLabelBytes,
                },
                // problem: why there is no secure link. Null while there is one.
                secureLink = new { port = secure.Port, problem = secure.Problem },
                gatewaysNoRoomUtc = book.NoRoomUtc,
                gatewaysAskFirst = listed.AskFirst,
                gatewaysAsking = listed.Gateways.Where(g => g.State == GatewayBook.Asking).Select(g => new { name = g.Name, firmware = g.Firmware, lastTriedUtc = g.LastSeenUtc }),
                // The connected ones first, then as in the list. One not seen since the server started is known from the list only.
                gateways = listed.Gateways.Where(e => e.State != GatewayBook.Asking).Select(e => (Entry: e, Seen: seen.FirstOrDefault(g => g.Name == e.Name))).OrderByDescending(x => x.Seen?.Connected ?? false).Select(x =>
                {
                    var (entry, live) = x;
                    var g = live ?? new GatewayLinkHub.GatewaySeen(entry.Name, entry.Firmware, false, entry.FirstSeenUtc, entry.LastSeenUtc, null, 0);
                    var (view, key) = (views.GetValueOrDefault(g.Name), keys.Find(g.Name));
                    return new
                    {
                        name = g.Name, firmware = g.Firmware, connected = g.Connected,
                        // Null for one that was added here and has never connected.
                        lastMessageUtc = live is null && entry.History.Count == 0 && key is { UsedUtc: null } ? (DateTimeOffset?)null : g.LastMessageUtc,
                        title = entry.Label.Length > 0 ? entry.Label : g.Name, note = entry.Note, off = entry.State == GatewayBook.Off,
                        connectedSinceUtc = links.TryGetValue(g.Name, out var since) ? since : (DateTimeOffset?)null,
                        history = entry.History.Reverse().Select(h => new { atUtc = h.AtUtc, kind = h.Kind }), hears = hub.Hears(g.Name),
                        // False while a dev-0 gateway is on the link: it has no commands.
                        runsGroups = view is not null && (view.Connected || !g.Connected) && !view.Unsupported.Contains("group.list"),
                        unsupported = view?.Unsupported ?? [],
                        readAtUtc = view?.ReadAtUtc,
                        positionGroups = g.PositionGroups,
                        // The link it has now. key: none, made (never used), used or withdrawn; never the key or its hash.
                        secure = g.Connected && g.Secure,
                        key = key is null ? "none" : key.Sha256 is null ? "withdrawn" : key.UsedUtc is null ? "made" : "used", keyMadeUtc = key?.Sha256 is null ? null : key?.MadeUtc,
                        groups = view?.Groups?.Select(x => new
                        {
                            group = x.Id, state = x.State, name = x.Name, rule = x.Rule, admin = x.Admin, version = x.Version,
                            memberCount = x.MemberCount,
                            mark = settings.Group(x.Id)?.Mark, readOnlyMap = settings.Group(x.Id)?.ReadOnly ?? false,
                            members = x.Members?.Select(m => new
                            {
                                member = m.Key, name = m.Name, role = m.Role, connected = m.Connected, lastHeardUtc = m.LastHeardUtc,
                                rssi = m.Signal?.Rssi, snr = m.Signal?.Snr, signalAtUtc = m.Signal?.AtUtc,
                            }),
                        }),
                    };
                }),
                texts = texts.Select(t => new { gateway = t.Gateway, group = t.Group, from = t.Name, text = t.Text, atUtc = t.ReceivedAtUtc }),
                sent = sent.Select(s => new
                {
                    id = s.Id, gateway = s.Gateway, group = s.Group, text = s.Text, atUtc = s.AtUtc, number = s.Number,
                    uncertain = s.Uncertain, sentTo = s.SentTo, noPair = s.NoPair, delivered = s.Delivered, total = s.Total, failed = s.Failed,
                    // The board forgets message numbers when it restarts, so delivery can no longer be asked.
                    canAsk = s.Number is not null && views.GetValueOrDefault(s.Gateway) is { Connected: true } v && v.Boot == s.Boot,
                }),
                events = events.Select(e => new { atUtc = e.AtUtc, gateway = e.Gateway, kind = e.Event, group = e.Group, name = e.Name }),
            });
        });

        void Gate<T>(string path, Func<GatewayBook, GatewayLinkHub, GatewayCommands, T, string?> change) where T : class => gateway.MapPost(path, async (HttpContext context, GatewayBook book, GatewayLinkHub hub, GatewayCommands commands) =>
        {
            var code = await ReadAsync<T>(context) is { } body ? change(book, hub, commands, body) : "invalid_request";
            return code == "invalid_request" ? Problem(StatusCodes.Status400BadRequest, code) : Results.Ok(new { ok = code is null, code });
        });
        Gate<GatewayNameBody>("/name", (book, _, _, b) => book.Name(b.Name, b.Label, b.Note));
        Gate<GatewayAllowBody>("/allow", (book, hub, _, b) =>
        {
            if (book.Allow(b.Name, b.On) is { } code) return code;
            if (!b.On) hub.Cut(b.Name);
            return null;
        });
        Gate<GatewayBody>("/reconnect", (book, hub, _, b) =>
        {
            if (hub.Gateways().All(g => g.Name != b.Name)) return "offline";
            if (book.Reconnecting(b.Name) is { } code) return code;
            hub.Cut(b.Name);
            return null;
        });
        // Taken off the list. If it connects again it is a new one.
        Gate<GatewayBody>("/remove", (book, hub, commands, b) =>
        {
            if (hub.Gateways().Any(g => g.Name == b.Name)) return "connected";
            // Its key first: a key must not outlive the Gateway it is for.
            var keys = app.Services.GetRequiredService<GatewayKeys>();
            var key = keys.Find(b.Name);
            if (keys.Remove(b.Name) is { } unsaved) return unsaved;
            if (book.Remove(b.Name) is { } code)
            {
                if (key is not null && code != "not_found") keys.Back(key); // all of it, or nothing
                return code;
            }
            hub.Cut(b.Name); // it may have connected just now, with the key that is gone
            commands.Forget(b.Name);
            hub.ForgetGroups(b.Name);
            return null;
        });
        // A key for a new Gateway, or for one that is on the list (fresh: false). The answer is the only place it ever shows.
        gateway.MapPost("/key", async (HttpContext context, GatewayBook book, GatewayKeys keys, SecureLink secure) =>
        {
            if (await ReadAsync<GatewayKeyBody>(context) is not { } b || !GatewayLinkHub.ValidName(b.Name) || b.Name != b.Name.Trim() || b.Name.Any(char.IsControl)) return Problem(StatusCodes.Status400BadRequest, "invalid_request");
            var code = secure.Certificate is null ? "no_secure_link" : b.Fresh ? book.Add(b.Name, keys.Entries.Select(k => k.Name).ToHashSet(StringComparer.Ordinal)) : book.Knows(b.Name) ? null : "not_found";
            string? key = null;
            if (code is null && ((key, code) = keys.Make(b.Name)).Item2 is not null && b.Fresh) book.Remove(b.Name);
            return Results.Ok(new { ok = code is null, code, key, certificate = code is null ? secure.CertificatePem : null });
        });
        // Not a secret: a board needs it to know this server.
        gateway.MapGet("/certificate", (SecureLink secure) => Results.Ok(new { certificate = secure.CertificatePem }));
        Gate<GatewayBody>("/withdraw", (_, hub, _, b) =>
        {
            if (app.Services.GetRequiredService<GatewayKeys>().Withdraw(b.Name) is { } code) return code;
            hub.CutSecure(b.Name);
            return null;
        });
        Gate<OnBody>("/ask-first", (book, _, _, b) => book.SetAskFirst(b.On));

        gateway.MapPost("/commands", async (HttpContext context, GatewayCommands commands) =>
        {
            var fields = await ReadFieldsAsync(context);
            if (fields is null || !fields.Remove("gateway", out var name) || !fields.Remove("command", out var command))
                return Problem(StatusCodes.Status400BadRequest, "invalid_request");
            if (GatewayCommands.Check(command, fields) is { } problem) return Problem(StatusCodes.Status400BadRequest, problem);
            // Not tied to the browser: closing the page must not leave a command half followed.
            var outcome = await commands.RunAsync(name, command, fields);
            if (!outcome.Ok) return Results.Ok(new { ok = false, code = outcome.Code });
            if (command == "group.invite" && !ValidInvite(outcome.Result!)) return Results.Ok(new { ok = false, code = "invalid_result" });
            var result = (JsonObject)outcome.Result!.DeepClone();
            result.Remove("type");
            result.Remove("id");
            return Results.Text(result.ToJsonString(), "application/json");
        });
    }

    private static string GroupReference(string group, string? number, string gateway) => "g " + group + " " + number + " " + gateway;

    // How far an answer got: { delivered, total } in a group, { state } to one person, or null when that is not known.
    private static object? Arrived(string? reference, string member, IReadOnlyList<GatewayCommands.SentText> sent, DirectMessages messages)
    {
        if (reference is null) return null;
        if (reference.StartsWith("d ", StringComparison.Ordinal))
            return messages.Texts(member).FirstOrDefault(t => t.Id == reference[2..]) is { } text ? new { state = text.State is "queued" or "unsure" ? "queued" : DirectMessages.Open(text) ? "sending" : text.State } : null;
        return sent.FirstOrDefault(s => s.Number is { Length: > 0 } && reference == GroupReference(s.Group, s.Number, s.Gateway)) is { Delivered: { } delivered, Total: { } total } ? new { delivered, total } : null;
    }

    private sealed record AnswerBody([property: JsonRequired] long Id, [property: JsonRequired] int Count, [property: JsonRequired] string Text, [property: JsonRequired] string Key, [property: JsonRequired] string Gateway);
    private sealed record QuickBody([property: JsonRequired] long Version, [property: JsonRequired] string[] Texts);
    private sealed record ReadyBody([property: JsonRequired] long Id, [property: JsonRequired] string Gateway, [property: JsonRequired] string Group);

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    private sealed record OutBody([property: JsonRequired] string Key, [property: JsonRequired] Trips.Who[] Members, [property: JsonRequired] string Others,
        [property: JsonRequired] string Where, [property: JsonRequired] DateTimeOffset? BackByUtc, [property: JsonRequired] int EveryMinutes);
    private sealed record TripBody([property: JsonRequired] long Id);
    private sealed record GatewayBody([property: JsonRequired] string Name);
    private sealed record GatewayKeyBody([property: JsonRequired] string Name, [property: JsonRequired] bool Fresh);
    private sealed record GatewayNameBody([property: JsonRequired] string Name, [property: JsonRequired] string Label, [property: JsonRequired] string Note);
    private sealed record GatewayAllowBody([property: JsonRequired] string Name, [property: JsonRequired] bool On);
    private sealed record TimeBody([property: JsonRequired] long Id, [property: JsonRequired] DateTimeOffset? BackByUtc);
    private sealed record TakenBody([property: JsonRequired] long Id, [property: JsonRequired] DateTimeOffset AlarmUtc);

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    private sealed record SetupBody([property: JsonRequired] string Setup, [property: JsonRequired] Household.Chosen[]? People, [property: JsonRequired] Household.Evening? Evening, [property: JsonRequired] bool Open);
    private sealed record PersonBody([property: JsonRequired] string Id, [property: JsonRequired] string Name, [property: JsonRequired] DateTimeOffset? UntilUtc);
    private sealed record UntilBody([property: JsonRequired] string Id, [property: JsonRequired] DateTimeOffset? UntilUtc);
    private sealed record IdBody([property: JsonRequired] string Id);
    private sealed record AreaBody([property: JsonRequired] Household.Area? Area);
    private sealed record EveningBody([property: JsonRequired] Household.Evening? Evening);
    private sealed record TextBody([property: JsonRequired] string Text);
    private sealed record OnBody([property: JsonRequired] bool On);

    private sealed record StartBody([property: JsonRequired] string Key, [property: JsonRequired] string Name);
    private sealed record CallsBody([property: JsonRequired] int Minutes);
    private sealed record SignInBody([property: JsonRequired] long Id, [property: JsonRequired] string Key, [property: JsonRequired] string Name, [property: JsonRequired] string Unit,
        [property: JsonRequired] string Phone, [property: JsonRequired] string? Member);
    private sealed record WhoBody([property: JsonRequired] long Id, [property: JsonRequired] long Person);
    private sealed record TeamBody([property: JsonRequired] long Id, [property: JsonRequired] long Team, [property: JsonRequired] int Version, [property: JsonRequired] string Key, [property: JsonRequired] string Name,
        [property: JsonRequired] long Leader, [property: JsonRequired] long[] People, [property: JsonRequired] string Task, [property: JsonRequired] bool Send);
    private sealed record WhichTeamBody([property: JsonRequired] long Id, [property: JsonRequired] long Team);
    private sealed record TeamNoteBody([property: JsonRequired] long Id, [property: JsonRequired] long Team, [property: JsonRequired] string Note);
    private sealed record TeamTakenBody([property: JsonRequired] long Id, [property: JsonRequired] long Team, [property: JsonRequired] DateTimeOffset AlarmUtc);
    private sealed record LostBody([property: JsonRequired] DateTimeOffset LostUtc);
    private sealed record NoteBody([property: JsonRequired] long Id, [property: JsonRequired] string Note);

    // newest: how many lines of its log.
    private static object Shown(Searches searches, Searches.Search s, int newest) => new
    {
        id = s.Id, activity = s.Activity, name = s.Name, startedUtc = s.StartedUtc, endedUtc = s.EndedUtc, endNote = s.EndNote, callMinutes = s.CallMinutes, lines = s.Log.Count, logFull = Searches.LogFull(s),
        people = s.People.Select(p => new { id = p.Id, name = p.Name, unit = p.Unit, phone = p.Phone, member = p.Member, inUtc = p.InUtc, outUtc = p.OutUtc }),
        teams = s.Teams.Select(t =>
        {
            var standing = searches.StandingOf(s, t);
            return new
            {
                id = t.Id, version = t.Version, name = t.Name, leader = t.Leader, people = t.People, task = t.Task, stage = t.Stage, outUtc = t.OutUtc, backUtc = t.BackUtc, contactUtc = t.ContactUtc, contact = t.Contact,
                call = standing.Call, nextUtc = standing.NextUtc, alarmUtc = standing.AlarmUtc, taken = t.TakenUtc is not null,
            };
        }),
        log = s.Log.TakeLast(newest).Select(e => new { atUtc = e.AtUtc, what = e.What, team = e.Team, teamId = e.TeamId, who = e.Who, detail = e.Detail }),
    };

    private static object Shown(Trips trips, Trips.Trip t)
    {
        var standing = trips.StandingOf(t);
        return new
        {
            id = t.Id, activity = t.Activity, members = t.Members.Select(m => new { member = m.Member, name = m.Name }), others = t.Others, where = t.Where,
            outUtc = t.OutUtc, backByUtc = t.BackByUtc, everyMinutes = t.EveryMinutes, confirmedUtc = t.ConfirmedUtc, confirmed = t.Confirmed,
            stage = standing.Stage, why = standing.Why, nextUtc = standing.NextUtc, alarmUtc = standing.AlarmUtc, taken = t.TakenUtc is not null, hint = t.Hint, backUtc = t.BackUtc,
            log = t.Log.Select(e => new { atUtc = e.AtUtc, what = e.What, detail = e.Detail, forUtc = e.ForUtc }),
        };
    }

    private static readonly JsonSerializerOptions Body = new(JsonSerializerDefaults.Web) { RespectNullableAnnotations = true };
    internal static async Task<T?> ReadAsync<T>(HttpContext context) where T : class
    {
        if (!context.Request.HasJsonContentType()) return null;
        try { return await JsonSerializer.DeserializeAsync<T>(context.Request.Body, Body, context.RequestAborted); }
        catch (Exception error) when (error is JsonException or BadHttpRequestException) { return null; }
    }

    private static bool ValidInvite(JsonObject result)
    {
        const string prefix = "MESHTRAIL-INVITE-1:";
        return result["code"] is JsonValue value && value.TryGetValue<string>(out var code)
            && code.StartsWith(prefix, StringComparison.Ordinal) && code.Length > prefix.Length && code.Length <= prefix.Length + 383
            && code.AsSpan(prefix.Length).IndexOfAnyExcept("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_") < 0
            && result["expiresIn"] is JsonValue left && left.TryGetValue<int>(out var seconds) && seconds is >= 0 and <= 180;
    }

    // One or more of {"location": null or {"lat", "lon"}, "units": "miles" or "km", "positionsAdminsOnly": true or false},
    // or {"readOnlyMap": {"group", "on"}} for one group, nothing else. What is left out stays as it is.
    private static async Task<Func<ServerSettings.Values, ServerSettings.Values>?> ReadSettingsAsync(HttpContext context)
    {
        if (!context.Request.HasJsonContentType()) return null;
        try
        {
            using var body = await JsonDocument.ParseAsync(context.Request.Body, default, context.RequestAborted);
            var root = body.RootElement;
            Func<ServerSettings.Values, ServerSettings.Values> change = values => values;
            var names = new HashSet<string>(StringComparer.Ordinal);
            foreach (var field in root.EnumerateObject())
            {
                var before = change;
                if (!names.Add(field.Name)) return null;
                switch (field.Name)
                {
                    case "location":
                        ServerSettings.Place? place = null;
                        if (field.Value.ValueKind != JsonValueKind.Null)
                        {
                            if (field.Value.EnumerateObject().Count() != 2) return null;
                            place = new(field.Value.GetProperty("lat").GetDouble(), field.Value.GetProperty("lon").GetDouble());
                        }
                        change = values => before(values) with { Location = place };
                        break;
                    case "units":
                        var units = field.Value.GetString() ?? "";
                        change = values => before(values) with { Units = units };
                        break;
                    case "positionsAdminsOnly":
                        var only = field.Value.GetBoolean();
                        change = values => before(values) with { PositionsAdminsOnly = only };
                        break;
                    case "plainSignIn":
                        var plain = field.Value.GetBoolean();
                        change = values => before(values) with { PlainSignIn = plain };
                        break;
                    case "readOnlyMap":
                        if (field.Value.EnumerateObject().Count() != 2) return null;
                        var (group, on) = (field.Value.GetProperty("group").GetString(), field.Value.GetProperty("on").GetBoolean());
                        if (!GatewayCommands.ValidGroup(group)) return null;
                        change = values => ServerSettings.WithReadOnly(before(values), group!, on);
                        break;
                    default: return null;
                }
            }
            return names.Count > 0 && ServerSettings.Valid(change(new(null, "miles"))) ? change : null;
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException or KeyNotFoundException or FormatException or BadHttpRequestException) { return null; }
    }

    // One flat JSON object of strings, or null.
    private static async Task<Dictionary<string, string>?> ReadFieldsAsync(HttpContext context)
    {
        if (!context.Request.HasJsonContentType()) return null;
        try
        {
            using var body = await JsonDocument.ParseAsync(context.Request.Body, default, context.RequestAborted);
            if (body.RootElement.ValueKind != JsonValueKind.Object) return null;
            var fields = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var property in body.RootElement.EnumerateObject())
                if (property.Value.ValueKind != JsonValueKind.String || !fields.TryAdd(property.Name, property.Value.GetString()!)) return null;
            return fields;
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException or BadHttpRequestException) { return null; }
    }

    private static bool FromAdminPage(HttpRequest request) => request.Headers[RequestHeader] == "1";
    private static void NoStore(HttpContext context) => context.Response.Headers.CacheControl = "no-store";
    internal static IResult Problem(int status, string code) => Results.Json(new { ok = false, code }, statusCode: status);
}
