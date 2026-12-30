<?php
require_once 'config.php';
require_once __DIR__ . '/request-receipts.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    respond(false, null, '只支持POST请求');
}

$input = json_decode(file_get_contents('php://input'), true);

if (!$input) {
    respond(false, null, '无效的JSON数据');
}

$room = $input['room'] ?? '';
$message = $input['message'] ?? '';

validateRoom($room);

if (!$message || !is_array($message)) {
    respond(false, null, '消息内容不能为空');
}

// 验证加密消息格式
if (!isset($message['encrypted']) || !isset($message['data'])) {
    respond(false, null, '无效的消息格式');
}

if ($message['encrypted'] && !is_string($message['data'])) {
    respond(false, null, '加密消息数据必须是字符串');
}

if (!$message['encrypted'] && strlen($message['data']) > 5000) {
    respond(false, null, '消息长度不能超过5000字符');
}

$identity = requestIdentity($input);
$fingerprint = requestFingerprint($message);

$result = withRoomLock($room, function($roomData) use ($message, $identity, $fingerprint, $input) {
    validateRoomInstance($roomData, $input);
    if (isset($message['envelopeVersion']) && !isE2EERoom($roomData)) {
        throw new RuntimeException('ROOM_MODE_MISMATCH', 409);
    }
    if (isE2EERoom($roomData)) {
        foreach ($message as $field => $value) if (!in_array($field, ['encrypted', 'envelopeVersion', 'iv', 'data'], true)) throw new RuntimeException('无效的加密消息字段', 400);
        if (($message['encrypted'] ?? null) !== true) throw new RuntimeException('E2EE_REQUIRED', 400);
        if (($message['envelopeVersion'] ?? null) !== 1) throw new RuntimeException('UNSUPPORTED_ENVELOPE_VERSION', 400);
        // The browser includes the prefix in data. Validate an explicit iv only if supplied.
        if ($message['data'] === '' || strlen($message['data']) > 1048576 ||
            (array_key_exists('iv', $message) && (!is_string($message['iv']) || $message['iv'] === '' || strlen($message['iv']) > 128))) {
            throw new RuntimeException('无效的加密消息格式', 400);
        }
    }
    $receipt = lookupRequestReceipt($roomData, $identity, 'message', $fingerprint);
    if ($receipt !== null) return [$roomData, replayRequestReceipt($roomData, 'message', $receipt)];
    admitRequestReceipt($roomData, $identity);
    // 创建消息记录
    $messageRecord = [
        'id' => nextItemId($roomData),
        'type' => 'message',
        'content' => $message,
        'timestamp' => time(),
        // 仅服务端留存，用于排障；get-history 默认会脱敏
        'ip' => $_SERVER['REMOTE_ADDR'] ?? 'unknown'
    ];

    $roomData['messages'][] = $messageRecord;
    $roomData['last_access'] = time();

    $response = recordRequestReceipt($roomData, $identity, 'message', ['id' => $messageRecord['id']], $fingerprint);
    return [$roomData, $response];
}, isset($message['envelopeVersion']) ? 'missingRoom' : null);

if (!$result['success']) {
    http_response_code($result['status'] ?? 500);
    respond(false, null, $result['error'] ?? '保存消息失败');
}

respond(true, $result['data']);
?>
