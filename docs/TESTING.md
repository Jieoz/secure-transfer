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
No npm packages are needed for the backend or Python checks. `PHP_CMD` optionally
selects another PHP executable. An existing compatible browser installation can be
used with `PLAYWRIGHT_CHROMIUM_EXECUTABLE`; `PLAYWRIGHT_MODULE` optionally selects an
already-installed Playwright module. Neither override is necessary in CI.

## Runner contract

The runner executes all eleven scenarios in `tests/backend-regression.py`, discovers
all `tests/test_*.py` via stdlib unittest, runs `tests/browser-core.cjs` against its
own disposable PHP server, and then executes every other `tests/*.cjs` directly
with Node. Each command must exit zero. A required-file manifest also requires
`test_api_idempotency.py`, `test_cleanup.py`, and `frontend-reliability.cjs`;
missing integration lanes produce exit **2**, not a successful skip. Available
checks still run to expose real failures in partial checkouts. Test failure exits 1.
There is no CI switch that bypasses a required lane.
The shared runner explicitly enables the frontend browser/axe case. It uses the
same project-local dependencies as the real-PHP browser suite, requires no Git
history, and writes screenshots only to a disposable directory unless
`CIPHEROOM_QA_SCREENSHOTS` selects an explicit output directory.

Direct Node regression files other than `browser-core.cjs` must be standalone
(they can start their own isolated fixture). The core browser receives
`CIPHEROOM_TEST_URL` and `CIPHEROOM_TEST_ROOT` only from the runner; the URL must be
an explicitly validated dynamic loopback origin, never a production URL.

## Isolation and coverage

All PHP HTTP writes operate in `tempfile.TemporaryDirectory` code copies. Runtime
`rooms/` and `uploads/` start empty; private temporary upload storage is outside
the served directory. Source runtime directories are never read or copied.
Servers bind only dynamically allocated `127.0.0.1` ports and terminate in
`finally`/context-manager cleanup, including failing assertions. Python HTTP
clients disable environment proxy discovery; browser requests outside the local
origin are aborted. The tests never read `crypto.js`; browser fixtures copy it
byte-for-byte as an application asset and exercise ordinary client operations.

Coverage includes resumable byte-exact transfer and duplicate completion,
metadata/chunk validation, private task identity/cancel/expiry, lifecycle cleanup,
legacy upload compatibility, crash-receipt recovery, two-process chunk/completion
serialization, room-lock/ping semantics, monotonic IDs across consume and repeated
clear, and late-join visibility after clear. The browser suite covers real
late-join bidirectional polling, room switching and refresh, polluted local
baseline recovery, real file-input upload plus user-facing byte-exact download,
clear-epoch polling, IME admission, and runtime errors.

`test_assets.py` parses the current `index.html` resource URLs, requires the full
canonical app/QR/workspace/CSS set, and compares each served asset byte-for-byte
with its root canonical source. It neither hardcodes an asset version nor depends
on retaining previous asset directories. Updating root JS while HTML serves an
old copy fails this gate.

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
