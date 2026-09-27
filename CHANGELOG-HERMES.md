# Hermes 调试修复记录

本包基于历史归档中的 `ms` 源码调试生成。

## 已修复

- 修复前端多个 `catch` 块引用不存在变量导致二次报错的问题。
- 修复前端强制断开设备时弹出错误乱码且引用未定义变量的问题。
- 清理前端与 PHP API 中残留的乱码提示文本。
- 加强房间 JSON 写入：新增房间级锁，降低并发发送消息时丢消息或 ID 冲突概率。
- 修复新房间缺少 `last_access`，可能被清理逻辑按文件时间误判的问题。
- API 默认不再向普通客户端返回消息/设备记录里的 IP 字段。
- 设备列表返回公共字段，避免泄露服务端排障字段。
- 设备踢出、加密开关增加 `client_id` 合法性和已登记客户端检查。
- 上传接口对不支持的明文 MIME 类型直接拒绝；同时移除 HTML/CSS/JS 明文上传白名单。
- 下载接口严格校验 HTTP Range，支持 suffix range，并对非法 Range 返回 416。
- `enhanced-ui.js` 兼容旧 Safari / 旧移动浏览器的 `matchMedia.addListener`。

## 已验证

当前环境没有 PHP CLI，无法跑 PHP 内置服务或 `php -l`。已完成：

- `node --check app.js`
- `node --check enhanced-ui.js`
- `node --check crypto.js`
- Python 扫描确认 PHP/JS 文件无 `�` 乱码替换字符。
- Python 简单花括号平衡检查覆盖 `api/*.php`。

## 建议上线前验证

在有 PHP 的环境执行：

```bash
cd ms
find api -name '*.php' -print0 | sort -z | xargs -0 -n1 php -l
php -S 127.0.0.1:8080
```

然后验证：

- 创建/加入房间。
- 发送消息并刷新历史。
- 上传允许类型文件和拒绝 `.php/.js/.html`。
- 两个设备加入后，踢出其中一个设备。
- 切换端到端加密。
- 下载文件普通请求、`Range: bytes=0-9`、非法 Range。

## 注意

项目当前所谓“端到端加密”的房间密钥仍由服务端生成并下发，严格意义上不是服务端不可见的 E2EE。如要做到真正 E2EE，需要改为客户端生成/交换密钥，服务端只转发密文。
