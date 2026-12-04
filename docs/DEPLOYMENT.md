# Public deployment on Oracle Cloud

This deployment runs the existing Node server and SQLite database on one Linux VM.
Caddy handles HTTPS and proxies HTTP requests, collaboration WebSockets and notifications
to the same server. Docker volumes retain scripts, accounts, backups and certificates
across container replacements.

## Create the server

1. Create an account at [Oracle Cloud](https://signup.cloud.oracle.com/).
   Choose your home region carefully. Always Free compute must run in that region.
2. In Compute > Instances, create an Ubuntu 24.04 instance named `inkwell`.
   Select an Always Free eligible `VM.Standard.A1.Flex` shape with 1 OCPU,
   6 GB RAM and a 50 GB boot volume. Save the SSH key locally. Keep the private
   key out of the repository and chat.
3. Use a public subnet with an internet gateway and assign a public IP address.
   Allow inbound TCP 80 and 443 in the subnet security list or an attached network
   security group. Restrict TCP 22 to the IP address you use for administration.
   Port 8787 stays bound to the server's loopback interface.
4. Point a hostname you control to the public IP with a DNS A record. A free DNS
   hostname also works. Add an AAAA record only if IPv6 routing works on the server.
5. Connect as `ubuntu` and install Docker Engine with its Compose plugin using
   [Docker's Ubuntu instructions](https://docs.docker.com/engine/install/ubuntu/).
   Ensure Docker starts at boot. Check any guest firewall rules as well as Oracle's
   network rules when allowing HTTP and HTTPS.

Oracle currently lists 2 OCPUs, 12 GB RAM and 200 GB of combined boot/block storage
in its Always Free allowance. The configuration above leaves room within that allowance
if your account has no other resources consuming it. Use the console's Always Free
eligibility indication and cost estimate before creating resources. Free capacity can
be unavailable, and Oracle may reclaim idle free VMs. Keep backups outside the VM.
See [Oracle's current limits and conditions](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm).

## Upload Inkwell

From the project directory on your computer, replace the key path and server IP:

```bash
ssh -i /path/to/inkwell.key ubuntu@SERVER_IP 'mkdir -p ~/inkwell'
rsync -az -e 'ssh -i /path/to/inkwell.key' \
  --exclude='.git' --exclude='node_modules' --exclude='dist' \
  --exclude='/data/' --exclude='/judging/' --exclude='/test-results/' \
  --exclude='/playwright-report/' --exclude='/scripts/tmp/' \
  --include='.env.production.example' --exclude='.env*' \
  ./ ubuntu@SERVER_IP:inkwell/
```

On the server:

```bash
cd ~/inkwell
cp .env.production.example .env.production
chmod 600 .env.production
nano .env.production
```

Set `INKWELL_DOMAIN` to your hostname without a scheme or path, and `ACME_EMAIL`
to your email. `REGISTRATION=open` allows anyone to create an account. Use `invite`
for invited testers or `closed` for accounts created by an administrator.

The commands below assume your SSH user can run Docker. If it cannot, use `sudo sh`
in place of `sh` when invoking `scripts/production.sh`. For the bootstrap command
that overrides the cookie setting, use `sudo env SECURE_COOKIES=0 sh
scripts/production.sh up -d --build inkwell` so sudo preserves that setting.

## Create the administrator before publishing

Start only Inkwell, with ordinary HTTP cookies for the private setup session:

```bash
SECURE_COOKIES=0 sh scripts/production.sh up -d --build inkwell
sh scripts/production.sh ps
```

Caddy is behind the `public` profile, so this does not publish the website.
In another terminal on your computer, open a private SSH tunnel:

```bash
ssh -i /path/to/inkwell.key -N -L 18787:127.0.0.1:8787 ubuntu@SERVER_IP
```

Open `http://localhost:18787` in your browser. Complete first-run setup with your
own administrator email and password. Choose open registration if everyone should
be able to try Inkwell. The first-run choice is saved in SQLite and takes precedence
over the environment default. Later changes belong in Settings > Server.

Close the SSH tunnel after setup. On the server, confirm `.env.production` still has
`SECURE_COOKIES=1`, then start the public deployment:

```bash
sh scripts/production.sh --profile public up -d
sh scripts/production.sh --profile public ps
sh scripts/production.sh logs --tail=50 caddy
```

The changed cookie setting recreates the app container. Caddy waits for its health
check, obtains a certificate and redirects HTTP to HTTPS. DNS must already point to
the server, and TCP 80 and 443 must be reachable. Caddy renews its certificates
automatically. See [Caddy's HTTPS requirements](https://caddyserver.com/docs/automatic-https).

## Check public access

Open `https://YOUR_HOSTNAME` from another internet connection and check:

- `/api/health` returns `{"ok":true,...}` and `/api/setup` reports `needsSetup: false`.
- Sign in as the administrator. Create a separate tester account or invite someone.
- Create a project and write a few lines. Reload and confirm the script remains.
- Open the project in two accounts and confirm live edits and presence work.
- Export a PDF and open it.
- Restart the app with `sh scripts/production.sh restart inkwell`, then check that
  accounts and scripts remain and collaborators reconnect.

Translation and video need their optional services configured in Settings > Server.
Browser ReadAloud works without a companion service.

## Updates and backups

Upload new source with the same rsync command, then rebuild on the server:

```bash
sh scripts/production.sh --profile public up -d --build
```

The application makes scheduled project archives under `/data/backups`. Configure
an external backup destination in Settings > Server to keep a copy outside the VM.
For a complete copy of the data volume, including accounts and the SQLite database,
briefly stop the app before making an archive:

```bash
sh scripts/production.sh stop inkwell
sh scripts/production.sh run --rm --no-deps -T --entrypoint tar \
  inkwell czf - -C /data . > inkwell-data.tar.gz
sh scripts/production.sh --profile public up -d
```

Download the archive to another machine. To restore on a fresh deployment with an
empty data volume, upload the archive and run this before starting the app:

```bash
sh scripts/production.sh build inkwell
sh scripts/production.sh run --rm --no-deps -T --entrypoint tar \
  inkwell xzf - -C /data < inkwell-data.tar.gz
sh scripts/production.sh --profile public up -d
```

`sh scripts/production.sh --profile public down` stops and removes containers while
retaining volumes. Do not add `-v` unless you intend to delete the stored data and
certificates. This setup uses one app instance; run one writer against its SQLite
volume.

## Verification record

Checked locally on November 7, 2026:

- All 375 unit and golden-file tests passed, and `npm run build` passed.
- The production Dockerfile built and ran on amd64 using Podman with Docker image
  format. The container health check passed.
- Container checks covered first-run setup, Fountain import, PDF export with bundled
  fonts, anonymous access rejection, two-client WebSocket sync, and data persistence
  after a restart.
- The Compose configuration and Caddy configuration validated. A browser test through
  Caddy covered HTTPS signup, a Secure/HttpOnly session cookie, project creation,
  writing, WebSocket sync and PDF export. That test used a local certificate.

An Oracle deployment still needs verification on the actual VM, including its CPU
architecture, public DNS, firewall rules and publicly trusted certificate.
