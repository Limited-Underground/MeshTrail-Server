using System.Security.Cryptography;
using System.Text;
using Npgsql;
using TrailServer.Api.Domain;

namespace TrailServer.Api.Persistence;

public sealed record RecordWrite(Guid Id, bool Replayed);
public sealed class RecordConflictException : Exception { }
public sealed class RecordAccessException : Exception { }
public sealed class ManagedRecordStore(DatabaseConnectionFactory connections)
{
    private NpgsqlCommand Command(NpgsqlConnection connection, NpgsqlTransaction? tx, string sql, params object[] values)
    {
        var c = new NpgsqlCommand(sql, connection, tx) { CommandTimeout = connections.CommandTimeoutSeconds };
        foreach (var v in values) c.Parameters.Add(new NpgsqlParameter { Value = v });
        return c;
    }
    public async Task<RecordWrite> CreateAsync(Guid actor, string kind, Guid requestId, string name, Guid? group, Guid? device, CancellationToken ct)
    {
        if (kind is not ("group" or "device" or "membership")) throw new ArgumentException("Invalid kind");
        var payload = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(System.Text.Json.JsonSerializer.Serialize(new { kind, name, group, device })))).ToLowerInvariant();
        await using var c = await connections.OpenAsync(ct);
        await using var tx = await c.BeginTransactionAsync(ct);
        // Hold the authority row through commit so revocation cannot race a write.
        await using (var authority = Command(c,tx,"SELECT trail_server.lock_record_actor($1)",actor))
        await using (var reader = await authority.ExecuteReaderAsync(ct))
        {
            if (!await reader.ReadAsync(ct) || reader.IsDBNull(0) || !reader.GetBoolean(0))
                throw new RecordAccessException();
        }
        // Serialize a request key across retries, including requests to another record route.
        await using (var guard = Command(c,tx,"SELECT pg_advisory_xact_lock(hashtextextended($1,0))",actor.ToString()+requestId)) await guard.ExecuteNonQueryAsync(ct);
        await using (var prior = Command(c,tx,"SELECT payload_hash,result_id,retired FROM trail_server.record_requests WHERE actor_id=$1 AND request_id=$2",actor,requestId))
        await using (var r = await prior.ExecuteReaderAsync(ct))
        {
            if (await r.ReadAsync(ct))
            {
                if (r.GetBoolean(2)) throw new RecordGoneException();
                if (r.GetString(0)!=payload) throw new RecordConflictException();
                return new(r.GetGuid(1),true);
            }
        }
        var id = kind=="membership" ? device!.Value : Guid.NewGuid();
        if (kind=="membership")
        {
            await using var insert = Command(c,tx,"INSERT INTO trail_server.device_memberships(group_id,device_id,actor_id) VALUES($1,$2,$3)",group!.Value,id,actor);
            await insert.ExecuteNonQueryAsync(ct);
        }
        else
        {
            var table=kind=="group"?"managed_groups":"managed_devices";
            await using var insert=Command(c,tx,$"INSERT INTO trail_server.{table}(id,name) VALUES($1,$2)",id,name);
            await insert.ExecuteNonQueryAsync(ct);
        }
        await using(var audit=Command(c,tx,"INSERT INTO trail_server.record_audit(audit_id,actor_id,action,target_id,group_id,authority_confirmed) VALUES($1,$2,$3,$4,$5,true)",Guid.NewGuid(),actor,kind+".create",id,(object?)group??DBNull.Value))
        {
            audit.Parameters[4].NpgsqlDbType=NpgsqlTypes.NpgsqlDbType.Uuid;
            await audit.ExecuteNonQueryAsync(ct);
        }
        await using(var save=Command(c,tx,"INSERT INTO trail_server.record_requests(actor_id,request_id,payload_hash,result_id,resource_kind,resource_group) VALUES($1,$2,$3,$4,$5,$6)",actor,requestId,payload,id,kind,(object?)group??DBNull.Value)){save.Parameters[5].NpgsqlDbType=NpgsqlTypes.NpgsqlDbType.Uuid;await save.ExecuteNonQueryAsync(ct);}
        await tx.CommitAsync(ct);
        return new(id,false);
    }
    public async Task<object[]> ListAsync(string kind, Guid? group, int limit, int offset, CancellationToken ct)
    {
        if (limit is <1 or >101 || offset <0) throw new ArgumentOutOfRangeException(nameof(limit), "Invalid pagination");
        var sql=kind switch {
            "group"=>"SELECT id,name,recorded_at_utc FROM trail_server.managed_groups ORDER BY recorded_at_utc,id LIMIT $1 OFFSET $2",
            "device"=>"SELECT id,name,recorded_at_utc FROM trail_server.managed_devices ORDER BY recorded_at_utc,id LIMIT $1 OFFSET $2",
            "membership"=>"SELECT group_id,device_id,actor_id,recorded_at_utc FROM trail_server.device_memberships WHERE ($3::uuid IS NULL OR group_id=$3) ORDER BY recorded_at_utc,device_id,group_id LIMIT $1 OFFSET $2",
            "audit"=>"SELECT audit_id,actor_id,action,target_id,group_id,authority_confirmed,recorded_at_utc FROM trail_server.record_audit ORDER BY recorded_at_utc DESC,audit_id LIMIT $1 OFFSET $2",
            _=>throw new ArgumentException("Invalid kind")};
        await using var c=await connections.OpenAsync(ct);
        await using var cmd=Command(c,null,sql,limit,offset);
        if(kind=="membership")cmd.Parameters.Add(new NpgsqlParameter{NpgsqlDbType=NpgsqlTypes.NpgsqlDbType.Uuid,Value=(object?)group??DBNull.Value});
        await using var r=await cmd.ExecuteReaderAsync(ct);
        var rows=new List<object>();
        while(await r.ReadAsync(ct))
        {
            if(kind=="membership")rows.Add(new DeviceMembership(r.GetGuid(0),r.GetGuid(1),r.GetGuid(2),r.GetFieldValue<DateTimeOffset>(3)));
            else if(kind=="audit")rows.Add(new {Id=r.GetGuid(0),ActorId=r.GetGuid(1),Action=r.GetString(2),TargetId=r.GetGuid(3),GroupId=r.IsDBNull(4)?(Guid?)null:r.GetGuid(4),AuthorityConfirmed=r.GetBoolean(5),RecordedAtUtc=r.GetFieldValue<DateTimeOffset>(6)});
            else rows.Add(new ManagedGroup(r.GetGuid(0),r.GetString(1),r.GetFieldValue<DateTimeOffset>(2)));
        }
        return rows.ToArray();
    }
}
