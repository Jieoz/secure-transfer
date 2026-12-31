<?php
// Short-lived mailbox. Never put a ticket, an approval credential or a room key in the room record.
define('CIPHEROOM_READ_ONLY_LIFECYCLE', true);
require_once __DIR__ . '/config.php';
header('Cache-Control: no-store');

function pairHex($input, $name, $length = 64) {
    $value = $input[$name] ?? null;
    if (!is_string($value) || strlen($value) !== $length || !preg_match('/^[a-f0-9]+$/D', $value)) {
        throw new RuntimeException('PAIR_BAD_INPUT', 400);
    }
    return $value;
}

function pairTransition($data, $input) {
    validateRoomContract($data, $input, true);
    if (!isE2EERoom($data) || !isset($data['pair_check'])) throw new RuntimeException('PAIR_NOT_AVAILABLE', 409);
    $client = $input['client_id'];
    if (!isKnownClient($data, $client) || isset($data['kicked'][$client])) throw new RuntimeException('PAIR_CLIENT_GONE', 403);
    $now = time();
    $action = $input['action'];
    $records = $data['_pair_requests'] ?? [];
    foreach ($records as $id => $entry) {
        if ($entry['expires'] <= $now || !isKnownClient($data, $entry['client']) || isset($data['kicked'][$entry['client']])) unset($records[$id]);
    }
    if ($action === 'inbox') {
        $pending = [];
        foreach ($records as $id => $entry) {
            if ($entry['client'] !== $client && $entry['state'] === 'waiting') {
                $pending[] = ['id' => $id, 'public' => $entry['public'], 'ttl' => $entry['expires'] - $now];
            }
        }
        return [$data, ['pending' => $pending]];
    }
    $deciding = in_array($action, ['approve', 'reject'], true);
    $id = $deciding ? pairHex($input, 'id') : hash('sha256', pairHex($input, 'ticket'));
    $entry = $records[$id] ?? null;
    if ($action === 'request') {
        $public = pairHex($input, 'public');
        if ($entry !== null && ($entry['public'] !== $public || $entry['client'] !== $client)) {
            throw new RuntimeException('PAIR_CONFLICT', 409);
        }
        if ($entry === null) {
            foreach ($records as $k => $old) {
                if ($old['client'] === $client && $old['state'] === 'waiting') unset($records[$k]);
            }
            if (count($records) >= 24) throw new RuntimeException('PAIR_LIMIT', 429);
            $entry = ['client' => $client, 'public' => $public, 'state' => 'waiting', 'expires' => $now + 90];
        }
    } elseif ($entry === null) {
        throw new RuntimeException('PAIR_EXPIRED', 404);
    } elseif ($deciding) {
        if ($client === $entry['client'] || !hash_equals($data['pair_check'], hash('sha256', pairHex($input, 'grant')))) {
            throw new RuntimeException('PAIR_UNAUTHORIZED', 403);
        }
        $state = $action === 'approve' ? 'approved' : 'rejected';
        $box = $action === 'approve' ? pairHex($input, 'box', 160) : null;
        if ($entry['state'] !== 'waiting' && ($entry['state'] !== $state || ($entry['box'] ?? null) !== $box)) {
            throw new RuntimeException('PAIR_ALREADY_DECIDED', 409);
        }
        $entry['state'] = $state;
        if ($box !== null) $entry['box'] = $box;
    } else {
        if ($client !== $entry['client']) throw new RuntimeException('PAIR_UNAUTHORIZED', 403);
        if ($action === 'cancel') {
            if ($entry['state'] === 'approved') throw new RuntimeException('PAIR_ALREADY_DECIDED', 409);
            $entry['state'] = 'cancelled';
        }
    }
    $records[$id] = $entry;
    $data['_pair_requests'] = $records;
    $reply = ['id' => $id, 'state' => $entry['state'], 'ttl' => $entry['expires'] - $now];
    if (!$deciding) {
        $reply['check'] = $data['pair_check'];
        if (isset($entry['box'])) $reply['box'] = $entry['box'];
    }
    return [$data, $reply];
}

if ((int)($_SERVER['CONTENT_LENGTH'] ?? 0) > 2048) { http_response_code(400); respond(false, null, 'PAIR_BAD_INPUT'); }
$input = explicitRoomInput();
try {
    $fields = ['request' => ['ticket', 'public'], 'status' => ['ticket'], 'cancel' => ['ticket'],
        'inbox' => [], 'approve' => ['id', 'grant', 'box'], 'reject' => ['id', 'grant']];
    $action = $input['action'] ?? null;
    if (!is_string($action) || !isset($fields[$action]) || ($input['mode'] ?? null) !== 'e2ee-v1' ||
        array_diff(array_keys($input), ['room','mode','envelopeVersion','room_instance','client_id','action'], $fields[$action])) {
        throw new RuntimeException('PAIR_BAD_INPUT', 400);
    }
    pairHex($input, 'room_instance', 32);
    $room = $input['room'];
    if ($action === 'request') limitRoomAccess('pair');
    if ($action === 'inbox' || $action === 'status') {
        // Share the same snapshot/lock order as room lookup without extending retention.
        $data = roomSnapshot($room);
        if (!is_array($data)) missingRoom();
        respond(true, pairTransition($data, $input)[1]);
    }
    finishRoomTransaction(withRoomLock($room, function ($data) use ($input) {
        return pairTransition($data, $input);
    }, 'missingRoom'));
} catch (RuntimeException $error) {
    http_response_code(in_array($error->getCode(), [400,403,404,409,429], true) ? $error->getCode() : 500);
    respond(false, null, $error->getMessage());
}
