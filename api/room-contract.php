<?php
// Shared business schema; never processes client secrets or file contents.
if (isset($_SERVER['SCRIPT_FILENAME']) && realpath($_SERVER['SCRIPT_FILENAME']) === __FILE__) { http_response_code(404); exit(); }
function roomMode($data) { return $data['mode'] ?? 'legacy'; }
function missingRoom() { throw new RuntimeException('ROOM_NOT_FOUND', 404); }
function isE2EERoom($data) { return roomMode($data) === 'e2ee-v1'; }
function isCompatRoom($data) { return roomMode($data) === 'compat-v1'; }
function isDropRoom($data) { return roomMode($data) === 'drop-v1'; }
function dropExpiresAt($data) { return (int)($data['created'] ?? 0) + FILE_TTL; }

// Probe the committed snapshot without a write, room creation or TTL renewal.
function roomSnapshot($room) {
    $file = getRoomFile($room);
    $locks = [];
    try {
        foreach ([ROOMS_DIR . '/.storage.lock', $file . '.lock'] as $path) {
            if (!is_file($file) || is_link($file)) return null;
            $lock = @fopen($path, 'c');
            if (!$lock) throw new RuntimeException('无法读取房间信息', 500);
            $locks[] = $lock;
            if (!flock($lock, LOCK_SH)) throw new RuntimeException('无法读取房间信息', 500);
            clearstatcache(true, $file);
        }
        if (!is_file($file) || is_link($file)) return null;
        $data = json_decode(file_get_contents($file), true);
        if (!is_array($data) || (isDropRoom($data) && dropExpiresAt($data) <= time())) return null;
        $data['last_access'] = isDropRoom($data) ? $data['created'] : ($data['last_access'] ?? filemtime($file));
        return $data;
    } finally {
        foreach (array_reverse($locks) as $lock) fclose($lock);
    }
}
function isPlainRoom($data) {
    return isCompatRoom($data) || (roomMode($data) === 'legacy' && empty($data['encryption']['enabled']));
}
function requirePlainRoom($data) {
    if (isDropRoom($data)) throw new RuntimeException('DROP_ROOM', 409);
    if (!isPlainRoom($data)) throw new RuntimeException('ROOM_MODE_MISMATCH', 409);
}
function requireRoomClient($data, $clientId) {
    if (!isKnownClient($data, $clientId, true)) throw new RuntimeException('未登记的客户端', 403);
}
function publicEncryptionState($data) {
    if (isCompatRoom($data) || isDropRoom($data)) return ['enabled' => false];
    return isE2EERoom($data) ? ['mode' => 'e2ee-v1', 'enabled' => true, 'envelopeVersion' => 1] : $data['encryption'];
}
function newRoomState($mode) {
    $now = time();
    $data = ['mode' => $mode, 'room_instance' => bin2hex(random_bytes(16)),
        'messages' => [], 'files' => [], 'clients' => [], 'kicked' => [], 'created' => $now, 'last_access' => $now];
    if (isE2EERoom($data)) $data['envelopeVersion'] = 1;
    $data['encryption'] = publicEncryptionState($data);
    return $data;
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
function validateRoomInstance($data, $input, $download = false) {
    if (isDropRoom($data)) {
        if (dropExpiresAt($data) <= time()) missingRoom();
        if (!$download) throw new RuntimeException('DROP_ROOM', 409);
    }
    if (((isCompatRoom($data) || isDropRoom($data)) && !is_string($input['room_instance'] ?? null)) ||
        (array_key_exists('room_instance', $input) && $input['room_instance'] !== ($data['room_instance'] ?? null))) {
        throw new RuntimeException('ROOM_INSTANCE_MISMATCH', 409);
    }
    if (array_key_exists('mode', $input) && $input['mode'] !== roomMode($data)) throw new RuntimeException('ROOM_MODE_MISMATCH', 409);
}
function checkRoomRead($data, $download = false) {
    try { validateRoomInstance($data, $_GET, $download); }
    catch (RuntimeException $e) { http_response_code($e->getCode()); respond(false, null, $e->getMessage()); }
}
function validateRoomContract($data, $input, $required = false) {
    validateRoomInstance($data, $input);
    if (($required || isCompatRoom($data)) && !isset($input['mode'])) throw new RuntimeException('ROOM_MODE_MISMATCH', 409);
    if (isE2EERoom($data) && ($input['envelopeVersion'] ?? null) !== 1) throw new RuntimeException('UNSUPPORTED_ENVELOPE_VERSION', 400);
}
function registerRoomClient(&$data, $clientId, $ua) {
    $now = time();
    foreach ($data['kicked'] as $id => $at) if ($now - (int)$at > 3600) unset($data['kicked'][$id]);
    if (isset($data['kicked'][$clientId])) throw new RuntimeException('FORCE_DISCONNECT', 403);
    $existing = isKnownClient($data, $clientId, true) && is_array($data['clients'][$clientId]);
    $client = $existing ? $data['clients'][$clientId] : [];
    unset($client['_idle']);
    $client = array_merge($client, ['id' => $clientId, 'ua' => substr($ua, 0, 255),
        'ip' => $_SERVER['REMOTE_ADDR'] ?? '', 'last_seen' => $now]);
    if (!isset($client['joined_at'])) $client['joined_at'] = $now;
    $client['baseline_id'] = $existing ? max(0, (int)($client['baseline_id'] ?? 0)) : latestRoomItem($data);
    $data['clients'][$clientId] = $client;
    // Manual readers have no heartbeat. Keep their original join boundary, not online status.
    $plain = isPlainRoom($data);
    foreach ($data['clients'] as $id => $entry) {
        $age = $now - (int)($entry['last_seen'] ?? $now);
        if ($age <= CLIENT_ONLINE_TTL) continue;
        if ($plain && $age <= FILE_TTL) $data['clients'][$id]['_idle'] = true;
        else unset($data['clients'][$id]);
    }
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

// Admission only, not regular heartbeats or polling. Fixed-size set of lock files
// shared by the site's PHP workers, outside the room and upload JSON namespaces.
function limitRoomAccess($bucket) {
    $limits = ['lookup' => 120, 'join' => 90, 'create' => 36, 'pair' => 30, 'drop' => 30];
    if (!isset($limits[$bucket])) throw new RuntimeException('无效的访问类型', 400);
    $address = hash('sha256', $_SERVER['REMOTE_ADDR'] ?? '');
    $key = $address . ':' . $bucket;
    $path = privateUploadDirectory(true) . '/.admission-' . substr($address, 0, 2);
    $file = @fopen($path, 'c+');
    if (!$file) throw new RuntimeException('无法读取访问计数', 500);
    try {
        if (!flock($file, LOCK_EX)) throw new RuntimeException('无法锁定访问计数', 500);
        $now = time();
        $raw = stream_get_contents($file);
        $rows = $raw === '' ? [] : json_decode($raw, true);
        if (!is_array($rows)) throw new RuntimeException('无法读取访问计数', 500);
        foreach ($rows as $id => $row) if ($row['until'] <= $now) unset($rows[$id]);
        if (!isset($rows[$key])) $rows[$key] = ['until' => $now + 60, 'count' => 0];
        if (++$rows[$key]['count'] > $limits[$bucket]) throw new RuntimeException('访问过于频繁，请稍后重试', 429);
        $encoded = json_encode($rows);
        if (!rewind($file) || !ftruncate($file, 0) || fwrite($file, $encoded) !== strlen($encoded) || !fflush($file)) {
            throw new RuntimeException('无法保存访问计数', 500);
        }
    } finally {
        fclose($file);
    }
}

function admitRoomRequest($bucket) {
    try { limitRoomAccess($bucket); }
    catch (RuntimeException $e) { http_response_code($e->getCode()); respond(false, null, $e->getMessage()); }
}
