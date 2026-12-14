#!/usr/bin/env bash
set -euo pipefail

project_id="tend-517622"
region="us-central1"
service="tend-drive-auth"
runtime_account="tend-auth-runtime@${project_id}.iam.gserviceaccount.com"
build_account="tend-auth-build@${project_id}.iam.gserviceaccount.com"
cd "$(dirname "$0")"

gcloud config set project "$project_id"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com   secretmanager.googleapis.com firestore.googleapis.com iam.googleapis.com drive.googleapis.com

# Check prerequisites before creating deployment resources.
gcloud secrets versions describe 1 --secret=tend-google-client-secret --format='value(state)' | grep -qx ENABLED
gcloud firestore databases describe --database='(default)' >/dev/null

if ! gcloud secrets describe tend-token-encryption-key >/dev/null 2>&1; then
  openssl rand -base64 32 | tr -d '\n' |
    gcloud secrets create tend-token-encryption-key --replication-policy=automatic --data-file=-
fi
for account in tend-auth-runtime tend-auth-build; do
  if ! gcloud iam service-accounts describe "$account@$project_id.iam.gserviceaccount.com" >/dev/null 2>&1; then
    gcloud iam service-accounts create "$account"
  fi
done

gcloud projects add-iam-policy-binding "$project_id"   --member="serviceAccount:$runtime_account" --role=roles/datastore.user --condition=None --quiet >/dev/null
gcloud projects add-iam-policy-binding "$project_id"   --member="serviceAccount:$build_account" --role=roles/run.builder --condition=None --quiet >/dev/null
for secret in tend-google-client-secret tend-token-encryption-key; do
  gcloud secrets add-iam-policy-binding "$secret"     --member="serviceAccount:$runtime_account" --role=roles/secretmanager.secretAccessor     --condition=None --quiet >/dev/null
done

# IAM grants can take time to propagate. Rerunning this script safely retries deployment.
gcloud run deploy "$service" --source=. --region="$region"   --build-service-account="projects/$project_id/serviceAccounts/$build_account"   --service-account="$runtime_account" --allow-unauthenticated   --min=0 --max=1 --cpu=1 --memory=256Mi --concurrency=20 --timeout=60   --set-env-vars="GOOGLE_CLIENT_ID=480381119759-u6mumddumdburuohmtiima43aiq9famq.apps.googleusercontent.com,APP_ORIGIN=https://sequentialexecutor.github.io,PUBLIC_URL=https://example.invalid"   --set-secrets="GOOGLE_CLIENT_SECRET=tend-google-client-secret:1,TOKEN_ENCRYPTION_KEY=tend-token-encryption-key:1"   --quiet

service_url="$(gcloud run services describe "$service" --region="$region" --format='value(status.url)')"
gcloud run services update "$service" --region="$region"   --update-env-vars="PUBLIC_URL=$service_url" --quiet

curl --fail --silent --show-error "$service_url/health"
printf '\nBackend URL: %s\nOAuth redirect URI: %s/oauth/callback\n' "$service_url" "$service_url"
