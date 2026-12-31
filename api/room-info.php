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
admitRoomRequest('lookup');
header('Cache-Control: no-store');
try { $data = roomSnapshot($room); }
catch (RuntimeException $e) { http_response_code($e->getCode()); respond(false, null, $e->getMessage()); }
$lastActivity = is_array($data) ? (int)$data['last_access'] : null;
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
