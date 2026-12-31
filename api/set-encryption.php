<?php
require_once 'config.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    respond(false, null, '只支持POST请求');
}

$input = json_decode(file_get_contents('php://input'), true);
if (!$input) {
    respond(false, null, '无效的JSON');
}

$room = $input['room'] ?? '';
$action = strtolower($input['action'] ?? '');
$clientId = sanitizeClientId($input['client_id'] ?? '');

validateRoom($room);

if (!$clientId) {
    respond(false, null, '缺少或无效的client_id');
}

$result = withRoomLock($room, function($roomData) use ($action, $clientId, $input) {
    validateRoomInstance($roomData, $input);
    if (isCompatRoom($roomData)) throw new RuntimeException('ROOM_MODE_MISMATCH', 409);
    if (isE2EERoom($roomData)) throw new RuntimeException('E2EE_REQUIRED', 409);
    if (!isset($roomData['clients']) || !is_array($roomData['clients'])) {
        $roomData['clients'] = [];
    }

    // 加密状态会影响整房间，至少要求操作者是当前房间已登记客户端，避免任意人只凭房间号重置密钥。
    if (!isKnownClient($roomData, $clientId)) {
        return [$roomData, ['error' => '未登记的客户端不能切换加密状态']];
    }

    if ($action === 'enable') {
        $roomData['encryption'] = buildEncryptionState(true, $clientId);
        if (empty($roomData['encryption']['enabled']) || empty($roomData['encryption']['key'])) {
            return [$roomData, ['error' => '生成加密密钥失败']];
        }
    } elseif ($action === 'disable') {
        $roomData['encryption'] = buildEncryptionState(false);
        $roomData['encryption']['updated_at'] = time();
        $roomData['encryption']['updated_by'] = $clientId;
    } else {
        return [$roomData, ['error' => '不支持的操作']];
    }

    return [$roomData, ['encryption' => publicEncryptionState($roomData)]];
}, 'missingRoom');

if (!$result['success']) {
    http_response_code($result['status'] ?? 500);
    respond(false, null, $result['error'] ?? '保存加密状态失败');
}

if (isset($result['data']['error'])) {
    respond(false, null, $result['data']['error']);
}

respond(true, $result['data']);
?>
