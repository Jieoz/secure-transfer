<?php
// Shared business schema; never processes client secrets or file contents.
if (isset($_SERVER['SCRIPT_FILENAME']) && realpath($_SERVER['SCRIPT_FILENAME']) === __FILE__) { http_response_code(404); exit(); }
function roomMode($data) { return $data['mode'] ?? 'legacy'; }
function missingRoom() { throw new RuntimeException('ROOM_NOT_FOUND', 404); }
function isE2EERoom($data) { return roomMode($data) === 'e2ee-v1'; }
function publicEncryptionState($data) {
    return isE2EERoom($data) ? ['mode' => 'e2ee-v1', 'enabled' => true, 'envelopeVersion' => 1] : $data['encryption'];
}
function roomContractFields($data) {
    return ['mode' => roomMode($data), 'envelopeVersion' => isE2EERoom($data) ? 1 : null,
        'room_instance' => $data['room_instance'] ?? null];
}
function latestRoomItem($data) {
    $id = 0;
    foreach (array_merge($data['messages'], $data['files']) as $item) $id = max($id, (int)($item['id'] ?? 0));
    return $id;
}
function validateRoomInstance($data, $input) {
    if (array_key_exists('room_instance', $input) && $input['room_instance'] !== ($data['room_instance'] ?? null)) {
        throw new RuntimeException('ROOM_INSTANCE_MISMATCH', 409);
    }
}
function validateRoomContract($data, $input, $required = false) {
    validateRoomInstance($data, $input);
    if (($required || isset($input['mode'])) && ($input['mode'] ?? null) !== roomMode($data)) throw new RuntimeException('ROOM_MODE_MISMATCH', 409);
    if (isE2EERoom($data) && ($input['envelopeVersion'] ?? null) !== 1) throw new RuntimeException('UNSUPPORTED_ENVELOPE_VERSION', 400);
}
function registerRoomClient(&$data, $clientId, $ua) {
    $now = time();
    foreach ($data['kicked'] as $id => $at) if ($now - (int)$at > 3600) unset($data['kicked'][$id]);
    if (isset($data['kicked'][$clientId])) throw new RuntimeException('FORCE_DISCONNECT', 403);
    $existing = isset($data['clients'][$clientId]) && is_array($data['clients'][$clientId]);
    $client = $existing ? $data['clients'][$clientId] : [];
    $client = array_merge($client, ['id' => $clientId, 'ua' => substr($ua, 0, 255),
        'ip' => $_SERVER['REMOTE_ADDR'] ?? '', 'last_seen' => $now]);
    if (!isset($client['joined_at'])) $client['joined_at'] = $now;
    $client['baseline_id'] = $existing ? max(0, (int)($client['baseline_id'] ?? 0)) : latestRoomItem($data);
    $data['clients'][$clientId] = $client;
    foreach ($data['clients'] as $id => $entry) if ($now - (int)($entry['last_seen'] ?? $now) > 300) unset($data['clients'][$id]);
}
function roomJoinResult($room, $data, $clientId) {
    return array_merge(['room' => $room, 'clients' => getPublicClients($data['clients']),
        'client' => getClientPublicRecord($data['clients'][$clientId]),
        'latest_message_id' => latestRoomItem($data), 'encryption' => publicEncryptionState($data)], roomContractFields($data));
}
function explicitRoomInput() {
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') { http_response_code(405); respond(false, null, '只支持POST请求'); }
    $input = json_decode(file_get_contents('php://input'), true);
    if (!is_array($input) || !is_string($input['room'] ?? null) || sanitizeClientId($input['client_id'] ?? '') === '' || sanitizeClientId($input['client_id'] ?? '') !== ($input['client_id'] ?? null) ||
        (isset($input['ua']) && !is_string($input['ua']))) { http_response_code(400); respond(false, null, '无效的房间参数'); }
    validateRoom($input['room']);
    foreach (['key', 'passphrase', 'password', 'wrappedKey', 'token'] as $field) if (array_key_exists($field, $input)) { http_response_code(400); respond(false, null, '不接受客户端密钥或口令'); }
    return $input;
}
function finishRoomTransaction($result) {
    if (!$result['success']) { http_response_code($result['status'] ?? 500); respond(false, null, $result['error']); }
    respond(true, $result['data']);
}
