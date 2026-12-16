# Soonest-reset-first routing

Local addition, currently based on CLIProxyAPI v8.1.28 (d5c7cba21).
Originally written against v8.0.43 (30780351); re-applied on v8.0.52 through
v8.1.28, including the quota-availability improvements.

```yaml
routing:
  strategy: "soonest-reset-first"
  session-affinity: true
```

For eligible credentials in the highest available priority tier, spend the
account whose subscription quota resets first rather than spreading requests.
Equal reset times use stable credential-ID order. Weights do not affect this
strategy. Disabled credentials, model restrictions, retries and cooldowns keep
their existing behavior.

Within that priority tier, prefer accounts whose passive Claude/Codex headers
do not report an exhausted usage window. This avoids starting a new conversation
on an account whose five-hour budget is already full just because its weekly
reset is earliest. This is a soft preference, not a new cooldown: if every
eligible account reports exhaustion, all remain available as a last resort.
An existing affinity binding is not moved by this preference.

## Reset data

- Claude: account-wide seven-day reset; five-hour or unified reset only when
  the longer window is not reported.
- Codex: the longer of the base primary and secondary windows, regardless of
  which one is weekly. When neither window has a usable length, use the usual
  secondary window, or primary if secondary is absent. Absolute reset timestamps
  take precedence over relative seconds; relative seconds are anchored to the
  observation time, not the time of selection. Additional/model-specific and
  code-review limits are not used to rank the account-wide budget.
- Devin: weekly reset, or daily when no weekly reset is reported.

Only actual quota observations are used. OAuth token expiration, Retry-After,
and cooldown backoff are not subscription resets. An expired or malformed reset
is unknown; the selector does not invent the next reset by adding a week.
Finite fractional timestamps, delays and window lengths are supported. Signal
names are read case-insensitively; malformed, non-finite or overflowing numeric
values are ignored. Absolute timestamps must fit RFC 3339's year range.

Exhaustion is reported by Claude's account-wide 7-day, 5-hour or unified status
(`rejected`) or utilization (at least 1), or Codex's base primary/secondary usage
(at least 100%) or account-wide limit flag. A window's exhaustion hint expires
at its stated reset. With no usable reset, the hint expires five minutes after
its observation; without an observation timestamp it is not trusted. That bound
does not create a subscription reset or a scheduler retry deadline. A bare Codex
limit flag uses the earliest reported reset unless a specific window reports
exhaustion. New observation snapshots replace old ones as before.

The strategy uses existing in-memory observations from upstream responses and
quota events. It makes no additional network calls. Observations are not
persisted across restarts, and management-page usage probes do not necessarily
populate the routing snapshot. Each unknown/expired account gets one discovery
request when selected, then no more discovery preference for five minutes.
After discovery, known resets win. If none are known (including unsupported
providers), routing falls back to round-robin. Discovery can temporarily select
an account other than the earliest known reset; this prevents an unseen account
from being permanently ignored. An account can be discovered only when it is
eligible for a request; affinity can delay discovery until a new session.

With session affinity enabled, this strategy chooses the account for a new
binding; an existing conversation stays bound according to the existing
affinity policy. Disable affinity for strict per-request ordering, at the cost
of potentially losing prompt-cache reuse. Explicit pinned credentials and plugin
schedulers retain their existing precedence.

## Comparison with cliproxy-rs

Reviewed the Rust port's
[`scheduler.rs` at v0.4.1](https://github.com/vayungodara/cliproxy-rs/blob/v0.4.1/crates/cpa-server/src/scheduler.rs)
and its `soonest_reset.rs` integration tests. Adopted the ideas of soft exhaustion
ranking, independent Codex usage/reset/length parsing and finite fractional
numeric handling. This is a local Go implementation using the existing passive
observation and selection infrastructure, not a switch to the Rust proxy.

Deliberately retained stable-ID ties (drain an account rather than rotate equal
resets), the five-minute discovery retry (a failed or headerless probe must not
permanently hide an account), and existing cooldown semantics. The Rust port's
rollover-only discovery and one-hour bounded quota cooldown are not adopted.
Without a usable reset, our soft exhaustion hint is trusted for only five minutes
rather than assuming a full five-hour window.

## Custom dashboard

The custom dashboard source is `assets/management-custom.html`; its installed
copy is `~/.cli-proxy-api/static/management.html`. It supports Claude/Fable,
Codex live quota readings through credential-scoped management API calls. These
checks do not issue generation requests. Newly added supported accounts receive
one initial check without repeatedly probing on each poll.

Long model names wrap above their meters; hover or keyboard focus reveals the
full display name and model ID. Credential cards are capped at 640px, with an
independently scrollable quota list and visible account controls. Scroll position
survives polling updates.

Run the dashboard regression checks with:

```sh
node --test test/management_dashboard_test.cjs
```

Back up the installed page before copying `assets/management-custom.html` into
the private static directory. The existing `management.disable-auto-update-panel:
true` setting protects this custom page from replacement by the upstream panel
updater. Changes to the page do not require restarting the proxy; hard-refresh
the browser after installing them. Never commit private configuration, credentials
or browser storage with the dashboard source.

## Upstream Antigravity

As of the v8.1.28 source update, Antigravity uses the upstream implementation
without local provider patches. The custom effort-variant registration, related
regression tests, OpenCode namespace workaround example/test, and dashboard
Antigravity quota integration have been removed. Generic credential rendering
and any upstream-advertised management capabilities remain available.

The subsequent 2026-12-16 deployment installed the updated binary and dashboard
and removed the old `tools.opencode.` replacement block from private runtime
configuration. Antigravity now uses upstream behavior without that local rule.
The older deployment and validation records below describe historical builds.

## Local installation

The 2026-12-16 upstream update is deployed as
`8.1.28-soonest-reset-first-improved`, built with Go 1.26.12 from `6880282bb`
on top of upstream v8.1.28 (`d5c7cba21`). The installed and running binary both
have SHA-256 `0a571788466b3bcbcf057e7f5865ea0717366e9c4eee18136b43922e5beb4468`.
The previous binary, configuration, dashboard and credential-file snapshots are
preserved privately under
`~/.local/state/cliproxyapi/backups/before-v8.1.28-20261216T084233Z/`.

Keep credential backups outside the configured auth directory, including all of
its subdirectories: the token store recursively loads `.json` files. The first
deployment mistakenly put four credential snapshots under
`~/.cli-proxy-api/backups/`, creating four duplicate runtime accounts even though
the watcher startup summary reported four top-level files. After the dashboard
exposed the eight entries, the backup bundle was moved to the external path
above and the service restarted. Exactly four JSON files remain under the auth
root recursively; the original four credential files are byte-for-byte unchanged.

Deployment used atomic binary/dashboard replacement with automatic rollback on
failed health or catalog validation. The updated dashboard matches
`assets/management-custom.html` byte-for-byte, with SHA-256
`79df10d747ea567bb93fb094acee8b2e57aa60755cf8c8153a00bd46cf1508f1`.
The only semantic configuration change was removal of the old Antigravity
namespace-replacement block. Soonest-reset-first routing, one-hour affinity and
panel auto-update protection remain enabled. The service override and
package-managed binary were not changed.

The previous 2026-11-27 upstream update was deployed as
`8.1.8-soonest-reset-first-improved`, built with Go 1.26.11 from `4b118c7e`
on top of upstream v8.1.8 (`dbe641f2`). The installed and running binary both
have SHA-256 `40d256933a08fa30ded5ec4af81f579dbe59895ba7690b5265e099e6c0ed9d92`.
The previous binary and configuration are preserved as
`~/.local/bin/cli-proxy-api-reset-first.before-v8.1.8-20261127T224442Z` and
`~/.cli-proxy-api/config.yaml.before-v8.1.8-20261127T224442Z`.

v8.1.8 rewrites `config.yaml` on load: it re-indents the file to two spaces and
adds `server.server-id` (upstream `69607634`, persisted server identity). A
parsed comparison confirmed no other key was added, removed or changed. The
configuration checksum therefore changes with this upgrade; the custom dashboard
is byte-for-byte unchanged.

The 2026-11-21 upstream update is deployed as
`8.0.80-soonest-reset-first-improved`, built with Go 1.26.11 from `4cc20e04`
on top of upstream v8.0.80 (`f5c5681a`). The installed and running binary both
have SHA-256
`36e5de01940c18e1051f2a70c370dcaec36c00ab24a83afb0403ad82bcc4121d`.
The previous binary is preserved as
`~/.local/bin/cli-proxy-api-reset-first.before-v8.0.80-20261121T123044671634Z`.
Deployment used atomic replacement with automatic rollback on failed health or
catalog validation. All 68 pre-upgrade models, including all 20 standard
reasoning variants, remain in the authenticated model catalog. The configuration
and installed custom dashboard checksums are unchanged. Previous custom branches
remain available for rollback.

The previous 2026-11-21 Antigravity and dashboard update was deployed as
`8.0.69-soonest-reset-first-improved`, built with Go 1.26.11 from `c9ad9447`.
The installed and running binary both have SHA-256
`18f69d188dee1068769a209b54e89a1b931739118b381ebcece427922ec6bd43`.
The previous binary is preserved as
`~/.local/bin/cli-proxy-api-reset-first.before-antigravity-variants-20261121T121318357007Z`.
The authenticated model catalog now contains 68 models, retaining all 52 models
from immediately before deployment. All 20 account-reported standard reasoning
variants across Gemini and Claude were verified in the live catalog. The private
configuration, credentials and service override were not changed by this update.

The previous 2026-11-13 upstream update was deployed as
`8.0.69-soonest-reset-first-improved`, built with Go 1.26.11 from `21a57dec`
on top of upstream v8.0.69 (`f7ae8fee`). The installed and running binary both
have SHA-256
`3ef1a89c5c9d816a511f639becfaa33046c11da41d4fa4320dbcaa4a2f2fbee7`.
The previous binary is preserved as
`~/.local/bin/cli-proxy-api-reset-first.before-v8.0.69-20261113T081650046976Z`.
Deployment used atomic binary replacement with automatic rollback on a failed
smoke check. The private configuration, credential directory, service override
and package-managed binary are unchanged.

The previous 2026-11-09 upstream update was deployed as
`8.0.61-soonest-reset-first-improved`, built from `e1486f06` on top of upstream
v8.0.61 (`681ce41b`). The installed and running binary both have SHA-256
`2498f06f4631f0ae7ae20bbea01c3a3ddafcc0d43c6e0e27d22d077fd9b45909`.
The previous binary is preserved as
`~/.local/bin/cli-proxy-api-reset-first.before-v8.0.61-20261109T103333493357Z`.
The private configuration, credential directory, service override and packaged
binary are unchanged. Additional affinity-compatibility regression tests accompany
this deployment record.

The previous 2026-11-05 upstream update was deployed as
`8.0.57-soonest-reset-first-improved`, built from `8f96680f`. The systemd user
service runs `~/.local/bin/cli-proxy-api-reset-first` with the existing private
configuration and credential directory, unchanged by that update. At deployment,
the installed and running binary both had SHA-256
`06d5d9853a8362948ed37c18b877a94ff9fdab7063a93cea7270ac165aaf03ce`.
The previous binary is preserved as
`~/.local/bin/cli-proxy-api-reset-first.before-v8.0.57-20261105T211844319532Z`.

The previous 2026-11-04 improvements were deployed as
`8.0.52-soonest-reset-first-improved`. At that deployment the binary had SHA-256
`b8af6e80e288fb8cb0fce919dbdd80848bb93989e00634b751380089111a0728`.
The pre-upgrade binary is preserved as
`~/.local/bin/cli-proxy-api-reset-first.before-quota-improvements-20261104-160635-543514`.

Installed build source: `~/Projects/CLIProxyAPI`, branch `soonest-reset-first-v8.1.28`
(the routing addition and subsequent improvements on top of the upstream tag;
the v8.0.43 version is on branch `soonest-reset-first`).
The previous binary is kept as `~/.local/bin/cli-proxy-api-reset-first.v8.0.43`.
Custom binary: `~/.local/bin/cli-proxy-api-reset-first`.
Service override: `~/.config/systemd/user/cli-proxy-api.service.d/soonest-reset-first.conf`.
The package-managed `/usr/bin/cli-proxy-api` is not replaced. Package upgrades
will not update the custom build; update/rebuild this branch to pick up upstream
changes.

## GitHub fork and synchronization

Fork: [Siemko/CLIProxyAPI](https://github.com/Siemko/CLIProxyAPI).

- `origin`: `git@github.com:Siemko/CLIProxyAPI.git` (personal fork, push destination).
- `upstream`: `https://github.com/router-for-me/CLIProxyAPI.git` (original project).
- Current custom branch: `soonest-reset-first-v8.1.28`.
- Previous custom branch: `soonest-reset-first-v8.1.8`, preserved unchanged,
  tracking its counterpart on `origin`. Older custom branches are also preserved.
- Keep runtime configuration, client keys and OAuth credentials outside this
  repository. Publish source, tests and this operational guide only.

For future edits on the custom branch, review the diff, run the tests, commit
the intended files and `git push`. A push synchronizes source only; it does not
rebuild or restart the locally installed proxy. No unattended upstream merging
or production deployment is configured.

Build with Go 1.26.10 or newer:

To move to a newer upstream tag:

```sh
git fetch upstream --tags
git switch -c soonest-reset-first-vX.Y.Z vX.Y.Z
git cherry-pick v8.1.28..soonest-reset-first-v8.1.28
git push -u origin HEAD
```

Then build:

```sh
go test ./sdk/cliproxy/auth ./sdk/cliproxy ./internal/api/handlers/management
go build -trimpath -ldflags="-s -w -X 'main.Version=X.Y.Z-soonest-reset-first-improved' -X 'main.Commit=<sha>+local-reset-routing'" -o /tmp/opencode/cli-proxy-api-reset-first ./cmd/server
cp -p ~/.local/bin/cli-proxy-api-reset-first ~/.local/bin/cli-proxy-api-reset-first.before-$(date -u +%Y%m%dT%H%M%SZ)
install -m755 /tmp/opencode/cli-proxy-api-reset-first ~/.local/bin/cli-proxy-api-reset-first.new
mv -f ~/.local/bin/cli-proxy-api-reset-first.new ~/.local/bin/cli-proxy-api-reset-first
systemctl --user restart cli-proxy-api
```

If also backing up credential JSON files, use a private directory under
`~/.local/state/cliproxyapi/backups/`, never a child of the configured auth root.
Check the recursive credential count as well as health and models after restart.

To return to the packaged binary, first change `routing.strategy` back to
`round-robin` in `~/.cli-proxy-api/config.yaml`, then remove only the
`soonest-reset-first.conf` override, run `systemctl --user daemon-reload`, and
restart `cli-proxy-api`. Affinity settings and account credentials need no changes.

The pre-activation configuration is backed up at
`~/.cli-proxy-api/config.yaml.before-soonest-reset-first-20261026`.

## Validation

2026-12-16 v8.1.28 deployment: the candidate's config loader accepted a private
configuration copy and made no unrelated semantic changes. The restarted user
service is active with zero automatic restarts, loads all 4 credential files,
and reports the expected version and source commit. Startup logs contain no
warnings or errors. The running executable matches the validated candidate.
`/healthz`, authenticated `/v1/models` and the updated `/management.html` return
HTTP 200; all 41 pre-upgrade model IDs remain available. Unauthenticated
`/v1/models` returns HTTP 401. No generation request was used for validation.

2026-12-16 v8.1.28 source update (327 upstream commits after v8.1.8): replayed
the custom history onto the latest stable upstream tag. The old disabled-model
skip conflicted with upstream's catalog denial handling; upstream's implementation
was retained. All remaining local Antigravity support was then removed at the
user's request, including the custom dashboard integration. Antigravity provider
source and tests now match the upstream tag.

The server builds with Go 1.26.12. Custom routing, reset parsing, selector setup,
management strategy normalization and non-weighted pinning tests pass 10 runs
with the race detector. `go vet` passes for SDK auth, routing/service, config and
management packages. All 8 dashboard checks pass, including a check that
unsupported providers receive no custom live-quota probes.

The full `GOMAXPROCS=4 go test -p 1 ./...` suite is not green: both attempts
failed only in `internal/api/handlers/management/oauth_session_proxy_test.go`,
with different tests observing two unexpected direct HTTP requests. The first
failure, `TestStartOAuthV8ProxyFailuresDoNotFallbackDirectAndRedactCredentials`,
passes in isolation; the separate Antigravity project-discovery proxy test also
passes 10 isolated runs. An unmodified v8.1.28 worktree passed two separate
management-package runs and failed a third in the parallel-session proxy test
with unexpected proxy request counts. All other packages passed in the full
suite. No upstream OAuth implementation or tests were changed to hide these
intermittent failures.

The initial source update did not change runtime files or restart the service;
the separately requested deployment is recorded above.

2026-11-27 v8.1.8 upgrade (319 upstream commits after v8.0.80): all custom
commits applied; one conflict in `sdk/auth/antigravity_models.go`, where the
disabled-model skip was merged into upstream's rewritten catalog parser. Upstream
`bfed6e89` now keeps the canonical catalog when an account catalog is unknown;
the variant test was updated to assert that no variants are invented in that case.

Upstream `2f86992c` adds native Antigravity thinking-level routing. The model
lists do not collide (variants are only added when not already present), and a
request naming a variant without an explicit reasoning setting keeps that exact
ID. A request naming a variant and also carrying a different explicit reasoning
level is now switched by upstream to the matching level's variant.

The candidate builds with Go 1.26.11; custom Go files are gofmt clean and
`go vet` passed for auth, service, config, management and executor packages.
All 24 custom tests passed 10 runs with `-race`, all 10 dashboard checks passed,
and the full `GOMAXPROCS=4 go test -p 1 ./...` suite passed on the first run.
v8.1.8's config loader accepted a copy of the production configuration, keeping
soonest-reset-first, one-hour affinity and panel auto-update protection.

Before deployment the candidate ran on a separate port with a copy of the
configuration and a fake credential; the dashboard loaded, masked emails and
round-tripped the enable/disable toggle without console errors. Deployment used
atomic replacement with automatic rollback on failed health. After restart the
service is active with zero automatic restarts, runs the validated binary, loads
all 5 credential files, listens on loopback and Tailscale, and authenticated
`/v1/models` returns HTTP 200 with all 71 pre-upgrade models. The only startup
warning, `refresh_token_invalidated`, comes from the already-disabled, expired
duplicate Codex credential and predates this upgrade. No live generation request
was used for validation.

2026-11-21 v8.0.80 upgrade: all custom routing, Antigravity variant and dashboard
commits applied without conflicts. The candidate builds with Go 1.26.11, and all
19 custom Go files are gofmt clean. `go vet` passed for SDK auth, routing/service,
config and runtime executor packages. Focused reset-routing, model discovery,
variant registration and exact normal/streaming request tests passed 10 runs
with the race detector. All 10 dashboard regression checks passed.

The full Go suite passed on rerun. As in the v8.0.69 validation, the first run
hit only `TestServiceHeartbeatFailoverDoesNotDrainBlockingScope`'s one-second
replacement-subscription deadline; the separate service suite then passed, as
did the full rerun. No Home implementation or timing tests were modified locally.
A read-only test using v8.0.80's config parser accepted the actual production
configuration and retained soonest-reset-first, session affinity and custom-panel
auto-update protection without modifying the configuration file.

Upgrade verification confirmed the running executable matches the validated
candidate, the systemd user service is active with zero automatic restarts, and
authenticated `/v1/models` returns HTTP 200 with all 68 pre-upgrade models. Private
configuration and the custom dashboard are byte-for-byte unchanged. No live
generation request was used for this upgrade smoke check.

2026-11-21 Antigravity update: the full Go suite passed on rerun; the initial
run hit `TestServiceHeartbeatFailoverDoesNotDrainBlockingScope`'s one-second
replacement-subscription deadline. The separate service suite passed and no Home
implementation was changed. Focused discovery, variant registration, exact
non-streaming/streaming request construction and soonest-reset-first tests passed
10 runs with the race detector. `go vet` passed for auth and service packages.
The server was built from a clean, committed worktree.

All 10 portable dashboard regression checks passed. Chromium verified 35 actual
provider quota readings, preserved Fable display, readable model names and model-ID
tooltips, keyboard focus, viewport-contained tooltips, the 640px card height cap,
scrollable quota panels, visible controls and scroll-position retention on updates.
The installed page matches the committed asset, and automatic panel replacement
is disabled in the existing private configuration. Service verification confirmed
the correct candidate binary, zero automatic restarts, unchanged configuration
checksum and HTTP 200 from the authenticated model catalog. No live generation
request was used for validation.

2026-11-13 upstream update: all custom commits applied cleanly to v8.0.69.
The full `GOMAXPROCS=4 go test -p 1 ./...` suite passed, as did the separate
auth, service and management package run. Focused subscription-reset, routing,
pinning, alias/cooldown and affinity tests passed 10 runs with `-race`.
`go vet` passed for auth, service, config and management packages. Custom Go
changes are gofmt clean; two unrelated upstream test helpers retain their
upstream formatting rather than introducing formatting-only changes.

Additional regression coverage verifies that forced cooldowns survive disabled
ordinary cooling and configuration reloads, apply across case/thinking-suffix
variants of a model, and leave passive subscription-reset observations intact.
This runs with both bare and affinity-wrapped routing, for model- and
credential-scoped failures. Zero/large weights do not override reset ranking.
Upstream's non-weighted pinning matrix now also covers soonest-reset-first,
including mixed-provider and affinity paths.

Deployment verification: the service is active on `127.0.0.1:8317`, running the
validated clean-source candidate with zero automatic restarts and four credential
entries loaded. Authenticated `/v1/models` returned HTTP 200 with all 38 models
available before the restart. The configuration checksum is unchanged;
soonest-reset-first and one-hour session affinity remain enabled. No generation
request was issued for the smoke check. The prior custom branches remain intact.

2026-11-09 upstream update: both routing commits applied cleanly to v8.0.61.
The server builds with Go 1.26.10, all Go files are gofmt clean, and `go vet`
passes for the auth, service and config packages. Auth, service and management
package suites pass. Focused reset and routing tests pass 10 runs with `-race`,
including new regression coverage for upstream's `session-affinity-rebind-on:
never` mode and all three affinity rebind modes in runtime configuration.

The full `go test -p 1 ./...` run failed only in
`TestResponsesInterruptStopsHTTPUpstream` ("http upstream was not canceled").
Ten focused runs on untouched upstream v8.0.61 reproduced the same failure five
times. No changes were made to that unrelated test or its implementation.

Deployment verification: the service is active on `127.0.0.1:8317`, running the
validated candidate with zero automatic restarts and all four credential entries
loaded. The authenticated `/v1/models` endpoint returned HTTP 200 with all 37
previously available models. The configuration checksum is unchanged;
`soonest-reset-first` and one-hour session affinity remain enabled. The smoke
check did not issue a generation request.

2026-11-05 upstream update: both routing commits applied cleanly to v8.0.57.
The server candidate builds with Go 1.26.10; custom Go files are already gofmt
clean. The full auth and management package suites passed, and the full service
package suite passed on rerun. Focused subscription-reset and soonest-reset-first
tests passed 10 runs with `-race`.

The initial service suite hit
`TestServiceHeartbeatFailoverDoesNotDrainBlockingScope` (replacement subscription
missed its one-second deadline). The focused test passed three custom-build
reruns, while 10 runs on untouched upstream v8.0.57 reproduced the same failure
twice. No changes were made to that unrelated Home timing test or implementation.

The full `go test -p 1 ./...` run failed only in
`TestInPlaceByteWritesAreReviewed` (the new upstream `internal/kvstore/bolt_store.go`
copy is absent from its review allowlist) and
`TestResponsesInterruptStopsHTTPUpstream` (upstream cancellation timing). Both
failures were reproduced on untouched upstream v8.0.57. The service package
passed in the full run. These upstream tests and implementations are unchanged.

Deployment verification: the systemd user service is active on `127.0.0.1:8317`,
running the validated candidate with zero automatic restarts. Four credential
entries loaded; soonest-reset-first and one-hour session affinity remain enabled.
The authenticated `/v1/models` endpoint returned HTTP 200 with 37 models, retaining
all 34 models from immediately before the restart. The configuration checksum is
unchanged. No paid generation was used for this smoke check.

2026-11-04 review: the full `sdk/cliproxy/auth`, `sdk/cliproxy` and
`internal/api/handlers/management` package suites passed with `GOMAXPROCS=4`
and `-p 1`. Focused reset/selector tests passed 10 runs with `-race`.
Earlier concurrent runs encountered varying failures in unrelated service
timing/auth-sync tests; both unchanged HEAD (tested with a Go source overlay)
and the patched service package passed standalone. The server candidate builds
with Go 1.26.10. These checks use test fixtures; no live generation was performed.

Deployment verification: the service is active on `127.0.0.1:8317`, all three
credential entries loaded, `soonest-reset-first` and one-hour session affinity
remain enabled, and the authenticated `/v1/models` endpoint returned HTTP 200
with all 33 previously available models. The running executable's checksum
matches the validated candidate. No paid generation was used for this check.

Original installation validation:

The server builds, affected-package tests pass, and focused routing/alias/affinity
race tests pass. The full suite has one flaky failure,
`TestResponsesInterruptStopsHTTPUpstream` ("http upstream was not canceled");
the same failure reproduces on untouched v8.0.43. No changes were made to that
unrelated test or its implementation. After activation, the authenticated
`/v1/models` endpoint returned HTTP 200. No paid generation was used for the
live smoke check.
