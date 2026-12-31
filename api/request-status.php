<?php
// No lifecycle side effects: never creates room/lock files or renews last_access.
define('CIPHEROOM_READ_ONLY_LIFECYCLE', true);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/request-receipts.php';
if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
    http_response_code(405);
    respond(false, null, '只支持GET请求');
}
$room = $_GET['room'] ?? '';
$operation = $_GET['operation'] ?? '';
if (!is_string($room) || !preg_match('/^(?:[A-Za-z0-9]{3,12}|[A-Za-z]+-[a-f0-9]{6}|[a-f0-9]{16})$/D', $room) ||
    !is_string($operation) || !in_array($operation, ['message', 'upload'], true)) {
    http_response_code(400);
    respond(false, null, '无效的房间或操作参数');
}
$identity = requestIdentity($_GET, true);
$file = getRoomFile($room);
// Reuse the stable lifecycle/room locks in shared mode; never create locks on GET.
// A legacy room without its lock cannot provide a synchronized snapshot: fail closed.
$readLocks = [];
if (file_exists($file)) {
    foreach ([ROOMS_DIR . '/.storage.lock', $file . '.lock'] as $lockPath) {
        $lock = @fopen($lockPath, 'r');
        if ($lock === false || !flock($lock, LOCK_SH)) {
            if (is_resource($lock)) fclose($lock);
            foreach (array_reverse($readLocks) as $held) { flock($held, LOCK_UN); fclose($held); }
            http_response_code(500);
            respond(false, null, '无法锁定房间数据');
        }
        $readLocks[] = $lock;
    }
}
// Handles release automatically at request end, including error responses.
if (is_link($file) || (file_exists($file) && !is_file($file)) ||
    (is_dir(ROOMS_DIR) && !is_readable(ROOMS_DIR))) {
    http_response_code(500);
    respond(false, null, '无法读取房间数据');
}
$handle = @fopen($file, 'rb');
if ($handle === false) {
    clearstatcache(true, $file);
    if (file_exists($file) || is_link($file) || (!is_dir(ROOMS_DIR) && file_exists(ROOMS_DIR))) {
        http_response_code(500);
        respond(false, null, '无法读取房间数据');
    }
    respond(true, ['state' => 'missing', 'result' => null]);
}
$raw = stream_get_contents($handle);
fclose($handle);
$data = $raw === false ? null : json_decode($raw, true);
if (!is_array($data) || !isset($data['messages'], $data['files']) || !is_array($data['messages']) || !is_array($data['files']) ||
    (isset($data['_request_receipts']) && !is_array($data['_request_receipts']))) {
    http_response_code(500);
    respond(false, null, '无法读取房间数据');
}
checkRoomRead($data);
try { $receipt = lookupRequestReceipt($data, $identity, $operation); }
catch (Exception $e) { http_response_code(500); respond(false, null, '请求回执无法读取'); }
if ($receipt === null) respond(true, ['state' => 'missing', 'result' => null]);
respond(true, ['state' => requestReceiptState($data, $operation, $receipt), 'result' => replayRequestReceipt($data, $operation, $receipt)]);
