<?php
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/compat.php';
header('Cache-Control: no-store');
try {
    if ($_SERVER['REQUEST_METHOD'] === 'GET') respond(true, dropLookup($_GET['room'] ?? null));
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') throw new RuntimeException('只支持GET/POST', 405);
    if ($_POST || array_keys($_FILES) !== ['file']) throw new RuntimeException('请仅上传一个文件', 400);
    respond(true, dropCreate($_FILES['file']));
} catch (RuntimeException $e) {
    http_response_code($e->getCode());
    respond(false, null, $e->getMessage());
}
