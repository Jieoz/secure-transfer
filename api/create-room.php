<?php
define('CIPHEROOM_READ_ONLY_LIFECYCLE', true);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/request-receipts.php';
$input = explicitRoomInput();
$identity = requestIdentity($input, true);
$mode = $input['mode'] ?? 'e2ee-v1';
if (!(($mode === 'e2ee-v1' && ($input['envelopeVersion'] ?? null) === 1) ||
      ($mode === 'compat-v1' && !isset($input['envelopeVersion'])))) {
    http_response_code(400); respond(false, null, 'UNSUPPORTED_ENVELOPE_VERSION');
}
if (array_key_exists('pair_check', $input) && ($mode !== 'e2ee-v1' || !is_string($input['pair_check']) ||
    !preg_match('/^[a-f0-9]{64}$/D', $input['pair_check']))) {
    http_response_code(400); respond(false, null, 'INVALID_PAIR_CHECK');
}
$room = $input['room'];
admitRoomRequest('create');
$result = withRoomLock($room, function ($data) use ($room, $input, $identity, $mode) {
    if (file_exists(getRoomFile($room))) {
        $creation = $data['_creation'] ?? null;
        if (roomMode($data) === $mode && is_array($creation) && $creation['identity'] === $identity &&
            ($data['pair_check'] ?? null) === ($input['pair_check'] ?? null)) return [$data, $creation['result']];
        throw new RuntimeException('ROOM_EXISTS', 409);
    }
    if (isset($input['pair_check'])) $data['pair_check'] = $input['pair_check'];
    registerRoomClient($data, $identity['client_id'], $input['ua'] ?? '');
    $response = roomJoinResult($room, $data, $identity['client_id']);
    $data['_creation'] = ['identity' => $identity, 'result' => $response];
    return [$data, $response];
}, function () use ($mode) { return newRoomState($mode); });
finishRoomTransaction($result);
