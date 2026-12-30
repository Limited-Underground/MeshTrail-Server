#Requires -Version 7
<#
.SYNOPSIS
Builds a host update package for one Trail-Server commit.

.DESCRIPTION
Writes <OutputRoot>\host-update-<commit>\ with:
  COMMIT                          12-character commit id
  trail-server-<commit>.tar.gz    git archive of that commit, Unix line endings
  update-release.sh               the on-host updater from that commit
  SHA256SUMS                      checks for the three files above
  run-update.ps1                  copies the folder to the host and runs the updater

Building, copying and running are separate steps on purpose: running
run-update.ps1 changes the host.

.EXAMPLE
pwsh tools\New-HostUpdatePackage.ps1 -Commit origin/main -OutputRoot <build folder> -HostAddress <host LAN address> -HostUser <host administrator>
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)] [string] $Commit,
  [Parameter(Mandatory)] [string] $OutputRoot,
  [Parameter(Mandatory)] [ValidatePattern('^[0-9A-Za-z.:-]+$')] [string] $HostAddress,
  [Parameter(Mandatory)] [ValidatePattern('^[a-z_][a-z0-9_-]*$')] [string] $HostUser
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$full = (git -C $repo rev-parse --verify "$Commit^{commit}").Trim()
if ($LASTEXITCODE -ne 0 -or $full -notmatch '^[0-9a-f]{40}$') { throw "Unknown commit: $Commit" }
$short = $full.Substring(0, 12)
$out = Join-Path $OutputRoot "host-update-$short"
if (Test-Path -LiteralPath $out) { throw "Package folder already exists: $out" }
New-Item -ItemType Directory -Path $out | Out-Null

# core.autocrlf=true on Windows would turn every text file into CRLF and break
# the byte-for-byte Caddyfile check on the host.
$archive = Join-Path $out "trail-server-$short.tar.gz"
git -C $repo -c core.autocrlf=false -c core.eol=lf archive --format=tar.gz --output=$archive $full
if ($LASTEXITCODE -ne 0) { throw 'git archive failed' }

$updater = Join-Path $out 'update-release.sh'
$lines = git -C $repo show "${full}:deploy/host/update-release.sh"
if ($LASTEXITCODE -ne 0) { throw 'deploy/host/update-release.sh is missing at that commit' }
$text = ($lines -join "`n") + "`n"
[System.IO.File]::WriteAllText($updater, $text, [System.Text.UTF8Encoding]::new($false))
[System.IO.File]::WriteAllText((Join-Path $out 'COMMIT'), "$short`n", [System.Text.UTF8Encoding]::new($false))

$sums = foreach ($name in @("trail-server-$short.tar.gz", 'update-release.sh', 'COMMIT')) {
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $out $name)).Hash.ToLowerInvariant()
  "$hash  $name"
}
[System.IO.File]::WriteAllText((Join-Path $out 'SHA256SUMS'), (($sums -join "`n") + "`n"), [System.Text.UTF8Encoding]::new($false))

$remote = "/tmp/host-update-$short"
$target = "$HostUser@$HostAddress"
$run = @"
# Changes the host: installs the update and restarts it.
`$ErrorActionPreference = 'Stop'
`$here = `$PSScriptRoot
`$log = Join-Path `$here 'update-output.log'
Write-Host 'Step 1 of 2: copy the package. Type the $HostUser password when asked.'
ssh $target 'rm -rf $remote && mkdir -p $remote'
scp (Join-Path `$here 'COMMIT') (Join-Path `$here 'SHA256SUMS') (Join-Path `$here 'update-release.sh') (Join-Path `$here 'trail-server-$short.tar.gz') '${target}:$remote/'
Write-Host 'Step 2 of 2: back up, install, verify and reboot. Type the password again, and once more if sudo asks.'
ssh -t $target 'sudo bash $remote/update-release.sh' 2>&1 | Tee-Object -FilePath `$log
Write-Host "Finished. Output saved to `$log"
"@
[System.IO.File]::WriteAllText((Join-Path $out 'run-update.ps1'), $run, [System.Text.UTF8Encoding]::new($true))

if ((Get-Content -LiteralPath $updater -Raw).Contains("`r")) { throw 'update-release.sh has Windows line endings' }
Write-Output "PACKAGE=$out"
Write-Output "COMMIT=$short"
# The number people see, from the one place that holds it.
$held = git -C $repo show "${full}:server/TrailServer.Api/wwwroot/version.json" 2>$null | Out-String
Write-Output "VERSION=$($held -match '"version": "([0-9.]+)", "status": "([a-z]+)"' ? "$($Matches[1]) $($Matches[2])" : 'none, from before version numbers')"
Write-Output "RUN (changes the host): & '$(Join-Path $out 'run-update.ps1')'"
