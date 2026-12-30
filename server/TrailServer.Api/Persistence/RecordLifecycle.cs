using Npgsql;
using System.Security.Cryptography;
using System.Text;
namespace TrailServer.Api.Persistence;
public sealed class RecordGoneException:Exception{}
public sealed class RecordNotFoundException:Exception{}
public sealed class RecordLifecycle(DatabaseConnectionFactory connections)
{
    private NpgsqlCommand Cmd(NpgsqlConnection c,NpgsqlTransaction? tx,string sql,params object[] args){var q=new NpgsqlCommand(sql,c,tx){CommandTimeout=connections.CommandTimeoutSeconds};foreach(var a in args)q.Parameters.Add(new NpgsqlParameter{Value=a});return q;}
    public async Task<RecordWrite> DeleteAsync(Guid actor,string kind,Guid id,Guid key,CancellationToken ct)
    {
        if(kind is not ("group" or "device")||id==Guid.Empty||key==Guid.Empty)throw new ArgumentException("Invalid deletion");
        var hash=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(kind+".delete:"+id))).ToLowerInvariant();
        await using var c=await connections.OpenAsync(ct);await using var tx=await c.BeginTransactionAsync(ct);
        await using(var auth=Cmd(c,tx,"SELECT trail_server.lock_record_actor($1)",actor))if(await auth.ExecuteScalarAsync(ct) is not true)throw new RecordAccessException();
        await using(var guard=Cmd(c,tx,"SELECT pg_advisory_xact_lock(hashtextextended($1,0))",actor.ToString()+key))await guard.ExecuteNonQueryAsync(ct);
        await using(var prior=Cmd(c,tx,"SELECT payload_hash,result_id,retired FROM trail_server.record_requests WHERE actor_id=$1 AND request_id=$2",actor,key))
        await using(var r=await prior.ExecuteReaderAsync(ct))if(await r.ReadAsync(ct)){if(r.GetBoolean(2))throw new RecordGoneException();if(r.GetString(0)!=hash)throw new RecordConflictException();return new(r.GetGuid(1),true);}
        var table=kind=="group"?"managed_groups":"managed_devices";
        await using(var target=Cmd(c,tx,"SELECT trail_server.lock_record_target($1,$2)",kind,id))if(await target.ExecuteScalarAsync(ct) is not true)throw new RecordNotFoundException();
        // Redact content hashes yet retain retry tombstones, so a delayed create cannot resurrect deleted data.
        await using(var retire=Cmd(c,tx,"UPDATE trail_server.record_requests SET retired=true,payload_hash='' WHERE result_id=$1 OR resource_group=$1 OR (resource_kind IS NULL AND (result_id,payload_hash) IN (SELECT device_id,encode(sha256(convert_to('{\"kind\":\"membership\",\"name\":\"\",\"group\":\"' || $1::text || '\",\"device\":\"' || device_id::text || '\"}','UTF8')),'hex') FROM trail_server.device_memberships WHERE group_id=$1))",id))await retire.ExecuteNonQueryAsync(ct);
        await using(var memberships=Cmd(c,tx,kind=="group"?"DELETE FROM trail_server.device_memberships WHERE group_id=$1":"DELETE FROM trail_server.device_memberships WHERE device_id=$1",id))await memberships.ExecuteNonQueryAsync(ct);
        await using(var remove=Cmd(c,tx,$"DELETE FROM trail_server.{table} WHERE id=$1",id))await remove.ExecuteNonQueryAsync(ct);
        await using(var tombstone=Cmd(c,tx,"INSERT INTO trail_server.record_deletions(kind,target_id) VALUES($1,$2)",kind,id))await tombstone.ExecuteNonQueryAsync(ct);
        await using(var audit=Cmd(c,tx,"INSERT INTO trail_server.record_audit(audit_id,actor_id,action,target_id,authority_confirmed) VALUES($1,$2,$3,$4,true)",Guid.NewGuid(),actor,kind+".delete",id))await audit.ExecuteNonQueryAsync(ct);
        await using(var save=Cmd(c,tx,"INSERT INTO trail_server.record_requests(actor_id,request_id,payload_hash,result_id,resource_kind) VALUES($1,$2,$3,$4,$5)",actor,key,hash,id,kind+".delete"))await save.ExecuteNonQueryAsync(ct);
        await tx.CommitAsync(ct);return new(id,false);
    }
    public async Task<int> PurgeAsync(CancellationToken ct)
    {
        await using var c=await connections.OpenAsync(ct);
        await using var q=Cmd(c,null,"""
          DELETE FROM trail_server.record_audit WHERE audit_id IN (
            SELECT a.audit_id FROM trail_server.record_audit a WHERE EXISTS (
              SELECT 1 FROM trail_server.record_deletions d
              WHERE d.deleted_at_utc <= clock_timestamp()-interval '365 days'
                AND (d.target_id=a.target_id OR (d.kind='group' AND d.target_id=a.group_id)))
            ORDER BY a.recorded_at_utc,a.audit_id LIMIT 1000)
          """);return await q.ExecuteNonQueryAsync(ct);
    }
}
