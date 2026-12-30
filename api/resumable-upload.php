<?php
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/upload-storage.php';

// Opaque-byte transport only. Payload contents and existing client format are not inspected.
function transferError($message, $status = 400) {
    http_response_code($status);
    respond(false, null, $message);
}
function transferInteger($value, $maximum) {
    return is_string($value) && preg_match('/^(0|[1-9][0-9]{0,10})$/D', $value) && (float)$value <= $maximum;
}
function transferWriteState($path, $state) {
    $json = json_encode($state, JSON_UNESCAPED_UNICODE);
    if ($json === false) transferError('上传信息无效');
    $temporary = @tempnam(dirname($path), '.state-');
    if ($temporary === false) transferError('无法保存上传状态', 500);
    @chmod($temporary, 0600);
    // Suppress raw filesystem warnings: paths contain the private task credential.
    if (@file_put_contents($temporary, $json) !== strlen($json) || !@rename($temporary, $path)) {
        @unlink($temporary);
        transferError('无法保存上传状态', 500);
    }
}
function transferData($id, $state) {
    $data = ['upload_id' => $id, 'offset' => $state['offset'], 'chunk_size' => 2 * 1024 * 1024,
        'expires_at' => $state['expires_at'], 'complete' => !empty($state['complete'])];
    if (!empty($state['complete'])) $data['result'] = $state['result'];
    return $data;
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') transferError('只支持POST请求', 405);
foreach (['action', 'room', 'client_id', 'upload_id'] as $key) {
    if (isset($_POST[$key]) && !is_string($_POST[$key])) transferError('请求参数无效');
}
$action = $_POST['action'] ?? '';
$room = $_POST['room'] ?? '';
$clientId = sanitizeClientId($_POST['client_id'] ?? '');
validateRoom($room);
if ($clientId === '') transferError('缺少或无效的client_id');
if (!in_array($action, ['init', 'status', 'chunk', 'complete', 'cancel'], true)) transferError('上传操作无效');

// TMPDIR must resolve outside this site's webroot; directory and state are private.
$webroot = realpath(dirname(__DIR__));
$private = rtrim(sys_get_temp_dir(), '/') . '/cipheroom-resumable-' . substr(hash('sha256', $webroot), 0, 20);
if (is_link($private) || (!is_dir($private) && !@mkdir($private, 0700, true))) transferError('无法创建私有上传目录', 500);
$resolved = realpath($private);
if ($resolved === false || $resolved === $webroot || strpos($resolved . '/', $webroot . '/') === 0 || (fileperms($private) & 0077)) transferError('上传临时目录不安全', 500);
// A single stable lock also makes expiry deletion safe; no per-task lock-file leaks.
$gate = fopen($private . '/.tasks.lock', 'c');
if (!$gate) transferError('无法锁定上传任务', 500);
@chmod($private . '/.tasks.lock', 0600);
if (!flock($gate, LOCK_EX)) transferError('无法锁定上传任务', 500);

$now = time();
$activeTasks = 0;
$clientTasks = 0;
foreach (glob($private . '/*.json') as $path) {
    $taskId = basename($path, '.json');
    if (!preg_match('/^[a-f0-9]{64}$/D', $taskId) || is_link($path) || !is_file($path)) continue;
    $task = json_decode(@file_get_contents($path), true);
    if (!is_array($task) || (int)($task['expires_at'] ?? 0) <= $now) {
        @unlink($private . '/' . $taskId . '.part');
        @unlink($path);
    } elseif (empty($task['complete']) && empty($task['cancelled'])) {
        $activeTasks++;
        if ($task['room'] === $room && $task['client_id'] === $clientId) $clientTasks++;
    }
}
// Recover process-crash leftovers without creating an unbounded second payload store.
foreach (array_merge(glob($private . '/*.part'), glob($private . '/.state-*')) as $path) {
    $base = basename($path);
    if (is_link($path) || !is_file($path)) continue;
    if ((preg_match('/^[a-f0-9]{64}\.part$/D', $base) || strpos($base, '.state-') === 0) && $now - filemtime($path) > FILE_TTL) @unlink($path);
}

if ($action === 'init') {
    foreach (['size', 'file_name', 'file_type', 'encrypted', 'originalName', 'originalType', 'originalSize', 'isVoice', 'voiceDuration', 'voiceMime'] as $key) {
        if (isset($_POST[$key]) && (!is_string($_POST[$key]) || strlen($_POST[$key]) > 512 || strpos($_POST[$key], "\0") !== false)) transferError('上传元数据无效');
    }
    if (!transferInteger($_POST['size'] ?? '', MAX_FILE_SIZE)) transferError('文件大小无效或超过 500MB');
    if (!isset($_POST['file_name']) || trim($_POST['file_name']) === '' || !isset($_POST['file_type'])) transferError('缺少文件名或类型');
    if (isset($_POST['originalSize']) && !transferInteger($_POST['originalSize'], MAX_FILE_SIZE)) transferError('原始文件大小无效');
    if (isset($_POST['voiceDuration']) && (!is_numeric($_POST['voiceDuration']) || !is_finite((float)$_POST['voiceDuration']) || (float)$_POST['voiceDuration'] < 0)) transferError('语音时长无效');
    $metadata = uploadMetadata(['name' => $_POST['file_name'], 'type' => $_POST['file_type'], 'size' => (int)$_POST['size']], $_POST);
    if (isset($metadata['error'])) transferError($metadata['error']);
    $known = withRoomLock($room, function ($data) use ($clientId) {
        return [$data, isKnownClient($data, $clientId)];
    });
    if (!$known['success']) transferError('无法读取房间', 500);
    if (!$known['data']) transferError('未登记的客户端不能上传文件', 403);
    if ($activeTasks >= 128 || $clientTasks >= 8) transferError('待上传任务过多，请取消或稍后重试', 429);
    $id = bin2hex(random_bytes(32));
    $state = ['room' => $room, 'client_id' => $clientId, 'size' => (int)$_POST['size'], 'offset' => 0,
        'metadata' => $metadata, 'filename' => newStoredFilename($metadata['name']),
        'expires_at' => $now + FILE_TTL, 'complete' => false, 'cancelled' => false];
    $part = @fopen($private . '/' . $id . '.part', 'x+b');
    if (!$part) transferError('无法创建上传任务', 500);
    @chmod($private . '/' . $id . '.part', 0600);
    fclose($part);
    transferWriteState($private . '/' . $id . '.json', $state);
    respond(true, transferData($id, $state));
}

$id = $_POST['upload_id'] ?? '';
if (!preg_match('/^[a-f0-9]{64}$/D', $id)) transferError('上传任务不存在或已过期', 404);
$path = $private . '/' . $id . '.json';
$partPath = $private . '/' . $id . '.part';
if (!is_file($path) || is_link($path)) transferError('上传任务不存在或已过期', 404);
$state = json_decode(@file_get_contents($path), true);
if (!is_array($state) || $state['room'] !== $room || $state['client_id'] !== $clientId) transferError('上传任务不存在或已过期', 404);
if (!empty($state['cancelled'])) transferError('上传任务已取消', 410);
// Recheck existing membership without adding any new permission mechanism.
$check = withRoomLock($room, function ($data) use ($clientId, $id) {
    return [$data, ['known' => isKnownClient($data, $clientId), 'receipt' => findUploadReceipt($data, $id)]];
});
if (!$check['success']) transferError('无法读取房间', 500);
if (!$check['data']['known']) transferError('未登记的客户端不能上传文件', 403);
if (empty($state['complete']) && $check['data']['receipt'] !== null) {
    // Room commit is authoritative after a crash/lost response before task receipt write.
    $state['complete'] = true;
    $state['offset'] = $state['size'];
    $state['result'] = $check['data']['receipt'];
    transferWriteState($path, $state);
    @unlink($partPath);
}
if ($action === 'cancel') {
    if (empty($state['complete'])) {
        $state['cancelled'] = true;
        @unlink($partPath);
        // A pre-history crash may have already moved the payload.
        $pendingPath = UPLOADS_DIR . '/' . $state['filename'];
        if (is_file($pendingPath) && !is_link($pendingPath)) @unlink($pendingPath);
        transferWriteState($path, $state);
    }
    respond(true, transferData($id, $state));
}
if (!empty($state['complete'])) {
    if ($action === 'complete') respond(true, $state['result']);
    if ($action === 'chunk') transferError('上传已经完成', 409);
    respond(true, transferData($id, $state));
}
// Truncate unacknowledged bytes left by a process crash during chunk append.
if (is_file($partPath) && !is_link($partPath)) {
    clearstatcache(true, $partPath);
    if (filesize($partPath) > $state['offset']) {
        $partial = @fopen($partPath, 'r+b');
        if (!$partial || !@ftruncate($partial, $state['offset'])) transferError('无法恢复上传状态', 500);
        fclose($partial);
        clearstatcache(true, $partPath);
    }
}
if ($action === 'status') respond(true, transferData($id, $state));
if ($action === 'chunk') {
    if (!transferInteger($_POST['offset'] ?? '', MAX_FILE_SIZE) || (int)$_POST['offset'] !== $state['offset']) transferError('上传偏移冲突，请查询状态后重试', 409);
    $file = $_FILES['file'] ?? null;
    $expected = min(2 * 1024 * 1024, $state['size'] - $state['offset']);
    if (!is_array($file) || $file['error'] !== UPLOAD_ERR_OK || !is_uploaded_file($file['tmp_name']) || $expected <= 0 || (int)$file['size'] !== $expected) transferError('上传分块大小无效');
    if (!is_file($partPath) || is_link($partPath) || filesize($partPath) !== $state['offset']) transferError('上传数据不可用', 409);
    $output = @fopen($partPath, 'r+b');
    $input = @fopen($file['tmp_name'], 'rb');
    if (!$output || !$input) transferError('无法写入分块', 500);
    fseek($output, $state['offset']);
    $written = stream_copy_to_stream($input, $output, $expected);
    fclose($input);
    if ($written !== $expected || !fflush($output)) {
        ftruncate($output, $state['offset']);
        fclose($output);
        transferError('分块保存失败', 500);
    }
    fclose($output);
    $state['offset'] += $expected;
    transferWriteState($path, $state);
    respond(true, transferData($id, $state));
}
if ($state['offset'] !== $state['size']) transferError('文件尚未上传完成', 409);
$payloadPath = is_file($partPath) ? $partPath : UPLOADS_DIR . '/' . $state['filename'];
if (is_link($payloadPath) || !is_file($payloadPath) || filesize($payloadPath) !== $state['size']) transferError('上传数据不可用', 409);
$result = saveUploadedPayload($room, $partPath, $state['metadata'], false, $state['filename'], $id, $clientId);
if (!$result['success'] || isset($result['data']['error'])) transferError($result['error'] ?? ($result['data']['error'] ?? '保存文件记录失败'), 500);
$state['complete'] = true;
$state['result'] = $result['data'];
transferWriteState($path, $state);
respond(true, $state['result']);
