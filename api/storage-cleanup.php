<?php
require_once __DIR__ . '/upload-tasks.php';
// Shared by lazy HTTP fallback and CLI. Stable .lock inodes are never unlinked.
function cleanupRemove($path, $kind, $dryRun, &$summary) {
    $summary['would_remove_' . $kind]++;
    if ($dryRun) return true;
    if (!@unlink($path)) { $summary['failed']++; return false; }
    $summary['removed_' . $kind]++;
    return true;
}

function cleanupOldFiles($dryRun = false) {
    $summary = ['started_at' => time(), 'finished_at' => null, 'dry_run' => (bool)$dryRun,
        'success' => false, 'state' => 'failed', 'busy' => 0, 'skipped' => 0, 'failed' => 0,
        'removed_rooms' => 0, 'removed_files' => 0, 'removed_tasks' => 0,
        'would_remove_rooms' => 0, 'would_remove_files' => 0, 'would_remove_tasks' => 0];
    $gate = is_dir(ROOMS_DIR) && !is_link(ROOMS_DIR) ? @fopen(ROOMS_DIR . '/.storage.lock', 'c') : false;
    if (!$gate) { $summary['failed']++; $summary['finished_at'] = time(); return $summary; }
    if (!flock($gate, LOCK_EX | LOCK_NB)) {
        fclose($gate);
        $summary['busy']++; $summary['state'] = 'busy'; $summary['finished_at'] = time();
        return $summary;
    }
    try {
        $now = time();
        $referenced = [];
        $expiredReferences = [];
        $completeScan = true;
        $rooms = glob(ROOMS_DIR . '/*.json');
        if ($rooms === false || !is_readable(ROOMS_DIR)) { $summary['failed']++; $completeScan = false; $rooms = []; }
        foreach ($rooms as $file) {
            $room = basename($file, '.json');
            if (!preg_match('/^(?:[a-zA-Z0-9]{3,12}|[a-zA-Z]+-[a-f0-9]{6}|[a-f0-9]{16})$/D', $room) || is_link($file) || !is_file($file)) { $summary['skipped']++; continue; }
            $lock = @fopen($file . '.lock', 'c');
            if (!$lock) { $summary['failed']++; $completeScan = false; continue; }
            if (!flock($lock, LOCK_EX | LOCK_NB)) { fclose($lock); $summary['busy']++; $completeScan = false; continue; }
            try {
                $raw = @file_get_contents($file);
                $data = $raw === false ? null : json_decode($raw, true);
                if (!is_array($data) || !isset($data['files']) || !is_array($data['files'])) {
                    $summary['failed']++; $completeScan = false; continue;
                }
                $expired = isDropRoom($data) ? $now >= dropExpiresAt($data) :
                    $now - (int)($data['last_access'] ?? filemtime($file)) > FILE_TTL;
                $names = [];
                foreach ($data['files'] as $record) {
                    $info = json_decode($record['content'] ?? '', true);
                    if (is_array($info) && isset($info['filename']) && isSiteStoredFilename($info['filename'])) $names[$info['filename']] = true;
                }
                if ($expired && cleanupRemove($file, 'rooms', $dryRun, $summary)) $expiredReferences += $names;
                else { $referenced += $names; if (!$expired) $summary['skipped']++; }
            } finally { flock($lock, LOCK_UN); fclose($lock); }
        }
        if ($completeScan) {
            $files = glob(UPLOADS_DIR . '/*');
            if ($files === false || !is_dir(UPLOADS_DIR) || is_link(UPLOADS_DIR) || !is_readable(UPLOADS_DIR)) { $summary['failed']++; $files = []; }
            foreach ($files as $file) {
                $name = basename($file);
                if (!isSiteStoredFilename($name) || is_link($file) || !is_file($file) || isset($referenced[$name])) { $summary['skipped']++; continue; }
                if (isset($expiredReferences[$name]) || $now - filemtime($file) > FILE_TTL) cleanupRemove($file, 'files', $dryRun, $summary);
                else $summary['skipped']++;
            }
        } else $summary['skipped']++; // orphan deletion needs a complete reference scan
    } finally { flock($gate, LOCK_UN); fclose($gate); }
    cleanupPrivateUploadTasks($dryRun, $summary);
    $summary['finished_at'] = time();
    $summary['state'] = $summary['failed'] ? 'failed' : ($summary['busy'] ? 'busy' : 'complete');
    $summary['success'] = $summary['state'] === 'complete';
    return $summary;
}
