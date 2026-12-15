# Onboarding — interaction-mining (agent-integ-proto)

Get the ODIM Next.js app running locally to help develop agent runs (an AI agent carries out a task on an app or website and records each step).

## Prerequisites

- **Node 22.x** (the repo requires `>=22.13.0 <23`) and npm
- Access to the shared **MongoDB Atlas** dev database — ask a lab admin to add you (see below)

## Setup

1. Clone and check out the branch:
   ```bash
   git clone https://github.com/datadrivendesign/interaction-mining.git
   cd interaction-mining
   git checkout agent-integ-proto
   npm install
   ```

2. Create your env file from the template:
   ```bash
   cp .env.example .env.local
   ```

3. Fill in `.env.local`. Which values come from where:

   | Variable | Where it comes from |
   |---|---|
   | `DATABASE_URL` | A lab admin will send you database credentials through a secure channel. |
   | `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Create your own free Google OAuth client — see [Creating your Google OAuth credentials](#creating-your-google-oauth-credentials) below. |
   | `AUTH_SECRET` | Generate your own — see [Generating your AUTH_SECRET](#generating-your-auth_secret) below. |
   | `AUTH_URL`, `NEXT_PUBLIC_DEPLOYMENT_URL`, `AUTH_TRUST_HOST`, `_AWS_REGION`, `USE_MINIO_STORE` | For local dev: `http://localhost:3000` for both URLs, `AUTH_TRUST_HOST=true`, any region such as `us-east-1` (the S3 client needs one even without AWS), and `USE_MINIO_STORE=false`. |
   | `NEXT_PUBLIC_AGENT_RUNS`, `AGENT_RUNS_ALLOWED_EMAILS` | Set `NEXT_PUBLIC_AGENT_RUNS=true` to turn agent runs on, and put your Google address in `AGENT_RUNS_ALLOWED_EMAILS` (comma-separated; admins get in without it). Restart `npm run dev` after changing them. |
   | `AGENT_RUNS_WORKER_TOKEN` | Only if you run a dcc-worker against your local app: any random value of at least 32 characters (`openssl rand -hex 32`), set the same on the worker. Without it the worker API refuses every call. |
   | Everything else (`_AWS_*` storage, CloudFront, `MINIO_ENDPOINT`) | Leave empty. Screenshot upload/display won't work without object storage (run `install.sh` for local MinIO if you need it), and agent runs stay queued until a dcc-worker claims them — both are fine for developing the agent-run request flow. |

## Generating your AUTH_SECRET

`AUTH_SECRET` is the random key Auth.js uses to encrypt session tokens. It's personal to your machine — generate it yourself, don't copy anyone else's. Any of these works:

- **Easiest (any OS, from the repo folder):**
  ```bash
  npx auth secret
  ```
  This generates a secret and appends it to `.env.local` for you (check the file afterwards — remove any duplicate `AUTH_SECRET` lines so only one remains).

- **macOS / Linux / Git Bash:**
  ```bash
  openssl rand -base64 32
  ```
  Copy the output into `.env.local` as `AUTH_SECRET=<output>`.

- **Windows PowerShell (no openssl needed):**
  ```powershell
  [Convert]::ToBase64String((1..32 | ForEach-Object { Get-Random -Maximum 256 }))
  ```
  Copy the output into `.env.local` as `AUTH_SECRET=<output>`.

Any random ~32-byte base64 string is fine. If you ever change it, everyone's local sessions just get logged out — nothing else breaks.

## Creating your Google OAuth credentials

The app signs users in with Google via Auth.js. You need your own (free) OAuth client from Google Cloud Console — takes about 5 minutes:

1. **Create a project.** Go to [console.cloud.google.com](https://console.cloud.google.com/), sign in with your Google account, and create a new project (top-left project picker → **New Project**). Name it anything, e.g. `odim-dev`.

2. **Configure the consent screen.** Go to **APIs & Services → OAuth consent screen** (Google may route you to "Google Auth Platform" — same thing):
   - User type: **External**, then **Create**.
   - Fill in only the required fields: app name (e.g. `ODIM Local Dev`), your email as user support email and developer contact. Skip logos, scopes, and everything optional — **Save and Continue** through the steps.
   - Under **Test users** (or **Audience → Test users**), click **Add users** and add **your own Google email**. While the app is in "Testing" status, only listed test users can sign in — this is all you need for local dev; do not publish the app.

3. **Create the OAuth client.** Go to **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**
   - Name: anything, e.g. `odim-localhost`
   - **Authorized JavaScript origins:** `http://localhost:3000`
   - **Authorized redirect URIs:** `http://localhost:3000/api/auth/callback/google` (must match exactly)
   - Click **Create**.

4. **Copy the credentials.** A dialog shows your **Client ID** (ends in `.apps.googleusercontent.com`) and **Client secret**. Put them in `.env.local`:
   ```
   GOOGLE_CLIENT_ID=<your client id>
   GOOGLE_CLIENT_SECRET=<your client secret>
   ```
   Restart `npm run dev` if it was running.

Common sign-in errors and what they mean:
- **`Error 403: access_denied`** — your Google account isn't in the consent screen's test-user list (step 2).
- **`Error 400: redirect_uri_mismatch`** — the redirect URI in step 3 doesn't exactly match `http://localhost:3000/api/auth/callback/google` (check for a trailing slash or `https`).

## Run it

```bash
npm run dev
```

Then open http://localhost:3000. Sign in with Google, then visit:

- **/agent-runs** — the form to start a new agent run (this branch)
- **/dashboard** — includes your list of agent runs (this branch)

## Gotchas we already hit

- `_AWS_REGION` **must be non-empty** (any region string, e.g. `us-east-1`) even if you're not using AWS — an empty value crashes every page that imports the S3 client with `Error: Region is missing`.
- If you see `SCRAM failure: bad auth`, your Atlas username/password is wrong or still deploying — reset it in Atlas Database Access and wait for the "deploying changes" banner to clear.
- If you change `DATABASE_URL` while `npm run dev` is running, **restart the dev server** — the Prisma client caches the connection string from startup.

## Where the agent-run code lives

- `src/app/(signed-in)/agent-runs/` — request form, and `[agentRunId]/` for one run
- `src/app/(signed-in)/dashboard/components/agent-run-list.tsx` — dashboard list
- `src/lib/actions/agent-run.ts` — server actions
- `src/app/api/agent-runs/worker/` and `src/lib/agent-runs/` — the API the dcc-worker pulls runs from (claim, heartbeat, release, upload links, complete)
- `scripts/dcc-worker/` — the worker itself, which runs on the lab Mac; see its README
- `src/lib/auth/lab-access.ts`, `isLabMember` in `src/lib/auth/roles.ts` — lab-only access
- `prisma/schema.prisma` — AgentRun model

Read `AGENTS.md` before making application changes — the repo uses a plan-first protocol for app-behavior changes.
