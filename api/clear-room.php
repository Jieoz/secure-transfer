<?php
require_once 'config.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    respond(false, null, '只支持POST请求');
}

$input = json_decode(file_get_contents('php://input'), true);
if (!$input) {
    respond(false, null, '无效的JSON数据');
}

$room = $input['room'] ?? '';
$actorId = sanitizeClientId($input['client_id'] ?? '');
validateRoom($room);
if (!$actorId) {
    respond(false, null, '缺少或无效的client_id');
}

$result = withRoomLock($room, function ($roomData) use ($actorId, $input) {
    validateRoomInstance($roomData, $input);
    if (!isKnownClient($roomData, $actorId)) {
        return [$roomData, ['error' => '未登记的客户端不能清空房间']];
    }

    $paths = [];
    foreach ($roomData['files'] as $fileRecord) {
        $fileInfo = json_decode($fileRecord['content'], true);
        if ($fileInfo && isset($fileInfo['filename'])) {
            $name = basename((string)$fileInfo['filename']);
            if ($name !== '' && $name !== '.' && $name !== '..') {
                $paths[] = UPLOADS_DIR . '/' . $name;
            }
        }
    }

    $clearTime = time();
    $cleared = [
        'messages' => [],
        '_request_receipts' => $roomData['_request_receipts'] ?? [],
        'files' => [],
        // Preserve the old maximum before discarding history under this room lock.
        'item_sequence' => nextItemId($roomData) - 1,
        'created' => $roomData['created'] ?? $clearTime,
        'last_access' => $clearTime,
        'last_clear' => $clearTime,
        'clear_id' => uniqid('', true),
        'clients' => $roomData['clients'],
        'encryption' => roomMode($roomData) === 'legacy' ? buildEncryptionState(true, $actorId) : publicEncryptionState($roomData),
        'kicked' => isset($roomData['kicked']) && is_array($roomData['kicked']) ? $roomData['kicked'] : []
    ];

    foreach (['mode', 'envelopeVersion', 'room_instance', '_creation', 'pair_check'] as $field) {
        if (array_key_exists($field, $roomData)) $cleared[$field] = $roomData[$field];
    }
    return [$cleared, [
        'message' => '房间已清空',
        'clear_time' => $clearTime,
        'clear_id' => $cleared['clear_id'],
        '_unlink' => $paths
    ]];
}, 'missingRoom');

if (!$result['success']) {
    http_response_code($result['status'] ?? 500);
    respond(false, null, $result['error'] ?? '清空失败');
}
if (isset($result['data']['error'])) {
    respond(false, null, $result['data']['error']);
}

$paths = $result['data']['_unlink'] ?? [];
unset($result['data']['_unlink']);
foreach ($paths as $filePath) {
    if (is_file($filePath)) {
        @unlink($filePath);
    }
}

respond(true, $result['data']);
?>
