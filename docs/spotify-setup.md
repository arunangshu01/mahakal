# Spotify setup (optional)

The assistant can play and control music on the signed-in user's Spotify account via OAuth.
Everything works locally without it — the endpoints just report "not configured" and the
Spotify tools and LINK button stay hidden.

## 1. Create the Spotify app

At https://developer.spotify.com/dashboard → **Create app**:

- Any name/description.
- Add both redirect URIs **exactly** (they must match `SPOTIFY_REDIRECT_URI` byte-for-byte):
  - `http://127.0.0.1:8000/mahakal/api/v1/spotify/callback` (local development — Spotify rejects
    `localhost` in redirect URIs; the loopback address must be the literal IP)
  - `https://mahakal-api-506250084783.asia-south1.run.app/mahakal/api/v1/spotify/callback` (production)
- Copy the **Client ID** and **Client Secret**.

While the app is in **Development mode**, Spotify only lets accounts listed under
**User Management** (max 25) authorize — add your own Spotify account's email there.

## 2. Store the credentials in Secret Manager

The runtime service account needs `secretmanager.secretAccessor` on both new secrets
(same role as the other four secrets in `docs/deploy-gcp.md`).

```bash
export PROJECT_ID=mahakal-ai-230925
export RUN_SA=mahakal-run@$PROJECT_ID.iam.gserviceaccount.com

gcloud secrets create spotify-client-id --replication-policy=automatic --project=$PROJECT_ID
gcloud secrets create spotify-client-secret --replication-policy=automatic --project=$PROJECT_ID

printf '%s' 'PASTE_CLIENT_ID'     | gcloud secrets versions add spotify-client-id     --data-file=- --project=$PROJECT_ID
printf '%s' 'PASTE_CLIENT_SECRET' | gcloud secrets versions add spotify-client-secret --data-file=- --project=$PROJECT_ID

for secret in spotify-client-id spotify-client-secret; do
  gcloud secrets add-iam-policy-binding $secret \
    --member=serviceAccount:$RUN_SA --role=roles/secretmanager.secretAccessor --project=$PROJECT_ID
done
```

Unlike the core secrets, these are loaded **best-effort**: a missing or unreadable
secret only disables Spotify, it never stops the API from starting.

## 3. Environment (already in `deploy/cloud-run.env.yaml`)

- `SPOTIFY_REDIRECT_URI` — the production callback URL (also used in the authorize request).
- `APP_URL` — where the browser is sent after the OAuth round-trip (`/?spotify=connected|error`).

For local development set `SPOTIFY_CLIENT_ID`/`SPOTIFY_CLIENT_SECRET` in `backend/.env`
(see `backend/.env.example`); `SPOTIFY_REDIRECT_URI` defaults to the localhost callback.

## 4. Redeploy and link

Deploy the API (push to `main` or `gcloud run deploy`), then in the app:
sign in → Modules → **LINK** under Integrations → approve on Spotify →
you land back with `?spotify=connected` and the row shows LINKED. **UNLINK** removes
the stored tokens.

## Notes and limits

- Only signed-in users get the Spotify tools (`play_on_spotify`, `control_spotify`,
  `now_playing_spotify`) and the LINK button; guests never see them.
- Refresh tokens are stored on the `users/{sub}` Firestore document and deleted on
  unlink or account deletion.
- Playback control (`/me/player/*`) requires the user's **Spotify Premium** and an
  **active device** (Spotify open somewhere); the tools explain both cases to the user.
- Requested scopes: `user-read-playback-state`, `user-modify-playback-state`,
  `user-read-currently-playing`. No playlist/library writes.
