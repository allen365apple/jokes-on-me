// 最後更新：2026-12-17 00:03（台北）
// 誰幫忙的：OpenBot／Claude
// 修改摘要：把 questions.private.json 整批匯入指定場次
//
// 用法：node tools/import-questions.mjs <場次代碼> <控台密碼>
// 已經有人作答時會被擋下來，要先在控台重置。
import { readFileSync } from "node:fs";
import { rpc } from "./rpc.mjs";

const [code, key] = process.argv.slice(2);
if (!code || !key) {
  console.error("用法：node tools/import-questions.mjs <場次代碼> <控台密碼>");
  process.exit(1);
}
const bank = JSON.parse(readFileSync(new URL("../questions.private.json", import.meta.url), "utf8"));
const n = await rpc("dmv_host_import_questions", { p_code: code, p_secret: key, p_questions: bank.questions });
console.log(`已匯入 ${n} 題到 ${code}`);
