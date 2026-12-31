<?php
require_once 'config.php';

if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
    http_response_code(405);
    echo '只支持GET请求';
    exit();
}

$room = $_GET['room'] ?? '';
$filename = $_GET['file'] ?? '';

validateRoom($room);

if (!$filename) {
    http_response_code(400);
    echo '文件名不能为空';
    exit();
}

// 验证文件名格式（防止路径遍历攻击）
if (!is_string($filename) || !preg_match('/^[a-zA-Z0-9_\-\.]+$/D', $filename)) {
    http_response_code(400);
    echo '无效的文件名';
    exit();
}

$filePath = UPLOADS_DIR . '/' . $filename;

if (!file_exists($filePath)) {
    http_response_code(404);
    echo '文件不存在';
    exit();
}

// 加载房间数据验证文件访问权限
$roomData = loadRoomData($room);
checkRoomRead($roomData, true);
$fileExists = false;
$originalName = $filename;

foreach ($roomData['files'] as $fileRecord) {
    $fileInfo = json_decode($fileRecord['content'], true);
    if ($fileInfo && $fileInfo['filename'] === $filename) {
        $fileExists = true;
        $originalName = $fileInfo['name'];
        break;
    }
}

if (!$fileExists) {
    http_response_code(403);
    echo '无权访问此文件';
    exit();
}

// CORS for cross-device downloads and header exposure
header('Access-Control-Allow-Origin: null');
header('Access-Control-Expose-Headers: Content-Disposition');

// 设置下载头
$fileSize = filesize($filePath);

// 改进的MIME类型检测，特别针对音频文件
$mimeType = 'application/octet-stream';

// 首先尝试从文件记录中获取MIME类型
foreach ($roomData['files'] as $fileRecord) {
    $fileInfo = json_decode($fileRecord['content'], true);
    if ($fileInfo && $fileInfo['filename'] === $filename) {
        if (isset($fileInfo['mime']) && !empty($fileInfo['mime'])) {
            $mimeType = $fileInfo['mime'];
            break;
        } elseif (isset($fileInfo['type']) && !empty($fileInfo['type'])) {
            $mimeType = $fileInfo['type'];
            break;
        }
    }
}

// 如果没有从记录中获取到，尝试根据文件扩展名判断
if ($mimeType === 'application/octet-stream') {
    $extension = strtolower(pathinfo($filename, PATHINFO_EXTENSION));
    $audioMimeTypes = [
        'mp3' => 'audio/mpeg',
        'mp4' => 'audio/mp4',
        'm4a' => 'audio/mp4',
        'ogg' => 'audio/ogg',
        'oga' => 'audio/ogg',
        'webm' => 'audio/webm',
        'wav' => 'audio/wav',
        'flac' => 'audio/flac',
        'aac' => 'audio/aac'
    ];
    
    if (isset($audioMimeTypes[$extension])) {
        $mimeType = $audioMimeTypes[$extension];
    } elseif (function_exists('mime_content_type')) {
        // fileinfo is optional on minimal PHP installations.
        $detectedType = mime_content_type($filePath);
        if ($detectedType && strpos($detectedType, 'audio/') === 0) {
            $mimeType = $detectedType;
        }
    }
}

// 清除之前的输出缓冲
if (ob_get_level()) {
    ob_end_clean();
}

// 添加调试日志
error_log("Download - File: $filename, MIME: $mimeType, Size: $fileSize");

header('Content-Type: application/octet-stream');
header('Content-Length: ' . $fileSize);
header('X-Content-Type-Options: nosniff');
$__baseName = basename($originalName);
$__fallbackName = preg_replace('/[^A-Za-z0-9._-]+/', '_', $__baseName);
if ($__fallbackName === '' || $__fallbackName === null) { $__fallbackName = 'file'; }
$__encodedName = rawurlencode($__baseName);
header('Content-Disposition: attachment; filename="' . $__fallbackName . '"; filename*=UTF-8\'\'' . $__encodedName);
header('Cache-Control: no-cache, must-revalidate');
header('Pragma: no-cache');

// 支持断点续传，并严格校验 Range，避免畸形范围产生错误响应
header('Accept-Ranges: bytes');
if (isset($_SERVER['HTTP_RANGE'])) {
    $range = trim($_SERVER['HTTP_RANGE']);
    $start = null;
    $end = null;

    if (preg_match('/^bytes=(\d*)-(\d*)$/', $range, $matches)) {
        $startRaw = $matches[1];
        $endRaw = $matches[2];

        if ($startRaw === '' && $endRaw !== '') {
            $suffixLength = (int)$endRaw;
            if ($suffixLength > 0) {
                $start = max(0, $fileSize - $suffixLength);
                $end = $fileSize - 1;
            }
        } else {
            $start = (int)$startRaw;
            $end = ($endRaw === '') ? ($fileSize - 1) : (int)$endRaw;
        }
    }

    if ($start === null || $end === null || $start < 0 || $end < $start || $start >= $fileSize) {
        http_response_code(416);
        header('Content-Range: bytes */' . $fileSize);
        exit();
    }

    $end = min($end, $fileSize - 1);
    $chunkLength = $end - $start + 1;

    http_response_code(206);
    header('Content-Range: bytes ' . $start . '-' . $end . '/' . $fileSize);
    header('Content-Length: ' . $chunkLength);

    $fp = fopen($filePath, 'rb');
    fseek($fp, $start);
    $remaining = $chunkLength;
    while ($remaining > 0 && !feof($fp)) {
        $readSize = min(8192, $remaining);
        echo fread($fp, $readSize);
        $remaining -= $readSize;
    }
    fclose($fp);
    exit();
}

// 普通下载
readfile($filePath);
exit();
?>
