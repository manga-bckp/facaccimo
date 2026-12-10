# Infrastructure setup

Everything runs in the existing project `facaccimo-and-imgs`:

| Piece | Service | Notes |
| --- | --- | --- |
| Frontend | Firebase Hosting | Static build from `dist/`. Contains no credentials. |
| Management sign-in | Firebase Authentication (Google) | The backend checks every request against an allowlist. |
| Images | Private Cloud Storage bucket | Public access prevention is enforced and access is uniform bucket-level. |
| Backend | Cloud Run service `facaccimo-backend` (`server/`) | Runs the management API and the read-only image gateway. Scales to zero. |
| Image key | Secret Manager `FACACCIMO_IMAGE_ACCESS_KEY` | Mounted into Cloud Run as an env var. Never sent to the browser. |

Run the commands below in Google Cloud Shell. **Inspect** commands only read state. **Modify** commands change it, so read each one before running it.

```bash
PROJECT=facaccimo-and-imgs
REGION=us-east1
BUCKET=kanashii-images   # replace with your existing bucket if you have one
SA=facaccimo-backend@$PROJECT.iam.gserviceaccount.com
gcloud config set project $PROJECT
```

## 1. Inspect what exists (read-only)

```bash
gcloud projects describe $PROJECT
gcloud billing projects describe $PROJECT
gcloud services list --enabled
gcloud storage buckets list --format="table(name,location,public_access_prevention,uniform_bucket_level_access)"
gcloud secrets describe FACACCIMO_IMAGE_ACCESS_KEY
gcloud secrets versions list FACACCIMO_IMAGE_ACCESS_KEY
gcloud run services list
gcloud iam service-accounts list
firebase hosting:sites:list --project $PROJECT
```

If a bucket for images already exists, set `BUCKET` to it and skip the creation step in section 3. Run the settings and IAM steps anyway.

## 2. Enable required APIs (modify)

These APIs have no standing cost by themselves:

```bash
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com storage.googleapis.com iamcredentials.googleapis.com \
  identitytoolkit.googleapis.com firebasehosting.googleapis.com firestore.googleapis.com
```

## 3. Private bucket (modify)

```bash
gcloud storage buckets create gs://$BUCKET --location=$REGION \
  --uniform-bucket-level-access --public-access-prevention   # skip if it exists
gcloud storage buckets update gs://$BUCKET --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets update gs://$BUCKET --cors-file=server/bucket-cors.json
```

`server/bucket-cors.json` lets the Facaccimo origins send resumable uploads directly to Cloud Storage. Downloads go through the gateway, never straight from the bucket.

Optional: clean up incomplete multipart uploads after 7 days. Resumable uploads expire on their own after 7 days.

```bash
cat > /tmp/lifecycle.json <<'EOF'
{"rule":[{"action":{"type":"AbortIncompleteMultipartUpload"},"condition":{"age":7}}]}
EOF
gcloud storage buckets update gs://$BUCKET --lifecycle-file=/tmp/lifecycle.json
```

## 4. Service account with least privilege (modify)

```bash
gcloud iam service-accounts create facaccimo-backend --display-name="Facaccimo backend"
gcloud storage buckets add-iam-policy-binding gs://$BUCKET \
  --member=serviceAccount:$SA --role=roles/storage.objectUser
gcloud secrets add-iam-policy-binding FACACCIMO_IMAGE_ACCESS_KEY \
  --member=serviceAccount:$SA --role=roles/secretmanager.secretAccessor
```

These grants are scoped to the one bucket and the one secret, not to the whole project. The service account holds no key files. Cloud Run supplies its credentials.

## 5. Firebase Authentication (console)

1. In the Firebase console, go to **Authentication → Sign-in method**, enable **Google**, and leave the others disabled.
2. Under **Authentication → Settings → Authorized domains**, keep `facaccimo-and-imgs-52763.web.app`, `facaccimo-and-imgs-52763.firebaseapp.com` and `facaccimo-and-imgs.firebaseapp.com`. Add `localhost` for development only.
3. Under **Project settings → Your apps**, register a Web app if none exists. Copy `apiKey` and `appId` into `.env.production.local` (from `.env.example`). These are public identifiers, not secrets.

Anyone with a Google account can sign in. Signing in grants nothing: the backend authorizes only the Firebase UIDs in `ADMIN_UIDS`. E-mail addresses are not used for authorization.

## 6. Firestore, credential secrets and IAM (modify, before the first deploy)

The backend keeps the GitHub token and Discord webhook in Secret Manager and never returns them to the browser.
Create the secrets empty; the app adds the first version when you save a token in Settings.

```bash
gcloud firestore databases describe >/dev/null 2>&1 || gcloud firestore databases create --location=$REGION --type=firestore-native
for S in FACACCIMO_GITHUB_PAT FACACCIMO_DISCORD_WEBHOOK; do
  gcloud secrets describe $S >/dev/null 2>&1 || gcloud secrets create $S --replication-policy=automatic
  for R in roles/secretmanager.secretAccessor roles/secretmanager.secretVersionAdder roles/secretmanager.secretVersionManager; do
    gcloud secrets add-iam-policy-binding $S --member=serviceAccount:$SA --role=$R --condition=None >/dev/null
  done
done
gcloud projects add-iam-policy-binding $PROJECT --member=serviceAccount:$SA --role=roles/datastore.user
# Signed URLs (SIGNED_URLS=1): the service account signs as itself.
gcloud iam service-accounts add-iam-policy-binding $SA --member=serviceAccount:$SA --role=roles/iam.serviceAccountTokenCreator
```

All commands above are idempotent: running them again changes nothing. IAM bindings must exist before `SIGNED_URLS=1` is deployed, otherwise signing fails.

Deploy the Firestore rules (deny all client access; only the backend reads and writes):

```bash
firebase deploy --only firestore:rules --project $PROJECT
```

## 7. Deploy the backend (modify)

### Owner UID bootstrap

The backend refuses to start without `ADMIN_UIDS`. To find your UID before the first deploy, sign in once on the hosted app (step 8 can be done first; it works without a backend) or open Firebase console → **Authentication → Users** after signing in and copy the **User UID** column. A signed-in account that is not authorized also receives its UID in the `X-Facaccimo-Uid` response header of the 403.

```bash
OWNER_UID=<your Firebase User UID>
```

To change owners later without redeploying the code:

```bash
gcloud run services update facaccimo-backend --region=$REGION --update-env-vars=ADMIN_UIDS=$OWNER_UID
```

Run from the repository root (re-running deploys a new revision of the same service; it never creates a second one):

```bash
gcloud run deploy facaccimo-backend --source=server --region=$REGION \
  --service-account=$SA \
  --allow-unauthenticated \
  --min-instances=0 --max-instances=3 \
  --cpu=1 --memory=512Mi --concurrency=80 --timeout=120 \
  --cpu-throttling \
  --set-secrets=IMAGE_ACCESS_KEY=FACACCIMO_IMAGE_ACCESS_KEY:latest \
  --set-env-vars="^@^IMAGE_BUCKET=$BUCKET@FIREBASE_PROJECT_ID=$PROJECT@GOOGLE_CLOUD_PROJECT=$PROJECT@ADMIN_UIDS=$OWNER_UID@FIRESTORE_ENABLED=1@SIGNED_URLS=1@APP_ORIGINS=https://facaccimo-and-imgs-52763.web.app,https://facaccimo-and-imgs-52763.firebaseapp.com@GATEWAY_ORIGINS=https://cubari.moe"
```

- `--allow-unauthenticated` lets requests reach the container. The container then does its own authentication: Firebase ID tokens for `/api/*` and the image key for `/img/*`. Cubari and the extension can't present Google IAM credentials, so Cloud Run IAM can't do this job.
- `--min-instances=0` and `--cpu-throttling` mean you are billed only while requests are in flight. Cloud Run shuts down idle instances on its own schedule, typically after about 15 minutes. That delay can't be configured, so there is no exact five-minute shutdown. The first request after scale-to-zero has a cold start of a few seconds.
- `--max-instances=3` caps how far abuse or a runaway client can scale the service.

Then check the deployment:

```bash
URL=$(gcloud run services describe facaccimo-backend --region=$REGION --format='value(status.url)')
curl -s $URL/health                        # {"ok":true,...} (Cloud Run reserves /healthz)
curl -s -o /dev/null -w '%{http_code}\n' $URL/api/me   # 401
curl -s -o /dev/null -w '%{http_code}\n' $URL/img/manga/none.jpg   # 401
```

Put `$URL` in `VUE_APP_BACKEND_URL` in `.env.production.local`.

## 8. Deploy the frontend (modify)

After this first manual setup, releases are automated: see `docs/DEPLOYMENT.md`.

```bash
npm ci && npm run build
npx firebase-tools deploy --only hosting --project facaccimo-and-imgs
```

The Content-Security-Policy in `index.html` is generated at build time by `csp.config.js`
from the `VUE_APP_FIREBASE_*` and `VUE_APP_BACKEND_URL` values. Cloud builds allow only
what Google sign-in, the backend and Cloud Storage need: `https://apis.google.com` (script),
the Firebase auth domain (frame), `identitytoolkit`/`securetoken.googleapis.com`, the backend
and `storage.googleapis.com` (connect, plus images with `blob:` previews). Do not edit the
built `index.html` by hand; a rebuild replaces it. Check after building:

```bash
grep -o 'Content-Security-Policy" content="[^"]*' dist/index.html
```

## Rotating the image key

The gateway accepts both `IMAGE_ACCESS_KEY` and `IMAGE_ACCESS_KEY_PREVIOUS`, so clients can switch over without downtime:

```bash
OLD=$(gcloud secrets versions list FACACCIMO_IMAGE_ACCESS_KEY --filter=state=enabled --limit=1 --format='value(name)')
openssl rand -base64 33 | tr -d '\n' | gcloud secrets versions add FACACCIMO_IMAGE_ACCESS_KEY --data-file=-
gcloud run services update facaccimo-backend --region=$REGION \
  --update-secrets=IMAGE_ACCESS_KEY=FACACCIMO_IMAGE_ACCESS_KEY:latest,IMAGE_ACCESS_KEY_PREVIOUS=FACACCIMO_IMAGE_ACCESS_KEY:$OLD
# After updating the userscript and extension:
gcloud run services update facaccimo-backend --region=$REGION --remove-secrets=IMAGE_ACCESS_KEY_PREVIOUS
gcloud secrets versions disable $OLD --secret=FACACCIMO_IMAGE_ACCESS_KEY
```

Keys shorter than 16 characters are ignored. A running instance reads secrets once, at startup. The `update` command creates a new revision, which picks up the change.

## Image gateway contract

- `GET /img/<path under manga/>` with `Authorization: Bearer <image key>`.
- A key in the query string is not accepted.
- Only `image/jpeg`, `png`, `webp`, `avif` and `gif` objects are served. Every other content type returns 404.
- Responses carry `ETag` and `Cache-Control: private, max-age=3600`.
- 30 failed authentications per minute from one client triggers 429. The counter is per instance.
- The image key is read-only. It is rejected by every `/api/*` route.

## Costs

None of this is guaranteed free. Charges depend on usage:

- **Cloud Storage:** storage per GB-month, plus per-operation charges. The gateway makes one metadata read and one object read per image.
- **Network egress:** every image served through Cloud Run counts as egress. This is usually the largest cost for a reader-heavy library.
- **Cloud Run:** CPU and memory are billed only during requests, with a monthly free tier.
- **Also billed:** Secret Manager access, Cloud Build and Artifact Registry for deployments, Firebase Hosting transfer, and Cloud Logging. The backend logs only errors.

Set a budget alert under **Billing → Budgets & alerts**. A budget alert notifies you; it does not cap spending.

## Rollout order for document hosting

Run in Cloud Shell (project `facaccimo-and-imgs`, region `us-east1`). Each step is a change; nothing here has
been run yet.

1. `git pull` and `cd server && npm ci && npm test` (the WASM/PDF libraries install without system packages).
2. Back up Firestore settings: `gcloud firestore export gs://kanashii-images/facaccimo-backup/$(date +%F)` (optional; costs storage).
3. Check the bucket stays private: `gcloud storage buckets describe gs://kanashii-images --format='value(iam_configuration.public_access_prevention)'` → `enforced`.
4. Redeploy the backend with document-friendly sizing:
   `gcloud run deploy facaccimo-backend --source server --region us-east1 --memory 2Gi --concurrency 10 --min-instances 0 --max-instances 3`
5. Leave `PERSISTENT_PAGE_CACHE` unset at first (memory cache only; no extra storage cost).
   Enable expiry of Discord delivery records (keeps that collection small; TTL deletion is free within quota):
   `gcloud firestore fields ttls update expiresAt --collection-group=discordDeliveries --enable-ttl --project facaccimo-and-imgs`
6. `curl -s https://<backend>/health` → 200 (not `/healthz`, which Cloud Run reserves).
7. `curl -s -o /dev/null -w '%{http_code}' https://<backend>/doc/AAAAAAAAAAAAAAAA/1` → 401 (no key).
8. Deploy the frontend: `npm ci && npm run build && firebase deploy --only hosting:facaccimo-and-imgs-52763`.
9. Install userscript 1.1.0 from `integrations/cubari-userscript/`; key stays in Tampermonkey.
10. Install the Cubari extension build from branch `facaccimo-private-gateway` (versionCode 5).
11. Upload one small CBZ in the app (native mode) and confirm it indexes.
12. Open its chapter in Cubari and in the extension.
13. Upload one small PDF and confirm rendering.
14. Configure Discord in Settings and press Test.
15. Run the 40-item `docs/ACCEPTANCE.md`.
16. Check logs for errors: `gcloud run services logs read facaccimo-backend --region us-east1 --limit 50`.
17. Check memory peaks in Cloud Run metrics; with only ZIP/CBZ and images, 1Gi is enough.
18. Check the budget alert for R$60 is still active.
19. Only then use the CLI for more series (`--mode native`), a few at a time.
20. Do not run the full collection migration until the small test has been reviewed.
