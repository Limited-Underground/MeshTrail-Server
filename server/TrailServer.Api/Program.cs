using TrailServer.Api.GatewayLink;
using TrailServer.Api.Endpoints;
using System.Text.Json;
using System.Text.Json.Serialization;
using TrailServer.Api.Configuration;
using TrailServer.Api.Domain;
using TrailServer.Api.Persistence;
using TrailServer.Api.Radio;
using TrailServer.Api.Security;
using TrailServer.Api.Maps;
using TrailServer.Api.Web;

var builder = WebApplication.CreateBuilder(args);
builder.WebHost.ConfigureKestrel(options =>
    options.Limits.MaxRequestBodySize = OperatorNoteContract.MaximumBodyBytes);
builder.Services.ConfigureHttpJsonOptions(options =>
{
    options.SerializerOptions.PropertyNameCaseInsensitive = false;
    options.SerializerOptions.UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow;
});

builder.Services
    .AddOptions<TrailServerOptions>()
    .Bind(builder.Configuration.GetSection(TrailServerOptions.SectionName))
    .ValidateDataAnnotations()
    .ValidateOnStart();
builder.Services
    .AddOptions<DatabaseOptions>()
    .Bind(builder.Configuration.GetSection(DatabaseOptions.SectionName))
    .ValidateDataAnnotations()
    .ValidateOnStart();
builder.Services.AddSingleton<Microsoft.Extensions.Options.IValidateOptions<DatabaseOptions>, DatabaseOptionsValidator>();
builder.Services.AddSingleton<DatabaseConnectionFactory>();
builder.Services.AddSingleton<IDatabaseStatusProvider, PostgresDatabaseStatusProvider>();
builder.Services.AddHostedService<DatabaseStartupProbe>();
builder.Services
    .AddOptions<OperatorNotesOptions>()
    .Bind(builder.Configuration.GetSection(OperatorNotesOptions.SectionName))
    .ValidateDataAnnotations()
    .ValidateOnStart();
builder.Services.AddSingleton<OperatorNoteStore>();
builder.Services.AddSingleton(new TrailServer.Api.GatewayLink.ServerUptime());
builder.Services.AddSingleton(services => TrailServer.Api.GatewayLink.ServerVersion.Read(() => services.GetRequiredService<IWebHostEnvironment>().WebRootFileProvider.GetFileInfo("version.json").CreateReadStream()));
builder.Services
    .AddOptions<AdminAccessOptions>()
    .Bind(builder.Configuration.GetSection(AdminAccessOptions.SectionName))
    .ValidateDataAnnotations()
    .Validate(options => !options.Enabled || Path.IsPathFullyQualified(options.TokenFile),
        "The administrator token file path must be absolute when administrator access is enabled.")
    .ValidateOnStart();
builder.Services.AddSingleton<AdminAccessToken>();
builder.Services.AddSingleton<SignInGuard>();
builder.AddSecureGatewayLink(builder.AddWebPages());
builder.Services.AddGatewayLink(builder.Configuration);

builder.Services.AddManagedRecords(builder.Configuration);
builder.Services.AddOptions<MapOptions>()
    .Bind(builder.Configuration.GetSection(MapOptions.SectionName))
    .Validate(options => !options.Enabled || options.RootDirectory is not null
        && Path.IsPathFullyQualified(options.RootDirectory),
        "Maps need an absolute folder of their own.")
    .ValidateOnStart();
builder.Services.AddSingleton<MapLibrary>();
builder.Services.AddOptions<TrailServer.Api.Firmware.FirmwareOptions>()
    .Bind(builder.Configuration.GetSection(TrailServer.Api.Firmware.FirmwareOptions.SectionName))
    .Validate(options => options.RootDirectory is null || Path.IsPathFullyQualified(options.RootDirectory), "Firmware needs an absolute folder of its own.")
    .ValidateOnStart();
builder.Services.AddSingleton<TrailServer.Api.Firmware.FirmwareShelf>();
var app = builder.Build();

var configuredDatabase = app.Services
    .GetRequiredService<Microsoft.Extensions.Options.IOptions<DatabaseOptions>>()
    .Value;
var configuredOperatorNotes = app.Services
    .GetRequiredService<Microsoft.Extensions.Options.IOptions<OperatorNotesOptions>>()
    .Value;
var configuredAdminAccess = app.Services.GetRequiredService<AdminAccessToken>();
if (configuredOperatorNotes.WritesEnabled && !configuredDatabase.Enabled)
{
    throw new InvalidOperationException(
        "Operator-note writes cannot be enabled while database persistence is disabled.");
}
if (configuredOperatorNotes.WritesEnabled && !configuredAdminAccess.Enabled)
{
    throw new InvalidOperationException(
        "Operator-note writes cannot be enabled while administrator access is disabled.");
}

app.UseSecureLinkOnly(); // before anything else that answers
app.UseWebPages();

app.Use(async (context, next) =>
{
    if (context.Request.Path.StartsWithSegments("/api/admin/v1/operator-notes"))
    {
        SetNoStore(context.Response);
        if (!configuredAdminAccess.Enabled)
        {
            context.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
            await context.Response.WriteAsJsonAsync(new OperatorNoteError("admin_auth_unavailable"));
            return;
        }

        var (answer, waitSeconds) = context.Request.Headers.TryGetValue("Authorization", out var authorizationValues) && authorizationValues.Count == 1
            ? context.RequestServices.GetRequiredService<SignInGuard>().Try(authorizationValues[0], SignInGuard.DeviceOf(context), Environment.TickCount64)
            : (SignInGuard.Answer.Wrong, 0);
        if (answer == SignInGuard.Answer.Wait)
        {
            context.Response.StatusCode = StatusCodes.Status429TooManyRequests;
            context.Response.Headers.RetryAfter = waitSeconds.ToString(System.Globalization.CultureInfo.InvariantCulture);
            await context.Response.WriteAsJsonAsync(new OperatorNoteError("too_many_tries"));
            return;
        }
        if (answer != SignInGuard.Answer.Right)
        {
            context.Response.StatusCode = StatusCodes.Status401Unauthorized;
            context.Response.Headers.WWWAuthenticate = AdminAccessToken.Challenge;
            await context.Response.WriteAsJsonAsync(new OperatorNoteError("admin_auth_required"));
            return;
        }
    }

    await next(context);
});

app.MapGatewayLink();
app.MapGatewayAdmin();
app.MapWebPages();

app.MapGet("/api/health", async (
    IServerRadioStatus radio,
    IDatabaseStatusProvider database,
    Microsoft.Extensions.Options.IOptions<TrailServerOptions> options,
    CancellationToken cancellationToken) =>
{
    var radioStatus = radio.GetStatus();
    var databaseStatus = await database.GetStatusAsync(cancellationToken);

    return Results.Ok(new
    {
        service = "limited-underground-trail-server",
        instance = options.Value.InstanceName,
        status = "host-ready",
        operational = false,
        radio = new
        {
            status = radioStatus.Availability,
            reason = radioStatus.Reason,
        },
        database = new
        {
            status = databaseStatus.Availability,
            schemaVersion = databaseStatus.SchemaVersion,
            initializedAtUtc = databaseStatus.InitializedAtUtc,
            startupCount = databaseStatus.StartupCount,
            lastStartedAtUtc = databaseStatus.LastStartedAtUtc,
            reason = databaseStatus.Reason,
        },
    });
});

app.MapGet("/api/admin/v1/operator-notes", async (
    HttpRequest request,
    HttpResponse response,
    OperatorNoteStore store,
    Microsoft.Extensions.Options.IOptions<OperatorNotesOptions> options,
    CancellationToken cancellationToken) =>
{
    SetNoStore(response);
    var limit = OperatorNoteContract.DefaultListLimit;
    if (request.Query.TryGetValue("limit", out var values)
        && (values.Count != 1
            || !int.TryParse(values[0], out limit)
            || limit < 1
            || limit > Math.Min(options.Value.MaximumListLimit, OperatorNoteContract.MaximumListLimit)))
    {
        return Error(StatusCodes.Status400BadRequest, "invalid_limit");
    }

    if (!store.Enabled)
    {
        return Error(StatusCodes.Status503ServiceUnavailable, "storage_unavailable");
    }

    try
    {
        return Results.Ok(await store.ListAsync(limit, cancellationToken));
    }
    catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
    {
        throw;
    }
    catch
    {
        return Error(StatusCodes.Status503ServiceUnavailable, "storage_unavailable");
    }
});

app.MapGet("/api/admin/v1/operator-notes/{noteId:guid}", async (
    Guid noteId,
    HttpResponse response,
    OperatorNoteStore store,
    CancellationToken cancellationToken) =>
{
    SetNoStore(response);
    if (noteId == Guid.Empty)
    {
        return Error(StatusCodes.Status400BadRequest, "invalid_note_id");
    }

    if (!store.Enabled)
    {
        return Error(StatusCodes.Status503ServiceUnavailable, "storage_unavailable");
    }

    try
    {
        var note = await store.GetAsync(noteId, cancellationToken);
        return note is null
            ? Error(StatusCodes.Status404NotFound, "note_not_found")
            : Results.Ok(note);
    }
    catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
    {
        throw;
    }
    catch
    {
        return Error(StatusCodes.Status503ServiceUnavailable, "storage_unavailable");
    }
});

app.MapPost("/api/admin/v1/operator-notes", async (
    HttpRequest request,
    HttpResponse response,
    OperatorNoteStore store,
    Microsoft.Extensions.Options.IOptions<OperatorNotesOptions> options,
    CancellationToken cancellationToken) =>
{
    SetNoStore(response);
    if (!options.Value.WritesEnabled)
    {
        return Error(StatusCodes.Status503ServiceUnavailable, "writes_disabled");
    }

    if (!store.Enabled)
    {
        return Error(StatusCodes.Status503ServiceUnavailable, "storage_unavailable");
    }

    if (!request.HasJsonContentType())
    {
        return Error(StatusCodes.Status415UnsupportedMediaType, "json_required");
    }

    if (!request.Headers.TryGetValue(OperatorNoteContract.PrototypeRequestHeader, out var prototypeHeader)
        || prototypeHeader.Count != 1
        || !string.Equals(prototypeHeader[0], "1", StringComparison.Ordinal))
    {
        return Error(StatusCodes.Status400BadRequest, "prototype_header_required");
    }

    if (request.ContentLength is > OperatorNoteContract.MaximumBodyBytes)
    {
        return Error(StatusCodes.Status413PayloadTooLarge, "request_too_large");
    }

    CreateOperatorNoteRequest? createRequest;
    try
    {
        createRequest = await request.ReadFromJsonAsync<CreateOperatorNoteRequest>(cancellationToken);
    }
    catch (BadHttpRequestException exception)
        when (exception.StatusCode == StatusCodes.Status413PayloadTooLarge)
    {
        return Error(StatusCodes.Status413PayloadTooLarge, "request_too_large");
    }
    catch (JsonException)
    {
        return Error(StatusCodes.Status400BadRequest, "invalid_json");
    }

    if (!OperatorNoteContract.TryNormalize(createRequest, out var input, out var validationError))
    {
        return Error(StatusCodes.Status400BadRequest, validationError);
    }

    try
    {
        var result = await store.CreateAsync(input!, cancellationToken);
        if (result.Conflict)
        {
            return Error(StatusCodes.Status409Conflict, "idempotency_conflict");
        }

        return result.Created
            ? Results.Created(
                $"/api/admin/v1/operator-notes/{result.Note!.NoteId:D}",
                result.Note)
            : Results.Ok(result.Note);
    }
    catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
    {
        throw;
    }
    catch
    {
        return Error(StatusCodes.Status503ServiceUnavailable, "storage_unavailable");
    }
});

app.UseStaticFiles(new StaticFileOptions { OnPrepareResponse = ctx => { ctx.Context.Response.Headers.CacheControl="no-store"; ctx.Context.Response.Headers["X-Content-Type-Options"]="nosniff"; ctx.Context.Response.Headers["X-Frame-Options"]=ctx.File.Name=="admin.html" ? "DENY" : "SAMEORIGIN" /* the admin screen frames the map, and nothing frames the admin screen */; } });
app.MapManagedRecords();
app.MapMaps();
app.Run();

static IResult Error(int statusCode, string code) =>
    Results.Json(new OperatorNoteError(code), statusCode: statusCode);

static void SetNoStore(HttpResponse response) =>
    response.Headers.CacheControl = "no-store";
