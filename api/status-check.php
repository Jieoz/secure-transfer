<?php
require_once 'config.php';

header('Content-Type: application/json; charset=utf-8');

$required = [
    'config.php',
    'get-history.php',
    'send-message.php',
    'upload.php',
    'download.php',
    'clear-room.php'
];

$missing = [];
foreach ($required as $file) {
    if (!is_file(__DIR__ . '/' . $file)) {
        $missing[] = $file;
    }
}

$roomsOk = is_dir(ROOMS_DIR) && is_writable(ROOMS_DIR);
$uploadsOk = is_dir(UPLOADS_DIR) && is_writable(UPLOADS_DIR);

echo json_encode([
    'success' => empty($missing) && $roomsOk && $uploadsOk,
    'missing_files' => $missing,
    'rooms_writable' => $roomsOk,
    'uploads_writable' => $uploadsOk
], JSON_UNESCAPED_UNICODE);
?>
