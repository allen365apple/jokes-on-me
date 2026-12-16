// 最後更新：2026-12-17 01:17（台北）
// 誰幫忙的：OpenBot／Claude
// 修改摘要：成員頭像改用會員專屬內容的圓形定裝照
import { CONFIG } from "./config.mjs?v=1";

export const code = (new URLSearchParams(location.search).get("code") || CONFIG.defaultCode).toUpperCase();
export const isRehearsal = code !== CONFIG.defaultCode;

// vendor/supabase.js 會放一個全域的 supabase；載入失敗時頁面要顯示得出錯誤而不是白畫面
const lib = globalThis.supabase;
export const sb = lib
  ? lib.createClient(CONFIG.supabaseUrl, CONFIG.publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      realtime: { params: { eventsPerSecond: 5 } },
    })
  : null;

export async function rpc(name, args = {}) {
  if (!sb) throw new Error("程式沒有載入完成，請重新整理");
  const { data, error } = await sb.rpc(name, args);
  if (error) throw new Error(error.message || String(error));
  return data;
}

export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];
export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const secs = (ms) => (ms / 1000).toFixed(1);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 看我笑話成員的頭像（圓形定裝照，來自會員專屬內容的公開預覽頁）；選項文字剛好是成員名字時會自動帶出
const AVATARS = { 傑哥: "jesse", 柏文: "bowen", 大弋: "dayi", 竹節蟲: "stick", 芭樂: "guava", 兔子: "rabbit", 巧達: "chowder", 又又: "yoyo" };
export const avatarFor = (name) => (AVATARS[name] ? `./avatars/${AVATARS[name]}.png` : null);

/** 「Q1. 猜猜…」拆成題號與題目文字 */
export function splitTitle(title) {
  const m = /^\s*(Q\s*\d+)\s*[.．、:：]?\s*(.*)$/i.exec(title || "");
  return m ? { no: m[1].replace(/\s+/g, ""), text: m[2] } : { no: "", text: title || "" };
}

/** 把某一格的作答或正解轉成看得懂的文字 */
export function pickText(part, pick) {
  if (pick === null || pick === undefined) return "";
  if (part.kind === "choice") return part.options[pick] ?? "";
  if (part.kind === "multi") return [...pick].sort((a, b) => a - b).map((i) => part.options[i]).join("、");
  return `${part.prefix ? part.prefix + " " : ""}${pick}${part.suffix || ""}`;
}

/** 這一格作答是否與正解相同 */
export function partRight(part, pick, answer) {
  if (pick === null || pick === undefined) return false;
  if (part.kind === "multi") return JSON.stringify([...pick].sort((a, b) => a - b)) === JSON.stringify([...answer].sort((a, b) => a - b));
  return Number(pick) === Number(answer);
}

/**
 * 盯著場次有沒有換階段。即時通知為主，固定輪詢當保險：
 * 即時連線正常時慢慢問（slowMs），連線異常時加快（fastMs）。
 * onRev 會在「版本號變了」的時候被呼叫，由呼叫端自己去抓完整資料。
 */
export function watchSession({ onRev, onConn, slowMs = 6000, fastMs = 2500 }) {
  let lastRev = null, channel = null, degraded = true, timer = null, stopped = false, retry = null;
  const jitter = (ms) => ms * (0.85 + Math.random() * 0.3);

  function seen(rev) {
    if (rev === null || rev === undefined || rev === lastRev) return;
    lastRev = rev;
    onRev(rev);
  }
  async function poll() {
    if (stopped || !sb) return;
    try {
      const { data, error } = await sb.from("dmv_sessions").select("rev").eq("join_code", code).maybeSingle();
      if (error) throw error;
      if (data) seen(data.rev);
      report(true);
    } catch {
      report(false);
    }
  }
  let online = true;
  function report(ok) {
    online = ok;
    onConn?.({ online, realtime: !degraded });
  }
  function schedule() {
    clearTimeout(timer);
    if (stopped) return;
    timer = setTimeout(async () => { await poll(); schedule(); }, jitter(degraded ? fastMs : slowMs));
  }
  function subscribe() {
    if (!sb || stopped) return;
    if (channel) sb.removeChannel(channel);
    channel = sb
      .channel(`dmv-session-${code}-${Math.random().toString(36).slice(2, 8)}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "dmv_sessions", filter: `join_code=eq.${code}` },
        (payload) => seen(payload.new?.rev))
      .subscribe((status) => {
        if (stopped) return;
        if (status === "SUBSCRIBED") { degraded = false; poll(); schedule(); report(online); }
        else if (["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"].includes(status)) {
          degraded = true; schedule(); report(online);
          clearTimeout(retry);
          retry = setTimeout(subscribe, 8000);
        }
      });
  }
  const wake = () => { if (!document.hidden) poll(); };
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", wake);
  window.addEventListener("pageshow", wake);

  return {
    start() { subscribe(); schedule(); },
    /** 自己剛抓過完整資料時，告訴它目前版本，避免重複抓 */
    note(rev) { lastRev = rev; },
    stop() { stopped = true; clearTimeout(timer); clearTimeout(retry); if (channel) sb.removeChannel(channel); },
  };
}

/** localStorage 壞掉（例如無痕模式）時退回記憶體，不讓頁面當掉 */
const mem = new Map();
export const store = {
  get(key, fallback = null) {
    try { const v = localStorage.getItem(key); return v === null ? (mem.has(key) ? mem.get(key) : fallback) : JSON.parse(v); }
    catch { return mem.has(key) ? mem.get(key) : fallback; }
  },
  set(key, value) {
    mem.set(key, value);
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 存不了就只留在記憶體 */ }
  },
  del(key) {
    mem.delete(key);
    try { localStorage.removeItem(key); } catch { /* 同上 */ }
  },
};
