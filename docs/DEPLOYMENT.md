# Production deployment

`.github/workflows/deploy.yml` deploys the existing production resources from `master`:

| Component | Target | Deployed when |
|---|---|---|
| Backend (`server/`) | Cloud Run service `CLOUD_RUN_SERVICE` | `server/src`, `server/package*.json`, `server/Dockerfile` or `server/.dockerignore` changed |
| Frontend | Firebase Hosting site `FIREBASE_HOSTING_SITE` | `src/`, `public/`, `package*.json`, `vue.config.js`, `csp.config.js`, `babel.config.js`, `jsconfig.json`, `.browserslistrc` or `firebase.json` changed |
| Firestore rules | `firestore.rules` | `firestore.rules` or `firebase.json` changed |

It creates no infrastructure. Manga files, Firestore data, the stored GitHub PAT, the Discord
webhook, the image access key and gateway URLs are never touched.

## Enabling it

Deployment is gated until the first manual release has been verified.

1. **Manual release:** Actions → *Deploy production* → *Run workflow* on `master`, target `all`.
   Targets: `all`, `changed` (compared with the previous push), `backend`, `frontend`, `firestore-rules`.
2. Verify: sign in with Google on the site, open a cloud image and a document page, and check the
   run's smoke tests passed.
3. **Turn on automatic releases:** Settings → Secrets and variables → Actions → Variables →
   `PRODUCTION_AUTO_DEPLOY` = `true`. Pushes to `master` then deploy only the changed components.
   Delete the variable (or set it to anything else) to turn them off again.

Optional: Settings → Environments → `production` (created by the first run) → *Required reviewers*,
to approve each release before it touches Google Cloud.

### Repository variables

Already set: `GCP_PROJECT_ID`, `GCP_REGION`, `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_DEPLOY_SERVICE_ACCOUNT`,
`CLOUD_RUN_SERVICE`, `FIREBASE_HOSTING_SITE`, `VUE_APP_FIREBASE_*`, `VUE_APP_BACKEND_URL`.

| New variable | Default | Purpose |
|---|---|---|
| `PRODUCTION_AUTO_DEPLOY` | unset (off) | `true` deploys on push to `master` |
| `ARTIFACT_REGISTRY_REPOSITORY` | `cloud-run-source-deploy` | Docker repository in `GCP_REGION` for backend images |

The `VUE_APP_FIREBASE_*` values are public Firebase client identifiers, not secrets. No secret is stored
in GitHub: authentication is Workload Identity Federation, with short-lived tokens issued per job.

## What a release does

1. **plan** decides what to deploy.
2. **validate** runs lint, frontend, CLI and backend tests, and the production build. It then
   checks the built CSP and scans the bundle for anything that looks like a credential. If anything
   fails, nothing is deployed. The built `dist` is the artifact that gets deployed.
3. **backend**
   - Builds the image in GitHub Actions, with a layer cache and no Cloud Build, and pushes
     `REGION-docker.pkg.dev/PROJECT/REPO/SERVICE:<commit>`.
   - Deploys it as a new revision **with no traffic**, passing only `--image`. Environment variables,
     secret bindings, the runtime service account, ingress and authentication, CPU, memory,
     concurrency, timeout and min/max instances all stay as configured.
   - Smoke-tests that revision on its private tag URL, moves 100% of traffic to it, and smoke-tests
     production.
   - If anything fails after traffic has moved, it is sent back to the previous revision.
4. **frontend** waits for the backend. It records the live Hosting version, deploys `dist`, and
   smoke-tests the live site: CSP, bundles and the Firebase auth handler. It restores the previous
   version if the smoke test fails.
5. **firestore-rules** deploys `firestore.rules`.

Only one production run happens at a time (`concurrency: production-deploy`). A newer run waits
rather than cancelling one that is in progress.

### Health and smoke tests

Cloud Run's front end reserves some paths ending in `z`, so `/healthz` gets a Google 404 before it
ever reaches the container. The backend answers on **`/health`** (`{"ok":true,"revision":"<name>"}`);
`/healthz` remains for local use. `tools/smoke.mjs` is read-only and sends no credentials:

```bash
node tools/smoke.mjs --backend https://<backend>                       # /health, application 401s
node tools/smoke.mjs --hosting https://<site>.web.app --backend https://<backend> \
  --auth-domain <project>.firebaseapp.com                              # CSP, bundles, auth handler
```

## Rollback

**Backend:** traffic moves between revisions; nothing is rebuilt.
```bash
gcloud run revisions list --service facaccimo-backend --region us-east1 --limit 10
gcloud run services update-traffic facaccimo-backend --region us-east1 --to-revisions <REVISION>=100
```
Or rerun *Deploy production* from an older commit (Run workflow → choose the commit's branch/tag).

**Frontend:** Firebase console → Hosting → release history → *Rollback*, or:
```bash
npx firebase-tools hosting:clone facaccimo-and-imgs-52763:@<VERSION_ID> facaccimo-and-imgs-52763:live --project facaccimo-and-imgs
```
Each run's summary records the backend revision and Hosting version that were live before it.

### Partial deployments

| What happened | State | Recovery |
|---|---|---|
| validate failed | Nothing changed | Fix and push or rerun |
| Backend failed before traffic moved | Old revision serves; the new one is idle with no traffic | Nothing needed; frontend was skipped |
| Backend failed after traffic moved | Rolled back automatically | Check the run summary; roll back by hand if the rollback step failed |
| Backend released, frontend failed | New backend, old frontend (restored) | The backend API is backward compatible within a release. Rerun with target `frontend`, or roll the backend back if the old frontend needs the old API |
| Rules failed | App unaffected (browsers never use Firestore directly) | Rerun with target `firestore-rules` |

Cancelling a run mid-backend leaves traffic where it was at that moment. Check it with
`gcloud run services describe facaccimo-backend --region us-east1 --format='yaml(status.traffic)'`.

## IAM: deployment service account

The workflow needs exactly the following. Cloud Build isn't used, so no Cloud Build or source-bucket
roles are needed.

| Role | Scope | Why |
|---|---|---|
| `roles/run.developer` | project | Deploy revisions, move traffic, manage tags (cannot change IAM) |
| `roles/iam.serviceAccountUser` | the **runtime** service account only | A revision runs as that account |
| `roles/artifactregistry.writer` | the Docker repository only | Push backend images |
| `roles/firebasehosting.admin` | project | Deploy, read and restore Hosting versions |
| `roles/firebaserules.admin` | project | Deploy Firestore rules |
| `roles/serviceusage.serviceUsageConsumer` | project | Firebase CLI API calls as this account |

Audit in Cloud Shell (read-only):

```bash
PROJECT=facaccimo-and-imgs REGION=us-east1 SERVICE=facaccimo-backend
DEPLOY_SA=<value of GCP_DEPLOY_SERVICE_ACCOUNT>
RUNTIME_SA=$(gcloud run services describe $SERVICE --region $REGION --project $PROJECT --format='value(spec.template.spec.serviceAccountName)')
echo "runtime: $RUNTIME_SA"
# Project roles held by the deploy account (look for anything broader than the table above: owner, editor, run.admin, cloudbuild.*, storage.admin, secretmanager.*)
gcloud projects get-iam-policy $PROJECT --flatten='bindings[].members' --filter="bindings.members:serviceAccount:$DEPLOY_SA" --format='value(bindings.role)'
# Who may act as the runtime account, and who may impersonate the deploy account
gcloud iam service-accounts get-iam-policy $RUNTIME_SA --project $PROJECT
gcloud iam service-accounts get-iam-policy $DEPLOY_SA --project $PROJECT
# Docker repository, and the Workload Identity provider's repository restriction
gcloud artifacts repositories list --location $REGION --project $PROJECT
gcloud iam workload-identity-pools providers describe <PROVIDER_ID> --workload-identity-pool <POOL_ID> --location global --project $PROJECT --format='value(attributeCondition)'
# No user-managed keys should exist for the deploy account
gcloud iam service-accounts keys list --iam-account $DEPLOY_SA --managed-by user --project $PROJECT
```

Grant only what is missing:

```bash
gcloud projects add-iam-policy-binding $PROJECT --member serviceAccount:$DEPLOY_SA --role roles/run.developer --condition None
gcloud iam service-accounts add-iam-policy-binding $RUNTIME_SA --project $PROJECT --member serviceAccount:$DEPLOY_SA --role roles/iam.serviceAccountUser
gcloud projects add-iam-policy-binding $PROJECT --member serviceAccount:$DEPLOY_SA --role roles/firebasehosting.admin --condition None
gcloud projects add-iam-policy-binding $PROJECT --member serviceAccount:$DEPLOY_SA --role roles/firebaserules.admin --condition None
gcloud projects add-iam-policy-binding $PROJECT --member serviceAccount:$DEPLOY_SA --role roles/serviceusage.serviceUsageConsumer --condition None
# Docker repository: create it only if the list above does not show cloud-run-source-deploy
gcloud artifacts repositories create cloud-run-source-deploy --repository-format docker --location $REGION --project $PROJECT
gcloud artifacts repositories add-iam-policy-binding cloud-run-source-deploy --location $REGION --project $PROJECT --member serviceAccount:$DEPLOY_SA --role roles/artifactregistry.writer
```

The provider's `attributeCondition` should restrict tokens to this repository, for example
`assertion.repository == 'manga-bckp/facaccimo'`. If the deploy account already holds broader roles,
such as `roles/editor`, `roles/run.admin` or Cloud Build roles from earlier source deploys, remove
them once a release has succeeded with the roles above:
`gcloud projects remove-iam-policy-binding $PROJECT --member serviceAccount:$DEPLOY_SA --role <ROLE>`.

## Costs

- No Cloud Build minutes: images are built on GitHub's runners and reuse a layer cache, so an
  unchanged dependency layer isn't rebuilt. npm downloads are cached too.
- Only changed components are deployed; documentation-only pushes deploy nothing.
- Scale to zero is unchanged. A revision with no traffic costs nothing.
- Artifact Registry storage is the only new cost: about 150 MB per backend image. Keep the newest
  10 images, which is enough for rollback (a revision cannot start once its image is deleted):

```bash
cat > cleanup.json <<'EOF'
[{"name":"keep-recent","action":{"type":"Keep"},"mostRecentVersions":{"keepCount":10}},
 {"name":"delete-old","action":{"type":"Delete"},"condition":{"olderThan":"2592000s"}}]
EOF
gcloud artifacts repositories set-cleanup-policies cloud-run-source-deploy --location us-east1 --project facaccimo-and-imgs --policy cleanup.json --no-dry-run
```

That stays within Artifact Registry's 0.5 GB free tier for about three images, and beyond that
costs around US$0.10 per GB per month.
