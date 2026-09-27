<?php
// 基础配置
header('Content-Type: application/json; charset=utf-8');

// 安全的CORS配置 - 生产环境应限制具体域名
$allowedOrigins = [
    'http://localhost',
    'https://localhost',
    'http://127.0.0.1',
    'https://127.0.0.1'
];

$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
if (in_array($origin, $allowedOrigins) ||
    (isset($_SERVER['HTTP_HOST']) && $_SERVER['HTTP_HOST'] === parse_url($origin, PHP_URL_HOST))) {
    header('Access-Control-Allow-Origin: ' . $origin);
} else {
    // 未带 Origin 的同源请求不反射；跨站也不再回退到 *。
    header('Access-Control-Allow-Origin: null');
}

header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
// Improve CORS for cross-device/browser compatibility
header('Access-Control-Allow-Headers: Content-Type, X-Requested-With, Authorization');
header('Access-Control-Max-Age: 600');
header('Access-Control-Expose-Headers: Content-Disposition');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: SAMEORIGIN');

// 处理OPTIONS请求
if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    exit();
}

// 配置常量
define('ROOMS_DIR', __DIR__ . '/../rooms');
define('UPLOADS_DIR', __DIR__ . '/../uploads');
define('MAX_FILE_SIZE', 500 * 1024 * 1024); // 500MB
define('FILE_TTL', 60 * 60); // 1小时无活动后清理

// 确保目录存在
if (!is_dir(ROOMS_DIR)) {
    mkdir(ROOMS_DIR, 0755, true);
}
if (!is_dir(UPLOADS_DIR)) {
    mkdir(UPLOADS_DIR, 0755, true);
}

// 工具函数
function respond($success, $data = null, $error = null) {
    echo json_encode([
        'success' => $success,
        'data' => $data,
        'error' => $error
    ]);
    exit();
}

function buildEncryptionState($enabled = true, $updatedBy = null) {
    $state = [
        'enabled' => false,
        'key' => null,
        'updated_at' => null,
        'updated_by' => null
    ];

    if (!$enabled) {
        return $state;
    }

    try {
        $state['key'] = base64_encode(random_bytes(32));
    } catch (Exception $e) {
        return $state;
    }

    $state['enabled'] = true;
    $state['updated_at'] = time();
    $state['updated_by'] = $updatedBy ?: 'system';

    return $state;
}



function sanitizeClientId($clientId) {
    $clientId = is_string($clientId) ? trim($clientId) : '';
    if ($clientId === '' || !preg_match('/^[A-Za-z0-9_-]{8,80}$/', $clientId)) {
        return '';
    }
    return $clientId;
}

function isKnownClient($roomData, $clientId) {
    $clientId = sanitizeClientId($clientId);
    return $clientId !== '' && isset($roomData['clients']) && is_array($roomData['clients']) && isset($roomData['clients'][$clientId]);
}

function getClientPublicRecord($client, $includeSensitive = false) {
    $client = is_array($client) ? $client : [];
    $ua = isset($client['ua']) ? (string)$client['ua'] : '';
    $record = [
        'id' => isset($client['id']) ? (string)$client['id'] : '',
        'ua' => $ua !== '' ? substr($ua, 0, 120) : '',
        'device' => $ua !== '' ? substr($ua, 0, 80) : 'Unknown device',
        'joined_at' => isset($client['joined_at']) ? (int)$client['joined_at'] : 0,
        'last_seen' => isset($client['last_seen']) ? (int)$client['last_seen'] : 0,
        'baseline_id' => isset($client['baseline_id']) ? (int)$client['baseline_id'] : 0
    ];
    if ($includeSensitive) {
        $record['ip'] = isset($client['ip']) ? (string)$client['ip'] : '';
    }
    return $record;
}

function getPublicClients($clients, $includeSensitive = false) {
    if (!is_array($clients)) {
        return [];
    }
    $out = [];
    foreach ($clients as $client) {
        $out[] = getClientPublicRecord($client, $includeSensitive);
    }
    return $out;
}

function getPublicHistoryRecord($item, $includeSensitive = false) {
    $item = is_array($item) ? $item : [];
    if (!$includeSensitive && isset($item['ip'])) {
        unset($item['ip']);
    }
    return $item;
}

function getPublicHistory($history, $includeSensitive = false) {
    if (!is_array($history)) {
        return [];
    }
    $out = [];
    foreach ($history as $item) {
        $out[] = getPublicHistoryRecord($item, $includeSensitive);
    }
    return $out;
}

function isAllowedUploadMime($mimeType, $allowedTypes) {
    $mimeType = strtolower(trim((string)$mimeType));
    if ($mimeType === '') {
        return true;
    }
    return in_array($mimeType, $allowedTypes, true);
}

function safeStoredExtension($name) {
    $ext = strtolower(pathinfo((string)$name, PATHINFO_EXTENSION));
    if ($ext === '' || !preg_match('/^[a-z0-9]{1,8}$/', $ext)) {
        return '';
    }
    $blocked = ['exe', 'bat', 'com', 'cmd', 'scr', 'pif', 'vbs', 'js', 'jar', 'php', 'asp', 'jsp', 'html', 'htm', 'svg', 'xhtml'];
    if (in_array($ext, $blocked, true)) {
        return '';
    }
    return $ext;
}

function return_bytes($val) {
    $val = trim($val);
    $last = strtolower($val[strlen($val)-1]);
    $val = intval($val);
    switch($last) {
        case 'g':
            $val *= 1024;
        case 'm':
            $val *= 1024;
        case 'k':
            $val *= 1024;
    }
    return $val;
}

function validateRoom($room) {
    if (!$room) {
        respond(false, null, '房间ID不能为空');
    }

    // 支持格式：
    // - PIN码：6位数字
    // - 自定义房间号：字母、数字，3-12位（简化）
    // - 旧版本兼容
    if (!preg_match('/^\d{6}$/', $room) &&                     // 6位数字PIN
        !preg_match('/^[a-zA-Z0-9]{3,12}$/', $room) &&         // 简化的自定义房间号
        !preg_match('/^[a-zA-Z]+-[a-f0-9]{6}$/', $room) &&     // 旧版本单词+hex
        !preg_match('/^[a-f0-9]{16}$/', $room)) {              // 最旧版本hex
        respond(false, null, '无效的房间ID格式');
    }

    return true;
}

function getRoomFile($room) {
    return ROOMS_DIR . '/' . $room . '.json';
}

function loadRoomData($room) {
    $file = getRoomFile($room);
    $encryptionDefaults = [
        'enabled' => false,
        'key' => null,
        'updated_at' => null,
        'updated_by' => null
    ];
    $defaultEncryption = buildEncryptionState(true, 'system');
    $defaults = [
        'messages' => [],
        'files' => [],
        'created' => time(),
        'last_access' => time(),
        'clients' => [],
        'encryption' => $defaultEncryption,
        'kicked' => []
    ];

    if (!file_exists($file)) {
        return $defaults;
    }

    $data = json_decode(file_get_contents($file), true);
    if (!is_array($data)) {
        $data = [];
    }

    $data = array_merge($defaults, $data);

    if (!isset($data['messages']) || !is_array($data['messages'])) {
        $data['messages'] = [];
    }
    if (!isset($data['files']) || !is_array($data['files'])) {
        $data['files'] = [];
    }
    if (!isset($data['clients']) || !is_array($data['clients'])) {
        $data['clients'] = [];
    }
    if (!isset($data['kicked']) || !is_array($data['kicked'])) {
        $data['kicked'] = [];
    }

    if (!isset($data['encryption']) || !is_array($data['encryption'])) {
        $data['encryption'] = $defaultEncryption;
    } else {
        $data['encryption'] = array_merge($encryptionDefaults, $data['encryption']);
        $data['encryption']['enabled'] = !empty($data['encryption']['enabled']);
        if ($data['encryption']['enabled']) {
            if (empty($data['encryption']['key'])) {
                $data['encryption'] = buildEncryptionState(true, $data['encryption']['updated_by'] ?? 'system');
            }
        } else {
            $data['encryption']['key'] = null;
            $data['encryption']['updated_at'] = null;
            $data['encryption']['updated_by'] = null;
        }
    }

    return $data;
}

function saveRoomData($room, $data) {
    $file = getRoomFile($room);
    // Add LOCK_EX to reduce concurrent write corruption
    return file_put_contents($file, json_encode($data, JSON_UNESCAPED_UNICODE), LOCK_EX);
}

function withRoomLock($room, $callback) {
    $file = getRoomFile($room);
    $lockFile = $file . '.lock';
    $lockHandle = fopen($lockFile, 'c');
    if (!$lockHandle) {
        return ['success' => false, 'error' => '无法创建房间锁'];
    }

    try {
        if (!flock($lockHandle, LOCK_EX)) {
            fclose($lockHandle);
            return ['success' => false, 'error' => '无法锁定房间数据'];
        }

        $roomData = loadRoomData($room);
        $callbackResult = $callback($roomData);
        if (!is_array($callbackResult) || count($callbackResult) < 2) {
            flock($lockHandle, LOCK_UN);
            fclose($lockHandle);
            return ['success' => false, 'error' => '房间更新回调返回无效'];
        }

        $newRoomData = $callbackResult[0];
        $responseData = $callbackResult[1];
        if (saveRoomData($room, $newRoomData) === false) {
            flock($lockHandle, LOCK_UN);
            fclose($lockHandle);
            return ['success' => false, 'error' => '保存房间数据失败'];
        }

        flock($lockHandle, LOCK_UN);
        fclose($lockHandle);
        return ['success' => true, 'data' => $responseData];
    } catch (Exception $e) {
        @flock($lockHandle, LOCK_UN);
        @fclose($lockHandle);
        return ['success' => false, 'error' => $e->getMessage()];
    }
}

// Compute the next global item ID across messages and files (prevents collisions)
function nextItemId($data) {
    $maxId = 0;
    if (isset($data['messages']) && is_array($data['messages'])) {
        foreach ($data['messages'] as $m) {
            if (isset($m['id'])) {
                $id = (int)$m['id'];
                if ($id > $maxId) $maxId = $id;
            }
        }
    }
    if (isset($data['files']) && is_array($data['files'])) {
        foreach ($data['files'] as $f) {
            if (isset($f['id'])) {
                $id = (int)$f['id'];
                if ($id > $maxId) $maxId = $id;
            }
        }
    }
    return $maxId + 1;
}

function formatFileSize($bytes) {
    if ($bytes === 0) return '0 B';
    $sizes = ['B', 'KB', 'MB', 'GB'];
    $factor = floor(log($bytes, 1024));
    return round($bytes / pow(1024, $factor), 2) . ' ' . $sizes[$factor];
}

function cleanupOldFiles() {
    $now = time();

    // 清理超过1小时未访问的房间
    $files = glob(ROOMS_DIR . '/*.json');
    foreach ($files as $file) {
        $data = json_decode(file_get_contents($file), true);
        if ($data) {
            $lastAccess = $data['last_access'] ?? filemtime($file);
            if (($now - $lastAccess) > FILE_TTL) {
                // 删除关联的上传文件
                if (isset($data['files'])) {
                    foreach ($data['files'] as $fileRecord) {
                        $fileInfo = json_decode($fileRecord['content'], true);
                        if ($fileInfo && isset($fileInfo['filename'])) {
                            $uploadFile = UPLOADS_DIR . '/' . $fileInfo['filename'];
                            if (file_exists($uploadFile)) {
                                unlink($uploadFile);
                            }
                        }
                    }
                }
                // 删除房间文件
                unlink($file);
            }
        }
    }

    // 清理孤立的上传文件（超过1小时的）
    $uploadFiles = glob(UPLOADS_DIR . '/*');
    foreach ($uploadFiles as $file) {
        if (($now - filemtime($file)) > FILE_TTL) {
            unlink($file);
        }
    }
}

// 定期清理（10%概率）
if (rand(1, 10) === 1) {
    cleanupOldFiles();
}
?>
