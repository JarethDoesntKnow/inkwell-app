# Hosting Inkwell on Windows

Inkwell runs on an existing Windows computer using Node.js and local SQLite storage.
No paid hosting, subscription, domain or Docker installation is required. Public access
can use Tailscale Funnel, which provides an HTTPS address for a service on the computer.
The application and database stay on the Windows computer.

## Install the application

1. Install Node.js 24 or later. Extract the Inkwell source into `C:\path\to\inkwell-source`.
2. Install and sign in to Tailscale if you want a public internet link. Its free
   Personal plan is for non-commercial use. Funnel is available on all plans.
3. In PowerShell as Administrator, run the installer with the computer's Tailscale
   DNS name, which is shown by `tailscale status --json` under `Self.DNSName`:

```powershell
Set-Location C:\path\to\inkwell-source
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deploy\windows\Install-Inkwell.ps1 -PublicUrl https://inkwell.example.com
```

The installer downloads dependencies, builds Inkwell and creates two scheduled tasks:

- `Inkwell Server` starts at boot as Local Service and restarts after a failure.
- `Inkwell Database Backup` makes a consistent SQLite backup daily at 3 AM. It also
  runs after a missed start. The last 14 database backups are retained.

The server listens only on `127.0.0.1:8787`. The configuration, database, backups and
logs are under `C:\ProgramData\Inkwell`, accessible to administrators, Local System
and the Local Service account that runs Inkwell.
These files are separate from the application folder, so an application update can
preserve accounts and writing. The application also creates daily project archives
in its configured backup directory.

## Create the first administrator

Create your administrator before enabling Funnel. On the Windows computer, open
`http://localhost:8787` and complete first-run setup. Alternatively, forward the port
from another computer over SSH:

```bash
ssh -N -L 18787:127.0.0.1:8787 USER@WINDOWS_COMPUTER
```

Then open `http://localhost:18787`. The default installation enables Secure cookies
for HTTPS; modern browsers allow these on localhost as well. Use your public HTTPS
address for ordinary sign-ins. Choose open registration if everyone should be able
to create an account, or invite-only for selected testers.

## Enable public access

In PowerShell as Administrator:

```powershell
& 'C:\Program Files\Tailscale\tailscale.exe' set --unattended=true
& 'C:\Program Files\Tailscale\tailscale.exe' funnel --bg 8787
```

If prompted, open Tailscale's approval link and enable Funnel for the device. Share
the HTTPS address printed by the command. Visitors only need a browser; they do not
need Tailscale. Background Funnel configuration resumes after a reboot.

Keep the computer powered on and connected. In Windows power settings, disable
automatic sleep while plugged in if necessary. Its monitor can turn off. Test the
link from a phone using mobile data to confirm public access. Tailscale Funnel uses
relay infrastructure, has bandwidth limits, and is currently a beta service.

References: [Funnel](https://tailscale.com/docs/features/tailscale-funnel),
[Personal plan](https://tailscale.com/pricing),
[unattended mode](https://tailscale.com/docs/how-to/run-unattended),
[background Funnel persistence](https://tailscale.com/docs/reference/tailscale-cli/funnel).

## Operate and update

Use PowerShell as Administrator:

```powershell
Get-ScheduledTask -TaskName 'Inkwell*'
Start-ScheduledTask -TaskName 'Inkwell Database Backup'
Get-Content C:\ProgramData\Inkwell\logs\server-error.log -Tail 30
```

The project archives are in `C:\ProgramData\Inkwell\backups`; complete database backups,
including accounts and history, are in `C:\ProgramData\Inkwell\database-backups`.
Copy backups to another drive or computer regularly. A backup on the same disk does
not survive disk failure.

For an update, make a database backup, stop `Inkwell Server` in Task Scheduler, and
confirm the Inkwell Node process has stopped before replacing application files.
Stopping a scheduled task can leave its Node child running. Inspect the exact
application command line from the Inkwell source folder, stop only that process, and wait for it to exit:

```powershell
$inkwellServer = [regex]::Escape((Join-Path (Get-Location) 'apps\server\dist\index.js'))
Get-CimInstance Win32_Process |
    Where-Object { $_.Name -eq "node.exe" -and $_.CommandLine -match $inkwellServer } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Wait-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }
```

After starting the server task, confirm its state is Running and the health
endpoint responds. An orphaned old process can respond to health checks while a
new task fails to start. Keep `C:\ProgramData\Inkwell`. Run the installer again to build
the updated application, update its scheduled tasks and start it. Preserve the
host configuration's public URL.

To restore a database backup, stop the server and confirm the Node process has
exited. Move the current `inkwell.db`, `inkwell.db-wal` and `inkwell.db-shm` files
out of the data folder if present. Copy the chosen backup into the data folder as
`inkwell.db`, then start the server task. Keep a copy of the original files until
you have checked the restored account and scripts.

## Verification record

Verified on Windows 11 Pro with Node 24.15.0 on November 7, 2026:

- Installation and production build using the locked dependencies and bundled native
  Windows binaries, without installing a C++ compiler.
- All 375 unit and golden-file tests passed on Windows.
- Browser administrator sign-in, writing, WebSocket sync, persistence after reload
  and PDF export passed through a private SSH tunnel.
- The server and daily backup tasks run as Local Service. Restarting the application
  task preserved the administrator account and sample project.
- The database backup task completed successfully. Its SQLite snapshot passed an
  integrity check and contained the accounts and projects.
- Backup checks covered a live WAL database, standalone snapshot files, retention
  and preservation of unrelated files in the backup directory.

The computer was not rebooted. After the account owner enabled Funnel, public checks
passed with a trusted HTTPS certificate, Secure/HttpOnly session cookies, administrator
sign-in, new-account signup, invite acceptance, writing, live edits between two browser
contexts, offline edits that synced on reconnect, saved changes after reload, and PDF
export. Anonymous requests for private project data returned 401. Both public IPv4
relay addresses returned a healthy response. Temporary test accounts were removed.
