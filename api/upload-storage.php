<?php
// Shared rules extracted from upload.php. This file is not an HTTP endpoint.
if (isset($_SERVER['SCRIPT_FILENAME']) && realpath($_SERVER['SCRIPT_FILENAME']) === __FILE__) {
    http_response_code(404);
    exit();
}

function validFileEnvelope($value, $wireSize) {
    if (!is_array($value) || count($value) !== 7) return false;
    foreach (['format', 'id', 'size', 'chunkBytes', 'count', 'iv', 'manifest'] as $key) if (!array_key_exists($key, $value)) return false;
    // Sealed manifest is opaque, never decoded or interpreted by the server.
    if ($value['format'] !== 'cipheroom-secretstream-v1' || !is_int($value['size']) || $value['size'] !== $wireSize || $wireSize < 0 || $wireSize > MAX_FILE_SIZE) return false;
    foreach (['id', 'iv', 'manifest'] as $key) if (!is_string($value[$key]) || $value[$key] === '' || strlen($value[$key]) > ($key === 'manifest' ? 16384 : 256)) return false;
    return is_int($value['chunkBytes']) && $value['chunkBytes'] > 0 && $value['chunkBytes'] <= 1048576 && is_int($value['count']) && $value['count'] > 0 && $value['count'] <= MAX_FILE_SIZE;
}
function validateUploadContract($data, $metadata) {
    if (array_key_exists('_room_instance', $metadata) && $metadata['_room_instance'] !== ($data['room_instance'] ?? null)) throw new RuntimeException('ROOM_INSTANCE_MISMATCH', 409);
    if (!isE2EERoom($data)) {
        if (isset($metadata['fileEnvelope'])) throw new RuntimeException('ROOM_MODE_MISMATCH', 409);
        return;
    }
    if (($metadata['encrypted'] ?? null) !== true || ($metadata['envelopeVersion'] ?? null) !== 1 ||
        !validFileEnvelope($metadata['fileEnvelope'] ?? null, $metadata['_wire_size'] ?? -1) ||
        ($metadata['name'] ?? '') !== 'encrypted.bin' || ($metadata['type'] ?? '') !== 'application/octet-stream' ||
        ($metadata['size'] ?? -1) !== ($metadata['_wire_size'] ?? -2) || !empty($metadata['voice'])) throw new RuntimeException('E2EE_REQUIRED', 400);
}

function uploadMetadata($file, $fields) {
    if (isset($fields['fileEnvelope']) || isset($fields['envelopeVersion'])) {
        $raw = $fields['fileEnvelope'] ?? null;
        if (!is_string($raw) || strlen($raw) > 16384 || strlen($raw) === 0) return ['error' => '无效的fileEnvelope'];
        $envelope = json_decode($raw, true);
        if (!validFileEnvelope($envelope, (int)$file['size'])) return ['error' => '无效的fileEnvelope'];
        if (($fields['encrypted'] ?? null) !== 'true' || ($fields['envelopeVersion'] ?? null) !== '1' ||
            ($fields['originalName'] ?? null) !== 'encrypted.bin' || ($fields['originalType'] ?? null) !== 'application/octet-stream' ||
            ($fields['originalSize'] ?? null) !== (string)$file['size'] || $file['name'] !== 'encrypted.bin' || $file['type'] !== 'application/octet-stream') return ['error' => 'E2EE上传必须使用密文元数据'];
        foreach (['isVoice', 'voiceDuration', 'voiceMime'] as $field) if (isset($fields[$field])) return ['error' => '语音元数据必须封装于密文'];
        $metadata = ['name' => 'encrypted.bin', 'type' => 'application/octet-stream', 'size' => (int)$file['size'], 'encrypted' => true,
            'voice' => false, 'duration' => 0, 'mime' => '', 'envelopeVersion' => 1, 'fileEnvelope' => $envelope, '_wire_size' => (int)$file['size']];
        if (array_key_exists('room_instance', $fields)) $metadata['_room_instance'] = $fields['room_instance'];
        return $metadata;
    }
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
        validateUploadContract($roomData, $metadata);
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
        if (isset($metadata['fileEnvelope'])) {
            $content['envelopeVersion'] = 1;
            $content['fileEnvelope'] = $metadata['fileEnvelope'];
        }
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
