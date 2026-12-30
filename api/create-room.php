<?php
define('CIPHEROOM_READ_ONLY_LIFECYCLE', true);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/request-receipts.php';
$input = explicitRoomInput();
$identity = requestIdentity($input, true);
if (($input['mode'] ?? 'e2ee-v1') !== 'e2ee-v1' || ($input['envelopeVersion'] ?? null) !== 1) { http_response_code(400); respond(false, null, 'UNSUPPORTED_ENVELOPE_VERSION'); }
$room = $input['room'];
$result = withRoomLock($room, function ($data) use ($room, $input, $identity) {
    if (file_exists(getRoomFile($room))) {
        $creation = $data['_creation'] ?? null;
        if (is_array($creation) && $creation['identity'] === $identity) return [$data, $creation['result']];
        throw new RuntimeException('ROOM_EXISTS', 409);
    }
    registerRoomClient($data, $identity['client_id'], $input['ua'] ?? '');
    $response = roomJoinResult($room, $data, $identity['client_id']);
    $data['_creation'] = ['identity' => $identity, 'result' => $response];
    return [$data, $response];
}, function () {
    return ['mode' => 'e2ee-v1', 'envelopeVersion' => 1, 'room_instance' => bin2hex(random_bytes(16)),
        'encryption' => ['mode' => 'e2ee-v1', 'enabled' => true, 'envelopeVersion' => 1],
        'messages' => [], 'files' => [], 'clients' => [], 'kicked' => [], 'created' => time(), 'last_access' => time()];
});
finishRoomTransaction($result);
