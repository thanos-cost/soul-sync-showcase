# slskd 0.26.2 HTTP API reference

This note was researched on 2026-12-07 for ticket #75, part of spec #74 and Phase 3 of `docs/plans/self-contained-app.md`. Primary sources inspected include the `slskd` repository at tag `0.26.2` and commit `e472ecd706050332c8615dc3b908c92afaed592c`, `Soulseek.NET` at tag `10.0.2` and commit `94fba7d4056796af067e6d7b2a8628099723cd26` (referenced by [`slskd.csproj:73`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/slskd.csproj#L73)), `dotnet/aspnetcore` at tag `v10.0.0`, and `dotnet/runtime` at tag `v10.0.0`. No slskd server was started, no Soulseek login occurred, and the owner's running Docker stack was not contacted. Configuration, spawn environment rules, and the full `GET /api/v0/server` state machine live in [docs/research/slskd-helper.md](slskd-helper.md).

## Key findings for Phase 3 implementers

- **Search responses are written to SQLite only after finalization, after `isComplete` flips to `true`.** `SearchService.StartAsync` accumulates peer responses in memory and writes `ResponsesJson` together with `endedAt` only after `SoulseekClient.SearchAsync` finishes ([`SearchService.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/SearchService.cs#L274-L361)). The `StateChanged` callback persists `State = Completed | ...` with `endedAt` still null and `responses` still empty before finalization commits. Calling `GET /api/v0/searches/{id}/responses` while `isComplete` is `false` or before `endedAt` is present returns `[]`, not partial results. To retrieve partial results on a client deadline, stop the search with `PUT /api/v0/searches/{id}` and wait until `endedAt` is present before reading `/responses`.
- **`searchTimeout` is an inactivity timer in milliseconds, despite stale XML comments.** `SearchRequest.cs` comments state seconds with default `15`, while `SearchRequest.ToSearchOptions()` passes the integer directly to `Soulseek.SearchOptions` in milliseconds with default `15000` ([`SearchRequest.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/DTO/SearchRequest.cs#L90-L125), [`SearchOptions.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/Options/SearchOptions.cs#L52-L66)). `SearchInternal` resets the timer on every accepted response ([`SearchInternal.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SearchInternal.cs#L266)), so active searches can run longer than `searchTimeout` until hitting `responseLimit` (`250`) or `fileLimit` (`25000`).
- **Only `POST /api/v0/searches` returns `409 Conflict` when slskd is not logged in.** `GET /api/v0/users/{username}/browse` and `POST /api/v0/transfers/downloads/{username}` return `500 Internal Server Error` both when slskd is logged out and when a single peer fails or times out ([`UsersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Users/API/Controllers/UsersController.cs#L133-L148), [`TransfersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L267-L284)). Database-backed reads and deletes (`GET /searches/{id}`, `/responses`, `DELETE /searches/{id}`, `GET /transfers/downloads`, and `DELETE /transfers/downloads/{username}/{id}`) return `200`, `204`, or `404` even while disconnected. Call `GET /api/v0/server` to check `isLoggedIn`.
- **`POST /api/v0/transfers/downloads/{username}` is asynchronous, obsolete, and always returns `201 Created` on per-file skips.** Remote peer rejections never fail the `POST` request; they appear later on `GET /api/v0/transfers/downloads` as `"Completed, Rejected"`. Already-queued files are skipped in `failed` while still returning `201 Created`, and because `failed` is a `List<(string Filename, string Message)>` serialized with `IncludeFields = false`, each element serializes as `{}` ([`TransfersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L229-L279), [`DownloadService.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L299-L468)).
- **`Transfer.stateDescription` is omitted from JSON, and `requestedAt` plus `enqueuedAt` lack `"Z"` on `GET`.** `Transfer.StateDescription` carries `[JsonIgnore]` ([`Transfer.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Types/Transfer.cs#L93-L95)). `TransfersDbContext` sets `DateTimeKind.Utc` on `StartedAt` and `EndedAt`, not on `RequestedAt` or `EnqueuedAt` ([`TransfersDbContext.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/TransfersDbContext.cs#L76-L87)), so Rust deserializers should read transfer timestamps as strings or allow missing timezone offsets.
- **`DELETE /api/v0/transfers/downloads/{username}/{id}?remove=true` has a cancel-then-remove race on active downloads.** `TryCancel` cancels the download token asynchronously, and `Remove` runs immediately with a filter requiring `Completed` states ([`TransfersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L109-L116), [`DownloadService.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L977-L1037)). An in-flight download can transition to `"Completed, Cancelled"` with `removed: false` after `DELETE` returns `204 No Content`, requiring a second `DELETE ...?remove=true` to hide it. Unknown valid GUIDs also return `204 No Content`, while non-GUID IDs return `400 Bad Request`.

## Wire conventions, authentication, and URL encoding

### JSON serialization and error bodies

ASP.NET Core initializes MVC `JsonOptions.JsonSerializerOptions` with `JsonSerializerDefaults.Web` ([`JsonOptions.cs`](https://github.com/dotnet/aspnetcore/blob/v10.0.0/src/Mvc/Mvc.Core/src/JsonOptions.cs#L35), [`JsonSerializerOptions.cs`](https://github.com/dotnet/runtime/blob/v10.0.0/src/libraries/System.Text.Json/src/System/Text/Json/Serialization/JsonSerializerOptions.cs#L170-L178)), and slskd customizes it in [`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L981-L998):

- **Property names.** Responses use `JsonNamingPolicy.CamelCase`. Request deserialization sets `PropertyNameCaseInsensitive = true` and `JsonNumberHandling.AllowReadingFromString`.
- **Null omission.** `DefaultIgnoreCondition` is `JsonIgnoreCondition.WhenWritingNull` ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L997)). Nullable properties equal to `null` are omitted from JSON. Non-null empty collections (`[]`) and non-nullable primitives (`0`, `false`, `""`) are always emitted.
- **Enums.** `JsonStringEnumConverter` is added without a naming policy ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L996)). Enum members serialize in PascalCase. `[Flags]` enums serialize set flags separated by `", "` in ascending bit order. Undefined enum integers fall back to JSON numbers ([`EnumConverter.cs`](https://github.com/dotnet/runtime/blob/v10.0.0/src/libraries/System.Text.Json/src/System/Text/Json/Serialization/Converters/Value/EnumConverter.cs#L155-L179)).
- **Fields and `ValueTuple`.** `IncludeFields` stays at its default `false` ([`JsonSerializerOptions.cs`](https://github.com/dotnet/runtime/blob/v10.0.0/src/libraries/System.Text.Json/src/System/Text/Json/Serialization/JsonSerializerOptions.cs#L546-L556)), so C# `ValueTuple` elements serialize as `{}`.
- **`TimeSpan` and `DateTime`.** `TimeSpan` values serialize using the .NET `"c"` constant format matching `^-?(\d+\.)?\d{2}:\d{2}:\d{2}(\.\d{1,7})?$` ([`TimeSpanConverter.cs`](https://github.com/dotnet/runtime/blob/v10.0.0/src/libraries/System.Text.Json/src/System/Text/Json/Serialization/Converters/Value/TimeSpanConverter.cs#L77-L102)). `DateTime` values serialize as ISO 8601 strings with a trailing `"Z"` when `DateTimeKind.Utc` and without `"Z"` when `DateTimeKind.Unspecified`.
- **Content-Type enforcement.** All four controllers declare `[Produces("application/json")]` and `[Consumes("application/json")]`. ASP.NET Core `ConsumesAttribute` allows `GET` and `DELETE` requests with no `Content-Type` header and rejects requests that send a non-JSON `Content-Type` with `415 Unsupported Media Type` ([`ConsumesAttribute.cs`](https://github.com/dotnet/aspnetcore/blob/v10.0.0/src/Mvc/Mvc.Core/src/ConsumesAttribute.cs#L114-L124)). `POST` requests with JSON bodies must send `Content-Type: application/json`.
- **Error responses.** `Program.cs` sets `SuppressMapClientErrors = true` and `SuppressModelStateInvalidFilter = true` ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L986-L992)), disabling RFC 7807 `ProblemDetails` and automatic `400` responses on model-binding failures. Controllers return either an empty body or a plain JSON string on `4xx` and `500`. Unhandled exceptions hit `app.UseExceptionHandler` ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L1067-L1070)), which returns `500 Internal Server Error` with `Error.Message` serialized as a JSON string.

### Authentication and role requirements

Every endpoint accepts `X-API-Key: <key>` through `ApiKeyAuthenticationHandler` ([`ApiKeyAuthentication.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Authentication/ApiKeyAuthentication.cs#L85-L109)) under `AuthPolicy.Any`, which requires an authenticated user via API key or JWT ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L878-L883)). Missing, unknown, or CIDR-blocked keys receive `401 Unauthorized`.

| Endpoint | Authorization attributes | Required API key role | Source |
|---|---|---|---|
| `GET /api/v0/server` | Class `[Authorize(Roles = AuthRole.AdministratorOnly)]`, action `[Authorize(Policy = AuthPolicy.Any)]` | `Administrator` | [`ServerController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/Controllers/ServerController.cs#L51), [`ServerController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/Controllers/ServerController.cs#L143) |
| `POST /api/v0/searches` | Action `[Authorize(Policy = AuthPolicy.Any)]` | Any (`ReadOnly`, `ReadWrite`, or `Administrator`) | [`SearchesController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L81) |
| `GET /api/v0/searches/{id}` | Action `[Authorize(Policy = AuthPolicy.Any)]` | Any | [`SearchesController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L141) |
| `GET /api/v0/searches/{id}/responses` | Action `[Authorize(Policy = AuthPolicy.Any)]` | Any | [`SearchesController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L167) |
| `PUT /api/v0/searches/{id}` | Action `[Authorize(Policy = AuthPolicy.Any)]` | Any | [`SearchesController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L210) |
| `DELETE /api/v0/searches/{id}` | Action `[Authorize(Policy = AuthPolicy.Any)]` | Any | [`SearchesController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L239) |
| `GET /api/v0/users/{username}/browse` | Action `[Authorize(Policy = AuthPolicy.Any)]` | Any | [`UsersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Users/API/Controllers/UsersController.cs#L118) |
| `POST /api/v0/transfers/downloads/{username}` | Action `[Authorize(Policy = AuthPolicy.Any)]` | Any | [`TransfersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L231) |
| `GET /api/v0/transfers/downloads` | Action `[Authorize(Policy = AuthPolicy.Any)]` | Any | [`TransfersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L446) |
| `DELETE /api/v0/transfers/downloads/{username}/{id}` | Action `[Authorize(Policy = AuthPolicy.Any)]` | Any | [`TransfersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L92) |

A plain `SLSKD_API_KEY` without a `role=` prefix gets `Administrator`, which satisfies all endpoints. Every action on `SearchesController`, `UsersController`, and `TransfersController` also returns `403 Forbidden` when `Program.IsRelayAgent` is `true`, which never occurs in SoulSync.

### URL encoding of route parameters

`Program.cs` inserts `UrlEncodingModelBinderProvider` at index `0` of MVC's model binder list ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L984)). It activates for any `[FromRoute]` `string` parameter decorated with `[UrlEncoded]` ([`UrlEncodingModelBinder.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Middleware/UrlEncodingModelBinder.cs#L141-L159)), which covers `{username}` on:

- `GET /api/v0/users/{username}/browse` ([`UsersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Users/API/Controllers/UsersController.cs#L121))
- `POST /api/v0/transfers/downloads/{username}` ([`TransfersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L235))
- `DELETE /api/v0/transfers/downloads/{username}/{id}` ([`TransfersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L95))

`UrlEncodingModelBinder` reads `IHttpRequestFeature.RawTarget` before ASP.NET Core decodes it, takes `new Uri($"{request.Scheme}://{request.Host}{rawUrl}").AbsolutePath`, splits on `/`, selects the segment at the route template index, and decodes it once with `Uri.UnescapeDataString` ([`UrlEncodingModelBinder.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Middleware/UrlEncodingModelBinder.cs#L93-L115), [`UrlEncodingModelBinderTests.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/tests/slskd.Tests.Unit/Common/Middleware/UrlEncodingModelBinderTests.cs#L17-L37)).

Rules for the Rust client:

- Percent-encode `{username}` as a single RFC 3986 path segment before assembling the URL, encoding spaces as `%20`, `/` as `%2F`, `#` as `%23`, `?` as `%3F`, `%` as `%25`, and non-ASCII UTF-8 bytes.
- Never encode spaces as `+`. `Uri.UnescapeDataString` leaves `+` as a literal plus sign.
- Never double-encode. `UrlEncodingModelBinder` decodes the raw segment once.
- Search and transfer `{id}` parameters are GUIDs containing only hex digits and hyphens.

### Responses when slskd is disconnected or logged out

| Endpoint | HTTP status when logged out of Soulseek | Body | Source |
|---|---|---|---|
| `GET /api/v0/server` | `200 OK` | `ServerState` JSON with `isLoggedIn: false` | [`ServerController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/Controllers/ServerController.cs#L148) |
| `POST /api/v0/searches` | `409 Conflict` | JSON string from `InvalidOperationException` | [`SearchesController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L115-L119), [`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L2275-L2278) |
| `GET /api/v0/searches/{id}` | `200 OK` or `404 Not Found` | Reads `search.db` only; ignores Soulseek login state | [`SearchesController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L142-L157) |
| `GET /api/v0/searches/{id}/responses` | `200 OK` or `404 Not Found` | Reads `search.db` only; ignores Soulseek login state | [`SearchesController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L168-L183) |
| `DELETE /api/v0/searches/{id}` | `204 No Content` or `404 Not Found` | Mutates `search.db` only; ignores Soulseek login state | [`SearchesController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L242-L258) |
| `GET /api/v0/users/{username}/browse` | `500 Internal Server Error` | Uncaught `InvalidOperationException` message as JSON string | [`UsersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Users/API/Controllers/UsersController.cs#L133-L148), [`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L770-L773), [`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L1067-L1070) |
| `POST /api/v0/transfers/downloads/{username}` | `500 Internal Server Error` | Caught `InvalidOperationException` message as JSON string | [`TransfersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L269-L284), [`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L1746-L1749) |
| `GET /api/v0/transfers/downloads` | `200 OK` | Reads `transfers.db` only; ignores Soulseek login state | [`TransfersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L448-L469) |
| `DELETE /api/v0/transfers/downloads/{username}/{id}` | `204 No Content` or `400 Bad Request` | Cancels local token and updates `transfers.db`; ignores Soulseek login state | [`TransfersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L95-L122) |

When the slskd process is stopped, starting up before Kestrel binds, or unreachable on loopback, TCP connection refusal or timeout occurs at the HTTP client layer.

## Server state endpoint

`GET /api/v0/server` returns `200 OK` with `slskd.ServerState` in every Soulseek connection state ([`ServerController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/Controllers/ServerController.cs#L141-L149), [`Core/State.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/State.cs#L91-L103)). See [docs/research/slskd-helper.md](slskd-helper.md#server-state-api) for the full field table and every `SoulseekClientStates` transition. `HttpSlskd::server_state` and `ensure_ready` rely on these response rules:

- **Always present.** `state` (`string`), `isConnected` (`bool`), `isConnecting` (`bool`), `isLoggedIn` (`bool`), `isLoggingIn` (`bool`), and `isTransitioning` (`bool`).
- **Omitted when null.** `address` (`string`) and `ipEndPoint` (`string`, formatted as `"<ip>:<port>"`).
- **Never present.** `username` lives on `GET /api/v0/application`, not `GET /api/v0/server`.

## Search lifecycle endpoints

### Starting a search (`POST /api/v0/searches`)

`SearchesController.Post` handles `POST /api/v0/searches` ([`SearchesController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L80-L130)).

Request body is `slskd.Search.API.SearchRequest` ([`SearchRequest.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/DTO/SearchRequest.cs#L43-L135)). `ToSearchOptions()` substitutes defaults from `Soulseek.SearchOptions` ([`SearchOptions.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/Options/SearchOptions.cs#L52-L78)), which disagree with several stale XML doc comments in `SearchRequest.cs`:

| Request JSON field | Type | Validation | Runtime default when omitted | Behavior in `Soulseek.NET` 10.0.2 |
|---|---|---|---|---|
| `searchText` | `string` | Required, non-whitespace ([`SearchRequest.cs:130`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/DTO/SearchRequest.cs#L130)) | None | Split on `' '` by `SearchQuery.FromText`. Tokens starting with `'-'` of length greater than 1 become exclusions ([`SearchQuery.cs:63-71`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SearchQuery.cs#L63-L71)). Single-character terms are stripped because `RemoveSingleCharacterSearchTerms` defaults to `true` and is not exposed on `SearchRequest`; at least one remaining term must have length greater than 1 ([`SoulseekClient.cs:2290-2298`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L2290-L2298)). |
| `id` | `string` (UUID) | Optional `Guid?` | Generated via `Guid.NewGuid()` | Stored as the primary key in `search.db` ([`SearchesController.cs:101`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L101)). |
| `searchTimeout` | `int` | `[Range(5, int.MaxValue)]` ([`SearchRequest.cs:94`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/DTO/SearchRequest.cs#L94)) | `15000` (milliseconds; XML comment wrongly says `15` seconds) | Assigned to `System.Timers.Timer.Interval` in milliseconds ([`SearchInternal.cs:56-63`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SearchInternal.cs#L56-L63)). Starts when `State` enters `InProgress` and resets on every accepted response ([`SearchInternal.cs:196-199,266`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SearchInternal.cs#L196-L199)). |
| `filterResponses` | `bool` | Optional | `true` | Enables `minimumResponseFileCount`, `minimumPeerUploadSpeed`, and `maximumPeerQueueLength` filtering ([`SearchInternal.cs:305-316`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SearchInternal.cs#L305-L316)). |
| `maximumPeerQueueLength` | `int` | `[Range(0, int.MaxValue)]` | `2147483647` (XML comment wrongly says `1000000`) | Rejects responses where `response.QueueLength >= MaximumPeerQueueLength` ([`SearchInternal.cs:310`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SearchInternal.cs#L310)). |
| `minimumPeerUploadSpeed` | `int` | `[Range(0, int.MaxValue)]` | `0` | Rejects responses where `response.UploadSpeed < MinimumPeerUploadSpeed` ([`SearchInternal.cs:309`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SearchInternal.cs#L309)). |
| `minimumResponseFileCount` | `int` | `[Range(0, int.MaxValue)]` | `1` | Rejects responses where `fileCount + lockedFileCount < MinimumResponseFileCount` ([`SearchInternal.cs:308`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SearchInternal.cs#L308)). |
| `responseLimit` | `int` | `[Range(0, int.MaxValue)]` | `250` (XML comment wrongly says `100`) | Completes with `Completed | ResponseLimitReached` when `responseCount >= ResponseLimit` ([`SearchInternal.cs:273-276`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SearchInternal.cs#L273-L276)). |
| `fileLimit` | `int` | `[Range(0, int.MaxValue)]` | `25000` (XML comment wrongly says `10000`) | Completes with `Completed | FileLimitReached` when unlocked `fileCount >= FileLimit` ([`SearchInternal.cs:277-280`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SearchInternal.cs#L277-L280)). |

Limits and concurrency:

- `SearchesController` guards `Post` with a static non-blocking `SemaphoreSlim(1, 1)` (`SearchRequestLimiter`); overlapping `POST /api/v0/searches` requests fail immediately with `429 Too Many Requests` ([`SearchesController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L67-L97)).
- `Program.cs` configures `SoulseekClient` with `maximumConcurrentSearches: 2` ([`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L726)). A third search stays in `Queued` waiting on `SearchSemaphore` until an active search completes ([`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L124), [`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L4114-L4120)).

Response body on `200 OK` (not `201 Created`) is `slskd.Search.Search` ([`Search.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/Types/Search.cs#L43-L74)):

| Response JSON field | Type | Presence under `WhenWritingNull` | Notes |
|---|---|---|---|
| `id` | `string` (UUID) | Always present | Search identifier used for polling, responses, and deletion |
| `searchText` | `string` | Always present | Normalized `SearchQuery.SearchText` |
| `token` | `int` | Always present | Soulseek network search token |
| `startedAt` | `string` (ISO 8601 UTC with `Z`) | Always present | Set to `DateTime.UtcNow`; `SearchDbContext` preserves `DateTimeKind.Utc` ([`SearchDbContext.cs:49-52`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/SearchDbContext.cs#L49-L52)) |
| `endedAt` | `string` (ISO 8601 UTC with `Z`) | Omitted when `null` | Written together with `ResponsesJson` when `SearchService` finalizes the search ([`SearchService.cs:358-361`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/SearchService.cs#L358-L361)) |
| `state` | `string` | Always present | `Soulseek.SearchStates` flags enum as string |
| `isComplete` | `bool` | Always present | Computed `State.HasFlag(SearchStates.Completed)` ([`Search.cs:52`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/Types/Search.cs#L52)) |
| `fileCount` | `int` | Always present | Total unlocked files across accepted responses |
| `lockedFileCount` | `int` | Always present | Total locked files across accepted responses |
| `responseCount` | `int` | Always present | Total accepted peer responses |
| `responses` | `array` | Always present (`[]` on `POST` and when `includeResponses=false`) | `ResponsesJson` has `[JsonIgnore]` ([`Search.cs:58-68`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/Types/Search.cs#L58-L68)) |

Status codes returned by `POST /api/v0/searches` ([`SearchesController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L84-L124)):

- `200 OK` when the search is persisted in `search.db` and started asynchronously on a background task.
- `400 Bad Request` with a JSON string body on invalid JSON, blank `searchText`, out-of-range fields (`searchTimeout < 5` or negative limits), a query with no non-exclusion term of length greater than 1, or `DuplicateTokenException`.
- `401 Unauthorized` when `X-API-Key` is missing, unknown, or CIDR-blocked.
- `403 Forbidden` in relay agent mode only.
- `409 Conflict` with a JSON string body when slskd is not connected and logged in to Soulseek (`InvalidOperationException`).
- `429 Too Many Requests` with a JSON string body when another `POST /api/v0/searches` holds `SearchRequestLimiter`.
- `500 Internal Server Error` with a JSON string body on any other exception during search startup.

### Polling search state (`GET /api/v0/searches/{id}?includeResponses=false`)

`SearchesController.GetById` handles `GET /api/v0/searches/{id}` ([`SearchesController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L140-L157)).

- Route parameter `id` binds as `[FromRoute] Guid id`. Because `SuppressModelStateInvalidFilter = true` and `GetById` does not check `ModelState.IsValid`, a non-GUID string binds `Guid.Empty` and returns `404 Not Found` rather than `400 Bad Request`.
- Query parameter `includeResponses` defaults to `false`. When `false`, `SearchService.FindAsync` applies `WithoutResponses()`, returning `slskd.Search.Search` with `responses: []` ([`SearchService.cs:193-196`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/SearchService.cs#L193-L196), [`Search/Extensions.cs:119-133`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/Extensions.cs#L119-L133)).
- This endpoint returns `200 OK` with `Search` JSON, `401 Unauthorized`, `403 Forbidden` (relay agent only), or `404 Not Found` (empty body).

**Completion race window.** When `SoulseekClient.SearchToCallbackAsync` finishes waiting, it fires `UpdateState(SearchStates.Completed | search.State)` ([`SoulseekClient.cs:4144-4145`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L4144-L4145)). The `stateChanged` handler in `SearchService.StartAsync` immediately saves that `Completed` state to `search.db` while `endedAt` is still `null` and `ResponsesJson` is still `"[]"` ([`SearchService.cs:278-285`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/SearchService.cs#L278-L285)). Only after `await soulseekSearchTask` resumes on the `Task.Run` worker does `SearchService` assign `search.EndedAt = DateTime.UtcNow` and `search.Responses = ...` and call `Update(search)` ([`SearchService.cs:326-361`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/SearchService.cs#L326-L361)). Polling until both `isComplete` is `true` and `endedAt` is present avoids reading `[]` during that window.

### Fetching search responses (`GET /api/v0/searches/{id}/responses`)

`SearchesController.GetResponsesById` handles `GET /api/v0/searches/{id}/responses` ([`SearchesController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L166-L183)).

- Reads `search.Responses` from `search.db` via `FindAsync(..., includeResponses: true)`.
- Returns `200 OK` with a JSON array of `slskd.Search.Response`, `401 Unauthorized`, `403 Forbidden` (relay agent only), or `404 Not Found` (empty body).
- While the search has not finalized (`endedAt` absent), the stored `ResponsesJson` is `"[]"`, so this endpoint returns `[]` even if `responseCount > 0`.

`slskd.Search.Response` schema ([`Response.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/Types/Response.cs#L38-L65)):

| Response JSON field | Type | Presence under `WhenWritingNull` | Notes |
|---|---|---|---|
| `fileCount` | `int` | Always present | Number of unlocked files in `files` |
| `files` | `array` of `slskd.Search.File` | Always present (defaults to `[]`) | Unlocked shared files matching the search |
| `hasFreeUploadSlot` | `bool` | Always present | `true` if the peer advertised a free upload slot |
| `lockedFileCount` | `int` | Always present | Number of locked files in `lockedFiles` |
| `lockedFiles` | `array` of `slskd.Search.File` | Always present (defaults to `[]`) | Locked files requiring peer user-list membership; SoulSync ignores this array |
| `queueLength` | `int64` | Always present | Peer's reported upload queue length |
| `token` | `int` | Always present | Matching search token |
| `uploadSpeed` | `int` | Always present | Peer's advertised upload speed in bytes per second |
| `username` | `string` | Always present | Responding peer's Soulseek username |

`slskd.Search.File` schema ([`Search/Types/File.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/Types/File.cs#L37-L65)):

| File JSON field | Type | Presence under `WhenWritingNull` | Notes |
|---|---|---|---|
| `bitDepth` | `int` | Omitted when `null` | Audio bit depth from `FileAttributeType.BitDepth` |
| `bitRate` | `int` | Omitted when `null` | Audio bitrate in kbps from `FileAttributeType.BitRate` |
| `code` | `int` | Always present | Soulseek protocol file code byte (typically `1`) |
| `extension` | `string` | Omitted when `null` | Often `""` on Soulseek; callers fall back to `filename` suffix |
| `filename` | `string` | Always present | Full Windows-style remote path from peer search response |
| `isVariableBitRate` | `bool` | Omitted when `null` | Derived from `FileAttributeType.VariableBitRate != 0` ([`Soulseek.NET/src/File.cs:62-64`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/File.cs#L62-L64)) |
| `length` | `int` | Omitted when `null` | Track duration in seconds from `FileAttributeType.Length` |
| `sampleRate` | `int` | Omitted when `null` | Sample rate attribute value from `FileAttributeType.SampleRate` |
| `size` | `int64` | Always present | File size in bytes |
| `isLocked` | `bool` | Always present | Always `false` in 0.26.2, even inside `lockedFiles`, because `FromSoulseekFile` never assigns `IsLocked` ([`Search/Types/File.cs:48-64`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/Types/File.cs#L48-L64), [`Response.cs:55-58`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/Types/Response.cs#L55-L58)) |

### Stopping and deleting a search (`PUT` and `DELETE /api/v0/searches/{id}`)

- **`PUT /api/v0/searches/{id}`.** `SearchesController.Cancel` looks up the search and calls `Searches.TryCancel(id)`, cancelling its `CancellationTokenSource` ([`SearchesController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L209-L229), [`SearchService.cs:414-423`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/SearchService.cs#L414-L423)). `SearchService` catches `OperationCanceledException`, sets `State = Completed | Cancelled`, sets `EndedAt`, and persists all responses accumulated so far to `search.db` ([`SearchService.cs:337-361`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/SearchService.cs#L337-L361)). It returns `200 OK` with an empty body (never `304`, despite `[ProducesResponseType(304)]`) or `404 Not Found`.
- **`DELETE /api/v0/searches/{id}`.** `SearchesController.Delete` finds the search row and calls `Searches.DeleteAsync(search)` ([`SearchesController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L238-L258), [`SearchService.cs:154-171`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/SearchService.cs#L154-L171)). It returns `204 No Content` with an empty body, or `404 Not Found` with an empty body (non-GUID IDs also return `404`). `Delete` does not call `TryCancel(id)`, so deleting a search that is still `InProgress` or `Queued` removes the SQLite row while the underlying `SoulseekClient` search keeps holding one of the two `SearchSemaphore` slots until it completes on its own. When aborting an unfinished search on timeout or shutdown cancellation, calling `PUT /api/v0/searches/{id}` before `DELETE /api/v0/searches/{id}` frees the slot immediately.

### `Soulseek.SearchStates` flags enum

Defined in [`SearchStates.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SearchStates.cs#L31-L84):

| Member | Integer value | Terminal (`isComplete`) | Emitted wire strings in 0.26.2 |
|---|---|---|---|
| `None` | `0` | `false` | `"None"` (initial `SearchInternal` state before `Requested`) |
| `Requested` | `1` | `false` | `"Requested"` |
| `InProgress` | `2` | `false` | `"InProgress"` |
| `Completed` | `4` | `true` | Always combined with a completion reason below, or `"Completed"` in fallback ([`SearchService.cs:353-356`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/SearchService.cs#L353-L356)) |
| `Cancelled` | `8` | `true` (with `Completed`) | `"Completed, Cancelled"` (`4 | 8`) |
| `TimedOut` | `16` | `true` (with `Completed`) | `"Completed, TimedOut"` (`4 | 16`) |
| `ResponseLimitReached` | `32` | `true` (with `Completed`) | `"Completed, ResponseLimitReached"` (`4 | 32`) |
| `FileLimitReached` | `64` | `true` (with `Completed`) | `"Completed, FileLimitReached"` (`4 | 64`) |
| `Errored` | `128` | `true` (with `Completed`) | `"Completed, Errored"` (`4 | 128`) |
| `Queued` | `256` | `false` | `"Queued"` (waiting on `SearchSemaphore`) |

Because `Search.IsComplete` is `State.HasFlag(SearchStates.Completed)` ([`Search.cs:52`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/Types/Search.cs#L52)), `isComplete` is `true` if and only if the `Completed` bit is set. Normal searches usually end in `"Completed, TimedOut"`, `"Completed, ResponseLimitReached"`, or `"Completed, FileLimitReached"`.

## Peer browse endpoint

### Browsing a peer's shares (`GET /api/v0/users/{username}/browse`)

`UsersController.Browse` handles `GET /api/v0/users/{username}/browse` ([`UsersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Users/API/Controllers/UsersController.cs#L117-L149)).

- `{username}` carries `[FromRoute, UrlEncoded, Required]` and is decoded by `UrlEncodingModelBinder`. Percent-encode spaces as `%20` and reserved characters as `%XX`.
- `Browse` calls `Client.BrowseAsync(username)` with default `BrowseOptions` (`ResponseTimeout = 60000` milliseconds to receive the peer's initial browse response connection) and no `CancellationToken` ([`BrowseOptions.cs:38-44`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/Options/BrowseOptions.cs#L38-L44), [`SoulseekClient.cs:2924-2941`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L2924-L2941)). Once the peer starts sending the response payload, `SoulseekClient` waits indefinitely until EOF or peer disconnect. SoulSync's client-side `45` second timeout aborts the HTTP wait without cancelling slskd's peer connection.
- The Swagger attribute `[ProducesResponseType(typeof(IEnumerable<Directory>), 200)]` is inaccurate; the controller returns `Ok(result)` where `result` is `Soulseek.BrowseResponse` ([`UsersController.cs:135-143`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Users/API/Controllers/UsersController.cs#L135-L143), [`BrowseResponse.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/BrowseResponse.cs#L35-L79)).

`Soulseek.BrowseResponse` schema:

| JSON field | Type | Presence under `WhenWritingNull` | Notes |
|---|---|---|---|
| `directories` | `array` of `Soulseek.Directory` | Always present | Peer's public shared directories |
| `directoryCount` | `int` | Always present | Equal to `directories.Count` |
| `lockedDirectories` | `array` of `Soulseek.Directory` | Always present | Peer's locked directories; SoulSync ignores this array |
| `lockedDirectoryCount` | `int` | Always present | Equal to `lockedDirectories.Count` |

`Soulseek.Directory` schema ([`Directory.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/Directory.cs#L32-L61)):

| JSON field | Type | Presence under `WhenWritingNull` | Notes |
|---|---|---|---|
| `name` | `string` | Always present | Windows-style shared directory path (for example `"@@peer\\Music\\Album"`) |
| `fileCount` | `int` | Always present | Equal to `files.Count` |
| `files` | `array` of `Soulseek.File` | Always present | Files inside this directory |

`Soulseek.File` schema ([`Soulseek.NET/src/File.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/File.cs#L32-L132)):

| JSON field | Type | Presence under `WhenWritingNull` | Notes |
|---|---|---|---|
| `attributeCount` | `int` | Always present | Not present on `slskd.Search.File` |
| `attributes` | `array` of `FileAttribute` | Always present | Each object has `{"type": <FileAttributeType>, "value": <int>}` ([`FileAttribute.cs:29-51`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/FileAttribute.cs#L29-L51)). Defined `FileAttributeType` strings are `"BitRate"` (`0`), `"Length"` (`1`), `"VariableBitRate"` (`2`), `"SampleRate"` (`4`), and `"BitDepth"` (`5`) ([`FileAttributeType.cs:29-55`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/FileAttributeType.cs#L29-L55)). Undefined integer codes from a peer serialize as JSON numbers. |
| `bitDepth` | `int` | Omitted when `null` | Parsed from `attributes` |
| `bitRate` | `int` | Omitted when `null` | Parsed from `attributes`, in kbps |
| `code` | `int` | Always present | Protocol file code byte |
| `extension` | `string` | Omitted when `null` | Often `""` on Soulseek ([`MessageReaderExtensions.cs:48`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/Messaging/MessageReaderExtensions.cs#L48)) |
| `filename` | `string` | Always present | Usually a leaf basename relative to `directory.name`, though some peers send a full path; join with `join_slskd_path(directory.name, file.filename)` before enqueueing |
| `isVariableBitRate` | `bool` | Omitted when `null` | Parsed from `attributes` |
| `length` | `int` | Omitted when `null` | Duration in seconds |
| `sampleRate` | `int` | Omitted when `null` | Parsed from `attributes` |
| `size` | `int64` | Always present | File size in bytes |

Unlike `slskd.Search.File`, `Soulseek.File` has `attributeCount` and `attributes`, and omits `isLocked`.

Status codes returned by `GET /api/v0/users/{username}/browse`:

- `200 OK` with a `BrowseResponse` JSON body.
- `401 Unauthorized` when `X-API-Key` is missing, unknown, or CIDR-blocked.
- `403 Forbidden` in relay agent mode only.
- `404 Not Found` when the user is blacklisted (empty body, [`UsersController.cs:128-131`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Users/API/Controllers/UsersController.cs#L128-L131)) or when the user is offline (`UserOfflineException` message as a JSON string, [`UsersController.cs:145-148`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Users/API/Controllers/UsersController.cs#L145-L148), [`SoulseekClient.cs:3788-3791`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L3788-L3791)).
- `500 Internal Server Error` with an uncaught exception message formatted as a JSON string by `UseExceptionHandler` ([`Program.cs:1067-1070`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L1067-L1070)). This occurs when slskd is not logged in (`InvalidOperationException`), when the peer times out after 60 seconds (`TimeoutException`), when the peer connection fails or drops (`SoulseekClientException`), or when `username` is blank (`ArgumentException`). `UsersController.Browse` never returns `409 Conflict`.

Because `500` covers both a logged-out slskd and an unreachable peer, a multi-peer caller such as album search must check `GET /api/v0/server` after `SlskdError::Unavailable` on browse to tell a single failing peer from a global slskd outage.

## Download enqueue endpoint

### Enqueueing downloads (`POST /api/v0/transfers/downloads/{username}`)

`TransfersController.EnqueueAsync` handles `POST /api/v0/transfers/downloads/{username}` ([`TransfersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L229-L289)). This action carries `[Obsolete("Will be phased out in future versions; use batches")]` in 0.26.2 alongside the newer `POST /api/v0/transfers/downloads/batches` ([`TransfersController.cs:304-438`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L304-L438)), and remains active in 0.26.2.

- `{username}` carries `[FromRoute, UrlEncoded, Required]` and is decoded by `UrlEncodingModelBinder`.
- Request body is a non-empty JSON array of `QueueDownloadRequest` ([`QueueDownloadRequest.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/DTO/QueueDownloadRequest.cs#L37-L49)):

| Request item JSON field | Type | Validation | Notes |
|---|---|---|---|
| `filename` | `string` | `[Required]` (non-empty, non-whitespace); rejected with `400` if any `/` or `\` segment is `"."` or `".."` ([`TransfersController.cs:257-260`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L257-L260), [`FileSafety.cs:176`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/FileSafety.cs#L176)) | Must be the exact full remote path returned by search or joined browse results |
| `size` | `int64` | Not `[Required]` on the DTO (defaults to `0`) | Passed as `size: transfer.Size` to `SoulseekClient.DownloadAsync` ([`DownloadService.cs:1394`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1394)). If `size` does not equal the peer's reported file size, `SoulseekClient` throws `TransferSizeMismatchException` and aborts with `"Completed, Aborted"` without retrying ([`SoulseekClient.cs:3287-3290`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L3287-L3290), [`DownloadService.cs:1404`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1404)). Always send the exact positive byte size. |

Execution and reporting of queued, already-queued, and rejected files ([`DownloadService.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L299-L687)):

1. `DownloadRequestLimiter` (`SemaphoreSlim(2, 2)`) caps concurrent enqueue HTTP calls at 2; a third concurrent request receives `429 Too Many Requests` ([`TransfersController.cs:76,262-265`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L76)).
2. Before inserting any transfer, `EnqueueAsync` resolves the peer's IP endpoint via `Users.GetIPEndPointAsync`, checks the blacklist, and primes a peer message connection via `Client.ConnectToUserAsync` ([`TransfersController.cs:269-274`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L269-L274), [`DownloadService.cs:335-353`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L335-L353)). Any failure here exits the whole request with `500 Internal Server Error`.
3. Under a per-user semaphore, each file is checked against non-completed rows in `transfers.db` and active `Client.Downloads` ([`DownloadService.cs:394-468`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L394-L468)). An already-queued or in-progress file is NOT re-queued; it is appended to `failed` with `"Skipped: Already in progress"`.
4. New files are inserted into `transfers.db` with `state: "Queued, Locally"`, superseding any earlier non-removed completed record for the same `(username, filename)` by setting `removed = true` on the older row ([`DownloadService.cs:478-499`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L478-L499)).
5. `DownloadService` schedules a background `Task.Run` per file and returns immediately without waiting for the remote peer to accept or reject the request ([`DownloadService.cs:535-657`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L535-L657)). A peer rejection (`TransferRejectedException`) happens asynchronously later and transitions the transfer row to `"Completed, Rejected"` with `exception` populated ([`SoulseekClient.cs:3308-3311,3481-3487`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L3308-L3311)).
6. The controller always returns `201 Created` with `new { Enqueued = enqueued, Failed = failed }` ([`TransfersController.cs:278`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L278)), even when `enqueued` is `[]` and every file was skipped in `failed`. Because `failed` is a `List<(string Filename, string Message)>` (`ValueTuple` with public fields, not properties) and `JsonSerializerOptions.IncludeFields` is `false`, each element in `"failed"` serializes as `{}` (by contrast, `POST /api/v0/transfers/downloads/batches` maps failures into `EnqueueDownloadBatchResponseFailure` records and distinguishes `201`, `207`, and `200`, [`TransfersController.cs:396-418`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L396-L418)).

Status codes returned by `POST /api/v0/transfers/downloads/{username}`:

- `201 Created` with JSON body `{"enqueued": [<Transfer>...], "failed": [{}...]}`.
- `400 Bad Request` with a JSON string body on invalid JSON, missing `filename`, an empty array, a null array element, or a path traversal segment.
- `401 Unauthorized` when `X-API-Key` is missing, unknown, or CIDR-blocked.
- `403 Forbidden` in relay agent mode only. The Swagger `[ProducesResponseType(typeof(string), 403)]` comment saying "The download was rejected" is stale; peer rejections never produce `403`.
- `429 Too Many Requests` with a JSON string body when `DownloadRequestLimiter` is saturated (2 concurrent enqueue calls).
- `500 Internal Server Error` with a JSON string body from `catch (Exception ex)` ([`TransfersController.cs:280-284`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L280-L284)). This covers slskd not logged in (`InvalidOperationException`), an offline or blacklisted peer (`UserOfflineException`), an unreachable peer (`ConnectionException` or `TimeoutException`), and duplicate `(filename, size)` entries in one request (`ArgumentException` at [`DownloadService.cs:323-326`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L323-L326)). This endpoint never returns `404` or `409`.

## Download listing and removal endpoints

### Listing downloads (`GET /api/v0/transfers/downloads?includeRemoved=<bool>`)

`TransfersController.GetDownloadsAsync` handles `GET /api/v0/transfers/downloads` ([`TransfersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L445-L469)).

- Query parameter `includeRemoved` defaults to `false`. When `false`, `DownloadService.List` returns only rows with `Removed == false` ([`DownloadService.cs:896-910`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L896-L910)).
- The endpoint reads `transfers.db` only and returns `200 OK` even when slskd is disconnected or logged out. It returns `[]` when no matching downloads exist.
- The controller groups transfers by `Username` into `UserResponse` ([`UserResponse.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/DTO/UserResponse.cs#L37-L41)), then by `Filename.DirectoryName()` into `DirectoryResponse` ([`DirectoryResponse.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/DTO/DirectoryResponse.cs#L37-L42), [`CommonExtensions.cs:178-213`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/CommonExtensions.cs#L178-L213)).

Outer container fields:

- **`UserResponse`.** Contains `username` (`string`) and `directories` (`array` of `DirectoryResponse`).
- **`DirectoryResponse`.** Contains `directory` (`string`, parent path without trailing separator), `fileCount` (`int`), and `files` (`array` of `slskd.Transfers.Transfer`).

`slskd.Transfers.Transfer` schema ([`Transfer.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Types/Transfer.cs#L44-L175)):

| JSON field | Type | Presence under `WhenWritingNull` | Notes |
|---|---|---|---|
| `batchId` | `string` (UUID) | Omitted when `null` | Always omitted for `POST /api/v0/transfers/downloads/{username}` |
| `id` | `string` (UUID) | Always present | Transfer ID required by `DELETE /api/v0/transfers/downloads/{username}/{id}` |
| `username` | `string` | Always present | Remote peer username |
| `direction` | `string` | Always present | `"Download"` (or `"Upload"` on upload routes) ([`TransferDirection.cs:29-40`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/TransferDirection.cs#L29-L40)) |
| `filename` | `string` | Always present | Exact remote path requested |
| `size` | `int64` | Always present | File size in bytes |
| `state` | `string` | Always present | `Soulseek.TransferStates` flags enum as string |
| `stateDescription` | Not serialized | Never present | Marked `[JsonIgnore]` ([`Transfer.cs:93-95`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Types/Transfer.cs#L93-L95)); exists only as a SQLite column |
| `requestedAt` | `string` (ISO 8601) | Always present | Stored as UTC, but `TransfersDbContext` omits `DateTimeKind.Utc` conversion ([`TransfersDbContext.cs:76-87`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/TransfersDbContext.cs#L76-L87)), so `GET` reads `DateTimeKind.Unspecified` (no trailing `"Z"`), whereas the in-memory object returned by `POST` has `"Z"` |
| `enqueuedAt` | `string` (ISO 8601) | Omitted when `null` | Set when entering `Queued | Remotely` ([`DownloadService.cs:1219-1222`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1219-L1222)); also lacks `DateTimeKind.Utc` conversion on `GET` |
| `startedAt` | `string` (ISO 8601 UTC with `Z`) | Omitted when `null` | Set when entering `InProgress`; `TransfersDbContext` applies `DateTimeKind.Utc` |
| `endedAt` | `string` (ISO 8601 UTC with `Z`) | Omitted when `null` | Guaranteed set in terminal states; `TransfersDbContext` applies `DateTimeKind.Utc` |
| `bytesTransferred` | `int64` | Always present | Cumulative bytes written to disk |
| `averageSpeed` | `double` (`f64`) | Always present | Exponential moving average in bytes per second |
| `placeInQueue` | `int` | Omitted when `null` | Set only after `GET .../position` is called |
| `exception` | `string` | Omitted when `null` | Failure or cancellation message when transfer did not succeed |
| `attempts` | `int` | Always present | `0` while queued locally before attempt 1; increments up to `retry.attempts` (default `3`, [`Options.cs:1010`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1010)) |
| `nextAttemptAt` | `string` (ISO 8601) | Omitted when `null` | Never assigned in 0.26.2; always omitted |
| `removed` | `bool` | Always present | `false` unless soft-deleted (`includeRemoved=true`) |
| `bytesRemaining` | `int64` | Always present | Computed `Size - BytesTransferred` |
| `elapsedTime` | `string` (`TimeSpan` `"c"` format) | Omitted when `startedAt` is `null` | Computed `(EndedAt ?? DateTime.UtcNow) - StartedAt.Value` |
| `percentComplete` | `double` (`f64`) | Always present | `0` when `Size == 0`, else `(BytesTransferred / (double)Size) * 100` |
| `remainingTime` | `string` (`TimeSpan` `"c"` format) | Omitted when `averageSpeed == 0` | Computed `TimeSpan.FromSeconds(BytesRemaining / AverageSpeed)` |

This endpoint returns `200 OK`, `401 Unauthorized`, or `403 Forbidden` (relay agent only).

### `Soulseek.TransferStates` flags enum and compound strings

Defined in [`TransferStates.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/TransferStates.cs#L35-L107) and grouped by slskd in [`TransferStateCategories.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Types/TransferStateCategories.cs#L45-L132):

| Member | Integer value | Role |
|---|---|---|
| `None` | `0` | Default before state assignment |
| `Requested` | `1` | Transfer request sent to peer, waiting for acknowledgement |
| `Queued` | `2` | Base queue flag, combined with `Locally` or `Remotely` |
| `Initializing` | `4` | Establishing peer transfer socket |
| `InProgress` | `8` | Streaming file bytes |
| `Completed` | `16` | Terminal base flag, combined with a disposition flag below |
| `Succeeded` | `32` | Terminal success disposition |
| `Cancelled` | `64` | Terminal failure from user or timeout cancellation |
| `TimedOut` | `128` | Terminal failure from connection or read timeout |
| `Errored` | `256` | Terminal failure from transfer or connection error |
| `Rejected` | `512` | Terminal failure from peer rejection (for example `"File not shared."` or `"Cancelled"`) |
| `Aborted` | `1024` | Terminal failure from size mismatch (`TransferSizeMismatchException`) or missing upload file |
| `Locally` | `2048` | Queue modifier for slskd's local queue or retry backoff |
| `Remotely` | `4096` | Queue modifier for the remote peer's upload queue |

Every compound state string emitted by slskd 0.26.2 for downloads ([`SoulseekClient.cs:3279-3527`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L3279-L3527), [`DownloadService.cs:487,1029,1069-1074,1433`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L487), [`TransferStateCategories.cs:54-131`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Types/TransferStateCategories.cs#L54-L131)):

| Exact wire `state` string | Bitmask | `TransferStateCategories` | SoulSync classification |
|---|---|---|---|
| `"None"` | `0` | None | `queued` (non-terminal) |
| `"Requested"` | `1` | `Queued` | `queued` (non-terminal) |
| `"Queued"` | `2` | `Queued` (defensive fallback) | `queued` (non-terminal) |
| `"Queued, Locally"` | `2050` (`2 | 2048`) | `Queued` | `queued` (non-terminal) |
| `"Queued, Remotely"` | `4098` (`2 | 4096`) | `Queued` | `queued` (non-terminal) |
| `"Initializing"` | `4` | `InProgress` | `active` (non-terminal) |
| `"InProgress"` | `8` | `InProgress` | `active` (non-terminal) |
| `"Completed, Succeeded"` | `48` (`16 | 32`) | `Successful`, `Completed` | `completed` (terminal) |
| `"Completed"` | `16` | `Completed` (defensive fallback) | `completed` (terminal) |
| `"Completed, Cancelled"` | `80` (`16 | 64`) | `Failed`, `Completed` | `failed` (terminal) |
| `"Completed, TimedOut"` | `144` (`16 | 128`) | `Failed`, `Completed` | `failed` (terminal) |
| `"Completed, Errored"` | `272` (`16 | 256`) | `Failed`, `Completed` | `failed` (terminal) |
| `"Completed, Rejected"` | `528` (`16 | 512`) | `Failed`, `Completed` | `failed` (terminal) |
| `"Completed, Aborted"` | `1040` (`16 | 1024`) | `Failed`, `Completed` | `failed` (terminal) |

**Internal retry flash in 0.26.2.** `DownloadService.DownloadAsync` retries failed transfers up to `retry.attempts` (default `3`, excluding `OperationCanceledException`, `TransferRejectedException`, `DuplicateTransferException`, and `TransferSizeMismatchException`, [`DownloadService.cs:1400-1404`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1400-L1404)). Lines 1229 to 1234 attempt to mask intermediate failure states as `Queued | Locally` while retries remain, but line 1236 calls `transfer = transfer.WithSoulseekTransfer(args.Transfer)` a second time and overwrites `transfer.State` back to the failed state before `onRetry` restores `Queued | Locally` at line 1433 ([`DownloadService.cs:1229-1236,1433`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1229-L1236)). A poll landing between failure and `onRetry` can observe a brief `"Completed, Errored"` or `"Completed, TimedOut"` state with `attempts < 3`.

### Cancelling and removing a download (`DELETE /api/v0/transfers/downloads/{username}/{id}?remove=<bool>`)

`TransfersController.CancelDownloadAsync` handles `DELETE /api/v0/transfers/downloads/{username}/{id}` ([`TransfersController.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L91-L122)).

- `{username}` carries `[FromRoute, UrlEncoded, Required]` and must be non-empty to match the route, though the controller does not pass `username` to `TryCancel` or `Remove`; both look up the transfer solely by `id`.
- `{id}` is parsed with `Guid.TryParse(id, out var guid)` ([`TransfersController.cs:102-105`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L102-L105)). Any non-GUID string returns `400 Bad Request` with an empty body.
- Query parameter `remove` defaults to `false`.
- Execution runs in two steps:
  1. `Transfers.Downloads.TryCancel(guid)` cancels and removes the transfer's `CancellationTokenSource` if one is registered. If no token is registered and the DB row is not yet `Completed`, it synchronously sets `State = Completed | Cancelled`, `EndedAt = DateTime.UtcNow`, and `Exception = new OperationCanceledException().Message`. If the row is already `Completed` or does not exist, `TryCancel` returns `false` without throwing ([`DownloadService.cs:1004-1037`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1004-L1037)).
  2. When `remove=true`, `Transfers.Downloads.Remove(guid)` executes a soft delete (`SET Removed = true`) filtered by `TransferStateCategories.Completed.Contains(t.State)` and returns `count > 0` without throwing ([`DownloadService.cs:966-997`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L966-L997)).
- **Cancel-then-remove race on active transfers.** When cancelling a live transfer whose token is in `CancellationTokens`, `TryCancel(guid)` triggers cancellation asynchronously and returns before `DownloadAsync` commits `Completed | Cancelled` to `transfers.db`. `Remove(guid)` immediately runs its `WHERE State IN (Completed...)` update and matches `0` rows, yet the controller returns `204 No Content`. Once the cancellation handler finishes, the row remains visible with `state: "Completed, Cancelled"` and `removed: false` until `DELETE ...?remove=true` is called again.

Status codes returned by `DELETE /api/v0/transfers/downloads/{username}/{id}`:

- `204 No Content` with an empty body when the operation succeeds, or when a valid GUID matches no transfer.
- `400 Bad Request` with an empty body when `id` is not a valid GUID.
- `401 Unauthorized` when `X-API-Key` is missing, unknown, or CIDR-blocked.
- `403 Forbidden` in relay agent mode only.
- `404 Not Found` is declared in `[ProducesResponseType(404)]` and `catch (NotFoundException)`, but neither `DownloadService.TryCancel` nor `DownloadService.Remove` throws `NotFoundException` in 0.26.2. Treating `404` as success in the Rust client remains safe.

## Discrepancies with SoulSync Python code and tests

| Area | SoulSync Python behavior | Actual slskd 0.26.2 source behavior | Impact on Phase 3 Rust (`#80`, `#83`) |
|---|---|---|---|
| Search completion check | [`slskd_gateway.py:245`](../../shared/soulsync_core/slskd_gateway.py#L245) stops polling as soon as `isComplete is True` or `"completed"` is in `state` | `SearchService` writes `Completed` state in `stateChanged` BEFORE writing `endedAt` and `ResponsesJson` ([`SearchService.cs:278-285,358-361`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/SearchService.cs#L278-L285)) | Poll until `is_complete && ended_at.is_some()` (up to deadline) before calling `/responses`. |
| Partial results on search timeout | [`slskd_gateway.py:249-264`](../../shared/soulsync_core/slskd_gateway.py#L249-L264) calls `GET /responses` after safety timeout while `InProgress`, expecting partial results | `GET /responses` reads `search.db` and returns `[]` until the search finalizes ([`SearchService.cs:274,359-361`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/SearchService.cs#L274)) | On safety deadline, call `PUT /api/v0/searches/{id}`, poll briefly for `endedAt`, then fetch `/responses`. |
| Deleting an active search | [`slskd_gateway.py:267`](../../shared/soulsync_core/slskd_gateway.py#L267) calls only `DELETE /api/v0/searches/{id}` on stop or timeout | `Delete` removes the DB row without calling `TryCancel`, leaving the search holding a `SearchSemaphore` slot ([`SearchesController.cs:242-258`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L242-L258)) | On early cancellation or timeout, call `PUT /api/v0/searches/{id}` before `DELETE /api/v0/searches/{id}`. |
| Status code when logged out | [`slskd_gateway.py:32,142`](../../shared/soulsync_core/slskd_gateway.py#L32) treats `409` and `5xx` as unavailable; [`api_downloads.py:93-95`](../../dashboard/routes/api_downloads.py#L93-L95) treats `200` on `GET /transfers/downloads` as `slskd_connected = True` | Only `POST /searches` returns `409`. `GET /browse` and `POST /transfers/downloads/{user}` return `500` (same code as peer failure). `GET /transfers/downloads` returns `200` even when logged out. | Keep `ensure_ready()` via `GET /api/v0/server`, map `409` and `5xx` to `SlskdError::Unavailable`, and do not treat `GET /transfers/downloads` returning `200` as proof of Soulseek login. |
| Concurrent `POST` throttling | [`slskd_gateway.py:142-149`](../../shared/soulsync_core/slskd_gateway.py#L142-L149) raises generic `HTTPError` on `429` | `POST /searches` (`SemaphoreSlim(1, 1)`) and `POST /transfers/downloads/{user}` (`SemaphoreSlim(2, 2)`) return `429 Too Many Requests` on concurrent calls | Be aware `429` is possible if manual search and a future background loop overlap; serialize or retry with short backoff. |
| Enqueue response body and already-queued files | [`slskd_gateway.py:351-362`](../../shared/soulsync_core/slskd_gateway.py#L351-L362) ignores the `201` body; [`api_search.py:82,217`](../../dashboard/routes/api_search.py#L82) assumes `201` means queued | Returns `201 Created` with `{"enqueued": [...], "failed": [{}...]}` even when every file was skipped as already in progress; `failed` tuples serialize as `{}` | Deserialize `201` body tolerantly (for example ignore `{}` entries in `failed`) or ignore body like `slskd_gateway.py`; never expect failure messages inside `failed` on the legacy endpoint. |
| Transfer `stateDescription` | [`api_downloads.py:48`](../../dashboard/routes/api_downloads.py#L48) falls back to `f.get("stateDescription")` | `Transfer.StateDescription` has `[JsonIgnore]` and never appears in HTTP JSON ([`Transfer.cs:94`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Types/Transfer.cs#L94)) | Parse `state` only; do not rely on `stateDescription`. |
| Transfer timestamp timezone | [`api_downloads.py:71-72`](../../dashboard/routes/api_downloads.py#L71-L72) slices first 19 chars | `requestedAt` and `enqueuedAt` lack `"Z"` on `GET /transfers/downloads`, while `startedAt` and `endedAt` have `"Z"` ([`TransfersDbContext.cs:76-87`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/TransfersDbContext.cs#L76-L87)) | Keep transfer timestamps as `String` (or parse optional timezone) in `HttpSlskd` structs. |
| Removing active downloads and 404 on delete | [`slskd_gateway.py:371-377`](../../shared/soulsync_core/slskd_gateway.py#L371-L377) passes `allow_404=True`; [`test_core_slskd_gateway.py:321`](../../tests/test_core_slskd_gateway.py#L321) uses `"tx-99"` | Unknown valid GUID returns `204` (`NotFoundException` is unreachable). Non-GUID ID returns `400`. `DELETE ...?remove=true` on a live download may leave it unremoved after cancellation completes. | Use real UUIDs in fixtures and tests; tolerate both `204` and `404`; when cancelling and removing an active download (including live-window cleanup), poll or call `DELETE ...?remove=true` again once terminal. |
| Test fixture search IDs and states | [`test_core_slskd_gateway.py:173,397`](../../tests/test_core_slskd_gateway.py#L173) uses `"search-abc"` and `{"state": "ResponseLimitReached", "isComplete": True}` | Real search IDs are GUIDs (non-GUID returns `404`), and `isComplete` is `true` only when `Completed` is set (`"Completed, ResponseLimitReached"`) | Use valid UUIDs and exact compound enum strings in `#80` fixtures. |

Python behaviors confirmed by the 0.26.2 source:

- Sending `searchTimeout` in milliseconds (`int(timeout_s * 1000)`) in [`slskd_gateway.py:199`](../../shared/soulsync_core/slskd_gateway.py#L199) matches `SearchInternal.cs:58`.
- Percent-encoding `{username}` with `safe=""` (spaces as `%20`, `#` as `%23`, `/` as `%2F`) in [`slskd_gateway.py:302,358,373`](../../shared/soulsync_core/slskd_gateway.py#L302) matches `UrlEncodingModelBinder`.
- Joining browse `directory.name` and `file.filename` via `join_slskd_path` ([`slskd_gateway.py:68-85,307-312`](../../shared/soulsync_core/slskd_gateway.py#L68-L85)) and falling back to filename suffix when `extension` is `""` ([`quality.py:39-57`](../../shared/soulsync_core/quality.py#L39-L57)) matches `Soulseek.NET`'s `ReadDirectory` and `ReadFile`.
- Classifying transfer states by checking failure keywords before `"completed"` ([`slskd_gateway.py:19-65`](../../shared/soulsync_core/slskd_gateway.py#L19-L65)) accurately classifies every single and compound `TransferStates` value slskd 0.26.2 emits. (The extra keywords `"timed out"`, `"canceled"`, and `"failed"` never appear in 0.26.2 output, and keeping them is harmless.)
- Checking `is_ready()` after a browse `500` in [`album_search.py:351-357`](../../automator/album_search.py#L351-L357) accurately distinguishes a single failing peer from a logged-out slskd.
- Requiring positive file `size` before enqueue in [`api_search.py:70-75,207-209`](../../dashboard/routes/api_search.py#L70-L75) avoids `TransferSizeMismatchException` (`"Completed, Aborted"`) caused by `QueueDownloadRequest.Size` defaulting to `0`.

## Derived sample JSON payloads for recorded-response tests

Every sample payload below is **derived from slskd 0.26.2 and Soulseek.NET 10.0.2 source code, not captured from a live server**. Ticket `#80` can use these payloads directly in its loopback HTTP mock server tests.

### `GET /api/v0/server` (`200 OK`, logged in)

Derived from [`Core/State.cs:91-103`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/State.cs#L91-L103), not captured from a live server:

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

### `GET /api/v0/server` (`200 OK`, disconnected)

Derived from [`Core/State.cs:91-103`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/State.cs#L91-L103) and [`Application.cs:1156-1171`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L1156-L1171), not captured from a live server (`address` and `ipEndPoint` omitted when `null`):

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

### `POST /api/v0/searches` (`200 OK`, newly started)

Derived from [`Search/Types/Search.cs:43-74`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/Types/Search.cs#L43-L74) and [`SearchService.cs:248-384`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/SearchService.cs#L248-L384), not captured from a live server (`endedAt` omitted when `null`):

```json
{
  "fileCount": 0,
  "id": "b7c4f210-6e8a-4d3a-9c52-8e4b7a21c301",
  "isComplete": false,
  "lockedFileCount": 0,
  "responseCount": 0,
  "responses": [],
  "searchText": "Radiohead Creep",
  "startedAt": "2026-12-07T01:00:00.1234567Z",
  "state": "Queued",
  "token": 42
}
```

When slskd is not logged in, `POST /api/v0/searches` returns `409 Conflict` with a JSON string body derived from [`SearchesController.cs:115-119`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L115-L119) and [`SoulseekClient.cs:2275-2278`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L2275-L2278):

```json
"The server connection must be connected and logged in to perform a search (currently: Disconnected)"
```

### `GET /api/v0/searches/{id}?includeResponses=false` (`200 OK`, in progress and completed)

Derived from [`Search/Types/Search.cs:43-74`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/Types/Search.cs#L43-L74) and [`Search/Extensions.cs:119-133`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/Extensions.cs#L119-L133), not captured from a live server.

While in progress (`endedAt` omitted):

```json
{
  "fileCount": 3,
  "id": "b7c4f210-6e8a-4d3a-9c52-8e4b7a21c301",
  "isComplete": false,
  "lockedFileCount": 1,
  "responseCount": 1,
  "responses": [],
  "searchText": "Radiohead Creep",
  "startedAt": "2026-12-07T01:00:00.1234567Z",
  "state": "InProgress",
  "token": 42
}
```

Once finalized (`isComplete: true` and `endedAt` present):

```json
{
  "endedAt": "2026-12-07T01:00:15.6543210Z",
  "fileCount": 3,
  "id": "b7c4f210-6e8a-4d3a-9c52-8e4b7a21c301",
  "isComplete": true,
  "lockedFileCount": 1,
  "responseCount": 1,
  "responses": [],
  "searchText": "Radiohead Creep",
  "startedAt": "2026-12-07T01:00:00.1234567Z",
  "state": "Completed, TimedOut",
  "token": 42
}
```

### `GET /api/v0/searches/{id}/responses` (`200 OK`)

Derived from [`Search/Types/Response.cs:38-65`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/Types/Response.cs#L38-L65) and [`Search/Types/File.cs:37-65`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/Types/File.cs#L37-L65), not captured from a live server:

```json
[
  {
    "fileCount": 2,
    "files": [
      {
        "bitDepth": 16,
        "code": 1,
        "extension": "",
        "filename": "@@peer1\\Music\\Radiohead\\Pablo Honey\\02 - Creep.flac",
        "length": 238,
        "sampleRate": 44100,
        "size": 28412345,
        "isLocked": false
      },
      {
        "bitRate": 320,
        "code": 1,
        "extension": "mp3",
        "filename": "@@peer1\\Music\\Radiohead\\Pablo Honey\\02 - Creep.mp3",
        "isVariableBitRate": false,
        "length": 238,
        "size": 9543210,
        "isLocked": false
      }
    ],
    "hasFreeUploadSlot": true,
    "lockedFileCount": 1,
    "lockedFiles": [
      {
        "code": 1,
        "extension": "flac",
        "filename": "@@peer1\\Private\\Radiohead - Creep (Live).flac",
        "size": 31200000,
        "isLocked": false
      }
    ],
    "queueLength": 0,
    "token": 42,
    "uploadSpeed": 1250000,
    "username": "peer one"
  }
]
```

### `DELETE /api/v0/searches/{id}` (`204 No Content`)

Derived from [`SearchesController.cs:238-258`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Search/API/Controllers/SearchesController.cs#L238-L258), not captured from a live server. The response uses status `204 No Content` with an empty body (or `404 Not Found` with an empty body when the search does not exist).

### `GET /api/v0/users/{username}/browse` (`200 OK`)

Derived from [`Soulseek.NET/src/BrowseResponse.cs:35-79`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/BrowseResponse.cs#L35-L79), [`Directory.cs:32-61`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/Directory.cs#L32-L61), and [`File.cs:32-132`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/File.cs#L32-L132), not captured from a live server:

```json
{
  "directories": [
    {
      "name": "@@peer1\\Music\\Radiohead - OK Computer",
      "fileCount": 2,
      "files": [
        {
          "attributeCount": 3,
          "attributes": [
            { "type": "Length", "value": 284 },
            { "type": "SampleRate", "value": 44100 },
            { "type": "BitDepth", "value": 16 }
          ],
          "bitDepth": 16,
          "code": 1,
          "extension": "",
          "filename": "01 - Airbag.flac",
          "length": 284,
          "sampleRate": 44100,
          "size": 31457280
        },
        {
          "attributeCount": 2,
          "attributes": [
            { "type": "BitRate", "value": 320 },
            { "type": "Length", "value": 383 }
          ],
          "bitRate": 320,
          "code": 1,
          "extension": "mp3",
          "filename": "@@peer1\\Music\\Radiohead - OK Computer\\02 - Paranoid Android.mp3",
          "length": 383,
          "size": 15320000
        }
      ]
    }
  ],
  "directoryCount": 1,
  "lockedDirectories": [],
  "lockedDirectoryCount": 0
}
```

### `POST /api/v0/transfers/downloads/{username}` (`201 Created`)

Derived from [`TransfersController.cs:276-278`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L276-L278), [`DownloadService.cs:478-488`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L478-L488), and [`Transfer.cs:44-175`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Types/Transfer.cs#L44-L175), not captured from a live server.

All requested files queued locally (`failed` empty):

```json
{
  "enqueued": [
    {
      "id": "e1a2b3c4-5d6e-4f70-8a9b-0c1d2e3f4a5b",
      "username": "peer one",
      "direction": "Download",
      "filename": "@@peer1\\Music\\Radiohead\\Pablo Honey\\02 - Creep.flac",
      "size": 28412345,
      "state": "Queued, Locally",
      "requestedAt": "2026-12-07T01:01:00.0000000Z",
      "bytesTransferred": 0,
      "averageSpeed": 0,
      "attempts": 0,
      "removed": false,
      "bytesRemaining": 28412345,
      "percentComplete": 0
    }
  ],
  "failed": []
}
```

Already-queued file skipped (still `201 Created`, with `ValueTuple` serialized as `{}` under `IncludeFields = false`):

```json
{
  "enqueued": [],
  "failed": [
    {}
  ]
}
```

### `GET /api/v0/transfers/downloads?includeRemoved=false` (`200 OK`)

Derived from [`TransfersController.cs:448-468`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L448-L468), [`UserResponse.cs:37-41`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/DTO/UserResponse.cs#L37-L41), [`DirectoryResponse.cs:37-42`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/DTO/DirectoryResponse.cs#L37-L42), [`Transfer.cs:44-175`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Types/Transfer.cs#L44-L175), and [`TransfersDbContext.cs:76-87`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/TransfersDbContext.cs#L76-L87), not captured from a live server (`requestedAt` and `enqueuedAt` shown without `"Z"` as read from SQLite):

```json
[
  {
    "username": "peer one",
    "directories": [
      {
        "directory": "@@peer1\\Music\\Radiohead\\Pablo Honey",
        "fileCount": 5,
        "files": [
          {
            "id": "e1a2b3c4-5d6e-4f70-8a9b-0c1d2e3f4a5b",
            "username": "peer one",
            "direction": "Download",
            "filename": "@@peer1\\Music\\Radiohead\\Pablo Honey\\02 - Creep.flac",
            "size": 28412345,
            "state": "InProgress",
            "requestedAt": "2026-12-07T01:01:00.0000000",
            "enqueuedAt": "2026-12-07T01:01:01.2000000",
            "startedAt": "2026-12-07T01:01:03.5000000Z",
            "bytesTransferred": 14206172,
            "averageSpeed": 1420617.2,
            "attempts": 1,
            "removed": false,
            "bytesRemaining": 14206173,
            "elapsedTime": "00:00:10.0000000",
            "percentComplete": 49.99999824019982,
            "remainingTime": "00:00:10.0000007"
          },
          {
            "id": "00000000-1111-4222-8333-444444444444",
            "username": "peer one",
            "direction": "Download",
            "filename": "@@peer1\\Music\\Radiohead\\Pablo Honey\\05 - Thinking About You.flac",
            "size": 18000000,
            "state": "Queued, Remotely",
            "requestedAt": "2026-12-07T01:01:05.0000000",
            "enqueuedAt": "2026-12-07T01:01:06.0000000",
            "bytesTransferred": 0,
            "averageSpeed": 0,
            "attempts": 1,
            "removed": false,
            "bytesRemaining": 18000000,
            "percentComplete": 0
          },
          {
            "id": "11111111-2222-4333-8444-555555555555",
            "username": "peer one",
            "direction": "Download",
            "filename": "@@peer1\\Music\\Radiohead\\Pablo Honey\\01 - You.flac",
            "size": 22000000,
            "state": "Completed, Succeeded",
            "requestedAt": "2026-12-07T01:00:10.0000000",
            "enqueuedAt": "2026-12-07T01:00:11.0000000",
            "startedAt": "2026-12-07T01:00:12.0000000Z",
            "endedAt": "2026-12-07T01:00:32.0000000Z",
            "bytesTransferred": 22000000,
            "averageSpeed": 1100000,
            "attempts": 1,
            "removed": false,
            "bytesRemaining": 0,
            "elapsedTime": "00:00:20",
            "percentComplete": 100,
            "remainingTime": "00:00:00"
          },
          {
            "id": "22222222-3333-4444-8555-666666666666",
            "username": "peer one",
            "direction": "Download",
            "filename": "@@peer1\\Music\\Radiohead\\Pablo Honey\\03 - How Do You.flac",
            "size": 19500000,
            "state": "Completed, TimedOut",
            "requestedAt": "2026-12-07T00:55:00.0000000",
            "enqueuedAt": "2026-12-07T00:55:01.0000000",
            "endedAt": "2026-12-07T00:58:01.0000000Z",
            "bytesTransferred": 0,
            "averageSpeed": 0,
            "exception": "The operation timed out.",
            "attempts": 3,
            "removed": false,
            "bytesRemaining": 19500000,
            "percentComplete": 0
          },
          {
            "id": "33333333-4444-4555-8666-777777777777",
            "username": "peer one",
            "direction": "Download",
            "filename": "@@peer1\\Music\\Radiohead\\Pablo Honey\\04 - Stop Whispering.flac",
            "size": 31000000,
            "state": "Completed, Rejected",
            "requestedAt": "2026-12-07T00:56:00.0000000",
            "endedAt": "2026-12-07T00:56:02.0000000Z",
            "bytesTransferred": 0,
            "averageSpeed": 0,
            "exception": "Transfer rejected: File not shared.",
            "attempts": 1,
            "removed": false,
            "bytesRemaining": 31000000,
            "percentComplete": 0
          }
        ]
      }
    ]
  }
]
```

### `DELETE /api/v0/transfers/downloads/{username}/{id}?remove=true` (`204 No Content`)

Derived from [`TransfersController.cs:91-122`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L91-L122), not captured from a live server. The response uses status `204 No Content` with an empty body (or `400 Bad Request` with an empty body when `{id}` is not a valid GUID).

## Phase 5 findings for transfers, restarts, limits, and pacing (2026-12-07)

This section was researched on 2026-12-07 for ticket #102, part of spec #101 and Phase 5 of `docs/plans/self-contained-app.md`. Primary sources inspected are the `slskd` repository at tag `0.26.2` and commit `e472ecd706050332c8615dc3b908c92afaed592c`, `Soulseek.NET` at tag `10.0.2` and commit `94fba7d4056796af067e6d7b2a8628099723cd26`, and the sync stack and Rust sync engine source in this repository. No slskd server was started, no live window was opened, no Soulseek login occurred, and no secret or database file was read.

Key verdicts for Phase 5 implementers (#104, #106, #110, #111, #112, #117):

- **The sync stack runs one search at a time, with `2` seconds after a query that found no match.** `automator/main.py` sleeps `SEARCH_DELAY_S = 2` seconds after each track or upgrade query that produced no match and `0` seconds after a match. The album loop sleeps `2` seconds after an album it enqueued and `0` seconds after an album search that found nothing. Alternative-peer searches in `automator/poller.py` sleep `2` seconds after each non-matching query. Every search waits `2` seconds before its first poll, so two search starts are never less than about `2` seconds apart. See "Search pacing in the sync stack" for every number with its line.
- **slskd caps concurrency, not frequency.** slskd 0.26.2 runs at most `2` searches at once and refuses an overlapping `POST /api/v0/searches` with `429` (both already in the Phase 3 section above). Neither slskd nor `Soulseek.NET` 10.0.2 has a cooldown or a per-minute limit on outgoing searches, and no server message tells the client that the server is throttling it. The Phase 3 `ManualSearchService` holds `start_gate` only across `POST /api/v0/searches`, with no gap between starts.
- **The source cannot explain the live-window drop from `250` responses to `3`, `5` and `1`.** The same query, `Radiohead Karma Police`, returned `250`, then `5`, then `1` responses with identical search options. That rules out query popularity and slskd's response filters. The Soulseek server is closed source, so a server-side limit stays unconfirmed. See "Live-window search observation" for what #117 must measure.
- **Internal download retries flash `"Completed, Errored"` and `"Completed, TimedOut"` into `transfers.db`.** `DownloadService` attempts to mask retryable failures at `attempts < 3`, then immediately overwrites `transfer.State` back to the terminal failure state on the next line before `Retry.Do` flips it back to `"Queued, Locally"` with `attempts` incremented. Pollers must treat `"Completed, Errored"` and `"Completed, TimedOut"` with `attempts < 3` as potentially still retrying. `"Completed, Rejected"`, `"Completed, Aborted"`, and `"Completed, Cancelled"` are never retried, whichever attempt produced them.
- **A cancel during slskd's retry wait ends as `"Completed, Errored"`, not `"Completed, Cancelled"`.** `Retry.Do` wraps the cancellation in an `AggregateException`, and `TryFail` maps that type to `Errored`. `Transfers` (#110) must record its own cancellations instead of reading them back from `state`.
- **`Completed, Succeeded` is persisted before `Files.MoveFile` moves the file out of `incomplete/`.** A poll can see `"Completed, Succeeded"` while the file is not yet visible in `directories.downloads`. `Transfers` (#110) must not mark a download missing or failed on the first poll after `"Completed, Succeeded"` if the file has not appeared on disk yet.
- **Cancel and remove never delete files in `incomplete/` or `downloads/`.** `DELETE /api/v0/transfers/downloads/{username}/{id}?remove=true` cancels the token and soft-deletes the SQLite row only. Partial files stay in `incomplete/` until resumed by a later download from the same peer or cleaned by SoulSync, because `retention.files.incomplete` defaults to `null`.
- **slskd restarts mint a new `id` GUID and briefly show `"Application shut down"`.** On boot, slskd marks every unfinished download `"Completed, Errored"` with `exception: "Application shut down"`. On the first Soulseek login after boot, it re-enqueues them with fresh GUIDs and sets `removed: true` on the old rows, but only for peers it can reach at that moment. A failed re-enqueue is logged and never retried. Pollers must match transfers by `(username, filename)` rather than caching `TransferId` across restarts, and must not treat `"Application shut down"` as a peer failure before login finishes. See "Restart survival".
- **slskd 0.26.2 has no transfer push stream.** `GET /api/v0/transfers/downloads?includeRemoved=false` is a single local SQLite query with zero Soulseek network traffic and is the cheapest safe poll call. Never poll `GET /api/v0/transfers/downloads/{username}/{id}/position`, because it sends a live `PlaceInQueueRequest` to the peer and returns `500` when the peer is offline.

### Transfer states and lifecycle ordering

#### Wire flags and categories

`Soulseek.TransferStates` is a `[Flags]` enum serialized by `JsonStringEnumConverter` with PascalCase names joined by `", "` in ascending bit order ([`TransferStates.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/TransferStates.cs#L35-L107), [`Program.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L996)).

| Bit value | Flag name | Category in `TransferStateCategories` | Emitted wire string for downloads |
|---|---|---|---|
| `0` | `None` | None | Never emitted after enqueue |
| `1` | `Requested` | `Queued` | `"Requested"` |
| `2` | `Queued` | `Queued` | Combined with `Locally` or `Remotely`; bare `"Queued"` is fallback only |
| `4` | `Initializing` | `InProgress` | `"Initializing"` |
| `8` | `InProgress` | `InProgress` | `"InProgress"` |
| `16` | `Completed` | `Completed` | Combined with one disposition flag below |
| `32` | `Succeeded` | `Successful` / `Completed` | `"Completed, Succeeded"` (`48`) |
| `64` | `Cancelled` | `Failed` / `Completed` | `"Completed, Cancelled"` (`80`) |
| `128` | `TimedOut` | `Failed` / `Completed` | `"Completed, TimedOut"` (`144`) |
| `256` | `Errored` | `Failed` / `Completed` | `"Completed, Errored"` (`272`) |
| `512` | `Rejected` | `Failed` / `Completed` | `"Completed, Rejected"` (`528`) |
| `1024` | `Aborted` | `Failed` / `Completed` | `"Completed, Aborted"` (`1040`) |
| `2048` | `Locally` | `Queued` | `"Queued, Locally"` (`2050`) |
| `4096` | `Remotely` | `Queued` | `"Queued, Remotely"` (`4098`) |

`TransferStateCategories` defines five membership sets used by slskd queries and pruning ([`TransferStateCategories.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Types/TransferStateCategories.cs#L54-L131)):

```csharp
public static readonly HashSet<TransferStates> Successful = [
    TransferStates.Completed | TransferStates.Succeeded // 16 | 32 = 48
];
public static readonly HashSet<TransferStates> Failed = [
    TransferStates.Completed | TransferStates.Cancelled, // 16 | 64 = 80
    TransferStates.Completed | TransferStates.TimedOut,  // 16 | 128 = 144
    TransferStates.Completed | TransferStates.Errored,   // 16 | 256 = 272
    TransferStates.Completed | TransferStates.Rejected,  // 16 | 512 = 528
    TransferStates.Completed | TransferStates.Aborted,   // 16 | 1024 = 1040
];
public static readonly HashSet<TransferStates> Completed = [
    TransferStates.Completed, // 16, in case of some sort of a malfunction or regression
    .. Successful,
    .. Failed
];
public static readonly HashSet<TransferStates> Queued = [
    TransferStates.Requested, // optimistically assume that we will be allowed to enqueue
    TransferStates.Queued, // 2, in case of some sort of a malfunction or regression
    TransferStates.Queued | TransferStates.Locally, // 2 | 2048 = 2050
    TransferStates.Queued | TransferStates.Remotely, // 2 | 4096 = 4098
];
public static readonly HashSet<TransferStates> InProgress = [
    TransferStates.Initializing, // 4
    TransferStates.InProgress, // 8
];
```

#### Exact lifecycle order and transition edges

Every download moves through `DownloadService.EnqueueAsync` and `SoulseekClient.DownloadToStreamAsync` along these exact edges ([`DownloadService.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L417-L622), [`DownloadService.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1355-L1492), [`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L3255-L3537)):

1. **Database insert (`"Queued, Locally"`, `attempts: 0`).** `EnqueueAsync` writes the row to `transfers.db` with `RequestedAt = DateTime.UtcNow` and `State = TransferStates.Queued | TransferStates.Locally` before returning `201 Created` ([`DownloadService.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L478-L523)).
2. **Per-batch enqueue semaphore and attempt 1 (`"Queued, Locally"`, `attempts: 1`).** Each file's background task waits on a per-batch `enqueueSemaphore` with capacity `fileList.Count` when `fileList.Count <= 30`, or `5` when `fileList.Count > 30` ([`DownloadService.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L417-L425)). Once acquired, `DownloadAsync` sets `transfer.Attempts = 1` and invokes `Client.DownloadAsync` inside `Retry.Do` ([`DownloadService.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1356-L1399)).
3. **Global download slot and peer message connection (`"Queued, Locally"` to `"Requested"`).** `DownloadToStreamAsync` sets `Queued | Locally`, waits on `GlobalDownloadSemaphore` (bounded by `transfers.download.slots`, default `int.MaxValue`), resolves the peer's IP endpoint via the Soulseek server, opens or reuses a peer message connection, sends `TransferRequest(Download)`, and sets `Requested` ([`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L3255-L3281)). It then awaits `TransferResponse` for `PeerConnectionOptions.InactivityTimeout`, which defaults to `15000` ms ([`Options.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1903)).
4. **Three branches after `TransferResponse` ACK** ([`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L3284-L3364)):

```csharp
if (transferRequestAcknowledgement.IsAllowed)
{
    if (download.Size.HasValue && download.Size.Value != transferRequestAcknowledgement.FileSize)
    {
        throw new TransferSizeMismatchException(...);
    }

    UpdateState(TransferStates.Queued | TransferStates.Remotely);
    download.Size ??= transferRequestAcknowledgement.FileSize;
    UpdateState(TransferStates.Initializing);
    download.Connection = await PeerConnectionManager
        .GetTransferConnectionAsync(username, endpoint, transferRequestAcknowledgement.Token, cancellationToken)
        .ConfigureAwait(false);
}
else if (!string.Equals(transferRequestAcknowledgement.Message.TrimEnd('.'), "Queued", StringComparison.OrdinalIgnoreCase))
{
    throw new TransferRejectedException($"Transfer rejected: {transferRequestAcknowledgement.Message}");
}
else
{
    UpdateState(TransferStates.Queued | TransferStates.Remotely);
    var transferStartRequest = await transferStartRequested.ConfigureAwait(false);
    ...
    UpdateState(TransferStates.Initializing);
}
```

- **Branch A, immediate slot (`IsAllowed == true`).** If the remote file size differs from the enqueued size, `TransferSizeMismatchException` ends the transfer as `"Completed, Aborted"`. Otherwise `SoulseekClient` emits a synthetic `"Queued, Remotely"` transition (setting `enqueuedAt` in `DownloadService.cs:1219-1222`), immediately transitions to `"Initializing"`, and opens an outbound transfer socket.
- **Branch B, peer denial (`IsAllowed == false` and message is not `"Queued"` or `"Queued."`).** `TransferRejectedException` ends the transfer as `"Completed, Rejected"`.
- **Branch C, remote queue (`Message` is `"Queued"` or `"Queued."`).** `SoulseekClient` sets `"Queued, Remotely"` (which sets `enqueuedAt` and releases the batch `enqueueSemaphore`) and waits on `Waiter.WaitIndefinitely` for the peer's inbound `TransferRequest` ([`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L3273-L3318)). While waiting, an unsolicited peer `UploadDenied` rejects the wait with `TransferRejectedException` (`"Completed, Rejected"`) and `UploadFailed` fails it with `TransferReportedFailedException` (`"Completed, Errored"`, retried up to `retry.attempts`) ([`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L162-L214), [`PeerMessageHandler.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/Messaging/Handlers/PeerMessageHandler.cs#L311-L336)). When the peer is ready, `SoulseekClient` re-checks `FileSize`, transitions to `"Initializing"`, sends `TransferResponse`, and waits for the peer's transfer socket with an outbound Nicotine+ fallback ([`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L3321-L3363)).
5. **Hard 3-minute enqueue ACK timer.** If a download does not reach `"Queued, Remotely"` or any `Completed` state within `3` minutes of acquiring `enqueueSemaphore`, `DownloadService` cancels its `CancellationTokenSource` ([`DownloadService.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L424), [`DownloadService.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L548-L559)). The timer callback first fails the enqueue wait with a `TimeoutException` and then calls `cts.Cancel()` ([`DownloadService.cs:549-559`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L549-L559)). The enqueue task's `catch` calls `TryFail` with that `TimeoutException`, which can write `"Completed, TimedOut"` with `exception: "Download failed to enqueue remotely after hard time limit of 180 secs"` ([`DownloadService.cs:624-631`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L624-L631)). The cancelled download then reaches `"Completed, Cancelled"` in `Soulseek.NET`, and `stateChanged` saves that state without checking the row ([`DownloadService.cs:1236`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1236), [`DownloadService.cs:1258`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1258)). The row usually ends as `"Completed, Cancelled"`, and a poll can see `"Completed, TimedOut"` first. Which write lands last is a race between two thread-pool tasks. The source does not fix the order.
6. **Streaming (`"Initializing"` to `"InProgress"`).** `SoulseekClient` opens the local file in `directories.incomplete`, writes the 8-byte little-endian `StartOffset`, transitions to `"InProgress"`, and reads `Size - StartOffset` bytes ([`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L3399-L3446)). `DownloadService` persists progress updates through a 250 ms `RateLimiter` and skips DB writes if `updateSyncRoot.Wait(0)` is contended ([`DownloadService.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1198), [`DownloadService.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1265-L1285)).
7. **Terminal transitions** ([`SoulseekClient.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L3472-L3537)):
   - Full byte read completes: `"Completed, Succeeded"`.
   - `TransferRejectedException`: `"Completed, Rejected"`.
   - `TransferSizeMismatchException`: `"Completed, Aborted"`.
   - `OperationCanceledException`: `"Completed, Cancelled"`.
   - `TimeoutException` (peer ACK `15` s, transfer inactivity `60` s, server message `5` s, or connect `10` s): `"Completed, TimedOut"`.
   - Any other exception (`ConnectionException`, `UserOfflineException`, `TransferReportedFailedException`, `InvalidOperationException`, I/O error): `"Completed, Errored"`.

### Stalled, queued-remotely, rejected, and failed shapes

#### Field naming and timestamp correction

The JSON object returned inside `GET /api/v0/transfers/downloads` is `slskd.Transfers.Transfer`, not `Soulseek.Transfer` ([`Transfer.cs`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Types/Transfer.cs#L44-L175)). Its timestamp fields are `startedAt` and `endedAt`, mapped from `Soulseek.Transfer.StartTime` and `EndTime` in [`Extensions.cs:50-51`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Extensions.cs#L50-L51). `startTime` and `endTime` never appear on the HTTP wire.

One Phase 3 sample detail needs refinement. In [`TransferInternal.cs:182-196`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/TransferInternal.cs#L182-L196), entering any `Completed` state sets `StartTime` when `StartTime` is still null:

```csharp
if (value.HasFlag(TransferStates.InProgress) && !StartTime.HasValue)
{
    StartTime = time;
}
else if (value.HasFlag(TransferStates.Completed) && !EndTime.HasValue)
{
    EndTime = time;

    // in case the transfer never transitioned into InProgress, set StartTime too
    StartTime ??= time;
}
```

As a result, every failure driven by `SoulseekClient.DownloadAsync` (`Rejected`, `Aborted`, `TimedOut`, `Errored`, and in-flight `Cancelled`) emits both `startedAt` and `endedAt` equal to the failure timestamp, plus `elapsedTime: "00:00:00"`, even when zero bytes moved (the Phase 3 sample JSON at lines 738 to 771 omitted `startedAt` and `elapsedTime` on `TimedOut` and `Rejected`). Only failures written directly by `DownloadService.TryFail`, `TryCancel` without a token, or startup shutdown cleanup before any `Soulseek.Transfer` transition leave `startedAt` and `elapsedTime` omitted.

#### Exact JSON field presence by state

`DefaultIgnoreCondition.WhenWritingNull` omits null properties ([`Program.cs:997`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L997)). Computed properties live on `Transfer.cs:167-174`: `bytesRemaining = size - bytesTransferred`, `percentComplete = size == 0 ? 0 : (bytesTransferred / (double)size) * 100`, `elapsedTime = startedAt == null ? null : (endedAt ?? UtcNow) - startedAt`, and `remainingTime = averageSpeed == 0 ? null : TimeSpan.FromSeconds(bytesRemaining / averageSpeed)`.

| State | `enqueuedAt` | `startedAt` | `endedAt` | `bytesTransferred` / `percentComplete` | `averageSpeed` / `remainingTime` | `elapsedTime` | `exception` | `attempts` |
|---|---|---|---|---|---|---|---|---|
| `"Queued, Locally"` (initial) | Omitted | Omitted | Omitted | `0` / `0` | `0` / omitted | Omitted | Omitted | `0` then `1` |
| `"Queued, Locally"` (retry backoff) | Set if prior attempt reached remote queue | Stale from failed attempt | Stale from failed attempt | Stale from failed attempt | Stale from failed attempt | Stale from failed attempt | Stale from failed attempt | `2` or `3` |
| `"Requested"` | Omitted | Omitted | Omitted | `startOffset` / `startOffset / size * 100` | `0` / omitted | Omitted | Omitted | `1` to `3` |
| `"Queued, Remotely"` | Present | Omitted | Omitted | `startOffset` / `startOffset / size * 100` | `0` / omitted | Omitted | Omitted | `1` to `3` |
| `"Initializing"` | Present | Omitted | Omitted | `startOffset` / `startOffset / size * 100` | `0` / omitted | Omitted | Omitted | `1` to `3` |
| `"InProgress"` (first 1000 ms) | Present | Present | Omitted | `>= startOffset` | `0` / omitted | Present (growing) | Omitted | `1` to `3` |
| `"InProgress"` (after 1000 ms) | Present | Present | Omitted | Growing | Positive EMA / present | Present (growing) | Omitted | `1` to `3` |
| `"InProgress"` (silent stall, up to 60 s) | Present | Present | Omitted | Frozen | Frozen at last EMA (nonzero if previously flowing) / frozen | Present (growing) | Omitted | `1` to `3` |
| `"Completed, Succeeded"` | Present | Present | Present | `size` / `100` | Total bytes over duration / `"00:00:00"` | Present | Omitted | `1` to `3` |
| `"Completed, Rejected"` | Omitted or present | Present (`== endedAt`) | Present | `0` (or `startOffset`) | `0` / omitted | `"00:00:00"` | `"Transfer rejected: ..."` | `1` to `3` (never retried after it appears) |
| `"Completed, Aborted"` | Omitted or present | Present (`== endedAt`) | Present | `0` (or `startOffset`) | `0` / omitted | `"00:00:00"` | `"Transfer aborted: ..."` | `1` to `3` (never retried after it appears) |
| `"Completed, TimedOut"` | Omitted or present | Present | Present | Partial or `0` | `0` or average / omitted or `"00:..."` | Present | Timeout message | `1` to `3` |
| `"Completed, Errored"` | Omitted or present | Present (omitted if `TryFail`/shutdown) | Present | Partial or `0` | `0` or average / omitted or `"00:..."` | Present (omitted if `startedAt` null) | Error or `"Application shut down"` | `0` to `3` |
| `"Completed, Cancelled"` | Omitted or present | Present (omitted if cancelled before `DownloadAsync`) | Present | Partial or `0` | `0` or average / omitted or `"00:..."` | Present (omitted if `startedAt` null) | `"Operation cancelled"` or `"The operation was canceled."` | `0` to `3` |

Three non-obvious field behaviors matter for `Transfers` (#110):

- **`averageSpeed` stays `0` during the first `1000` ms of `"InProgress"` and freezes when bytes stop arriving.** `TransferInternal.UpdateProgress` only recalculates its exponential moving average when `ts.TotalMilliseconds >= 1000` and a new `DataRead` arrives ([`TransferInternal.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/TransferInternal.cs#L36), [`TransferInternal.cs`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/TransferInternal.cs#L265-L286)). If a peer stops sending bytes mid-transfer, `DataRead` stops firing, so `averageSpeed` remains frozen at its last positive value until the `60` s `soulseek.connection.timeout.transfer` inactivity timer closes the socket. Never use `averageSpeed > 0` alone to judge whether a transfer is making progress; track `bytesTransferred` deltas across polls.
- **Resumed downloads start at `bytesTransferred = startOffset`, not `0`.** `retry.partial` defaults to `"resume"` ([`Options.cs:1028`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1028)). When an incomplete file already exists, `DownloadService` passes `startOffset = incompleteFileInfo.Length` and `TransferInternal.StartOffset` sets `BytesTransferred = value` before the transfer starts ([`DownloadService.cs:1367-1374`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1367-L1374), [`TransferInternal.cs:152-160`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/TransferInternal.cs#L152-L160)). If `retry.partial` is `"overwrite"`, `bytesTransferred` resets to `0` on retry.
- **`placeInQueue` is omitted unless `/position` was explicitly called.** `DownloadService` never queries queue position on its own; `Transfer.PlaceInQueue` is populated only by `GetPlaceInQueueAsync` ([`DownloadService.cs:717-735`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L717-L735)). `nextAttemptAt` is declared on `Transfer.cs:160` but is never assigned anywhere in `slskd` 0.26.2, so it is always omitted.

#### Internal retry flashes and backoff math

Default retry settings in [`Options.cs:1004-1029`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1004-L1029) are `retry.attempts = 3`, `retry.delay = 5000` ms, `retry.max_delay = 60000` ms, and `retry.partial = "resume"`.

`DownloadService.DownloadAsync` retries every exception except four non-retryable types ([`DownloadService.cs:1400-1404`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1400-L1404)):

```csharp
isRetryable: (attempts, ex) =>
    ex is not OperationCanceledException
    && ex is not TransferRejectedException
    && ex is not DuplicateTransferException
    && ex is not TransferSizeMismatchException,
```

Retry backoff uses `Compute.ExponentialBackoffDelay(iteration: attempts, baseDelayInMilliseconds: 5000, maxDelayInMilliseconds: 60000)` where `computedDelay = Math.Floor((Math.Pow(2, iteration) - 1) / 2) * baseDelay` plus `Random.Shared.Next(baseDelay)` ([`Compute.cs:45-55`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Compute.cs#L45-L55), [`Retry.cs:114-120`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Retry.cs#L114-L120)):

- Before attempt `2` (`iteration = 1`): base delay `0` ms plus `0` to `4999` ms jitter, so `0` to `5` seconds.
- Before attempt `3` (`iteration = 2`): base delay `5000` ms plus `0` to `4999` ms jitter, so `5` to `10` seconds.

A duplicate assignment in `DownloadService.cs:1229-1236` leaks retryable failure states into `transfers.db`:

```csharp
if (args.Transfer.State.HasFlag(TransferStates.Completed)
    && !args.Transfer.State.HasFlag(TransferStates.Succeeded)
    && transfer.Attempts < retryOptions.Attempts)
{
    transfer.State = TransferStates.Queued | TransferStates.Locally;
}

transfer = transfer.WithSoulseekTransfer(args.Transfer);
```

Line `1236` immediately overwrites the `Queued | Locally` override from line `1233` back to `Completed | Errored` or `Completed | TimedOut` and saves it to `transfers.db` at line `1258`. Moments later, `Retry.Do` invokes `onRetry` before `Task.Delay`, which increments `transfer.Attempts` (`2`, then `3`) and sets `transfer.State = Queued | Locally` ([`Retry.cs:118-119`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Retry.cs#L118-L119), [`DownloadService.cs:1432-1434`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1432-L1434)). Because `onRetry` does not clear `StartedAt`, `EndedAt`, or `Exception`, the row sits in `"Queued, Locally"` with stale `endedAt` and `exception` throughout the backoff sleep until the next attempt's `WithSoulseekTransfer` resets them.

#### Poller decision matrix

| Condition in `GET /api/v0/transfers/downloads` | Classification for `Transfers` (#110) | Rationale |
|---|---|---|
| `state == "Completed, Succeeded"` and no `exception` | Succeeded (wait for file move) | Terminal success; file move may still be in flight for a brief window |
| `state == "Completed, Succeeded"` with `exception` present | Succeeded download whose move to `downloads/` failed | See "File move timing relative to `Completed, Succeeded`": the file stays in `incomplete/` |
| Any terminal state after SoulSync sent `DELETE` for this `id` | Cancelled by SoulSync | A cancel can end as `"Completed, Cancelled"` or `"Completed, Errored"` (race 2 below) |
| `state` in `{"Completed, Rejected", "Completed, Aborted", "Completed, Cancelled"}` | Terminal failure (never retried by slskd) | `isRetryable` returns `false` on all three |
| `state == "Completed, Errored"` and `exception == "Application shut down"` | Restart artifact (wait for login or re-enqueue) | Created by `Application.StartAsync` on boot and replaced by a new transfer on `Client_LoggedIn` |
| `state` in `{"Completed, Errored", "Completed, TimedOut"}` with `attempts >= 3` | Terminal failure | All `retry.attempts` exhausted |
| `state` in `{"Completed, Errored", "Completed, TimedOut"}` with `attempts < 3` and `exception != "Application shut down"` | Possible in-flight retry flash; confirm on next poll | May be the transient `DownloadService.cs:1236` write before `onRetry`, or a pre-retry `TryFail` failure (`attempts == 0`) |
| `state` in `{"Queued, Locally", "Requested", "Queued, Remotely", "Initializing", "InProgress"}` with `bytesTransferred` increasing | Active progress; reset stall clock | Bytes are moving |
| `state` in `{"Queued, Locally", "Requested", "Queued, Remotely", "Initializing", "InProgress"}` with `bytesTransferred` unchanged across polls | Stalled candidate; compare elapsed unchanged time to stall threshold (`24` h tracks, `7` d albums) | `Queued, Remotely` waits indefinitely in `Soulseek.NET`; slow trickle or stuck queue shows no `TimedOut` |

### Cancel and remove endpoints, disk cleanup, and races

#### Endpoints and status codes

| Endpoint | Query parameters | Status codes | Lookup key and behavior | Source |
|---|---|---|---|---|
| `DELETE /api/v0/transfers/downloads/{username}/{id}` | `remove` (`bool`, default `false`) | `204 No Content`, `400 Bad Request` (non-GUID `{id}`), `401`, `403` (relay agent only) | `{username}` is `[UrlEncoded]` and required by routing but ignored in lookup. Calls `TryCancel(guid)`, then `Remove(guid)` if `remove=true`. Returns `204` even for unknown GUIDs; `404` is unreachable. | [`TransfersController.cs:91-122`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L91-L122) |
| `DELETE /api/v0/transfers/downloads/all/completed` | None | `204 No Content`, `401`, `403`, `500` | Soft-deletes every download row with `!Removed` and `TransferStateCategories.Completed.Contains(State)` (`Succeeded` and all `Failed` states). | [`TransfersController.cs:129-149`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L129-L149) |

Avoid `DELETE /api/v0/transfers/downloads/all/completed` in the sync engine because it clears both succeeded and failed records at once, hiding unpolled failures. Remove transfers individually by `{username}/{id}?remove=true` after polling has recorded their outcome.

#### What cancel and remove do to files on disk

Neither cancel nor remove deletes any file on disk:

- **`TryCancel(guid)`** cancels the transfer's `CancellationTokenSource` ([`DownloadService.cs:1004-1037`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1004-L1037)). If bytes had already been written, `SoulseekClient.DownloadToStreamAsync` flushes and disposes `outputStream` in its `finally` block ([`SoulseekClient.cs:3580-3601`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L3580-L3601)) and leaves the partial file on disk inside `directories.incomplete`. No code path in `DownloadService.cs`, `FileService.cs`, or `SoulseekClient.cs` deletes `incompleteFilename` on cancel or error.
- **`Remove(guid)`** runs a single SQLite `UPDATE` setting `Removed = true` on completed rows and never touches `directories.incomplete` or `directories.downloads` ([`DownloadService.cs:966-997`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L966-L997)).
- Because `retention.files.incomplete` defaults to `null` ([`Options.cs:1582`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1582)), cancelled partial files accumulate in `<data folder>/slskd/incomplete` forever unless SoulSync either configures `retention.files.incomplete` (minimum `30` minutes) or prunes stale files from `incomplete/` during maintenance.

#### Races on cancel, completion, move, and remove

Three concrete races exist in `slskd` 0.26.2:

1. **Cancel-then-remove race on active downloads.** `TransfersController.CancelDownloadAsync` calls `TryCancel(guid)` and immediately calls `Remove(guid)` ([`TransfersController.cs:109-114`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L109-L114)). `TryCancel` signals cancellation asynchronously while `Remove` filters `TransferStateCategories.Completed.Contains(t.State)` ([`DownloadService.cs:985`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L985)). On an active download, `Remove` usually matches `0` rows, the endpoint returns `204 No Content`, and the row transitions to `"Completed, Cancelled"` with `removed: false` milliseconds later. A second `DELETE ...?remove=true` on a subsequent poll is required to hide it.
2. **Cancel during retry backoff ends as `"Completed, Errored"`, after a brief `"Queued, Locally"`.** (Corrected on 2026-12-07: the first draft of this section said the row ends as `"Completed, Cancelled"`.) If `TryCancel` fires while `Retry.Do` is sleeping in `Task.Delay`, the `TaskCanceledException` is caught inside `Retry.Do`, `isRetryable` returns `false`, the loop breaks, and `Retry.Do` throws `new AggregateException(exceptions)` ([`Retry.cs:112-149`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Retry.cs#L112-L149)). An `AggregateException` does not match the `OperationCanceledException or TimeoutException` filter at line `1552`, so the general `catch` at line `1568` runs `TryFail(transfer.Id, ex)`. The row is still `"Queued, Locally"` from `onRetry`, so `TryFail` sets `Completed | Errored`, because its switch maps every type other than `OperationCanceledException` and `TimeoutException` to `Errored` ([`DownloadService.cs:1067-1075`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1067-L1075)). Line `1575` then writes the stale local `transfer` back as `"Queued, Locally"`, and the `ContinueWith` at line `602` calls `TryFail` again with the same `AggregateException`, so the row settles on `"Completed, Errored"` ([`DownloadService.cs:589-606`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L589-L606), [`DownloadService.cs:1568-1583`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1568-L1583)). `TryFail` keeps an existing `exception` (`t.Exception ??= ...`), so `exception` still holds the message of the attempt that failed before the wait. If the transfer had not yet reached `"Queued, Remotely"`, the enqueue task's own `TryFail` with a `TaskCanceledException` races these writes and can leave `"Completed, Cancelled"` instead ([`DownloadService.cs:517`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L517), [`DownloadService.cs:624-631`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L624-L631)). `Transfers` (#110) must treat any terminal state that follows its own `DELETE` as the result of that cancel.
3. **Cancel racing with completion and `Files.MoveFile`.** `CancellationTokens.TryRemove` runs in `DownloadAsync`'s `finally` block after `Files.MoveFile` and `EventBus.Raise` ([`DownloadService.cs:1486-1613`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1486-L1613)). Once `Retry.Do` returns at line `1445`, `DownloadService` persists `"Completed, Succeeded"` at line `1456` and calls `Files.MoveFile` at line `1486` without passing `cancellationToken`. If a cancel arrives between line `1445` and line `1463`, `Telemetry.Metrics.Update(..., cancellationToken)` may abort, but `TryFail` will not overwrite a `Completed` state ([`DownloadService.cs:1067`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1067)); if the cancel arrives after line `1463`, the file still moves into `directories.downloads` and stays `"Completed, Succeeded"`. Check `directories.downloads` before assuming a cancelled transfer produced no file.

### Staging paths, sanitization, collision suffixing, and move timing

#### Incomplete and finished download paths

`DownloadService` builds the staging path in `directories.incomplete` before calling `SoulseekClient.DownloadAsync` ([`DownloadService.cs:1346-1351`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1346-L1351)):

```csharp
var incompleteDirectory = OptionsMonitor.CurrentValue.Directories.Incomplete;
var sanitizedUsername = FileSafety.SanitizePathSegment(transfer.Username);
var sanitizedFilename = FileSafety.GetFileNameSafely(transfer.Filename, sanitize: true);
var sanitizedRemotePath = FileSafety.GetDirectoryNameSafely(transfer.Filename, sanitize: true) ?? string.Empty;

var incompleteFilename = FileSafety.CombineSafely(incompleteDirectory, sanitizedUsername, sanitizedRemotePath, sanitizedFilename);
```

Because `GetDirectoryNameSafely`'s `retainRoot` parameter defaults to `false` ([`FileSafety.cs:330`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/FileSafety.cs#L330)), slskd strips drive letters, UNC prefixes, and SoulseekQt `@@` share prefixes before forming the `incomplete/` path (contrary to the outdated comment at `DownloadService.cs:1330-1333`). For remote path `@@peer1\Music\Radiohead\Pablo Honey\02 - Creep.flac` from user `peer one`, the incomplete path on macOS is:

```text
<directories.incomplete>/peer one/Music/Radiohead/Pablo Honey/02 - Creep.flac
```

When the download finishes, `DeriveDestination` resolves `transfers.download.destination.subdirectory`, which defaults to `"${SOURCE_DIRECTORY}"` ([`Options.cs:1042`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1042), [`DownloadService.cs:765-888`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L765-L888)):

```csharp
var filename = FileSafety.SanitizePath(transfer.Filename, replacement: '_');
source_path = (FileSafety.GetDirectoryNameSafely(filename, retainRoot: false) ?? string.Empty).TrimEnd('/', '\\');
source_directory = (FileSafety.GetFileNameSafely(source_path) ?? string.Empty).TrimEnd('/', '\\');
```

For the same example, `source_path` is `Music/Radiohead/Pablo Honey`, `source_directory` is `Pablo Honey`, and the finished file lands at:

```text
<directories.downloads>/Pablo Honey/02 - Creep.flac
```

If a remote file has no parent folder after root stripping, for example `@@peer1\02 - Creep.flac` or `C:\02 - Creep.flac`, `source_path` and `source_directory` are both `""`, so the file lands directly in `<directories.downloads>/02 - Creep.flac`. `Transfers` (#110) must scan both `<downloads>/<folder>/<file>` and `<downloads>/<file>`.

#### Sanitization, case, and Unicode rules on macOS

`Compute.OperatingSystem()` returns `OperatingSystem.Linux` on every non-Windows platform, including macOS ([`Compute.cs:69-77`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/Compute.cs#L69-L77)). `FileSafety` selects `InvalidFileNameCharactersOnUnix` on macOS ([`FileSafety.cs:48`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/FileSafety.cs#L48), [`FileSafety.cs:430-450`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/FileSafety.cs#L430-L450)):

```csharp
public static readonly char[] InvalidFileNameCharactersOnUnix = ['\0', '/'];
```

```csharp
foreach (var c in characters)
{
    sanitized = sanitized.Replace(c, replacement);
}

return sanitized
    .Replace('/', replacement)
    .Replace('\\', replacement);
```

Exact rules applied on macOS:

- **Characters replaced.** Only `\0`, `/`, and `\` are replaced with `_`. Windows-forbidden characters `:`, `*`, `?`, `"`, `<`, `>`, `|`, and ASCII control bytes `0x01` to `0x1F` are preserved verbatim on macOS (unlike Windows, [`FileSafety.cs:53-60`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/FileSafety.cs#L53-L60)). Note that on macOS APFS, `:` is valid in POSIX filenames and appears as `/` in Finder.
- **Root stripping.** `StripPathRoot` strips leading Windows drive roots (`^[a-zA-Z]:[/\\]?`), UNC roots (`^[/\\]{2}[^/\\]+[/\\]?`), and SoulseekQt share prefixes (`^@@[a-zA-Z0-9]{5,}[\/\\]?`) ([`FileSafety.cs:62-64`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/FileSafety.cs#L62-L64), [`FileSafety.cs:528-546`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/FileSafety.cs#L528-L546)).
- **Traversal segments.** `SanitizePathSegment` replaces `.` and `..` segments with `_` ([`FileSafety.cs:472-480`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Common/FileSafety.cs#L472-L480)).
- **Case, Unicode, and length.** slskd preserves original letter case, applies no Unicode NFC or NFD normalization, and applies no filename length truncation. On case-insensitive macOS APFS volumes, two downloads whose filenames differ only in case trigger the collision suffix below because `File.Exists` returns `true`.

#### Collision suffixing

`transfers.download.destination.exists` defaults to `"rename"` (`overwrite: false`) ([`Options.cs:1048`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1048), [`DownloadService.cs:1482-1491`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1482-L1491)). When the target file already exists in `directories.downloads`, `FileService.MoveFile` appends `_{DateTime.UtcNow.Ticks}` before `Path.GetExtension(sourceFilename)` ([`FileService.cs:558-569`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Files/FileService.cs#L558-L569)):

```csharp
if (!overwrite && File.Exists(destinationFilename))
{
    string extensionlessFilename = Path.Combine(Path.GetDirectoryName(destinationFilename), Path.GetFileNameWithoutExtension(sourceFilename));
    string extension = Path.GetExtension(sourceFilename);

    while (File.Exists(destinationFilename))
    {
        destinationFilename = $"{extensionlessFilename}_{DateTime.UtcNow.Ticks}{extension}";
    }
}
```

.NET `DateTime.UtcNow.Ticks` is 18 decimal digits in 2026 (around `639...`), which matches the automator's `_\d{15,}(?=\.\w+$)` suffix stripper ([`automator/poller.py:64-66`](../../automator/poller.py#L64-L66)). Collision suffixing happens only in `directories.downloads` during `MoveFile`, never in `directories.incomplete`.

#### File move timing relative to `Completed, Succeeded`

`DownloadService` writes `"Completed, Succeeded"` to `transfers.db` before calling `Files.MoveFile` ([`DownloadService.cs:1258`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1258), [`DownloadService.cs:1453-1491`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1453-L1491)):

```csharp
// line 1453-1456: Completed, Succeeded persisted in transfers.db (after also being saved in stateChanged at line 1258)
transfer = transfer.WithSoulseekTransfer(completedTransfer);
SynchronizedUpdate(transfer, semaphore: updateSyncRoot, cancellationToken: CancellationToken.None);
...
// line 1486-1491: file actually moves from incomplete/ to downloads/
var finalFilename = Files.MoveFile(
    sourceFilename: incompleteFilename,
    destinationDirectory: destinationDirectory,
    unixFileMode: unixFileMode,
    overwrite: existsStrategy == DestinationExistsStrategy.Overwrite,
    deleteSourceDirectoryIfEmptyAfterMove: true);
```

These consequences follow:

- **Visibility lag after `"Completed, Succeeded"`.** A `GET /api/v0/transfers/downloads` poll can observe `"Completed, Succeeded"` while the file is still in `incomplete/` or mid-move. Wait for the file to appear in `directories.downloads` on a subsequent poll rather than failing immediately when a freshly succeeded transfer is not yet on disk.
- **Partial files in `downloads/`.** SoulSync puts both `directories.incomplete` and `directories.downloads` under `<data folder>/slskd/` on the same APFS volume ([`slskd-helper.md:98-100`](slskd-helper.md#L98-L100)). On a single volume, `File.Move` calls atomic `rename(2)`, so partial files never appear in `directories.downloads`. If a user or test ever configures `incomplete` and `downloads` on different filesystems, .NET `File.Move` falls back to copy-then-delete, during which a partial file can briefly exist in `downloads/`.
- **A failed move leaves `"Completed, Succeeded"` with `exception` set.** If `DeriveDestination` or `Files.MoveFile` throws, for example on a full disk, the general `catch` at line `1568` calls `TryFail`. The row is already `Completed`, so `TryFail` keeps the state and fills `exception`; line `1575` then rewrites the row from the local copy without `exception`, and the `ContinueWith` at line `602` calls `TryFail` again and sets it back ([`DownloadService.cs:1051-1087`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1051-L1087), [`DownloadService.cs:1568-1583`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1568-L1583), [`DownloadService.cs:589-606`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L589-L606)). The complete file stays at its `incomplete/` path. `Transfers` (#110) must not wait forever for such a file to appear in `downloads/`.
- **Empty ancestor folders in `incomplete/`.** `FileService.MoveFile` deletes only the immediate parent folder of `incompleteFilename` when empty ([`FileService.cs:586-589`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Files/FileService.cs#L586-L589)), leaving empty `<incomplete>/<username>/...` ancestor folders behind.

### Restart survival

#### What slskd stores and where

slskd keeps four SQLite files in `<SLSKD_APP_DIR>/data`: `search.db`, `transfers.db`, `messaging.db` and `events.db` ([`Program.cs:739-755`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L739-L755)). All four survive a restart. Every retention option defaults to `null`: `retention.search`, `retention.transfers.download.{succeeded,errored,cancelled,failed}` and `retention.files.{complete,incomplete}` ([`Options.cs:1499`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1499), [`Options.cs:1545-1582`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1545-L1582)). With `null`, `PruneTransfers` and `PruneSearches` do nothing ([`Application.cs:1341-1394`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L1341-L1394)). The configuration writer for the slskd helper sets none of these keys, so the defaults apply ([`webapp/src-tauri/src/slskd_helper/config.rs:448-488`](../../webapp/src-tauri/src/slskd_helper/config.rs#L448-L488)).

- **Finished transfers stay listed.** The startup cleanup below touches only unfinished rows, so `"Completed, Succeeded"` and every failed row stay in `GET /api/v0/transfers/downloads` until SoulSync removes them with `DELETE ...?remove=true`.
- **Removed rows are never deleted.** `Remove` and `Prune` both run `SET Removed = true` and never delete a row ([`DownloadService.cs:939-944`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L939-L944), [`DownloadService.cs:983-987`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L983-L987)). `transfers.db` gains one row per enqueued file and never shrinks. `includeRemoved=true` returns all of them.
- **Searches stay until deleted.** A finished search keeps its row and its `ResponsesJson` in `search.db` until `DELETE /api/v0/searches/{id}`. The sync stack deletes each search after reading it ([`shared/soulsync_core/slskd_gateway.py:265-269`](../../shared/soulsync_core/slskd_gateway.py#L265-L269)).

#### What happens at startup

`Application.StartAsync` runs before the client connects ([`Application.cs:339-395`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L339-L395)):

```csharp
var activeDownloads = Transfers.Downloads.List(t => t.EndedAt == null || !TransferStateCategories.Completed.Contains(t.State), includeRemoved: true);

foreach (var download in activeDownloads)
{
    download.State = TransferStates.Completed | TransferStates.Errored;
    download.EndedAt = DateTime.UtcNow;
    download.Exception = ApplicationShutdownTransferExceptionMessage; // "Application shut down"
    Transfers.Downloads.Update(download);
}
```

- **Unfinished downloads become `"Completed, Errored"`.** This covers every state in `Queued`, `Requested`, `Initializing` and `InProgress`, including rows already marked removed. `exception` is `"Application shut down"` ([`Application.cs:100`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L100)). `startedAt`, `bytesTransferred` and `attempts` keep their last saved values.
- **Unfinished searches become `"Completed, TimedOut"` with no responses.** Responses live in memory until a search finishes, so a search that was running at shutdown loses them: startup sets `responses` to `[]`, `responseCount`, `fileCount` and `lockedFileCount` to `0`, and sets `endedAt` ([`Application.cs:376-389`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L376-L389)).
- **Why rows dangle.** On `SIGINT`, `SIGQUIT` or `SIGTERM`, slskd sets its shutdown flag and calls `Environment.Exit(1)` at once ([`Application.cs:135-143`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L135-L143)). While the flag is set, `stateChanged` skips every database write ([`DownloadService.cs:1209-1213`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1209-L1213)), so the rows keep their last state until the next startup cleans them up.

#### What happens at the first login after startup

`Client_LoggedIn` re-enqueues the IDs saved at startup, once ([`Application.cs:1068-1116`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L1068-L1116)):

```csharp
var resumableDownloads = Transfers.Downloads.List(t => !t.Removed && ActiveDownloadIdsAtPreviousShutdown.Contains(t.Id));
...
foreach (var group in groups)
{
    try
    {
        await Transfers.Downloads.EnqueueAsync(username, files);
    }
    catch (Exception ex)
    {
        Log.Warning("Failed to re-enqueue {Count} file(s) from {Username}: {Message}", files.Count(), username, ex.Message);
    }
}
...
ActiveDownloadIdsAtPreviousShutdown = [];
```

- **Rows SoulSync removed before login are not re-enqueued.** The filter skips `Removed` rows.
- **Each re-enqueued file gets a new `id`.** `EnqueueAsync` creates every row with `Guid.NewGuid()` in `"Queued, Locally"` with `attempts: 0`, and sets `Removed = true` on the older row for the same `(username, filename)` ([`DownloadService.cs:439`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L439), [`DownloadService.cs:478-499`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L478-L499)). With `includeRemoved=false`, at most one row per `(username, filename)` is listed after an enqueue.
- **The new transfer resumes the partial file.** The `incomplete/` path depends only on the username and the remote path, and `retry.partial` defaults to `resume`, so the new attempt appends from the old file's length ([`DownloadService.cs:1346-1374`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1346-L1374)).
- **An offline peer loses its transfers for good.** `EnqueueAsync` resolves the peer's address and opens a connection before it inserts any row, and throws when the peer is offline or unreachable ([`DownloadService.cs:332-353`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L332-L353)). The `catch` only logs, and the ID list is cleared after the first login. That peer's old rows stay `"Completed, Errored"` with `"Application shut down"` and `removed: false`, and slskd never tries them again. `Transfers` (#110) must treat such a row, once slskd reports `isLoggedIn` and no newer row exists for the same `(username, filename)`, as a failed transfer that SoulSync re-enqueues or replaces itself.
- **A remote queue position is not kept by slskd.** The new transfer sends a fresh `TransferRequest`. Whether the peer keeps the old place in its queue depends on the peer's software and is unconfirmed.

#### When the Soulseek connection drops and returns

- **Running searches end as cancelled.** `SoulseekClient.Disconnect` cancels every search in its dictionary ([`SoulseekClient.cs:964-995`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L964-L995)). `SearchInternal.Cancel` sets `Completed | Cancelled` ([`SearchInternal.cs:119-133`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SearchInternal.cs#L119-L133)), and slskd stores the responses received so far (Phase 3 section "Stopping and deleting a search"). New `POST /api/v0/searches` calls return `409` until slskd logs in again.
- **Downloads are not cancelled by the disconnect.** `Disconnect` stops the listener and closes the server and distributed connections, but does not touch downloads or their peer connections. A download that needs the server next, for the peer's address in `"Queued, Locally"`, fails and goes through slskd's retries (`3` attempts, waits of `0` to `5` s and `5` to `10` s). A download streaming over an open transfer connection has no code path that stops it. Whether it completes during a long outage is unconfirmed.
- **Reconnect re-enqueues nothing.** The ID list is empty after the first login, so `Client_LoggedIn` on a later reconnect does no re-enqueue ([`Application.cs:1110`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L1110)). Reconnect timing lives in [slskd-helper.md](slskd-helper.md), section "Disconnect, reconnect watchdog, and `GET /api/v0/application`".

### Search and transfer limits

Every limit below is the 0.26.2 default. The helper's configuration overrides none of them ([`config.rs:448-488`](../../webapp/src-tauri/src/slskd_helper/config.rs#L448-L488)).

| Limit | Value | Effect | Source |
|---|---|---|---|
| Concurrent searches | `2` | A third search sits in `"Queued"` until a slot frees | [`Program.cs:726`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L726), [`SoulseekClient.cs:4114-4120`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L4114-L4120) |
| Overlapping `POST /api/v0/searches` | `1` | The second overlapping call gets `429` | Phase 3 section "Starting a search" |
| Search cooldown or rate limit | None | `SearchToCallbackAsync` waits only on the semaphore | [`SoulseekClient.cs:4095-4186`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L4095-L4186) |
| Server throttling signal | None | No server message about search frequency is handled. `WishlistInterval` applies only to wishlist searches, which SoulSync does not use | [`ServerMessageHandler.cs:216-557`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/Messaging/Handlers/ServerMessageHandler.cs#L216-L557) |
| `responseLimit`, `fileLimit`, `searchTimeout` | `250`, `25000`, `15000` ms inactivity | Per request; see the Phase 3 table | Phase 3 section "Starting a search" |
| Global download slots | `int.MaxValue` | No cap on concurrent downloads | [`Options.cs:978`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L978), [`Program.cs:724`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L724), [`SoulseekClient.cs:126`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L126) |
| Download speed | `int.MaxValue` KiB/s | No cap | [`Options.cs:987`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L987) |
| Enqueue calls per peer | `1` at a time | A second `POST /api/v0/transfers/downloads/{username}` for the same peer waits | [`DownloadService.cs:358-377`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L358-L377) |
| Concurrent enqueue requests in one call | All files when `<= 30`, else `5` | Released when a file reaches `"Queued, Remotely"` or a `Completed` state | [`DownloadService.cs:417-425`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L417-L425), [`DownloadService.cs:632-635`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L632-L635) |
| Overlapping enqueue calls | `2` | The third overlapping call gets `429` | Phase 3 section "Enqueueing downloads" |
| Remote enqueue acknowledgement | `3` minutes | Cancels the download | [`DownloadService.cs:424`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L424) |
| Download retries | `3` attempts, base `5000` ms, cap `60000` ms | Waits of `0` to `5` s, then `5` to `10` s | [`Options.cs:1004-1029`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1004-L1029) |
| Peer connect | `10000` ms | `"Completed, TimedOut"` or a retry | [`Options.cs:1894`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1894), [`Application.cs:410-416`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L410-L416) |
| Peer message inactivity, also the wait for `TransferResponse` | `15000` ms | Same | [`Options.cs:1903`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1903), [`SoulseekClient.cs:3271-3272`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L3271-L3272) |
| Transfer connection inactivity | `60000` ms | A silent `"InProgress"` transfer ends `"Completed, TimedOut"` or retries | [`Options.cs:1912`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1912), [`Application.cs:435-438`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L435-L438), [`Connection.cs:66-78`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/Network/Tcp/Connection.cs#L66-L78) |
| Server message reply | `5000` ms | Not overridden by slskd | [`SoulseekClientOptions.cs:123`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/Options/SoulseekClientOptions.cs#L123), [`Program.cs:722-727`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L722-L727) |
| `"Queued, Remotely"` wait | None | Waits until the peer starts the upload, denies it, or reports failure | [`SoulseekClient.cs:3273`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L3273), [`SoulseekClient.cs:3318`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L3318) |
| `transfers.db`, `search.db` size | No cap | See "Restart survival" | Above |

### Events and polling endpoints

- **No push stream for transfers.** slskd 0.26.2 maps five SignalR hubs: `/hub/application`, `/hub/logs`, `/hub/search`, `/hub/relay` and `/hub/metrics` ([`Program.cs:1146-1150`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Program.cs#L1146-L1150)). None carries transfer updates, and `DownloadService` marks its broadcast points `// todo: broadcast` ([`DownloadService.cs:1257`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1257)). Webhooks and scripts react to events only when configured in YAML, and the helper's configuration sets neither.
- **`GET /api/v0/events?offset=&limit=` lists stored events.** Every `EventBus.Raise` also writes a row to `events.db` ([`EventBus.cs:88-94`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Events/EventBus.cs#L88-L94)), and the endpoint returns them newest first with an `X-Total-Count` header, `limit` defaulting to `100` ([`EventsController.cs:79-112`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Events/API/EventsController.cs#L79-L112), [`EventService.cs:66-85`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Events/EventService.cs#L66-L85)). `DownloadFileCompleteEvent` is raised after the move and carries `LocalFilename`, the final path including any collision suffix ([`DownloadService.cs:1506-1512`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L1506-L1512)). The endpoint has no type filter, and the JSON shape of `data` was not checked. I found no code that prunes `events.db`. This note does not recommend the endpoint for Phase 5.

| Call | Network traffic to Soulseek | Cost | Use |
|---|---|---|---|
| `GET /api/v0/transfers/downloads?includeRemoved=false` | None | One SQLite query over non-removed downloads ([`DownloadService.cs:896-916`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L896-L916)) | The poll for `Transfers`. Grows with rows SoulSync has not removed |
| `GET /api/v0/transfers/downloads/{username}/{id}` | None | One row by primary key; `200`, `404` for an unknown GUID, `400` for a non-GUID ([`TransfersController.cs:549-573`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/API/Controllers/TransfersController.cs#L549-L573)) | One transfer, while its `id` is still valid. A restart changes the `id` |
| `GET /api/v0/searches/{id}?includeResponses=false` | None | One row | Search polling (Phase 3 section) |
| `GET /api/v0/server` | None | In-memory state | Login check before a run |
| `GET /api/v0/transfers/downloads/{username}/{id}/position` | One peer message | Waits on the peer; `500` when the peer is offline ([`DownloadService.cs:717-742`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Transfers/Downloads/DownloadService.cs#L717-L742)) | Never poll |

The sync stack polls transfers once per run, after the search loops, plus every `10` album searches ([`automator/scheduler.py:211-235`](../../automator/scheduler.py#L211-L235), [`automator/main.py:669-686`](../../automator/main.py#L669-L686)).

### Search pacing in the sync stack

The sync stack's Python code runs one pipeline run per day. Every search in a run is a blocking call on one thread, so it never has two searches in flight.

#### Run cadence and order

| Item | Value | Source |
|---|---|---|
| Run cadence | Once a day at the `scheduled_time` setting (default `"00:00"`), or at once on a dashboard trigger, checked every `10` s while waiting | [`automator/scheduler.py:181`](../../automator/scheduler.py#L181), [`automator/scheduler.py:305-342`](../../automator/scheduler.py#L305-L342) |
| Stage order | Retry resets and the upgrade loop, then the track loop, then the album loop | [`automator/main.py:948-974`](../../automator/main.py#L948-L974) |
| After the search loops | One poll cycle (completions, stall checks, alternative-peer searches), then delivery, then owned-search cleanup | [`automator/scheduler.py:211-286`](../../automator/scheduler.py#L211-L286) |
| Searches in flight | `1`. `SlskdGateway.search` blocks until it has read the responses and deleted the search | [`shared/soulsync_core/slskd_gateway.py:175-269`](../../shared/soulsync_core/slskd_gateway.py#L175-L269), [`automator/scheduler.py:191`](../../automator/scheduler.py#L191) |
| Searches per run | No cap. `get_pending_songs` has no `LIMIT` | [`automator/state.py:484-498`](../../automator/state.py#L484-L498) |

#### One search call

| Item | Value | Source |
|---|---|---|
| `searchTimeout` for track, upgrade and alternative-peer queries | `10000` ms | [`automator/slskd_client.py:64-79`](../../automator/slskd_client.py#L64-L79) |
| `searchTimeout` for album queries | `15000` ms | [`automator/album_search.py:38`](../../automator/album_search.py#L38), [`automator/album_search.py:275-281`](../../automator/album_search.py#L275-L281) |
| Other request fields | `filterResponses: true`, `maximumPeerQueueLength: 50`, `minimumPeerUploadSpeed: 0` | [`slskd_gateway.py:175-203`](../../shared/soulsync_core/slskd_gateway.py#L175-L203) |
| Wait before the first poll | `2.0` s | [`slskd_gateway.py:184`](../../shared/soulsync_core/slskd_gateway.py#L184), [`slskd_gateway.py:213-225`](../../shared/soulsync_core/slskd_gateway.py#L213-L225) |
| Poll interval | `1.0` s | [`slskd_gateway.py:16`](../../shared/soulsync_core/slskd_gateway.py#L16), [`slskd_gateway.py:257`](../../shared/soulsync_core/slskd_gateway.py#L257) |
| Client deadline | `timeout_s + min(10, max(timeout_s, 1))`: `20` s for tracks, `25` s for albums | [`slskd_gateway.py:210-211`](../../shared/soulsync_core/slskd_gateway.py#L210-L211) |
| At the deadline | Reads `/responses` without stopping the search, which returns `[]` before `endedAt` (Phase 3 finding) | [`slskd_gateway.py:248-264`](../../shared/soulsync_core/slskd_gateway.py#L248-L264) |
| Cleanup | `DELETE /api/v0/searches/{id}` in `finally`, with no `PUT` first | [`slskd_gateway.py:265-269`](../../shared/soulsync_core/slskd_gateway.py#L265-L269) |
| HTTP timeout per request | `15` s | [`slskd_gateway.py:16`](../../shared/soulsync_core/slskd_gateway.py#L16) |

#### Delays and limits per loop

| Loop | Queries per item | Delay after a query | Other limits | Source |
|---|---|---|---|---|
| Track | Up to `4`: two rounds (full title, then title without parentheses), each `"artist title"` then `"artist - title"`; stops at the first match | `2` s after a query with no match; `0` s after a match, so the next song's search starts at once | `QUEUE_CAP = 1000` free slots counted once at the start; after the cap the loop keeps searching and sets matched songs back to `new`; `3` consecutive errors abort the loop | [`automator/main.py:199-251`](../../automator/main.py#L199-L251), [`automator/main.py:286-292`](../../automator/main.py#L286-L292), [`automator/main.py:328-362`](../../automator/main.py#L328-L362), [`automator/main.py:376-384`](../../automator/main.py#L376-L384), [`automator/main.py:428-461`](../../automator/main.py#L428-L461) |
| Upgrade (MP3 to FLAC) | Up to `4`, same rounds; stops at the first lossless match | `2` s after a query with no lossless match; `0` s after a match | Skipped when no queue slot is free and stops when the cap is reached; `7`-day cooldown; `3` consecutive errors abort the loop | [`automator/main.py:716-771`](../../automator/main.py#L716-L771), [`automator/main.py:782-809`](../../automator/main.py#L782-L809), [`automator/main.py:845-873`](../../automator/main.py#L845-L873) |
| Album | `1` query, then browses of up to `5` peers back to back, each with a `45` s timeout | `2` s after an album that reached the enqueue step or raised an error; `0` s after a search or browse that found nothing, because `continue` skips the sleep | Mid-loop transfer poll when `(i + 1) % 10 == 0`, also skipped by that `continue`; `not_found` after `10` attempts; `3` consecutive errors abort the loop | [`automator/album_search.py:35`](../../automator/album_search.py#L35), [`automator/album_search.py:253-360`](../../automator/album_search.py#L253-L360), [`automator/main.py:530`](../../automator/main.py#L530), [`automator/main.py:564-592`](../../automator/main.py#L564-L592), [`automator/main.py:643-692`](../../automator/main.py#L643-L692) |
| Alternative peer (poll cycle) | Up to `4`, same rounds; skips peers in `failed_peers` | `2` s after an empty result, after a lossy result for a lossless target, and after a query with no match; `0` s after a match | At most `3` alternative sources per song, then `stalled_waiting`; a transfer counts as stalled after `24` h without byte progress (`7` days for albums) | [`automator/poller.py:54-56`](../../automator/poller.py#L54-L56), [`automator/poller.py:548-616`](../../automator/poller.py#L548-L616), [`automator/poller.py:652-693`](../../automator/poller.py#L652-L693) |

Derived from these numbers: two search starts are never closer than the `2` s initial wait plus one `GET`, about `2` to `3` s, and that happens only when a search has already finished within those `2` s and matched. A search that ends on its `10` s inactivity timer takes at least `10` s from its last response. The sync stack has no other gap between searches.

### Live-window search observation (Phase 3, 2026-12-07)

The Phase 3 review's live window logged five manual searches from the sync engine on the owner's account (`soul-sync-notes/evidence/p3-review2/live-slskd-search-lines.txt` and `review-comment.md`, outside this repo):

| Search end (slskd log time) | Query | Responses | Gap since the previous search ended |
|---|---|---|---|
| 08:44:15 | `Radiohead Karma Police` | `250` | First search |
| 08:44:20 | `Massive Attack Teardrop` | `250` | About `2` s (started 08:44:17) |
| 08:45:37 | `Portishead Glory Box` | `3` | About `44` s (started 08:45:04) |
| 08:45:39 | `Radiohead Karma Police` | `5` | About `43` s (started 08:45:03), overlapping Glory Box |
| 08:46:11 | `Radiohead Karma Police` | `1` | About `1` s |

Every search used `SearchOptions::manual_search()`: `searchTimeout` `30000` ms, `filterResponses: true`, `maximumPeerQueueLength: 50`, `minimumPeerUploadSpeed: 0` ([`crates/soulsync-sync/src/slskd/types.rs:11-23`](../../crates/soulsync-sync/src/slskd/types.rs#L11-L23), [`types.rs:443-479`](../../crates/soulsync-sync/src/slskd/types.rs#L443-L479), [`crates/soulsync-sync/src/slskd/http.rs:545-557`](../../crates/soulsync-sync/src/slskd/http.rs#L545-L557)).

What the source rules out:

- **Query popularity.** The same query returned `250`, then `5`, then `1`.
- **slskd's response filters and limits.** The options were the same for all five searches. `SearchInternal` counts a response only while the search is `InProgress` and only after the queue-length, speed and file-count filters pass ([`SearchInternal.cs:212-286`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SearchInternal.cs#L212-L286), [`SearchInternal.cs:305-316`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SearchInternal.cs#L305-L316)). Those filters drop the same kinds of response in every search. The two `250` results stopped at `responseLimit` (`"Completed, ResponseLimitReached"`), so `250` is a floor, not the real count.
- **slskd's own limiter.** The search semaphore allows `2` searches at once and the overlapping pair stayed within it. A `429` would have failed the start, and the log shows none.
- **Peer-side deduplication in `Soulseek.NET`.** `DistributedMessageHandler` drops a distributed search only when its bytes equal the previous message's bytes ([`DistributedMessageHandler.cs:147-157`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/Messaging/Handlers/DistributedMessageHandler.cs#L147-L157)). Each search carries its own token in the message ([`SoulseekClient.cs:4124-4130`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/SoulseekClient.cs#L4124-L4130)), so a repeated query is a different message.

What stays open:

- **A limit in the Soulseek server or in other peers' software.** The server relays search requests to the network, and peers answer by connecting to the searcher. Both sides are outside this source, and no server message reports throttling. A per-account search limit on the server, or peers that stop answering a user who searches often, would each produce this pattern. The source cannot settle which, or whether either exists.
- **Recovery time.** The two searches that started about `43` s after the second search ended still got only `5` and `3` responses, so a gap of `43` s did not prevent the drop. The sync stack's `2` s gap is shorter than that. No evidence shows how long the account needs before results recover.

What the engine can change: how many searches it runs, how close together, and with which `searchTimeout`, `responseLimit` and filters. It cannot change the server or other peers.

What #117 must measure to settle it, in its live window:

1. Run the three-track check first, before any other search in the window, so earlier tests cannot use up an allowance if one exists.
2. For every search, record the query, the `POST` time, `endedAt`, the final `state`, `responseCount`, `fileCount`, and the gap since the previous search ended. Mark `"Completed, ResponseLimitReached"` results as floors.
3. Repeat one control query known to return `250`: as the first search, right after a burst of searches, and again after idle periods of `5` and `15` minutes with no search. If counts recover with idle time and not with a changed query, the cause depends on time since the last search, and the recovery time sets the gap the pipeline needs.

### Pacing contract for `SearchGate` (#106) and `Pipeline` (#111)

This contract ports the sync stack's pacing. The live-window evidence does not show that this pacing prevents the drop described above, so #117 checks it.

| # | Rule | Value | Origin |
|---|---|---|---|
| 1 | Searches in flight through `SearchGate`, across `Pipeline`, alternative-peer, album and manual searches | `1` at a time. A manual search opened during a run waits for the running search | Sync stack runs one at a time; keeps slskd's `429` limiter idle |
| 2 | Minimum time between two search starts, enforced by `SearchGate` on `Clock` | `2` s | The sync stack's floor from its `2` s initial wait. Phase 3 `ManualSearchService` had no gap ([`crates/soulsync-sync/src/manual_search.rs:528-571`](../../crates/soulsync-sync/src/manual_search.rs#L528-L571)) |
| 3 | Delay after a track, upgrade or alternative-peer query with no match | `2` s, then the next query | [`automator/main.py:361-362`](../../automator/main.py#L361-L362), [`automator/main.py:808-809`](../../automator/main.py#L808-L809), [`automator/poller.py:672-693`](../../automator/poller.py#L672-L693) |
| 4 | Delay after a match | `0` s beyond rule 2 | Same lines: the loops `break` before the sleep |
| 5 | Delay after an album | `2` s after an album that reached the enqueue step; `0` s after an album search or browse that found nothing | [`automator/main.py:564-592`](../../automator/main.py#L564-L592), [`automator/main.py:691-692`](../../automator/main.py#L691-L692) |
| 6 | Queries per item | Up to `4` for track, upgrade and alternative peer (two rounds of two); `1` per album plus up to `5` browses | [`automator/main.py:215-251`](../../automator/main.py#L215-L251), [`automator/album_search.py:35`](../../automator/album_search.py#L35) |
| 7 | `searchTimeout` | `10000` ms for track, upgrade and alternative peer; `15000` ms for album; manual search keeps Phase 3's `30000` ms | [`automator/slskd_client.py:67`](../../automator/slskd_client.py#L67), [`automator/album_search.py:38`](../../automator/album_search.py#L38), [`types.rs:474-479`](../../crates/soulsync-sync/src/slskd/types.rs#L474-L479) |
| 8 | Other request fields | `filterResponses: true`, `maximumPeerQueueLength: 50`, `minimumPeerUploadSpeed: 0` | [`slskd_gateway.py:181-183`](../../shared/soulsync_core/slskd_gateway.py#L181-L183) |
| 9 | Polling one search | First poll after `2` s, then every `1` s, client deadline `timeout + min(10 s, timeout)`. At the deadline, `PUT` to stop, wait for `endedAt`, read `/responses`, then `DELETE` | Sync stack numbers; the stop-and-wait step follows the Phase 3 finding instead of the sync stack's read of `[]` |
| 10 | `429` on `POST /api/v0/searches` | Keep Phase 3's bounded retry (`50`, `150`, `300` ms; give up on `Retry-After` over `2` s) | [`manual_search.rs:343-354`](../../crates/soulsync-sync/src/manual_search.rs#L343-L354) |
| 11 | Circuit breaker | Abort a loop after `3` consecutive errors | [`automator/main.py:201`](../../automator/main.py#L201) |
| 12 | Queue cap | `QUEUE_CAP = 1000` slots counted once per loop; the track loop keeps searching and defers matches after the cap, the upgrade loop stops | [`automator/main.py:199`](../../automator/main.py#L199), [`automator/main.py:376-384`](../../automator/main.py#L376-L384), [`automator/main.py:769-771`](../../automator/main.py#L769-L771) |
| 13 | Album limits | `not_found` after `10` attempts; mid-loop transfer poll after every `10`th album, skipped when that album found nothing | [`automator/main.py:530`](../../automator/main.py#L530), [`automator/main.py:576-592`](../../automator/main.py#L576-L592), [`automator/main.py:669`](../../automator/main.py#L669) |
| 14 | Retry and stall limits | `7`-day cooldown for retries and upgrade checks; alternative-source cap `3`; stall after `24` h for tracks and `7` days for albums | [`automator/main.py:716`](../../automator/main.py#L716), [`automator/poller.py:54-56`](../../automator/poller.py#L54-L56) |
| 15 | Searches per run | No cap | [`automator/state.py:484-498`](../../automator/state.py#L484-L498) |

Rules 2 to 5 together reproduce the sync stack's spacing on a fake clock: a matched query is followed by the next search no sooner than `2` s after the previous start, and a missed query by a `2` s sleep before the next start.

## Not verified

These runtime behaviors were not executed in this ticket because starting `slskd` as a server or logging in to Soulseek is out of scope here:

- **Live HTTP responses across all endpoints.** Every field name, nullability rule, status code, enum string, and sample JSON payload in this note is derived from the C# source at `slskd` `0.26.2`, `Soulseek.NET` `10.0.2`, and `.NET 10` (`v10.0.0`), not captured from a running slskd server. Phase 3's live-window verification against the supervised slskd 0.26.2 helper settles exact wire output.
- **Exact JSON shape of `failed` entries in `POST /api/v0/transfers/downloads/{username}`.** Derived from `DownloadService.EnqueueAsync` returning `List<(string Filename, string Message)>` and .NET 10's default `JsonSerializerOptions.IncludeFields = false`, which omits `ValueTuple` fields and emits `{}`. Enqueueing an already-queued file against a running slskd 0.26.2 instance settles this wire payload.
- **Presence or absence of trailing `"Z"` on `requestedAt` and `enqueuedAt` in `GET /api/v0/transfers/downloads`.** Derived from `TransfersDbContext.ConfigureTransfers` omitting `DateTime.SpecifyKind(..., DateTimeKind.Utc)` for those two columns while configuring it for `StartedAt` and `EndedAt`. Inspecting a live `GET /api/v0/transfers/downloads` payload settles the exact timestamp string format returned from SQLite.
- **Observed frequency of the `isComplete` versus `endedAt` race on search polling and the `TryCancel` versus `Remove` race on active download removal.** Both races exist in the control flow of `SearchService.cs:278-361` and `TransfersController.cs:109-114`. Running live search polling and cancelling an active download in Phase 3's live window settles how often each race occurs in practice.
- **Typical initial `state` value in the `200 OK` response from `POST /api/v0/searches`.** `SearchService.StartAsync` initializes `Requested`, invokes `Client.SearchAsync` synchronously until its first `await`, and returns `search` after synchronous `StateChanged` callbacks may already have moved it to `"Queued"` or `"InProgress"`. Capturing a live `POST /api/v0/searches` response settles which initial state appears most often.
- **Non-standard `FileAttributeType` values from peers in `GET /api/v0/users/{username}/browse`.** `MessageReaderExtensions.ReadFile` casts any raw 32-bit integer from a peer into `FileAttributeType`, which `JsonStringEnumConverter` serializes as a JSON number if undefined. Inspecting real peer browse responses settles whether non-standard numeric attribute types occur on the network and whether `HttpSlskd` needs to ignore `attributes` rather than strictly typing `type` as a string.
- **Final state of the two Phase 5 cancel races.** The 3-minute enqueue timer and a cancel during slskd's retry wait each race two thread-pool tasks writing the same row ("Exact lifecycle order and transition edges", step 5, and race 2 under "Races on cancel, completion, move, and remove"). The source shows both orders are possible; how often each wins is unconfirmed.
- **Downloads across a Soulseek server disconnect.** That `Disconnect` leaves downloads and their peer connections alone comes from reading `SoulseekClient.Disconnect`. Whether a streaming transfer finishes, and whether a `"Queued, Remotely"` wait still receives the peer's upload request after slskd reconnects, needs a live run.
- **Remote queue position after a restart.** slskd re-enqueues with a new request; whether the peer keeps the old place in its queue depends on the peer's software.
- **`events.db` growth and the `data` shape of `GET /api/v0/events`.** No pruning code for `events.db` was found, and the event JSON was not inspected.
- **The cause of the Phase 3 search-response drop.** See "Live-window search observation" for the measurements #117 takes to settle it.
