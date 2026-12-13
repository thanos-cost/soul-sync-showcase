# Open at login through SMAppService, and slskd listen port reachability

This note was researched on 2026-12-08 for ticket #137, part of spec #136 and Phase 7 of `docs/plans/self-contained-app.md`. Question 1 feeds #146, the "Open at login" toggle, and the login launch case of #144's startup path. Question 2 feeds #148, the onboarding port forwarding step.

Checks ran on an Apple silicon Mac with macOS 26.6.2, build 25G83, and the Xcode macOS 26.2 SDK. No step registered, unregistered or changed a login item, and no step started slskd.

Sources, each read at the version named:

- Apple's ServiceManagement documentation, read through its JSON endpoints under `developer.apple.com/tutorials/data/documentation/servicemanagement/`, and the SDK header `MacOSX.sdk/System/Library/Frameworks/ServiceManagement.framework/Headers/SMAppService.h` in Xcode's macOS 26.2 SDK.
- `launchd.plist(5)` from this Mac's man pages.
- Crate sources downloaded from crates.io: `auto-launch` 0.6.1 at commit `da492e2`, `smappservice-rs` 0.1.3 at commit `61454a3`, `objc2-service-management` 0.3.2 at commit `7b1abfd`, `tauri-bundler` 2.11.0, `tao` 0.38.0, `tauri` 2.13.0 and `tauri-runtime-wry` 2.13.0. Links point at docs.rs's copy of each crate's source.
- slskd at tag `0.26.2`, commit `e472ecd706050332c8615dc3b908c92afaed592c`, the version in `webapp/src-tauri/slskd-manifest.json`. Soulseek.NET at tag `10.0.2`, commit `94fba7d4056796af067e6d7b2a8628099723cd26`, the version slskd pins in [`slskd.csproj:73`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/slskd.csproj#L73): `<PackageReference Include="Soulseek" Version="10.0.2" />`.

What earlier research already said, checked and not repeated here: `docs/research/self-contained-desktop-app.md` section 5 says tauri-plugin-autostart writes a LaunchAgent plist or uses AppleScript, that `auto-launch` 0.6 has an `SMAppService` mode, and that `SMAppService.mainApp` launches the main app at login. Those claims hold. Its claim "A login item helper is relaunched if it crashes or exits with a non-zero status" is about `loginItem(identifier:)` helpers, not `mainApp`. Section 1.3 below keeps the two apart.

## Question 1: Open at login through SMAppService

### 1.1 The candidate crates

| Crate | Version | License | In `Cargo.lock` | New packages it adds to `Cargo.lock` |
|---|---|---|---|---|
| `auto-launch` | 0.6.1, published 2026-12-04 | MIT | No | 7: `auto-launch` 0.6.1, `smappservice-rs` 0.1.3, `objc2-service-management` 0.3.2, `objc2-security` 0.3.2, `os_info` 3.15.0, `nix` 0.31.4, and `dirs` 6.0.0 next to the locked `dirs` 7.0.0 |
| `smappservice-rs` | 0.1.3, published 2025-05-27 | MIT | No | 3: `smappservice-rs` 0.1.3, `objc2-service-management` 0.3.2, `objc2-security` 0.3.2 |
| `objc2-service-management` | 0.3.2, published 2025-10-04 | Zlib OR Apache-2.0 OR MIT | No | 1 with `default-features = false` and features `std`, `SMAppService`, `SMErrors`, `objc2`, `objc2-foundation`. 2 with default features, which add `objc2-security` 0.3.2 |

The package counts come from `cargo tree -e normal --target aarch64-apple-darwin` on a scratch crate that depends on each candidate alone, compared name by name with this repo's `Cargo.lock`. Every other package each tree printed is already locked at the same version: `objc2` 0.6.5, `objc2-foundation` 0.3.2, `objc2-core-foundation` 0.3.2, `block2` 0.6.2, `thiserror` 2.0.21, `dirs-sys` 0.5.0 and the proc-macro crates.

Manifest lines behind the trees:

- `auto-launch` 0.6.1 depends on `smappservice-rs = "0.1"`, `os_info = "3"` and `dirs = "^6"` on macOS ([Cargo.toml](https://docs.rs/crate/auto-launch/0.6.1/source/Cargo.toml)): `[target.'cfg(target_os = "macos")'.dependencies.smappservice-rs]` / `version = "0.1"`.
- `smappservice-rs` 0.1.3 depends on `objc2-service-management = { version = "0.3.1", features = ["SMAppService"] }` without `default-features = false`, so it pulls the default features, which include `objc2-security` ([Cargo.toml](https://docs.rs/crate/smappservice-rs/0.1.3/source/Cargo.toml)).
- `objc2-service-management` 0.3.2 lists `default = ["std", "SMAppService", "SMErrors", "SMLoginItem", "block2", "objc2", "objc2-core-foundation", "objc2-foundation", "objc2-security"]`, and every dependency is `optional = true` ([Cargo.toml](https://docs.rs/crate/objc2-service-management/0.3.2/source/Cargo.toml)).

The calls each crate makes:

**`auto-launch` 0.6.1** wraps `smappservice-rs` and only ever builds the main app service ([`src/macos.rs`](https://docs.rs/crate/auto-launch/0.6.1/source/src/macos.rs)):

- Register, lines 99-104: `let app_service = AppService::new(ServiceType::MainApp);` then `match app_service.register() { ... Err(e) => return Err(Error::SMAppServiceRegistrationFailed(e.code())) }`.
- Unregister, lines 186-191: `AppService::new(ServiceType::MainApp)` then `app_service.unregister()`.
- Status, lines 227-230: `Ok(app_service.status() == ServiceStatus::Enabled)`. The result is a `bool`.
- Opening System Settings: no call. The file never names `open_system_settings_login_items`.
- The `args` passed to `AutoLaunch::new` are used only by the LaunchAgent and AppleScript modes. In `SMAppService` mode `enable` returns at line 102 before any use of `self.args`.

**`smappservice-rs` 0.1.3** wraps `objc2-service-management` ([`src/lib.rs`](https://docs.rs/crate/smappservice-rs/0.1.3/source/src/lib.rs)):

- Constructors, lines 319-333: `ServiceType::MainApp => unsafe { SMAppService::mainAppService() }`, `ServiceType::Agent { plist_name } => ... SMAppService::agentServiceWithPlistName(&input_arg)`, plus daemon and login item helpers.
- Register, lines 373-381: `match unsafe { self.service.registerAndReturnError() }`, mapping the `NSError` code into `ServiceManagementError`.
- Unregister, lines 413-421: `self.service.unregisterAndReturnError()`, same mapping.
- Opening System Settings, lines 437-439: `pub fn open_system_settings_login_items() { unsafe { SMAppService::openSystemSettingsLoginItems() } }`.
- Status, lines 463-469: `let status = unsafe { self.service.status() };` then `Err(_) => ServiceStatus::NotFound`. An unknown raw status value reads as `NotFound`.

**`objc2-service-management` 0.3.2** is the generated binding to Apple's framework ([`src/generated/SMAppService.rs`](https://docs.rs/crate/objc2-service-management/0.3.2/source/src/generated/SMAppService.rs)):

- `pub unsafe fn mainAppService() -> Retained<SMAppService>;` line 119.
- `pub unsafe fn agentServiceWithPlistName(plist_name: &NSString) -> Retained<Self>;` line 135.
- `pub unsafe fn registerAndReturnError(&self) -> Result<(), Retained<NSError>>;` line 195.
- `pub unsafe fn unregisterAndReturnError(&self) -> Result<(), Retained<NSError>>;` line 222.
- `pub unsafe fn status(&self) -> SMAppServiceStatus;` line 267.
- `pub unsafe fn openSystemSettingsLoginItems();` line 282.
- The error codes are plain constants in [`src/generated/SMErrors.rs`](https://docs.rs/crate/objc2-service-management/0.3.2/source/src/generated/SMErrors.rs) lines 31-51, from `pub const kSMErrorInternalFailure: c_uint = 2;` to `pub const kSMErrorAlreadyRegistered: c_uint = 12;`. They match the SDK's `SMErrors.h` enum, which starts `kSMErrorInternalFailure = 2,`.

A scratch crate with `objc2-service-management = { version = "=0.3.2", default-features = false, features = ["std", "SMAppService", "SMErrors", "objc2", "objc2-foundation"] }` compiled on this Mac with all six calls above type-checked. Its `main` called only `status()`.

### 1.2 Statuses and the System Settings call

| Crate | `notRegistered` | `enabled` | `requiresApproval` | `notFound` | `openSystemSettingsLoginItems()` |
|---|---|---|---|---|---|
| `auto-launch` 0.6.1 | No | Only as `true` | No | No | No |
| `smappservice-rs` 0.1.3 | Yes | Yes | Yes | Yes, and also for unknown values | Yes |
| `objc2-service-management` 0.3.2 | Yes | Yes | Yes | Yes | Yes |

`smappservice-rs` declares the four statuses in `src/lib.rs` lines 111-128, for example `RequiresApproval = SMAppServiceStatus::RequiresApproval.0,`. `objc2-service-management` declares them in `SMAppService.rs` lines 38-44: `pub const NotRegistered: Self = Self(0);`, `Enabled ... Self(1)`, `RequiresApproval ... Self(2)`, `NotFound ... Self(3)`. These values match the SDK header, `SMAppService.h` lines 30-35: `SMAppServiceStatusNotRegistered, SMAppServiceStatusEnabled, SMAppServiceStatusRequiresApproval, SMAppServiceStatusNotFound,`.

Apple's meaning of each status:

- `notRegistered`: "The service hasn't registered with the Service Management framework, or the service attempted to reregister after it was already registered." ([Apple, Status.notRegistered](https://developer.apple.com/documentation/servicemanagement/smappservice/status-swift.enum/notregistered))
- `enabled`: "The service has been successfully registered and is eligible to run." ([Apple, Status.enabled](https://developer.apple.com/documentation/servicemanagement/smappservice/status-swift.enum/enabled))
- `requiresApproval`: "the user needs to take action in System Settings before the service is eligible to run. The framework also returns this status if the user revokes consent for the service to run in System Settings." ([Apple, Status.requiresApproval](https://developer.apple.com/documentation/servicemanagement/smappservice/status-swift.enum/requiresapproval))
- `notFound`: "An error occurred and the framework couldn't find this service." ([Apple, Status.notFound](https://developer.apple.com/documentation/servicemanagement/smappservice/status-swift.enum/notfound))

Observed on this Mac: a bundle that never registered reports `notFound`, not `notRegistered`. A throwaway app `T137Probe.app`, bundle id `com.example.t137-probe`, ad-hoc signed and run from a temp folder with `open`, printed `mainApp.status=3` in both `applicationWillFinishLaunching` and `applicationDidFinishLaunching`. The probe is described in the appendix. So #146 cannot read `notFound` as "the app must run from `/Applications`". It is also what a fresh install shows before the first toggle. Whether `/Applications/SoulSync.app` also reports `notFound` before its first registration is unconfirmed: the probe never ran under the installed app's bundle id. The owner's first look at the toggle confirms it.

The register and unregister errors #146 must handle, from Apple:

- `register()`: "If the service is already registered, this method returns kSMErrorAlreadyRegistered. If the service isn't approved by the user, this method returns kSMErrorLaunchDeniedByUser." ([Apple, register()](https://developer.apple.com/documentation/servicemanagement/smappservice/register()))
- `SMAppService.h` line 168 adds: "If the app bundle is not properly code signed, this API will return error kSMErrorInvalidSignature".
- `unregister()`: "If the service is already unregistered, this method returns kSMErrorJobNotFound." ([Apple, unregister()](https://developer.apple.com/documentation/servicemanagement/smappservice/unregister()))

### 1.3 How a login launch starts without a window

`SMAppService.mainApp` takes no arguments: its declaration is `class var mainApp: SMAppService { get }`, and Apple's whole discussion is "Use this SMAppService to configure the main app to launch at login." ([Apple, mainApp](https://developer.apple.com/documentation/servicemanagement/smappservice/mainapp)). Two documented ways remain. This note picks the first.

**Way A, picked: register `mainApp` and detect the login launch inside the app.**

macOS marks a login launch in the launch Apple event. The SDK header `AE.framework/Headers/AERegistry.h` line 1045 says: `keyAELaunchedAsLogInItem = 'lgit', /* If present in a kAEOpenApplication event, application was launched as a login item and probably shouldn't open up untitled documents, etc. Mac OS X 10.4 and later. */`

The app reads that event through `NSAppleEventManager.currentAppleEvent`. Apple says it "Returns the descriptor for currentAppleEvent if an Apple event is being handled on the current thread" and returns `nil` otherwise ([Apple, currentAppleEvent](https://developer.apple.com/documentation/foundation/nsappleeventmanager/currentappleevent)). The read must therefore happen while AppKit handles the open-application event.

Tauri's `setup` closure runs inside that window:

- tao 0.38.0 calls `AppState::launched(self)` from `applicationDidFinishLaunching:` ([`src/platform_impl/macos/app_delegate.rs`](https://docs.rs/crate/tao/0.38.0/source/src/platform_impl/macos/app_delegate.rs) lines 69-72). `launched` sends `Event::NewEvents(StartCause::Init)` synchronously ([`src/platform_impl/macos/app_state.rs`](https://docs.rs/crate/tao/0.38.0/source/src/platform_impl/macos/app_state.rs) lines 283-305).
- tauri-runtime-wry 2.13.0 turns that event into `RunEvent::Ready`: `Event::NewEvents(StartCause::Init) => { callback(RunEvent::Ready); }` ([`src/lib.rs`](https://docs.rs/crate/tauri-runtime-wry/2.13.0/source/src/lib.rs) lines 4312-4313).
- tauri 2.13.0 runs `setup` on `Ready`: `RuntimeRunEvent::Ready => { if let Err(e) = setup(&mut self) {` ([`src/app.rs`](https://docs.rs/crate/tauri/2.13.0/source/src/app.rs) lines 1532-1533).

The probe showed the event is readable there. Launched with `open`, it printed `currentAppleEvent=nil` in `applicationWillFinishLaunching` and `currentAppleEvent class=aevt id=oapp keyAEPropData=(none) isLoginItem=0` in `applicationDidFinishLaunching`. The unbundled binary printed the same `oapp` line. A Rust scratch binary built with `objc2-foundation` features `NSAppleEventManager` and `NSAppleEventDescriptor` compiled and read `currentAppleEvent()` without `unsafe`.

How #146 tells a login launch from a normal one: in `setup`, synchronously, read `NSAppleEventManager::sharedAppleEventManager().currentAppleEvent()`. It is a login launch when the event's class is `kCoreEventClass` (`'aevt'`), its ID is `kAEOpenApplication` (`'oapp'`), and `paramDescriptorForKeyword(keyAEPropData)` has the enum code `keyAELaunchedAsLogInItem` (`'lgit'`). A login launch then starts in the closed window state, like `--background`. Any other launch, including a missing event, is a normal launch. The read cannot move to `main()` before the event loop, to a spawned task or to a later event, because the event is `nil` outside the handler.

Unconfirmed: that a login launch by `SMAppService.mainApp` carries `'lgit'`. Apple documents the key for login items in general but no page ties it to `mainApp`. Confirming it needs a real login item, which this research may not register. #146 should log one line at startup that says whether the login launch flag was found. The owner's test after turning on "Open at login" and logging in again then confirms or refutes it from `engine.log`. If the flag is missing, the failure is mild: the window opens at login, and the app works.

Why way A wins over a launch agent:

- No plist and no bundle change. `bundle.macOS.files` stays as it is.
- Unregister leaves the app running. Apple: "If the service corresponds to the main application, it continues running, but becomes unregistered to prevent future launches at login." ([Apple, unregister()](https://developer.apple.com/documentation/servicemanagement/smappservice/unregister()))
- Register does not start a second process. Apple: "If the service corresponds to the main application, the application launches on subsequent logins." ([Apple, register()](https://developer.apple.com/documentation/servicemanagement/smappservice/register()))
- No rule asks a `mainApp` registration to be redone after a rebuild. The agent rule in 1.4 does.

**Way B, rejected: a launch agent registered with `SMAppService.agent(plistName:)`.**

What it would need, all documented:

- The plist sits in `SoulSync.app/Contents/Library/LaunchAgents/`. Apple: "The property list name must correspond to a property list in the calling app's Contents/Library/LaunchAgents directory." ([Apple, agent(plistName:)](https://developer.apple.com/documentation/servicemanagement/smappservice/agent(plistname:)))
- It names the binary with `BundleProgram`. `launchd.plist(5)`: "This key maps to the first argument of execv(3) and is an app-bundle relative path to the executable for the job. This key is only supported for plists that are installed using SMAppService."
- It passes the flag with `ProgramArguments`. `launchd.plist(5)`: "This key maps to the second argument of execvp(3) and specifies the argument vector to be passed to the job when a process is spawned."
- So the plist would hold `Label` `com.soulsync.desktop.login`, `BundleProgram` `Contents/MacOS/soulsync`, `ProgramArguments` `["soulsync", "--background"]`, `RunAtLoad` true, and no `KeepAlive` key.
- `KeepAlive`: "The default is false and therefore only demand will start the job." With no `KeepAlive`, launchd does not start the app again after tray Quit. `RunAtLoad`: "control whether your job is launched once at the time the job is loaded. The default is false." Without `RunAtLoad` the agent would never start at login.
- Placement: tauri-bundler 2.11.0, the version tauri-cli 2.13.0 pins with `[dependencies.tauri-bundler]` / `version = "=2.11.0"` in its `Cargo.toml` lines 269-270, and the version `webapp/package-lock.json`'s `@tauri-apps/cli` 2.13.0 runs, copies `bundle.macOS.files` into `Contents` before it signs the bundle. [`src/bundle/macos/app.rs`](https://docs.rs/crate/tauri-bundler/2.11.0/source/src/bundle/macos/app.rs) line 113 runs `copy_custom_files_to_bundle(&bundle_directory, settings)?;` and line 132 runs `sign(&keychain, sign_paths, settings)?;` after it. Lines 183-209 join each key under `Contents`. A key `Library/LaunchAgents/com.soulsync.desktop.login.plist` would land inside the bundle before signing, so the signature would cover it.
- GUI session: Apple's "Updating helper executables" page says "a LaunchAgent can provide auxiliary UI capabilities like menu bar extras". Whether an `SMAppService` agent loads in the Aqua session without `LimitLoadToSessionType` is unconfirmed.

Why it loses:

- Unregister kills the running app. Apple: "If the service corresponds to a LoginItem, LaunchAgent, or LaunchDaemon and the service is currently running it, the system terminates it." ([Apple, unregister()](https://developer.apple.com/documentation/servicemanagement/smappservice/unregister())) After a login launch the app is the agent's process, so turning the toggle off would quit SoulSync.
- Register starts the agent at once. Apple: "the LaunchAgent is immediately bootstrapped and may begin running." With `RunAtLoad` true, each toggle-on would launch a second `soulsync --background`, which the single-instance guard turns away.
- Each rebuild needs a new registration. `SMAppService.h` lines 60-62: "If an app updates either the plist or the executable for a LaunchAgent or LaunchDaemon, the SMAppService must be re-registered or it may not launch." The plan rebuilds the executable on every build.
- launchd throttles the job unless the plist sets `ProcessType`. `launchd.plist(5)`: "If left unspecified, the system will apply light resource limits to the job, throttling its CPU usage and I/O bandwidth."

### 1.4 Ad-hoc signing and rebuilds

- Apple requires a code signature and says nothing more about which kind. `SMAppService.h` line 49: "Apps that use SMAppService APIs must be code signed." Line 168: register returns `kSMErrorInvalidSignature` "If the app bundle is not properly code signed".
- The only Team Identifier rule Apple documents is for legacy plists outside the bundle: "The Team Identifier of the Program or ProgramArguments executable in the legacy property list must match that of the app bundle for the AssociatedBundleIdentifiers key." ([Apple, Updating helper executables](https://developer.apple.com/documentation/servicemanagement/updating-helper-executables-from-earlier-versions-of-macos)). It does not apply to `mainApp`.
- Unconfirmed: whether `register()` on `mainApp` accepts an ad-hoc signature with `TeamIdentifier=not set`. The probe's `status` reads worked under that signature, but status raises no error. The owner's first toggle-on confirms it: `enabled` or `requiresApproval` means accepted, error code 3 means refused.
- After a rebuild: Apple documents re-registration only for agents and daemons, quoted in 1.3. For `mainApp`, no page says what a changed ad-hoc signature does to an existing registration. Unconfirmed. The owner confirms it by installing a rebuilt `.dmg` with the toggle on and opening Settings: the status shown is the answer. An ad-hoc signature changes on every build, because its designated requirement is its code hash: `codesign -d -r-` on the probe printed `designated => cdhash H"55998af0..."`.

### 1.5 Calls from a debug build outside a bundle

- `status()` returns `notFound`, 3, and does not fail. An unbundled ObjC binary printed `bundleId=(null)` and `mainApp.status=3`, with and without an AppKit run loop. The Rust scratch binary printed `mainApp.status=3`. Both binaries are linker-signed ad-hoc: `codesign -dv` printed `flags=0x20002(adhoc,linker-signed)` and `TeamIdentifier=not set`, the same as a `cargo build` of `target/debug/soulsync`.
- `register()` and `unregister()` from `target/debug/soulsync`: unconfirmed. The brief forbids calling them, and Apple does not document the outside-a-bundle case. The spec already keeps every debug build on the recording fake, so no test or verify run reaches them.

### 1.6 Recommendation

Use `objc2-service-management` 0.3.2 directly, with `default-features = false` and features `std`, `SMAppService`, `SMErrors`, `objc2` and `objc2-foundation`. Register `SMAppService.mainApp`, and let a login launch reach the closed window state through the `keyAELaunchedAsLogInItem` check in `setup`.

Reasons:

- It adds one package. `objc2` 0.6.5 and `objc2-foundation` 0.3.2 are already locked, and `webapp/src-tauri/Cargo.toml` already depends on `objc2`, `objc2-foundation`, `objc2-app-kit` and `objc2-web-kit`.
- It exposes all four statuses and `openSystemSettingsLoginItems()`. `auto-launch` exposes neither.
- The login launch check needs `objc2-foundation`'s `NSAppleEventManager` and `NSAppleEventDescriptor` features in any case, so the whole feature stays on one binding family.
- `smappservice-rs` would work, but it adds `objc2-security`, folds unknown statuses into `NotFound`, and is a 0.1 crate from one maintainer. Its typed error enum saves about 30 lines that #146 writes anyway for `LoginItemError`.

## Question 2: does slskd report whether the listen port is reachable?

No. slskd 0.26.2 has no field that says whether peers can reach the Soulseek listen port, and Soulseek.NET 10.0.2 has no server message that checks it. #148 shows only the port forwarding note.

### 2.1 The endpoints

- `GET /api/v0/application` returns the whole application state: `return Ok(ApplicationStateMonitor.CurrentValue);` ([`ApplicationController.cs:82-86`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/Controllers/ApplicationController.cs#L82-L86)).
- `GET /api/v0/server` returns its server part: `return Ok(StateSnapshot.Value.Server);` ([`ServerController.cs:141-148`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/API/Controllers/ServerController.cs#L141-L148)).
- The state record `State` has `Version`, `PendingReconnect`, `PendingRestart`, `Server`, `ConnectionWatchdog`, `Vpn`, `Relay`, `Health`, `User`, `DistributedNetwork`, `Shares`, `Rooms` and `Users` ([`State.cs:47-61`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/State.cs#L47-L61)).
- `ServerState` has `Address`, `IPEndPoint`, `State`, `IsConnected`, `IsConnecting`, `IsLoggedIn`, `IsLoggingIn` and `IsTransitioning` ([`State.cs:91-103`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/State.cs#L91-L103)). `IPEndPoint` is the Soulseek server's address, not SoulSync's.
- The only port in the state is `VpnState.ForwardedPort`, `public int? ForwardedPort { get; init; } = null;` ([`State.cs:119`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/State.cs#L119)). It holds the port a VPN client such as Gluetun reports when the VPN integration's `PortForwarding` option is on ([`Options.cs:2449-2454`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L2449-L2454), [`Gluetun.cs:103-107`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Integrations/VPN/Clients/Gluetun.cs#L103-L107)). SoulSync runs no VPN integration, and the field says nothing about reachability.

### 2.2 The search

- `grep -rniE "reachab|portforward|CheckPort|firewall|IsListen|ListenPort|Listening|upnp"` over slskd's `src/**/*.cs` found only the listen port option `public int ListenPort { get; init; } = 50300;` ([`Options.cs:1783`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Core/Options.cs#L1783)), the startup log line `Log.Information("Listening for incoming connections on {IP}:{Port}", ...)` ([`Application.cs:467`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Application.cs#L467)), the VPN port forwarding code above and the HTTP listener logs.
- Soulseek.NET's server message enum, `MessageCode.Server`, has 91 codes ([`MessageCode.cs:227`](https://github.com/jpdillingham/Soulseek.NET/blob/94fba7d4056796af067e6d7b2a8628099723cd26/src/Messaging/MessageCode.cs#L227)). The only port message is `SetListenPort = 2`, which tells the server the port. No code asks the server to test it.
- `GET /api/v0/users/{username}/endpoint` returns the address the server holds for a user ([`UsersController.cs:85-104`](https://github.com/slskd/slskd/blob/e472ecd706050332c8615dc3b908c92afaed592c/src/slskd/Users/API/Controllers/UsersController.cs#L85-L104)). It says where peers would connect, not whether they can.

Point 2 of the ticket's question 2, how slskd computes the field and what it reports before the first check, has no answer because the field does not exist.

## Verdict

- Crate: `objc2-service-management` 0.3.2 directly, `default-features = false`, features `std`, `SMAppService`, `SMErrors`, `objc2`, `objc2-foundation`; one new package, license Zlib OR Apache-2.0 OR MIT. See 1.1, 1.2 and 1.6.
- Background behaviour at login: register `SMAppService.mainApp`, and in `setup` read `currentAppleEvent`; an `'oapp'` event whose `keyAEPropData` is `keyAELaunchedAsLogInItem` starts the app in the closed window state like `--background`. See 1.3.
- `KeepAlive` and `RunAtLoad`: not used, because way A has no plist. The rejected agent would need `RunAtLoad` true and no `KeepAlive`. See 1.3.
- Tray Quit: with `mainApp` nothing relaunches the app; Apple documents relaunch on crash or non-zero exit only for `loginItem(identifier:)` helpers. See 1.3.
- `requiresApproval`: show the message and a button that calls `openSystemSettingsLoginItems()`; treat a `kSMErrorLaunchDeniedByUser` from `register()` the same way, `kSMErrorAlreadyRegistered` as enabled, and `kSMErrorJobNotFound` from `unregister()` as not registered. See 1.2.
- `notFound`: a never-registered bundle reports it, so the toggle shows it as off and allows turning on; only a failed register is an error. See 1.2.
- The debug build's fake records every call in order: status read, register, unregister and open Login Items, with the status it answered; it can be set to answer each of the four statuses and to refuse register or unregister with a given `kSMError` code. See 1.2 and 1.5.
- Listen port state: slskd 0.26.2 does not report reachability, so #148 shows only the port forwarding note. See Question 2.
- Unconfirmed, each confirmed by the owner's test on return: the `'lgit'` flag on a `mainApp` login launch (1.3), `register()` accepting an ad-hoc signature (1.4), a rebuild's effect on an existing registration (1.4), the installed app's status before first registration (1.2), and register or unregister from an unbundled debug binary (1.5).

## Appendix: the probe

The probe was a 60-line Objective-C program built with `clang -fobjc-arc -framework AppKit -framework ServiceManagement -framework CoreServices`. It never called `register` or `unregister`. In `applicationWillFinishLaunching:` and `applicationDidFinishLaunching:` it printed:

- `[[NSBundle mainBundle] bundleIdentifier]`;
- for `[[NSAppleEventManager sharedAppleEventManager] currentAppleEvent]`, its `eventClass`, `eventID`, and the enum code of `paramDescriptorForKeyword:keyAEPropData`;
- `[[SMAppService mainAppService] status]` and `[[SMAppService agentServiceWithPlistName:@"com.example.t137-probe.agent.plist"] status]`.

It ran three ways: as a bare binary with no run loop, as a bare binary under `[NSApp run]`, and as `T137Probe.app` with bundle id `com.example.t137-probe`, `LSUIElement` true and `codesign --force --sign -`, launched with `open -W`. Output of the bundled run:

```
where=willFinishLaunching bundleId=com.example.t137-probe
currentAppleEvent=nil
mainApp.status=3
agent(com.example.t137-probe.agent.plist).status=3
where=didFinishLaunching bundleId=com.example.t137-probe
currentAppleEvent class=aevt id=oapp keyAEPropData=(none) isLoginItem=0
mainApp.status=3
agent(com.example.t137-probe.agent.plist).status=3
```

The probe and the scratch crates were deleted after the run.
