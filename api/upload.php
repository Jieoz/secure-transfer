<?php
require_once 'config.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    respond(false, null, '只支持POST请求');
}

// 检查POST请求是否因为体积过大被截断
$postMaxSize = ini_get('post_max_size');
$uploadMaxSize = ini_get('upload_max_filesize');

if (empty($_POST) && !empty($_SERVER['CONTENT_LENGTH'])) {
    $contentLength = $_SERVER['CONTENT_LENGTH'];
    $maxSize = min(
        return_bytes($postMaxSize),
        return_bytes($uploadMaxSize)
    );

    if ($contentLength > $maxSize) {
        respond(false, null, "文件大小超过服务器限制。当前限制: upload_max_filesize={$uploadMaxSize}, post_max_size={$postMaxSize}。请联系管理员调整配置。");
    }
}

$room = $_POST['room'] ?? '';
if (empty($room)) {
    respond(false, null, '房间ID不能为空，无法上传文件。');
}

validateRoom($room);

if (!isset($_FILES['file'])) {
    respond(false, null, '没有收到要上传的文件');
}

$file = $_FILES['file'];

if ($file['error'] !== UPLOAD_ERR_OK) {
    $errorMessages = [
        UPLOAD_ERR_INI_SIZE => '文件大小超过服务器限制',
        UPLOAD_ERR_FORM_SIZE => '文件大小超过表单限制',
        UPLOAD_ERR_PARTIAL => '文件上传不完整',
        UPLOAD_ERR_NO_FILE => '没有文件被上传',
        UPLOAD_ERR_NO_TMP_DIR => '临时目录不存在',
        UPLOAD_ERR_CANT_WRITE => '文件写入失败',
        UPLOAD_ERR_EXTENSION => '文件上传被扩展名禁止'
    ];

    $errorMessage = $errorMessages[$file['error']] ?? '未知的上传错误';
    respond(false, null, $errorMessage);
}

if ($file['size'] > MAX_FILE_SIZE) {
    respond(false, null, '文件大小不能超过 500MB');
}

$encrypted = ($_POST['encrypted'] ?? 'false') === 'true';
$originalName = $encrypted ? ($_POST['originalName'] ?? $file['name']) : $file['name'];
$originalType = $encrypted ? ($_POST['originalType'] ?? $file['type']) : $file['type'];
$originalSize = $encrypted ? intval($_POST['originalSize'] ?? $file['size']) : $file['size'];
$originalName = basename(str_replace('\\', '/', (string)$originalName));
if ($originalName === '' || $originalName === '.' || $originalName === '..') {
    $originalName = 'file';
}
$originalName = substr($originalName, 0, 180);

$isVoice = (isset($_POST['isVoice']) && $_POST['isVoice'] === 'true');
$voiceDuration = isset($_POST['voiceDuration']) ? floatval($_POST['voiceDuration']) : 0;
$voiceMime = $_POST['voiceMime'] ?? '';

$allowedTypes = [
    'application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/plain', 'text/csv', 'application/rtf',
    'image/jpeg', 'image/png', 'image/gif', 'image/bmp', 'image/webp',
    'audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/webm', 'audio/mp4', 'video/mp4', 'video/mpeg', 'video/quicktime',
    'application/zip', 'application/x-rar-compressed', 'application/x-7z-compressed',
    'application/gzip', 'application/x-tar',
    'application/json', 'application/xml'
];

$mimeToCheck = $encrypted ? $originalType : $file['type'];
if (!isAllowedUploadMime($mimeToCheck, $allowedTypes)) {
    error_log("Blocked file upload: type={$mimeToCheck}");
    respond(false, null, '不支持的文件类型');
}

$extension = safeStoredExtension($originalName);
$filename = uniqid('', true) . '_' . time();
if ($extension !== '') {
    $filename .= '.' . $extension;
}

$uploadPath = UPLOADS_DIR . '/' . $filename;

// 检查并修复上传目录
function ensureUploadDirectory() {
    // 检查目录是否存在
    if (!is_dir(UPLOADS_DIR)) {
        if (!mkdir(UPLOADS_DIR, 0755, true)) {
            return ['success' => false, 'error' => '无法创建上传目录'];
        }
    }
    
    // 尝试修复权限
    if (!is_writable(UPLOADS_DIR)) {
        // 尝试设置权限
        if (@chmod(UPLOADS_DIR, 0755)) {
            // 再次检查
            if (!is_writable(UPLOADS_DIR)) {
                return ['success' => false, 'error' => '上传目录权限修复失败'];
            }
        } else {
            return ['success' => false, 'error' => '上传目录不可写，无法修复权限'];
        }
    }
    
    return ['success' => true];
}

$dirCheck = ensureUploadDirectory();
if (!$dirCheck['success']) {
    respond(false, null, $dirCheck['error']);
}

// 检查临时文件是否存在
if (!file_exists($file['tmp_name'])) {
    respond(false, null, '临时文件不存在');
}

// 尝试移动文件并提供详细错误信息
if (!move_uploaded_file($file['tmp_name'], $uploadPath)) {
    error_log('File upload failed for room ' . $room);
    respond(false, null, '文件保存失败');
}

$result = withRoomLock($room, function ($roomData) use ($originalName, $filename, $originalType, $originalSize, $encrypted, $isVoice, $voiceDuration, $voiceMime) {
    $recordContent = [
        'name' => $originalName,
        'filename' => $filename,
        'type' => $originalType,
        'size' => $originalSize,
        'encrypted' => $encrypted
    ];

    if ($isVoice) {
        $recordContent['voice'] = true;
        $recordContent['duration'] = $voiceDuration > 0 ? $voiceDuration : 0;
        $recordContent['mime'] = $voiceMime !== '' ? $voiceMime : ($originalType ?: 'audio/webm');
    }

    $fileRecord = [
        'id' => nextItemId($roomData),
        'type' => $isVoice ? 'voice' : 'file',
        'content' => json_encode($recordContent, JSON_UNESCAPED_UNICODE),
        'timestamp' => time(),
        'ip' => $_SERVER['REMOTE_ADDR'] ?? 'unknown'
    ];

    $roomData['files'][] = $fileRecord;
    $roomData['last_access'] = time();

    return [$roomData, [
        'id' => $fileRecord['id'],
        'filename' => $filename,
        'originalName' => $originalName
    ]];
});

if (!$result['success'] || isset($result['data']['error'])) {
    @unlink($uploadPath);
    respond(false, null, $result['error'] ?? ($result['data']['error'] ?? '保存文件记录失败'));
}

respond(true, $result['data']);
?>
