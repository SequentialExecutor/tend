# Tend persistent Google Drive authorization

This backend is staged for project tend-517622. The published GitHub Pages app
continues its browser-only authorization until its backend adapter is enabled.

## Deploy from Google Cloud Shell

Select tend-517622 and open Cloud Shell. Clone the repository into a new folder:

    git clone https://github.com/SequentialExecutor/tend.git tend-auth-setup
    cd tend-auth-setup
    bash backend/deploy.sh

If the folder already exists, use a different new folder name or update the
checkout before running the script. The deploying account needs permission to
enable APIs, create service accounts and IAM bindings, deploy Cloud Run, and
act as the build/runtime service accounts. A project Owner can generally
perform the setup. An organization may restrict public Cloud Run invocations.

Prerequisites:
- Billing enabled.
- Firestore Standard Native database (default) already created.
- Secret tend-google-client-secret, version 1 enabled, containing the client
  secret for the configured OAuth web client.

The script enables APIs, creates a random token encryption key in Secret
Manager, creates dedicated runtime and build service accounts, grants Firestore
data access to the runtime and Cloud Run Builder to the build account, and gives
the runtime access to only the two specified secrets. It deploys a public HTTP
endpoint with application-level authentication, zero minimum instances,
request-based billing (Cloud Run default), and at most one instance. Cloud Build,
Artifact Registry, Firestore and Secret Manager have separate pricing.
The script can be rerun if a new IAM binding has not propagated yet.

Copy the printed OAuth redirect URI into Google Auth Platform → Clients →
Tend web client → Authorized redirect URIs. Retain the GitHub Pages authorized
JavaScript origin. Send the backend URL to the app maintainer so the frontend
adapter can be enabled and the privacy policy updated.

Do not put a client secret or encryption key in Git, frontend code, logs,
screenshots, or chat.

## Design

The frontend generates a random 32-byte device session secret and sends it
only in an Authorization bearer header. The server hashes it for the Firestore
document ID. Origin checks restrict browser requests to the configured app
origin. Tokens are never carried in callback URLs.

POST /auth/start returns a Google authorization URL. The pending state expires
after ten minutes, is single-use, and binds the OAuth callback to the device.
The code exchange uses PKCE and offline access. The Google access and refresh
tokens are encrypted using AES-256-GCM before Firestore storage. The encryption
key is loaded through Secret Manager. A device connection expires after 180 days.

POST /session/token returns the short-lived Drive access token and account
details. It refreshes access when necessary. A concurrent refresh may return 409,
which the frontend should retry. DELETE /session removes that device connection.
It leaves Drive data and connections on other devices intact. Revoking Tend in
Google Account settings revokes Google's authorization.

Cloud Run receives OAuth codes/tokens and Google account metadata. Personal
Tend records continue syncing directly between the browser and Google Drive.
The GitHub privacy policy must describe server credential storage before the
frontend is switched on. Expired documents are denied but remain stored until
deleted or a retention cleanup is configured. Firestore TTL deletion can be
enabled separately and may incur charges.

External OAuth apps in Testing can receive refresh tokens that expire after
seven days. Production publishing and Google's applicable requirements must
be addressed for longer connections. Users can still be asked to reconnect
after revocation or session expiration.

## Local validation

    npm ci
    npm test

Production sign-in and Firestore access must also be tested in the actual
Google Cloud project. Never use the fake test credentials for deployment.
