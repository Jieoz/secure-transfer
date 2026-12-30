<?php
// Shared rules extracted from upload.php. This file is not an HTTP endpoint.
if (isset($_SERVER['SCRIPT_FILENAME']) && realpath($_SERVER['SCRIPT_FILENAME']) === __FILE__) {
    http_response_code(404);
    exit();
}

function uploadMetadata($file, $fields) {
    $encrypted = ($fields['encrypted'] ?? 'false') === 'true';
    $originalName = $encrypted ? ($fields['originalName'] ?? $file['name']) : $file['name'];
    $originalType = $encrypted ? ($fields['originalType'] ?? $file['type']) : $file['type'];
    $originalSize = $encrypted ? intval($fields['originalSize'] ?? $file['size']) : $file['size'];
    $originalName = basename(str_replace('\\', '/', (string)$originalName));
    if ($originalName === '' || $originalName === '.' || $originalName === '..') {
        $originalName = 'file';
    }
    $originalName = substr($originalName, 0, 180);
    // Keep the existing byte cap without splitting a UTF-8 filename mid-codepoint.
    while ($originalName !== '' && preg_match('//u', $originalName) !== 1) {
        $originalName = substr($originalName, 0, -1);
    }
    if ($originalName === '') $originalName = 'file';
    $allowedTypes = [
        'application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'text/plain', 'text/csv', 'application/rtf',
        'image/jpeg', 'image/png', 'image/gif', 'image/bmp', 'image/webp',
        'audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/webm', 'audio/mp4', 'video/mp4', 'video/mpeg', 'video/quicktime',
        'application/zip', 'application/x-rar-compressed', 'application/x-7z-compressed',
        'application/gzip', 'application/x-tar', 'application/json', 'application/xml'
    ];
    if (!isAllowedUploadMime($originalType, $allowedTypes)) {
        return ['error' => '不支持的文件类型'];
    }
    return [
        'name' => $originalName, 'type' => $originalType, 'size' => $originalSize, 'encrypted' => $encrypted,
        'voice' => isset($fields['isVoice']) && $fields['isVoice'] === 'true',
        'duration' => isset($fields['voiceDuration']) ? max(0, floatval($fields['voiceDuration'])) : 0,
        'mime' => $fields['voiceMime'] ?? ''
    ];
}

function newStoredFilename($name) {
    $filename = uniqid('', true) . '_' . time();
    $extension = safeStoredExtension($name);
    return $filename . ($extension !== '' ? '.' . $extension : '');
}

function ensureUploadDirectory() {
    if (!is_dir(UPLOADS_DIR) && !mkdir(UPLOADS_DIR, 0755, true)) {
        return ['success' => false, 'error' => '无法创建上传目录'];
    }
    if (!is_writable(UPLOADS_DIR) && (!@chmod(UPLOADS_DIR, 0755) || !is_writable(UPLOADS_DIR))) {
        return ['success' => false, 'error' => '上传目录不可写，无法修复权限'];
    }
    return ['success' => true];
}

function uploadRecordResult($record) {
    $info = json_decode($record['content'], true);
    return ['id' => $record['id'], 'filename' => $info['filename'], 'originalName' => $info['name']];
}

function findUploadReceipt($roomData, $uploadId) {
    $marker = hash('sha256', $uploadId);
    foreach ($roomData['files'] as $record) {
        if (isset($record['_upload_id']) && $record['_upload_id'] === $marker) {
            return uploadRecordResult($record);
        }
    }
    return null;
}

// Both legacy POST and completed resumable payloads enter this one storage path.
// The room lock covers the move and record commit, so cleanup cannot race the move.
function saveUploadedPayload($room, $source, $metadata, $httpUpload, $filename = null, $uploadId = null, $clientId = null, $identity = null, $fingerprint = null) {
    $dirCheck = ensureUploadDirectory();
    if (!$dirCheck['success']) {
        return $dirCheck;
    }
    $filename = $filename === null ? newStoredFilename($metadata['name']) : $filename;
    $path = UPLOADS_DIR . '/' . $filename;
    $result = withRoomLock($room, function ($roomData) use ($source, $metadata, $httpUpload, $filename, $path, $uploadId, $clientId, $identity, $fingerprint) {
        if ($identity !== null) {
            $receipt = lookupRequestReceipt($roomData, $identity, 'upload', $fingerprint);
            if ($receipt !== null) return [$roomData, replayRequestReceipt($roomData, 'upload', $receipt)];
            admitRequestReceipt($roomData, $identity);
        }
        if ($clientId !== null && !isKnownClient($roomData, $clientId)) {
            return [$roomData, ['error' => '未登记的客户端不能上传文件']];
        }
        if ($uploadId !== null) {
            $receipt = findUploadReceipt($roomData, $uploadId);
            if ($receipt !== null) {
                return [$roomData, $receipt];
            }
        }
        // A prior crash may have moved the private payload but not committed history.
        // If a cross-filesystem rename died while copying, a partial target may
        // coexist with the intact source. Always replace it from that source.
        if (!is_file($path) || (!$httpUpload && is_file($source))) {
            if (!is_file($source) || ($httpUpload ? !@move_uploaded_file($source, $path) : !@rename($source, $path))) {
                return [$roomData, ['error' => '文件保存失败']];
            }
        } elseif ($httpUpload) {
            return [$roomData, ['error' => '文件保存失败']];
        }
        $content = [
            'name' => $metadata['name'], 'filename' => $filename, 'type' => $metadata['type'],
            'size' => $metadata['size'], 'encrypted' => $metadata['encrypted']
        ];
        if ($metadata['voice']) {
            $content['voice'] = true;
            $content['duration'] = $metadata['duration'];
            $content['mime'] = $metadata['mime'] !== '' ? $metadata['mime'] : ($metadata['type'] ?: 'audio/webm');
        }
        $record = [
            'id' => nextItemId($roomData), 'type' => $metadata['voice'] ? 'voice' : 'file',
            'content' => json_encode($content, JSON_UNESCAPED_UNICODE), 'timestamp' => time(),
            'ip' => $_SERVER['REMOTE_ADDR'] ?? 'unknown'
        ];
        if ($uploadId !== null) {
            $record['_upload_id'] = hash('sha256', $uploadId);
        }
        $roomData['files'][] = $record;
        $roomData['last_access'] = time();
        $response = uploadRecordResult($record);
        if ($identity !== null) $response = recordRequestReceipt($roomData, $identity, 'upload', $response, $fingerprint);
        return [$roomData, $response];
    });
    if ((!$result['success'] || isset($result['data']['error'])) && $httpUpload) {
        @unlink($path);
    }
    return $result;
}
