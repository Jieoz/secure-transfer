<?php
// Same private namespace and task lock as resumable-upload.php, shared by CLI/lazy cleanup.
function privateUploadDirectory($create = false) {
    $webroot = realpath(dirname(__DIR__));
    $private = rtrim(sys_get_temp_dir(), '/') . '/cipheroom-resumable-' . substr(hash('sha256', $webroot), 0, 20);
    if (!file_exists($private) && !is_link($private) && !$create) return null;
    if (is_link($private) || (!is_dir($private) && (!$create || (!@mkdir($private, 0700, true) && !is_dir($private))))) throw new RuntimeException('无法创建私有上传目录', 500);
    $resolved = realpath($private);
    if ($resolved === false || $resolved === $webroot || strpos($resolved . '/', $webroot . '/') === 0 || (fileperms($private) & 0077)) throw new RuntimeException('上传临时目录不安全', 500);
    return $private;
}

function cleanupUploadTasksLocked($private, $dryRun, &$summary, $room = null, $clientId = null) {
    $now = time();
    $active = [];
    $planned = [];
    $counts = ['active' => 0, 'client' => 0];
    $states = glob($private . '/*.json');
    if ($states === false) { $summary['failed']++; return $counts; }
    foreach ($states as $path) {
        $id = basename($path, '.json');
        if (!preg_match('/^[a-f0-9]{64}$/D', $id) || is_link($path) || !is_file($path)) { $summary['skipped']++; continue; }
        $raw = @file_get_contents($path);
        if ($raw === false) { $summary['failed']++; continue; }
        $task = json_decode($raw, true);
        if (!is_array($task) || (int)($task['expires_at'] ?? 0) <= $now) {
            $part = $private . '/' . $id . '.part';
            if (is_file($part) && !is_link($part) && !cleanupRemove($part, 'tasks', $dryRun, $summary)) continue;
            cleanupRemove($path, 'tasks', $dryRun, $summary);
            $planned[$part] = true;
        } else {
            $active[$id] = true;
            $summary['skipped']++;
            if (empty($task['complete']) && empty($task['cancelled'])) {
                $counts['active']++;
                if (($task['room'] ?? null) === $room && ($task['client_id'] ?? null) === $clientId) $counts['client']++;
            }
        }
    }
    // Recover only recognized, aged crash leftovers; preserve active task payloads.
    $leftovers = array_merge(glob($private . '/*.part') ?: [], glob($private . '/.state-*') ?: []);
    foreach ($leftovers as $path) {
        $base = basename($path);
        if (is_link($path) || !is_file($path) || isset($active[basename($path, '.part')])) continue;
        if ($dryRun && isset($planned[$path])) continue;
        if ((preg_match('/^[a-f0-9]{64}\.part$/D', $base) || strpos($base, '.state-') === 0) && $now - filemtime($path) > FILE_TTL) cleanupRemove($path, 'tasks', $dryRun, $summary);
    }
    return $counts;
}

function cleanupPrivateUploadTasks($dryRun, &$summary) {
    try { $private = privateUploadDirectory(false); }
    catch (Exception $e) { $summary['failed']++; return; }
    if ($private === null) return;
    $gate = @fopen($private . '/.tasks.lock', 'c');
    if (!$gate) { $summary['failed']++; return; }
    @chmod($private . '/.tasks.lock', 0600);
    if (!flock($gate, LOCK_EX | LOCK_NB)) { fclose($gate); $summary['busy']++; return; }
    try { cleanupUploadTasksLocked($private, $dryRun, $summary); }
    finally { flock($gate, LOCK_UN); fclose($gate); }
}
