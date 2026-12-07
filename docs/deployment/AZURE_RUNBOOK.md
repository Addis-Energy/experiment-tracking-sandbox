# Azure Runbook

Operator guide for the move from the lab PC to Azure (issue #196). Design:
`docs/superpowers/specs/2026-11-17-azure-migration-design.md`.

Conventions:
- **[bash]** = Git Bash (az, psql, python scripts). **[PS]** = PowerShell on the lab PC.
- Run bash steps from the repo root. `az login` first.
- Passwords are never typed on a command line and never committed. Use the prompts and
  `\set` preludes shown below.
- Every check has an "Expected:" line. If it doesn't match, stop and use the
  "If this fails" note before going on.

## 0. Setup used by every section

Run this block in **every new Git Bash window**.

```bash
# Git Bash rewrites arguments that look like paths (/subscriptions/...) into
# Windows paths, which breaks az commands that take resource IDs (role
# assignments, provision.sh, R1.9). Turn that off for this window.
export MSYS_NO_PATHCONV=1
# firewall-rule commands use the current CLI form (--server-name = server,
# --name = rule). Azure CLI 2.80 and older only know the old form and the
# scripts stop with "run: az upgrade". Upgrade once per machine.
az postgres flexible-server firewall-rule create -h | grep -q -- --server-name ||
  echo "Azure CLI too old: run az upgrade"
# First time only: create the local file (untracked; the example has the real
# names, fill in only ADMIN_IP, HQ_IP, ALERT_EMAILS). Never overwrites it.
[ -f scripts/azure/azure.env ] || cp scripts/azure/azure.env.example scripts/azure/azure.env
source <(tr -d '\r' < scripts/azure/azure.env)   # strip CRs (Windows editors)
export PGHOST="$PG.postgres.database.azure.com"
export PGSSLMODE=require
export AZ_RG="$DB_RG" AZ_PG_SERVER="$PG" PGUSER="$PG_ADMIN_USER"   # used by R5
az account set --subscription "$SUBSCRIPTION"
# "Secure unique default hostname" is on: the app's address is
# addisenergy-lab-<random>.eastus-01.azurewebsites.net, NOT <APP>.azurewebsites.net.
DEFAULT_HOST="$(az webapp show -g "$APP_RG" -n "$APP" --query defaultHostName -o tsv | tr -d '\r')"
echo "$DEFAULT_HOST"
```

Wherever this runbook says `<default host>`, use that exact value. It is also
the GoDaddy CNAME target and a Firebase authorized domain.

**Windows / Git Bash gotchas (all hit during the 2026-12-01/02 rehearsal):**
- `export MSYS_NO_PATHCONV=1` is in the block above; don't drop it.
- Ctrl+V does not paste in Git Bash (use Shift+Insert or right-click), and a hidden
  `read -rs` can silently store an empty value. For a secret such as the Azure
  `DATABASE_URL`, save it to a temp file in your home folder (not under OneDrive),
  load it, delete the file, then confirm with a masked echo:
  ```bash
  export DATABASE_URL="$(tr -d '\r\n' < ~/azure_url.txt)"; rm ~/azure_url.txt
  echo "$DATABASE_URL" | sed -E 's#://([^:]+):[^@]+@#://\1:****@#'
  ```
  Expected: `postgresql://experiments_app:****@<PG>.postgres.database.azure.com:5432/experiments...`.
- Run `set +H` before any `psql -c "..."` that contains `!`, or bash history
  expansion rewrites the command.
- Redirecting psql output to a file in Git Bash (`psql ... > out.txt`) fails with
  "stdout is not a tty". Use `psql -o out.txt ...` or run it interactively.
- Type SQL quotes straight (`'`). Curly quotes copied from a formatted doc break SQL.
- [PS] `PGSSLMODE=require` (set for Azure) breaks any later **localhost** psql with
  "server does not support SSL". Clear it first: `$env:PGSSLMODE = $null`.
- Never write snapshots, dumps or scratch files into the lab PC deploy folder
  (`...\07_Software\addis_energy_research_prod\experiment-tracking-sandbox`;
  `docs/deployment/PRODUCTION_DEPLOYMENT.md`): `update.ps1` runs `git clean -fd` and
  deletes untracked files. Use `C:\Backups\experiments`.

**Two resource groups.** The app and the database live apart:
- `$APP_RG` (`DataApplication-web`, East US): every `az webapp`, `appservice`,
  `storage` and `monitor` command.
- `$DB_RG` (`DataApplication`, East US 2): every `az postgres` command. R5's
  `AZ_RG` is the DB group.

Both regions are in Virginia: about 1 ms of extra latency between the app and
the database, and a negligible inter-region transfer charge at this data volume.
Accepted (spec §7).

**Prerequisite for R1.** Do the local backup password prerequisite below *first*.
Then: the branch carrying the Azure scripts (including
`migrate_photos_to_blob.py` and `verify_migration.py`) must be on `main` (run
`/deploy`), and the lab PC must have run `update.ps1`, which pip-installs
`requirements.txt` including `azure-storage-blob` and `azure-identity`. This does
not change the lab PC app's behaviour: `PHOTO_STORAGE` defaults to local.

**Prerequisite before merging this branch to `main` or running `update.ps1`: local
backup password.** `backup.ps1` no longer carries a hard-coded password. It reads
`pgpass.conf` and runs `pg_dump -w`, so without an entry the nightly backup fails
(fast, logged as `FAILED`) from the first run after the update. [PS] on the lab PC:
1. Find the backup task's account:
   ```powershell
   (Get-ScheduledTask ExperimentTrackerBackup).Principal.UserId
   ```
2. As that account (log in, or `runas /user:<account> powershell`), add this line to
   `%APPDATA%\postgresql\pgpass.conf` (create the folder and file if missing):
   ```
   localhost:5432:experiments:postgres:<local postgres password>
   ```
3. Still as that account, test the saved password directly. Don't use the lab PC's
   current `backup.ps1` for this: until the update it still sets its own password,
   so it would pass even with a missing or mistyped line.
   ```powershell
   Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
   Remove-Item Env:PGSSLMODE -ErrorAction SilentlyContinue
   & "C:\Program Files\PostgreSQL\18\bin\psql.exe" -w -h localhost -U postgres `
     -d experiments -c "select 1"
   ```
   Expected: a one-row result showing `1`.
   If this fails: "fe_sendauth: no password supplied" means the line is missing or
   in another account's `%APPDATA%`; "password authentication failed" means the
   password in the line is wrong.
4. After the first `update.ps1` run that brings this branch onto the lab PC, check
   the next morning's backup. The backup task runs at 00:00 and the update at 01:00,
   so the first backup on the new script is the night *after* the update:
   ```powershell
   Get-Content C:\Logs\experiment-tracker\backup.log -Tail 5
   ```
   Expected: "Backup complete" and "Public copy complete" with that night's date.
   If it says `FAILED`, fix the `pgpass.conf` line (step 2) the same day.

Keep this line after the switch: R3 (rollback) goes back to the local DB and relies
on it.

Postgres server parameter `log_statement` must stay `none` (the default) whenever
`roles.sql` or `grant_db_access.sh` runs. Otherwise `CREATE ROLE ... PASSWORD` is
logged in plaintext.

**Never** run `database/init_db.py` against Azure: it drops and recreates the public
schema. **No admin session may import the `database` package against Azure**: the
views would be rebuilt owned by the admin and `experiments_app` could no longer
replace them. Data-fix scripts run from the App Service SSH console (R4).

---

## R1 Rehearsal (week of 2026-11-30, no freeze)

Goal: do the whole switch once on a copy of prod, time it, and find surprises while
the lab PC is still the live system. Keep a scratch file for the timing table at the
end of this section.

### R1.0 Provision

**Already built in the portal (2026-11-24/25; spec §7):**
- resource group `DataApplication` (East US 2): server `addisenergy-db` (admin
  `addisadmin`), database `experiments` and its roles
- resource group `DataApplication-web` (East US): web app `addisenergy-lab` on
  plan `ASP-DataApplicationweb-9034`, Application Insights `addisenergy-lab`
- `DefaultResourceGroup-EUS`: a Log Analytics `DefaultWorkspace-...`, created
  automatically by Application Insights. Leave it.

`provision.sh` skips what exists and adds the rest: app config and settings,
firewall rules, storage, monitoring, alerts and the budget. Copy
`azure.env.example` as is for those names. It stops with an error if `azure.env`
still has the old single `RG`/`LOCATION`, or if the app is on a plan other than
`PLAN`. It never creates a plan for an existing app. Server settings fixed at creation
(Burstable B2s, 35-day retention, geo-redundant backup *off*, public access plus
private endpoints) are not changed by the script.

1. [bash] `bash scripts/azure/provision.sh`. It reads `scripts/azure/azure.env`. The
   Postgres admin password comes from `$PG_ADMIN_PASSWORD` or a hidden prompt.
   Afterwards, delete the firewall rule the portal created for the creating
   machine if it duplicates the `admin` or `hq` rule.
2. It prints a placeholder `az webapp config appsettings set` command for
   `DATABASE_URL`, `FIREBASE_PROJECT_ID`, `FIREBASE_PRIVATE_KEY`,
   `FIREBASE_CLIENT_EMAIL`, `FIREBASE_CLIENT_ID` and `FIREBASE_CLIENT_CERT_URL` (the
   names `backend/config/settings.py` reads). Fill in the real values from the
   Firebase service-account JSON and run it yourself (they are not saved anywhere).
   `FIREBASE_PRIVATE_KEY` must be one line with literal `\n` sequences, exactly as
   in the JSON, not real line breaks. `DATABASE_URL` is `experiments_app` on the
   Azure host with `sslmode=require`. The `labpc-backup-heartbeat` alert is created
   disabled; R2 step 6 enables it.
2b. **GitHub OIDC identity for the deploy workflow.** Do this after plan step P2
   (the repo is in the Addis org). [bash], with `<org>/<repo>` the real repo path,
   `gh auth login`ed as a repo admin:
   ```bash
   GH_REPO_PATH=Addis-Energy/experiment-tracking-sandbox   # transferred 2026-11-23
   CLIENT_ID="$(az ad app create --display-name experiment-tracker-deploy \
     --query appId -o tsv | tr -d '\r')"
   SP_ID="$(az ad sp create --id "$CLIENT_ID" --query id -o tsv | tr -d '\r')"
   # Build the subject from what GitHub actually puts in the token; never type
   # it from the repo name. This repo uses GitHub's immutable subject, so the
   # prefix carries owner and repo IDs:
   #   repo:Addis-Energy@<owner-id>/experiment-tracking-sandbox@<repo-id>
   # A name-only subject (repo:Addis-Energy/experiment-tracking-sandbox:...) is
   # rejected at azure/login.
   SUB_API="repos/$GH_REPO_PATH/actions/oidc/customization/sub"
   gh api "$SUB_API"   # shows use_default, use_immutable_subject, sub_claim_prefix
   [ "$(gh api "$SUB_API" --jq .use_default)" = true ] ||
     { echo "custom OIDC claims in use: build the subject from include_claim_keys"; false; }
   GH_SUB="$(gh api "$SUB_API" --jq .sub_claim_prefix | tr -d '\r'):ref:refs/heads/main"
   echo "$GH_SUB"
   az ad app federated-credential create --id "$CLIENT_ID" --parameters "{
     \"name\": \"github-main-ids\",
     \"issuer\": \"https://token.actions.githubusercontent.com\",
     \"subject\": \"$GH_SUB\",
     \"audiences\": [\"api://AzureADTokenExchange\"]}"
   # Contributor on BOTH groups: the app group for the deploy, the DB group for
   # the temporary firewall rule around migrations.
   for g in "$APP_RG" "$DB_RG"; do
     RG_ID="$(az group show -n "$g" --query id -o tsv | tr -d '\r')"
     az role assignment create --role Contributor --scope "$RG_ID" \
       --assignee-object-id "$SP_ID" --assignee-principal-type ServicePrincipal
   done
   ```
   Then the GitHub side. The names must match `.github/workflows/deploy-azure.yml`
   exactly. `gh secret set NAME` prompts for the value (nothing on the command
   line):
   ```bash
   R=(--repo "$GH_REPO_PATH")
   printf '%s' "$CLIENT_ID" | gh secret set AZURE_CLIENT_ID "${R[@]}"
   az account show --query tenantId -o tsv | tr -d '\r\n' |
     gh secret set AZURE_TENANT_ID "${R[@]}"
   az account show --query id -o tsv | tr -d '\r\n' |
     gh secret set AZURE_SUBSCRIPTION_ID "${R[@]}"
   gh secret set AZURE_DATABASE_URL "${R[@]}"     # experiments_app, sslmode=require
   for n in API_KEY AUTH_DOMAIN PROJECT_ID STORAGE_BUCKET MESSAGING_SENDER_ID APP_ID
   do gh secret set "VITE_FIREBASE_$n" "${R[@]}"; done
   gh variable set AZURE_APP_RG --body "$APP_RG" "${R[@]}"
   gh variable set AZURE_DB_RG --body "$DB_RG" "${R[@]}"
   gh variable set AZURE_APP --body "$APP" "${R[@]}"
   gh variable set AZURE_PG_SERVER --body "$PG" "${R[@]}"
   gh secret list "${R[@]}"; gh variable list "${R[@]}"
   ```
   Expected: 10 secrets (`AZURE_CLIENT_ID`, `AZURE_TENANT_ID`,
   `AZURE_SUBSCRIPTION_ID`, `AZURE_DATABASE_URL`, six `VITE_FIREBASE_*`) and 4
   variables (`AZURE_APP_RG`, `AZURE_DB_RG`, `AZURE_APP`, `AZURE_PG_SERVER`).
   Expected from the `echo "$GH_SUB"` line:
   `repo:Addis-Energy@308372251/experiment-tracking-sandbox@1183366203:ref:refs/heads/main`.
   This org emits the immutable-ID subject (owner ID 308372251, repo ID
   1183366203). The live credential with that subject is **`github-main-ids`**,
   added 2026-11-30. A name-only `github-main` credential, if one exists, is never
   matched and can be deleted.

   If this fails:
   - **`AADSTS700213: No matching federated identity record found`** at
     `azure/login`: the credential's subject differs from the token's. The error
     prints the token's subject; compare it with
     `az ad app federated-credential list --id "$CLIENT_ID" --query "[].{name:name,subject:subject}"`
     and add a credential with exactly that subject.
   - **`the following arguments are required: --server-name/-s`** on the firewall
     step: the workflow is using the old CLI argument form (`--name <server>
     --rule-name <rule>`). The current form is `--server-name <server> --name <rule>`.
   - An authorization error on the firewall step means the Contributor assignment
     on the DB group is missing. Role assignments can take a few minutes to apply.
3. Check the firewall:
   ```bash
   az postgres flexible-server firewall-rule list -g "$DB_RG" --server-name "$PG" -o table
   ```
   Expected: `app-outbound-*` rules (one per App Service outbound IP), the admin IP and
   the HQ IP. No `0.0.0.0` / "Allow Azure services" rule.
   If this fails: if there are no `app-outbound-*` rules, the
   `az webapp show --query possibleOutboundIpAddresses` call failed inside the loop
   and the app cannot reach the DB. Fix the az error, rerun `provision.sh`.
4. Confirm the containers exist (`sample-photos`, `heartbeat`) and that the web app
   identity and your login have Storage Blob Data Contributor on the storage account
   (the script does this; role assignments take a few minutes to apply).
5. Confirm server parameters: `timezone` = `America/New_York`, `log_statement` =
   `none`, backup retention 35 days, geo-redundant backup off.
   ```bash
   az postgres flexible-server parameter show -g "$DB_RG" -s "$PG" -n timezone -o table
   az postgres flexible-server show -g "$DB_RG" -n "$PG" \
     --query "{ver:version,ret:backup.backupRetentionDays,geo:backup.geoRedundantBackup}"
   ```
   Expected: `America/New_York`; version `18`, retention `35`, geo `Disabled`
   (Mat's choice; the lab PC dump to SharePoint is the off-Azure copy).
6. First deploy: GitHub, Actions, "Deploy to Azure", Run workflow. Expected: the log
   shows migrations running and Oryx running `pip install`. Repo secrets
   `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_DATABASE_URL`
   and the six `VITE_FIREBASE_*` must be set, plus repo variables `AZURE_APP_RG`,
   `AZURE_DB_RG`, `AZURE_APP`, `AZURE_PG_SERVER` (step 2b).
   If this fails: the federated credential subject must equal the token's
   subject exactly, which here is the immutable form
   `repo:Addis-Energy@<owner-id>/experiment-tracking-sandbox@<repo-id>:ref:refs/heads/main`
   (step 2b reads it from GitHub). The very first deploy needs the restore below
   first, so a migration failure here before step R1.3 is expected; rerun after the
   restore. In particular, view-creation errors such as "relation experiments does
   not exist" are expected on an empty database. "permission denied for schema
   public" is not: it means the schema-ownership step in R1.2 was skipped (Azure
   creates `public` owned by `azure_pg_admin`); run it, then redeploy.

### R1.1 Dump the lab PC

[PS] on the lab PC, PG 18 tools:

```powershell
$t = Get-Date -Format yyyyMMdd_HHmmss
& "C:\Program Files\PostgreSQL\18\bin\pg_dump.exe" -h localhost -U postgres `
  -Fc -f "C:\Backups\experiments\rehearsal_$t.dump" experiments
(Get-Item "C:\Backups\experiments\rehearsal_$t.dump").Length / 1MB
```

Expected: exit code 0, a plausible size in MB. Note the size and how long it took.
If this fails: check the `postgres` password and that you used the PG 18 `pg_dump`
(a 16/17 client refuses a PG 18 server).

### R1.2 Roles, then the database

**Already done on `addisenergy-db` (2026-11-24):** the roles and the `experiments`
database exist. Re-running `roles.sql` is safe: it changes no password, and only
re-applies the membership, the role time zones and the admin's `experiments_app`
membership. Skip the `CREATE DATABASE` line unless you dropped the database (R1.3
"If this fails"). The steps below are for rebuilding from scratch.

[bash] The admin runs `roles.sql` with passwords passed through a `\set` prelude on
stdin (never `-v`, which shows in the process list).

Generated passwords must be alphanumeric only: they go inside a psql `\set '...'`
and into connection URLs, where quotes, `@`, `:`, `/` and `%` break things.
Generate each one with:

```bash
openssl rand -base64 32 | tr -dc A-Za-z0-9 | head -c 32; echo
```

```bash
read -rs -p "experiments_app password: " APP_PW; echo
read -rs -p "lab_backup password: " BACKUP_PW; echo
read -rs -p "Azure admin password: " PGPASSWORD; echo   # env, never argv
export PGPASSWORD PGUSER=addisadmin PGDATABASE=postgres
{
  printf "\\\\set app_password '%s'\n" "$APP_PW"
  printf "\\\\set backup_password '%s'\n" "$BACKUP_PW"
  cat scripts/azure/roles.sql
} | psql -v ON_ERROR_STOP=1 -f -
psql -c "CREATE DATABASE experiments OWNER experiments_app;"
# Azure creates schema public owned by azure_pg_admin, so the database owner
# cannot create tables in it. Hand it to experiments_app (connected to experiments):
psql -d experiments -c "ALTER SCHEMA public OWNER TO experiments_app;"
psql -d experiments -c '\dn+ public'
unset APP_PW BACKUP_PW PGPASSWORD
```

Expected: no errors; `CREATE DATABASE`, `ALTER SCHEMA`, and `\dn+ public` shows owner
`experiments_app`. Without the schema step, alembic and `pg_restore` fail with
"permission denied for schema public" (found in the rehearsal). If `ALTER SCHEMA` is
refused, the fallback is
`psql -d experiments -c "GRANT USAGE, CREATE ON SCHEMA public TO experiments_app;"`.
`roles.sql` ends with
`GRANT experiments_app TO CURRENT_USER`, which is what lets the admin create the
database owned by the app role. Keep both passwords in your password manager; the
app one goes into `DATABASE_URL`, the backup one into the lab PC `pgpass.conf`
(R1.10).
If this fails: roles that already exist are left alone (passwords are not reset). To
change a password, `ALTER ROLE` it by hand.

### R1.3 Restore and time it

Run as `experiments_app`, from a machine with PG 18 tools and the dump (the lab PC
is simplest; its IP is the HQ IP, which is allowed through the firewall).
[PS]:

```powershell
$env:PGSSLMODE = 'require'
$env:PGPASSWORD = Read-Host -AsSecureString "experiments_app password" |
  ForEach-Object { [Runtime.InteropServices.Marshal]::PtrToStringAuto(
    [Runtime.InteropServices.Marshal]::SecureStringToBSTR($_)) }
Measure-Command {
  & "C:\Program Files\PostgreSQL\18\bin\pg_restore.exe" --no-owner --no-acl `
    -h <PG>.postgres.database.azure.com -U experiments_app -d experiments `
    "C:\Backups\experiments\rehearsal_<timestamp>.dump"
}
$env:PGPASSWORD = $null
```

Expected: completes; a few harmless "already exists" or extension warnings at most.
Record the elapsed time (this is the length of the freeze window on switch day).
If this fails: if it reports permission errors creating an extension, list the
extension and allow-list it on the server (`azure.extensions` parameter), then
`DROP DATABASE experiments`, recreate it as in R1.2 and restore again. `--no-owner`
is mandatory so every object is owned by `experiments_app`.

### R1.4 Grants

[bash] Run AS `experiments_app`:

```bash
read -rs -p "experiments_app password: " PGPASSWORD; echo; export PGPASSWORD
PGUSER=experiments_app PGDATABASE=experiments psql -v ON_ERROR_STOP=1 \
  -f scripts/azure/grants.sql
unset PGPASSWORD
```

Expected: no errors. This gives `reporting_reader` read access on tables and
sequences (existing objects plus default privileges for future ones). `lab_backup`
and every researcher login get it through membership.

### R1.5 Start the app; snapshot and diff

`verify_migration.py snapshot` refuses to run (exit 1, "DATABASE_URL is unset or
empty") unless `DATABASE_URL` is exported in the shell. It no longer falls back to
`.env`, which on a dev machine is the dev DB (the rehearsal once diffed against it
by accident). Its first line is `database: host=... database=... user=... (password
masked)`. **Check that printed host before trusting a snapshot or a diff:**
`localhost` for BEFORE, `<PG>.postgres.database.azure.com` for AFTER.

1. Redeploy or restart the web app (`az webapp restart -g "$APP_RG" -n "$APP"`). Open
   `https://<default host>` (Section 0). Expected: the sign-in page loads.
2. Snapshot the lab PC (BEFORE), [PS] on the lab PC, from the deploy folder, with
   `DATABASE_URL` set in the shell to the local DB. Clear `PGSSLMODE` first if this
   window set it for Azure. Write the output to `C:\Backups\experiments`, never the
   deploy folder (`update.ps1` cleans untracked files):
   ```powershell
   $env:PGSSLMODE = $null
   .venv\Scripts\python scripts\verify_migration.py snapshot `
     --out C:\Backups\experiments\before.json
   ```
   Expected: first line `database: host=localhost database=experiments ...`.
3. Snapshot Azure (AFTER). `--check-blobs` is required for the AFTER side or `diff`
   fails with "photo refs not checked" (do this after R1.6 so the photo refs
   exist; before R1.6 expect missing-blob findings). The check uses the configured
   photo store, which defaults to local, so set all three shell-only env vars:
   `DATABASE_URL` (Azure, `experiments_app`), `PHOTO_STORAGE=blob` and
   `AZURE_STORAGE_ACCOUNT_URL` (and be `az login`ed):
   ```bash
   export PHOTO_STORAGE=blob AZURE_STORAGE_ACCOUNT_URL=https://<STORAGE>.blob.core.windows.net
   # DATABASE_URL: load it from a temp file and check the masked echo (Section 0)
   .venv/Scripts/python scripts/verify_migration.py snapshot --out after.json \
     --check-blobs
   .venv/Scripts/python scripts/verify_migration.py diff before.json after.json
   ```
   Copy `before.json` from the lab PC's `C:\Backups\experiments` (it holds only
   counts, no data) if you snapshot AFTER on another machine.
   Expected: the AFTER snapshot's first line shows
   `host=<PG>.postgres.database.azure.com`; `diff` prints `OK`, exit code 0. The
   AFTER snapshot's timezone must be `America/New_York`.
   If this fails: the diff lists each problem (row counts, view definitions, photo
   refs, timezone). Row-count differences mean the lab PC changed between dump and
   snapshot: that is normal in a rehearsal with no freeze, so re-snapshot the lab
   PC right after the dump or accept small drift and note it. Anything else is a
   real defect: stop.

### R1.6 Photo migration

Run from **Mat's PC**, which syncs the SharePoint photo folder (this is how the
rehearsal ran it; the lab PC works too if it has the folder and the Azure CLI). Use
shell-only env vars (never in a `.env`): `DATABASE_URL` (Azure, `experiments_app`),
`PHOTO_STORAGE=blob`, `AZURE_STORAGE_ACCOUNT_URL`. Blob auth is `az login` as Mat
(DefaultAzureCredential).

1. Find the OLD prefixes. Connected to Azure (after the restore), list every
   distinct folder the rows point at:
   ```sql
   SELECT substring(file_path from '^(.*sample_photos)') AS old_prefix, count(*)
   FROM sample_photos GROUP BY 1 ORDER BY 2 DESC;
   ```
   Expected (rehearsal, 227 rows), two prefixes:
   - `C:\Users\LabPC\Addis Energy\All Company - Addis Energy\07_Software\addis_energy_research\uploads\sample_photos` (226)
   - `C:\Users\MathewHearl\OneDrive - Addis Energy\Documents\0x_Software\experiment_tracking\uploads\sample_photos` (1, id=1)
   A new prefix on switch day means someone uploaded from another machine; map it
   too or review it with Mat.
1b. Both prefixes map to the **same** NEW root: the synced
   `...\07_Software\addis_energy_research_prod\sample_photos` folder as it appears on
   this machine. id=1's file (`img_6784_720.jpg`) is already stored there. So every
   run below takes two `--map`s with the same right-hand side:
   `--map "<LabPC prefix>=<synced sample_photos>" --map "<Mat OneDrive prefix>=<synced sample_photos>"`.
   Rows stored without a sample subfolder (id=1 `img_6784_720.jpg`, and
   `IMG_4154.jpg`) need their files at the **top level** of `sample_photos`. Do not
   reorganize `sample_photos` until after the switch-day `--apply`.
2. Set the SharePoint photo folder to "Always keep on this device". A dry run never
   reads bytes, so online-only file errors only appear under `--apply`.
3. Dry run, stderr to a file so missing files can be reconciled:
   ```powershell
   .venv\Scripts\python scripts\migrate_photos_to_blob.py `
     --map "<LabPC prefix>=<synced sample_photos>" `
     --map "<Mat OneDrive prefix>=<synced sample_photos>" 2> C:\Backups\experiments\photos_dry.txt
   ```
   Reconcile in Git Bash: count the misses, then look each file name up in a listing
   of the synced folder:
   ```bash
   grep -c MISSING /c/Backups/experiments/photos_dry.txt
   find "<synced sample_photos>" -type f > /c/Backups/experiments/photo_files.txt
   grep -i "<missing file name>" /c/Backups/experiments/photo_files.txt
   ```
   A missing file found elsewhere in the listing usually means a prefix or layout
   difference: fix the `--map` (or step 1b's top-level rule) and dry-run again.
   Review anything still missing with Mat before `--apply`.
   The first lines print the target: `database: host=... database=...` and
   `photo store: blob <account URL> container=sample-photos`. **Check the printed
   target is Azure before `--apply`** (host ends `.postgres.database.azure.com`).
   Expected: `missing` is empty, or each missing file is listed and you review it
   with Mat. Exit code 1 means something is missing or failed.
4. Apply:
   ```powershell
   .venv\Scripts\python scripts\migrate_photos_to_blob.py --apply `
     --map "<LabPC prefix>=<synced sample_photos>" `
     --map "<Mat OneDrive prefix>=<synced sample_photos>"
   ```
   Rehearsal: 227 moved / 0 missing / 0 failed in 2m21s.
   `--apply` refuses (exit 1, nothing written) unless `PHOTO_STORAGE=blob`.
   Expected: every row moved, `missing` empty, exit 0. Blob names are
   `<sample_id>/<stem>_<uuid8><ext>` in the private `sample-photos` container.
   If this fails: online-only files are recorded as "failed" and the run continues.
   Make the folder available offline and re-run; re-runs are safe and skip rows
   already done. A commit failure after a successful upload leaves an orphan blob
   and the re-run uploads under a new name (harmless).
   Time the `--apply` run: it is inside the freeze window on switch day.
5. Now take the AFTER snapshot with `--check-blobs` (R1.5 step 3, with all three env
   vars set) and re-run `diff`. Expected: `OK`.

### R1.7 Timezone round-trip

1. Build a one-row New Experiments upload sheet dated today (reuse an existing test
   sheet and change the date). Upload it on the lab PC app and on the Azure app.
2. Compare the stored timestamp on both sides:
   ```sql
   SELECT id, date FROM experiments ORDER BY id DESC LIMIT 1;
   ```
   Expected: equal values on both sides, and the UI shows the same calendar date
   on both.
   This can be checked from Mat's PC: run the query against Azure, and compare the
   UI date in both apps in the browser. The lab PC's local DB is not reachable
   remotely, so its stored value needs a psql session on the lab PC (or rely on
   the lab PC UI date).
   If this fails: check the `timezone` server parameter and the app setting
   `TZ=America/New_York`; restart the app after changing either.
3. Delete the test experiments on both sides through the app's **Delete** button,
   not SQL (the app removes dependent rows and logs the change).

### R1.8 RF5: views readable after an app restart

Views are dropped and recreated at app import time, owned by `experiments_app`. The
default privileges must cover them.

1. Restart the app: `az webapp restart -g "$APP_RG" -n "$APP"`. Wait for it to be
   healthy.
2. Create a test researcher (R5), then connect as that login:
   ```bash
   PGUSER=test.researcher psql -c "SELECT 1 FROM v_experiments LIMIT 1;"
   ```
   Expected: one row. If `permission denied for view v_experiments`: the default
   privileges are missing; re-run `grants.sql` as `experiments_app` and repeat.
3. Revoke the test login (R5) afterwards.

### R1.9 Restore tests

1. Azure point-in-time restore to a scratch server:
   ```bash
   az postgres flexible-server restore -g "$DB_RG" -n "$PG-scratch" \
     --source-server "$PG" --restore-time "$(date -u -d '-15 min' +%FT%TZ)"
   ```
   Connect as `experiments_app` and count rows in `experiments`. Expected: matches
   Azure. Delete the scratch server when done:
   `az postgres flexible-server delete -g "$DB_RG" -n "$PG-scratch" --yes`.
2. Lab PC dump into a scratch database: [PS]
   ```powershell
   Remove-Item Env:PGSSLMODE -ErrorAction SilentlyContinue  # local server: no SSL
   $pg = "C:\Program Files\PostgreSQL\18\bin"
   & "$pg\createdb.exe" -h localhost -U postgres scratch_restore
   & "$pg\pg_restore.exe" --no-owner --no-acl -h localhost -U postgres `
     -d scratch_restore "C:\Backups\experiments\<latest>.sql"
   ```
   Expected: completes; row counts match. Then
   `& "$pg\dropdb.exe" -h localhost -U postgres scratch_restore`.

### R1.10 Lab PC backup against Azure

1. [PS] Create the config file (as an administrator; it holds no password):
   ```powershell
   New-Item -ItemType Directory -Force C:\ProgramData\experiment-tracker | Out-Null
   notepad C:\ProgramData\experiment-tracker\backup.config.psd1
   ```
   Contents (placeholder values):
   ```powershell
   @{
       # Azure Postgres server FQDN; the local default is 'localhost'
       DbHost       = '<PG>.postgres.database.azure.com'
       # Read-only backup role created by roles.sql
       DbUser       = 'lab_backup'
       # Write-only SAS URL for heartbeat/labpc-backup. This is a credential:
       # keep it out of the repo, logs and chat.
       HeartbeatUrl = 'https://<STORAGE>.blob.core.windows.net/heartbeat/labpc-backup?<sas>'
   }
   ```
   With the file absent, `backup.ps1` dumps the local DB as `postgres` on
   `localhost`. The password then comes from the `localhost:5432:experiments:postgres`
   line in the task account's `pgpass.conf` (Section 0 prerequisite); without it the
   backup fails.
2. The password comes from the backup task account's
   `%APPDATA%\postgresql\pgpass.conf` (log in as that account, or use `runas`):
   ```
   <PG>.postgres.database.azure.com:5432:experiments:lab_backup:<password>
   ```
3. Create the heartbeat SAS. A user-delegation SAS (`--as-user`) is capped at 7
   days, so use an account-key SAS tied to a stored access policy on the
   `heartbeat` container. [bash]
   ```bash
   KEY="$(az storage account keys list -g "$APP_RG" -n "$STORAGE" \
     --query '[0].value' -o tsv | tr -d '\r')"
   az storage container policy create --account-name "$STORAGE" \
     --account-key "$KEY" -c heartbeat -n labpc-heartbeat --permissions cw \
     --expiry "$(date -u -d '+1 year' +%Y-%m-%dT%H:%M:%SZ)"
   az storage blob generate-sas --account-name "$STORAGE" --account-key "$KEY" \
     --container-name heartbeat --name labpc-backup \
     --policy-name labpc-heartbeat --https-only --full-uri -o tsv
   unset KEY
   ```
   Expected: the policy is created (write and create only) and a full blob URL
   ending in `?sv=...&si=labpc-heartbeat&sig=...` is printed. Put it in
   `HeartbeatUrl`. Allow about 30 seconds for the policy to take effect. Revoking the
   URL = `az storage container policy delete`; renewing = extend the policy expiry
   (`az storage container policy update --expiry ...`); the URL stays the same. Note
   the expiry in the issue; a lapsed SAS only shows as a "Heartbeat FAILED" log line
   and then an alert.
4. Run it by hand as the task account:
   ```powershell
   powershell -NoProfile -File C:\path\to\backup.ps1
   Get-Content C:\Logs\experiment-tracker\backup.log -Tail 8
   ```
   Expected: "Backup complete", "Public copy complete", "Heartbeat sent"; new files in
   `C:\Backups\experiments` and the SharePoint `03_Backups` folder. The heartbeat
   blob's Last-Modified is now:
   ```bash
   az storage blob show --auth-mode login --account-name "$STORAGE" \
     -c heartbeat -n labpc-backup --query properties.lastModified
   ```
   If this fails: "password authentication failed" means `pgpass.conf` is wrong or
   not in that account's `%APPDATA%`; a timeout means the HQ IP isn't in the
   firewall (if HQ's IP is dynamic, flag it to Mat now and update the rule).
5. Confirm the `ExperimentTrackerBackup` scheduled task runs as an account whose
   password will not be rotated (R6).
6. **Rehearsal only: take the config out of service again.** Until the switch, the
   nightly backup must keep dumping the live local DB. [PS]
   ```powershell
   Rename-Item C:\ProgramData\experiment-tracker\backup.config.psd1 `
     backup.config.psd1.disabled
   ```
   Expected: the file is gone under its old name. R2 puts it back after the final
   diff passes. (Leaving it in place would silently point the live backup at the
   rehearsal copy and stop dumping prod.)

### R1.11 Rollback drill

Practise the R3 dump and restore against the rehearsal data, into a **scratch**
database. The lab PC's `experiments` database is still the live production DB.

**Do NOT run R3 steps 0, 2 or 3 during the drill**, and never run
`dropdb experiments` (or `DROP DATABASE experiments`) on the lab PC during the
rehearsal.

1. Do R3 step 1 (dump Azure to `C:\Backups\experiments\rollback_azure.dump`).
2. Restore it into a scratch database and time it. [PS] on the lab PC, in the same
   window. Step 1 set `PGSSLMODE=require` for Azure; the local server doesn't use
   SSL, so clear it first:
   ```powershell
   Remove-Item Env:PGSSLMODE -ErrorAction SilentlyContinue
   $pg = "C:\Program Files\PostgreSQL\18\bin"
   Measure-Command {
     & "$pg\createdb.exe" -h localhost -U postgres rollback_drill
     & "$pg\pg_restore.exe" --no-owner --no-acl -h localhost -U postgres `
       -d rollback_drill C:\Backups\experiments\rollback_azure.dump
   }
   ```
   Expected: completes without errors.
3. Verify counts against Azure:
   ```powershell
   & "$pg\psql.exe" -h localhost -U postgres -d rollback_drill `
     -c "SELECT count(*) FROM experiments;" -c "SELECT count(*) FROM sample_photos;"
   ```
   Expected: the same counts as the Azure AFTER snapshot (R1.5).
4. Drop the scratch database (note the name: `rollback_drill`, not `experiments`):
   ```powershell
   & "$pg\dropdb.exe" -h localhost -U postgres rollback_drill
   ```
Record the time.

### R1.11b Data-fix console smoke test (R4)

Open the App Service SSH console and do R4 steps 2-5 (not the apply) with
`delete_zero_notes_022`. That script specifically is preview-by-default and only
writes with `--apply`, so running it without `--apply` is safe. Do not use other
scripts for this test, because some commit immediately.
Expected: it prints its report and changes nothing. Write the real venv and
app-directory paths into R4 step 3.
If this fails: the usual cause is the venv not activated (`ModuleNotFoundError`),
`PYTHONPATH=.` missing, or running outside the app directory.

### R1.12 Team smoke test

Give the team `https://<default host>` (Section 0). Add that host to Firebase
Authorized domains first (Firebase console, Authentication, Settings). Each person
signs in, opens an experiment, uploads a small file, and views a sample's Photos
tab. Expected: no errors. Collect problems in the issue.

### R1.13 Record in the issue

Paste this table, filled in, into issue #196:

| Item | Value |
|---|---|
| Lab PC dump size / time | |
| Restore time (R1.3) | |
| Photo `--apply` time (R1.6) | |
| Row counts (BEFORE / AFTER) | |
| `diff` result | OK / problems |
| Photo rows moved / missing / failed | /  /  |
| Unresolved photo ids Mat accepts for switch day (R2 step 3), signed off | |
| Timezone check (stored timestamps equal, UI date same) | |
| RF5 check | |
| PITR restore time | |
| Lab PC dump restore time | |
| Backup run + heartbeat blob updated | |
| Rollback drill time | |
| Smoke test problems | |
| Firewall-rule stderr check (below) | |
| Oryx pip install seen in deploy log | |

Rehearsal-only checks to record:
- **Revoke error text.** Revoke a researcher twice. Expected: the second time
  reports "already removed" and finishes. If it aborts instead, check whether the
  real stderr of `az postgres flexible-server firewall-rule show` for a missing rule
  contains `firewallRules/<rule>`. If not, the revoke script's missing-rule
  classifier needs adjusting. Revoking is safe in the meantime (it stops, it does not
  delete the wrong thing).
- **HQ IP static?** If it changed between runs, say so now.

---

## R2 Switch (Thu 2026-12-03, morning)

Before the day: the colleague has checked that CAA records allow `digicert.com`,
and added the GoDaddy `CNAME data -> <default host>` (Section 0; it has a random
suffix, so send the colleague the exact value) and the
`asuid.data` TXT record (value from `az webapp show --query customDomainVerificationId`)
by 2026-12-02. Rehearsal timings tell you how long the freeze will be.

1. **Announce the freeze** to the team (Slack): data entry stops at HH:MM, expected
   back at HH:MM, old address stops working.
2. **Stop the service and keep it stopped.** [PS] on the lab PC, as administrator.
   `update.ps1` starts the service at the end of its nightly run even if it was
   already stopped, and the service is set to auto-start at boot, so stop it and
   disable both:
   ```powershell
   Stop-Service ExperimentTracker
   Set-Service ExperimentTracker -StartupType Disabled
   Disable-ScheduledTask -TaskName ExperimentTrackerUpdate
   Get-Service ExperimentTracker
   (Get-ScheduledTask ExperimentTrackerUpdate).State
   ```
   Expected: `Stopped`, and `Disabled`. Without this, someone with an old bookmark
   could write to the frozen DB, and R3 would overwrite those writes.
3. **Final dump, restore, grants, photos, diff.**
   - Stop the Azure web app first, so nothing holds a connection to the rehearsal
     database: `az webapp stop -g "$APP_RG" -n "$APP"`.
   - Then empty the target (the rehearsal copy is in `experiments`). [bash] as the
     admin, connected to `postgres`, with `PGPASSWORD` from a `read -rs` as in R1.2:
     ```bash
     psql -c "DROP DATABASE experiments WITH (FORCE);" \
          -c "CREATE DATABASE experiments OWNER experiments_app;"
     # Before the restore: Azure recreates public owned by azure_pg_admin (R1.2)
     psql -d experiments -c "ALTER SCHEMA public OWNER TO experiments_app;"
     psql -d experiments -c '\dn+ public'
     ```
     Expected: `DROP DATABASE`, `CREATE DATABASE`, `ALTER SCHEMA`; `\dn+ public` shows
     owner `experiments_app`. (Roles are kept; no need to rerun `roles.sql`.
     `WITH (FORCE)` ends any leftover session, e.g. a researcher's psql.) Skipping the
     schema step makes the restore fail with "permission denied for schema public";
     fallback as in R1.2.
   - Do R1.1 (dump), R1.3 (restore, timed), R1.4 (grants), R1.6 (photo `--apply`,
     timed) and R1.5 (BEFORE and AFTER snapshots, `diff`). The restore resets every
     photo row to its local path, so **all ~227 photos are uploaded again**, not
     just the new ones. The blobs the rehearsal uploaded become orphans (harmless).
     To clear them first, delete the rehearsal blobs before the photo `--apply`:
     `az storage blob delete-batch -s sample-photos --auth-mode login --account-name "$STORAGE"`.
     The BEFORE snapshot runs after the service stopped, so counts must match
     exactly. The AFTER snapshot needs `DATABASE_URL`, `PHOTO_STORAGE=blob` and
     `AZURE_STORAGE_ACCOUNT_URL` all set (R1.5). Before the photo `--apply`, check
     the printed target is Azure (R1.6 step 3), re-run the R1.6 step 1 prefix query,
     and pass both `--map`s (R1.6 step 1b). Before each snapshot, check its printed
     `host=` line (R1.5).
   - Start the web app: `az webapp start -g "$APP_RG" -n "$APP"`.
   Expected: `diff` prints `OK`.
   One exception: if the only problem `diff` reports is `unresolved photo ids: [...]`
   and every id listed was reviewed and signed off by Mat in the R1.13 record,
   continue (no rollback) and fix those photos after the switch. Any other problem,
   or an id not in that record: do not continue; go to R3 and tell the team.
4. **Custom domain.** In the portal: App Service, Custom domains, Add custom domain,
   `data.addisenergy.com`, validate, then Add binding with an App Service Managed
   Certificate (SNI SSL). Or:
   ```bash
   az webapp config hostname add -g "$APP_RG" --webapp-name "$APP" \
     --hostname data.addisenergy.com
   az webapp config ssl create -g "$APP_RG" -n "$APP" --hostname data.addisenergy.com
   ```
   Then bind the issued certificate thumbprint with
   `az webapp config ssl bind --certificate-thumbprint <t> --ssl-type SNI`.
   Expected: `https://data.addisenergy.com` loads with a valid certificate.
   If this fails: certificate issuance fails if the CNAME/TXT are missing or the CAA
   record doesn't allow digicert.com. Use the `<default host>` address in the
   meantime and ask the colleague to fix DNS.
   Add `data.addisenergy.com` **and** `<default host>` to Firebase
   Authorized domains. `CORS_ORIGINS` is already `https://data.addisenergy.com`.
5. **Sign-in check.** From a browser not previously logged in: sign in at
   `https://data.addisenergy.com`, open an experiment, and view recent data.
   Expected: works, and a sample's Photos tab lists its file names (there is no
   photo display yet).
5b. **Cumulative-time check (issue #146, Q6).** Read-only. Before #146, hand entry
   through the old Add Results form never set `cumulative_time_post_reaction_days`.
   Confirm no such row reached Azure. [bash] as the admin (Section 0 `PGHOST` /
   `PGUSER`, `PGPASSWORD` from a `read -rs` as in R1.2). This is Q6 from
   `docs/issues/audit-queries.sql`, inlined so nothing else in that file runs:
   ```bash
   psql -d experiments -v ON_ERROR_STOP=1 -c "
     SELECT lower(btrim(regexp_replace(coalesce(ec.experiment_type, '(no conditions)'), '\s+', ' ', 'g'))) AS experiment_type,
            count(*) AS null_cumulative_rows,
            count(*) FILTER (WHERE e.status = 'ONGOING') AS on_ongoing,
            (array_agg(DISTINCT e.experiment_id) FILTER (WHERE e.status = 'ONGOING'))[1:20] AS ongoing_ids_sample
     FROM experimental_results er
     JOIN experiments e ON e.id = er.experiment_fk
     LEFT JOIN experimental_conditions ec ON ec.experiment_fk = e.id
     WHERE er.is_primary_timepoint_result
       AND er.cumulative_time_post_reaction_days IS NULL
       AND er.time_post_reaction_days IS NOT NULL
     GROUP BY 1 ORDER BY 2 DESC;"
   ```
   Expected: `(0 rows)`. The 2026-11-24 production backup returned 0 rows, so
   only a hand entry made after that backup could appear.
   If rows appear: this is not a rollback reason. Note the IDs in the #196
   record, then after the switch run `update_cumulative_times_for_chain` for
   those experiments through R4 (safety dump first). No script exists for this
   one-off, so write it and get Mat's review before it runs, then re-run this
   query and expect `(0 rows)`.
6. **Put the backup config in service.** The rehearsal renamed it away (R1.10 step
   6). Now that the diff passed, restore it so tonight's backup dumps Azure
   (and sends the heartbeat). [PS]
   ```powershell
   Rename-Item C:\ProgramData\experiment-tracker\backup.config.psd1.disabled `
     backup.config.psd1
   ```
   Expected: the file exists under its real name. Check the log after the first
   night's run (R1.10 step 4).
   Then arm the heartbeat alert, which `provision.sh` created disabled so it would
   not fire before the switch. [bash]
   ```bash
   az monitor scheduled-query update -g "$APP_RG" -n labpc-backup-heartbeat \
     --disabled false
   az monitor scheduled-query show -g "$APP_RG" -n labpc-backup-heartbeat \
     --query enabled
   ```
   Expected: `true`. If backups stop sending heartbeats, the alert fires within
   48 hours of the last one (Azure's smallest window above 24 hours).
7. **Announce** the new URL, and how to request database access (message Mat; R5).
   Nobody has a database login on day one unless they asked beforehand.
8. **Leave the lab PC service installed but stopped and disabled** (step 2). It is
   the rollback path until a full working day passes without problems. Its local
   DB stays untouched.

If 12-03 slips, the backup date is Thu 2026-12-10.

---

## R3 Rollback

Use only before the lab PC app is retired (R6). The lab PC database has everything
up to the freeze; Azure may have newer data entered since. This carries it back.

0. **Announce a freeze and stop Azure writes first.** Otherwise data entered during
   the dump is lost. Also disable the nightly deploy so it does not run against the
   stopped app:
   ```bash
   az webapp stop -g "$APP_RG" -n "$APP"
   gh workflow disable "Deploy to Azure"
   gh workflow list --all
   ```
   Expected: the site stops responding; "Deploy to Azure" shows
   `disabled_manually`. Re-enable it (`gh workflow enable "Deploy to Azure"`) only
   when Azure is brought back into service for a new switch attempt.
1. **Dump Azure on the lab PC** [PS] (it has PG 18 tools and is allowed through the
   firewall). Use `lab_backup` credentials (password from `pgpass.conf`):
   ```powershell
   $env:PGSSLMODE = 'require'
   & "C:\Program Files\PostgreSQL\18\bin\pg_dump.exe" -h <PG>.postgres.database.azure.com `
     -U lab_backup -Fc -f C:\Backups\experiments\rollback_azure.dump experiments
   ```
   Expected: exit 0.
2. **Restore over the local DB.** This replaces the local data, so first take a
   fresh dump of the local DB. Do not rely on the latest `experiments_*.sql` in
   `C:\Backups\experiments`: after the switch those are Azure dumps, not the local
   DB. The `postgres` password comes from the `localhost` line in `pgpass.conf`
   (Section 0 prerequisite). Step 1 set `PGSSLMODE=require` for Azure; the local
   server doesn't use SSL, so clear it first or every local command below fails:
   ```powershell
   Remove-Item Env:PGSSLMODE -ErrorAction SilentlyContinue
   $pg = "C:\Program Files\PostgreSQL\18\bin"
   $t = Get-Date -Format yyyyMMdd_HHmmss
   & "$pg\pg_dump.exe" -h localhost -U postgres -Fc `
     -f "C:\Backups\experiments\local_before_rollback_$t.dump" experiments
   ```
   Expected: exit 0 and a plausible file size. Only then:
   ```powershell
   & "$pg\dropdb.exe" -h localhost -U postgres experiments
   & "$pg\createdb.exe" -h localhost -U postgres experiments
   & "$pg\pg_restore.exe" --no-owner --no-acl -h localhost -U postgres -d experiments `
     C:\Backups\experiments\rollback_azure.dump
   ```
   If the lab PC app's DB role differs from `postgres` (check `DATABASE_URL` in the
   service config), add `--role=<app role>` or re-grant afterward.
   Expected: completes without errors.
3. **Re-enable and start the service, point the team back.** The switch disabled
   both (R2 step 2):
   ```powershell
   Set-Service ExperimentTracker -StartupType Automatic
   Enable-ScheduledTask -TaskName ExperimentTrackerUpdate
   Start-Service ExperimentTracker
   Get-Service ExperimentTracker
   ```
   Expected: `Running`. Tell the team to use the lab PC address over Tailscale
   (works until 12-15). After rollback **all photo rows hold blob references**, so
   the lab PC app shows no photos until they are migrated back. The photos are not
   lost: they are still in Blob and in the SharePoint folder. Note it in the issue.
   Also rename `backup.config.psd1` away (R1.10 step 6) so the nightly backup dumps
   the local DB again; it then uses the `localhost:5432:experiments:postgres` line
   in the task account's `pgpass.conf` (Section 0 prerequisite), so check that line
   is still there. Disable the heartbeat alert too, since the lab PC stops sending
   heartbeats: `az monitor scheduled-query update -g "$APP_RG" -n
   labpc-backup-heartbeat --disabled true`. No data needs re-entering.

---

## R4 Data-fix scripts against prod

Data-fix scripts (in `database/data_migrations/`) import the `database` package, so
they run **from the App Service SSH console as `experiments_app`**, never from an
admin session on a laptop. Reason: importing `database` rebuilds the views, and
anyone but `experiments_app` would own the rebuilt views.

**Scripts differ.** Some preview by default and take `--apply` (for example
`delete_zero_notes_022`). Others use `--dry-run` or `--confirm`, and some have no
preview at all and commit as soon as they run. Never assume; read each script first.

1. **Safety dump first, before running anything.** On the lab PC, with
   `lab_backup`, run the R3 step 1 dump command to a dated file. Expected:
   exit 0 and a plausible file size.
2. Open the console: portal, the web app, Development Tools, SSH (or
   `az webapp ssh -g "$APP_RG" -n "$APP"`).
3. Get oriented. The SSH session may not have the app's Python environment active:
   ```bash
   ls /                          # look for /antenv
   echo $APPSVC_VIRTUAL_ENV      # path printed here, if set
   source /antenv/bin/activate   # or the path above
   ls                            # expect database/ and backend/; if not, cd to
                                 # the extracted app dir (often /tmp/<id>)
   env | grep DATABASE_URL | cut -c1-20   # confirms app settings are exported
   ```
   Expected: the venv activates, `database/` is in the current dir, and the last
   line prints `DATABASE_URL=postgresql`. Confirm these once during R1 (R1.11b)
   and write the real paths here.
4. **Read the script; never run it to find its flags.** Open
   `database/data_migrations/<script>.py` in the repo (or `cat` it on the console)
   and read the module docstring and the `if __name__ == "__main__":` block. They
   show whether the script has a preview mode and which flags it uses (`--apply`,
   `--dry-run`, `--confirm`, or none). Running a script, even with `--help`, may
   execute it: many have no argument handling and run their migration
   unconditionally.
5. **Preview** with that script's own preview mode (no flag for `--apply`-style
   scripts, `--dry-run` for those that have it, and so on). Expected: it prints what
   would change. Review it with Mat.
   **If the script has no preview mode, stop and get Mat's explicit sign-off before
   running it**, since running it writes to prod.
6. **Apply** with the script's apply-mode invocation, for example:
   ```bash
   PYTHONPATH=. python -m database.data_migrations.<script_name> --apply
   ```
   (use the flag that script documents: `--apply`, `--confirm`, no `--dry-run`, or no
   flag for a script with none).
7. **Verify.** Re-run the preview if the script has one (expect nothing left to do)
   or query the affected rows. Record what changed in the issue.
8. Never run `database/init_db.py` (it wipes the schema).

If this fails: if a script needs a package that is not deployed, stop and ask. Do
not pip-install on the box (it vanishes on the next deploy).

---

## R5 Grant / revoke researcher access

Read-only, one login per person, member of `reporting_reader`. On request only.
Both scripts need env vars: `PGHOST`, `PGUSER` (Azure admin), `PGPASSWORD` (or a
`.pgpass` entry), `PGDATABASE=experiments`, `PGSSLMODE=require`, `AZ_RG`,
`AZ_PG_SERVER`. [bash]

Grant (the person gives you their current public IP from a browser search for "what
is my IP"; format `first.last`, lowercase):

```bash
bash scripts/azure/grant_db_access.sh first.last 203.0.113.10
```

Expected: it creates the login, adds a firewall rule named for the person, and
prints the connection string and a generated password once. Send them the string over
a private channel (not Slack channels, not email in clear if avoidable). Point them
to `docs/PSQL_ACCESS.md`.

Revoke:

```bash
bash scripts/azure/revoke_db_access.sh first.last
```

Expected: drops the login and the firewall rule. Revoking does not kill live
sessions; they end when the person disconnects. To cut a live session at once, as
the admin: `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE
usename = 'first.last';`.

Updating a changed IP = revoke, then grant with the new IP. This rotates their
password, so send the new connection string.

If this fails: both scripts refuse reserved names (`experiments_app`,
`lab_backup`, `reporting_reader`, `addisadmin`, `postgres`, `azure*`, `pg_*`). If revoke
reports a wrong Azure target, check `AZ_RG` and `AZ_PG_SERVER`; it refuses on
purpose rather than delete the wrong rule.

---

## R6 Lab PC retirement (by 2026-12-15)

Only after the team has used Azure for a full working day without problems and the
rollback path is no longer needed. [PS] as administrator on the lab PC.

1. **Disable the app and the update task.**
   ```powershell
   Stop-Service ExperimentTracker
   Set-Service ExperimentTracker -StartupType Disabled
   Disable-ScheduledTask -TaskName ExperimentTrackerUpdate
   ```
   Expected: `Get-Service ExperimentTracker` shows `Stopped`, and
   `Get-ScheduledTask ExperimentTrackerUpdate` shows `Disabled`. These were already
   disabled at the switch (R2 step 2); this keeps them so. Do not uninstall
   the service yet.
2. **Rotate the local `postgres` password.** The old one (`password`) was
   hard-coded in `backup.ps1` for years and is in git history. Every command in
   this step is typed in **PowerShell** on the lab PC, not at a `psql` prompt:
   PowerShell starts `psql.exe` for a single command, and `psql` only ever asks
   you for passwords. Run it as the backup task's account (Section 0 step 1 finds
   it). If that isn't the account you're logged in as, open PowerShell with
   `runas /user:<account> powershell` and run everything in the new window.
   1. [PS] Clear session settings that would override the saved password or point
      `psql` at Azure:
      ```powershell
      Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
      Remove-Item Env:PGSSLMODE -ErrorAction SilentlyContinue
      Remove-Item Env:PGHOST -ErrorAction SilentlyContinue
      ```
      Expected: no output.
   2. [PS] Set the new password:
      ```powershell
      & "C:\Program Files\PostgreSQL\18\bin\psql.exe" -h localhost -U postgres -d experiments -c "\password postgres"
      ```
      Expected: `Enter new password for user "postgres":` and then `Enter it
      again:`. Type the new password at each; nothing appears as you type. You
      return to the PowerShell prompt with no error. If it first asks
      `Password for user postgres:`, this account has no `pgpass.conf` line: enter
      the old password there, then the new one twice. Avoid `:` and `\` in the new
      password. Store it in the password manager.
   3. [PS] Delete the saved local line rather than updating it. Nothing on the lab
      PC uses the local DB any more; the Azure line from R1.10 stays:
      ```powershell
      $f = "$env:APPDATA\postgresql\pgpass.conf"
      (Get-Content $f) | Where-Object { $_ -notlike 'localhost:5432:experiments:postgres:*' } | Set-Content $f -Encoding ascii
      Get-Content $f | ForEach-Object { ($_ -split ':')[0..3] -join ':' }
      ```
      Expected: the last command lists each line without its password. The
      `localhost:5432:experiments:postgres` line is gone and the
      `<PG>.postgres.database.azure.com:5432:experiments:lab_backup` line
      is still there. Keep `-Encoding ascii`: other encodings make the file
      unreadable to Postgres.
   4. [PS] Confirm the old password is dead and the new one works:
      ```powershell
      & "C:\Program Files\PostgreSQL\18\bin\psql.exe" -h localhost -U postgres -d experiments -c "select 1"
      ```
      Run it twice. At `Password for user postgres:` enter `password` the first
      time. Expected: `password authentication failed`. The second time, enter the
      new password. Expected: a one-row result showing `1`.
   5. [PS] Confirm the nightly backup to Azure is unaffected:
      ```powershell
      & "C:\Program Files\PostgreSQL\18\bin\psql.exe" -w -h localhost -U postgres -d experiments -c "select 1"
      ```
      Expected: `fe_sendauth: no password supplied`, because the local line is
      gone. Check `Get-Content C:\Logs\experiment-tracker\backup.log -Tail 5` the
      next morning. Expected: "Backup complete" for that night.

   If the local DB is ever needed again (for example a late R3 rollback), re-add
   the line from Section 0 step 2 with the new password.
3. **Keep `ExperimentTrackerBackup` running**, now against Azure (R1.10). It must run
   under an account whose password isn't rotated; a scheduled task stops silently
   when its account's password changes. Check:
   ```powershell
   Get-ScheduledTaskInfo ExperimentTrackerBackup | Select LastRunTime, LastTaskResult
   ```
   Expected: `LastTaskResult` 0 and a `LastRunTime` within the last day.
4. Check the heartbeat alert is armed: the blob `heartbeat/labpc-backup` is updated
   daily and `labpc-backup-heartbeat` is enabled in Azure Monitor. If the policy expiry
   is within 60 days, extend it with `az storage container policy update -c
   heartbeat -n labpc-heartbeat --expiry <new date> ...` (R1.10 step 3). The SAS
   URL stays the same, so `backup.config.psd1` needs no change.
5. Update the issue and `docs/deployment/PRODUCTION_DEPLOYMENT.md` to say the lab PC
   app is retired.

## R7 Diagnosing slow or failed bulk uploads

Every bulk upload writes two log lines (since 2026-12-07,
`fix/bulk-upload-event-loop`): `bulk_upload_started` (`upload_type`, `user`,
`file_kb`) before any work, and `bulk_upload_finished` (`outcome`,
`duration_s`, `peak_rss_mb`) when the route returns or raises. Uploads run on a
worker thread, so a slow one no longer freezes the site for everyone else.

1. Stream the app log while someone repeats the upload (Section 0 first):
   ```bash
   az webapp log tail -g "$APP_RG" -n "$APP" | grep --line-buffered bulk_upload_
   ```
   If nothing at all appears, container logging is off. Turning it on is a
   config change, so check with Mat first:
   `az webapp log config -g "$APP_RG" -n "$APP" --docker-container-logging filesystem`.
2. Read the result:
   - **`started` with no `finished`, then the app restarts:** the process died
     mid-upload, most likely out of memory on the B1 plan (1.75 GB). Compare the
     last `peak_rss_mb` you saw. The fix is memory (a larger plan or a leaner
     workbook read), not a timeout.
   - **`duration_s` near 230:** Azure's front end ends any request at about
     230 s, and the browser waits 240 s (`UPLOAD_TIMEOUT_MS`). The upload needs
     to get faster (fewer queries per row, or a larger database tier), since no
     timeout setting can raise that limit.
   - **`outcome=raised`:** an exception escaped the route (for example the 403
     on bulk deletion). The line just before it says which.
