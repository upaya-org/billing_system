# Backend CI deploy: server setup, step by step

What this sets up: on every push to the `staging` branch that changes `apps/api/`, GitHub Actions (`.github/workflows/deploy-staging.yml`, job `api`) typechecks and tests the API, then SSHes into the server and, in the server's existing git clone (`~/billing_system`):

```bash
git fetch origin staging && git checkout staging && git merge --ff-only origin/staging
docker compose build
docker compose --profile migrate run --rm migrate      # unless STAGING_RUN_MIGRATIONS=false
docker compose up -d --wait
```

This is what you do by hand today (`git pull`, then start), done by CI. `apps/api/.env` is untracked, so git never changes it.

Do the steps in order. Each ends with a **Check**; do not go on until it passes. Replace every `<...>`.

Where each command runs:
- 💻 **Mac**: your own computer
- 🖥️ **Server**: SSH'd into the server as the user who owns `~/billing_system`
- 🌐 **GitHub**: the repository's web pages

Fill this in as you go:

| Value | Yours |
|---|---|
| Server address (IP or domain) | |
| SSH port (22 if unsure) | |
| Server user (`whoami`, step 2) | |
| App folder, absolute (`pwd`, step 2) | e.g. `/home/ubuntu/billing_system` |

---

## Step 1. Check the server has what it needs

🖥️ Server:

```bash
docker --version
docker compose version        # needs v2.20 or newer (for --wait-timeout)
docker ps                     # must work WITHOUT sudo
free -h                       # memory
df -h /                       # disk
```

If `docker ps` needs sudo, let your user run Docker, then log out and back in:

```bash
sudo usermod -aG docker $USER
```

If memory is under 2 GB, add swap, or the TypeScript build inside `docker compose build` can be killed:

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

**Check:** `docker compose version` prints v2.20 or newer; `docker ps` works without sudo; at least 5 GB disk free.

## Step 2. Check the existing clone

🖥️ Server:

```bash
cd ~/billing_system
whoami                        # → "Server user" in the table
pwd                           # → "App folder" in the table (absolute path, no ~)
git remote -v                 # origin must be upaya-org/billing_system
git status                    # must say "nothing to commit, working tree clean"
git fetch origin              # must finish WITHOUT asking for a username or password
ls -l apps/api/.env           # the settings file exists
git check-ignore apps/api/.env   # prints the path: git ignores it
docker compose ps             # the running api and worker, if any
```

Fix before going on:
- **`git status` shows changes:** CI only fast-forwards, so local edits stop every deploy. Commit them to the repository, or discard them (`git restore <file>`) once you are sure they are not needed.
- **`git fetch` asks for a password:** the server needs non-interactive read access to GitHub. Easiest: a read-only deploy key. On the server run `ssh-keygen -t ed25519 -f ~/.ssh/github_billing -N ""`, add `~/.ssh/github_billing.pub` on GitHub (repository → Settings → Deploy keys → Add, leave "Allow write access" off), then:
  ```bash
  printf 'Host github.com\n  IdentityFile ~/.ssh/github_billing\n  IdentitiesOnly yes\n' >> ~/.ssh/config
  git remote set-url origin git@github.com:upaya-org/billing_system.git
  git fetch origin
  ```
- **`docker compose ps` shows nothing, but the API is running:** it was started some other way (`docker run`, another folder). Stop that one when you do the first CI deploy, or port 3010 will clash.

The settings in `apps/api/.env` are as in `docs/deploy-staging.md` section 4. In particular: `NODE_ENV=production`, `DATABASE_URL` uses `app_login` (not the owner or a superuser), `MIGRATION_DATABASE_URL` uses `migrator`, and no `AUTH_DISABLED` or `AUTH_DEV_SHARED_SECRET`.

**Check:** working tree clean, `git fetch` silent, `.env` present and ignored.

## Step 3. Database (skip if the staging database is already set up)

Only for a new, empty database. 🖥️ Server, in `~/billing_system`:

```bash
psql "<admin connection URL>" -v ON_ERROR_STOP=1 -f apps/api/db/bootstrap.sql
psql "<admin connection URL>" \
  -c "ALTER ROLE migrator PASSWORD '<migrator password>'" \
  -c "ALTER ROLE app_login PASSWORD '<app password>'"
```

Run `bootstrap.sql` once only. Migrations are applied by CI.

**Check:** the database answers from the server:

```bash
docker run --rm postgres:17-alpine psql "<DATABASE_URL value without the quotes>" -c "select 1"
```

## Step 4. Make the SSH key GitHub Actions will use

This key lets GitHub Actions log in to the server. It is not the deploy key from step 2 (that one lets the server read GitHub).

💻 Mac:

```bash
ssh-keygen -t ed25519 -f ~/deploy_staging -N "" -C "github-actions-staging"
cat ~/deploy_staging.pub
```

Copy the one line it prints (starts with `ssh-ed25519`).

🖥️ Server (append with `>>`; do not overwrite your own keys):

```bash
mkdir -p ~/.ssh && chmod 700 ~/.ssh
echo "<paste the ssh-ed25519 line>" >> ~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys
```

If the firewall or AWS security group limits SSH to certain IPs, GitHub's runners must get in too. Their addresses change (https://api.github.com/meta, key `actions`), so the usual choice is port 22 open to all with key-only login (`PasswordAuthentication no` in `/etc/ssh/sshd_config`).

**Check** 💻 Mac:

```bash
ssh -i ~/deploy_staging -p <port> <server user>@<server> "cd <app folder> && git status -sb && docker ps"
```

Works with no password prompt.

## Step 5. Record the server's host key

💻 Mac:

```bash
ssh-keyscan -p <port> <server> > ~/staging_known_hosts
cat ~/staging_known_hosts
```

**Check:** one or more lines starting with the server address.

## Step 6. Try the build once by hand

Proves the server can build the image and that `.env` is valid, before CI does it. 🖥️ Server:

```bash
cd ~/billing_system
IMAGE_TAG=manual-test docker compose build
docker run --rm --env-file apps/api/.env billing-api:manual-test node -e "require('./dist/src/env').loadConfig()"
```

The last command prints nothing when the settings are valid; otherwise it names each bad setting. Fix `.env` and repeat it. Nothing is restarted here.

**Check:** the build finishes and the settings check prints nothing.

## Step 7. Add the backend settings to GitHub

🌐 GitHub: repository → **Settings** → **Environments** → **New environment** → name `staging` → **Configure environment**.

1. **Deployment branches and tags** → Selected branches → add `staging`.
2. **Environment secrets** → Add secret:

| Name | Value |
|---|---|
| `STAGING_SSH_KEY` | Everything in `~/deploy_staging` (private key, `-----BEGIN` to `-----END ...-----` included). Mac: `pbcopy < ~/deploy_staging` |
| `STAGING_SSH_KNOWN_HOSTS` | Everything in `~/staging_known_hosts`. Mac: `pbcopy < ~/staging_known_hosts` |

3. **Environment variables** → Add variable:

| Name | Value |
|---|---|
| `STAGING_SSH_HOST` | Server address |
| `STAGING_SSH_USER` | Server user from step 2 |
| `STAGING_APP_DIR` | App folder from step 2, absolute (e.g. `/home/ubuntu/billing_system`, not `~/billing_system`) |
| `STAGING_SSH_PORT` | Only if not 22 |
| `STAGING_HEALTH_URL` | Optional: `https://<address>/health/ready`, if the API is reachable over https |
| `STAGING_RUN_MIGRATIONS` | Optional: `false` to never migrate from CI |

**Check:** the environment lists 2 secrets and at least 3 variables.

## Step 8. Create the staging branch and deploy

💻 Mac, from the repository (commit `.github/workflows/deploy-staging.yml` to `main` first, through your usual pull request):

```bash
git checkout main && git pull
git checkout -b staging
git push -u origin staging
```

A new branch has no changes to compare, so this push may skip both jobs. Start the backend deploy by hand:

🌐 GitHub → **Actions** → **deploy-staging** → **Run workflow** → branch `staging`, "What to deploy" `api` → **Run workflow**.

Do not pick `both` or `frontend` yet: the frontend job fails until the AWS settings exist.

The server's clone switches from its current branch to `staging` on this first run.

**Check:** job **api** all green. 🖥️ Server:

```bash
cd ~/billing_system
git status -sb                           # ## staging...origin/staging
docker compose ps                        # api "healthy", worker "running"
docker compose logs --tail 30 api worker
curl -s localhost:3010/health/ready      # {"status":"ok"}
```

## Step 9. Clean up

- 💻 Delete the local key copy once CI works, or keep it only in a password manager: `rm ~/deploy_staging ~/deploy_staging.pub ~/staging_known_hosts`
- 🖥️ Remove the test image: `docker rmi billing-api:manual-test`
- 🖥️ From now on, do not `git pull` or edit files in `~/billing_system` by hand: push to `staging` instead. A hand edit makes the next CI deploy stop at the fast-forward.

---

## Every deploy after this

Merge or push to `staging` with a change under `apps/api/` (or the root `package.json`, `package-lock.json`, `docker-compose.yml`, `.dockerignore`). CI then:

1. typechecks and runs the API unit tests (stops here on failure; nothing deployed);
2. on the server: fast-forwards the clone to `origin/staging`;
3. `docker compose build` (image tagged with the commit), migrations (unless `STAGING_RUN_MIGRATIONS=false`), `docker compose up -d --wait`;
4. keeps the last 5 images.

Migrations only go forward and CI takes no database snapshot: keep automated backups on for the staging database.

## Rollback

🖥️ Server:

```bash
cd ~/billing_system
docker images billing-api                       # tags are commit SHAs
IMAGE_TAG=<older sha> docker compose up -d --wait
```

Then revert the bad commit on `staging` so the next deploy does not bring it back. The schema is not rolled back; that is safe because migrations here only add things.

## When it fails

| Symptom in the Actions log | Fix |
|---|---|
| `Permission denied (publickey)` right after the SSH step starts | `STAGING_SSH_KEY` is not the full private key, the `.pub` line is not in the server user's `~/.ssh/authorized_keys`, or `STAGING_SSH_USER` is wrong |
| `Host key verification failed` | Redo step 5 and update `STAGING_SSH_KNOWN_HOSTS` (server rebuilt or address changed) |
| `Connection timed out` | Firewall or security group blocks GitHub's runners on the SSH port (step 4) |
| `cd: ...: No such file or directory` | `STAGING_APP_DIR` wrong or uses `~`: give the absolute path |
| `git@github.com: Permission denied` or a password prompt during `git fetch` | The server cannot read GitHub: deploy key, step 2 |
| `Your local changes ... would be overwritten` or `Not possible to fast-forward` | Someone edited or committed on the server. On the server: `git status`, then keep the change in the repository or discard it, and rerun the job |
| `apps/api/.env is missing on the server` | Step 2 |
| `permission denied ... docker.sock` | The server user is not in the `docker` group: step 1, then reconnect |
| Build killed / exit 137 | Out of memory: add swap (step 1) |
| Migration error | Read the message; fix it with a new migration. The old containers keep running, since `up` did not happen |
| `--wait` times out | `docker compose logs api`; usually a bad `.env` value (settings check in step 6) |
