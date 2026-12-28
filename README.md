# Liked Order

Free, non-streaming Spotify playlist management tool. Developed with AI assistance and tested using synthetic playlists up to 1,400 tracks.

## Features
- **Playlist to Liked Songs:** Read every playlist page and save tracks one at a time in reverse order so Liked Songs sorted newest-first matches the source. Already-saved target tracks are re-saved; their original save times change. A three-track pilot and a complete final timestamp/order check protect ordering.
- **Reverse playlist copy:** Create a new private reversed playlist using batches of up to 100 items. The source remains unchanged, including duplicate entries. Unavailable and local-file entries cannot be copied exactly; in that case a full-copy task is refused.
- **Reverse in place:** Reverse a playlist owned by the signed-in account with Spotify's position-based reorder endpoint. Existing items remain in the playlist, including duplicated positions. This mode changes the original order and may require many more API requests; do not manually change the playlist while it runs.
- Pause/resume, API-rate-limit handling, safe reconciliation after interrupted playlist operations, and final sequence validation.
- Responsive browser interface, including smartphones. No account credentials, personal playlists, or access tokens are embedded in this project. No audio is fetched or played.

## Status and access
Personal testing requires an authorized Spotify developer application and Spotify account authorization. Public use by arbitrary Spotify users requires Business-tier approval; publishing static website files alone does not grant that permission. Spotify rate limits still apply. On mobile, keep the browser foregrounded and avoid simultaneous edits from other tabs/devices. Clearing a partial reverse job does not undo the changes already made.

The app needs library read/modify, playlist read, and playlist private/public modify scopes for its two tools. Re-authorize after updating the application.

## Deployment
The project is static. Its root includes index.html, core.mjs, reverse.mjs, mobile.mjs and .nojekyll. For GitHub Pages, publish from the main branch and root directory. Register the exact HTTPS site-directory URL, including its trailing slash, in the Spotify application's Redirect URIs. The page uses that directory as its OAuth callback, including a GitHub Pages repository subpath. Never publish a Client Secret or token.

## Test
Run `node --test` with Node.js 20 or newer. The tests use synthetic data only and cover pagination, ordering, interruptions, duplicate tracks, external edits, and the browser UI flow at a repository subpath. Real Spotify authorization and the new mutation endpoints still need live testing with an authorized test account.

This independent tool is not affiliated with Spotify. Spotify Developer Terms and Policy apply.
