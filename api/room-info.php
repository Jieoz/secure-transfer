<?php
// Reading lifecycle information must not itself trigger cleanup or create a room.
define('CIPHEROOM_READ_ONLY_LIFECYCLE', true);
require_once __DIR__ . '/config.php';
if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
    http_response_code(405);
    respond(false, null, '只支持GET请求');
}
$room = $_GET['room'] ?? '';
if (!is_string($room)) respond(false, null, '无效的房间ID格式');
validateRoom($room);
$gate = fopen(ROOMS_DIR . '/.storage.lock', 'c');
if (!$gate || !flock($gate, LOCK_SH)) respond(false, null, '无法读取房间信息');
$lock = fopen(getRoomFile($room) . '.lock', 'c');
if (!$lock || !flock($lock, LOCK_SH)) respond(false, null, '无法读取房间信息');
$file = getRoomFile($room);
$data = is_file($file) && !is_link($file) ? json_decode(file_get_contents($file), true) : null;
$lastActivity = is_array($data) ? (int)($data['last_access'] ?? filemtime($file)) : null;
flock($lock, LOCK_UN);
fclose($lock);
flock($gate, LOCK_UN);
fclose($gate);
respond(true, [
    'retention_seconds' => FILE_TTL,
    'last_activity' => $lastActivity,
    'expires_at' => $lastActivity === null ? null : $lastActivity + FILE_TTL,
    'now' => time(),
    'cleanup_mode' => 'lazy',
    'exists' => is_array($data),
    'mode' => is_array($data) ? ($data['mode'] ?? 'legacy') : null,
    'envelopeVersion' => is_array($data) && ($data['mode'] ?? 'legacy') === 'e2ee-v1' ? ($data['envelopeVersion'] ?? null) : null,
    'room_instance' => is_array($data) ? ($data['room_instance'] ?? null) : null
]);
