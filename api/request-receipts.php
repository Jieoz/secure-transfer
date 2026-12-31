<?php
// Private business-request receipts. Reuses the room's existing atomic commit/lock.
// Scope and conflict semantics follow Stripe's documented idempotent requests;
// no third-party implementation or dependency is copied.
define('REQUEST_RECEIPT_TTL', 3600);
define('REQUEST_RECEIPT_LIMIT', 2048);

function requestIdentity($fields, $required = false) {
    try { return checkedRequestIdentity($fields, $required); }
    catch (RuntimeException $e) { http_response_code($e->getCode()); respond(false, null, $e->getMessage()); }
}

function checkedRequestIdentity($fields, $required = false) {
    if (!array_key_exists('request_id', $fields) && !$required) return null;
    $id = $fields['request_id'] ?? null;
    $client = $fields['client_id'] ?? null;
    if (!is_string($id) || !preg_match('/^[A-Za-z0-9_-]{16,128}$/D', $id) ||
        !is_string($client) || $client === '' || sanitizeClientId($client) !== $client) {
        throw new RuntimeException('缺少或无效的request_id/client_id', 400);
    }
    return ['request_id' => $id, 'client_id' => $client];
}

function requestReceiptKey($identity, $operation) {
    return hash('sha256', $identity['client_id'] . ':' . $operation . ':' . $identity['request_id']);
}

function requestReceiptState($data, $operation, $receipt) {
    $collection = $operation === 'message' ? 'messages' : 'files';
    foreach (($data[$collection] ?? []) as $record) {
        if (isset($record['id']) && $record['id'] === $receipt['result']['id']) return 'committed';
    }
    return 'removed';
}

function replayRequestReceipt($data, $operation, $receipt) {
    $result = $receipt['result'];
    $result['request_state'] = requestReceiptState($data, $operation, $receipt);
    $result['receipt_expires_at'] = $receipt['expires_at'];
    return $result;
}

function requestCanonicalValue($value) {
    if (!is_array($value)) return $value;
    if (array_keys($value) !== range(0, count($value) - 1)) ksort($value, SORT_STRING);
    foreach ($value as $key => $item) $value[$key] = requestCanonicalValue($item);
    return $value;
}

function requestFingerprint($parameters) {
    $json = json_encode(requestCanonicalValue($parameters), JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION);
    if ($json === false) throw new RuntimeException('请求参数无法保存', 400);
    return hash('sha256', $json);
}

function lookupRequestReceipt($data, $identity, $operation, $fingerprint = null) {
    if ($identity === null) return null;
    $key = requestReceiptKey($identity, $operation);
    $receipts = $data['_request_receipts'] ?? [];
    if (!is_array($receipts)) throw new RuntimeException('请求回执无法读取', 500);
    if (!array_key_exists($key, $receipts)) return null;
    $receipt = $receipts[$key];
    if (!is_array($receipt) || !isset($receipt['expires_at'], $receipt['result']['id'], $receipt['fingerprint']) ||
        !is_int($receipt['expires_at']) || !is_array($receipt['result']) || !is_string($receipt['fingerprint'])) {
        throw new RuntimeException('请求回执无法读取', 500);
    }
    if ($receipt['expires_at'] <= time()) return null;
    if ($fingerprint !== null && ($receipt['fingerprint'] ?? '') !== $fingerprint) {
        throw new RuntimeException('request_id已用于不同参数', 409);
    }
    return $receipt;
}

function admitRequestReceipt(&$data, $identity) {
    if ($identity === null) return;
    if (!isset($data['_request_receipts'])) $data['_request_receipts'] = [];
    if (!is_array($data['_request_receipts'])) throw new RuntimeException('请求回执无法读取', 500);
    foreach ($data['_request_receipts'] as $key => $receipt) {
        if (!is_array($receipt)) throw new RuntimeException('请求回执无法读取', 500);
        if (($receipt['expires_at'] ?? 0) <= time()) unset($data['_request_receipts'][$key]);
    }
    if (count($data['_request_receipts']) >= REQUEST_RECEIPT_LIMIT) throw new RuntimeException('请求回执已满，请稍后重试', 429);
}

function recordRequestReceipt(&$data, $identity, $operation, $result, $fingerprint) {
    if ($identity === null) return $result;
    $expires = time() + REQUEST_RECEIPT_TTL;
    $data['_request_receipts'][requestReceiptKey($identity, $operation)] = [
        'result' => $result, 'expires_at' => $expires, 'fingerprint' => $fingerprint
    ];
    $result['request_state'] = 'committed';
    $result['receipt_expires_at'] = $expires;
    return $result;
}

// Caller already validated the mode and instance under the same room lock.
function appendRoomMessage($data, $message, $identity, $fingerprint) {
    $receipt = lookupRequestReceipt($data, $identity, 'message', $fingerprint);
    if ($receipt !== null) return [$data, replayRequestReceipt($data, 'message', $receipt)];
    admitRequestReceipt($data, $identity);
    $id = nextItemId($data);
    $data['messages'][] = ['id' => $id, 'type' => 'message', 'content' => $message,
        'timestamp' => time(), 'ip' => $_SERVER['REMOTE_ADDR'] ?? 'unknown'];
    $data['last_access'] = time();
    $response = recordRequestReceipt($data, $identity, 'message', ['id' => $id], $fingerprint);
    return [$data, $response];
}
