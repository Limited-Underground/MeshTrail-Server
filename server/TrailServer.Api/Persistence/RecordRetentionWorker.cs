using Microsoft.Extensions.Options;
using TrailServer.Api.Configuration;
namespace TrailServer.Api.Persistence;
public sealed class RecordRetentionWorker(RecordLifecycle lifecycle,IOptions<NamedAccountOptions> options,ILogger<RecordRetentionWorker> logger):BackgroundService
{
 protected override async Task ExecuteAsync(CancellationToken ct){if(!options.Value.Enabled)return;
  using var timer=new PeriodicTimer(TimeSpan.FromHours(1));
  do{try{await lifecycle.PurgeAsync(ct);}catch(OperationCanceledException)when(ct.IsCancellationRequested){return;}catch{logger.LogWarning("Managed-record audit retention unavailable; retry at next maintenance interval.");}}
  while(await timer.WaitForNextTickAsync(ct));
 }
}
