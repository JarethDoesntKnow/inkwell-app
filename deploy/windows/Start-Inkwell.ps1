[CmdletBinding()]
param(
    [string]$ConfigPath = "$env:ProgramData\Inkwell\host.json",
    [switch]$BackupOnly
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$config = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
$env:NODE_ENV = 'production'
$env:HOST = '127.0.0.1'
$env:PORT = [string]$config.Port
$env:DATA_DIR = $config.DataDirectory
$env:PUBLIC_URL = $config.PublicUrl
$env:SECURE_COOKIES = '1'
$env:REGISTRATION = $config.Registration
$env:BACKUP_ENABLED = '1'
$env:BACKUP_DIR = $config.BackupDirectory
$env:BACKUP_INTERVAL_HOURS = '24'
$env:BACKUP_KEEP = '14'
$env:DB_BACKUP_DIR = $config.DatabaseBackupDirectory

$name = if ($BackupOnly) { 'backup' } else { 'server' }
$entry = if ($BackupOnly) { 'scripts\backup-database.mjs' } else { 'apps\server\dist\index.js' }
$entryPath = Join-Path $config.AppDirectory $entry
$log = Join-Path $config.LogDirectory "$name.log"
$errorLog = Join-Path $config.LogDirectory "$name-error.log"
foreach ($file in @($log, $errorLog)) {
    if (Test-Path -LiteralPath $file) {
        Move-Item -LiteralPath $file -Destination "$file.$(Get-Date -Format 'yyyyMMdd-HHmmss-fff')"
    }
}
Get-ChildItem -LiteralPath $config.LogDirectory -File -Filter "$name*.log.*" |
    Sort-Object LastWriteTime -Descending | Select-Object -Skip 20 | Remove-Item

$process = Start-Process -FilePath $config.NodeExecutable -ArgumentList "`"$entryPath`"" `
    -WorkingDirectory $config.AppDirectory -RedirectStandardOutput $log `
    -RedirectStandardError $errorLog -PassThru
$null = $process.Handle
$process.WaitForExit()
exit $process.ExitCode
