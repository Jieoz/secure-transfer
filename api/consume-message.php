<?php
require_once 'config.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    respond(false, null, '仅支持POST请求');
}

$input = json_decode(file_get_contents('php://input'), true);
if (!$input) {
    respond(false, null, '无效的JSON');
}

$room = $input['room'] ?? '';
$id = intval($input['id'] ?? 0);
$actorId = sanitizeClientId($input['client_id'] ?? '');

validateRoom($room);
if ($id <= 0) {
    respond(false, null, '无效的消息ID');
}
if (!$actorId) {
    respond(false, null, '缺少或无效的client_id');
}

$result = withRoomLock($room, function ($data) use ($id, $actorId, $input) {
    validateRoomInstance($data, $input);
    if (!isKnownClient($data, $actorId)) {
        return [$data, ['error' => '未登记的客户端不能消费消息']];
    }

    $found = false;
    if (isset($data['messages']) && is_array($data['messages'])) {
        foreach ($data['messages'] as $idx => $msg) {
            if (isset($msg['id']) && intval($msg['id']) === $id) {
                if (!isset($msg['type']) || $msg['type'] !== 'message') {
                    return [$data, ['error' => '只能消费文本消息']];
                }
                // Seed the watermark for rooms created before persistent item IDs.
                $data['item_sequence'] = max((int)($data['item_sequence'] ?? 0), (int)$msg['id']);
                array_splice($data['messages'], $idx, 1);
                $found = true;
                break;
            }
        }
    }

    if (!$found) {
        return [$data, ['error' => '消息不存在或已被处理']];
    }

    return [$data, ['removed_id' => $id]];
}, 'missingRoom');

if (!$result['success']) {
    http_response_code($result['status'] ?? 500);
    respond(false, null, $result['error'] ?? '保存失败');
}
if (isset($result['data']['error'])) {
    respond(false, null, $result['data']['error']);
}

respond(true, $result['data']);
?>
