using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.Options;
using TrailServer.Api.GatewayLink;
using TrailServer.Api.Security;

namespace TrailServer.Api.Maps;

public static class MapEndpoints
{
    // What the map pages read: which map is in use, its files, and the style, letters and icons that come with this server (map-parts).
    public static void MapMaps(this WebApplication app)
    {
        _ = app.Services.GetRequiredService<MapLibrary>(); // takes over an older map before the first page asks
        var parts = Path.GetFullPath(Path.Combine(app.Environment.ContentRootPath, "map-parts")) + Path.DirectorySeparatorChar;
        var group = app.MapGroup("/api/maps/v1").AddEndpointFilter(async (call, next) =>
        {
            var context = call.HttpContext;
            context.Response.Headers.CacheControl = "no-store";
            context.Response.Headers["X-Content-Type-Options"] = "nosniff";
            if (!context.RequestServices.GetRequiredService<IOptions<MapOptions>>().Value.OpenOnLocalNetwork && await RefusedAsync(context) is { } refused) return refused;
            return context.RequestServices.GetRequiredService<MapLibrary>().Enabled ? await next(call) : Results.StatusCode(StatusCodes.Status503ServiceUnavailable);
        });
        string[] read = ["GET", "HEAD"];
        group.MapMethods("/manifest", read, (MapLibrary maps) => maps.Shown() is { } shown ? Results.Json(shown, new System.Text.Json.JsonSerializerOptions()) : Results.NotFound());
        group.MapMethods("/files/{area}/{file}", read, (string area, string file, MapLibrary maps) =>
            maps.Open(area, file) is { } stream ? Results.Stream(stream, "application/octet-stream", entityTag: new($"\"{area}-{file}\""), enableRangeProcessing: true) : Results.NotFound());
        group.MapMethods("/parts/{**path}", read, (string path) =>
        {
            var file = Path.GetFullPath(Path.Combine(parts, path));
            if (!file.StartsWith(parts, StringComparison.Ordinal) || !File.Exists(file)) return Results.NotFound();
            return Results.File(file, Path.GetExtension(file) switch { ".json" => "application/json", ".png" => "image/png", _ => "application/x-protobuf" });
        });
    }

    // Only when the map is not open: HTTPS plus an admin or viewer account.
    private static async Task<IResult?> RefusedAsync(HttpContext context)
    {
        if (!context.Request.IsHttps) return Results.StatusCode(StatusCodes.Status403Forbidden);
        NamedAccountPrincipal? who;
        try { who = await context.RequestServices.GetRequiredService<NamedAccounts>().AuthenticateAsync(context.Request.Headers.Authorization.ToString(), context.RequestAborted); }
        catch (Exception error) when (error is not OperationCanceledException) { return Results.StatusCode(StatusCodes.Status503ServiceUnavailable); }
        if (who is null) { context.Response.Headers.WWWAuthenticate = "Bearer"; return Results.StatusCode(StatusCodes.Status401Unauthorized); }
        return who.Role is "admin" or "viewer" ? null : Results.StatusCode(StatusCodes.Status403Forbidden);
    }

    private sealed record IdBody(string Id);
    private sealed record NameBody(string Id, string Name);
    private sealed record RemoveBody(string Id, bool OnlyPictures);
    private sealed record FirstBody(string First);
    private sealed record NoBody;

    // For a signed-in admin (the group's filter sees to that). Places are in the body, not the address: addresses can end up in a log.
    public static void MapMapAdmin(RouteGroupBuilder admin)
    {
        var maps = admin.MapGroup("/maps");
        maps.MapGet("", (MapLibrary library) => Results.Ok(library.State()));
        void Post<T>(string path, Func<MapLibrary, T, string?> change) where T : class => maps.MapPost(path, async (HttpContext context, MapLibrary library) =>
        {
            var code = await GatewayAdminEndpoints.ReadAsync<T>(context) is { } body ? change(library, body) : "invalid_request";
            return code == "invalid_request" ? GatewayAdminEndpoints.Problem(StatusCodes.Status400BadRequest, code) : Results.Ok(new { ok = code is null, code });
        });
        Post<IdBody>("/use", (m, b) => m.Use(b.Id));
        Post<NameBody>("/name", (m, b) => m.Rename(b.Id, b.Name));
        Post<RemoveBody>("/remove", (m, b) => m.Remove(b.Id, b.OnlyPictures));
        Post<FirstBody>("/first", (m, b) => m.SetFirst(b.First));
        Post<MapLibrary.Wish>("/get", (m, b) => m.Start(b));
        Post<NoBody>("/cancel", (m, _) => { m.Cancel(); return null; });
        Post<NoBody>("/dismiss", (m, _) => { m.Dismiss(); return null; });
        maps.MapPost("/size", async (HttpContext context, MapLibrary library) =>
        {
            if (await GatewayAdminEndpoints.ReadAsync<MapLibrary.Wish>(context) is not { } wish) return GatewayAdminEndpoints.Problem(StatusCodes.Status400BadRequest, "invalid_request");
            var (code, size) = await library.SizeAsync(wish, context.RequestAborted);
            return Results.Ok(new { ok = code is null, code, size });
        });
        // The file itself is the body, and its name is in a header, because an address can end up in a log.
        maps.MapPost("/file", async (HttpContext context, MapLibrary library) =>
        {
            var name = Uri.UnescapeDataString(context.Request.Headers["X-Map-Name"].ToString());
            if (context.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } limit) limit.MaxRequestBodySize = null; // the disk is the limit
            var code = await library.AddFileAsync(name, context.Request.Body, context.Request.ContentLength, context.RequestAborted);
            return Results.Ok(new { ok = code is null, code });
        });
    }
}
