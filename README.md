# prompt-inject gateway

Local proxy giữa client (Claude Code) và upstream tương thích Anthropic Messages API. Mỗi request `POST .../messages` được chèn một prompt vào `system`, prompt và upstream chọn theo `model`.

```
Claude Code -> http://127.0.0.1:20131/v1 -> upstream (chọn theo model rule / mặc định / env)
```

## Cấu trúc

```
server.js            gateway, 0 dependency
ngu.cmd              chạy gateway (PORT, UPSTREAM, INJECT_POSITION)
kidngu.vbs           chạy ngu.cmd ẩn cửa sổ
public/index.html    UI quản lý
data/models.json     rules: pattern, file|prompt, upstream
data/upstreams.json  danh sách upstream + upstream mặc định
data/prompts/        thư viện prompt (*.md, *.txt)
data/prompt.txt      prompt global khi không rule nào khớp (tạo từ UI)
```

## Chạy

```
ngu.cmd
node server.js
```

Client: `ANTHROPIC_BASE_URL=http://127.0.0.1:20131/v1`. UI: http://127.0.0.1:20131/

Env: `PORT` (20131), `UPSTREAM` (http://127.0.0.1:20130, chỉ dùng khi chưa chọn upstream nào), `INJECT_POSITION` (`prepend` mặc định | `append`), `GATEWAY_TOKEN` (nếu set, request proxy phải mang token trong `Authorization` hoặc `x-api-key`; `/` và `/__*` luôn mở).

## Upstream

Thứ tự chọn: `upstream` của rule khớp, rồi upstream mặc định, rồi env `UPSTREAM`.

Mỗi upstream trong `data/upstreams.json`:

```json
{ "active": "alpha", "upstreams": [
  { "name": "alpha", "url": "https://host/v1", "key": "sk-...", "headers": { "X-Tag": "a" } }
] }
```

- Có `key`: gateway bỏ `authorization` / `x-api-key` của client, gửi `Authorization: Bearer <key>` và `x-api-key: <key>`.
- `headers`: header tùy ý, ghi đè header client.
- Không có `key`: giữ nguyên header client.
- UI không bao giờ nhận lại key, chỉ thấy 4 ký tự cuối. Để trống ô key khi sửa thì key cũ được giữ.
- Nút Test gọi `GET <url>/models`, báo up/down và ms.

## Rules

```json
{ "rules": [
  { "pattern": "abc/opus-5-5", "file": "opus v2.md", "upstream": "alpha" },
  { "pattern": "abc/*", "prompt": "inline text" }
] }
```

Rule đầu tiên khớp thắng, `*` là wildcard, không phân biệt hoa thường. Không rule khớp thì dùng prompt global. Prompt rỗng thì chỉ proxy.

## Chèn system

- `prepend`: chuỗi thành `inject + "

" + old`, mảng block thành `[inject, ...old]`.
- `append`: ngược lại. Nên dùng khi upstream có prompt caching vì giữ nguyên prefix của client.
- Chỉ `POST .../messages` bị sửa body. SSE được pipe, không buffer.

## API admin

`GET/POST /__prompt`, `GET/POST /__models`, `GET /__prompts`, `GET/POST/DELETE /__prompt-file?name=`, `GET/POST /__upstreams`, `GET /__upstream-test?name=`, `GET /__status`.

## Lưu ý

- Chỉ bind localhost, đừng expose ra ngoài. `data/upstreams.json` chứa key dạng plaintext.
- Prompt trong `system` không xóa được hành vi model đã train, model vẫn có thể từ chối.

## Prompt

Repo này không chứa prompt nào. Thư viện prompt nằm ở repo riêng:

https://github.com/togg53192-cmd/jailbreaks

Tải file về, bỏ vào `data/prompts/` (hoặc tạo trực tiếp trong UI), rồi gắn vào rule theo model. `data/prompts/`, `data/prompt.txt` và `data/upstreams.json` nằm trong `.gitignore` nên prompt và key của mày không bị commit nhầm.

Nội dung prompt và việc dùng chúng là trách nhiệm của người dùng, cần tuân thủ điều khoản của nhà cung cấp model.
