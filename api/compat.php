<?php
// API adapters and PHP-only forms use the same locked commits, baselines and receipts.
if (isset($_SERVER['SCRIPT_FILENAME']) && realpath($_SERVER['SCRIPT_FILENAME']) === __FILE__) { http_response_code(404); exit(); }
require_once __DIR__ . '/request-receipts.php';
require_once __DIR__ . '/upload-storage.php';

function roomResultData($result) {
    if (!$result['success'] || isset($result['data']['error'])) {
        throw new RuntimeException($result['error'] ?? $result['data']['error'] ?? '房间操作失败', $result['status'] ?? 500);
    }
    return $result['data'];
}

function compatInput($room, $clientId, $instance) {
    if (!validRoomId($room) || $clientId === '' || sanitizeClientId($clientId) !== $clientId ||
        ($instance !== null && !is_string($instance))) throw new RuntimeException('无效的房间参数', 400);
    return ['room' => $room, 'client_id' => $clientId, 'room_instance' => $instance === '' ? null : $instance];
}

function compatEnter($room, $clientId, $ua, $create) {
    compatInput($room, $clientId, null);
    if (!is_bool($create) || !is_string($ua)) throw new RuntimeException('无效的房间参数', 400);
    limitRoomAccess($create ? 'create' : 'join');
    $initializer = $create ? function () { return newRoomState('compat-v1'); } : 'missingRoom';
    return roomResultData(withRoomLock($room, function ($data) use ($room, $clientId, $ua) {
        requirePlainRoom($data);
        registerRoomClient($data, $clientId, $ua);
        return [$data, roomJoinResult($room, $data, $clientId)];
    }, $initializer));
}

function readRoomHistory($input, $plainOnly = false) {
    $room = $input['room'];
    $clientId = sanitizeClientId($input['client_id'] ?? '');
    $result = withRoomLock($room, function ($data) use ($input, $clientId, $plainOnly) {
        if (!isKnownClient($data, $clientId, true)) limitRoomAccess('lookup');
        validateRoomInstance($data, $input);
        if ($plainOnly) requirePlainRoom($data);
        if ($plainOnly || isCompatRoom($data)) {
            requireRoomClient($data, $clientId);
            unset($data['clients'][$clientId]['_idle']);
            $data['clients'][$clientId]['last_seen'] = time();
        }
        $data['last_access'] = time();
        return [$data, $data];
    }, function () { limitRoomAccess('lookup'); missingRoom(); });
    $data = roomResultData($result);
    $baseline = max(0, (int)($data['clients'][$clientId]['baseline_id'] ?? 0));
    $after = max($baseline, (int)($input['after'] ?? 0));
    $rows = [];
    foreach (array_merge($data['messages'], $data['files']) as $item) {
        if ($item['id'] > $after) $rows[] = getPublicHistoryRecord($item);
    }
    usort($rows, function ($a, $b) { return $a['id'] <=> $b['id']; });
    return [$data, $baseline, $rows];
}

function compatHistory($room, $clientId, $instance) {
    return readRoomHistory(compatInput($room, $clientId, $instance), true)[2];
}

function compatSendText($room, $clientId, $instance, $text, $requestId) {
    $input = compatInput($room, $clientId, $instance);
    $input['request_id'] = $requestId;
    $identity = checkedRequestIdentity($input, true);
    if (!is_string($text) || trim($text) === '' || strlen($text) > 5000) throw new RuntimeException('消息内容无效或过长', 400);
    $message = ['encrypted' => false, 'data' => $text];
    return roomResultData(withRoomLock($room, function ($data) use ($input, $message, $identity) {
        validateRoomInstance($data, $input);
        requirePlainRoom($data);
        requireRoomClient($data, $identity['client_id']);
        return appendRoomMessage($data, $message, $identity, requestFingerprint($message));
    }, 'missingRoom'));
}

function compatSendFile($room, $clientId, $instance, $file, $requestId) {
    $input = compatInput($room, $clientId, $instance);
    $input['request_id'] = $requestId;
    return roomResultData(saveFormUpload($file, $input, checkedRequestIdentity($input, true), true));
}

function dropResult($room, $data) {
    if (!isDropRoom($data) || dropExpiresAt($data) <= time() || count($data['files'] ?? []) !== 1) missingRoom();
    $info = json_decode($data['files'][0]['content'] ?? '', true);
    if (!isSiteStoredFilename($info['filename'] ?? null) || !is_string($info['name'] ?? null) ||
        !is_int($info['size'] ?? null) || !is_file(UPLOADS_DIR . '/' . $info['filename'])) missingRoom();
    return ['room' => $room, 'room_instance' => $data['room_instance'], 'name' => $info['name'],
        'size' => $info['size'], 'filename' => $info['filename'], 'expires_at' => dropExpiresAt($data)];
}

function dropLookup($room) {
    if (!is_string($room) || !preg_match('/^[0-9]{6}$/D', $room)) throw new RuntimeException('取件码应为六位数字', 400);
    limitRoomAccess('lookup');
    return dropResult($room, roomSnapshot($room));
}

function dropCreate($file) {
    limitRoomAccess('drop');
    $metadata = formUploadMetadata($file, []);
    // Internal flag, never accepted from multipart fields. A collision is detected
    // before moving the upload, so a retry can use the same temporary file.
    $metadata['_new_drop'] = true;
    for ($attempt = 0; $attempt < 16; ++$attempt) {
        $room = sprintf('%06d', random_int(0, 999999));
        $result = saveUploadedPayload($room, $file['tmp_name'], $metadata, true);
        if (($result['error'] ?? null) !== 'ROOM_EXISTS') return roomResultData($result);
    }
    throw new RuntimeException('暂时无法分配取件码，请稍后重试', 429);
}
