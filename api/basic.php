<?php
// Ordinary HTML forms for clients without scripts, cookies or writable PHP sessions.
require_once __DIR__ . '/config.php';
header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-store');
header('Referrer-Policy: no-referrer');

function basicHtml($value) {
    return htmlspecialchars((string)$value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}
function basicField($input, $name) {
    return is_string($input[$name] ?? null) ? $input[$name] : '';
}
function basicId() { return bin2hex(random_bytes(16)); }
function basicValidId($value) { return is_string($value) && preg_match('/^[0-9a-f]{32}$/D', $value); }
function basicSpoken($room) { return preg_replace('/^(\d{3})(\d{3})$/D', '$1 $2', $room); }
function basicNumber() {
    // compatEnter may also join an existing room. Never deliberately reuse a busy number.
    for ($i = 0; $i < 12; ++$i) {
        $room = sprintf('%06d', random_int(0, 999999));
        if (!file_exists(getRoomFile($room))) return $room;
    }
    throw new RuntimeException('BUSY', 503);
}
function basicContext($room, $client, $instance) {
    if ($client === null) return;
    foreach (['room' => $room, 'client_id' => $client, 'room_instance' => $instance] as $name => $value) {
        echo '<input type="hidden" name="', $name, '" value="', basicHtml($value), '">';
    }
}
function basicDownload($room, $instance, $data, $pickup = false) {
    if (!is_array($data) || !empty($data['encrypted']) || basicField($data, 'filename') === '') {
        echo '此文件请用完整版查看。';
        return;
    }
    $query = ['room' => $room, 'file' => $data['filename']];
    if ($instance !== null && $instance !== '') $query['room_instance'] = $instance;
    echo '<a class="fl"', $pickup ? ' id="dropDownload"' : '', ' href="download.php?',
        basicHtml(http_build_query($query, '', '&')), '">下载 ', basicHtml(basicField($data, 'name') ?: '文件'),
        '</a> (', (int)($data['size'] ?? 0), ' 字节)';
}
function basicRow($room, $instance, $row) {
    echo '<li><span class="meta">', gmdate('H:i', (int)($row['timestamp'] ?? 0) + 8 * 3600), '  </span>';
    $content = $row['content'] ?? '';
    if (in_array($row['type'] ?? '', ['file', 'voice'], true)) {
        basicDownload($room, $instance, is_string($content) ? json_decode($content, true) : $content);
    } elseif (is_array($content)) {
        echo !empty($content['encrypted']) ? '[加密消息，请用完整版查看]' : basicHtml(basicField($content, 'data'));
    } else {
        echo basicHtml($content);
    }
    echo '</li>';
}
function basicSend($action, $room, $client, $instance, $draft) {
    $request = basicField($_POST, 'request_id');
    if (!basicValidId($request)) throw new RuntimeException('INVALID_FORM', 400);
    if ($action === 'send') {
        if (trim($draft) === '') return '消息未发送，请输入文字。';
        if (strlen($draft) > 5000) return '消息未发送，请缩短至 5000 字节以内。';
        compatSendText($room, $client, $instance, $draft, $request);
    } else {
        $file = $_FILES['file'] ?? null;
        if (!is_array($file) || ($file['error'] ?? null) !== UPLOAD_ERR_OK ||
            !is_string($file['name'] ?? null) || !is_string($file['type'] ?? null) ||
            !is_string($file['tmp_name'] ?? null) || !is_uploaded_file($file['tmp_name']) ||
            !is_int($file['size'] ?? null) || $file['size'] > MAX_FILE_SIZE) {
            return '未收到完整文件，请检查大小并重新选择。';
        }
        try {
            compatSendFile($room, $client, $instance, $file, $request);
        } catch (RuntimeException $e) {
            if ($e->getCode() !== 400) throw $e;
            return '上传失败，请检查文件大小和格式后重新选择。';
        }
    }
    return '';
}

$post = ($_SERVER['REQUEST_METHOD'] ?? '') === 'POST';
$action = $post ? basicField($_POST, 'action') : (isset($_GET['room']) ? 'join' : 'home');
$room = preg_replace('/^(\d{3})\s+(\d{3})$/D', '$1$2', trim(basicField($post ? $_POST : $_GET, 'room')));
$client = $instance = $pickup = null;
$joined = $offer = false;
$rows = [];
$status = '房间号为 3–12 位字母或数字。';
$draft = $notice = '';
try {
    if ($post && !in_array($action, ['create', 'new', 'refresh', 'send', 'upload'], true)) {
        throw new RuntimeException('INVALID_FORM', 400);
    }
    if ($action === 'new') $room = basicNumber();
    if ($action !== 'home') {
        $custom = preg_match('/^[a-zA-Z0-9]{3,12}$/D', $room);
        if (!validRoomId($room) || ($action === 'create' && !$custom)) {
            $room = '';
            throw new RuntimeException('INVALID_ROOM', 400);
        }
        require_once __DIR__ . '/compat.php';
        if (in_array($action, ['join', 'create', 'new'], true)) {
            $client = basicId();
            try {
                $entry = compatEnter($room, $client, $_SERVER['HTTP_USER_AGENT'] ?? '', $post);
                $instance = $entry['room_instance'] ?? null;
                if (!in_array($entry['mode'] ?? '', ['compat-v1', 'legacy'], true) ||
                    ($entry['encryption']['enabled'] ?? null) !== false ||
                    ($entry['mode'] === 'compat-v1' && !basicValidId($instance))) {
                    throw new RuntimeException('ROOM_MODE_MISMATCH', 409);
                }
            } catch (RuntimeException $e) {
                if ($action === 'join' && $e->getCode() === 404 && $custom) {
                    $offer = true;
                    $status = '未找到房间或取件码，确认号码后可新建。';
                } elseif ($action === 'join' && $e->getMessage() === 'DROP_ROOM') {
                    $pickup = dropLookup($room);
                    $instance = $pickup['room_instance'];
                    $status = '取件码：' . basicSpoken($room);
                } else {
                    throw $e;
                }
            }
        } else {
            // Only continue an existing admission; refresh and send must never create or rejoin.
            $client = basicField($_POST, 'client_id');
            $instance = $_POST['room_instance'] ?? null;
            if (!basicValidId($client) || ($instance !== '' && !basicValidId($instance))) {
                throw new RuntimeException('INVALID_FORM', 400);
            }
            if ($instance === '') $instance = null; // Old unencrypted legacy room.
            if ($action !== 'refresh') {
                $draft = basicField($_POST, 'text');
                $notice = basicSend($action, $room, $client, $instance, $draft);
                if ($notice === '') {
                    $draft = '';
                    $notice = $action === 'send' ? '已发送。' : '上传成功。';
                }
            }
        }
        if (!$offer && !$pickup) {
            $rows = compatHistory($room, $client, $instance);
            $joined = true;
            $status = '已进入房间：' . basicSpoken($room) . '（兼容模式）';
        }
    }
} catch (RuntimeException $e) {
    if ($e->getCode() === 429) $status = '操作过于频繁，请稍后再试。';
    elseif ($e->getMessage() === 'INVALID_ROOM') $status = '请输入有效号码，邀请链接请用完整版打开。';
    elseif ($e->getMessage() === 'INVALID_FORM') $status = '表单不完整，请检查文件大小或重新进入房间。';
    elseif ($e->getCode() === 409) {
        $status = '房间已变更或已加密，请重新确认号码或使用完整版。';
    } elseif ($e->getCode() === 403 || $e->getCode() === 404) {
        $status = '房间或取件码已失效，请重新确认号码。加密房间请用完整版。';
    } elseif ($action === 'upload') $status = '上传失败，请检查文件大小和格式后重新进入。';
    elseif ($action === 'send') $status = '未确认发送成功，请与对方核实。';
    else $status = '无法进入，请检查号码或稍后重试。加密房间请用完整版。';
}
$disabled = $joined ? '' : ' disabled';
if (!$joined) $client = null;
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>安全传输 · 无脚本版</title>
<style>
body { margin: 0; background: #fff; color: #172633; font: 16px/1.5 sans-serif; }
.wrap { max-width: 600px; margin: 0 auto; padding: 0 12px 20px; word-wrap: break-word; }
h1 { font-size: 19px; margin: 0; line-height: 48px; }
.nav { float: right; font-size: 14px; }
a { color: #124f91; }
.nav a { display: inline-block; padding: 12px 0 12px 8px; }
p { margin: 6px 0; }
.notice { border-left: 4px solid #455566; padding: 6px 10px; background: #edf2f6; margin: 0 0 12px; font-size: 15px; }
label { display: block; font-weight: bold; }
input, button, textarea { font: inherit; max-width: 100%; -webkit-box-sizing: border-box; box-sizing: border-box; }
input[type=text], textarea { display: block; width: 100%; border: 1px solid #607385; padding: 7px; margin: 5px 0; }
#room { font-size: 20px; }
button { padding: 8px 10px; min-height: 44px; margin: 2px 4px 2px 0; border: 1px solid #124f91; background: #124f91; color: white; }
button.sec { color: #162533; background: white; border-color: #677887; }
.inline { display: inline; }
.inactive { display: none; }
.jump { display: inline-block; margin-left: 10px; padding: 10px 0; }
#status { font-weight: bold; }
#history, #fileBox { border-top: 1px solid #8898a7; margin-top: 14px; padding-top: 10px; }
#msgs { list-style: none; padding: 0; margin: 4px 0 10px; }
#msgs li { border-bottom: 1px solid #c4cdd5; padding: 9px 0; white-space: pre-wrap; }
#msgs a { font-weight: bold; padding: 6px 0; line-height: 2; }
.meta, .hint { color: #455566; font-size: 14px; }
#file { display: block; margin: 8px 0; }
</style>
</head>
<body>
<div class="wrap" role="main">
  <div class="nav"><a href="../?view=full">完整版</a> <a href="../lite.html">Lite 版</a></div>
  <h1>安全传输 · 无脚本版</h1>
  <p class="notice">兼容房和临时取件不加密，<strong>服务器可读</strong>。请勿发送敏感内容。</p>
  <form method="get" action="basic.php" class="inline">
    <label for="room">房间号或取件码</label>
    <input type="text" name="room" id="room" value="<?= basicHtml($room) ?>" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="如 012 345 或 office…">
    <button type="submit" id="joinBtn">进入或取件</button>
  </form>
  <form method="post" action="basic.php" class="inline">
    <input type="hidden" name="action" value="new">
    <button type="submit" id="newBtn" class="sec">随机建兼容房</button>
  </form>
  <p id="status"><?= basicHtml($status) ?></p>
  <?php if ($offer): ?>
  <form method="post" action="basic.php">
    <input type="hidden" name="action" value="create">
    <input type="hidden" name="room" value="<?= basicHtml($room) ?>">
    <button type="submit" id="createBtn">新建兼容房 <?= basicHtml(basicSpoken($room)) ?></button>
  </form>
  <?php endif; ?>
  <?php if ($notice !== ''): ?><p><?= basicHtml($notice) ?></p><?php endif; ?>
  <div id="history" class="<?= $joined || $pickup ? '' : 'inactive' ?>">
    <form method="post" action="basic.php" class="<?= $joined ? 'inline' : 'inactive' ?>">
      <?php basicContext($room, $client, $instance); ?>
      <input type="hidden" name="action" value="refresh">
      <button type="submit" id="refreshBtn" class="sec"<?= $disabled ?>>刷新</button>
    </form>
    <?php if ($joined): ?>
    <strong>加入后的消息</strong><a href="#text" class="jump">去发送</a>
    <?php elseif ($pickup): ?>
    <strong>临时取件 · <?= gmdate('H:i', (int)$pickup['expires_at'] + 8 * 3600) ?>（北京时间）到期</strong>
    <?php endif; ?>
    <ul id="msgs">
    <?php if ($pickup): ?>
      <li><?php basicDownload($room, $instance, $pickup, true); ?></li>
    <?php else: ?>
      <?php foreach (array_reverse($rows) as $row) basicRow($room, $instance, $row); ?>
    <?php endif; ?>
    </ul>
    <?php if ($joined && !$rows): ?><p class="hint">请让对方进入同一房间再发送。点“刷新”查看新消息。</p><?php endif; ?>
  </div>
  <div id="compose" class="<?= $joined ? '' : 'inactive' ?>">
  <form method="post" action="basic.php">
    <?php basicContext($room, $client, $instance); ?>
    <input type="hidden" name="action" value="send">
    <input type="hidden" name="request_id" value="<?= $joined ? basicId() : '' ?>">
    <label for="text">文字消息</label>
    <textarea id="text" name="text" rows="2" autocomplete="off"<?= $disabled ?>><?= $joined ? basicHtml($draft) : '' ?></textarea>
    <button type="submit" id="sendBtn"<?= $disabled ?>>发送</button>
  </form>
  <form method="post" enctype="multipart/form-data" action="basic.php" id="fileBox">
    <?php basicContext($room, $client, $instance); ?>
    <input type="hidden" name="action" value="upload">
    <input type="hidden" name="request_id" value="<?= $joined ? basicId() : '' ?>">
    <label for="file">文件传输</label>
    <input type="file" id="file" name="file"<?= $disabled ?>>
    <button type="submit" id="upBtn" class="sec"<?= $disabled ?>>上传文件</button>
  </form>
  </div>
</div>
</body>
</html>
