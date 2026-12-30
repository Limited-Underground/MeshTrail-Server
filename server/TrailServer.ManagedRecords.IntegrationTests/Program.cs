using Microsoft.Extensions.Options;
using Npgsql;
using TrailServer.Api.Configuration;
using TrailServer.Api.Persistence;
using TrailServer.Api.Security;
using TrailServer.Api.Endpoints;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;

// This harness accepts only the isolated local test cluster, never a VM or arbitrary database.
var root=Path.GetFullPath(args.Single());
var port=int.Parse(Environment.GetEnvironmentVariable("TS_TEST_PGPORT")??"0");
if(port<1024||port>65535)throw new Exception("Select the isolated test port");
var cs=$"Host=127.0.0.1;Port={port};Database=records_test;Username=ts_test;Pooling=false;Include Error Detail=false";
await using var admin=new NpgsqlConnection(cs);await admin.OpenAsync();
async Task Exec(string sql){await using var c=new NpgsqlCommand(sql,admin);await c.ExecuteNonQueryAsync();}
async Task<long> Count(string table){await using var c=new NpgsqlCommand("SELECT count(*) FROM trail_server."+table,admin);return (long)(await c.ExecuteScalarAsync())!;}
void Check(bool condition,string name){if(!condition)throw new Exception(name);Console.WriteLine("PASS: "+name);}
// Refuse to reuse a nonempty schema: test setup must never overwrite existing records.
await using(var guard=new NpgsqlCommand("SELECT count(*) FROM pg_namespace WHERE nspname='trail_server'",admin))Check((long)(await guard.ExecuteScalarAsync())! ==0,"fresh isolated schema");
await Exec("CREATE SCHEMA trail_server; GRANT USAGE ON SCHEMA trail_server TO trail_server_api; CREATE TABLE trail_server.schema_migrations(version integer PRIMARY KEY,migration_name text,source_sha256 text);");
var v2=await File.ReadAllTextAsync(Path.Combine(root,"deploy/app/migrations/V002__operator_notes.sql"));
await Exec(v2.Replace("__MIGRATION_CHECKSUM__",new string('a',64)));
await Exec("INSERT INTO trail_server.operator_notes(note_id,idempotency_key,category,summary) VALUES('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002','general','preserve-sentinel');");
var v3=await File.ReadAllBytesAsync(Path.Combine(root,"deploy/app/migrations/V003__managed_records.sql"));
await using(var tx=await admin.BeginTransactionAsync()){await using var c=new NpgsqlCommand(System.Text.Encoding.UTF8.GetString(v3).TrimStart('\uFEFF').Replace("__MIGRATION_CHECKSUM__",Convert.ToHexString(SHA256.HashData(v3)).ToLowerInvariant()),admin,tx);await c.ExecuteNonQueryAsync();await tx.CommitAsync();}
var v4=await File.ReadAllBytesAsync(Path.Combine(root,"deploy/app/migrations/V004__record_lifecycle.sql"));
await using(var tx=await admin.BeginTransactionAsync()){await using var c=new NpgsqlCommand(System.Text.Encoding.UTF8.GetString(v4).TrimStart('\uFEFF').Replace("__MIGRATION_CHECKSUM__",Convert.ToHexString(SHA256.HashData(v4)).ToLowerInvariant()),admin,tx);await c.ExecuteNonQueryAsync();await tx.CommitAsync();}
Check(await Count("operator_notes")==1,"schema2 note survives migration");
await using(var c=new NpgsqlCommand("SELECT summary FROM trail_server.operator_notes",admin))Check((string)(await c.ExecuteScalarAsync())! =="preserve-sentinel","existing note content unchanged");
var actor=Guid.NewGuid();var viewer=Guid.NewGuid();
foreach(var a in new[]{(actor,"admin-test","admin"),(viewer,"viewer-test","viewer")}){await using var c=new NpgsqlCommand("INSERT INTO trail_server.named_accounts(account_id,username,password_hash,role) VALUES($1,$2,$3,$4)",admin);c.Parameters.AddWithValue(a.Item1);c.Parameters.AddWithValue(a.Item2);c.Parameters.AddWithValue(NamedAccounts.HashPassword("test-password-12345"));c.Parameters.AddWithValue(a.Item3);await c.ExecuteNonQueryAsync();}
var temp=Path.GetTempFileName();await File.WriteAllTextAsync(temp,"synthetic-test-password");
var options=new DatabaseOptions{Enabled=true,Host="127.0.0.1",Port=port,Name="records_test",Username="trail_server_api",PasswordFile=temp};
var factory=new DatabaseConnectionFactory(Options.Create(options));
var accounts=new NamedAccounts(factory,Options.Create(new NamedAccountOptions{Enabled=true}));
var login=await accounts.LoginAsync("admin-test","test-password-12345",default);Check(login is not null,"password login persists session");
Check(await accounts.LoginAsync("admin-test","incorrect-password",default) is null,"wrong password rejected");
var principal=await accounts.AuthenticateAsync("Bearer "+login!.Token,default);Check(principal?.Id==actor,"session identifies named account");
var store=new ManagedRecordStore(factory);var key=Guid.NewGuid();
var writes=await Task.WhenAll(Enumerable.Range(0,6).Select(_=>store.CreateAsync(actor,"group",key,"Group",null,null,default)));
Check(writes.Select(x=>x.Id).Distinct().Count()==1&&await Count("managed_groups")==1&&await Count("record_audit")==1,"concurrent retries create one record and audit");
try{await store.CreateAsync(actor,"group",key,"Changed",null,null,default);throw new Exception("conflicting replay accepted");}catch(RecordConflictException){Console.WriteLine("PASS: conflicting retry refused");}
try{await store.CreateAsync(actor,"device",key,"Group",null,null,default);throw new Exception("cross-route retry accepted");}catch(RecordConflictException){Console.WriteLine("PASS: cross-route request-key conflict refused");}
var device=await store.CreateAsync(actor,"device",Guid.NewGuid(),"Device",null,null,default);
await store.CreateAsync(actor,"membership",Guid.NewGuid(),"",writes[0].Id,device.Id,default);
var before=await Count("record_audit");
try{await store.CreateAsync(actor,"membership",Guid.NewGuid(),"",Guid.NewGuid(),device.Id,default);throw new Exception("invalid group accepted");}catch(PostgresException ex)when(ex.SqlState=="23503"){}
Check(await Count("record_audit")==before,"failed membership rolls back audit");
try{await store.CreateAsync(viewer,"group",Guid.NewGuid(),"Forbidden",null,null,default);throw new Exception("viewer write accepted");}catch(RecordAccessException){Console.WriteLine("PASS: store rejects viewer write");}
for(var i=0;i<101;i++)await store.CreateAsync(actor,"group",Guid.NewGuid(),"Page"+i,null,null,default);
Check((await store.ListAsync("group",null,100,100,default)).Length==2,"pagination reaches records beyond100");
await accounts.LogoutAsync("Bearer "+login.Token,default);Check(await accounts.AuthenticateAsync("Bearer "+login.Token,default) is null,"logout revokes persisted session");
var viewerLogin=await accounts.LoginAsync("viewer-test","test-password-12345",default);
// Exercise the actual endpoint group over a loopback-only TLS listener.
using var rsa=RSA.Create(2048);var certRequest=new CertificateRequest("CN=localhost",rsa,HashAlgorithmName.SHA256,RSASignaturePadding.Pkcs1);using var generated=certRequest.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-1),DateTimeOffset.UtcNow.AddHours(1));using var cert=X509CertificateLoader.LoadPkcs12(generated.Export(X509ContentType.Pfx),null);
var builder=WebApplication.CreateBuilder();builder.Logging.ClearProviders();builder.WebHost.ConfigureKestrel(o=>o.Listen(IPAddress.Loopback,0,l=>l.UseHttps(cert)));
builder.Services.AddManagedRecords(builder.Configuration);builder.Services.Configure<NamedAccountOptions>(o=>{});
builder.Services.AddSingleton(factory);builder.Services.AddSingleton(accounts);builder.Services.AddSingleton(store);
await using var app=builder.Build();app.UseStaticFiles(new StaticFileOptions{FileProvider=new Microsoft.Extensions.FileProviders.PhysicalFileProvider(Path.Combine(root,"server/TrailServer.Api/wwwroot"))});app.MapManagedRecords();await app.StartAsync();
using var handler=new HttpClientHandler{ServerCertificateCustomValidationCallback=(_,actual,_,_)=>actual?.Thumbprint==cert.Thumbprint};using var client=new HttpClient(handler){BaseAddress=new Uri(app.Urls.Single())};
client.DefaultRequestHeaders.Authorization=new("Bearer",viewerLogin!.Token);
Check((await client.GetAsync("/api/records/v1/groups")).StatusCode==HttpStatusCode.OK,"viewer reads records via API");
Check((await client.GetAsync("/api/records/v1/audit/")).StatusCode==HttpStatusCode.Forbidden,"trailing slash cannot bypass audit policy");
Check((await client.PostAsJsonAsync("/api/records/v1/groups",new {idempotencyKey=Guid.NewGuid(),name="bad",authorityConfirmed=true})).StatusCode==HttpStatusCode.Forbidden,"viewer API write refused");
client.DefaultRequestHeaders.Authorization=new("Bearer",new string('a',64));Check((await client.GetAsync("/api/records/v1/groups")).StatusCode==HttpStatusCode.Unauthorized,"legacy token cannot access records");
await Exec("UPDATE trail_server.named_accounts SET disabled=true WHERE username='viewer-test'");Check(await accounts.AuthenticateAsync("Bearer "+viewerLogin.Token,default) is null,"disabled account session rejected");
var adminLogin=await accounts.LoginAsync("admin-test","test-password-12345",default);
client.DefaultRequestHeaders.Authorization=new("Bearer",adminLogin!.Token);
Check((await client.PostAsJsonAsync("/api/records/v1/devices",new {idempotencyKey=Guid.NewGuid(),name="Device",authorityConfirmed=false})).StatusCode==HttpStatusCode.BadRequest,"missing authority confirmation rejected");
await Exec("UPDATE trail_server.named_sessions SET expires_at_utc=clock_timestamp()-interval '1 second'");
Check(await accounts.AuthenticateAsync("Bearer "+adminLogin.Token,default) is null,"expired session rejected");
var lifecycle=new RecordLifecycle(factory);
var legacyDeviceKey=Guid.NewGuid();
var legacyDevice=await store.CreateAsync(actor,"device",legacyDeviceKey,"Legacy",null,null,default);
var legacyMembershipKey=Guid.NewGuid();
await store.CreateAsync(actor,"membership",legacyMembershipKey,"",writes[0].Id,legacyDevice.Id,default);
await Exec("UPDATE trail_server.record_requests SET resource_kind=NULL,resource_group=NULL");
var deleteKey=Guid.NewGuid();var deleted=await lifecycle.DeleteAsync(actor,"group",writes[0].Id,deleteKey,default);
Check(!deleted.Replayed&&(await lifecycle.DeleteAsync(actor,"group",writes[0].Id,deleteKey,default)).Replayed,"delete retries remain idempotent");
Check((await store.CreateAsync(actor,"device",legacyDeviceKey,"Legacy",null,null,default)).Replayed,"legacy surviving device retry remains valid");
try{await store.CreateAsync(actor,"membership",legacyMembershipKey,"",writes[0].Id,legacyDevice.Id,default);throw new Exception("deleted legacy membership replayed");}catch(RecordGoneException){Console.WriteLine("PASS: deleted legacy membership retry refused");}
Check(await Count("device_memberships")==0,"group deletion removes memberships transactionally");
try{await store.CreateAsync(actor,"group",key,"Group",null,null,default);throw new Exception("deleted record resurrected");}catch(RecordGoneException){Console.WriteLine("PASS: old create retry cannot resurrect deleted record");}
Check(await Count("record_audit")>0,"deletion preserves audit history");
await Exec("UPDATE trail_server.record_deletions SET deleted_at_utc=clock_timestamp()-interval '365 days'+interval '1 minute'");
Check(await lifecycle.PurgeAsync(default)==0,"audit retained before365-day boundary");
await Exec("UPDATE trail_server.record_deletions SET deleted_at_utc=clock_timestamp()-interval '365 days'-interval '1 minute'");
Check(await lifecycle.PurgeAsync(default)>0&&await Count("record_audit")>0,"expired deleted-record audit removed while active audit survives");
var fresh=await accounts.LoginAsync("admin-test","test-password-12345",default);client.DefaultRequestHeaders.Authorization=new("Bearer",fresh!.Token);
var export=await client.GetAsync("/api/records/v1/export?kind=device&limit=1&offset=0");
var exported=await export.Content.ReadAsStringAsync();Check(export.StatusCode==HttpStatusCode.OK&&!exported.Contains("password")&&!exported.Contains("token")&&!exported.Contains("payloadHash"),"bounded export excludes credentials and request ledger");
await Exec("UPDATE trail_server.named_accounts SET disabled=false WHERE username='viewer-test'");
var freshViewer=await accounts.LoginAsync("viewer-test","test-password-12345",default);client.DefaultRequestHeaders.Authorization=new("Bearer",freshViewer!.Token);
Check((await client.GetAsync("/api/records/v1/export?kind=device")).StatusCode==HttpStatusCode.Forbidden,"viewer export denied");
using(var deletion=new HttpRequestMessage(HttpMethod.Delete,"/api/records/v1/devices/"+device.Id){Content=JsonContent.Create(new{idempotencyKey=Guid.NewGuid(),confirmed=true})})Check((await client.SendAsync(deletion)).StatusCode==HttpStatusCode.Forbidden,"viewer deletion denied");
Check((await client.PostAsJsonAsync("/api/records/v1/retention/run",new{confirmed=true})).StatusCode==HttpStatusCode.Forbidden,"viewer retention denied");
if(Environment.GetEnvironmentVariable("TS_UI_HOLD")=="1"){
 var folder=Path.Combine(root,"work/records-ui");Directory.CreateDirectory(folder);
 await File.WriteAllTextAsync(Path.Combine(folder,"url.txt"),app.Urls.Single());
 Console.WriteLine("UI_TEST_HOST_READY");
 for(var i=0;i<600&&!File.Exists(Path.Combine(folder,"release"));i++)await Task.Delay(500);
}
await app.StopAsync();File.Delete(temp);Console.WriteLine("MANAGED_RECORDS_DATABASE_INTEGRATION=PASS");
