# Phase 4 external APIs and helper release reference

This note was researched on 2026-12-07 for ticket #88, part of spec #87 and Phase 4 of `docs/plans/self-contained-app.md`. Every claim cites primary documentation, official specifications, public GitHub release metadata, or first-party client source code read on 2026-12-07. No owner secret, `.env`, `data/.spotify_cache`, or database was read, no `slskd` process was started, and no authenticated or paid API call was made.

## Key findings for Phase 4

### Spotify

- **Use `GET /v1/playlists/{playlist_id}/items` with `limit=50`, not `/tracks` or `limit=100`.** Spotify's February 2026 Development Mode changes removed `GET /v1/playlists/{playlist_id}/tracks` and replaced it with `GET /v1/playlists/{playlist_id}/items` ([February 2026 Changelog](https://developer.spotify.com/documentation/web-api/references/changes/february-2026), read 2026-12-07; [Get Playlist Items](https://developer.spotify.com/documentation/web-api/reference/get-playlists-items), read 2026-12-07). The reference caps `limit` at `50` with default `20`, contradicting the `# Spotify paginates at 100 items per request` comment in `automator/sources/spotify.py:157`. `spotipy` `2.26.0` (2026-03-03) switched `playlist_items()` from `/tracks` to `/items` and lowered default `limit` to `50` ([spotipy `CHANGELOG.md`](https://github.com/spotipy-dev/spotipy/blob/351d4223d0aa2f8417fb2d51c529f3564ecdc4dc/CHANGELOG.md), read 2026-12-07).
- **Spotify refresh tokens now expire after 6 months.** `automator/sources/spotify_auth.py:8` assumes a one-time login lasts forever. Spotify's current documentation states that Developer Dashboard refresh tokens expire 6 months after user authorization, refreshing does not extend that lifetime, and expired tokens return HTTP `400` with `{"error": "invalid_grant"}` ([Refreshing tokens](https://developer.spotify.com/documentation/web-api/tutorials/refreshing-tokens), read 2026-12-07). `SpotifyAuth` must treat `invalid_grant` as a non-retryable reauthorization error.
- **Read `item` first and fall back to `track` only when `track` is a JSON object.** Spotify renamed `PlaylistTrackObject.track` to `PlaylistTrackObject.item` and deprecated `track` ([Get Playlist Items](https://developer.spotify.com/documentation/web-api/reference/get-playlists-items), read 2026-12-07). `automator/sources/spotify.py:169-174` also guards against live responses where `track` is a boolean or `null` while `item` holds the track object, and skips local files and unavailable entries that have `is_local: true` or a missing or null `id`.
- **Development Mode playlist items return `403 Forbidden` for playlists the user neither owns nor collaborates on, and `429` carries `reason: "QUOTA_EXCEEDED"` for per-account quota limits.** Non-allowlisted users also receive `403` ([Quota modes](https://developer.spotify.com/documentation/web-api/concepts/quota-modes), read 2026-12-07; [July 2026 Changelog](https://developer.spotify.com/documentation/web-api/references/changes/july-2026), read 2026-12-07).
- **Pre-cutover `.spotify_cache` sync must preserve all six spotipy keys with mode `0600`.** `spotipy`'s `SpotifyOAuth.validate_token()` requires `scope` and integer `expires_at` alongside `access_token`, `token_type`, `expires_in`, and `refresh_token` ([spotipy `oauth2.py`](https://github.com/spotipy-dev/spotipy/blob/351d4223d0aa2f8417fb2d51c529f3564ecdc4dc/spotipy/oauth2.py#L338-L354), read 2026-12-07).

### Discogs

- **Send `Authorization: Discogs token=<token>` in a header instead of `?token=` in the URL.** `automator/sources/discogs.py:95` calls `python3-discogs-client`'s `UserTokenRequestsFetcher`, which sends the personal access token as a `?token=` query parameter ([`fetchers.py:150`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/fetchers.py#L150), read 2026-12-07). `dashboard/routes/api_sources.py:663` and the Discogs API v2.0 documentation support `Authorization: Discogs token=<token>` plus a non-generic `User-Agent` (`SoulSync/2.0`), which keeps credentials out of URLs.
- **Do not assume `Retry-After` is always present on Discogs `429` responses.** Discogs enforces a 60-second moving window of 60 authenticated requests per minute (25 unauthenticated) and emits `X-Discogs-Ratelimit`, `X-Discogs-Ratelimit-Used`, and `X-Discogs-Ratelimit-Remaining` on responses ([Discogs API docs](https://www.discogs.com/developers/), read via search index 2026-12-07; [`fetchers.py:152-157`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/fetchers.py#L152-L157)). `HttpDiscogsClient` must pace using `X-Discogs-Ratelimit-Remaining`, honor `Retry-After` if a `429` response sends it, and fall back to bounded exponential backoff when `Retry-After` is absent.
- **Paginate with `per_page=100` and terminate on `pagination.page >= pagination.pages`.** `pagination.urls` can be `{}` on a single-page response and is not guaranteed to omit `urls.next` cleanly across all fixtures.
- **Keep `automator/sources/discogs.py`'s defensive unavailable and locked item filter, and note its provenance.** Discogs documents release `status` values (such as `"Accepted"`, `"Draft"`, `"Deleted"`), while boolean `unavailable` and `locked` keys and bracketed placeholder titles (`"[deleted]"`, `"[locked]"`, and similar) are unconfirmed in the public schema and come from `automator/sources/discogs.py:17-41`'s defensive hardening. Deserializing them as optional fields on both outer items and `basic_information` preserves exact Python parity.

### yt-dlp and YouTube oEmbed

- **The executable inside `yt-dlp_macos.zip` is named `yt-dlp_macos` at the archive root, not `yt-dlp`.** Inspected directly in release `2026.12.06` (`yt-dlp_macos.zip`, 54,194,372 bytes compressed, 129,401,173 bytes uncompressed, read 2026-12-07): the zip unpacks flat into `yt-dlp_macos` (universal Mach-O `0xcafebabe`, mode `0o100755`) and `_internal/` (160 nested entries). There is no top-level wrapper folder. Unpack directly into `versions/<tag>/` and execute `<data_dir>/yt-dlp/active/yt-dlp_macos`.
- **`yt-dlp_macos.zip` (`2026.12.06`) contains zero symlinks and uses only `STORED` and `DEFLATED` entries.** All 162 entries use compression method `0` (36 entries) or `8` (126 entries), with 107 executable regular files (`0o100755`). The Rust `zip` crate with `default-features = false, features = ["deflate"]` handles the archive without C or OpenSSL dependencies while preserving POSIX mode bits and enforcing zip-slip and escaping-symlink guards.
- **`SHA2-256SUMS` uses GNU text format: 64 lowercase hex characters, two ASCII spaces, filename, and Unix LF.** Release `2026.12.06` also includes a `"digest": "sha256:..."` field on each GitHub Releases API asset object, matching `SHA2-256SUMS` byte for byte.
- **Under `--ignore-errors -J`, yt-dlp exits with status `1` on partial errors and prints literal `null` when a whole URL fails.** `YoutubeDL.trouble()` sets `_download_retcode = 1` when `ignoreerrors` is true, and `dump_single_json` prints `json.dumps(sanitize_info(res))` (`null` when `res` is `None`) ([`YoutubeDL.py:1098-1101,3694-3696,3740-3741`](https://github.com/yt-dlp/yt-dlp/blob/2026.12.06/yt_dlp/YoutubeDL.py#L3694-L3696), read 2026-12-07). `ProcessYtDlpRunner` must parse stdout JSON cleanly even on exit code `1` when valid playlist entries exist, and reject literal `null` or empty stdout as a typed error.

### Anthropic

- **The current small Haiku model ID is `claude-haiku-5-5`, replacing `claude-haiku-4-5-20251001`.** Claude Haiku 5.5 (`claude-haiku-5-5`, released 2026-10-07, retirement not sooner than 2027-10-07) costs `$0.10` per million input tokens and `$0.50` per million output tokens for prompts up to 100,000 tokens, one tenth the `$1` / `$5` price of legacy `claude-haiku-4-5-20251001` ([Claude Haiku 5.5 overview](https://platform.claude.com/docs/en/models/haiku-5-5/overview), [Claude Haiku 4.5 overview](https://platform.claude.com/docs/en/models/haiku-4-5/overview), read 2026-12-07).
- **Pass `"thinking": {"type": "disabled"}` when calling `claude-haiku-5-5` with `max_tokens: 128`.** Adaptive thinking is on by default on `claude-haiku-5-5` at `medium` effort, and thinking tokens count toward `max_tokens`, so omitting `thinking` can exhaust `max_tokens: 128` inside a `thinking` block before any JSON text appears ([Claude Haiku 5.5 migration guide](https://platform.claude.com/docs/en/models/haiku-5-5/migration-guide), [Adaptive thinking](https://platform.claude.com/docs/en/build-with-claude/thinking), read 2026-12-07). `claude-haiku-5-5` accepts `"thinking": {"type": "disabled"}` at `high` effort or below, and `HttpAnthropicClient` should still select response blocks by `type == "text"` rather than index `0`.
- **Use `output_config.format` (GA, no beta header) with `anthropic-version: 2026-10-21` and omit sampling parameters.** Anthropic moved JSON structured outputs from the deprecated top-level `output_format` beta parameter to `output_config.format` with `type: "json_schema"` and `additionalProperties: false`, requiring no `anthropic-beta` header ([Structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs), read 2026-12-07). API version `2026-10-21` is the latest recommended version and rejects `temperature`, `top_p`, and `top_k` with HTTP `400` ([API versions](https://platform.claude.com/docs/en/api/versioning), read 2026-12-07).
- **Honor `x-should-retry`, `retry-after`, and `error.details.error_code == "enforced_spend_limit_reached"`.** Retryable failures follow `x-should-retry` when present, or else connection errors, timeouts, `408`, `409`, `429`, and `>= 500` (including `500`, `504`, and `529`), except a spend-cap `429` (`enforced_spend_limit_reached`), which carries no `retry-after` header and fails until reset ([Claude API errors](https://platform.claude.com/docs/en/api/errors), [Rate limits](https://platform.claude.com/docs/en/api/rate-limits), read 2026-12-07).

---

## 1. Spotify

Primary sources read on 2026-12-07:

- [Redirect URIs](https://developer.spotify.com/documentation/web-api/concepts/redirect_uri)
- [Authorization Code Flow](https://developer.spotify.com/documentation/web-api/tutorials/code-flow)
- [Refreshing tokens](https://developer.spotify.com/documentation/web-api/tutorials/refreshing-tokens)
- [Scopes](https://developer.spotify.com/documentation/web-api/concepts/scopes)
- [API calls](https://developer.spotify.com/documentation/web-api/concepts/api-calls)
- [Rate Limits](https://developer.spotify.com/documentation/web-api/concepts/rate-limits)
- [Quota modes](https://developer.spotify.com/documentation/web-api/concepts/quota-modes)
- [Playlists concept](https://developer.spotify.com/documentation/web-api/concepts/playlists)
- [Get Playlist Items](https://developer.spotify.com/documentation/web-api/reference/get-playlists-items)
- [Get Playlist Items [DEPRECATED]](https://developer.spotify.com/documentation/web-api/reference/get-playlists-tracks)
- [Web API Changelog, February 2026](https://developer.spotify.com/documentation/web-api/references/changes/february-2026)
- [Web API Changelog, March 2026](https://developer.spotify.com/documentation/web-api/references/changes/march-2026)
- [Web API Changelog, May 2026](https://developer.spotify.com/documentation/web-api/references/changes/may-2026)
- [Web API Changelog, July 2026](https://developer.spotify.com/documentation/web-api/references/changes/july-2026)
- [February 2026 Migration Guide](https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide)
- [Update on Developer Access and Platform Security (2026-02-06, updated 2026-03-09)](https://developer.spotify.com/blog/2026-02-06-update-on-developer-access-and-platform-security)
- [Spotify oEmbed API Reference](https://developer.spotify.com/documentation/embeds/reference/oembed)
- [Using the oEmbed API](https://developer.spotify.com/documentation/embeds/tutorials/using-the-oembed-api)
- [oEmbed providers registry](https://oembed.com/providers.json)
- `spotipy` `master` at commit `351d4223d0aa2f8417fb2d51c529f3564ecdc4dc` (post-`2.26.0`): [`oauth2.py`](https://github.com/spotipy-dev/spotipy/blob/351d4223d0aa2f8417fb2d51c529f3564ecdc4dc/spotipy/oauth2.py), [`cache_handler.py`](https://github.com/spotipy-dev/spotipy/blob/351d4223d0aa2f8417fb2d51c529f3564ecdc4dc/spotipy/cache_handler.py), [`client.py`](https://github.com/spotipy-dev/spotipy/blob/351d4223d0aa2f8417fb2d51c529f3564ecdc4dc/spotipy/client.py), [`util.py`](https://github.com/spotipy-dev/spotipy/blob/351d4223d0aa2f8417fb2d51c529f3564ecdc4dc/spotipy/util.py), [`CHANGELOG.md`](https://github.com/spotipy-dev/spotipy/blob/351d4223d0aa2f8417fb2d51c529f3564ecdc4dc/CHANGELOG.md)

### 1.1 OAuth loopback redirect rules and authorization URL

Spotify enforces strict redirect URI validation for all new apps since 2025-04-09 and expected existing clients to migrate by November 2025 ([Redirect URIs](https://developer.spotify.com/documentation/web-api/concepts/redirect_uri), read 2026-12-07):

- Redirect URIs must use `https://`, except loopback IP literals where `http://` is permitted.
- Loopback redirect URIs must use an explicit IPv4 or IPv6 literal such as `http://127.0.0.1:8888/callback` or `http://[::1]:8888/callback`. `localhost` is disallowed.
- The `redirect_uri` sent in the authorization and token requests must match a registered allowlist entry exactly, including scheme, case, and path. Loopback IP literals are the only exception for ports: if the port is assigned dynamically, register the loopback URI without a port and supply the runtime port in the request. SoulSync keeps the fixed URI `http://127.0.0.1:8888/callback` to match `automator/sources/spotify.py:36` and existing Developer Dashboard entries.

Authorization request endpoint: `GET https://accounts.spotify.com/authorize` ([Authorization Code Flow](https://developer.spotify.com/documentation/web-api/tutorials/code-flow), read 2026-12-07).

| Query parameter | Requirement | Value in SoulSync | Notes |
|---|---|---|---|
| `client_id` | Required | Stored Spotify Client ID | From Spotify Developer Dashboard |
| `response_type` | Required | `code` | Literal `"code"` |
| `redirect_uri` | Required | `http://127.0.0.1:8888/callback` | Must match the registered URI and the token exchange request verbatim |
| `scope` | Optional | `playlist-read-private playlist-read-collaborative` | Space-separated list; omitting grants public-only access ([Scopes](https://developer.spotify.com/documentation/web-api/concepts/scopes), read 2026-12-07) |
| `state` | Optional, strongly recommended | 32-byte random hex string | Echoed in callback query for CSRF verification per RFC 6749 |
| `show_dialog` | Optional | Omitted (defaults to `false`) | Set `true` only to force re-consent |

Scopes verified against [Scopes](https://developer.spotify.com/documentation/web-api/concepts/scopes) and [Playlists concept](https://developer.spotify.com/documentation/web-api/concepts/playlists) (read 2026-12-07):

- `playlist-read-private` grants read access to private playlists and is required by `GET /v1/playlists/{playlist_id}/items` for private playlists.
- `playlist-read-collaborative` includes collaborative playlists when listing or reading the user's playlists.

Callback redirect query parameters on `GET http://127.0.0.1:8888/callback`:

- On approval: `code` (authorization code string) and `state` (echoed CSRF string).
- On denial or failure: `error` (for example `"access_denied"`) and `state` (echoed CSRF string).
- The client must verify that the returned `state` equals the pending `state` before using `code` and abort on any mismatch.

### 1.2 Token exchange and refresh token rotation

Endpoint: `POST https://accounts.spotify.com/api/token` ([Authorization Code Flow](https://developer.spotify.com/documentation/web-api/tutorials/code-flow), [Refreshing tokens](https://developer.spotify.com/documentation/web-api/tutorials/refreshing-tokens), read 2026-12-07).

Required request headers for both Authorization Code grants (confidential client with client secret, not PKCE):

| Header | Required | Value |
|---|---|---|
| `Authorization` | Yes | `Basic <base64(client_id + ":" + client_secret)>` |
| `Content-Type` | Yes | `application/x-www-form-urlencoded` |

Form-encoded body parameters for `authorization_code` exchange:

| Form field | Required | Value |
|---|---|---|
| `grant_type` | Yes | `authorization_code` |
| `code` | Yes | Authorization code from the callback query |
| `redirect_uri` | Yes | Exact `redirect_uri` sent to `/authorize` (`http://127.0.0.1:8888/callback`) |

Form-encoded body parameters for `refresh_token` grant:

| Form field | Required | Value |
|---|---|---|
| `grant_type` | Yes | `refresh_token` |
| `refresh_token` | Yes | Currently stored refresh token |
| `client_id` | PKCE only | Omit for confidential Authorization Code flow, which uses HTTP Basic auth |

Note on `spotipy` versus Spotify docs: `spotipy` sends optional `scope` and `state` fields in its `authorization_code` form body ([spotipy `oauth2.py:511-519`](https://github.com/spotipy-dev/spotipy/blob/351d4223d0aa2f8417fb2d51c529f3564ecdc4dc/spotipy/oauth2.py#L511-L519), read 2026-12-07), whereas Spotify's documentation lists only `grant_type`, `code`, and `redirect_uri`. The Rust adapter should send only the documented fields.

Success response (`200 OK`, `application/json`):

| Field | Type | On `authorization_code` | On `refresh_token` | Notes |
|---|---|---|---|---|
| `access_token` | `string` | Required | Required | Short-lived bearer token for `api.spotify.com` |
| `token_type` | `string` | Required | Required | Always `"Bearer"` |
| `scope` | `string` | Required | Optional/present | Space-separated granted scopes |
| `expires_in` | `integer` | Required | Required | Access token lifetime in seconds (documented as `3600`, one hour) |
| `refresh_token` | `string` | Required | Optional | Present only when Spotify rotates the refresh token |

Refresh token rotation and expiration rules ([Refreshing tokens](https://developer.spotify.com/documentation/web-api/tutorials/refreshing-tokens), read 2026-12-07):

- **When `refresh_token` is included or omitted.** Spotify states that depending on the grant used to obtain the initial refresh token, a `refresh_token` may be omitted from a refresh response. When a new `refresh_token` is returned, persist it immediately and use it for subsequent refreshes. When `refresh_token` is absent or empty, keep using the existing stored refresh token.
- **6-month refresh token lifetime.** Refresh tokens issued to Developer Dashboard apps expire 6 months after user authorization. Refreshing an access token does not extend the 6-month lifetime. The `expires_in` integer in the response applies only to the 1-hour access token.
- **Token endpoint error envelope.** Authentication errors follow RFC 6749 Section 5.2 and return JSON `{"error": "<string>", "error_description": "<string>"}` ([API calls](https://developer.spotify.com/documentation/web-api/concepts/api-calls), read 2026-12-07). Typical HTTP status is `400 Bad Request` (for example `invalid_grant` when the refresh token is expired, revoked, or rotated away, or `invalid_client` on bad client secret). On `invalid_grant`, do not retry the refresh request and return a typed reauthorization-required error.

### 1.3 spotipy `.spotify_cache` JSON schema

Inspected directly in `spotipy` `master` commit `351d4223d0aa2f8417fb2d51c529f3564ecdc4dc` ([`spotipy/cache_handler.py:46-103`](https://github.com/spotipy-dev/spotipy/blob/351d4223d0aa2f8417fb2d51c529f3564ecdc4dc/spotipy/cache_handler.py#L46-L103), [`spotipy/oauth2.py:93-103,338-354,536-579`](https://github.com/spotipy-dev/spotipy/blob/351d4223d0aa2f8417fb2d51c529f3564ecdc4dc/spotipy/oauth2.py#L338-L354), [`spotipy/util.py:131-148`](https://github.com/spotipy-dev/spotipy/blob/351d4223d0aa2f8417fb2d51c529f3564ecdc4dc/spotipy/util.py#L131-L148), read 2026-12-07). `data/.spotify_cache` on disk was not read.

`CacheFileHandler.save_token_to_cache()` writes one JSON object via `json.dumps(token_info)` and sets file permissions to `0o600` (added in `spotipy` `2.25.1` for GHSA-pwhh-q4h6-w599). `SpotifyOAuth._add_custom_values_to_token_info()` adds `expires_at` and overwrites `scope` with `self.scope` before saving, and `refresh_access_token()` restores the prior `refresh_token` if Spotify omitted it.

| Key | JSON type | Written by | Read by `spotipy` on load |
|---|---|---|---|
| `access_token` | `string` | Spotify token response | Returned as Bearer token when not expired |
| `token_type` | `string` | Spotify token response (`"Bearer"`) | Preserved in `token_info` dict |
| `expires_in` | `integer` | Spotify token response (`3600`) | Used at write time to compute `expires_at` |
| `scope` | `string` | Overwritten with `normalize_scope(self.scope)` | Checked in `validate_token()`: missing key or missing requested scope returns `None` and forces re-auth |
| `expires_at` | `integer` | `int(time.time()) + expires_in` (Unix seconds) | Checked in `is_token_expired()`: refreshes when `expires_at - int(time.time()) < 60` (`KeyError` if absent) |
| `refresh_token` | `string` | Spotify token response (or carried over on refresh) | Passed to `refresh_access_token()` when expired (`KeyError` if absent) |

Implication for pre-cutover refresh-token sync (verification procedures only, never from production Rust code): when updating `data/.spotify_cache` after a refresh-token rotation, read the existing JSON object, replace `refresh_token` (and optionally `access_token`, `expires_in`, and `expires_at` set to `0` or the fresh Unix expiry so `spotipy` refreshes cleanly), preserve `token_type` and `scope` (`"playlist-read-private playlist-read-collaborative"`), write atomically via temp file plus rename, and enforce mode `0600`.

### 1.4 Development Mode rules and playlist items endpoint

Timeline of Spotify's 2026 Web API changes verified from primary docs on 2026-12-07:

- **2026-02-06 announcement, effective 2026-02-11 for new Development Mode apps** ([February 2026 blog](https://developer.spotify.com/blog/2026-02-06-update-on-developer-access-and-platform-security), [February 2026 Changelog](https://developer.spotify.com/documentation/web-api/references/changes/february-2026), [February 2026 Migration Guide](https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide)): Development Mode requires an active Spotify Premium subscription on the app owner account, caps each app at 5 allowlisted users, removes `GET /v1/playlists/{id}/tracks` in favor of `GET /v1/playlists/{id}/items`, restricts playlist item retrieval to playlists the authenticated user owns or collaborates on, renames playlist `tracks` fields to `items` (`tracks.tracks.track` becomes `items.items.item`), and removes batch endpoints (`GET /v1/tracks`, `GET /v1/albums`, `GET /v1/artists`) and `GET /v1/users/{id}/playlists`.
- **2026-03-09 discrepancy across two Spotify pages.** The 2026-02-06 blog post carries a March 9 update postponing endpoint access changes for existing Development Mode integrations while keeping the Premium, 5-user, and Client ID rules in force. The February 2026 Migration Guide still states that existing apps migrated on March 9, 2026. Calling `GET /v1/playlists/{playlist_id}/items` works under the new contract and avoids the deprecated `/tracks` path.
- **March 2026 Changelog** ([March 2026 Changelog](https://developer.spotify.com/documentation/web-api/references/changes/march-2026)): reverted removal of `external_ids` on `Track` and `Album`.
- **May 2026 Changelog** ([May 2026 Changelog](https://developer.spotify.com/documentation/web-api/references/changes/may-2026)): added immutable `account_id` on `GET /v1/me` (unused by SoulSync).
- **July 2026 Changelog** ([July 2026 Changelog](https://developer.spotify.com/documentation/web-api/references/changes/july-2026)): raised the Development Mode Client ID cap from 1 to 25 per developer account, changed quota accounting from per-Client-ID to per-developer-account, and documented the `reason: "QUOTA_EXCEEDED"` field on `429` quota errors.

Endpoint for playlist track listing: `GET https://api.spotify.com/v1/playlists/{playlist_id}/items` ([Get Playlist Items](https://developer.spotify.com/documentation/web-api/reference/get-playlists-items), read 2026-12-07).

Request headers:

| Header | Required | Value |
|---|---|---|
| `Authorization` | Yes | `Bearer <access_token>` |

Path and query parameters:

| Parameter | Location | Required | Type and limits | SoulSync usage |
|---|---|---|---|---|
| `playlist_id` | Path | Yes | `string` (22-char base62 ID) | Extracted from URL, URI, or bare ID |
| `additional_types` | Query | No | `string` (`track`, `episode`, comma-separated) | Send `additional_types=track` to match `automator/sources/spotify.py:164` and check `type == "track"` in case Spotify returns other types |
| `limit` | Query | No | `integer`, default `20`, min `1` (schema min `0`), max `50` | Send `limit=50` on the first request; do not send `100` |
| `offset` | Query | No | `integer`, default `0` | Omit or `0` on first request; follow `next` URL verbatim on subsequent pages |
| `fields` | Query | No | `string` | Omit; `automator/sources/spotify.py:158-161` notes that legacy `fields` filters naming `track` silently strip the renamed `item` payload |
| `market` | Query | No | ISO 3166-1 alpha-2 `string` | Omit; a valid user access token uses the user account's country automatically |

Success response (`200 OK`, `application/json`): paging object whose required top-level properties in the OpenAPI schema are `href`, `items`, `limit`, `next`, `offset`, `previous`, and `total` ([Get Playlist Items](https://developer.spotify.com/documentation/web-api/reference/get-playlists-items), read 2026-12-07).

| Field path | Type | Nullable / optional | Notes |
|---|---|---|---|
| `href` | `string` | Required | Full URL of the current page |
| `limit` | `integer` | Required | Page size used (up to `50`) |
| `next` | `string` | Required, nullable | Full URL of the next page, or `null` on the last page |
| `offset` | `integer` | Required | Zero-based index of first item on this page |
| `previous` | `string` | Required, nullable | Full URL of the previous page, or `null` on the first page |
| `total` | `integer` | Required | Total number of items in the playlist |
| `items` | `array<PlaylistTrackObject>` | Required | Page entries |
| `items[].added_at` | `string` (ISO 8601 UTC) | Optional, nullable on very old playlists | Timestamp when item was added |
| `items[].added_by` | `object` | Optional, nullable on very old playlists | Adding user summary |
| `items[].is_local` | `boolean` | Optional | `true` when the playlist entry is a user local file |
| `items[].item` | `TrackObject \| EpisodeObject` | Optional, may be `null` | Current non-deprecated field in Spotify's OpenAPI schema |
| `items[].track` | `TrackObject \| EpisodeObject` (or `boolean` / `null` in observed responses) | Optional, marked deprecated | Retained for backward compatibility; see note below |

Track object fields relevant to SoulSync (`TrackObject` inside `items[].item` or `items[].track`):

| Field | Type | Optionality / behavior | Notes |
|---|---|---|---|
| `id` | `string` | Optional, `null` on local files | 22-char base62 track ID; SoulSync builds `source_id = "sp:{id}"` |
| `name` | `string` | Optional, may be `""` | Track title; SoulSync trims and skips entries with empty `name` |
| `type` | `string` | Optional | `"track"` for tracks, `"episode"` for podcast episodes; skip non-`"track"` items |
| `is_local` | `boolean` | Optional | Also present inside `TrackObject`; `true` on local files |
| `uri` | `string` | Optional | `spotify:track:<id>` for catalog tracks, `spotify:local:...` for local files |
| `artists` | `array<SimplifiedArtistObject>` | Optional | Each artist object has optional `id`, `name`, `href`, `uri`, `type`, `external_urls`; SoulSync joins non-empty `name` values with `", "` |
| `is_playable` | `boolean` | Optional | Present under track relinking |
| `restrictions.reason` | `string` | Optional | `"market"`, `"product"`, or `"explicit"` when restricted |
| `album`, `duration_ms`, `disc_number`, `track_number`, `explicit`, `external_ids`, `external_urls`, `href` | various | Optional | Ignored by SoulSync; `available_markets`, `linked_from`, `popularity`, and `preview_url` are deprecated or removed in Development Mode |

Handling `item` versus `track`, local files, and null or unavailable items:

- **Primary source versus Python workaround.** Spotify's OpenAPI schema for `GET /v1/playlists/{playlist_id}/items` lists both `item` (current) and `track` (deprecated), both typed as `oneOf(TrackObject, EpisodeObject)` ([Get Playlist Items](https://developer.spotify.com/documentation/web-api/reference/get-playlists-items), read 2026-12-07). Spotify does not document `track` as a boolean on `PlaylistTrackObject`. `automator/sources/spotify.py:169-174` encountered live responses where `track` was a boolean (`true` or `false`) or `null` while `item` carried the object. The Rust wire struct should deserialize both `item` and `track` using a custom typed enum or tolerant visitor that accepts a `TrackObject` and ignores non-object values (boolean or `null`) without exposing `serde_json::Value` across the port. Prefer `item` when present as an object and fall back to `track` when it is an object.
- **Local files.** Documented in [Playlists concept, Local Files](https://developer.spotify.com/documentation/web-api/concepts/playlists) (read 2026-12-07). `PlaylistTrackObject.is_local` is `true`, `TrackObject.is_local` is `true`, `TrackObject.id` is `null`, `TrackObject.href` is `null`, `TrackObject.uri` begins with `spotify:local:`, and `album.id` and `artists[].id` are `null`. Skip whenever `is_local == Some(true)` or `id` is absent or empty.
- **Null or unavailable items.** Spotify's OpenAPI schema does not mark `item` nullable, though removed or unavailable playlist entries in practice can appear with `item: null` or `track: null`, missing `id`, or empty `name`. Treat `item` and `track` as `Option` and skip entries that have no object, `type != "track"`, missing or blank `id`, or blank `name`.
- **Pagination.** Follow `next` verbatim until `next` is `null`. In loopback HTTP tests, `next` points to the loopback server's base URL.

Error responses on `GET /v1/playlists/{playlist_id}/items` ([API calls](https://developer.spotify.com/documentation/web-api/concepts/api-calls), [Rate Limits](https://developer.spotify.com/documentation/web-api/concepts/rate-limits), [Quota modes](https://developer.spotify.com/documentation/web-api/concepts/quota-modes), [Get Playlist Items](https://developer.spotify.com/documentation/web-api/reference/get-playlists-items), read 2026-12-07):

Regular Web API errors return `{"error": {"status": <integer>, "message": "<string>", "reason": "<optional string>"}}`.

| HTTP status | Meaning | Error body and headers | Adapter action |
|---|---|---|---|
| `401 Unauthorized` | Bad, expired, or revoked access token | `{"error": {"status": 401, "message": "The access token expired"}}` | Force one access-token refresh and retry the request once |
| `403 Forbidden` | Playlist is not owned or collaborated on by the user, user is not on the Development Mode allowlist, or owner lacks Premium | `{"error": {"status": 403, "message": "Forbidden"}}` | Do not retry; return a typed forbidden error explaining the Development Mode owned/collaborative playlist and allowlist limits |
| `404 Not Found` | Playlist ID does not exist or is private to another user | `{"error": {"status": 404, "message": "Resource not found"}}` | Do not retry; return typed not-found error |
| `429 Too Many Requests` | Rolling 30-second rate limit exceeded OR per-account Development Mode quota exceeded | `Retry-After` header with integer delay in seconds (rate limit); optional `"reason": "QUOTA_EXCEEDED"` in `error` object (quota limit) | Honor `Retry-After` seconds with bounded retries; return a quota-exceeded error if retries exhaust |
| `500`, `502`, `503` | Upstream Spotify error | Regular error object or empty body | Bounded backoff retry or typed upstream error |

### 1.5 Spotify oEmbed endpoint

Used by `SourceProbe` (`dashboard/routes/api_sources.py:347-360`) for unauthenticated playlist title lookup. Primary sources are [Spotify oEmbed API Reference](https://developer.spotify.com/documentation/embeds/reference/oembed), [Using the oEmbed API](https://developer.spotify.com/documentation/embeds/tutorials/using-the-oembed-api), and [oEmbed providers registry](https://oembed.com/providers.json) (all read 2026-12-07).

- **URL.** `GET https://open.spotify.com/oembed?url=<percent-encoded Spotify URL>` (unauthenticated; `https://spotify.link` is also listed as a base URI).
- **Headers.** No `Authorization` header required; send `User-Agent: SoulSync/2.0` (matching `dashboard/routes/api_sources.py:352`).
- **Query parameters.** `url` (`string`, required, URL-encoded). The reference description mentions podcast show, episode, artist, album, or track, while [Using the oEmbed API](https://developer.spotify.com/documentation/embeds/tutorials/using-the-oembed-api) states that most `open.spotify.com` and `spotify.link` pages support oEmbed, and Spotify's entry in `oembed.com/providers.json` registers `https://open.spotify.com/*`, `spotify:*`, and `https://spotify.link/*` (covering playlists).

Success response (`200 OK`, `application/json`):

| Field | Type | Nullable | Notes |
|---|---|---|---|
| `title` | `string` | No | Display title of the playlist or item; used by `SourceProbe` |
| `html` | `string` | No | Embed `<iframe>` markup |
| `width` | `integer` | Yes | Embed width in pixels |
| `height` | `integer` | Yes | Embed height in pixels |
| `version` | `string` | No | `"1.0"` |
| `provider_name` | `string` | No | `"Spotify"` |
| `provider_url` | `string` | No | `"https://spotify.com"` |
| `type` | `string` | No | `"rich"` |
| `thumbnail_url` | `string` | Yes | Cover artwork URL |
| `thumbnail_width` | `integer` | Yes | Cover artwork width (min `0`) |
| `thumbnail_height` | `integer` | Yes | Cover artwork height (min `0`) |

- **Error response (`404 Not Found`).** `{"error": {"code": 404, "message": "Invalid URI: error in parsing"}}`. Spotify's oEmbed 404 schema uses `error.code`, whereas Spotify's Web API error schema uses `error.status`.

### 1.6 Scrubbed Spotify sample payloads

All values below are synthetic and contain zero real tokens, client secrets, account IDs, or personal playlist names.

Authorization code exchange response (`200 OK` from `POST /api/token`):

```json
{
  "access_token": "TEST_SPOTIFY_ACCESS_TOKEN_001",
  "token_type": "Bearer",
  "scope": "playlist-read-private playlist-read-collaborative",
  "expires_in": 3600,
  "refresh_token": "TEST_SPOTIFY_REFRESH_TOKEN_001"
}
```

Token refresh response without rotation (`200 OK` from `POST /api/token`, `refresh_token` omitted):

```json
{
  "access_token": "TEST_SPOTIFY_ACCESS_TOKEN_002",
  "token_type": "Bearer",
  "scope": "playlist-read-private playlist-read-collaborative",
  "expires_in": 3600
}
```

Token refresh response with rotation (`200 OK` from `POST /api/token`, new `refresh_token` present):

```json
{
  "access_token": "TEST_SPOTIFY_ACCESS_TOKEN_003",
  "token_type": "Bearer",
  "scope": "playlist-read-private playlist-read-collaborative",
  "expires_in": 3600,
  "refresh_token": "TEST_SPOTIFY_REFRESH_TOKEN_ROTATED_002"
}
```

Token endpoint error (`400 Bad Request` from `POST /api/token`):

```json
{
  "error": "invalid_grant",
  "error_description": "Refresh token revoked"
}
```

spotipy `.spotify_cache` file schema (mode `0600`):

```json
{
  "access_token": "TEST_SPOTIFY_ACCESS_TOKEN_001",
  "token_type": "Bearer",
  "expires_in": 3600,
  "scope": "playlist-read-private playlist-read-collaborative",
  "expires_at": 1796620800,
  "refresh_token": "TEST_SPOTIFY_REFRESH_TOKEN_001"
}
```

Playlist items page (`200 OK` from `GET /v1/playlists/0000000000000000000001/items?additional_types=track&limit=50`, covering current `item` object with boolean legacy `track`, legacy `track` object, local file, and null item):

```json
{
  "href": "https://api.spotify.com/v1/playlists/0000000000000000000001/items?offset=0&limit=50&additional_types=track",
  "limit": 50,
  "next": "https://api.spotify.com/v1/playlists/0000000000000000000001/items?offset=50&limit=50&additional_types=track",
  "offset": 0,
  "previous": null,
  "total": 52,
  "items": [
    {
      "added_at": "2026-01-15T12:00:00Z",
      "added_by": {
        "id": "example_user",
        "type": "user",
        "uri": "spotify:user:example_user"
      },
      "is_local": false,
      "track": true,
      "item": {
        "id": "1111111111111111111111",
        "name": "Example Track One",
        "type": "track",
        "uri": "spotify:track:1111111111111111111111",
        "is_local": false,
        "artists": [
          { "id": "2222222222222222222221", "name": "Example Artist A", "type": "artist" },
          { "id": "2222222222222222222222", "name": "Example Artist B", "type": "artist" }
        ]
      }
    },
    {
      "added_at": "2026-01-16T12:00:00Z",
      "is_local": false,
      "track": {
        "id": "1111111111111111111112",
        "name": "Legacy Shape Track",
        "type": "track",
        "uri": "spotify:track:1111111111111111111112",
        "is_local": false,
        "artists": [
          { "id": "2222222222222222222223", "name": "Legacy Artist", "type": "artist" }
        ]
      }
    },
    {
      "added_at": "2026-01-17T12:00:00Z",
      "is_local": true,
      "item": {
        "id": null,
        "name": "Local Unmatched File",
        "type": "track",
        "uri": "spotify:local:Example+Artist:Example+Album:Local+Unmatched+File:180",
        "is_local": true,
        "artists": [
          { "id": null, "name": "Example Artist", "type": "artist" }
        ]
      }
    },
    {
      "added_at": "2026-01-18T12:00:00Z",
      "is_local": false,
      "item": null
    }
  ]
}
```

Web API error responses (`401`, `403`, and `429` with `QUOTA_EXCEEDED`):

```json
{
  "error": {
    "status": 401,
    "message": "The access token expired"
  }
}
```

```json
{
  "error": {
    "status": 403,
    "message": "Forbidden"
  }
}
```

```json
{
  "error": {
    "status": 429,
    "message": "Too many requests",
    "reason": "QUOTA_EXCEEDED"
  }
}
```

Spotify oEmbed success (`200 OK` from `GET https://open.spotify.com/oembed?url=...`) and error (`404 Not Found`):

```json
{
  "html": "<iframe width=\"100%\" height=\"352\" title=\"Spotify Embed: Sample Playlist\" frameborder=\"0\" src=\"https://open.spotify.com/embed/playlist/0000000000000000000001?utm_source=oembed\"></iframe>",
  "width": 456,
  "height": 352,
  "version": "1.0",
  "provider_name": "Spotify",
  "provider_url": "https://spotify.com",
  "type": "rich",
  "title": "Sample Playlist",
  "thumbnail_url": "https://i.scdn.co/image/example_cover_hash",
  "thumbnail_width": 300,
  "thumbnail_height": 300
}
```

```json
{
  "error": {
    "code": 404,
    "message": "Invalid URI: error in parsing"
  }
}
```

---

## 2. Discogs

Primary sources checked on 2026-12-07:

- [Discogs API v2.0 Documentation](https://www.discogs.com/developers/) (direct HTTP fetch returned a Cloudflare managed challenge on 2026-12-07 and was not bypassed; facts from `discogs.com/developers` were verified via web search index results and cross-checked against `python3-discogs-client`)
- `joalla/discogs_client` (`python3-discogs-client`) `master` at commit `dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef`: [`client.py`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/client.py), [`fetchers.py`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/fetchers.py), [`models.py`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/models.py), [`utils.py`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/utils.py), [`exceptions.py`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/exceptions.py), and recorded API fixtures [`releases_page=1&per_page=50.json`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/tests/res/users/example/collection/folders/0/releases_page=1&per_page=50.json), [`wants_per_page=50&page=1.json`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/tests/res/users/example/wants_per_page=50&page=1.json), and [`releases/1.json`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/tests/res/releases/1.json)

### 2.1 Base URL, authentication, and required headers

Base URL: `https://api.discogs.com` ([`client.py:14`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/client.py#L14), read 2026-12-07).

Required request headers for all three SoulSync Discogs calls:

| Header | Required | Value | Notes |
|---|---|---|---|
| `Authorization` | Yes | `Discogs token=<personal_access_token>` | Personal access token generated in Discogs Developer settings; matches `dashboard/routes/api_sources.py:663`. Prefer header auth over `python3-discogs-client`'s `?token=` query parameter (`fetchers.py:150`). |
| `User-Agent` | Yes | `SoulSync/2.0` | Discogs requires a unique non-generic RFC 1945 `User-Agent` on every request and blocks generic client strings. Matches `automator/sources/discogs.py:95` and `dashboard/routes/api_sources.py:664`. |

### 2.2 Rate limits, headers, and error responses

Rate limits verified via [Discogs API v2.0 Documentation](https://www.discogs.com/developers/) search index and [`fetchers.py:108-113,152-157`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/fetchers.py#L152-L157) (read 2026-12-07):

- **Window and ceiling.** Discogs enforces a 60-second moving window. Authenticated requests allow 60 requests per minute. Unauthenticated requests allow 25 requests per minute.
- **Rate-limit response headers** returned on API responses:
  - `X-Discogs-Ratelimit`: integer total requests allowed in the 60-second window (for example `60`).
  - `X-Discogs-Ratelimit-Used`: integer requests consumed so far in the current window.
  - `X-Discogs-Ratelimit-Remaining`: integer requests remaining in the current window.
- **HTTP `429 Too Many Requests` and `Retry-After` behavior.** Exceeding the limit returns HTTP `429` with JSON `{"message": "You are making requests too quickly."}`. Discogs does not guarantee a `Retry-After` header on `429` responses (confirmed indirectly by `python3-discogs-client`'s `@backoff` decorator in [`utils.py:44-75`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/utils.py#L44-L75), which performs jittered `2^i` exponential backoff on `429` without reading `Retry-After`). `HttpDiscogsClient` should proactively pace when `X-Discogs-Ratelimit-Remaining` reaches low values (such as `<= 1`), honor integer `Retry-After` seconds on `429` when present, and fall back to bounded exponential backoff when `Retry-After` is absent.

Standard error responses return `{"message": "<string>"}` ([`client.py:117`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/client.py#L117), [`fetchers.py:226`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/fetchers.py#L226), read 2026-12-07).

| HTTP status | Meaning | Adapter action |
|---|---|---|
| `401 Unauthorized` | Missing, revoked, or invalid token | Do not retry; return typed unauthorized error |
| `403 Forbidden` | Private collection or wantlist, or insufficient permission | Do not retry; return typed forbidden error |
| `404 Not Found` | Unknown username, folder, or release ID | Do not retry; return typed not-found error |
| `422 Unprocessable Entity` | Invalid parameter value | Do not retry; return typed invalid-request error |
| `429 Too Many Requests` | Moving-window rate limit exceeded | Honor `Retry-After` if present, else bounded exponential backoff |
| `500`, `502`, `503` | Upstream Discogs failure | Bounded retry or typed upstream error |

### 2.3 Pagination schema

Both collection and wantlist endpoints accept query parameters:

| Query parameter | Type | Default | Max | Notes |
|---|---|---|---|---|
| `page` | `integer` | `1` | `pagination.pages` | One-based page index |
| `per_page` | `integer` | `50` | `100` | `python3-discogs-client` defaults to `50` (`models.py:276`); `HttpDiscogsClient` requests `per_page=100` |

Response `pagination` object ([`releases_page=1&per_page=50.json`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/tests/res/users/example/collection/folders/0/releases_page=1&per_page=50.json), [`wants_per_page=50&page=1.json`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/tests/res/users/example/wants_per_page=50&page=1.json), read 2026-12-07):

| Field | Type | Optionality | Notes |
|---|---|---|---|
| `pagination.page` | `integer` | Required | Current 1-based page number |
| `pagination.pages` | `integer` | Required | Total number of pages (`0` or `1` when empty) |
| `pagination.per_page` | `integer` | Required | Page size applied by server |
| `pagination.items` | `integer` | Required | Total item count across all pages |
| `pagination.urls` | `object` | Required (may be `{}`) | Contains optional string links `first`, `prev`, `next`, `last` |
| `pagination.urls.next` | `string` | Optional | Omitted on the last page (`{}` on single-page wantlist); check `pagination.page < pagination.pages` rather than relying solely on `urls.next` |

### 2.4 Collection folder 0 releases (`GET /users/{username}/collection/folders/0/releases`)

Used by `automator/sources/discogs.py:99` (`user.collection_folders[0].releases`). Folder `0` is the built-in "All" collection folder.

- **URL.** `GET https://api.discogs.com/users/{username}/collection/folders/0/releases?page={page}&per_page=100` (percent-encode `{username}` as a single RFC 3986 path segment).
- **Headers.** `Authorization: Discogs token=<token>`, `User-Agent: SoulSync/2.0`.

Response (`200 OK`, `application/json`):

| Field path | Type | Optionality | Notes |
|---|---|---|---|
| `pagination` | `object` | Required | See section 2.3 |
| `releases` | `array<object>` | Required | Collection item instances on this page |
| `releases[].id` | `integer` | Optional/present | Discogs release ID (fallback if `basic_information.id` is absent) |
| `releases[].instance_id` | `integer` | Optional | Unique collection copy ID |
| `releases[].folder_id` | `integer` | Optional | Folder containing this instance |
| `releases[].rating` | `integer` | Optional | User rating `0` through `5` |
| `releases[].date_added` | `string` | Optional | ISO 8601 timestamp with offset |
| `releases[].status` | `string` | Optional | Checked by unavailable filter |
| `releases[].unavailable` | `boolean` | Optional (unconfirmed in Discogs docs) | Checked defensively per `automator/sources/discogs.py:33` |
| `releases[].locked` | `boolean` | Optional (unconfirmed in Discogs docs) | Checked defensively per `automator/sources/discogs.py:33` |
| `releases[].basic_information` | `object` | Optional (skip entry if null/absent) | Release summary |
| `releases[].basic_information.id` | `integer` | Optional/present | Release ID; SoulSync builds `source_id = "dc:{id}"` |
| `releases[].basic_information.title` | `string` | Optional/present | Release title; skip entry if empty or a placeholder |
| `releases[].basic_information.artists` | `array<object>` | Optional | Each element has `name` (`string`, may end with disambiguation suffix like `" (2)"`), `id`, `anv`, `join`, `role`, `tracks`, `resource_url` |
| `releases[].basic_information.status` | `string` | Optional | Checked by unavailable filter |
| `releases[].basic_information.unavailable` | `boolean` | Optional (unconfirmed in Discogs docs) | Checked defensively per `automator/sources/discogs.py:33` |
| `releases[].basic_information.locked` | `boolean` | Optional (unconfirmed in Discogs docs) | Checked defensively per `automator/sources/discogs.py:33` |
| `releases[].basic_information.year`, `formats`, `labels`, `genres`, `styles`, `master_id`, `master_url`, `thumb`, `cover_image`, `resource_url` | various | Optional | Ignored by SoulSync |

### 2.5 Wantlist releases (`GET /users/{username}/wants`)

Used by `automator/sources/discogs.py:101` (`user.wantlist`).

- **URL.** `GET https://api.discogs.com/users/{username}/wants?page={page}&per_page=100` (percent-encode `{username}` as a path segment).
- **Headers.** `Authorization: Discogs token=<token>`, `User-Agent: SoulSync/2.0`.
- **Response (`200 OK`, `application/json`).** Same `pagination` object and `basic_information` item structure as section 2.4, except the top-level list key is `wants` instead of `releases` ([`models.py:705`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/models.py#L705), [`wants_per_page=50&page=1.json`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/tests/res/users/example/wants_per_page=50&page=1.json), read 2026-12-07). Each element in `wants` carries `id`, `rating`, `notes`, `notes_public`, `resource_url`, optional defensive `status`, `unavailable`, and `locked` fields, and `basic_information`.

Unavailable, locked, and disambiguated-artist handling:

- **Unavailable and locked fields.** Discogs documents release `status` values (such as `"Accepted"`, `"Draft"`, `"Deleted"`, and `"Rejected"`). Whether Discogs ever emits boolean `unavailable` or `locked` keys on collection or wantlist entries is unconfirmed from primary Discogs documentation because `discogs.com/developers` was gated by Cloudflare and `python3-discogs-client` does not reference those keys. To preserve exact parity with `automator/sources/discogs.py:17-41` and `tests/test_automator_pipeline.py:780-859`, deserialize `unavailable: Option<bool>`, `locked: Option<bool>`, and `status: Option<String>` on both the outer item and `basic_information`, skip any entry where either has `unavailable == Some(true)`, `locked == Some(true)`, case-folded trimmed `status` in `{"deleted", "draft", "rejected", "unavailable", "locked", "private", "removed"}`, or blank or placeholder `basic_information.title` in `{"[deleted]", "[unavailable]", "[locked]", "[removed]", "[private]"}`, and tolerate malformed per-item JSON entries by skipping rather than failing the whole source.
- **Artist disambiguation cleanup.** Discogs appends numeric disambiguation suffixes such as `" (2)"` or `" (25)"` to `artists[].name` (confirmed directly in [`releases_page=1&per_page=50.json:141-168`](https://github.com/joalla/discogs_client/blob/dd8a88ba00ff7a01ea4fdb6322fd63e91e381fef/discogs_client/tests/res/users/example/collection/folders/0/releases_page=1&per_page=50.json#L141-L168), which contains `"Orion (2)"`, `"Royal (4)"`, `"Theory (3)"`, and `"Dr. Know (4)"`). Strip trailing `\s+\(\d+\)$` from each non-empty `artists[].name` and join with `", "`.

### 2.6 Single release details (`GET /releases/{release_id}`)

Used by `DiscogsTracklistService` (`dashboard/routes/api_sources.py:660-683`) with a 10-second timeout.

- **URL.** `GET https://api.discogs.com/releases/{release_id}` (percent-encode `{release_id}` as a path segment).
- **Headers.** `Authorization: Discogs token=<token>`, `User-Agent: SoulSync/2.0`.

Response (`200 OK`, `application/json`):

| Field path | Type | Optionality | Notes |
|---|---|---|---|
| `id` | `integer` | Required | Discogs release ID |
| `title` | `string` | Required | Release title |
| `status` | `string` | Optional | Release moderation status (for example `"Accepted"`) |
| `artists` | `array<object>` | Optional | Release-level artists |
| `tracklist` | `array<object>` | Optional (default `[]`) | Ordered tracklist entries |
| `tracklist[].position` | `string` | Optional (default `""`) | Track position such as `"A1"`, `"1"`, or `""` on headings |
| `tracklist[].title` | `string` | Optional (default `""`) | Track or heading title |
| `tracklist[].duration` | `string` | Optional (default `""`) | Duration string such as `"4:45"`, or `""` when unrecorded |
| `tracklist[].type_` | `string` | Optional | `"track"`, `"heading"`, or `"index"` |
| `tracklist[].sub_tracks` | `array<object>` | Optional | Present on `"index"` entries (nested track objects) |

Note on `type_` filtering: `dashboard/routes/api_sources.py:674-682` keeps only top-level entries where `type_ == "track"`, skipping `"heading"` and `"index"` entries. Older fixtures such as `python3-discogs-client`'s `releases/1.json` predated `type_`, whereas current Discogs API v2.0 responses emit `type_` on every tracklist element. Ticket #93 explicitly ports `type_ == "track"` filtering.

### 2.7 Scrubbed Discogs sample payloads

Collection folder 0 page 1 of 2 (`200 OK` from `GET /users/sample_collector/collection/folders/0/releases?page=1&per_page=100`, with headers `X-Discogs-Ratelimit: 60`, `X-Discogs-Ratelimit-Used: 1`, `X-Discogs-Ratelimit-Remaining: 59`, including one valid multi-artist disambiguated release and one deleted/locked release):

```json
{
  "pagination": {
    "page": 1,
    "pages": 2,
    "per_page": 100,
    "items": 3,
    "urls": {
      "next": "https://api.discogs.com/users/sample_collector/collection/folders/0/releases?page=2&per_page=100",
      "last": "https://api.discogs.com/users/sample_collector/collection/folders/0/releases?page=2&per_page=100"
    }
  },
  "releases": [
    {
      "id": 100001,
      "instance_id": 500001,
      "folder_id": 1,
      "rating": 0,
      "date_added": "2026-01-10T10:00:00-08:00",
      "basic_information": {
        "id": 100001,
        "title": "Sample Ambient Works",
        "year": 2024,
        "status": "Accepted",
        "artists": [
          { "id": 1001, "name": "Example Producer (2)", "join": "&" },
          { "id": 1002, "name": "Collaborator (14)", "join": "" }
        ]
      }
    },
    {
      "id": 100002,
      "instance_id": 500002,
      "folder_id": 1,
      "status": "Deleted",
      "locked": true,
      "basic_information": {
        "id": 100002,
        "title": "[Deleted]",
        "artists": [
          { "id": 1003, "name": "Removed Artist" }
        ]
      }
    }
  ]
}
```

Wantlist single-page response (`200 OK` from `GET /users/sample_collector/wants?page=1&per_page=100`):

```json
{
  "pagination": {
    "page": 1,
    "pages": 1,
    "per_page": 100,
    "items": 1,
    "urls": {}
  },
  "wants": [
    {
      "id": 200001,
      "rating": 4,
      "notes": "",
      "notes_public": false,
      "resource_url": "https://api.discogs.com/users/sample_collector/wants/200001",
      "basic_information": {
        "id": 200001,
        "title": "Sample Wantlist LP",
        "year": 2025,
        "artists": [
          { "id": 2001, "name": "Sample Duo (3)" }
        ]
      }
    }
  ]
}
```

Single release details (`200 OK` from `GET /releases/100001`, showing `"heading"`, `"track"`, and `"index"` entries):

```json
{
  "id": 100001,
  "status": "Accepted",
  "title": "Sample Ambient Works",
  "year": 2024,
  "artists": [
    { "id": 1001, "name": "Example Producer (2)" }
  ],
  "tracklist": [
    {
      "position": "",
      "type_": "heading",
      "title": "Side A",
      "duration": ""
    },
    {
      "position": "A1",
      "type_": "track",
      "title": "Opening Pulse",
      "duration": "4:32"
    },
    {
      "position": "A2",
      "type_": "track",
      "title": "Night Drift",
      "duration": "5:18"
    },
    {
      "position": "",
      "type_": "index",
      "title": "Closing Suite",
      "duration": "8:10",
      "sub_tracks": [
        {
          "position": "B1a",
          "type_": "track",
          "title": "Part I",
          "duration": "4:00"
        },
        {
          "position": "B1b",
          "type_": "track",
          "title": "Part II",
          "duration": "4:10"
        }
      ]
    }
  ]
}
```

Discogs error responses (`401`, `404`, and `429`):

```json
{
  "message": "You must authenticate to access this resource."
}
```

```json
{
  "message": "Release not found."
}
```

```json
{
  "message": "You are making requests too quickly."
}
```

---

## 3. yt-dlp helper releases, CLI JSON shapes, and YouTube oEmbed

Primary sources read on 2026-12-07:

- [GitHub REST API: Get the latest release](https://docs.github.com/en/rest/releases/releases#get-the-latest-release) and [Rate limits for the REST API](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) (verified via search index 2026-12-07)
- Live public release metadata fetched on 2026-12-07: `GET https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest` (returned tag `2026.12.06`, published `2026-12-06T01:09:05Z`, [release page](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.06))
- Release assets downloaded to scratch and inspected byte for byte on 2026-12-07: [`SHA2-256SUMS`](https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.06/SHA2-256SUMS) and [`yt-dlp_macos.zip`](https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.06/yt-dlp_macos.zip)
- `yt-dlp/yt-dlp` source at tag `2026.12.06`: [`README.md`](https://github.com/yt-dlp/yt-dlp/blob/2026.12.06/README.md), [`yt_dlp/options.py`](https://github.com/yt-dlp/yt-dlp/blob/2026.12.06/yt_dlp/options.py), [`yt_dlp/YoutubeDL.py`](https://github.com/yt-dlp/yt-dlp/blob/2026.12.06/yt_dlp/YoutubeDL.py), [`yt_dlp/update.py`](https://github.com/yt-dlp/yt-dlp/blob/2026.12.06/yt_dlp/update.py), [`yt_dlp/extractor/youtube/_tab.py`](https://github.com/yt-dlp/yt-dlp/blob/2026.12.06/yt_dlp/extractor/youtube/_tab.py), and [`yt_dlp/extractor/youtube/_video.py`](https://github.com/yt-dlp/yt-dlp/blob/2026.12.06/yt_dlp/extractor/youtube/_video.py)
- [oEmbed 1.0 Specification](https://oembed.com/) and [oEmbed providers registry](https://oembed.com/providers.json)

### 3.1 GitHub Releases API (`releases/latest`)

Endpoint: `GET https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest` (unauthenticated).

Request headers:

| Header | Required | Value | Notes |
|---|---|---|---|
| `Accept` | Recommended | `application/vnd.github+json` | Standard GitHub REST media type |
| `X-GitHub-Api-Version` | Recommended | `2022-11-28` | Current GitHub REST API version |
| `User-Agent` | Yes | `SoulSync/2.0` | GitHub rejects requests without a `User-Agent` header |

Rate limits and errors:

- Unauthenticated requests to `api.github.com` are limited to **60 requests per hour per IP address**. GitHub returns `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` (Unix epoch seconds).
- Exceeding the limit returns HTTP `403 Forbidden` or `429 Too Many Requests` with `{"message": "API rate limit exceeded...", "documentation_url": "..."}`. Weekly checks (`engine.yt_dlp_last_checked_at`) stay far below this limit; on update check failure, preserve the existing active yt-dlp helper without flagging `YtDlpMissing`.
- Asset downloads from `browser_download_url` redirect (`302 Found`) to `objects.githubusercontent.com`; `reqwest` follows redirects by default.

Response (`200 OK`, `application/json`, verified against live `2026.12.06` response on 2026-12-07):

| Field path | Type | Optionality | Notes |
|---|---|---|---|
| `tag_name` | `string` | Required | Release version tag, for example `"2026.12.06"` |
| `name` | `string` | Optional/nullable | Human-readable release title, for example `"yt-dlp 2026.12.06"` |
| `published_at` | `string` (ISO 8601 UTC) | Optional/nullable | Publication timestamp |
| `html_url` | `string` | Optional | Release web page URL |
| `draft` | `boolean` | Optional | Always `false` on `/releases/latest` |
| `prerelease` | `boolean` | Optional | Always `false` on `/releases/latest` |
| `assets` | `array<object>` | Required | Release executables, archives and checksum files (24 assets in `2026.12.06`) |
| `assets[].name` | `string` | Required | Exact filename; SoulSync looks up `"yt-dlp_macos.zip"` and `"SHA2-256SUMS"` |
| `assets[].browser_download_url` | `string` | Required | Direct HTTPS download URL |
| `assets[].size` | `integer` | Required | File size in bytes (`54194372` for `yt-dlp_macos.zip`, `1595` for `SHA2-256SUMS` in `2026.12.06`) |
| `assets[].content_type` | `string` | Optional | `"application/zip"` for `yt-dlp_macos.zip`, `"application/octet-stream"` for `SHA2-256SUMS` |
| `assets[].digest` | `string` | Optional/nullable | GitHub-computed asset digest formatted as `"sha256:<64 hex chars>"`; still verify against the downloaded `SHA2-256SUMS` asset per plan |

### 3.2 `SHA2-256SUMS` format

Inspected directly in `2026.12.06`'s `SHA2-256SUMS` (1,595 bytes, 19 lines, UTF-8, Unix LF `\n`, zero CR bytes) and verified in [`yt_dlp/update.py:459-471`](https://github.com/yt-dlp/yt-dlp/blob/2026.12.06/yt_dlp/update.py#L459-L471) (read 2026-12-07):

- Each non-empty line has the exact format: `<64 lowercase hex digits>  <filename>\n` (separated by **two ASCII spaces**, no `*` binary marker prefix, no leading `./`).
- Example line from `2026.12.06`:
  `c3cbf6c48e3bfcee55a645b4d801b3840641ba49e1223afc2c2db42e7d91f58a  yt-dlp_macos.zip`
- Parsing rule for `YtDlpManager`: iterate lines, trim trailing `\r\n`, split on ASCII whitespace into exactly `(hex_digest, filename)` (also stripping an optional single leading `*` on `filename` in case GNU binary-mode output ever appears), match `filename == "yt-dlp_macos.zip"` strictly by exact equality (do not use `ends_with`, which could match a different suffix if another filename ended with it), validate `hex_digest.len() == 64` and all ASCII hex digits, compare case-insensitively against the computed SHA-256 of the downloaded zip bytes, and abort before unpacking if missing or mismatched.
- Verified on 2026-12-07: `shasum -a 256 yt-dlp_macos.zip` produced `c3cbf6c48e3bfcee55a645b4d801b3840641ba49e1223afc2c2db42e7d91f58a`, matching both `SHA2-256SUMS` and `assets[].digest`.

### 3.3 `yt-dlp_macos.zip` internal archive layout

Inspected directly with Python `zipfile` on release `2026.12.06` (`yt-dlp_macos.zip`, 54,194,372 bytes) on 2026-12-07:

- **Top-level layout.** Flat archive root with exactly two top-level entries:
  1. `yt-dlp_macos` (regular file, 10,685,072 bytes, POSIX mode `0o100755`, universal fat Mach-O binary magic `0xcafebabe`).
  2. `_internal/` (folder, mode `0o40755`) holding the PyInstaller 6+ onedir runtime (`Python`, `Python.framework/...`, `libssl.3.dylib`, `libcrypto.3.dylib`, `libzstd.1.dylib`, Python extension `.so` modules, and data files).
- **Entry counts and total size.** 162 entries total (28 folders, 134 regular files, 0 symlinks), 129,401,173 bytes (123.4 MiB) uncompressed.
- **POSIX executable bits.** All entries record Unix creator (`create_system == 3`) with explicit mode bits in `external_attr >> 16`. 107 regular files carry `0o100755` (`yt-dlp_macos` plus shared libraries and compiled extensions under `_internal/`). The extractor must restore POSIX permissions from each entry's `unix_mode()`.
- **Symlinks.** Release `2026.12.06` contains zero symlink entries (`S_IFLNK == 0`). `Python.framework/Python`, `Versions/Current/Python`, and `Versions/3.14/Python` are stored as regular `0o100755` files. Because a future yt-dlp build script could re-enable symlink preservation, the Rust extractor should inspect `unix_mode() & 0o170000 == 0o120000` and reject symlinks whose target is absolute or resolves outside the version staging folder, while rejecting any entry path with `..`, leading `/`, or Windows drive prefixes (`zip-slip` guard).
- **Compression methods.** Only method `0` (`STORED`, 36 entries) and method `8` (`DEFLATED`, 126 entries). Rust `zip` crate with `default-features = false, features = ["deflate"]` handles every entry using the existing `flate2` dependency with zero C or OpenSSL crates.
- **Why `-U` cannot update this bundle.** [`yt_dlp/update.py:72-89,144-160`](https://github.com/yt-dlp/yt-dlp/blob/2026.12.06/yt_dlp/update.py#L144-L160) detects the `_internal` PyInstaller onedir layout as `darwin_dir` and lists `darwin_dir` in `_NON_UPDATEABLE_REASONS` (`"Auto-update is not supported for unpackaged executables; Re-download the latest release"`). Always pass `--no-update` when invoking `yt-dlp_macos`.
- **Executable path.** After unpacking `yt-dlp_macos.zip` into `<data_dir>/yt-dlp/versions/<tag>/` and pointing `<data_dir>/yt-dlp/active` to `versions/<tag>`, the helper executable path is `<data_dir>/yt-dlp/active/yt-dlp_macos`.

### 3.4 CLI flags and JSON stdout shapes

Exact CLI equivalents for the two `YoutubeDL` calls in `automator/youtube.py`, verified against [`yt_dlp/options.py`](https://github.com/yt-dlp/yt-dlp/blob/2026.12.06/yt_dlp/options.py) and [`yt_dlp/YoutubeDL.py`](https://github.com/yt-dlp/yt-dlp/blob/2026.12.06/yt_dlp/YoutubeDL.py) at tag `2026.12.06` (read 2026-12-07):

1. **Flat playlist listing** (replaces `automator/youtube.py:31-79`):
   - Flags: `--no-update --flat-playlist --dump-single-json --no-warnings --ignore-errors --socket-timeout 30 -- <playlist_url>`
   - Note on `--flat-playlist` (`options.py:502-506`): sets `extract_flat = "in_playlist"` (identical to `extract_flat: True` for playlist URLs in `YoutubeDL.py:1924-1926`).
   - Note on `-J` / `--dump-single-json` (`options.py:1314-1318`, `YoutubeDL.py:3694-3696`): implies `--quiet` and `--simulate`, runs `post_extract(res)`, and prints a single JSON line (`json.dumps(sanitize_info(res))`) to stdout.
   - Top-level playlist JSON fields (`yt_tab.py:2452`, `YoutubeDL.py:3738-3772`):

| Field path | Type | Optionality | Notes |
|---|---|---|---|
| `_type` | `string` | Present (`"playlist"`) | Set by `playlist_result()` |
| `id` | `string` | Optional | YouTube playlist ID |
| `title` | `string` | Optional | Playlist title |
| `entries` | `array<object \| null>` | Optional/present | May contain `null` elements when `--ignore-errors` skips failed entries |
| `entries[].id` | `string` | Optional/nullable | 11-char YouTube video ID; skip entry if absent or empty |
| `entries[].title` | `string` | Optional/nullable | Video title, or `"[Private video]"` / `"[Deleted video]"` for unavailable entries; filter case-insensitively per `automator/youtube.py:11-18` |
| `entries[].url` | `string` | Optional | Watch or Shorts URL |
| `entries[].channel` | `string` | Optional/nullable | Channel display name when present in playlist renderer (`yt_tab.py:133-149`) |
| `entries[].uploader` | `string` | Optional/nullable | Set equal to `channel` (`yt_tab.py:151`) |
| `entries[].description` | `string` | Optional/nullable | Usually `null` in flat playlist renderers (`yt_tab.py:84,146`) |
| `entries[].duration` | `integer` or `float` | Optional/nullable | Video length in seconds |
| `entries[].availability` | `string` | Optional/nullable | `"public"`, `"private"`, `"unlisted"`, or `null` |

2. **Single-video metadata** (replaces `automator/youtube.py:82-107`, used only if ticket #89's deno spike picks Branch A or C):
   - Flags: `--no-update --skip-download --dump-single-json --no-warnings --ignore-errors --socket-timeout 30 -- https://www.youtube.com/watch?v=<video_id>`
   - Note on `yt-dlp-ejs` and JavaScript runtime (`README.md:203-215`): full YouTube extraction lists `yt-dlp-ejs` plus a JavaScript runtime (`deno` recommended) as required for full YouTube support; ticket #89 tests whether single-video metadata or flat listing requires `deno` in practice.
   - Single-video JSON fields (`yt_video.py:4259-4293,4616-4620`, `YoutubeDL.py:3738-3772`):

| Field | Type | Optionality | Notes |
|---|---|---|---|
| `_type` | `string` | Present (`"video"`) | Default set in `sanitize_info()` |
| `id` | `string` | Required on valid object | YouTube video ID |
| `title` | `string` | Optional/nullable | Video title |
| `uploader` | `string` | Optional/nullable | Set to `info.get('channel')` (`yt_video.py:4617`); used as `channel_name` in `automator/youtube.py:105` |
| `channel` | `string` | Optional/nullable | Channel display name; fallback if `uploader` is null |
| `description` | `string` | Optional/nullable | Full video description (may be `""` or `null`); `TitleParser` truncates to 500 characters |
| `duration` | `integer` or `float` | Optional/nullable | Video length in seconds |
| `webpage_url` | `string` | Optional | Canonical watch URL |

3. **Process exit codes and stdout edge cases under `--ignore-errors -J`.**
   - [`YoutubeDL.py:1072-1101,3694-3696,3740-3741`](https://github.com/yt-dlp/yt-dlp/blob/2026.12.06/yt_dlp/YoutubeDL.py#L1072-L1101) shows that `trouble()` writes `ERROR: ...` to stderr and sets `_download_retcode = 1` without raising when `ignoreerrors` is true.
   - If a single video fails or a whole playlist fails, `extract_info` returns `None`, `sanitize_info(None)` returns `None`, and `--dump-single-json` prints literal `null` to stdout and exits with code `1`.
   - If a playlist succeeds with some failed entries, `--dump-single-json` prints the playlist JSON object (possibly containing `null` items in `entries`) and exits with code `0` or `1`.
   - Always pass `--` before the URL so a malformed input starting with `-` is never parsed as a CLI option. Enforce a hard process timeout and kill the child process on timeout or cancellation.

### 3.5 YouTube oEmbed endpoint

Used by `SourceProbe` (`dashboard/routes/api_sources.py:344-360`) for playlist probing, and by `YoutubeSource` enrichment if ticket #89 picks Branch B. Primary sources are [oEmbed 1.0 Specification](https://oembed.com/) and [oEmbed providers registry](https://oembed.com/providers.json) (read 2026-12-07).

- **URL.** `GET https://www.youtube.com/oembed?url=<percent-encoded YouTube URL>&format=json` (unauthenticated).
- **Supported URL schemes.** `oembed.com/providers.json` (read 2026-12-07) lists `https://*.youtube.com/watch*`, `https://youtu.be/*`, `https://*.youtube.com/playlist?list=*`, `https://youtube.com/playlist?list=*`, `https://*.youtube.com/shorts*`, `https://*.youtube.com/embed/*`, and `https://*.youtube.com/live*`.
- **Headers.** `User-Agent: SoulSync/2.0` (matching `dashboard/routes/api_sources.py:352`).
- **Query parameters.** `url` (`string`, required, URL-encoded) and `format=json` (`string`, required to guarantee JSON rather than XML).

Success response (`200 OK`, `application/json`):

| Field | Type | Spec requirement (`video` type) | Notes |
|---|---|---|---|
| `title` | `string` | Optional in oEmbed 1.0, returned for public videos and playlists | Used by `SourceProbe` |
| `author_name` | `string` | Optional in oEmbed 1.0, returned for public videos and playlists | Channel name; used as context in Branch B enrichment |
| `author_url` | `string` | Optional | Channel URL |
| `type` | `string` | Required (`"video"`) | Resource type |
| `version` | `string` | Required (`"1.0"`) | oEmbed version |
| `provider_name` | `string` | Optional (`"YouTube"`) | Provider name |
| `provider_url` | `string` | Optional (`"https://www.youtube.com/"`) | Provider URL |
| `width` | `integer` | Required | Embed width in pixels |
| `height` | `integer` | Required | Embed height in pixels |
| `html` | `string` | Required | `<iframe>` embed HTML |
| `thumbnail_url` | `string` | Optional | Thumbnail image URL |
| `thumbnail_width` | `integer` | Optional | Present when `thumbnail_url` is present |
| `thumbnail_height` | `integer` | Optional | Present when `thumbnail_url` is present |

- **Absent fields.** YouTube oEmbed never returns a video `description`.
- **Error responses.** oEmbed 1.0 Section 2.3.5 defines `404 Not Found` (unknown or deleted item), `401 Unauthorized` (private or non-embeddable item), and `501 Not Implemented` (unsupported format). YouTube may also return `400 Bad Request` on invalid URLs, and error bodies can be plain text rather than JSON. Check HTTP status before deserializing JSON.

### 3.6 Scrubbed GitHub Releases, `SHA2-256SUMS`, yt-dlp CLI, and YouTube oEmbed samples

GitHub Releases API response (`200 OK` from `GET /repos/yt-dlp/yt-dlp/releases/latest`):

```json
{
  "tag_name": "2026.12.06",
  "name": "yt-dlp 2026.12.06",
  "draft": false,
  "prerelease": false,
  "published_at": "2026-12-06T01:09:05Z",
  "html_url": "https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.06",
  "assets": [
    {
      "name": "SHA2-256SUMS",
      "content_type": "application/octet-stream",
      "size": 1595,
      "digest": "sha256:5c1fd3cea8ab22020eda0e5abc37167c7fe9a9c5c671be4eec066febf72bdb0f",
      "browser_download_url": "https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.06/SHA2-256SUMS"
    },
    {
      "name": "yt-dlp_macos.zip",
      "content_type": "application/zip",
      "size": 54194372,
      "digest": "sha256:c3cbf6c48e3bfcee55a645b4d801b3840641ba49e1223afc2c2db42e7d91f58a",
      "browser_download_url": "https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.06/yt-dlp_macos.zip"
    }
  ]
}
```

`SHA2-256SUMS` excerpt (exact two-space separator and Unix LF):

```text
4cc85940e10e5d7f8705d1461dba87fda6d9f703fc3ea3de978349c4492c1417  yt-dlp_macos
c3cbf6c48e3bfcee55a645b4d801b3840641ba49e1223afc2c2db42e7d91f58a  yt-dlp_macos.zip
```

yt-dlp flat playlist stdout JSON (`--no-update --flat-playlist --dump-single-json --no-warnings --ignore-errors --socket-timeout 30`, showing normal entries, a private placeholder, a deleted placeholder, and a `null` entry):

```json
{
  "_type": "playlist",
  "id": "PL00000000000000000000000000000001",
  "title": "Sample YouTube Playlist",
  "entries": [
    {
      "_type": "url",
      "ie_key": "Youtube",
      "id": "aaaaaaaaaaa",
      "url": "https://www.youtube.com/watch?v=aaaaaaaaaaa",
      "title": "Example Artist - Example Song (Official Audio)",
      "description": null,
      "duration": 215,
      "channel_id": "UC0000000000000000000001",
      "channel": "Example Artist",
      "uploader": "Example Artist",
      "availability": "public"
    },
    {
      "_type": "url",
      "ie_key": "Youtube",
      "id": "bbbbbbbbbbb",
      "url": "https://www.youtube.com/watch?v=bbbbbbbbbbb",
      "title": "[Private video]",
      "description": null,
      "duration": null,
      "channel": null,
      "uploader": null
    },
    {
      "_type": "url",
      "ie_key": "Youtube",
      "id": "ccccccccccc",
      "url": "https://www.youtube.com/watch?v=ccccccccccc",
      "title": "[Deleted video]",
      "description": null,
      "duration": null,
      "channel": null,
      "uploader": null
    },
    null
  ]
}
```

yt-dlp single-video metadata stdout JSON (`--no-update --skip-download --dump-single-json --no-warnings --ignore-errors --socket-timeout 30`):

```json
{
  "_type": "video",
  "id": "aaaaaaaaaaa",
  "title": "Untitled Track Live Session",
  "uploader": "Example Artist",
  "channel": "Example Artist",
  "description": "Recorded live in Berlin.\nArtist: Example Artist\nTrack: Midnight Signal",
  "duration": 248,
  "webpage_url": "https://www.youtube.com/watch?v=aaaaaaaaaaa"
}
```

YouTube oEmbed response (`200 OK` from `GET https://www.youtube.com/oembed?url=...&format=json`):

```json
{
  "title": "Sample YouTube Playlist",
  "author_name": "Example Channel",
  "author_url": "https://www.youtube.com/@examplechannel",
  "type": "video",
  "height": 113,
  "width": 200,
  "version": "1.0",
  "provider_name": "YouTube",
  "provider_url": "https://www.youtube.com/",
  "thumbnail_height": 360,
  "thumbnail_width": 480,
  "thumbnail_url": "https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg",
  "html": "<iframe width=\"200\" height=\"113\" src=\"https://www.youtube.com/embed/videoseries?list=PL00000000000000000000000000000001\" frameborder=\"0\" allowfullscreen></iframe>"
}
```

---

## 4. Anthropic Messages API

Primary sources read directly from Anthropic's documentation on 2026-12-07 (no Anthropic API call was made):

- [Models overview](https://platform.claude.com/docs/en/models/overview)
- [Claude Haiku 5.5 overview](https://platform.claude.com/docs/en/models/haiku-5-5/overview)
- [Claude Haiku 5.5 migration guide](https://platform.claude.com/docs/en/models/haiku-5-5/migration-guide)
- [Claude Haiku 4.5 overview](https://platform.claude.com/docs/en/models/haiku-4-5/overview)
- [Model deprecations](https://platform.claude.com/docs/en/about-claude/model-deprecations)
- [Messages API reference](https://platform.claude.com/docs/en/api/messages)
- [API versions](https://platform.claude.com/docs/en/api/versioning)
- [Structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)
- [Adaptive thinking](https://platform.claude.com/docs/en/build-with-claude/thinking)
- [Effort](https://platform.claude.com/docs/en/build-with-claude/effort)
- [Claude API errors](https://platform.claude.com/docs/en/api/errors)
- [Rate limits](https://platform.claude.com/docs/en/api/rate-limits)

### 4.1 Endpoint, required headers, and current Haiku model ID

Endpoint: `POST https://api.anthropic.com/v1/messages` ([Messages API reference](https://platform.claude.com/docs/en/api/messages), read 2026-12-07).

Required request headers:

| Header | Required | Value | Notes |
|---|---|---|---|
| `x-api-key` | Yes | Stored Anthropic API key | Sensitive secret; never log or include in `Debug`, `Display`, or errors |
| `anthropic-version` | Yes | `2026-10-21` | Latest recommended API version ([API versions](https://platform.claude.com/docs/en/api/versioning), read 2026-12-07); `2023-06-01` remains supported |
| `content-type` | Yes | `application/json` | UTF-8 JSON request body |

No `anthropic-beta` header is required for GA structured outputs (`output_config.format`) ([Structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs), read 2026-12-07).

Current official small Haiku model compared with the Python code (`automator/parser.py:86,110` and `automator/sources/textfile.py:248`):

| Model | Claude API ID | Lifecycle state on 2026-12-07 | Base pricing (prompts up to 100K tokens) | Thinking default | Retirement floor |
|---|---|---|---|---|---|
| Claude Haiku 5.5 (current) | `claude-haiku-5-5` | Active (latest, released 2026-10-07) | `$0.10` / input MTok, `$0.50` / output MTok | Adaptive thinking ON (`medium` effort); accepts `{"type": "disabled"}` | Not sooner than 2027-10-07 |
| Claude Haiku 4.5 (Python hard-coded) | `claude-haiku-4-5-20251001` (alias `claude-haiku-4-5`) | Active (legacy, released 2025-10-15) | `$1.00` / input MTok, `$5.00` / output MTok | Off unless `thinking: {"type": "enabled", "budget_tokens": N}` | Not sooner than 2026-10-15 (past floor) |

Key migration facts when moving `TitleParser` from `claude-haiku-4-5-20251001` to `claude-haiku-5-5` ([Claude Haiku 5.5 migration guide](https://platform.claude.com/docs/en/models/haiku-5-5/migration-guide), [Adaptive thinking](https://platform.claude.com/docs/en/build-with-claude/thinking), read 2026-12-07):

- **Fixed dateless ID.** `claude-haiku-5-5` is a pinned snapshot with no date suffix and no separate alias.
- **Disable adaptive thinking for short title extraction.** On `claude-haiku-5-5`, omitting `thinking` enables adaptive thinking at `medium` effort, and thinking tokens count toward `max_tokens`. With `max_tokens: 128` (from `automator/parser.py:87` and ticket #91), default thinking can stop with `stop_reason: "max_tokens"` before emitting the JSON text block. `claude-haiku-5-5` accepts `"thinking": {"type": "disabled"}` at `high` effort or below (including default `medium`, with no `display` field). Turning thinking off avoids thinking latency and thinking token cost and keeps `max_tokens: 128` safe.
- **Tokenizer expansion.** `claude-haiku-5-5` uses the Claude 4.7+ tokenizer, where the same text counts as approximately 30 percent more tokens than on Claude Haiku 4.5. A three-field `{artist, title, version}` JSON object still fits well within `max_tokens: 128` once thinking is disabled.
- **Disallowed legacy fields.** Never send `temperature`, `top_p`, or `top_k` (removed in API version `2026-10-21`, HTTP `400` error), never send `thinking: {"type": "enabled", "budget_tokens": N}` (HTTP `400` on Claude Haiku 5.5), and never end `messages` with an `assistant` prefill turn (HTTP `400` on Claude Haiku 5.5 and incompatible with `output_config.format`).

### 4.2 Request body and structured JSON output mechanism

In Python, `automator/parser.py:85-92` and `automator/sources/textfile.py:247-254` call `client.messages.parse(..., output_format=SongParseResult)`. Anthropic's documentation explains that the SDK converts the Pydantic model into `output_config.format` with `type: "json_schema"` on the wire and sends no beta header ([Structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs), read 2026-12-07). Sending the deprecated top-level `output_format` parameter directly without `anthropic-beta: structured-outputs-2025-11-13` returns HTTP `400`.

Request body fields for `HttpAnthropicClient`:

| Field | Type | Required | Value in SoulSync |
|---|---|---|---|
| `model` | `string` | Yes | `"claude-haiku-5-5"` |
| `max_tokens` | `integer` | Yes | `128` (safe with `thinking.type = "disabled"`) |
| `thinking` | `object` | Recommended | `{"type": "disabled"}` |
| `system` | `string` (or `array<TextBlockParam>`) | Optional | Exact system prompt ported from `automator/parser.py` (`_SYSTEM_PROMPT`, `_CONTEXT_SYSTEM_PROMPT`) or `automator/sources/textfile.py` (`_SYSTEM_PROMPT`) |
| `messages` | `array<MessageParam>` | Yes | `[{"role": "user", "content": "<title or formatted context>"}]` (for context calls, truncate `description` to 500 characters per `automator/parser.py:106`) |
| `output_config` | `object` | Yes | `{"format": {"type": "json_schema", "schema": ...}}` with `additionalProperties: false` and `required: ["artist", "title", "version"]` |

JSON Schema rules verified in [Structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs) (read 2026-12-07):

- Every object schema must set `"additionalProperties": false`.
- List all three fields (`"artist"`, `"title"`, `"version"`) in `"required"` to keep grammar compilation trivial and deterministic.
- Compiled grammars are cached server-side for 24 hours from last use; keeping the exact schema structure constant avoids recompilation latency.

### 4.3 Response JSON shape and stop reasons

Success response (`200 OK`, `application/json`, [Messages API reference](https://platform.claude.com/docs/en/api/messages), read 2026-12-07):

| Field | Type | Optionality | Notes |
|---|---|---|---|
| `id` | `string` | Required | Unique message ID (for example `"msg_..."`) |
| `type` | `string` | Required | Always `"message"` |
| `role` | `string` | Required | Always `"assistant"` |
| `model` | `string` | Required | Model ID that served the request |
| `content` | `array<ContentBlock>` | Required | Array of typed blocks; find the block with `"type": "text"` and read its `"text"` string (never index `content[0]` blindly) |
| `content[].type` | `string` | Required | `"text"` for JSON output (may also see `"thinking"` if thinking were enabled) |
| `content[].text` | `string` | Present when `type == "text"` | Valid JSON string matching `{artist, title, version}` |
| `stop_reason` | `string` or `null` | Non-null in non-streaming responses | `"end_turn"`, `"max_tokens"`, `"stop_sequence"`, `"tool_use"`, `"pause_turn"`, `"refusal"`, or `"model_context_window_exceeded"` |
| `stop_sequence` | `string` or `null` | Nullable | Custom stop sequence hit, or `null` |
| `stop_details` | `object` or `null` | Nullable | Present on `"refusal"` with `type`, `category`, and `explanation` |
| `usage` | `object` | Required | Token counts including `input_tokens`, `output_tokens`, optional `cache_creation_input_tokens`, `cache_read_input_tokens`, `output_tokens_details` |

Structured output validity checks ([Structured outputs, Invalid outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs#invalid-outputs), read 2026-12-07):

- Even with `200 OK` and `output_config.format`, `"stop_reason": "refusal"` or `"stop_reason": "max_tokens"` can return text that does not match the JSON schema. Treat any `stop_reason` other than `"end_turn"` (or missing text block, or JSON deserialization failure) as a typed error so `TitleParser` logs a non-secret warning and falls back to `parse_heuristic`.

### 4.4 Rate limits, error envelope, and retry rules

Response headers ([Claude API errors](https://platform.claude.com/docs/en/api/errors), [Rate limits](https://platform.claude.com/docs/en/api/rate-limits), read 2026-12-07):

- `request-id`: unique Anthropic request ID (echoed in error JSON as `request_id`; safe to log).
- `x-should-retry`: optional `"true"` or `"false"` server directive taking priority over status-code retry rules.
- `retry-after`: optional integer seconds to wait before retrying on `429` or `529` (absent on spend-cap `429`).
- `anthropic-ratelimit-requests-limit`, `anthropic-ratelimit-requests-remaining`, `anthropic-ratelimit-requests-reset`, `anthropic-ratelimit-input-tokens-*`, `anthropic-ratelimit-output-tokens-*`, `anthropic-ratelimit-tokens-*`: token-bucket rate limit telemetry (Start tier for Claude Haiku 5.5: 4,000 RPM, 2,000,000 ITPM, 400,000 OTPM).

Error JSON envelope (`application/json`):

```json
{
  "type": "error",
  "error": {
    "type": "<error_type>",
    "message": "<human_message>",
    "details": { "error_code": "<optional_code>" }
  },
  "request_id": "req_..."
}
```

HTTP error status codes and retry policy ([Claude API errors](https://platform.claude.com/docs/en/api/errors), read 2026-12-07):

| HTTP status | `error.type` | Retryable | Notes |
|---|---|---|---|
| `400` | `invalid_request_error` | No | Malformed body, invalid schema, removed parameter (`temperature`), or user-set spend limit reached |
| `401` | `authentication_error` | No | Invalid, revoked, or expired `x-api-key` |
| `402` | `billing_error` | No | Account billing or payment problem |
| `403` | `permission_error` | No | Key lacks permission for workspace or resource |
| `404` | `not_found_error` | No | Bad path or retired model ID |
| `408` | timeout | Yes | Retry if `x-should-retry` is not `"false"` |
| `409` | `conflict_error` | Yes | Retry if `x-should-retry` is not `"false"` |
| `413` | `request_too_large` | No | Body exceeds 128 MB Messages API limit |
| `429` | `rate_limit_error` | Conditional | Retry (honoring `retry-after` if present, else backoff) UNLESS `error.details.error_code == "enforced_spend_limit_reached"` or `x-should-retry: false` |
| `500` | `api_error` | Yes | Retry unless `x-should-retry: false` |
| `504` | `timeout_error` | Yes | Retry unless `x-should-retry: false` |
| `529` | `overloaded_error` | Yes | Temporary API overload; retry with `retry-after` or exponential backoff |

Retry algorithm matching Anthropic's documented SDK rules and `automator/parser.py:28` (`max_retries=3`, `timeout=30.0`):

1. Check `x-should-retry` header first: if `"false"`, stop immediately; if `"true"`, retry up to the retry cap (`3`).
2. Otherwise retry transport/timeout errors and statuses `408`, `409`, `429` (except `error.details.error_code == "enforced_spend_limit_reached"`), and `>= 500` (including `500`, `504`, `529`).
3. Wait `retry-after` seconds when present (clamped to a reasonable bound); otherwise use exponential backoff (`0.5s` to `8s` with jitter).
4. After exhausting retries or on non-retryable errors, return a typed `AnthropicError` (never containing `x-api-key`) so `TitleParser` falls back to `parse_heuristic`.

### 4.5 Scrubbed Anthropic Messages API sample payloads

Request body (`POST https://api.anthropic.com/v1/messages`, headers `x-api-key: TEST_ANTHROPIC_KEY`, `anthropic-version: 2026-10-21`, `content-type: application/json`):

```json
{
  "model": "claude-haiku-5-5",
  "max_tokens": 128,
  "thinking": {
    "type": "disabled"
  },
  "system": "You are a music metadata extractor. Given a YouTube video title, extract the artist, song title, and version qualifier.",
  "messages": [
    {
      "role": "user",
      "content": "Example Artist - Example Song (Sample Remix) (Official Audio)"
    }
  ],
  "output_config": {
    "format": {
      "type": "json_schema",
      "schema": {
        "type": "object",
        "properties": {
          "artist": { "type": "string" },
          "title": { "type": "string" },
          "version": { "type": "string" }
        },
        "required": ["artist", "title", "version"],
        "additionalProperties": false
      }
    }
  }
}
```

Success response (`200 OK`):

```json
{
  "id": "msg_01TEST000000000000000001",
  "type": "message",
  "role": "assistant",
  "model": "claude-haiku-5-5",
  "content": [
    {
      "type": "text",
      "text": "{\"artist\":\"Example Artist\",\"title\":\"Example Song\",\"version\":\"Sample Remix\"}"
    }
  ],
  "stop_reason": "end_turn",
  "stop_sequence": null,
  "stop_details": null,
  "usage": {
    "input_tokens": 142,
    "output_tokens": 24
  }
}
```

Retryable rate-limit error (`429 Too Many Requests`, header `retry-after: 2`):

```json
{
  "type": "error",
  "error": {
    "type": "rate_limit_error",
    "message": "Number of request tokens has exceeded your per-minute rate limit."
  },
  "request_id": "req_01TEST000000000000000002"
}
```

Non-retryable monthly spend-cap error (`429 Too Many Requests`, no `retry-after` header):

```json
{
  "type": "error",
  "error": {
    "type": "rate_limit_error",
    "message": "You have reached your API usage limits for this month.",
    "details": {
      "error_code": "enforced_spend_limit_reached"
    }
  },
  "request_id": "req_01TEST000000000000000003"
}
```

Overloaded error (`529`):

```json
{
  "type": "error",
  "error": {
    "type": "overloaded_error",
    "message": "Overloaded"
  },
  "request_id": "req_01TEST000000000000000004"
}
```

Non-retryable authentication error (`401 Unauthorized`):

```json
{
  "type": "error",
  "error": {
    "type": "authentication_error",
    "message": "invalid x-api-key"
  },
  "request_id": "req_01TEST000000000000000005"
}
```
