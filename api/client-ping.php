<?php
require_once __DIR__ . '/config.php';

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method === 'OPTIONS') {
    http_response_code(200);
    exit();
}

if ($method === 'POST') {
    $input = json_decode(file_get_contents('php://input'), true);
    if (!is_array($input) || !is_string($input['room'] ?? null) || !is_string($input['ua'] ?? '')) {
        respond(false, null, '无效的JSON');
    }
    $room = $input['room'];
    validateRoom($room);
    $clientId = sanitizeClientId($input['client_id'] ?? '');
    if (!$clientId) respond(false, null, '缺少或无效的client_id');

    // Only legacy clients may implicitly create a missing room. A reconnect
    // after expiry must not replace an encrypted room with a legacy room.
    $initializer = ($input['mode'] ?? 'legacy') === 'legacy' && !isset($input['room_instance']) ? null : function () {
        limitRoomAccess('join');
        missingRoom();
    };
    $transaction = withRoomLock($room, function ($data) use ($room, $clientId, $input) {
        if (!isKnownClient($data, $clientId) && file_exists(getRoomFile($room))) limitRoomAccess('join');
        validateRoomContract($data, $input, isE2EERoom($data));
        registerRoomClient($data, $clientId, $input['ua'] ?? '');
        return [$data, roomJoinResult($room, $data, $clientId)];
    }, $initializer);
    finishRoomTransaction($transaction);
} elseif ($method === 'GET') {
    $room = $_GET['room'] ?? '';
    validateRoom($room);
    admitRoomRequest('lookup');
    $roomData = loadRoomData($room);
    checkRoomRead($roomData);
    respond(true, array_merge([
        'clients' => getPublicClients($roomData['clients']),
        'latest_message_id' => latestRoomItem($roomData),
        'encryption' => publicEncryptionState($roomData)
    ], roomContractFields($roomData)));
} else {
    respond(false, null, '只支持GET/POST');
}
