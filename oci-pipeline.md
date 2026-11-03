# Pipeline: GitHub → OCI server, live without the owner stepping in

**For Claude sessions working on any of this owner's projects.** Read this together with `handoff.md`, which
describes how to work with them. This file says how code gets from a session to a live server on Oracle
Cloud (OCI) with no manual steps once the one-time setup is done.

The goal, in the owner's words: *"a pipeline for me to see it live without me interfering."*

```
Claude session ──push──▶ GitHub ──Actions: check → deploy (SSH)──▶ OCI VM ──Caddy (HTTPS)──▶ live URL
   claude/* branch  ─────────────────────────────▶ STAGING     https://staging.<domain>
   main (merged PR) ─────────────────────────────▶ PRODUCTION  https://<domain>
```

---

## Rules for Claude

1. **Never put credentials anywhere but GitHub secrets or the server's `.env`.** No credentials in code,
   commits, this file, logs or chat.
   - Never ask the owner to paste a key, password or token into the chat.
   - When something new is needed, name the secret and say where to add it: GitHub → repository →
     Settings → Secrets and variables → Actions → New repository secret.
2. **Claude does not SSH to the server.** The GitHub Actions workflow does. To inspect the server, run
   the `ops` workflow (described below) and read its logs.
3. **Every change goes live by itself:**
   - commit, push to the session's branch, and the push deploys **staging**;
   - check the run, fix and push again if it's red;
   - give the owner the staging URL;
   - production deploys when a PR is merged to `main`.
4. **Report the live URL and the deploy result after each change.** Use plain words: what changed, where
   to see it, whether checks passed.
5. **Red pipeline = your work, now.** Read the failing job's logs, reproduce locally, fix, push.
   - Don't stop at "it failed".
   - Never disable tests, checks or the health check to get green.

---

## Step 1: make sure the GitHub repository exists

At the start of a project session:

1. **Look for a remote.** Run `git remote -v` in the project folder.
2. **If there is a remote,** use it and skip to step 2.
3. **If there is none, create the repository:**
   - Load the GitHub tools (`ToolSearch` with `select:mcp__github__create_repository,mcp__github__get_me`).
   - Call `get_me` to get the owner's username.
   - Create a **private** repository named after the project, in kebab-case.
4. **Give the session push access:** call `add_repo` (claude-code-remote) with that owner/repo and
   `access: "push"`.
   - If it's refused because the Claude GitHub App isn't installed on the new repository, tell the owner
     to add it at https://github.com/apps/claude/installations/select_target ("All repositories" avoids
     this for future projects).
   - Use the `read_documentation` tool on `github.access` for the current steps.
5. **Point the project at it and push:**
   `git init` if needed, `git remote add origin <url>`, commit, then `git push -u origin <branch>`.
   - Use the branch the session was assigned, usually `claude/...`.
   - If there's no `main` yet, push the first commit to `main` too, so production has a base.
6. **Add the files below** (`deploy/`, `.github/workflows/`), then commit and push.

---

## Step 2: files to add to every project

Adapt names and ports to the project. These assume the app runs as a Docker Compose stack with an HTTP
health endpoint (`/healthz`).

### `deploy/compose.yml`: the app on the server

```yaml
# One stack per stage (production, staging). Ports bind to localhost only; Caddy faces the internet.
name: ${APP_NAME}-${STAGE}
services:
  app:
    build: ..
    env_file: .env
    restart: unless-stopped
    ports: ["127.0.0.1:${PORT}:8080"]
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:8080/healthz"]
      interval: 15s
      retries: 5
    depends_on:
      db: { condition: service_healthy }
  db:
    image: postgres:16-alpine
    env_file: .env
    restart: unless-stopped
    volumes: [db:/var/lib/postgresql/data]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U $${POSTGRES_USER}"]
      interval: 5s
      retries: 20
volumes:
  db:
```

Drop `db` if the project doesn't need it. Data lives in the named volume and survives deploys.

### `deploy/Caddyfile`: HTTPS for both stages

```
{$DOMAIN} {
  reverse_proxy 127.0.0.1:3000
}
staging.{$DOMAIN} {
  reverse_proxy 127.0.0.1:3001
}
```

Caddy gets HTTPS certificates automatically. **No domain yet?**
- Use `DOMAIN=<server-ip>.sslip.io`. It resolves to the server's IP with no DNS setup, and HTTPS works.
- Staging is then `staging.<server-ip>.sslip.io`.

### `.github/workflows/deploy.yml`: check, then deploy

```yaml
name: Deploy
on:
  push:
    branches: [main, "claude/**"]
  workflow_dispatch:
concurrency:
  group: deploy-${{ github.ref == 'refs/heads/main' && 'production' || 'staging' }}
  cancel-in-progress: false
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      # Replace with the project's own checks (lint, types, tests, build).
      - run: echo "run the project's checks here" && exit 0
  deploy:
    needs: check
    runs-on: ubuntu-latest
    env:
      STAGE: ${{ github.ref == 'refs/heads/main' && 'production' || 'staging' }}
      PORT: ${{ github.ref == 'refs/heads/main' && '3000' || '3001' }}
      APP_NAME: ${{ github.event.repository.name }}
    steps:
      - uses: actions/checkout@v4
      - name: SSH key
        run: |
          mkdir -p ~/.ssh
          echo "${{ secrets.OCI_SSH_KEY }}" > ~/.ssh/id_deploy && chmod 600 ~/.ssh/id_deploy
          ssh-keyscan -H "${{ secrets.OCI_HOST }}" >> ~/.ssh/known_hosts
      - name: Upload code and environment
        env:
          APP_ENV: ${{ github.ref == 'refs/heads/main' && secrets.APP_ENV_PRODUCTION || secrets.APP_ENV_STAGING }}
        run: |
          DEST="${{ secrets.OCI_USER }}@${{ secrets.OCI_HOST }}"
          DIR="/opt/apps/$APP_NAME/$STAGE"
          ssh -i ~/.ssh/id_deploy "$DEST" "mkdir -p $DIR/src /opt/caddy"
          rsync -az --delete --exclude .git --exclude node_modules -e "ssh -i ~/.ssh/id_deploy" ./ "$DEST:$DIR/src/"
          printf '%s\n' "$APP_ENV" | ssh -i ~/.ssh/id_deploy "$DEST" "umask 077 && cat > $DIR/src/deploy/.env"
          scp -i ~/.ssh/id_deploy deploy/Caddyfile "$DEST:/opt/caddy/Caddyfile"
      - name: Build, start, health check
        run: |
          ssh -i ~/.ssh/id_deploy "${{ secrets.OCI_USER }}@${{ secrets.OCI_HOST }}" bash -s <<EOF
          set -e
          cd /opt/apps/$APP_NAME/$STAGE/src/deploy
          export APP_NAME=$APP_NAME STAGE=$STAGE PORT=$PORT
          docker compose up -d --build --remove-orphans
          for i in \$(seq 1 30); do curl -fsS http://127.0.0.1:$PORT/healthz && exit 0; sleep 4; done
          docker compose logs --tail=80 app; exit 1
          EOF
      - name: Reload Caddy
        run: |
          ssh -i ~/.ssh/id_deploy "${{ secrets.OCI_USER }}@${{ secrets.OCI_HOST }}" \
            "docker exec caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile"
      - name: Live URL
        run: |
          D="${{ vars.DOMAIN }}"
          [ "$STAGE" = production ] && echo "Live: https://$D" || echo "Live: https://staging.$D"
```

The image is **built on the server**, so it matches the server's CPU. OCI's free Ampere VMs are ARM, and
an image built on GitHub's x86 runners wouldn't run there.

### `.github/workflows/ops.yml`: how Claude looks at the server

```yaml
name: Ops
on:
  workflow_dispatch:
    inputs:
      stage: { type: choice, options: [staging, production], default: staging }
      action: { type: choice, options: [status, logs, restart], default: status }
jobs:
  ops:
    runs-on: ubuntu-latest
    steps:
      - run: |
          mkdir -p ~/.ssh && echo "${{ secrets.OCI_SSH_KEY }}" > ~/.ssh/k && chmod 600 ~/.ssh/k
          ssh-keyscan -H "${{ secrets.OCI_HOST }}" >> ~/.ssh/known_hosts
          DIR="/opt/apps/${{ github.event.repository.name }}/${{ inputs.stage }}/src/deploy"
          case "${{ inputs.action }}" in
            status)  CMD="docker compose ps; df -h /; free -m" ;;
            logs)    CMD="docker compose logs --tail=200" ;;
            restart) CMD="docker compose restart app && docker compose ps" ;;
          esac
          ssh -i ~/.ssh/k "${{ secrets.OCI_USER }}@${{ secrets.OCI_HOST }}" "cd $DIR && $CMD"
```

Claude runs it with the GitHub tool `actions_run_trigger`, then reads the result with `get_job_logs`.
The logs never contain secrets, because GitHub masks them.

---

## Step 3: one-time setup by the owner (about 20 minutes, once per server)

Claude can't do these, because they need the owner's Oracle and GitHub accounts. When a project is
missing them, send the owner this checklist, filled in with the project's details.

**1. Create the server.** OCI Console → Compute → Instances → Create.
- Choose Ubuntu 22.04 or 24.04. The Always Free "Ampere A1" shape is fine.
- Save the **public IP**.
- Use or generate an SSH key pair; keep the **private** key on your own computer only.

**2. Open the web ports.** In the instance's subnet → Security List → Add Ingress Rules:
- TCP **80** and **443** from `0.0.0.0/0`;
- **22** stays open, because GitHub Actions runners use changing addresses. Key-only login keeps it safe.

**3. Prepare the server.** SSH in once from your computer and run:

```bash
# Docker, plus a "deploy" user that runs it (no password login).
curl -fsSL https://get.docker.com | sudo sh
sudo adduser --disabled-password --gecos "" deploy && sudo usermod -aG docker deploy
sudo mkdir -p /opt/apps /opt/caddy && sudo chown deploy:deploy /opt/apps /opt/caddy
sudo -u deploy mkdir -p /home/deploy/.ssh
# Paste the PUBLIC half of a new key made just for GitHub (ssh-keygen -t ed25519 -f deploy_key):
echo "ssh-ed25519 AAAA... github-deploy" | sudo -u deploy tee -a /home/deploy/.ssh/authorized_keys
# Oracle's Ubuntu images block 80/443 in iptables even after the Security List allows them:
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo netfilter-persistent save
# Turn off password logins for SSH:
sudo sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config && sudo systemctl restart ssh
# Caddy (HTTPS), shared by every app on this server. Set DOMAIN to your domain or <public-ip>.sslip.io:
sudo -u deploy sh -c 'echo ":80 { respond \"ok\" }" > /opt/caddy/Caddyfile'
sudo docker run -d --name caddy --restart unless-stopped --network host \
  -e DOMAIN=<your-domain-or-ip.sslip.io> \
  -v /opt/caddy/Caddyfile:/etc/caddy/Caddyfile -v caddy_data:/data caddy:2
```

**4. Add GitHub secrets.** For each project: GitHub → repository → Settings → Secrets and variables →
Actions.

| Name | Type | Value |
| --- | --- | --- |
| `OCI_HOST` | secret | the server's public IP |
| `OCI_USER` | secret | `deploy` |
| `OCI_SSH_KEY` | secret | the **private** half of `deploy_key` (the whole file) |
| `APP_ENV_STAGING` | secret | the app's `.env` for staging (multi-line); Claude says which variables |
| `APP_ENV_PRODUCTION` | secret | the same for production, with different passwords and keys |
| `DOMAIN` | **variable** | your domain, or `<public-ip>.sslip.io` |

**Tip:** set the secrets once at the GitHub **organization** level, or reuse the same server for every
project. A new project then only needs its own `APP_ENV_*` secrets.

**5. Point DNS (only with your own domain).** Add `A` records for `@` and `staging` to the server's
public IP.

After this, the owner doesn't touch anything. Every push from a Claude session updates staging; merging
a PR updates production.

---

## Step 4: what Claude does in every session

1. **Check the pipeline is in place:** the repo exists, the push access works, and the workflow files are
   present.
   - If the secrets aren't set yet, the first deploy fails at "SSH key". Tell the owner which secrets are
     missing and point them to Step 3.
   - Until then, carry on with the code.
2. **Work, verify locally,** with the project's own checks.
3. **Commit and push** to the session's branch.
4. **Watch the run:**
   - with GitHub tools: `actions_list` for the latest run, then `get_job_logs` if it failed;
   - or subscribe to the PR's activity so CI results arrive by themselves.
5. **When it's green,** open the staging URL in the headless browser. Check the change really shows, and
   send the owner a screenshot.
6. **Tell the owner,** in a few lines: what changed, the staging link, and that merging the PR puts it on
   production. Offer to open or update the PR.
7. **New environment variable needed?** Add it to `.env.example` with a comment. Then tell the owner the
   exact name and value format to add to `APP_ENV_STAGING` / `APP_ENV_PRODUCTION`, without the value
   itself if it's a secret.

### Production without a manual merge (only if the owner asks for it)

The default keeps one click (merging the PR) before production, which is the owner's safety catch. If
they want production to follow every green push:
- add `"claude/**"` to production's condition in the workflow;
- or have Claude enable auto-merge on its PRs (GitHub tool `enable_pr_auto_merge`), with branch
  protection requiring the `check` job.

Confirm with them before turning this on.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Deploy fails at "SSH key" or `Permission denied (publickey)` | `OCI_*` secrets missing, or the public key isn't in `/home/deploy/.ssh/authorized_keys` | Owner adds the secrets or the key (Step 3) |
| SSH times out | Port 22 closed in the OCI Security List | Owner adds the ingress rule |
| Health check fails | The app crashed or `.env` is missing a variable | Read the "Build, start, health check" logs (they include the app logs); fix or ask for the variable |
| Site unreachable, but the health check passed | Ports 80/443 blocked by the Security List or iptables | Step 3, items 2 and 3 |
| HTTPS certificate errors | DNS doesn't point at the server yet, or `DOMAIN` is wrong | Fix DNS or the variable; Caddy retries by itself |
| Disk full | Old Docker images | Run `ops` with a cleanup, e.g. add `docker image prune -af` |

## What this file deliberately doesn't contain

No IP addresses, usernames, keys, passwords or tokens. They live in GitHub secrets and on the server
only. If any credential ever appears in a commit, chat or log, tell the owner straight away so they can
rotate it.
