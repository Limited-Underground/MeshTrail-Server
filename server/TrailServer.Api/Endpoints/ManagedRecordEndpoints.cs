using System.Threading.RateLimiting;
using Microsoft.AspNetCore.RateLimiting;
using Npgsql;
using TrailServer.Api.Configuration;
using TrailServer.Api.Domain;
using TrailServer.Api.Persistence;
using TrailServer.Api.Security;

namespace TrailServer.Api.Endpoints;

public sealed record DeleteRecordRequest(Guid IdempotencyKey, bool Confirmed);
public sealed record RetentionRequest(bool Confirmed);
public sealed record NamedLoginRequest(string Username, string Password);
public sealed record ManagedRecordAuditMetadata;
public static class ManagedRecordEndpoints
{
    public static bool CanAccess(string? role, string method, bool audit) =>
        role=="admin" || (role=="viewer" && method=="GET" && !audit);
    public static void AddManagedRecords(this IServiceCollection services, IConfiguration configuration)
    {
        services.Configure<NamedAccountOptions>(configuration.GetSection(NamedAccountOptions.SectionName));
        services.AddSingleton<NamedAccounts>();
        services.AddSingleton<ManagedRecordStore>();
        services.AddSingleton<RecordLifecycle>();
        services.AddHostedService<RecordRetentionWorker>();
        services.AddRateLimiter(o=>{
            o.RejectionStatusCode=429;
            o.AddFixedWindowLimiter("named-login",v=>{v.PermitLimit=10;v.Window=TimeSpan.FromMinutes(1);v.QueueLimit=0;});
        });
    }
    private static IResult Error(int status,string code)=>Results.Json(new {code},statusCode:status);
    public static void MapManagedRecords(this WebApplication app)
    {
        app.UseRateLimiter();
        var auth=app.MapGroup("/api/accounts/v1");
        auth.AddEndpointFilter(async (ctx,next)=>{
            ctx.HttpContext.Response.Headers.CacheControl="no-store";
            if(!ctx.HttpContext.Request.IsHttps)return Error(403,"https_required");
            if(!ctx.HttpContext.RequestServices.GetRequiredService<NamedAccounts>().Enabled)return Error(503,"accounts_unavailable");
            try{return await next(ctx);}catch(OperationCanceledException){throw;}catch{return Error(503,"accounts_unavailable");}
        });
        auth.MapPost("/login",async (NamedLoginRequest request,NamedAccounts accounts,CancellationToken ct)=>{
            var result=await accounts.LoginAsync(request.Username,request.Password,ct);
            return result is null?Error(401,"invalid_credentials"):Results.Ok(result);
        }).RequireRateLimiting("named-login");
        auth.MapPost("/logout",async (HttpRequest request,NamedAccounts accounts,CancellationToken ct)=>{
            if(!await accounts.LogoutAsync(request.Headers.Authorization.ToString(),ct))return Error(401,"authentication_required");
            return Results.NoContent();
        });
        var records=app.MapGroup("/api/records/v1");
        records.AddEndpointFilter(async(ctx,next)=>{
            var h=ctx.HttpContext;h.Response.Headers.CacheControl="no-store";
            if(!h.Request.IsHttps)return Error(403,"https_required");
            var accounts=h.RequestServices.GetRequiredService<NamedAccounts>();
            if(!accounts.Enabled)return Error(503,"accounts_unavailable");
            try{
                var principal=await accounts.AuthenticateAsync(h.Request.Headers.Authorization.ToString(),h.RequestAborted);
                if(principal is null)return Error(401,"authentication_required");
                if(!CanAccess(principal.Role,h.Request.Method,h.GetEndpoint()?.Metadata.GetMetadata<ManagedRecordAuditMetadata>() is not null))return Error(403,"access_denied");
                h.Items["named-account"]=principal;
                return await next(ctx);
            }catch(RecordAccessException){return Error(403,"access_denied");}
            catch(RecordGoneException){return Error(410,"record_deleted");}
            catch(RecordNotFoundException){return Error(404,"record_not_found");}
            catch(RecordConflictException){return Error(409,"idempotency_conflict");}
            catch(PostgresException ex)when(ex.SqlState is "23505" or "23503"){return Error(409,"record_conflict");}
            catch(OperationCanceledException){throw;}
            catch{return Error(503,"storage_unavailable");}
        });
        foreach(var kind in new[]{"group","device"})
        {
            records.MapGet("/"+kind+"s",async(int? limit,int? offset,ManagedRecordStore store,CancellationToken ct)=>{
                if(limit is <1 or >100)return Error(400,"invalid_limit");
                if(offset is <0)return Error(400,"invalid_offset");
                return Results.Ok(await store.ListAsync(kind,null,limit??50,offset??0,ct));
            });
            records.MapPost("/"+kind+"s",async(CreateManagedRecord request,HttpContext h,ManagedRecordStore store,CancellationToken ct)=>{
                if(!ManagedRecordValidation.IsValid(request))return Error(400,"invalid_record");
                var actor=(NamedAccountPrincipal)h.Items["named-account"]!;
                return Results.Ok(await store.CreateAsync(actor.Id,kind,request.IdempotencyKey,request.Name,null,null,ct));
            });
        }
        records.MapGet("/groups/{groupId:guid}/devices",async(Guid groupId,int? limit,int? offset,ManagedRecordStore store,CancellationToken ct)=>{
            if(groupId==Guid.Empty||limit is <1 or >100||offset is <0)return Error(400,"invalid_request");
            return Results.Ok(await store.ListAsync("membership",groupId,limit??50,offset??0,ct));
        });
        records.MapPost("/groups/{groupId:guid}/devices",async(Guid groupId,CreateMembership request,HttpContext h,ManagedRecordStore store,CancellationToken ct)=>{
            if(groupId==Guid.Empty||!ManagedRecordValidation.IsValid(request))return Error(400,"invalid_membership");
            var actor=(NamedAccountPrincipal)h.Items["named-account"]!;
            return Results.Ok(await store.CreateAsync(actor.Id,"membership",request.IdempotencyKey,"",groupId,request.DeviceId,ct));
        });
        foreach(var kind in new[]{"group","device"}) {
            records.MapDelete("/"+kind+"s/{id:guid}",async(Guid id,[Microsoft.AspNetCore.Mvc.FromBody] DeleteRecordRequest request,HttpContext h,RecordLifecycle lifecycle,CancellationToken ct)=>{
                if(id==Guid.Empty||request.IdempotencyKey==Guid.Empty||!request.Confirmed)return Error(400,"confirmation_required");
                return Results.Ok(await lifecycle.DeleteAsync(((NamedAccountPrincipal)h.Items["named-account"]!).Id,kind,id,request.IdempotencyKey,ct));
            });
        }
        records.MapGet("/export",async(string kind,Guid? groupId,int? limit,int? offset,ManagedRecordStore store,CancellationToken ct)=>{
            if(kind is not ("group" or "device" or "membership" or "audit")||limit is <1 or >100||offset is <0)return Error(400,"invalid_export");
            var size=limit??100;var start=offset??0;
            var rows=await store.ListAsync(kind,groupId,size+1,start,ct);
            return Results.Ok(new {version=1,kind,offset=start,exportedAtUtc=DateTimeOffset.UtcNow,items=rows.Take(size),hasMore=rows.Length>size,backupNotice="This is one page of live records, not a backup. Existing backups are unchanged."});
        }).WithMetadata(new ManagedRecordAuditMetadata());
        records.MapPost("/retention/run",async(RetentionRequest request,RecordLifecycle lifecycle,CancellationToken ct)=>{
            if(!request.Confirmed)return Error(400,"confirmation_required");
            return Results.Ok(new {deletedAuditRows=await lifecycle.PurgeAsync(ct)});
        }).WithMetadata(new ManagedRecordAuditMetadata());
        records.MapGet("/audit",async(int? limit,int? offset,ManagedRecordStore store,CancellationToken ct)=>{
            if(limit is <1 or >100)return Error(400,"invalid_limit");
                if(offset is <0)return Error(400,"invalid_offset");
            return Results.Ok(await store.ListAsync("audit",null,limit??50,offset??0,ct));
        }).WithMetadata(new ManagedRecordAuditMetadata());
    }
}
