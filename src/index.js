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
