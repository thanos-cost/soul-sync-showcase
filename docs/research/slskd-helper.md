# slskd 0.26.2 helper reference

This note was researched on 2026-12-06 for ticket #58, part of spec #57 and Phase 2 of `docs/plans/self-contained-app.md`. Primary sources inspected include the `slskd` repository at tag `0.26.2` and commit `e472ecd706050332c8615dc3b908c92afaed592c`, `Soulseek.NET` at tag `10.0.2` and commit `94fba7d4056796af067e6d7b2a8628099723cd26`, `dotnet/runtime` at tag `v10.0.0`, `YamlDotNet` at tag `v18.1.0`, Microsoft .NET single-file documentation, and the official `slskd-0.26.2-osx-arm64.zip` release archive. Local execution of the downloaded binary was limited to `slskd --version` and `slskd --help` with `DOTNET_BUNDLE_EXTRACT_BASE_DIR` and `SLSKD_APP_DIR` inside a scratch folder. No slskd server was started and no Soulseek login occurred.

## Key findings for Phase 2 implementers

- **Headless startup still validates `web.content_path`.** `Options.WebOptions.ContentPath` defaults to `"wwwroot"`, requires a relative directory under `AppContext.BaseDirectory`, rejects absolute paths, and runs before `if (!OptionsAtStartup.Headless)` checks headless mode. Because ticket #63 extracts only `slskd` and `LICENSE` into `Contents/Helpers/slskd/`, launching slskd without `web.content_path: "."` or `SLSKD_CONTENT_PATH=.` fails startup validation and exits immediately. Setting `web.content_path: "."` satisfies validation and `PhysicalFileProvider`, while `headless: true` prevents any static files from being served.
- **Omitting secret keys from `slskd.yml` lets spawn environment variables apply.** slskd loads defaults, then environment variables, then `slskd.yml`, then command-line arguments, then the run-time overlay. Omitting `soulseek.username`, `soulseek.password`, `web.authentication.api_key`, `web.authentication.api_keys`, and `web.authentication.password` from `slskd.yml` lets `SLSKD_SLSK_USERNAME`, `SLSKD_SLSK_PASSWORD`, `SLSKD_API_KEY`, and `SLSKD_PASSWORD` take effect. Empty strings `""`, `~`, and `null` in YAML are also skipped by `YamlConfigurationProvider`, while whitespace or any non-empty string shadows the environment variable.
- **`GET /api/v0/server` returns `slskd.ServerState`, not the Swagger DTO, and cannot separate network drops from rejected logins or kicks.** The response has `state`, `isConnected`, `isConnecting`, `isLoggedIn`, `isLoggingIn`, `isTransitioning`, and optional `address` and `ipEndPoint` omitted when null. It does not return `username` or watchdog status, and it shows `"Disconnected"` with `isTransitioning: false` during backoff waits after a network drop or failed initial connect as well as after a rejected login or kick. Polling `GET /api/v0/application` returns both `server` and `connectionWatchdog` (`isEnabled`, `isAttemptingConnection`, `isAwaitingVpn`, and optional `nextAttemptAt`), which separates active reconnection from a stopped watchdog. Both endpoints accept `SLSKD_API_KEY` via `X-API-Key` (the plain 16 to 255 character key grants the default `Administrator` role).
- **Two share rules and one logger key differ from the current Docker setup.** SoulSync's `data/slskd/slskd.yml.example` uses `logger.disk: true`, which does not exist in 0.26.2; the real key is `logger.no_disk: false`. For shares, `SharesOptions.ValidateShares` rejects two disjoint directories with the same final folder name unless at least one uses an explicit `[alias]/path` prefix.
- **Release archive verification and .NET extraction.** `slskd-0.26.2-osx-arm64.zip` is 53,356,059 bytes with sha256 `18d3ebf7760cd93296b61f640c87b383b41a142cd445a04a633d3b596313ef85`. Running `slskd --version` with `DOTNET_BUNDLE_EXTRACT_BASE_DIR` extracted `libe_sqlite3.dylib` into that folder and wrote nothing under `$HOME/.net`.

## Configuration keys and environment variables

Every configuration option lives on `slskd.Options` in [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L109-L2906) unless noted as a bootstrap property on `Program`. Environment variables use the prefix `SLSKD_` ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L131)). `YamlConfigurationProvider` strips `_` and `-` and lowercases every YAML key to match C# property names ([`YamlConfigurationSource.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Configuration/YamlConfigurationSource.cs#L151)).

| Setting | YAML key | Environment variable | Default in 0.26.2 | Validation and notes | Source |
|---|---|---|---|---|---|
| Application directory | Not allowed in YAML | `SLSKD_APP_DIR` | `~/Library/Application Support/slskd` on macOS | Bootstrap option parsed before YAML; holds `slskd.yml`, `data/`, `logs/`, default `downloads/` and `incomplete/` | [`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L141), [`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L209-L211), [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L213-L219) |
| Configuration file path | Not allowed in YAML | `SLSKD_CONFIG` | `<SLSKD_APP_DIR>/slskd.yml` | Bootstrap option parsed before YAML | [`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L216-L218), [`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L420-L426) |
| Headless mode | `headless` | `SLSKD_HEADLESS` | `false` | Boolean, restart required; disables web UI file server and returns 403 on `POST /api/v0/session` | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L173-L177), [`SessionController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/Controllers/SessionController.cs#L116-L120) |
| Remote configuration | `remote_configuration` | `SLSKD_REMOTE_CONFIGURATION` | `false` | Boolean; blocks `PATCH /api/v0/options`, YAML read and write endpoints, and debug options | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L182-L185), [`OptionsController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/Controllers/OptionsController.cs#L96-L233) |
| HTTP listen address | `web.ip_address` | `SLSKD_HTTP_IP_ADDRESS` | `null`, binds `[::]` | Comma-separated IPv4 or IPv6 literals validated by `IPAddress.TryParse`; set `"127.0.0.1"` | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L2047-L2052), [`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L553-L570) |
| HTTP listen port | `web.port` | `SLSKD_HTTP_PORT` | `5030` | Integer range 1 to 65535, restart required | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L2037-L2042) |
| Disable HTTPS | `web.https.disabled` | `SLSKD_NO_HTTPS` | `false` | Boolean, restart required; must be `true` or Kestrel also binds HTTPS on `[::]:5031` | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L2328-L2332), [`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L600-L620) |
| Static content path | `web.content_path` | `SLSKD_CONTENT_PATH` | `"wwwroot"` | Length 1 to 255, must be relative to `AppContext.BaseDirectory` and exist even in headless mode; set `"."` | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L2084-L2090), [`DirectoryExistsAttributes.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Validation/DirectoryExistsAttributes.cs#L68-L96) |
| Primary API key | `web.authentication.api_key` | `SLSKD_API_KEY` | `null` | Secret, restart required; 16 to 255 characters, no `;`, defaults to role `Administrator` and CIDR `0.0.0.0/0,::/0` | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L2151-L2234), [`SecurityService.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Security/SecurityService.cs#L63-L106) |
| Named API keys | `web.authentication.api_keys` | None | Empty map | Omit from `slskd.yml` so `SLSKD_API_KEY` is the sole key | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L2161-L2162), [`SecurityService.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Security/SecurityService.cs#L117-L124) |
| Web login username | `web.authentication.username` | `SLSKD_USERNAME` | `"slskd"` | Length 1 to 255 | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L2124-L2128) |
| Web login password | `web.authentication.password` | `SLSKD_PASSWORD` | `"slskd"` | Secret, length 1 to 255; set a fresh random value per launch via environment variable | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L2133-L2138) |
| Soulseek username | `soulseek.username` | `SLSKD_SLSK_USERNAME` | `null` | Omit from `slskd.yml`; pass via environment variable | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1734-L1738) |
| Soulseek password | `soulseek.password` | `SLSKD_SLSK_PASSWORD` | `null` | Secret; omit from `slskd.yml`; pass via environment variable | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1743-L1748) |
| Soulseek listen port | `soulseek.listen_port` | `SLSKD_SLSK_LISTEN_PORT` | `50300` | Integer range 1024 to 65535; default mode uses 50300, `SOULSYNC_DATA_DIR` mode uses a free port other than 50300 | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1779-L1783) |
| Soulseek listen address | `soulseek.listen_ip_address` | `SLSKD_SLSK_LISTEN_IP_ADDRESS` | `"0.0.0.0"` | Single IPv4 or IPv6 literal | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1770-L1774) |
| Downloads folder | `directories.downloads` | `SLSKD_DOWNLOADS_DIR` | `<SLSKD_APP_DIR>/downloads` | Absolute, non-traversing, writable; default folder is auto-created, custom folder must exist beforehand | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L741-L748), [`DirectoryExistsAttributes.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Validation/DirectoryExistsAttributes.cs#L82-L111) |
| Incomplete folder | `directories.incomplete` | `SLSKD_INCOMPLETE_DIR` | `<SLSKD_APP_DIR>/incomplete` | Absolute, non-traversing, writable; default folder is auto-created, custom folder must exist beforehand | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L729-L736), [`DirectoryExistsAttributes.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Validation/DirectoryExistsAttributes.cs#L82-L111) |
| Shared folders | `shares.directories` | `SLSKD_SHARED_DIR` | Empty array | Semicolon-separated in environment; absolute paths, no `/`, no traversal segments, unique aliases and paths | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L759-L858) |
| Share filters | `shares.filters` | `SLSKD_SHARE_FILTER` | Empty array | Semicolon-separated in environment; .NET regular expressions, case-insensitive by default | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L767-L770), [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L860-L873), [`ShareScanner.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Shares/ShareScanner.cs#L158-L167) |
| Disk logging | `logger.no_disk` | `SLSKD_NO_DISK_LOGGER` | `false` | Boolean, restart required; `false` writes daily rolling logs to `<SLSKD_APP_DIR>/logs/slskd-YYYYMMDD.log` | [`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1474-L1478), [`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L1264-L1271) |
| .NET bundle extract folder | Runtime environment only | `DOTNET_BUNDLE_EXTRACT_BASE_DIR` | `$HOME/.net` on macOS | Redirects extraction of embedded native libraries such as `libe_sqlite3.dylib` inside the data folder | [Microsoft single-file deployment docs](https://learn.microsoft.com/en-us/dotnet/core/deploying/single-file/overview) |

### Web listener and headless content path

Kestrel binds HTTP using `web.ip_address` and `web.port` ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L553-L570)). When `web.ip_address` is `"127.0.0.1"`, Kestrel binds only IPv4 loopback on `web.port`. Because `web.https.disabled` defaults to `false`, omitting it causes Kestrel to also generate a self-signed certificate and bind HTTPS on `[::]:5031` ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L581-L620)). Setting `web.https.disabled: true` in `slskd.yml` prevents any HTTPS socket from opening.

Headless mode, set via `SLSKD_HEADLESS=true` or `headless: true`, skips both `app.UseFileServer(fileServerOptions)` calls ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L1121-L1129), [`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L1226-L1240)) and rejects `POST /api/v0/session` with `403 Forbidden` ([`SessionController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/Controllers/SessionController.cs#L116-L120)). Two startup checks still require `web.content_path` to resolve to an existing folder:

1. Startup option validation applies `[DirectoryExists(relativeToApplicationDirectory: true)]` to `WebOptions.ContentPath` ([`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L2088)). Despite the parameter name, `DirectoryExistsAttribute` rejects any rooted path via `Path.IsPathRooted` and resolves the value relative to `AppContext.BaseDirectory`, the folder holding the `slskd` binary, not `SLSKD_APP_DIR` ([`DirectoryExistsAttributes.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Validation/DirectoryExistsAttributes.cs#L68-L96)).
2. `ConfigureAspDotNetPipeline` constructs `new PhysicalFileProvider(Path.Combine(AppContext.BaseDirectory, OptionsAtStartup.Web.ContentPath))` unconditionally before checking `if (!OptionsAtStartup.Headless)` ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L1101-L1125)). `PhysicalFileProvider` calls `Path.GetFullPath` and throws `DirectoryNotFoundException` if the folder is missing ([`PhysicalFileProvider.cs`](https://github.com/dotnet/runtime/blob/v10.0.0/src/libraries/Microsoft.Extensions.FileProviders.Physical/src/PhysicalFileProvider.cs#L57-L69)).

Because ticket #63 stages only `slskd` and `LICENSE` without `wwwroot/`, leaving `web.content_path` at its default `"wwwroot"` causes startup validation to fail. Setting `web.content_path: "."` in `slskd.yml` passes `[StringLength(255, MinimumLength = 1)]`, passes `Path.IsPathRooted(".") == false`, resolves via `Path.GetFullPath` to `AppContext.BaseDirectory` which always exists, and satisfies `PhysicalFileProvider`. Because `headless: true` skips both `UseFileServer` registrations, no file in `AppContext.BaseDirectory` is served over HTTP.

### Shares and share filters

The current Docker setup shares `${SHARE_DIR}` mounted at `/share` and filters `\.DS_Store$`, `\.ini$`, `Thumbs\.db$`, `\.soulsync\.tmp\.`, and `\.soulsync-dest` ([`docker-compose.yml:20-25`](../../docker-compose.yml#L20-L25), [`data/slskd/slskd.yml.example:12-20`](../../data/slskd/slskd.yml.example#L12-L20)). Phase 2 adds `\.soulsync-desktop-tmp` for the desktop fill-empty temp folder.

Validation rules in `SharesOptions.ValidateShares` ([`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L793-L858)):

- Every path must be absolute, must not be the root mount `/`, and must not contain `.` or `..` traversal segments.
- Trailing `/` or `\` characters are stripped before alias derivation.
- An empty list `shares.directories: []` is valid. `ShareScanner` logs a warning and skips scanning without failing startup ([`ShareScanner.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Shares/ShareScanner.cs#L183-L186)).
- Duplicate paths fail validation even under different aliases ([`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L841-L842)).
- Without an explicit `[alias]/path` prefix, slskd derives the alias from the final path segment ([`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L828)). Two disjoint library roots with the same basename, for example `/Volumes/SSD/Music` and `/Users/alice/Music`, collide on alias `Music` and fail startup validation unless disambiguated with explicit `[alias]/path` prefixes ([`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L837-L838)).
- Aliases must be non-empty, non-whitespace, and contain no `/` or `\`. In [`Share.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Shares/Types/Share.cs#L84), the runtime parser uses a greedy `^\[(.*)\](.*)$` match rather than the non-greedy regex in `Options.cs`, so use `[alias]` prefixes only when disambiguating colliding basenames and avoid paths with `]` when aliasing.

Share filter matching in `ShareScanner` ([`ShareScanner.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Shares/ShareScanner.cs#L158-L167), [`ShareScanner.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Shares/ShareScanner.cs#L233-L258), [`ShareScanner.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Shares/ShareScanner.cs#L321-L336)):

- Each entry in `shares.filters` is compiled as a .NET `Regex` with `RegexOptions.IgnoreCase` unless `flags.case_sensitive_reg_ex` is `true`.
- Filters run against both full directory paths and full file paths via `Regex.IsMatch`. A pattern such as `\.soulsync-desktop-tmp` excludes both the temp folder and any file inside it.
- Enumeration also skips entries carrying `FileAttributes.Hidden`, `FileAttributes.System`, or `FileAttributes.ReparsePoint`, which skips leading-dot entries on macOS, while the filters also catch non-dot filenames such as `track.mp3.soulsync.tmp.1234`.
- In YAML, write filter patterns unquoted or single-quoted, for example `'\.DS_Store$'`, because backslashes are literal in single-quoted YAML scalars. Double-quoted YAML strings reject `\.` as an invalid escape sequence unless written `"\\.DS_Store$"`.

### Directories and application folder

Setting `SLSKD_APP_DIR=<data folder>/slskd` anchors every slskd runtime path inside SoulSync's data folder. On startup, `Program.Main` derives and creates these folders before reading `slskd.yml` ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L414-L437)):

- `<SLSKD_APP_DIR>/slskd.yml` is the default configuration file. Because SoulSync writes `slskd.yml` before launch, `RecreateConfigurationFileIfMissing` is a no-op and `config/slskd.example.yml` is never needed next to the binary ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L1575-L1591)).
- `<SLSKD_APP_DIR>/data` and `<SLSKD_APP_DIR>/data/backups` store slskd's own SQLite databases `search.db`, `transfers.db`, `messaging.db`, `events.db`, and the share cache, plus `browse.cache`.
- `<SLSKD_APP_DIR>/logs` stores daily rolling log files named `slskd-YYYYMMDD.log` when `logger.no_disk` is `false` ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L1264-L1271)). Log retention defaults to `14` days in `Options.RetentionOptions.Logs` ([`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1517)).
- `<SLSKD_APP_DIR>/scripts`, `<SLSKD_APP_DIR>/downloads`, and `<SLSKD_APP_DIR>/incomplete` are created on startup.

When `directories.downloads` and `directories.incomplete` equal `<SLSKD_APP_DIR>/downloads` and `<SLSKD_APP_DIR>/incomplete`, `DirectoryExistsAttribute` exempts them because `Program.Main` already created them ([`DirectoryExistsAttributes.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Validation/DirectoryExistsAttributes.cs#L82-L85)). If SoulSync points either key at a different path, slskd does not create it and rejects startup unless the folder already exists and passes a write probe. Creating both folders in the configuration writer before launch avoids failure in either case. SoulSync sets `directories.downloads` to the `engine.download_dir` setting when it is set, so the configuration writer creates that folder and runs the same write check before launch.

### Secrets, API key constraints, and .NET extraction

- **`SLSKD_API_KEY` rules for ticket #62 and ticket #64.** `Options.WebOptions.WebAuthenticationOptions.Validate` splits `ApiKey` on `;` ([`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L2173-L2233)). Any key tuple must be 16 to 255 characters long. `SecurityService` parses `SLSKD_API_KEY` once at startup ([`SecurityService.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Security/SecurityService.cs#L63-L106)). A plain key without `;` and without a leading `role=` or `cidr=` prefix receives role `Administrator` and CIDR `0.0.0.0/0,::/0`. A random 32-byte hexadecimal string of 64 characters, or a 32-byte Base62 string of about 43 alphanumeric characters, meets all length, delimiter, prefix, and HTTP header requirements. If a `cidr=127.0.0.1/32,::1/128;<key>` prefix is ever used in `SLSKD_API_KEY`, HTTP requests still send only the bare `<key>` in `X-API-Key`.
- **Web login password via `SLSKD_PASSWORD`.** Default web UI credentials are username `slskd` and password `slskd`, validated with `[StringLength(255, MinimumLength = 1)]` ([`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L2124-L2138)). Setting `SLSKD_PASSWORD` to a fresh random 32-character alphanumeric string on every launch replaces the default password. `web.authentication.jwt.key` already defaults to a fresh random 32-byte Base62 key on every launch ([`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L2247-L2250)), and `metrics.enabled` defaults to `false` ([`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1653)), so `/metrics` basic authentication is inactive.
- **Native extraction via `DOTNET_BUNDLE_EXTRACT_BASE_DIR`.** slskd 0.26.2 is published with `PublishSingleFile=true` and `IncludeNativeLibrariesForSelfExtract=true` on .NET 10 ([`bin/publish`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/bin/publish#L97-L106), [`slskd.csproj`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/slskd.csproj#L11)). On macOS, .NET extracts embedded native libraries under `$HOME/.net` unless `DOTNET_BUNDLE_EXTRACT_BASE_DIR` is set ([Microsoft single-file deployment docs](https://learn.microsoft.com/en-us/dotnet/core/deploying/single-file/overview)). Setting `DOTNET_BUNDLE_EXTRACT_BASE_DIR` to a private subfolder inside the data folder, such as `<data folder>/slskd/dotnet-extract`, keeps `$HOME/.net` untouched and avoids shared `/tmp`.

### Minimal YAML and spawn environment for SoulSync

Ticket #64 can render `<data folder>/slskd/slskd.yml` with mode `0600` and zero secrets using these exact 0.26.2 keys:

```yaml
remote_configuration: false
headless: true

directories:
  downloads: /path/to/data-folder/slskd/downloads
  incomplete: /path/to/data-folder/slskd/incomplete

shares:
  directories:
    - /path/to/shared/root
  filters:
    - '\.DS_Store$'
    - '\.ini$'
    - 'Thumbs\.db$'
    - '\.soulsync\.tmp\.'
    - '\.soulsync-dest'
    - '\.soulsync-desktop-tmp'

web:
  ip_address: "127.0.0.1"
  port: 54321
  content_path: "."
  https:
    disabled: true

soulseek:
  listen_port: 50300

logger:
  no_disk: false
```

Spawn environment variables built by ticket #64:

| Variable | Value | Purpose |
|---|---|---|
| `SLSKD_APP_DIR` | `<data folder>/slskd` | Anchors `slskd.yml`, `data/`, `logs/`, and default download folders |
| `SLSKD_HEADLESS` | `true` | Disables static web UI and `POST /api/v0/session` |
| `SLSKD_SLSK_USERNAME` | From secret store | Soulseek account username |
| `SLSKD_SLSK_PASSWORD` | From secret store | Soulseek account password |
| `SLSKD_API_KEY` | Generated 16 to 255 character alphanumeric key from secret store | Primary API key with `Administrator` role |
| `SLSKD_PASSWORD` | Fresh random per-launch 1 to 255 character string | Replaces default `slskd` web password |
| `DOTNET_BUNDLE_EXTRACT_BASE_DIR` | `<data folder>/slskd/dotnet-extract` | Keeps extracted .NET native libraries inside the data folder |
| `DOTNET_gcServer` | `0` | Turns off the server garbage collector that the published binary's `slskd.runtimeconfig.json` enables (`System.GC.Server: true`). Server GC keeps one heap per core, and the helper grew past 600 MB. The variable wins over the runtime config. |
| `DOTNET_gcConcurrent` | `1` | Background collection, as in slskd's Dockerfile (lines 65 to 71 at `e472ecd7`) |
| `DOTNET_GCConserveMemory` | `9` | Compacts the oldest generation more often, as in slskd's Dockerfile. Measured the same as `DOTNET_gcServer=0` alone over 7 minutes. |

`DOTNET_GCHeapHardLimit=0x80000000`, the fourth GC setting in slskd's Dockerfile, is left out, because growth past 2 GiB would crash slskd.

## Precedence between YAML and environment variables

`Program.AddConfigurationProviders` registers five configuration providers in order, where later providers override earlier ones for any key they define ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L1482-L1498)):

1. `DefaultValueConfigurationSource`, added by `AddDefaultValues`.
2. `EnvironmentVariableConfigurationSource`, added by `AddEnvironmentVariables` with prefix `SLSKD_`.
3. `YamlConfigurationSource`, added by `AddYamlFile` with `normalizeKeys: true` and `optional: true`.
4. `CommandLineConfigurationSource`, added by `AddCommandLine`.
5. `VolatileOverlayConfigurationSource`, an in-memory overlay from `PATCH /api/v0/options`, blocked when `remote_configuration: false`.

Two bootstrap options sit outside `ConfigurationBuilder`. `Program.Main` populates `SLSKD_APP_DIR` and `SLSKD_CONFIG` from environment variables first and command-line arguments second, before building `Configuration` ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L320-L324)). Neither option can be set in `slskd.yml`.

Exact interaction between `slskd.yml` and secret environment variables:

- **Omitted YAML keys.** `YamlConfigurationProvider.Traverse` adds only keys present in the YAML document to its `Data` dictionary ([`YamlConfigurationSource.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Configuration/YamlConfigurationSource.cs#L149-L177)). When `soulseek.username`, `soulseek.password`, `web.authentication.api_key`, `web.authentication.api_keys`, and `web.authentication.password` are omitted from `slskd.yml`, `IConfigurationRoot` falls through to `EnvironmentVariableConfigurationProvider`, so `SLSKD_SLSK_USERNAME`, `SLSKD_SLSK_PASSWORD`, `SLSKD_API_KEY`, and `SLSKD_PASSWORD` take effect and override C# defaults such as `web.authentication.password = "slskd"`.
- **Empty strings, `~`, and `null` in YAML.** `YamlDotNet` 18.1.0 stores an empty scalar, `""`, `~`, or `null` as a non-null string on `YamlScalarNode.Value` ([`YamlScalarNode.cs`](https://github.com/aaubry/YamlDotNet/blob/v18.1.0/YamlDotNet/RepresentationModel/YamlScalarNode.cs#L81-L101)). `YamlConfigurationProvider.Traverse` compares `scalar.Value.ToLower()` against `NullValues = { "~", "null", string.Empty }` and skips inserting matching keys into `Data` ([`YamlConfigurationSource.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Configuration/YamlConfigurationSource.cs#L117), [`YamlConfigurationSource.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Configuration/YamlConfigurationSource.cs#L153-L160)). Therefore `username: ""` in YAML does not shadow `SLSKD_SLSK_USERNAME`.
- **Non-empty scalars and whitespace in YAML.** Any scalar other than `""`, `~`, or case-insensitive `null`, including whitespace `" "` or a placeholder string, is inserted into `YamlConfigurationProvider.Data` and shadows the environment variable. Omitting all secret keys from `slskd.yml` prevents accidental shadowing and keeps secret placeholders off disk.
- **Inherited `SLSKD_*` environment variables.** `EnvironmentVariableConfigurationProvider` adds any non-null environment variable, including an empty string `""`, and splits array variables on `;` into indexed keys `0`, `1`, and `2` ([`EnvironmentVariableConfigurationSource.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Configuration/EnvironmentVariableConfigurationSource.cs#L124-L144)). Because .NET configuration merges indexed array keys across providers, an inherited `SLSKD_SHARED_DIR` or `SLSKD_SHARE_FILTER` with more entries than `slskd.yml` leaks trailing items into the running configuration ([`docs/config.md`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/docs/config.md#L19)). The spawn environment builder in ticket #64 should clear any inherited `SLSKD_*` variables before applying its controlled map, and omit unset optional variables instead of setting them to `""`.

## Server state API

### Endpoint, authentication, and status codes

| Property | Value | Source |
|---|---|---|
| Request | `GET http://127.0.0.1:<port>/api/v0/server` | [`ServerController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/Controllers/ServerController.cs#L46-L47), [`ServerController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/Controllers/ServerController.cs#L141-L149) |
| Authentication header | `X-API-Key: <key>` | [`ApiKeyAuthentication.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Authentication/ApiKeyAuthentication.cs#L89) |
| Required role | `Administrator` | [`ServerController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/Controllers/ServerController.cs#L51), [`ServerController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/Controllers/ServerController.cs#L143), [`AuthRole.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Authentication/AuthRole.cs#L45) |

`ServerController` applies `[Authorize(Roles = AuthRole.AdministratorOnly)]` at the class level and `[Authorize(Policy = AuthPolicy.Any)]` on `Get()`. ASP.NET Core evaluates both attributes together, so `SLSKD_API_KEY` must keep its default `Administrator` role.

Status codes returned by `GET /api/v0/server`:

- `200 OK` with an `application/json` body in every Soulseek connection state, including disconnected and before login ([`ServerController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/Controllers/ServerController.cs#L148)). `GET /api/v0/server` does not return `409 Conflict`.
- `401 Unauthorized` when `X-API-Key` is missing, unknown, or rejected by CIDR filtering ([`ApiKeyAuthentication.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Authentication/ApiKeyAuthentication.cs#L89-L108)).
- `403 Forbidden` when the credential is valid but carries role `ReadOnly` or `ReadWrite` instead of `Administrator`.

### JSON response schema

`ServerController.Get()` returns `Ok(StateSnapshot.Value.Server)`, whose runtime type is `slskd.ServerState` in [`Core/State.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/State.cs#L91-L103), not the Swagger DTO `slskd.Core.API.ServerState` in [`Core/API/DTO/ServerState.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/DTO/ServerState.cs#L38-L47).

ASP.NET Core serializes the response with `JsonNamingPolicy.CamelCase`, `JsonStringEnumConverter`, `JsonIgnoreCondition.WhenWritingNull`, and `IPEndPointConverter` ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L993-L998), [`IPEndPointConverter.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/JsonConverters/IPEndPointConverter.cs#L43-L50)). Under `JsonCamelCaseNamingPolicy`, `IPEndPoint` serializes as `"ipEndPoint"` ([`JsonCamelCaseNamingPolicy.cs`](https://github.com/dotnet/runtime/blob/v10.0.0/src/libraries/System.Text.Json/Common/JsonCamelCaseNamingPolicy.cs#L28-L53)).

| JSON field | Type | Presence | Meaning in `slskd.ServerState` |
|---|---|---|---|
| `address` | `string` | Omitted when `null` | Soulseek server hostname, such as `"vps.slsknet.org"` |
| `ipEndPoint` | `string` | Omitted when `null` | Resolved `"<ip>:<port>"` formatted by `IPEndPoint.ToString()` |
| `state` | `string` | Always present | Flags enum `SoulseekClientStates` as a string |
| `isConnected` | `bool` | Always present | `State.HasFlag(SoulseekClientStates.Connected)` |
| `isConnecting` | `bool` | Always present | `State.HasFlag(SoulseekClientStates.Connecting)` |
| `isLoggedIn` | `bool` | Always present | `State.HasFlag(SoulseekClientStates.LoggedIn)` |
| `isLoggingIn` | `bool` | Always present | `State.HasFlag(SoulseekClientStates.LoggingIn)` |
| `isTransitioning` | `bool` | Always present | `Connecting`, `Disconnecting`, or `LoggingIn` flag is set |

`username` is not part of `GET /api/v0/server`. The `User.Username` field lives on `GET /api/v0/application` ([`State.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/State.cs#L57), [`State.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/State.cs#L135-L140), [`ApplicationController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/Controllers/ApplicationController.cs#L82-L87)).

### Shapes before and after Soulseek login

`SoulseekClientStates` is a `[Flags]` enum with members `None = 0`, `Disconnected = 1`, `Connected = 2`, `LoggedIn = 4`, `Connecting = 8`, `LoggingIn = 16`, and `Disconnecting = 32` ([`SoulseekClientState.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClientState.cs#L31-L68)). `Application.Client_StateChanged` updates `State.Server` on each transition and clears `Address` and `IPEndPoint` to `null` whenever `Disconnected` is set ([`Application.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L1156-L1171)).

Transitions driven by `SoulseekClient` ([`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L966-L995), [`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L3090-L3140), [`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L4236-L4239)):

1. **Before first connection attempt, or with missing credentials or `--no-connect`.** `address` and `ipEndPoint` are absent:

```json
{
  "state": "None",
  "isConnected": false,
  "isConnecting": false,
  "isLoggedIn": false,
  "isLoggingIn": false,
  "isTransitioning": false
}
```

2. **Connecting over TCP.** `address` and `ipEndPoint` are still absent on the first attempt:

```json
{
  "state": "Connecting",
  "isConnected": false,
  "isConnecting": true,
  "isLoggedIn": false,
  "isLoggingIn": false,
  "isTransitioning": true
}
```

3. **TCP connected before login packet.** Transient state `"Connected"` with `isConnected: true`, `isLoggedIn: false`, and `isTransitioning: false`.
4. **Logging in.** `Address` and `IPEndPoint` are assigned right before this transition:

```json
{
  "address": "vps.slsknet.org",
  "ipEndPoint": "208.76.170.59:2271",
  "state": "Connected, LoggingIn",
  "isConnected": true,
  "isConnecting": false,
  "isLoggedIn": false,
  "isLoggingIn": true,
  "isTransitioning": true
}
```

5. **Logged in and ready.** Both `isConnected` and `isLoggedIn` are `true`:

```json
{
  "address": "vps.slsknet.org",
  "ipEndPoint": "208.76.170.59:2271",
  "state": "Connected, LoggedIn",
  "isConnected": true,
  "isConnecting": false,
  "isLoggedIn": true,
  "isLoggingIn": false,
  "isTransitioning": false
}
```

6. **Disconnected after login rejection, kick, manual disconnect, or network loss.** `Application.Client_StateChanged` clears `Address` and `IPEndPoint`, so both keys are omitted:

```json
{
  "state": "Disconnected",
  "isConnected": false,
  "isConnecting": false,
  "isLoggedIn": false,
  "isLoggingIn": false,
  "isTransitioning": false
}
```

7. **Disconnecting.** Transient state `"Disconnecting"` with `isConnected: false`, `isLoggedIn: false`, and `isTransitioning: true`.

### Process lifecycle notes for the supervisor

Four runtime behaviors in 0.26.2 affect `SlskdSupervisor` in ticket #65:

- **Exit code 0 on startup failure or duplicate native instance.** `Program.Main` is `void` and returns early on configuration validation failures, directory failures, and singleton mutex collisions, so those failures exit with status 0 rather than non-zero ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L383-L470)). The supervisor must treat any unexpected process exit as a failure regardless of exit status.
- **Built-in session-wide singleton mutex.** `Program.Main` acquires a named `Mutex` keyed by `Compute.Sha256Hash("slskd")` with `CurrentSessionOnly = true` ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L385-L395)). A second native macOS `slskd` binary in the same session exits immediately with `"An instance of slskd is already running"`. Docker's Linux container does not share this macOS mutex, so `DockerSlskdDetector` remains necessary.
- **Immediate exit on `SIGTERM`.** `Application` registers a `PosixSignalRegistration` for `SIGINT`, `SIGQUIT`, and `SIGTERM` that cancels `MasterCancellationTokenSource`, logs the signal, and calls `Environment.Exit(1)` immediately ([`Application.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L135-L144)).
- **Reconnect behavior and `GET /api/v0/application` (`connectionWatchdog`).** On a network drop or failed initial connect, slskd retries indefinitely via `ConnectionWatchdog` with exponential backoff up to 5 minutes, leaving `GET /api/v0/server` at `"Disconnected"` (or `"None"` on pre-TCP failure) with `isTransitioning: false` between attempts. On `LoginRejectedException` or `KickedFromServerException`, slskd stops retrying and leaves `connectionWatchdog.isEnabled` and `connectionWatchdog.isAttemptingConnection` both `false`. See "Disconnect, reconnect watchdog, and `GET /api/v0/application`" below. `GET /health` is an unauthenticated Kestrel liveness endpoint that returns `"Healthy"` even before Soulseek login ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L1153)).

### Disconnect, reconnect watchdog, and `GET /api/v0/application`

Inspected on 2026-12-07 against `slskd` tag `0.26.2` (`e472ecd706050332c8615dc3b908c92afaed592c`) and `Soulseek.NET` tag `10.0.2` (`94fba7d4056796af067e6d7b2a8628099723cd26`).

`GET /api/v0/application` returns the live `slskd.State` snapshot (`ApplicationStateMonitor.CurrentValue`) with `[Authorize(Policy = AuthPolicy.Any)]`, so the same `X-API-Key` header authenticates it ([`ApplicationController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/Controllers/ApplicationController.cs#L82-L87), [`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L878-L883)). Along with `server` (`slskd.ServerState`), the payload includes `connectionWatchdog` (`slskd.ServerConnectionWatchdogState`, [`State.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/State.cs#L52-L53), [`State.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/State.cs#L105-L111)):

| JSON field under `connectionWatchdog` | Type | Presence | Meaning in `ConnectionWatchdog` |
|---|---|---|---|
| `isEnabled` | `bool` | Always present | `WatchdogTimer.Enabled`; `true` while the watchdog loop is active |
| `isAttemptingConnection` | `bool` | Always present | `SyncRoot.CurrentCount == 0`; `true` while `AttemptConnection` holds its semaphore |
| `isAwaitingVpn` | `bool` | Always present | `true` only when VPN integration is enabled and not ready |
| `nextAttemptAt` | `string` (ISO 8601 UTC) | Omitted when `null` | Scheduled timestamp of the next connect attempt while `isAttemptingConnection` is `true` |

Behavior of `ConnectionWatchdog` and `Application` across disconnect causes:

1. **Startup before first connect and failed initial connect.** `Application.StartAsync` runs `Shares.InitializeAsync` before calling `ConnectionWatchdog.Start()` ([`Application.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L483-L531)). During initial share scanning, `server.state` is `"None"` and `connectionWatchdog.isEnabled` is `false`. Once `ConnectionWatchdog.Start()` runs, it sets `isEnabled: true` and enters `AttemptConnection` (`isAttemptingConnection: true`, [`ConnectionWatchdog.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/ConnectionWatchdog.cs#L131-L144), [`ConnectionWatchdog.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/ConnectionWatchdog.cs#L239-L360)). If the first `Client.ConnectAsync` fails (DNS `AddressException`, listen-port `ListenException`, TCP failure, or timeout), `AttemptConnection` catches the exception, increments `attempts`, computes `Compute.ExponentialBackoffDelay(iteration: attempts, baseDelayInMilliseconds: 1000, maxDelayInMilliseconds: 300000)` (`floor((2^n - 1) / 2) * 1000` ms capped at 5 minutes, plus 0 to 999 ms random jitter), sets `nextAttemptAt`, awaits `Task.Delay`, and retries indefinitely ([`ConnectionWatchdog.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/ConnectionWatchdog.cs#L278-L329), [`Compute.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Compute.cs#L45-L55)). During each wait, `server.state` is `"Disconnected"` (after a TCP failure) or `"None"` (if DNS or listen probing failed before `ConnectInternalAsync`, [`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L896-L923)) with `isTransitioning: false`, while `connectionWatchdog.isEnabled` and `isAttemptingConnection` stay `true`.
2. **Network drop, sleep, or server restart after login.** When TCP connects, `ServerConnection_Connected` raises `Client.Connected`, and `Application.Client_Connected` calls `ConnectionWatchdog.Stop()` with default `abortReconnect: false`, clearing `isEnabled`; once `ConnectAsync` returns, `AttemptConnection`'s `finally` releases `SyncRoot` and clears `isAttemptingConnection` and `nextAttemptAt` ([`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L4236-L4239), [`Application.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L965-L971), [`ConnectionWatchdog.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/ConnectionWatchdog.cs#L168-L189), [`ConnectionWatchdog.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/ConnectionWatchdog.cs#L354-L357)). On a later network drop, `ServerConnection_Disconnected` calls `Disconnect`, which transitions `StateChanged` to `Disconnected` and then fires `Client_Disconnected` ([`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L3011-L3024), [`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L4241-L4244)). For every exception except shutdown, intentional disconnect, login rejection, and kick, `Client_Disconnected` calls `ConnectionWatchdog.Start()`, starting the same indefinite exponential-backoff loop with `connectionWatchdog.isEnabled: true` ([`Application.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L1026-L1035)). Because `StateChanged` updates `State.Server` one step before `Disconnected` calls `ConnectionWatchdog.Start()`, a single poll in that microsecond window can observe `server.state == "Disconnected"` before `connectionWatchdog.isEnabled` flips to `true`.
3. **Rejected login (`LoginRejectedException`).** TCP connects first (`SoulseekClient.cs:3107`), so `Client_Connected` stops the watchdog (`isEnabled` becomes `false`, without cancelling the in-flight `ConnectAsync`). When the Soulseek server rejects the login response, `ConnectInternalAsync` throws `LoginRejectedException` and calls `Disconnect(ex.Message, exception: ex)` ([`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L3131-L3161)). `Client_Disconnected` matches `LoginRejectedException`, logs an error, raises `SoulseekClientDisconnectedEvent`, and does not call `ConnectionWatchdog.Start()` ([`Application.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L1018-L1021), [`Application.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L1037-L1041)). `AttemptConnection` catches `LoginRejectedException`, re-evaluates `while (IsEnabled)` as `false`, exits its loop, releases `SyncRoot`, and clears `isAttemptingConnection` and `nextAttemptAt` ([`ConnectionWatchdog.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/ConnectionWatchdog.cs#L259), [`ConnectionWatchdog.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/ConnectionWatchdog.cs#L324-L358)). slskd does not retry.
4. **Kicked by another login with the same account (`KickedFromServerException`).** `ServerMessageHandler.KickedFromServer` calls `Disconnect("Kicked from server", new KickedFromServerException())` ([`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L271-L276)). `Client_Disconnected` matches `KickedFromServerException`, logs an error, raises `SoulseekClientDisconnectedEvent`, and does not call `ConnectionWatchdog.Start()` ([`Application.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L1022-L1025)). Because the watchdog was already stopped while connected, `connectionWatchdog.isEnabled` and `isAttemptingConnection` stay `false`. slskd does not retry.

What the HTTP API can and cannot distinguish:

| Case | Retries in slskd? | `GET /api/v0/server` | `GET /api/v0/application` `connectionWatchdog` |
|---|---|---|---|
| Initial share scan before first connect | Will start after scan | `"None"`, `isTransitioning: false` | `isEnabled: false`, `isAttemptingConnection: false` |
| Failed initial connect or network drop waiting in backoff | Yes, indefinitely (up to 5 min backoff) | `"Disconnected"` (or `"None"` on DNS/listen fail), `isTransitioning: false` | `isEnabled: true`, `isAttemptingConnection: true`, `nextAttemptAt` set |
| Rejected login (`LoginRejectedException`) | No | `"Disconnected"`, `isTransitioning: false` | `isEnabled: false`, `isAttemptingConnection: false`, `nextAttemptAt` absent |
| Kicked by another login (`KickedFromServerException`) | No | `"Disconnected"`, `isTransitioning: false` | `isEnabled: false`, `isAttemptingConnection: false`, `nextAttemptAt` absent |
| Manual disconnect (`DELETE /api/v0/server`) | No | `"Disconnected"`, `isTransitioning: false` | `isEnabled: false`, `isAttemptingConnection: false`, `nextAttemptAt` absent |

- **`GET /api/v0/application` reliably separates retrying from final stop.** A disconnected state with `connectionWatchdog.isEnabled` or `connectionWatchdog.isAttemptingConnection` true means slskd is retrying and must be left running. A `"Disconnected"` state with `isTransitioning: false` and both `isEnabled` and `isAttemptingConnection` false across two consecutive polls (skipping the microsecond `ChangeState` window) means slskd itself stopped reconnecting.
- **No structured API field separates rejected login from a kick.** Neither `State.Server` nor `State.ConnectionWatchdog` records an exception type or disconnect code. `GET /api/v0/events` ([`EventsController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Events/API/EventsController.cs#L79-L112), [`EventRecord.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Events/Types/EventRecord.cs#L81-L99)) and `GET /api/v0/logs/live` ([`LogsController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/Controllers/LogsController.cs#L69-L74), [`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L263)) carry only English message strings, `events.db` persists across runs with no type filter, and `LogBuffer` holds only the latest 100 log records. Before a session ever logs in, a stopped watchdog on `"Disconnected"` in headless mode occurs only on `LoginRejectedException`; after a session has logged in, it occurs on `KickedFromServerException` or a login rejection during reconnect.

## Release archive and binary

| Field | Value |
|---|---|
| Release page | [slskd 0.26.2](https://github.com/slskd/slskd/releases/tag/0.26.2), published `2026-10-23T04:00:02Z`, commit `e472ecd706050332c8615dc3b908c92afaed592c` |
| Download URL | `https://github.com/slskd/slskd/releases/download/0.26.2/slskd-0.26.2-osx-arm64.zip` |
| Archive byte size | `53,356,059` bytes |
| Archive sha256 | `18d3ebf7760cd93296b61f640c87b383b41a142cd445a04a633d3b596313ef85` |

The sha256 checksum was computed locally with `shasum -a 256` on the downloaded archive and matches the GitHub Releases API `digest` field. The archive contains 36 entries, made up of 29 files and 7 directory entries, totaling 141,997,542 bytes uncompressed:

| Path in archive | Uncompressed bytes | sha256 or file count | Needed in `Contents/Helpers/slskd/` |
|---|---|---|---|
| `slskd` | 128,719,030 | `de9b9a87a33663f5c1460b96b2c03a93dff9563a39f399d0ad64cd90c4f7d1c8` | Yes, signed with .NET entitlements |
| `LICENSE` | 47,861 | `20d71ecbd28812d94e2854bb8445254b942a04b66ef91c03c2c20753f98820cc` | Required by Additional Terms 2(d); placement verdict settled by #59 |
| `config/slskd.example.yml` | 9,533 | 1 file | No, because `slskd.yml` is written before launch |
| `etc/slskd.xml` | 590,395 | 1 file | No, used only when `feature.swagger: true` |
| `wwwroot/` | 12,630,723 | 25 files | No when `headless: true` and `web.content_path: "."` |

Local inspection of the unpacked `slskd` binary:

- `file` and `lipo -info` report a thin `arm64` Mach-O 64-bit executable.
- `codesign -dvvv` reports `Identifier=slskd`, `flags=0x2(adhoc)`, `Signature=adhoc`, `TeamIdentifier=not set`, and `Sealed Resources=none`. `codesign -d --entitlements` reports no entitlements on the upstream binary.
- `slskd --version` prints `0.26.2.0 (0.26.2.0+e472ecd7)`.
- Running `slskd --version` and `slskd --help` with `DOTNET_BUNDLE_EXTRACT_BASE_DIR` set extracted one native library, `libe_sqlite3.dylib`, into `<DOTNET_BUNDLE_EXTRACT_BASE_DIR>/slskd/mEBt6HOAfvYz/libe_sqlite3.dylib` with mode `0700` on the hash folder. That extracted library is 1,554,624 bytes, thin `arm64` Mach-O, ad-hoc linker-signed with `flags=0x20002(adhoc,linker-signed)`, and has no Team ID. Nothing was written under `SLSKD_APP_DIR` or `$HOME/.net`.
- `LICENSE` term 2(d) requires conveying the complete unmodified AGPL-3.0 and Section 7 Additional Terms text in a file named `LICENSE` in the root directory and in the directory containing the executable ([`LICENSE`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/LICENSE#L744-L750)).

## Discrepancies with docs and earlier notes

Where documentation, SoulSync's current example configuration, or `docs/research/self-contained-desktop-app.md`, which inspected slskd commit `64773ef` from 2026-11-29, disagrees with the 0.26.2 tag `e472ecd7`, the 0.26.2 source wins:

| Topic | Docs or earlier note | Actual 0.26.2 source or binary |
|---|---|---|
| Headless `web.content_path` | [`docs/config.md:98-110`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/docs/config.md#L98-L110) omits any folder requirement | Validated relative to `AppContext.BaseDirectory` and opened by `PhysicalFileProvider` even when `headless: true`; set `web.content_path: "."` when `wwwroot/` is absent |
| `GET /api/v0/server` fields | Swagger DTO [`DTO/ServerState.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/DTO/ServerState.cs#L38-L47) lists `username` and omits `isConnecting` and `isLoggingIn` | Controller returns [`Core/State.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/State.cs#L91-L103), which omits `username` and includes `isConnecting` and `isLoggingIn` |
| Disk logging YAML key | [`data/slskd/slskd.yml.example:31-32`](../../data/slskd/slskd.yml.example#L31-L32) uses `logger.disk: true` | `LoggerOptions` has only `no_disk`, defaulting to `false`, `no_color`, and `loki` ([`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1460-L1488)) |
| Default `SLSKD_APP_DIR` on macOS | [`docs/config.md:132`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/docs/config.md#L132) and `self-contained-desktop-app.md:66` state `~/.local/share/slskd` | `SpecialFolder.LocalApplicationData` on macOS in .NET 10 resolves to `~/Library/Application Support/slskd` ([`Environment.GetFolderPathCore.Unix.cs`](https://github.com/dotnet/runtime/blob/v10.0.0/src/libraries/System.Private.CoreLib/src/System/Environment.GetFolderPathCore.Unix.cs#L97-L103)); confirmed by `slskd --help` |
| `SLSKD_APP_DIR` variable name | [`docs/config.md:130`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/docs/config.md#L130) writes `APP_DIR` without prefix | Prefixed with `SLSKD_` in [`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L131), [`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L320), making the variable `SLSKD_APP_DIR` |
| Extracted native libraries | `self-contained-desktop-app.md:59` lists four runtime dylib names found by `strings` | Running `slskd --version` extracted only `libe_sqlite3.dylib` under `DOTNET_BUNDLE_EXTRACT_BASE_DIR` |
| Log retention default | [`docs/config.md:1028`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/docs/config.md#L1028) states 180 days | `Options.RetentionOptions.Logs` defaults to `14` days ([`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1517)) |
| Default API key CIDR typo | [`docs/config.md:952`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/docs/config.md#L952) writes `0.0.0.0/0,::0` | Source uses `"0.0.0.0/0,::/0"` ([`SecurityService.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Security/SecurityService.cs#L103)) |
| JWT key minimum length | [`docs/config.md:942`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/docs/config.md#L942) states 16 characters | `JwtOptions.Key` enforces `MinimumLength = 32` ([`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L2247)) |

## Not verified

These runtime behaviors were not executed in this ticket because starting `slskd` as a server or logging in to Soulseek is out of scope here:

- **Live HTTP responses and `web.content_path: "."` startup execution.** Verified from `Options.cs`, `DirectoryExistsAttributes.cs`, `Program.cs`, and `PhysicalFileProvider.cs`, not verified by starting the slskd HTTP server. Starting the bundled helper with `SLSKD_NO_CONNECT=true` or during Phase 2 live-window verification settles this.
- **Additional native libraries extracted during full server startup.** Running `slskd --version` extracted only `libe_sqlite3.dylib`. Starting slskd as a server under `DOTNET_BUNDLE_EXTRACT_BASE_DIR` settles whether any other native library is extracted later in startup.
- **Code signing with `LICENSE` beside `slskd` and hardened-runtime .NET entitlements.** Whether `codesign --verify --deep --strict` accepts `LICENSE` inside `Contents/Helpers/slskd/` and whether `libe_sqlite3.dylib` loads under hardened runtime without `com.apple.security.cs.disable-library-validation` are not verified here. Prototype ticket #59 and packaging ticket #63 settle both.
