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

if (!is_int($file['error'] ?? null)) { http_response_code(400); respond(false, null, '上传文件无效'); }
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

require_once __DIR__ . '/upload-storage.php';
require_once __DIR__ . '/request-receipts.php';
$identity = requestIdentity($_POST);
try { $result = saveFormUpload($file, $_POST, $identity); }
catch (RuntimeException $e) { http_response_code($e->getCode()); respond(false, null, $e->getMessage()); }
if (!$result['success'] || isset($result['data']['error'])) {
    http_response_code($result['status'] ?? 500);
    respond(false, null, $result['error'] ?? ($result['data']['error'] ?? '保存文件记录失败'));
}
respond(true, $result['data']);

