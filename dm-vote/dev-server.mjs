// 最後更新：2026-12-17 00:03（台北）
// 誰幫忙的：OpenBot／Claude
// 修改摘要：本機預覽用的小伺服器（只開給這台電腦自己）
//
// 用法：npm start　→　http://127.0.0.1:8770/screen.html?code=DMTEST 與 http://127.0.0.1:8770/?code=DMTEST
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const port = Number(process.env.DM_VOTE_PORT || 8770);
const types = { ".html": "text/html; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".jpg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json" };
// 含正解或密碼的檔案，就算在本機也不送出去
const blocked = /(^|\/)(\.|node_modules\/|tests\/|tools\/)|\.private\.|\.sql$|\.bak-|package(-lock)?\.json$/;

createServer(async (req, res) => {
  try {
    let path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (path.endsWith("/")) path += "index.html";
    const rel = normalize(path).replace(/^[/\\]+/, "");
    const file = join(root, rel);
    if (!file.startsWith(root) || blocked.test(rel.split(sep).join("/"))) throw Object.assign(new Error("not found"), { code: "ENOENT" });
    const body = await readFile(file);
    res.writeHead(200, { "Content-Type": types[extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
    res.end(body);
  } catch (e) {
    res.writeHead(e.code === "ENOENT" || e.code === "EISDIR" ? 404 : 500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("找不到這個檔案");
  }
}).listen(port, "127.0.0.1", () => console.log(`看我私訊投票本機預覽：http://127.0.0.1:${port}/screen.html?code=DMTEST`));
