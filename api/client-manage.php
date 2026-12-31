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
$targetId = sanitizeClientId($input['target_id'] ?? '');
$actorId = sanitizeClientId($input['client_id'] ?? '');

validateRoom($room);

$result = withRoomLock($room, function($roomData) use ($action, $targetId, $actorId, $input) {
    validateRoomInstance($roomData, $input);
    if (!isset($roomData['clients']) || !is_array($roomData['clients'])) {
        $roomData['clients'] = [];
    }
    if (!isset($roomData['kicked']) || !is_array($roomData['kicked'])) {
        $roomData['kicked'] = [];
    }

    if ($action !== 'kick') {
        return [$roomData, ['error' => '不支持的操作']];
    }
    if (!$targetId) {
        return [$roomData, ['error' => '缺少或无效的target_id']];
    }
    if (!$actorId || !isKnownClient($roomData, $actorId)) {
        return [$roomData, ['error' => '未登记的客户端不能管理房间设备']];
    }
    if ($actorId === $targetId) {
        return [$roomData, ['error' => '不能断开当前设备本身']];
    }

    if (isset($roomData['clients'][$targetId])) {
        unset($roomData['clients'][$targetId]);
    }
    $roomData['kicked'][$targetId] = time();

    return [$roomData, [
        'clients' => getPublicClients($roomData['clients']),
        'kicked' => array_keys($roomData['kicked']),
        'actor' => $actorId
    ]];
}, 'missingRoom');

if (!$result['success']) {
    http_response_code($result['status'] ?? 500);
    respond(false, null, $result['error'] ?? '无法管理设备');
}
if (isset($result['data']['error'])) {
    respond(false, null, $result['data']['error']);
}

respond(true, $result['data']);
?>
