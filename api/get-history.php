<?php
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/compat.php';

if ($_SERVER['REQUEST_METHOD'] !== 'GET') respond(false, null, '只支持GET请求');
validateRoom($_GET['room'] ?? '');
try { list($roomData, $clientBaseline, $history) = readRoomHistory($_GET); }
catch (RuntimeException $e) { http_response_code($e->getCode()); respond(false, null, $e->getMessage()); }

$totalSize = 0;
foreach ($roomData['files'] as $file) {
    $fileInfo = json_decode($file['content'], true);
    if ($fileInfo && isset($fileInfo['size'])) $totalSize += $fileInfo['size'];
}
$responseData = [
    'history' => $history,
    'messageCount' => count($roomData['messages']),
    'fileCount' => count($roomData['files']),
    'totalSize' => $totalSize,
    'baseline_id' => $clientBaseline,
    'encryption' => publicEncryptionState($roomData)
];
if (isset($_GET['clear_check'])) {
    $responseData['room_info'] = [
        'clear_id' => $roomData['clear_id'] ?? null,
        'last_clear' => $roomData['last_clear'] ?? null
    ];
}
respond(true, array_merge($responseData, roomContractFields($roomData)));
