<?php
// CLI only. Configure the same TMPDIR as PHP-FPM to include unfinished uploads.
if (PHP_SAPI !== 'cli') { http_response_code(404); exit(); }
$dryRun = false;
foreach (array_slice($argv, 1) as $argument) {
    if ($argument === '--dry-run') $dryRun = true;
    elseif ($argument !== '--json') {
        fwrite(STDERR, "Usage: php bin/cleanup.php [--dry-run] [--json]\n");
        exit(64);
    }
}
define('CIPHEROOM_READ_ONLY_LIFECYCLE', true);
require_once __DIR__ . '/../api/config.php';
$summary = cleanupOldFiles($dryRun);
echo json_encode($summary, JSON_UNESCAPED_UNICODE) . "\n";
exit($summary['failed'] ? 1 : ($summary['busy'] ? 2 : 0));
