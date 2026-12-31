# Regression tests

## Run locally (same entry point as CI)

Requirements: PHP CLI, Python 3.11+, Node.js 24 LTS and npm. Node is **test-only**;
Cipheroom remains a static/PHP application and requires no production Node service.

```sh
npm ci --ignore-scripts
npx --no-install playwright install --with-deps chromium
python3 scripts/test-all.py
```

`npm test` runs that same Python entry point. Direct development dependencies are
Playwright 1.66.1 and `@axe-core/playwright` 4.14.1, pinned exactly with integrity
hashes in the lockfile. These provide browser automation and accessibility checks.
`libsodium` and `libsodium-wrappers` are pinned to 0.9.0. The application serves
local bundles, not npm or a CDN. `node scripts/check-stream-vendor.cjs` checks
the vendored bytes, notices and dependency pins against the installed packages.
No npm packages are needed for the backend or Python checks. `PHP_CMD` optionally
selects another PHP executable. An existing compatible browser installation can be
used with `PLAYWRIGHT_CHROMIUM_EXECUTABLE`; `PLAYWRIGHT_MODULE` optionally selects an
already-installed Playwright module. Neither override is necessary in CI.

## Runner contract

The runner executes all eleven scenarios in `tests/backend-regression.py`, discovers
all `tests/test_*.py` via stdlib unittest, runs the PHP browser journeys against
separate disposable servers, and then executes all standalone `tests/*.cjs` directly
with Node. Each command must exit zero. A required-file manifest also requires
`test_api_idempotency.py`, `test_cleanup.py`, and `frontend-reliability.cjs`;
missing integration lanes produce exit **2**, not a successful skip. Available
checks still run to expose real failures in partial checkouts. Test failure exits 1.
There is no CI switch that bypasses a required lane.
The shared runner explicitly enables the frontend browser/axe case. It uses the
same project-local dependencies as the real-PHP browser suite, requires no Git
history, and writes screenshots only to a disposable directory unless
`CIPHEROOM_QA_SCREENSHOTS` selects an explicit output directory.

Every file named in `PHP_BROWSER` receives
`CIPHEROOM_TEST_URL` and `CIPHEROOM_TEST_ROOT` only from the runner; the URL must be
an explicitly validated dynamic loopback origin, never a production URL.

## Isolation and coverage

All PHP HTTP writes operate in `tempfile.TemporaryDirectory` code copies. Runtime
`rooms/` and `uploads/` start empty; private temporary upload storage is outside
the served directory. Source runtime directories are never read or copied.
Servers bind only dynamically allocated `127.0.0.1` ports and terminate in
`finally`/context-manager cleanup, including failing assertions. Python HTTP
clients disable environment proxy discovery; browser requests outside the local
origin are blocked in integration fixtures. Browser fixtures copy the runtime
assets byte-for-byte and exercise the client through their public interfaces.

Coverage includes resumable byte-exact transfer and duplicate completion,
metadata/chunk validation, private task identity/cancel/expiry, lifecycle cleanup,
legacy upload compatibility, crash-receipt recovery, two-process chunk/completion
serialization, room-lock/ping semantics, monotonic IDs across consume and repeated
clear, and late-join visibility after clear. The browser suite covers real
late-join bidirectional polling, room switching and refresh, polluted local
baseline recovery, real file-input upload plus user-facing byte-exact download,
clear-epoch polling, IME admission, and runtime errors.

`test_assets.py` parses the current `index.html` resource URLs, requires the full
canonical app/QR/workspace/CSS, credential, stream and vendor set, and compares
each served asset byte-for-byte with its canonical source. It also checks load
order and notices. It neither hardcodes an asset version nor depends
on retaining previous asset directories. Updating root JS while HTML serves an
old copy fails this gate.

To publish edited runtime sources, run `python3 scripts/sync-assets.py cipheroom-YYYYMMDD-vN`
with a **new** dated generation and then run the full suite. Never edit a directory
already delivered to browsers. The previous generation remains usable by cached pages.

New-room tests use synthetic markers only. The key lifecycle suite exercises
session, remember, explicit forget, invitation and legacy compatibility behavior.
The stream suite checks IndexedDB persistence over a reload, byte-exact downloads,
cancellation and cleanup. The quota case injects a storage error, not a full disk.
The integrated client journey checks actual PHP responses and browser transfers;
Lite separately checks refusal of encrypted rooms and exchanges messages in both
new compatibility rooms and pre-mode rooms explicitly set to plaintext.
The upgrade case replays a v1.4 pending create after a lost response and verifies
that the original room instance is unlocked, not replaced with a new number.
`test_compat_api.py` ages the manual reader's last contact in a disposable room,
triggers a peer heartbeat, and submits the original HTML refresh form. It checks
visibility after joining, file bytes, online presence, removal and expiry. It
also checks reuse of expired delivery numbers before the next cleanup sweep.
`pairing.cjs` starts independent browser profiles and copies only the grouped digits
visible at 320px. It checks denial, retry, approval, a separate locked address,
cross-device encrypted messages and a reload. `test_pair_api.py` exercises mailbox
expiry, room binding, cancellation, replay and clear. `spoken-ui.cjs`,
`old-browser.cjs` and `test_compat_api.py` cover the modern and reduced interfaces,
room modes and temporary delivery. `cross-edition.cjs` starts all clients from the
same site root, then transfers files and messages between the full and reduced
clients and downloads a single delivery after the sender closes. Disabling scripts or browser APIs in Chromium
is a capability test, not evidence of HTTPS or book support on physical e-readers.
These tests are not a cryptographic audit or a throughput benchmark.

The clear-watermark mutation control changes **only a disposable copy** to reset
its watermark to zero, recreating the historical clear regression. The exact same
real-endpoint assertion must reject the mutant (next ID 1 rather than 10), while
passing on the unchanged application. Unexpected mutation-target drift fails.

## CI boundaries

GitHub-hosted Ubuntu runs PHP 7.4 and 8.3 with Python 3.12 and Node 24. PHP 7.0
compatibility on the actual target remains a separate deployment acceptance check;
this CI does not claim to emulate it. Actions are pinned to immutable commit SHAs
from their current stable releases. The workflow has only `contents: read`, no
secrets, no stored checkout credentials, and no deploy/release steps. It triggers
on branch pushes and pull requests, **not tag pushes**. A locally passing suite
is not evidence that GitHub-hosted jobs have already executed.

## Reused regression sources

The backend scenarios preserve the project's existing `backend-tests.py` /
`backend-regression.py` real-PHP tests. Sequence cases are adapted from the
existing `sequence-checks.py`; browser cases reuse the existing
`app-regression.cjs` and asymmetric-delivery `repro.cjs` / `recovery.cjs` behaviors.
These are the project's existing task-authored tests, not copied third-party
implementation code. Internal reports, screenshots, remote hosts, device bridges,
and deployment logic are deliberately excluded.
