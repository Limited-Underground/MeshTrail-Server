using Npgsql;
using TrailServer.Api.Security;
// Offline operator tool. Run only against an explicitly authorized database.
// Connection string is read from a private file, never command-line text or logs.
if(args.Length!=3||args[0] is not ("create" or "disable" or "reset")||NamedAccounts.NormalizeUsername(args[1]) is not string username||args[2] is not ("admin" or "viewer")){
 Console.Error.WriteLine("Usage: AccountTool create|disable|reset username admin|viewer; TRAIL_ACCOUNT_CONNECTION_FILE must name a private connection file.");return 2;
}
try{
 var file=Environment.GetEnvironmentVariable("TRAIL_ACCOUNT_CONNECTION_FILE");
 if(string.IsNullOrWhiteSpace(file)||!Path.IsPathFullyQualified(file))throw new InvalidOperationException();
 string? hash=null;
 if(args[0]!="disable"){
  if(Console.IsInputRedirected)throw new InvalidOperationException();
  Console.Write("New password (12-128 characters): ");
  var chars=new List<char>();
  while(true){var key=Console.ReadKey(true);if(key.Key==ConsoleKey.Enter)break;if(key.Key==ConsoleKey.Backspace){if(chars.Count>0)chars.RemoveAt(chars.Count-1);}else if(!char.IsControl(key.KeyChar)&&chars.Count<129)chars.Add(key.KeyChar);}
  Console.WriteLine();hash=NamedAccounts.HashPassword(new string(chars.ToArray()));chars.Clear();
 }
 await using var c=new NpgsqlConnection((await File.ReadAllTextAsync(file)).Trim());await c.OpenAsync();
 await using var tx=await c.BeginTransactionAsync();
 await using var cmd=new NpgsqlCommand(args[0]=="create"?"INSERT INTO trail_server.named_accounts(account_id,username,password_hash,role) VALUES($1,$2,$3,$4) RETURNING account_id":args[0]=="disable"?"UPDATE trail_server.named_accounts SET disabled=true WHERE username=$1 AND role=$2 RETURNING account_id":"UPDATE trail_server.named_accounts SET password_hash=$3 WHERE username=$1 AND role=$2 AND NOT disabled RETURNING account_id",c,tx);
 if(args[0]=="create"){cmd.Parameters.AddWithValue(Guid.NewGuid());cmd.Parameters.AddWithValue(username);cmd.Parameters.AddWithValue(hash!);cmd.Parameters.AddWithValue(args[2]);}
 else{cmd.Parameters.AddWithValue(username);cmd.Parameters.AddWithValue(args[2]);if(args[0]=="reset")cmd.Parameters.AddWithValue(hash!);}
 var id=await cmd.ExecuteScalarAsync();if(id is not Guid accountId)throw new InvalidOperationException();
 await using var revoke=new NpgsqlCommand("DELETE FROM trail_server.named_sessions WHERE account_id=$1",c,tx);revoke.Parameters.AddWithValue(accountId);await revoke.ExecuteNonQueryAsync();
 await tx.CommitAsync();Console.WriteLine("Account operation committed; sessions revoked. No credential displayed.");return 0;
}catch{Console.Error.WriteLine("Account operation failed; no partial account change committed. Verify private configuration and input.");return 1;}
