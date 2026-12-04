[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][uri]$PublicUrl,
    [string]$StateDirectory = "$env:ProgramData\Inkwell",
    [ValidateSet('open', 'invite', 'closed')][string]$Registration = 'open',
    [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Run this installer from PowerShell as Administrator.' }
if ($PublicUrl.Scheme -ne 'https' -or $PublicUrl.AbsolutePath -ne '/' -or $PublicUrl.Query -or $PublicUrl.Fragment) {
    throw 'PublicUrl must be an HTTPS origin, for example https://computer.example.ts.net.'
}
$appDirectory = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$node = (Get-Command node.exe -ErrorAction Stop).Source
$major = [int]((& $node --version).TrimStart('v').Split('.')[0])
if ($major -lt 24) { throw 'Install Node.js 24 or later before continuing.' }
if (-not $SkipBuild) {
    # better-sqlite3 ships Windows binaries. Avoid npm's implicit node-gyp build,
    # then run esbuild's binary installer explicitly before building the app.
    foreach ($command in @('npm.cmd ci --ignore-scripts', 'node.exe node_modules\esbuild\install.js', 'npm.cmd run build')) {
        # npm warnings on stderr must not become terminating PowerShell 5 errors.
        $build = Start-Process -FilePath $env:ComSpec -ArgumentList "/d /c $command" `
            -WorkingDirectory $appDirectory -NoNewWindow -Wait -PassThru
        if ($build.ExitCode -ne 0) { throw "$command failed with exit code $($build.ExitCode)." }
    }
}
foreach ($file in @('apps\server\dist\index.js', 'apps\web\dist\index.html')) {
    if (-not (Test-Path (Join-Path $appDirectory $file))) { throw "Missing build: $file" }
}

$directories = @('data', 'backups', 'database-backups', 'logs')
New-Item -ItemType Directory -Path $StateDirectory -Force | Out-Null
& icacls.exe $StateDirectory /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-19:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not protect the Inkwell data directory.' }
& icacls.exe $appDirectory /grant:r '*S-1-5-19:(OI)(CI)RX' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not grant the service account access to Inkwell.' }
foreach ($directory in $directories) {
    New-Item -ItemType Directory -Path (Join-Path $StateDirectory $directory) -Force | Out-Null
}
$configPath = Join-Path $StateDirectory 'host.json'
$config = [ordered]@{
    AppDirectory = $appDirectory
    NodeExecutable = $node
    DataDirectory = Join-Path $StateDirectory 'data'
    BackupDirectory = Join-Path $StateDirectory 'backups'
    DatabaseBackupDirectory = Join-Path $StateDirectory 'database-backups'
    LogDirectory = Join-Path $StateDirectory 'logs'
    Port = 8787
    PublicUrl = $PublicUrl.GetLeftPart([System.UriPartial]::Authority)
    Registration = $Registration
}
if (Test-Path -LiteralPath $configPath) {
    $existing = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
    foreach ($key in @('DataDirectory', 'BackupDirectory', 'DatabaseBackupDirectory', 'LogDirectory', 'Port')) {
        if ($existing.$key) { $config[$key] = $existing.$key }
    }
}
[IO.File]::WriteAllText($configPath, ($config | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))

$runner = Join-Path $PSScriptRoot 'Start-Inkwell.ps1'
$arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$runner`" -ConfigPath `"$configPath`""
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments -WorkingDirectory $appDirectory
$principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-19' -LogonType ServiceAccount -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew `
    -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'Inkwell Server' -Action $action -Trigger (New-ScheduledTaskTrigger -AtStartup) `
    -Principal $principal -Settings $settings -Description 'Self-hosted Inkwell screenwriting server' -Force | Out-Null
$backupAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "$arguments -BackupOnly" -WorkingDirectory $appDirectory
Register-ScheduledTask -TaskName 'Inkwell Database Backup' -Action $backupAction `
    -Trigger (New-ScheduledTaskTrigger -Daily -At '03:00') -Principal $principal -Settings $settings `
    -Description 'Consistent SQLite backup of Inkwell accounts, scripts and history' -Force | Out-Null
Start-ScheduledTask -TaskName 'Inkwell Server'
$ready = $false
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    try {
        $health = Invoke-RestMethod -Uri "http://127.0.0.1:$($config.Port)/api/health" -TimeoutSec 2
        if ($health.ok) { $ready = $true; break }
    } catch { Start-Sleep -Seconds 1 }
}
if (-not $ready) { throw "Server did not become ready. Read logs in $($config.LogDirectory)." }
Write-Output "Inkwell is running privately on http://127.0.0.1:$($config.Port)."
Write-Output 'Create the first administrator before enabling public access.'
Write-Output "Configuration and data: $StateDirectory"
