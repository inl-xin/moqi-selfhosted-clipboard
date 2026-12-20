# 开源输入法 + 自搭文字云剪贴板：隐私优先教程

> 一句话：输入法是你设备上权限最大的软件之一，云剪贴板装的又是最敏感的碎片。
> 这篇教程把两件事都收回自己手里——输入法用开源的墨奇（Rime 生态），
> 云剪贴板用自己 Cloudflare 账号里的一个 Worker + D1，数据不进任何输入法厂商的服务器。

状态说明：本文的协议兼容性已于 2026-12-20 对墨奇三端源码审计 + 原型模拟验证（14/14 通过）；
正式部署后的真机复制粘贴实测，按第 6 节清单走一遍即可。

---

## 1. 先说隐私：为什么这件事值得折腾

### 1.1 输入法看见什么

输入法不是普通 App。它在你打每一个字的时候都在场：

- 你打的每一句话，包括删掉没发出去的
- 你复制的每一段文字，包括密码、验证码、地址、银行卡号
- 你的用词习惯、联系人名字、常去的地点

商业输入法的云候选、云词库、账号同步，本质上是把这些数据送到厂商服务器换取「更聪明」。
这不一定是恶意，但数据一旦离开你的设备，存多久、谁能看、会不会被用于训练或画像，
你就只能信任对方的隐私政策——而政策是可以改的。

### 1.2 云剪贴板为什么更敏感

剪贴板是敏感信息的集散地。人们复制的东西包括：

- 密码、API Key、助记词、验证码
- 私人聊天记录、证件号码、家庭住址
- 工作文档片段、未公开的链接

QQ / 搜狗 / 百度这类输入法的云剪贴板，是把这些碎片存到厂商账号下。
方便是真方便，但等于把你复制过的一切，交给一家你无法审计的公司保管。

### 1.3 这套方案的隐私边界（先说清，不吹牛）

| 环节 | 谁能看到你的文字 |
|---|---|
| 输入法本体（墨奇，开源） | 只在本机处理；代码公开可审计，无账号、无遥测、无广告 |
| 传输（HTTPS） | 网络中间人看不到内容，只能看到你连了哪个域名 |
| 存储（你自己的 CF D1） | **明文存储**。Cloudflare 作为基础设施方理论上能接触；但这是你的账号、你的数据库，没有厂商拿它做画像 |
| 其他任何第三方 | 没有 |

必须知道的三个实话：

1. **墨奇不做客户端加密。** 文字以纯文本上传，文件名是内容 MD5。
   所以密码、Key、助记词这类东西，**不要复制走云剪贴板**——它适合普通文字跨设备搬运。
2. **CF 不是零信任。** 如果你连 Cloudflare 都不想信任，把同样的 WebDAV 服务跑在
   家里电脑 + Tailscale 内网里（见第 7 节），数据就完全不出家门。
3. **开源 ≠ 自动安全。** 开源的价值是可审计：本文第 2 节的结论就是审源码得出的，
   不是听宣传。装任何输入法前，看它要什么权限、默认开什么联网功能。

---

## 2. 方案长什么样

```
Windows 墨奇 ──┐
               ├── HTTPS + Basic 认证 ──> CF Worker（装成 WebDAV）──> D1 数据库（存文字）
Android 墨奇 ──┘
```

- **墨奇输入法**：基于 Rime 引擎的开源输入法，Windows + Android 都有，
  内置白霜拼音，整句输入、简拼、皮肤、词库学习齐全，手感接近 QQ 输入法。
  云剪贴板默认关闭，开启后只把纯文本同步到你填的 WebDAV 地址。
- **WebDAV**：一套让软件通过网络读写文件的通用协议，相当于「云盘的标准插口」。
  墨奇把每条剪贴板存成一个小文本文件：`moqi-input-method/clip/<内容MD5>.txt`，
  单条上限 32KB，目录不存在会自动创建。
- **CF Worker + D1**：Cloudflare 没有原生 WebDAV，R2 又要绑卡。
  但只存文字的话，一个 Worker 在前面翻译协议、D1 在后面存文字就够了，
  免费额度（Workers 每天 10 万请求、D1 每天写 10 万行）用不完，也不用绑卡。

墨奇实际只用 WebDAV 的五个方法：`PROPFIND / MKCOL / PUT / GET / DELETE`，
加每请求 Basic 认证。没有锁文件、没有分片上传，所以这个 Worker 可以写得很小。

---

## 3. 准备工作

- 一个 Cloudflare 账号（免费版即可，不绑卡）
- 一个你自己的域名托管在 CF 上（用子域，比如 `clip.example.com`）；没有域名也能先用 `workers.dev` 地址
- 本机装好 Node.js 和 Wrangler：`npm i -g wrangler`，然后 `wrangler login`
- Windows 和 / 或 Android 上装好墨奇输入法
  - Windows：github.com/jidzhang/moqi-im-windows（优化分支）或 gaboolic/moqi-im-windows（上游）
  - Android：github.com/gaboolic/moqi-im-android

---

## 4. 部署 Worker + D1

### 4.1 建数据库

```bash
wrangler d1 create moqi-clip
```

记下输出的 `database_id`。然后建表：

```sql
CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS dirs (
  path TEXT PRIMARY KEY
);
INSERT OR IGNORE INTO dirs (path) VALUES ('/');
```

保存为 `schema.sql` 后执行：

```bash
wrangler d1 execute moqi-clip --remote --file=schema.sql
```

### 4.2 Worker 代码（`src/index.js`）

```js
// 极简 WebDAV：只实现墨奇云剪贴板需要的子集，文字存 D1。
const MAX_BODY = 64 * 1024; // 墨奇单条上限 32KB，这里留一倍余量

function xmlEscape(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function responseXml(href, name, updated) {
  return `<d:response><d:href>${xmlEscape(href)}</d:href><d:propstat><d:prop>` +
    `<d:displayname>${xmlEscape(name)}</d:displayname>` +
    `<d:getlastmodified>${new Date(updated).toUTCString()}</d:getlastmodified>` +
    `</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
}
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = decodeURIComponent(url.pathname);

    // Basic 认证（墨奇每请求都会带）
    const expect = "Basic " + btoa(`${env.WEBDAV_USER}:${env.WEBDAV_PASS}`);
    if (!timingSafeEqual(req.headers.get("authorization") || "", expect)) {
      return new Response("unauthorized", {
        status: 401,
        headers: { "WWW-Authenticate": 'Basic realm="webdav"' },
      });
    }

    const method = req.method.toUpperCase();
    const db = env.DB;

    if (method === "OPTIONS") {
      return new Response(null, {
        headers: { DAV: "1", Allow: "OPTIONS,PROPFIND,MKCOL,PUT,GET,DELETE" },
      });
    }

    if (method === "MKCOL") {
      const dir = path.endsWith("/") ? path : path + "/";
      const exist = await db.prepare("SELECT path FROM dirs WHERE path=?").bind(dir).first();
      if (exist) return new Response(null, { status: 405 });
      await db.prepare("INSERT INTO dirs (path) VALUES (?)").bind(dir).run();
      return new Response(null, { status: 201 });
    }

    if (method === "PROPFIND") {
      const depth = req.headers.get("depth") || "0";
      const dir = path.endsWith("/") ? path : path + "/";
      const dirRow = await db.prepare("SELECT path FROM dirs WHERE path=?").bind(dir).first();
      const fileRow = await db.prepare("SELECT path, updated FROM files WHERE path=?").bind(path).first();
      if (!dirRow && !fileRow) return new Response("not found", { status: 404 });

      let items = "";
      if (fileRow && !dirRow) {
        items += responseXml(path, path.split("/").pop(), fileRow.updated);
      } else {
        items += responseXml(dir, dir.split("/").filter(Boolean).pop() || "", Date.now());
        if (depth === "1") {
          const { results } = await db
            .prepare("SELECT path, updated FROM files WHERE path LIKE ?")
            .bind(dir + "%").all();
          for (const r of results) {
            if (!r.path.slice(dir.length).includes("/")) {
              items += responseXml(r.path, r.path.split("/").pop(), r.updated);
            }
          }
          const subdirs = await db
            .prepare("SELECT path FROM dirs WHERE path LIKE ? AND path != ?")
            .bind(dir + "%", dir).all();
          for (const r of subdirs.results) {
            if (!r.path.slice(dir.length, -1).includes("/")) {
              items += responseXml(r.path, r.path.split("/").filter(Boolean).pop(), Date.now());
            }
          }
        }
      }
      return new Response(
        `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${items}</d:multistatus>`,
        { status: 207, headers: { "Content-Type": "text/xml; charset=utf-8" } }
      );
    }

    if (method === "PUT") {
      const body = await req.text();
      if (new TextEncoder().encode(body).length > MAX_BODY) {
        return new Response("too large", { status: 413 });
      }
      await db.prepare(
        "INSERT INTO files (path, body, updated) VALUES (?,?,?) " +
        "ON CONFLICT(path) DO UPDATE SET body=excluded.body, updated=excluded.updated"
      ).bind(path, body, Date.now()).run();
      return new Response(null, { status: 201 });
    }

    if (method === "GET") {
      const row = await db.prepare("SELECT body FROM files WHERE path=?").bind(path).first();
      if (!row) return new Response("not found", { status: 404 });
      return new Response(row.body, {
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    if (method === "DELETE") {
      const res = await db.prepare("DELETE FROM files WHERE path=?").bind(path).run();
      return new Response(null, { status: res.meta.changes ? 204 : 404 });
    }

    return new Response("method not allowed", { status: 405 });
  },
};
```

### 4.3 配置与上线

`wrangler.toml`：

```toml
name = "moqi-clip"
main = "src/index.js"
compatibility_date = "2026-01-01"

[[d1_databases]]
binding = "DB"
database_name = "moqi-clip"
database_id = "<上一步记下的 database_id>"

# 有自己的域名就绑子域（推荐）；没有就删掉这段，先用 workers.dev 地址
routes = [{ pattern = "clip.example.com", custom_domain = true }]
```

设置独立账号密码（**不要用任何主账号密码**，用密码管理器生成一段长的）：

```bash
wrangler secret put WEBDAV_USER
wrangler secret put WEBDAV_PASS
wrangler deploy
```

---

## 5. 墨奇端配置

Windows 和 Android 填同一组信息：

| 项 | 值 |
|---|---|
| WebDAV 地址 | `https://clip.example.com/`（注意末尾斜杠） |
| 用户名 / 密码 | 上一步设置的独立账号密码 |
| 设置目录 | 默认 `/moqi-input-method/`，不用改 |
| 同步间隔 | 默认 10 秒；想更即时选 3 秒或 1 秒（请求量仍然很小） |

- **Windows**：托盘图标 → 设置 → 云剪贴板 → 填地址账号密码 → 开启。
  之后在任何地方复制文字，会自动上传；按 `Ctrl+0` 拉取云端剪贴板列表上屏。
- **Android**：墨奇设置 → 云剪贴板 → 同样填写并开启。
  注意安卓的限制：只有输入法窗口可见时才会上传复制的文字，这是系统对后台读剪贴板的限制，
  不是软件问题。敏感内容（系统标记、掩码样式）墨奇会尽力跳过，但别把这当保险。

词库同步走同一个地址的 `dict/` 目录，顺带就通了；
词库文件可能比剪贴板大，如果同步失败，把 Worker 里的 `MAX_BODY` 适当放宽。

---

## 6. 验证清单（部署后走一遍）

1. 浏览器或 curl 访问地址，不带密码应返回 401：
   `curl -i -X PROPFIND https://clip.example.com/`
2. 带正确密码 PROPFIND 应返回 207：
   `curl -i -u 用户名:密码 -X PROPFIND -H "Depth: 0" https://clip.example.com/`
3. Windows 墨奇里点「测试连接」，应成功（它会自动建好 `moqi-input-method/clip/` 目录）。
4. 电脑复制一段普通文字 → 等一个同步间隔 → 手机墨奇打开云剪贴板面板，应能看到并上屏。
5. 反过来手机复制 → 电脑 `Ctrl+0`，应能拉到。
6. CF 后台 D1 里查 `files` 表，确认存的只有你预期的文字条目。

---

## 7. 隐私加固与更强方案

按重要性排：

1. **密码独立且够长。** 这是唯一的门。Basic 认证 over HTTPS 本身没问题，
   前提是密码不是弱口令、也不是别处用过的。
2. **只用 HTTPS 地址。** 墨奇允许填 http，但明文等于密码和内容一起裸奔，绝不要。
3. **定期清历史。** 墨奇只展示最新 40 条，但旧文件还躺在 D1 里。
   可以加个定时任务删 30 天前的条目，或手动在 D1 里清。
   剪贴板不需要考古，留得越久，泄露面越大。
4. **关掉用不上的联网功能。** 墨奇的 AI 增强默认关闭、绝不联网；
   不用就保持关闭。云剪贴板和词库同步是仅有的两个主动联网点，
   而且都只连你填的地址。
5. **敏感内容不进剪贴板同步。** 密码管理器用自动填充而不是复制粘贴；
   必须复制 Key 时，复制完立刻复制一段无意义文字覆盖，并去云端删掉那条。
6. **想要零第三方：搬回家里。** 同一套 WebDAV 逻辑跑在家里的电脑 / NAS 上，
   手机和电脑都通过 Tailscale 内网访问，连 Cloudflare 都不经过。
   代价是家里机器要常开、出门要连 Tailscale。隐私等级最高，方便程度略降。
7. **域名别公开。** 子域不要发到任何公开地方；Worker 里也可以再加一层
   请求频率限制，挡住扫到地址后的密码爆破尝试。

---

## 8. 常见问题

**Q：为什么不用现成的坚果云 / Nextcloud WebDAV？**
能用，墨奇填地址就行。区别是数据存在谁家：坚果云是第三方，
Nextcloud 自建则要一台常开的服务器。CF Worker 方案胜在零维护、零绑卡、免费额度够用。

**Q：图片和文件能同步吗？**
这套只做文字。墨奇云剪贴板本身也只同步纯文本。
要图片文件跨设备，用 LocalSend（局域网）或 SyncClipboard（可自建服务端）另行解决，
不要把剪贴板通道当文件传输用。

**Q：免费额度会不会超？**
文字剪贴板一天几百次复制，请求量是免费额度的零头。
真正要留意的是同步间隔别设太短又多设备常开——即便如此也很难碰到上限。

**Q：换手机 / 重装怎么办？**
新设备装墨奇、填同一组地址账号密码即可，历史剪贴板和词库都在云端等着。
这正是自搭的好处：账号是你的，不依附任何厂商。

---

## 附：这套方案的取舍一句话

用一点点部署功夫，换回三件事：输入法不联网偷跑、剪贴板不进厂商账号、
数据存在自己名下随时可删。代价是明文存储的边界要认清——
普通文字随便搬，秘密永远别复制。
