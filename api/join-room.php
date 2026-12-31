<?php
define('CIPHEROOM_READ_ONLY_LIFECYCLE', true);
require_once __DIR__ . '/config.php';
$input = explicitRoomInput();
$room = $input['room'];
admitRoomRequest('join');
$result = withRoomLock($room, function ($data) use ($room, $input) {
    validateRoomContract($data, $input, true);
    registerRoomClient($data, $input['client_id'], $input['ua'] ?? '');
    return [$data, roomJoinResult($room, $data, $input['client_id'])];
}, 'missingRoom');
finishRoomTransaction($result);
