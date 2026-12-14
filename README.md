# Deploying a Node.js App to AWS Lambda Web Functions (with GitHub Actions CI/CD)

This guide takes a Node.js (Express) app that already runs on your machine and makes it publicly accessible on **AWS Lambda Web Functions**. It also sets up **automatic deployment on every `git push`** through GitHub Actions.

Every step explains **what** to do, **why** it is needed, and **how to verify** it worked. Follow the steps in order.

> Reference implementation: this repository (`crud-api-web-function`). It is an Express + MongoDB Atlas users CRUD API.

---

## Table of Contents

1. [How it all fits together](#1-how-it-all-fits-together)
2. [Prerequisites](#2-prerequisites)
3. [Step 1 – Make the app Lambda-Web-Function ready](#step-1--make-the-app-lambda-web-function-ready)
4. [Step 2 – Test locally the way Lambda will run it](#step-2--test-locally-the-way-lambda-will-run-it)
5. [Step 3 – Push the code to GitHub](#step-3--push-the-code-to-github)
6. [Step 4 – Store the database secret in SSM Parameter Store](#step-4--store-the-database-secret-in-ssm-parameter-store)
7. [Step 5 – Let GitHub log in to AWS (OIDC)](#step-5--let-github-log-in-to-aws-oidc)
8. [Step 6 – Add the GitHub Actions workflow](#step-6--add-the-github-actions-workflow)
9. [Step 7 – First deployment](#step-7--first-deployment)
10. [Step 8 – Let the function read the secret (execution role)](#step-8--let-the-function-read-the-secret-execution-role)
11. [Step 9 – Verify the live API](#step-9--verify-the-live-api)
12. [Day-to-day workflow](#day-to-day-workflow)
13. [Where to find everything in the AWS Console](#where-to-find-everything-in-the-aws-console)
14. [Troubleshooting](#troubleshooting)
15. [Security checklist](#security-checklist)
16. [Cost notes and clean-up](#cost-notes-and-clean-up)

---

## 1. How it all fits together

```
 Developer ──git push──▶ GitHub repo
                             │
                             ▼
                  GitHub Actions workflow
                  ├─ build: install, syntax check, local smoke test
                  └─ deploy:
                       │ 1. logs in to AWS via OIDC (no stored keys)
                       │ 2. aws lambda-web deploy
                       ▼
      S3 bucket (versioned) ◀── code zip uploaded
                       │
                       ▼
   Lambda Web Function ── new immutable revision ── public HTTPS URL
        │
        │ at runtime: reads the MONGO_URI parameter
        ▼
   SSM Parameter Store (SecureString) ──▶ MongoDB Atlas
```

**What a Lambda Web Function is.** It is a Lambda mode that runs an ordinary web server. Your Express app calls `app.listen()` exactly as it does locally, and AWS gives it a public HTTPS URL. You don't need API Gateway or handler wrappers such as `serverless-http`. You pay per request, and it scales to zero when idle.

**Key facts that shape this guide:**

| Fact | Consequence for you |
|---|---|
| The runtime starts `index.js` at the **root** of your package | Your entry file must be `index.js` in the project root |
| The app must listen on the host:port in env var `AWS_LAMBDA_HTTP_ENDPOINT` | You can't hard-code port 3000 |
| The server must be listening within **10 seconds** | Don't block startup on slow work such as connecting to the DB |
| Runtime `nodejs24.x`, architecture **arm64** | Avoid native modules built only for x86 |
| Code is delivered through a **versioned S3 bucket** | The CLI creates and uses the bucket for you |
| Each deploy creates an **immutable revision** | Easy history and rollback |
| AWS advises **against secrets in environment variables** | Store the DB URI in SSM Parameter Store |

---

## 2. Prerequisites

| Requirement | Why | How to check |
|---|---|---|
| Node.js **24+** locally | Matches the Lambda runtime, so local behaviour equals cloud behaviour | `node -v` |
| npm | Installs dependencies, creates `package-lock.json` (CI uses `npm ci`) | `npm -v` |
| Git | Version control and pushing to GitHub | `git --version` |
| GitHub account | Hosts the code and runs CI/CD | – |
| AWS account with admin access (or IAM permissions) | Creates IAM roles, SSM parameters, and the function | Can sign in to the console |
| A region that supports Lambda Web Functions | This guide uses **ap-south-1 (Mumbai)** | Shown at the top right of the console |
| MongoDB Atlas cluster (or any reachable DB) | The app's data store | Atlas → Database → Connect |
| Atlas **Network Access** allows `0.0.0.0/0` | Lambda has no fixed outbound IP unless you add a VPC and NAT | Atlas → Security → Network Access |
| *(Optional)* AWS CLI v2, latest | Only needed for manual or local deploys; CI installs it itself | `aws --version` |

> **Why `0.0.0.0/0` on Atlas?** Lambda calls come from changing AWS IP addresses. Access is still protected by the database username and password. For a fixed IP you'd need Lambda-in-VPC with a NAT Gateway, which costs extra.

---

## Step 1 – Make the app Lambda-Web-Function ready

**Purpose:** a normal Express app needs only three small changes to run as a Web Function.

### 1.1 Project layout

```
.
├── index.js                  ← entry point (MUST be at the root)
├── package.json
├── package-lock.json
├── .env.example              ← template, committed
├── .env                      ← real local secrets, NOT committed
├── .gitignore
├── .github/workflows/deploy.yml
└── src/
    ├── app.js                ← Express app (routes, middleware), no listen()
    ├── config/db.js          ← DB connection + secret loading
    ├── models/  controllers/  routes/  middlewares/
```

**Why separate `app.js` from `index.js`?** `app.js` only *builds* the app, and `index.js` *starts* it. This keeps the startup logic (port, shutdown) in one place.

### 1.2 `package.json`

```json
{
  "name": "crud-api-web-function",
  "version": "1.0.0",
  "type": "module",
  "main": "index.js",
  "engines": { "node": ">=24" },
  "scripts": {
    "dev": "node --watch index.js",
    "start": "node index.js",
    "check": "node --check index.js && find src -name '*.js' -exec node --check {} \\;"
  },
  "dependencies": {
    "@aws-sdk/client-ssm": "^3.0.0",
    "express": "^5.0.0",
    "mongoose": "^8.0.0"
  },
  "devDependencies": {
    "dotenv": "^16.0.0"
  }
}
```

- `"type": "module"` lets you use `import` syntax and top-level `await`.
- `dotenv` is a **devDependency**: it's used only locally, and CI deploys with `--omit=dev`, which keeps the package small.
- The `check` script is a cheap syntax gate used by CI.
- `@aws-sdk/client-ssm` reads the secret at runtime.

Run `npm install` so that `package-lock.json` exists and is committed. CI uses `npm ci`, which requires the lock file.

### 1.3 `index.js`: listen on the endpoint Lambda gives you

```js
import app from './src/app.js';
import { disconnectDB } from './src/config/db.js';

// On Lambda this env var exists; locally it does not.
const onLambda = Boolean(process.env.AWS_LAMBDA_HTTP_ENDPOINT);

// Load .env only on your machine (dotenv is not deployed).
if (!onLambda) await import('dotenv/config');

// Lambda gives "host:port". Locally fall back to localhost:3000.
const [host, port] = (process.env.AWS_LAMBDA_HTTP_ENDPOINT || 'localhost:3000').split(':');

const server = app.listen(Number(port), host, () => {
  console.log(`Server listening on http://${host}:${port} (${onLambda ? 'lambda' : 'local'})`);
});

// Lambda sends SIGTERM before shutting an environment down: close cleanly.
process.on('SIGTERM', () => {
  server.close(async () => {
    await disconnectDB();
    process.exit(0);
  });
});
```

**Why:** Lambda decides the host and port. If you listen anywhere else, the platform can't reach your server and every request fails. The SIGTERM handler closes DB connections so they don't leak in Atlas.

### 1.4 `src/config/db.js`: lazy connection and secret from SSM

```js
import mongoose from 'mongoose';
import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';

let connectionPromise = null;

async function getMongoUri() {
  // In AWS: the env var holds only the NAME of the parameter, not the secret.
  if (process.env.MONGO_URI_PARAM) {
    const ssm = new SSMClient({});
    const res = await ssm.send(new GetParameterCommand({
      Name: process.env.MONGO_URI_PARAM,
      WithDecryption: true,
    }));
    return res.Parameter.Value;
  }
  // Locally: plain value from .env
  if (process.env.MONGO_URI) return process.env.MONGO_URI;
  throw new Error('Set MONGO_URI (local) or MONGO_URI_PARAM (AWS)');
}

export function connectDB() {
  if (!connectionPromise) {
    mongoose.set('bufferCommands', false);
    connectionPromise = getMongoUri()
      .then((uri) => mongoose.connect(uri, { serverSelectionTimeoutMS: 5000, maxPoolSize: 10 }))
      .catch((err) => { connectionPromise = null; throw err; }); // allow retry
  }
  return connectionPromise;
}

export async function disconnectDB() {
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
}
```

**Why:**
- **Lazy connection.** The server starts instantly, which satisfies the 10-second rule. The DB connects on the first `/api` request.
- **Cached promise.** The connection is reused across requests while the environment stays warm.
- **Reset on error.** A failed attempt (wrong password, missing permission) doesn't stick; the next request retries.
- **SSM instead of an env var.** The secret never appears in the Lambda console, deploy logs, or GitHub.

### 1.5 `src/app.js`: health check and connect-before-API middleware

```js
import express from 'express';
import mongoose from 'mongoose';
import { connectDB } from './config/db.js';
import userRoutes from './routes/user.js';
import errorHandler from './middlewares/errorHandler.js';

const app = express();
app.use(express.json());

// Health check: no DB needed, used by CI to confirm the deploy is up.
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    runtime: process.env.AWS_LAMBDA_HTTP_ENDPOINT ? 'lambda-web-function' : 'local',
    db: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
  });
});

// Ensure DB is connected before any /api route runs.
app.use('/api', async (req, res, next) => {
  try { await connectDB(); next(); } catch (err) { next(err); }
});

app.use('/api/users', userRoutes);
app.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use(errorHandler);

export default app;
```

### 1.6 `.env.example`, `.env`, and `.gitignore`

`.env.example` (committed, no real password):
```
MONGO_URI=mongodb+srv://<user>:<password>@<cluster>.mongodb.net/<db_name>?retryWrites=true&w=majority
```

Copy it to `.env` and fill in real values for local development.

`.gitignore`:
```
node_modules
.env
```

**Why:** `.env` holds your password. If it's ever pushed, treat the password as leaked and rotate it in Atlas.

---

## Step 2 – Test locally the way Lambda will run it

**Purpose:** catch problems in seconds on your machine rather than minutes later in CI.

```bash
npm install
npm run check                                   # syntax OK?
npm run dev                                     # normal local run on :3000
curl http://localhost:3000/health
curl http://localhost:3000/api/users
```

Now simulate Lambda by setting the endpoint variable:

```bash
AWS_LAMBDA_HTTP_ENDPOINT=127.0.0.1:8080 MONGO_URI="$(grep MONGO_URI .env | cut -d= -f2-)" node index.js
# in another terminal:
curl http://127.0.0.1:8080/health
```

**Verify:**
- `/health` returns `{"status":"ok","runtime":"lambda-web-function",...}`.
- `/api/users` returns JSON from your DB.
- Pressing Ctrl+C (or sending `kill -TERM <pid>`) shuts the server down cleanly.

---

## Step 3 – Push the code to GitHub

**Purpose:** GitHub is the source of truth, and it triggers deployment.

1. On GitHub, go to **New repository**. Name it (e.g. `crud-api-web-function`), choose **Private**, and **don't** add a README or .gitignore (you already have them).
2. In your project folder:
   ```bash
   git init
   git add .
   git status            # make sure .env and node_modules are NOT listed
   git commit -m "Initial commit"
   git branch -M main
   git remote add origin https://github.com/<your-user>/<repo>.git
   git push -u origin main
   ```

**Verify:** the repo page shows your files, and `.env` is **not** among them.

> If you accidentally created a public repo, go to **Settings → General → Danger Zone → Change visibility → Private**.

---

## Step 4 – Store the database secret in SSM Parameter Store

**Purpose:** keep the DB password out of code, GitHub, and Lambda configuration. The function gets only the parameter's *name* and reads the value at runtime.

1. Open the AWS Console and set the region to **Asia Pacific (Mumbai) ap-south-1**. It must match your function's region.
2. Go to **Systems Manager → Parameter Store → Create parameter**.
3. Fill in:
   | Field | Value |
   |---|---|
   | Name | `/crud-api-web-function/MONGO_URI` |
   | Tier | Standard (free) |
   | Type | **SecureString** |
   | KMS key | `alias/aws/ssm` (default) |
   | Value | `mongodb+srv://<user>:<password>@<cluster>.mongodb.net/<db_name>?retryWrites=true&w=majority` |
4. Click **Create parameter**.

**Why a path-style name (`/app-name/KEY`)?** Permissions can then be granted to `parameter/crud-api-web-function/*`, which covers this app's secrets only.

**CLI alternative** (run in AWS CloudShell so the secret never sits in a local file):
```bash
read -s -p "Paste MONGO_URI: " U; echo
aws ssm put-parameter --region ap-south-1 \
  --name /crud-api-web-function/MONGO_URI --type SecureString --value "$U" --overwrite
unset U
```

**Verify:** the parameter is listed with type `SecureString`.

---

## Step 5 – Let GitHub log in to AWS (OIDC)

**Purpose:** GitHub Actions needs AWS permissions to deploy. **OIDC** lets GitHub obtain *temporary* credentials for each run, so you never store long-lived AWS access keys in GitHub.

### 5.1 Add GitHub as an identity provider (once per AWS account)

1. Go to **IAM → Identity providers → Add provider**.
2. Fill in:
   - Provider type: **OpenID Connect**
   - Provider URL: `https://token.actions.githubusercontent.com`
   - Audience: `sts.amazonaws.com`
3. Click **Add provider**.

If it already exists (from another project), skip this.

### 5.2 Create the deploy role

1. Go to **IAM → Roles → Create role → Web identity**.
2. Set Identity provider: `token.actions.githubusercontent.com`, Audience: `sts.amazonaws.com`.
3. Restrict it to your repository and branch (fill in the GitHub organization, repository, and branch `main`).
4. Permissions: **AdministratorAccess** is simplest while learning. For production, see the least-privilege note below.
5. Name: `github-actions-crud-api-web-function`, then click **Create role**.

### 5.3 Fix the trust policy (important)

GitHub now sends the token's `sub` (subject) claim with **numeric owner and repo IDs**:

```
repo:<owner>@<ownerId>/<repo>@<repoId>:ref:refs/heads/main
```

The console wizard may only add the old format (`repo:<owner>/<repo>:ref:refs/heads/main`). If only the old one is present, the deploy fails with *"Not authorized to perform sts:AssumeRoleWithWebIdentity"*. Include **both** formats.

**How to find the IDs:**
```bash
curl -s https://api.github.com/users/<owner> | grep '"id"'          # ownerId (first "id")
curl -s https://api.github.com/repos/<owner>/<repo> | grep -m1 '"id"' # repoId (private repo: use gh api or the GitHub UI)
```
(or `gh api repos/<owner>/<repo> --jq .id`)

Open the role → **Trust relationships → Edit trust policy**:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::<ACCOUNT_ID>:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
        },
        "StringLike": {
          "token.actions.githubusercontent.com:sub": [
            "repo:<owner>@<ownerId>/<repo>@<repoId>:ref:refs/heads/main",
            "repo:<owner>/<repo>:ref:refs/heads/main"
          ]
        }
      }
    }
  ]
}
```

**Why restrict `sub`?** Without it, **any** GitHub repository could assume your role and deploy into your account.

### 5.4 Save the role ARN as a GitHub secret

1. Copy the role ARN, e.g. `arn:aws:iam::<ACCOUNT_ID>:role/github-actions-crud-api-web-function`.
2. In GitHub, go to the repo → **Settings → Secrets and variables → Actions → New repository secret**.
3. Set Name `AWS_ROLE_ARN` and Value: the ARN.

**Verify:** `AWS_ROLE_ARN` appears under Repository secrets. The ARN isn't strictly secret, but storing it as one keeps the workflow file generic.

> **Least privilege (production):** instead of AdministratorAccess, grant only what the deploy needs: Lambda Web Functions actions, S3 access to the deployment bucket, and `iam:PassRole` (plus `iam:CreateRole`/`AttachRolePolicy` on first deploy only) for the execution role. Start with Admin, check CloudTrail for which actions were called, then tighten.

---

## Step 6 – Add the GitHub Actions workflow

**Purpose:** on every push to `main`, verify the code, deploy it, and prove it works.

Create `.github/workflows/deploy.yml`:

```yaml
name: CI/CD - Deploy to Lambda Web Function

on:
  push:
    branches: [main]
  workflow_dispatch:            # allows a manual "Run workflow" button

env:
  AWS_REGION: ap-south-1
  FUNCTION_NAME: crud-api-web-function
  MONGO_URI_PARAM: /crud-api-web-function/MONGO_URI

permissions:
  id-token: write               # REQUIRED for OIDC
  contents: read

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: npm
      - run: npm ci
      - run: npm run check
      - name: Smoke test (simulate Lambda endpoint)
        run: |
          AWS_LAMBDA_HTTP_ENDPOINT=127.0.0.1:8080 node index.js &
          sleep 3
          curl -fsS http://127.0.0.1:8080/health

  deploy:
    needs: build                # deploy only if build passes
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: npm

      - name: Install production dependencies only
        run: npm ci --omit=dev

      - name: Update AWS CLI (lambda-web commands need a recent version)
        run: |
          curl -sSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o awscliv2.zip
          unzip -q awscliv2.zip
          sudo ./aws/install --update
          rm -rf aws awscliv2.zip
          aws --version

      - name: Configure AWS credentials (OIDC)
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ secrets.AWS_ROLE_ARN }}
          aws-region: ${{ env.AWS_REGION }}

      - name: Deploy
        id: deploy
        run: |
          aws lambda-web deploy \
            --name "$FUNCTION_NAME" \
            --code . \
            --create \
            --runtime nodejs24.x \
            --timeout-seconds 30 \
            --env NODE_ENV=production \
            --env MONGO_URI_PARAM="$MONGO_URI_PARAM" \
            --no-cli-pager | tee /tmp/deploy.log
          URL=$(grep -oE 'https://[a-zA-Z0-9.-]+\.on\.aws' /tmp/deploy.log | head -1)
          echo "url=$URL" >> "$GITHUB_OUTPUT"
          echo "Deployed to: $URL"

      - name: Smoke test live endpoint
        run: |
          URL="${{ steps.deploy.outputs.url }}"
          for i in 1 2 3 4 5 6; do
            curl -fsS "$URL/health" && break
            echo "waiting..."; sleep 5
          done
          curl -fsS "$URL/api/users" > /dev/null
          echo "Live API OK: $URL"
```

**What each part does:**

| Part | Purpose |
|---|---|
| `permissions: id-token: write` | Allows the job to request an OIDC token. Without it, the AWS login fails |
| `build` job | Fails fast on syntax errors or a server that won't start, *before* touching AWS |
| `npm ci --omit=dev` | Clean, reproducible install with no dev tools, giving a smaller bundle and faster cold start |
| Update AWS CLI | `lambda-web` is a new command group and may be missing from the runner's preinstalled CLI |
| `aws lambda-web deploy --create` | Zips the folder, uploads it to the versioned S3 bucket, creates the function (first run) or a new revision (later runs) |
| `--env MONGO_URI_PARAM=...` | Passes only the **name** of the secret, never its value |
| Smoke test | A green pipeline means the live API actually works, not just that the upload succeeded |

Commit and push:
```bash
git add .github/workflows/deploy.yml
git commit -m "Add CI/CD workflow"
git push
```

---

## Step 7 – First deployment

The push triggers the workflow. Watch it under **GitHub → Actions**.

On the **first** run, `aws lambda-web deploy --create` automatically creates:

| Resource | Name pattern | Purpose |
|---|---|---|
| S3 bucket (versioned) | `awscli-lambdaweb-<accountId>-<region>-an` | Stores each code bundle |
| Execution role | `awscli-lambdaweb-<function-name>` | Identity the **running app** uses |
| Web Function | `crud-api-web-function` | Your app, with a public `https://….on.aws` URL |

> A deploy-log warning that some hidden paths were skipped (`.github`, `node_modules/.bin`, …) is normal and harmless.

**Expected first-run result:** the deploy step succeeds, `/health` passes, and then **`/api/users` fails with 500**, so the job turns red. That's expected: the execution role has just been created and isn't yet allowed to read the SSM secret. The next step fixes it.

---

## Step 8 – Let the function read the secret (execution role)

**Purpose:** there are **two different roles**:
- `github-actions-…` is used by **GitHub to deploy** (Step 5).
- `awscli-lambdaweb-…` is used by **your running app**. This role needs to read SSM.

1. Go to **IAM → Roles → `awscli-lambdaweb-crud-api-web-function` → Add permissions → Create inline policy → JSON**.
2. Paste (replace `<ACCOUNT_ID>`):
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Sid": "ReadMongoUriParameter",
         "Effect": "Allow",
         "Action": "ssm:GetParameter",
         "Resource": "arn:aws:ssm:ap-south-1:<ACCOUNT_ID>:parameter/crud-api-web-function/*"
       },
       {
         "Sid": "DecryptViaSSM",
         "Effect": "Allow",
         "Action": "kms:Decrypt",
         "Resource": "*",
         "Condition": {
           "StringEquals": { "kms:ViaService": "ssm.ap-south-1.amazonaws.com" }
         }
       }
     ]
   }
   ```
3. Click **Next**, name it `read-mongo-uri-from-ssm`, then click **Create policy**.

**Why both statements?** `ssm:GetParameter` fetches the value, but SecureStrings are encrypted with KMS, so the role also needs `kms:Decrypt`. The `kms:ViaService` condition allows decryption *only* through SSM.

4. Re-run the pipeline: **GitHub → Actions → failed run → Re-run jobs → Re-run failed jobs**.

You don't need to redeploy code. The app reads the secret on the next DB call, and the cached failure resets automatically (Step 1.4).

---

## Step 9 – Verify the live API

Get the URL from the deploy log ("Deployed to: …") or from the Lambda console.

```bash
URL=https://<your-id>.lambda-web.ap-south-1.on.aws

curl $URL/health
# {"status":"ok","runtime":"lambda-web-function","db":"connected"}

curl $URL/api/users                                   # list → 200

curl -X POST $URL/api/users -H "Content-Type: application/json" \
     -d '{"name":"Test User","email":"test@example.com","age":30}'   # create → 201

curl $URL/api/users/<id>                              # get → 200
curl -X PUT $URL/api/users/<id> -H "Content-Type: application/json" -d '{"age":31}'  # update → 200
curl -X DELETE $URL/api/users/<id>                    # delete → 204
```

**Done when:**
- [ ] The GitHub Actions run is green (build ✔ and deploy ✔)
- [ ] `/health` shows `"runtime":"lambda-web-function"`
- [ ] All CRUD calls return the expected status codes
- [ ] The URL works from any browser or network (it's public)

---

## Day-to-day workflow

```bash
# edit code
npm run dev          # test locally
git add . && git commit -m "Describe change"
git push             # → CI builds, deploys a new revision, smoke-tests it
```

- **New secret or config value:** add a new SSM parameter under `/crud-api-web-function/…`, plus a new `--env XYZ_PARAM=...` line in the workflow.
- **Changing the DB password:** update the SSM parameter (`--overwrite`). Running environments keep the old cached connection until they recycle; push any commit (or re-run the workflow) to force a fresh revision.
- **Rollback:** `git revert <bad-commit> && git push`, or point the endpoint to an earlier revision in the console.

---

## Where to find everything in the AWS Console

Region: **Asia Pacific (Mumbai)**.

| What | Where |
|---|---|
| The function, URL, revisions, logs | **Lambda → Web functions → crud-api-web-function** (separate from the normal "Functions" list) |
| Application logs | Function page → Monitoring → View CloudWatch logs |
| Secret | **Systems Manager → Parameter Store → /crud-api-web-function/MONGO_URI** |
| Code bundles | **S3 → awscli-lambdaweb-<accountId>-ap-south-1-an** |
| App's permissions | **IAM → Roles → awscli-lambdaweb-crud-api-web-function** |
| CI's permissions | **IAM → Roles → github-actions-crud-api-web-function** |

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `Not authorized to perform sts:AssumeRoleWithWebIdentity` | Trust policy `sub` doesn't match the new ID-based format, or a wrong repo/branch | Add both `sub` formats (Step 5.3). Confirm the push was to `main` |
| `Credentials could not be loaded` | Missing `permissions: id-token: write`, or the `AWS_ROLE_ARN` secret is missing or misspelled | Check the workflow header and the repo secrets |
| `aws: error: argument command: Invalid choice … lambda-web` | Old AWS CLI on the runner | Keep the "Update AWS CLI" step |
| `/health` OK but `/api/*` returns **500** | The app can't get the DB URI or can't reach the DB | Check the CloudWatch logs for the real error (see the next rows) |
| Logs: `AccessDeniedException … ssm:GetParameter` | Execution role lacks SSM or KMS permission | Step 8 |
| Logs: `ParameterNotFound` | Parameter missing, misnamed, or in the **wrong region** | Create it in the same region as the function, with an exact name |
| Logs: `bad auth : authentication failed` | Wrong DB user or password in the parameter | Update the parameter value. URL-encode special characters in the password (`@`→`%40`, `#`→`%23`) |
| Logs: `Server selection timed out` | Atlas Network Access blocks Lambda | Allow `0.0.0.0/0` in Atlas Network Access |
| Function fails to start / init timeout | App not listening within 10 s, or listening on the wrong port | Listen on `AWS_LAMBDA_HTTP_ENDPOINT`. Don't connect to the DB before `listen()` |
| `Cannot find module` at runtime | Package needed at runtime is in `devDependencies`, or the entry isn't `index.js` at the root | Move it to `dependencies`. Keep `index.js` at the root |
| `npm ci` fails in CI | `package-lock.json` not committed, or out of sync | Run `npm install` locally, commit the lock file |
| Smoke test exit code 22 | `curl -f` got an HTTP error (4xx/5xx) | Open the failing URL yourself and read the logs |

---

## Security checklist

- [ ] `.env` is in `.gitignore` and was never committed
- [ ] DB URI lives only in SSM as a **SecureString**
- [ ] No AWS access keys in GitHub (OIDC only)
- [ ] Trust policy limited to **this repo + `main` branch**
- [ ] Execution role reads only `parameter/crud-api-web-function/*`
- [ ] GitHub repository is **Private** (if the code shouldn't be public)
- [ ] Replace AdministratorAccess on the deploy role with least privilege before production
- [ ] If a password was ever pasted into chat, logs, or a commit, **rotate it** in Atlas and update SSM
- [ ] Remember the API is public: add authentication (API key, JWT, etc.) before storing real user data

---

## Cost notes and clean-up

Typical learning or test usage stays within or close to the free tier: Lambda requests and compute, the SSM Standard parameter (free), S3 storage of small zips (cents), and CloudWatch logs (small).

**To delete everything:**
1. Lambda → Web functions → `crud-api-web-function` → **Delete**
2. S3 → empty and delete the `awscli-lambdaweb-…` bucket (versioned: also delete all versions)
3. Systems Manager → Parameter Store → delete `/crud-api-web-function/MONGO_URI`
4. IAM → Roles → delete `awscli-lambdaweb-crud-api-web-function` and `github-actions-crud-api-web-function`
5. CloudWatch → Log groups → delete the function's log group
6. GitHub → disable or delete the workflow, and remove the `AWS_ROLE_ARN` secret