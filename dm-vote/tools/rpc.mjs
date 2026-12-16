// 最後更新：2026-12-17 00:03（台北）
// 誰幫忙的：OpenBot／Claude
// 修改摘要：控台密碼改從不上傳的 keys.private.json 讀
import { CONFIG } from "../config.mjs";
import { readFileSync } from "node:fs";

/** 控台密碼放在不上傳的 keys.private.json；沒有這個檔就請在環境變數 DMV_KEY_<場次> 指定 */
export function hostKey(code) {
  const env = process.env[`DMV_KEY_${code}`];
  if (env) return env;
  try {
    return JSON.parse(readFileSync(new URL("../keys.private.json", import.meta.url), "utf8"))[code];
  } catch {
    throw new Error(`找不到 ${code} 的控台密碼：請放 keys.private.json，或設定環境變數 DMV_KEY_${code}`);
  }
}

export async function rpc(name, args = {}) {
  const res = await fetch(`${CONFIG.supabaseUrl}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: CONFIG.publishableKey,
      Authorization: `Bearer ${CONFIG.publishableKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
  return data;
}
