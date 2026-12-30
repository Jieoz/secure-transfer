# Backend operation contract

## Request result certainty

`send-message.php` JSON and `upload.php` multipart optionally accept `request_id`
(16–128 ASCII letters/digits/underscore/hyphen). When present, `client_id` must be
valid and nonempty (existing 8–80-character client syntax). Legacy requests without
`request_id` retain their old response shape and write behavior.

Scope: **room / client_id / operation (`message` or `upload`) / request_id**.
Identical parameters replay the same business result. Different opaque bytes or
metadata return HTTP 409. Filesystem/commit failures return HTTP 5xx, never success.
Payloads remain opaque; the server does not transform them.

`api/request-receipts.php` is the single source of `REQUEST_RECEIPT_TTL` (3600
seconds) and `REQUEST_RECEIPT_LIMIT` (2048 live receipts per room). The response
includes `receipt_expires_at` (epoch seconds). Clients must stop automatic retries
after their one-hour deadline and retain the exact original bytes/parameters until
then. Expired receipts can be pruned on the next keyed write. Capacity exhaustion
rejects a new key with HTTP 429; it never evicts a live receipt. Existing keys still
replay at capacity. Whole-room expiry ends the retry guarantee.

Receipts contain only a business-parameter fingerprint, result and expiry; they are
atomically written in the room JSON with the record, not copied into public history.
Clear retains receipts. After clear/consume, a replay returns the original ID and
`request_state: removed`, never recreating the removed content. A committed result
uses `request_state: committed`.

`GET api/request-status.php?room=...&client_id=...&request_id=...&operation=message|upload`
returns `success: true, data: {state: committed|removed|missing, result: {...}|null}`.
It suppresses lazy cleanup before loading config, uses existing lifecycle and room
locks in shared mode, and never touches activity or creates a room/lock file. A
legacy room without stable lock files returns a storage error rather than an unsafe
snapshot. Invalid parameters are HTTP 400; unreadable/corrupt storage is HTTP 500.

Reuse: existing `withRoomLock`, atomic `saveRoomData`, `saveUploadedPayload` and
resumable upload receipts. Conflict/replay semantics follow the official Stripe
idempotent-request documentation checked by the parent task; no external source or
new dependency is copied. Large-upload task behavior remains on the original path.

## Scheduled cleanup

```
php bin/cleanup.php --dry-run --json
php bin/cleanup.php --json
```

The CLI and 10% lazy fallback call the **same** `cleanupOldFiles` implementation.
Only expired rooms, their unreferenced files, recognized aged orphans and this
site's expired private tasks are eligible. Active room references and active tasks
are retained. Partial reference scans disable orphan-file deletion. Stable
`.storage.lock`, room `.json.lock` and `.tasks.lock` inodes are never unlinked.
CLI is rejected over HTTP. No scheduler is installed by this repository.

JSON always contains real `started_at`/`finished_at` epoch seconds, `success`,
`state`, `dry_run`, `busy`, `skipped`, `failed`, and `removed_*`/`would_remove_*`
counters. `tasks` counters count physical task-state/part/temporary files, not
logical sessions. Exit 0 means a completed scan (including dry-run), 1 means failure,
2 means lock contention (not success), and 64 means invalid CLI options.

Run as the PHP-FPM site's filesystem user, using the **same PHP binary, ini and
TMPDIR/private temp namespace** as the site. `sys_get_temp_dir()` and the resolved
site webroot derive the existing private task path; do not select another site's
path or globally scan temporary storage. The cron example is a template, not an
installer. A supervisor may atomically save stdout as last-summary only after the
PHP process exits; preserve nonzero exit codes and do not replace them with `mv`'s
exit code. No service restart is required.

## Local regression

```
HERMES_PID_TEST=1 python3 -m unittest discover -s tests -v
PHP_CMD=/usr/bin/php7.0 HERMES_PID_TEST=1 python3 -m unittest discover -s tests -v
```

Only the first command was run here (PHP 7.4.3). PHP 7.0 is not installed locally;
the second command is for the parent's isolated target-runtime lane. Tests copy
only `api/` and `bin/` to newly created disposable storage, bind loopback PHP
servers, set private TMPDIR, and terminate/wait every server before cleanup.
