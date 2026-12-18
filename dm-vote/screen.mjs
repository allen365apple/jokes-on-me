// 最後更新：2026-12-18 22:09（台北）
// 誰幫忙的：OpenBot／Claude
// 修改摘要：拿掉控台密碼：打開大螢幕直接自動登入
import { CONFIG } from "./config.mjs?v=2";   // 加版本號，瀏覽器才不會沿用沒有 hostKey 的舊檔
import { code, isRehearsal, sb, rpc, watchSession, store, $, $$, esc, secs, splitTitle, pickText } from "./shared.mjs?v=2";

const KEY_STORE = `dmv:${code}:key`;
const PREF_STORE = "dmv:screen:prefs";
const DEFAULTS = { v: 9, offset: 0, qr: 19, panel: 1.8, panelW: 22, panelMode: "mini", panelPos: "tr", alpha: 0.86, maxNames: 30,
  mini: 1.96, miniW: 12, miniPos: [74.1, 15.9],   // 柏文 2026-12-17 指定的預設位置與大小（投影畫面的百分比）
  miniAnim: true, emphasis: "marker", showWinner: true, showPanel: false, showBadge: true, badge: 1.5, joinUrl: "" };

let prefs = { ...DEFAULTS, ...store.get(PREF_STORE, {}) };
if ((prefs.v || 0) < 3) prefs = { ...prefs, panelMode: "mini", emphasis: "marker" };   // 舊設定：名單改右上角小視窗、強調改螢光筆
if ((prefs.v || 0) < 4) prefs = { ...prefs, v: 4, miniW: 12, miniAnim: true };        // 小視窗寬度改成跟著大小一起縮放
if ((prefs.v || 0) < 6) prefs = { ...prefs, v: 6, panelMode: "mini", mini: DEFAULTS.mini, miniW: DEFAULTS.miniW, miniPos: [...DEFAULTS.miniPos] };
if ((prefs.v || 0) < 7) prefs = { ...prefs, v: 7, showPanel: false };   // 柏文 2026-12-17：名次小視窗預設關閉，要看再按 H
if ((prefs.v || 0) < 8) prefs = { ...prefs, v: 8, showWinner: true };   // 改成公布時左上角顯示第一名
if ((prefs.v || 0) < 9) prefs = { ...prefs, v: 9, qr: DEFAULTS.qr };      // 柏文 2026-12-18：進場畫面兩個 QR 縮到約畫面高度 1/3
// ↑ 名次一律回到右上角小視窗＋柏文指定的預設位置與大小（有電腦還記著舊的「放右側」擺法，投影片會被縮小）
let key = null;
let st = null;            // 目前場次狀態
let bank = [];            // 全部題目（含正解與圖檔）
let results = {};         // 題號 → 公布資料
let finalData = null;
let busy = false;
let consoleOpen = false;
let loaded = { done: 0, failed: 0, total: 0 };
let online = true;
let watcher = null, counterChannel = null;
let marks = {};           // 答案頁圖檔 → 要強調的位置 [左, 上, 寬, 高]（百分比）
let markKey = "";

const stage = $("#stage"), slide = $("#slide"), lobby = $("#lobby"), badge = $("#badge"), winnerEl = $("#winner"), panel = $("#panel"), finalEl = $("#final");
const host = (fn, extra = {}) => rpc(fn, { p_code: code, p_secret: key, ...extra });

// ── 控台密碼 ────────────────────────────────────────────────
function takeKeyFromUrl() {
  const url = new URL(location.href), k = url.searchParams.get("key");
  if (!k) return null;
  url.searchParams.delete("key");               // 不讓密碼留在網址列與投影畫面上
  history.replaceState(null, "", url);
  return k;
}

async function enter(candidate) {
  key = candidate;
  bank = await host("dmv_host_questions");      // 密碼錯會在這裡丟錯
  store.set(KEY_STORE, key);
  $("#gate").hidden = true;
}

async function boot() {
  applyPrefs();
  const candidate = takeKeyFromUrl() || CONFIG.hostKey || store.get(KEY_STORE);   // 不用密碼：直接用公開的 hostKey
  if (candidate) {
    try { await enter(candidate); } catch (e) { showGate(e.message); return; }
    start();
  } else showGate();
}

function showGate(message) {
  key = null;
  $("#gate").hidden = false;
  const err = $("#gate-error");
  err.hidden = !message; err.textContent = message || "";
  $("#gate-key").focus();
}

$("#gate-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try { await enter($("#gate-key").value.trim()); start(); }
  catch (ex) { showGate(ex.message); }
});

// ── 啟動：預先載入所有圖、開始同步 ──────────────────────────
const SLIDES_V = "20261217";   // 投影片換新圖時改這裡，瀏覽器才不會沿用舊圖
const slideUrl = (name) => `./slides/${name}?v=${SLIDES_V}`;

// 預先載入全部投影片。手機或場地網路偶爾會掉一兩張，失敗就自動重試（最多 4 次），還是不行才顯示紅字並寫出題號
function preload() {
  const list = [["封面", "cover.jpg"], ...bank.flatMap((q, i) => [[`Q${i + 1} 題目`, q.slide_q], [`Q${i + 1} 答案`, q.slide_a]])].filter((x) => x[1]);
  loaded = { done: 0, failed: 0, total: list.length, bad: [] };
  for (const [label, name] of list) {
    const img = new Image();
    let tries = 0;
    img.decoding = "async";
    img.onload = () => { loaded.done++; hud(); };
    img.onerror = () => {
      if (++tries < 4) return void setTimeout(() => { img.src = `${slideUrl(name)}&retry=${tries}`; }, 1500 * tries);
      loaded.failed++; loaded.bad.push(label); hud();
    };
    img.src = slideUrl(name);
    (preload.keep ??= []).push(img);            // 留住參照，瀏覽器才不會把圖丟掉
  }
}

async function start() {
  preload();
  fetch("./slides/marks.json", { cache: "no-store" }).then((r) => r.json()).then((m) => { marks = m; markKey = ""; render(); }).catch(() => {});
  await refresh();
  watcher = watchSession({ onRev: () => refresh(), onConn: (c) => { online = c.online; hud(); }, slowMs: 3000, fastMs: 1500 });
  watcher.start();
  watchCounters();
  setInterval(() => { if (st && (st.phase === "lobby" || st.phase === "open")) refreshCounts(); }, 2500);
}

function watchCounters() {
  if (!st) return;
  counterChannel = sb.channel(`dmv-counters-${code}`)
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "dmv_counters", filter: `session_id=eq.${st.session_id}` },
      (payload) => setCounts(payload.new.player_count, payload.new.answered_count))
    .subscribe();
}

function setCounts(players, answered) {
  if (!st) return;
  st.player_count = players; st.answered_count = answered;
  paintCounts();
}

async function refreshCounts() {
  try {
    const { data } = await sb.from("dmv_counters").select("player_count,answered_count").eq("session_id", st.session_id).maybeSingle();
    if (data) setCounts(data.player_count, data.answered_count);
  } catch { /* 下一輪再試 */ }
}

let refreshing = null;
async function refresh() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      apply(await rpc("dmv_state", { p_code: code }));
    } catch { online = false; hud(); }
    finally { refreshing = null; }
  })();
  return refreshing;
}

async function apply(next) {
  const changed = !st || st.phase !== next.phase || st.qindex !== next.qindex || st.rev !== next.rev;
  st = next; online = true;
  watcher?.note(st.rev);
  if (st.phase === "reveal" && (changed || !results[st.qindex])) loadResult(st.qindex);
  if (st.phase === "final" && (changed || !finalData)) loadFinal();
  render();
}

async function loadResult(qi) {
  try { results[qi] = await rpc("dmv_result", { p_code: code, p_qindex: qi }); }
  catch { /* 階段剛好又換了 */ }
  if (st.phase === "reveal" && st.qindex === qi) render();
}
async function loadFinal() {
  try { finalData = await rpc("dmv_final", { p_code: code }); } catch { /* 同上 */ }
  if (st.phase === "final") render();
}

// ── 畫面 ────────────────────────────────────────────────────
function showSlide(name) {
  if (!name) { slide.classList.remove("on"); return; }
  const url = slideUrl(name);
  if (slide.dataset.name !== name) { slide.dataset.name = name; slide.src = url; }
  slide.classList.add("on");
}

function render() {
  if (!st) return;
  const q = bank[st.qindex];
  lobby.hidden = st.phase !== "lobby";
  finalEl.hidden = st.phase !== "final";
  badge.hidden = !(st.phase === "open" && prefs.showBadge);
  paintWinner();
  panel.hidden = !(st.phase === "reveal" && prefs.showPanel && results[st.qindex]);
  stage.dataset.side = !panel.hidden && prefs.panelMode === "side" ? "on" : "off";
  paintMarks(st.phase === "reveal" ? q?.slide_a : null);

  if (st.phase === "lobby") { showSlide(null); drawQr(); }   // 進場畫面自己排版（左右兩個 QR、中間標題），不放封面圖
  else if (st.phase === "open") showSlide(q?.slide_q);
  else if (st.phase === "reveal") {
    showSlide(q?.slide_a);
    if (!panel.hidden) {
      const html = panelHtml(results[st.qindex]);
      if (panel.dataset.html !== html) { panel.dataset.html = html; panel.innerHTML = html; }   // 內容沒變就不重畫，動畫才不會一直重播
    }
  }
  else { showSlide(null); finalEl.innerHTML = finalHtml(); }

  paintCounts();
  hud();
  if (consoleOpen) paintConsoleStatus();
}

// ── 小視窗：直接用滑鼠拖曳移動、拖四個角縮放、雙擊回到預設位置 ──
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
function applyMiniPos() {
  const custom = prefs.panelMode === "mini" && Array.isArray(prefs.miniPos);
  panel.style.left = custom ? `${prefs.miniPos[0]}%` : "";
  panel.style.top = custom ? `${prefs.miniPos[1]}%` : "";
  panel.style.right = custom ? "auto" : "";
}
let drag = null;
panel.addEventListener("pointerdown", (e) => {
  if (prefs.panelMode !== "mini" || e.button !== 0) return;
  e.preventDefault();
  drag = { corner: e.target.closest(".grip")?.dataset.corner || null, x: e.clientX, y: e.clientY,
    sr: stage.getBoundingClientRect(), pr: panel.getBoundingClientRect(), mini: prefs.mini };
  panel.setPointerCapture(e.pointerId);
  panel.classList.add("dragging");
});
panel.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const { sr, pr, corner } = drag, dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  let left = pr.left + dx, top = pr.top + dy, w = pr.width, h = pr.height;
  if (corner) {
    const east = corner.includes("e"), south = corner.includes("s");
    const wantW = east ? pr.width + dx : pr.width - dx, wantH = south ? pr.height + dy : pr.height - dy;
    let ratio = Math.abs(dx) >= Math.abs(dy) * (pr.width / pr.height) ? wantW / pr.width : wantH / pr.height;
    ratio = clamp(drag.mini * ratio, 0.7, 2.6) / drag.mini;
    w = pr.width * ratio; h = pr.height * ratio;
    left = east ? pr.left : pr.right - w;
    top = south ? pr.top : pr.bottom - h;
    prefs.mini = Math.round(drag.mini * ratio * 100) / 100;
    stage.style.setProperty("--mini", prefs.mini);
  }
  left = clamp(left, sr.left, sr.right - w);
  top = clamp(top, sr.top, sr.bottom - h);
  prefs.miniPos = [Math.round((left - sr.left) / sr.width * 1000) / 10, Math.round((top - sr.top) / sr.height * 1000) / 10];
  applyMiniPos();
});
function endDrag() {
  if (!drag) return;
  drag = null;
  panel.classList.remove("dragging");
  store.set(PREF_STORE, prefs);
  if (consoleOpen) syncPrefInputs();
}
panel.addEventListener("pointerup", endDrag);
panel.addEventListener("pointercancel", endDrag);
panel.addEventListener("dblclick", () => {
  if (prefs.panelMode !== "mini") return;
  prefs.mini = DEFAULTS.mini; prefs.miniW = DEFAULTS.miniW;
  setPref("miniPos", [...DEFAULTS.miniPos]);
});

// 進場畫面的 QR Code：拖四個角直接縮放（兩個一起變），雙擊回到預設大小
let qrDrag = null;
for (const b of $$(".qr-box")) {
  b.addEventListener("pointerdown", (e) => {
    const corner = e.target.closest(".grip")?.dataset.corner;
    if (!corner || e.button > 0) return;
    e.preventDefault();
    qrDrag = { corner, x: e.clientX, y: e.clientY, qr: Number(prefs.qr), em: parseFloat(getComputedStyle(stage).fontSize) };
    b.setPointerCapture(e.pointerId);
    b.classList.add("dragging");
  });
  b.addEventListener("pointermove", (e) => {
    if (!qrDrag) return;
    const sx = qrDrag.corner.includes("e") ? 1 : -1, sy = qrDrag.corner.includes("s") ? 1 : -1;
    const grow = ((e.clientX - qrDrag.x) * sx + (e.clientY - qrDrag.y) * sy) / 2;   // 往外拉變大、往內推變小
    prefs.qr = Math.round(clamp(qrDrag.qr + grow / qrDrag.em, 12, 31) * 2) / 2;
    stage.style.setProperty("--qr", prefs.qr);
  });
  const end = () => {
    if (!qrDrag) return;
    qrDrag = null;
    b.classList.remove("dragging");
    store.set(PREF_STORE, prefs);
    if (consoleOpen) syncPrefInputs();
  };
  b.addEventListener("pointerup", end);
  b.addEventListener("pointercancel", end);
  b.addEventListener("dblclick", () => setPref("qr", DEFAULTS.qr));
}

// 重播小視窗動畫（排練調整用）
function replayPanel() {
  if (panel.hidden) return say("公布答案時才看得到小視窗");
  panel.hidden = true; void panel.offsetWidth; panel.hidden = false;
  panel.innerHTML = panel.dataset.html || "";
}

// 答案頁上「比題目頁多出來的字」加強調；同一頁只畫一次，動畫才不會一直重來
function paintMarks(name) {
  const box = $("#marks"), list = (name && marks[name]) || [], mode = prefs.emphasis;
  const key = `${name}|${mode}|${stage.dataset.side}`;
  if (key === markKey) return;
  markKey = key;
  box.hidden = !list.length || mode === "none";
  box.dataset.mode = mode;
  if (box.hidden) { box.innerHTML = ""; return; }
  const url = slideUrl(name);
  let html = list.map(([x, y, w, h, tone], i) => {
    const bg = mode === "zoom"
      ? `background-image:url('${url}');background-size:${(10000 / w).toFixed(2)}% ${(10000 / h).toFixed(2)}%;background-position:${(x / (100 - w) * 100).toFixed(2)}% ${(y / (100 - h) * 100).toFixed(2)}%;` : "";
    return `<i${tone === "dark" ? ' class="dark"' : ""} style="left:${x}%;top:${y}%;width:${w}%;height:${h}%;animation-delay:${0.35 + i * 0.12}s;${bg}"></i>`;
  }).join("");
  if (mode === "spot") {
    const holes = list.map(([x, y, w, h]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="0.8" ry="1.4" fill="#000"/>`).join("");
    html = `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><defs><mask id="spot-mask"><rect width="100" height="100" fill="#fff"/>${holes}</mask></defs>
      <rect width="100" height="100" fill="#000" mask="url(#spot-mask)"/></svg>` + html;
  }
  box.innerHTML = html;
}

// 兩格以上的題目沒人全對時，第一名是「答對最多格」的人：多寫一句答對幾格
const partOf = (r) => (r.best !== null && r.best !== undefined && r.best < r.total ? `答對 ${r.best}／${r.total} 格・` : "");
const winLabel = (r) => (partOf(r) ? `答對最多（${r.best}／${r.total} 格）` : "答對");

// 公布答案時左上角一行小字：這題的第一名（猜數字題是最接近的人）
function paintWinner() {
  const r = st.phase === "reveal" && prefs.showWinner ? results[st.qindex] : null;
  let html = "";
  if (r && r.answered) {
    const numeric = r.parts.some((p) => p.kind === "number");
    const w = numeric ? r.closest[0] : r.winners[0];
    if (!w) html = `<span>這題沒有人答對</span>`;
    else if (numeric) html = `最接近 <b>${esc(w.name)}</b> <span>${Number(w.err) === 0 ? "完全猜中" : `差 ${Number(w.err)}`}</span>`;
    else html = `第一名 <b>${esc(w.name)}</b> <span>${partOf(r)}${secs(w.ms)} 秒</span>`;
  }
  winnerEl.hidden = !html;
  if (winnerEl.innerHTML !== html) winnerEl.innerHTML = html;
}

function paintCounts() {
  if (!st) return;
  $("#player-count").textContent = st.player_count;
  badge.innerHTML = `已作答 <b>${st.answered_count}</b><span>／${st.player_count}</span>`;
}

function joinUrl() {
  if (prefs.joinUrl.trim()) return prefs.joinUrl.trim();
  const url = new URL("./", location.href);
  url.search = isRehearsal ? `?code=${code}` : "";
  url.hash = "";
  return url.href;
}

function drawQr() {
  const url = joinUrl(), box = $("#qr");
  $("#join-url").textContent = url.replace(/^https?:\/\//, "");
  if (box.dataset.url === url) return;
  box.dataset.url = url;
  if (!globalThis.qrcode) { box.textContent = "QR 載入失敗"; return; }
  const qr = globalThis.qrcode(0, "M");
  qr.addData(url); qr.make();
  box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  $("#qr2").innerHTML = box.innerHTML;   // 右邊放一個一樣的
  const grips = ["nw", "ne", "sw", "se"].map((c) => `<span class="grip" data-corner="${c}"></span>`).join("");
  for (const b of [box, $("#qr2")]) b.insertAdjacentHTML("beforeend", grips);
}

const MEDALS = ["🥇", "🥈", "🥉"];

// 右上角小視窗：直接列第一、二、三名；答對幾人、幾人作答放最下面小字
const PLACES = ["第一名", "第二名", "第三名"];
function miniHtml(r) {
  const numeric = r.parts.some((p) => p.kind === "number");
  const list = numeric ? r.closest : r.winners;
  const rows = list.slice(0, 3).map((w, i) => `<li><i>${PLACES[i]}</i><span>${esc(w.name)}</span><small>${
    numeric ? (Number(w.err) === 0 ? "猜中" : `差 ${Number(w.err)}`) : `${secs(w.ms)} 秒`}</small></li>`).join("");
  const foot = numeric ? `最接近答案的前三名・${r.answered} 人作答` : `${winLabel(r)} ${r.win_count} 人・${r.answered} 人作答`;
  const empty = r.answered ? (numeric ? "" : "沒有人答對") : "沒有人作答";
  const grips = ["nw", "ne", "sw", "se"].map((c) => `<span class="grip" data-corner="${c}"></span>`).join("");
  return `${rows ? `<ol>${rows}</ol>` : `<p class="empty">${empty}</p>`}<p class="foot">${foot}</p>${grips}`;
}

function panelHtml(r) {
  if (prefs.panelMode === "mini") return miniHtml(r);
  const numeric = r.parts.some((p) => p.kind === "number");
  if (numeric) {
    if (!r.closest.length) return `<h3>最接近的人</h3><p class="empty">沒有人作答</p>`;
    const rows = r.closest.slice(0, 5).map((w, i) => {
      const guess = r.parts.map((p, pi) => pickText(p, w.picks[pi])).join("／");
      return `<li><i>${MEDALS[i] || i + 1}</i><span>${esc(w.name)}</span><em>${esc(guess)}</em>
        <small>${Number(w.err) === 0 ? "完全猜中" : `差 ${Number(w.err)}`}・${secs(w.ms)} 秒</small></li>`;
    }).join("");
    return `<h3>最接近的人<span>共 ${r.answered} 人作答</span></h3><ol>${rows}</ol>`;
  }
  if (!r.winners.length) return `<h3>答對 <b>0</b> 人<span>共 ${r.answered} 人作答</span></h3><p class="empty">${r.answered ? "全場沒有人答對！" : "沒有人作答"}</p>`;
  const top = r.winners.slice(0, 3).map((w, i) => `<li><i>${MEDALS[i]}</i><span>${esc(w.name)}</span><small>${secs(w.ms)} 秒</small></li>`).join("");
  const rest = r.winners.slice(3), max = Number(prefs.maxNames);
  const hidden = r.win_count - 3 - Math.min(rest.length, max);
  const names = rest.slice(0, max).map((w) => `<span>${esc(w.name)}</span>`).join("") + (hidden > 0 ? `<span class="more">…還有 ${hidden} 人</span>` : "");
  return `<h3>${winLabel(r)} <b>${r.win_count}</b> 人<span>共 ${r.answered} 人作答・最快前三名</span></h3><ol>${top}</ol>${names ? `<div class="names">${names}</div>` : ""}`;
}

function finalHtml() {
  const head = `<h2>誰才是真正的<b>重度笑ㄟ</b>？</h2>`;
  if (!finalData) return `${head}<div class="board"><p class="empty">計算中⋯</p></div>`;
  if (!finalData.top.length) return `${head}<div class="board"><p class="empty">沒有人參加</p></div>`;
  const rows = finalData.top.slice(0, 10).map((p, i) =>
    `<div class="row"><i>${MEDALS[i] || i + 1}</i><span>${esc(p.name)}</span><em>答對 ${p.correct} 題${Number(p.correct) ? `・${secs(p.ms)} 秒` : ""}</em></div>`).join("");
  return `${head}<div class="board">${rows}</div>`;
}

function stepLabel() {
  if (!st) return "";
  if (st.phase === "lobby") return "進場畫面";
  if (st.phase === "final") return "總排行";
  return `Q${st.qindex + 1}／${st.question_count} ${st.phase === "open" ? "作答中" : "公布答案"}`;
}

function hud() {
  const parts = [isRehearsal ? `排練場 ${code}` : "", stepLabel(), "空白鍵／點右半邊 下一步・← ／點左半邊 上一步・F 全螢幕・C 控制台・H 名單・[ ] 小視窗大小"];
  if (loaded.total && loaded.done + loaded.failed < loaded.total) parts.push(`投影片載入中 ${loaded.done}／${loaded.total}`);
  else if (loaded.total) parts.push(loaded.failed ? `<span class="warn">投影片載入失敗：${loaded.bad.join("、")}（重新整理再試）</span>` : `投影片 ${loaded.done} 張已載入`);
  if (!online) parts.push(`<span class="warn">連線中斷，重試中</span>`);
  $("#hud-text").innerHTML = parts.filter(Boolean).join("　｜　");
}

// ── 場控動作 ────────────────────────────────────────────────
async function act(fn, extra) {
  if (busy || !st || !key) return;
  busy = true;
  try {
    apply(await host(fn, extra ?? { p_from_phase: st.phase, p_from_qindex: st.qindex }));
    say("");
  } catch (e) { say(e.message); toast(e.message); }
  finally { setTimeout(() => { busy = false; }, 450); }   // 擋掉手滑連按
}
const next = () => act("dmv_host_advance");
const back = () => act("dmv_host_back");

function toast(message) {
  const el = $("#hud-text");
  el.innerHTML = `<span class="warn">${esc(message)}</span>`;
  document.body.classList.remove("idle");
  setTimeout(hud, 4000);
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch { toast("這個瀏覽器不能用按鍵進全螢幕"); }
}
if (!document.documentElement.requestFullscreen) $("#btn-full").hidden = true;
$("#btn-full").addEventListener("click", toggleFullscreen);
$("#btn-console").addEventListener("click", () => toggleConsole());

const typing = (el) => ["INPUT", "TEXTAREA", "SELECT"].includes(el?.tagName) || el?.isContentEditable;

addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
  if (!$("#gate").hidden) return;
  if (e.key === "Escape" && consoleOpen) return void toggleConsole(false);
  if (typing(e.target)) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (k === "c") { e.preventDefault(); if (!e.repeat) toggleConsole(); return; }
  if (consoleOpen) return;                                   // 開著控制台時不走場控快捷鍵
  if (k === "ArrowUp" || k === "ArrowDown") {                // 可長按
    e.preventDefault();
    return setPref("offset", Math.max(-80, Math.min(80, prefs.offset + (k === "ArrowUp" ? -1 : 1))));
  }
  const map = { " ": next, ArrowRight: next, PageDown: next, ArrowLeft: back, PageUp: back, f: toggleFullscreen,
    h: () => setPref("showPanel", !prefs.showPanel), Home: () => setPref("offset", 0),
    "[": () => setPref("mini", Math.max(0.8, Math.round((prefs.mini - 0.1) * 10) / 10)),
    "]": () => setPref("mini", Math.min(2.4, Math.round((prefs.mini + 0.1) * 10) / 10)) };
  if (!map[k]) return;
  e.preventDefault();
  if (!e.repeat) map[k]();
});

// 點畫面或滑動翻頁：點左半邊＝上一步、右半邊＝下一步；手指往左滑＝下一步、往右滑＝上一步。
// 點到控制台、右上角小視窗、左下角按鈕時不翻頁。
let tap = null;
const tapArrow = document.createElement("div");
tapArrow.className = "tap-arrow";
document.body.append(tapArrow);
function flashArrow(dir) {
  tapArrow.textContent = dir > 0 ? "›" : "‹";
  tapArrow.dataset.side = dir > 0 ? "r" : "l";
  tapArrow.classList.remove("on"); void tapArrow.offsetWidth; tapArrow.classList.add("on");
}
function go(dir) { if (busy) return; flashArrow(dir); (dir > 0 ? next : back)(); }
$("#viewport").addEventListener("pointerdown", (e) => {
  if (!e.isPrimary || e.button > 0 || consoleOpen || !$("#gate").hidden || e.target.closest("#panel, .qr-box")) { tap = null; return; }
  tap = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId };
});
$("#viewport").addEventListener("pointercancel", () => { tap = null; });
$("#viewport").addEventListener("pointerup", (e) => {
  if (!tap || e.pointerId !== tap.id) return;
  const dx = e.clientX - tap.x, dy = e.clientY - tap.y, ms = performance.now() - tap.t;
  tap = null;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) return go(dx < 0 ? 1 : -1);   // 滑動
  if (Math.hypot(dx, dy) < 12 && ms < 700) go(e.clientX < innerWidth / 2 ? -1 : 1);        // 點一下
});

// 滑鼠停 3 秒就把游標和角落的小字藏起來
let idleTimer = null;
function wake() {
  document.body.classList.remove("idle");
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (!consoleOpen) document.body.classList.add("idle"); }, 3000);
}
addEventListener("mousemove", wake);
wake();

// ── 偏好設定 ────────────────────────────────────────────────
function applyPrefs() {
  stage.style.setProperty("--offset", prefs.offset);
  stage.style.setProperty("--qr", prefs.qr);
  stage.style.setProperty("--panel", prefs.panel);
  stage.style.setProperty("--panel-w", prefs.panelW);
  stage.style.setProperty("--panel-alpha", prefs.alpha);
  stage.style.setProperty("--badge", prefs.badge);
  panel.dataset.pos = prefs.panelPos;
  panel.dataset.mode = prefs.panelMode;
  stage.style.setProperty("--mini", prefs.mini);
  stage.style.setProperty("--mini-w", prefs.miniW);
  panel.dataset.anim = prefs.miniAnim ? "on" : "off";
  applyMiniPos();
}
function setPref(name, value) {
  prefs[name] = value;
  store.set(PREF_STORE, prefs);
  applyPrefs();
  if (name === "joinUrl") $("#qr").dataset.url = "";
  render();
  if (consoleOpen) syncPrefInputs();
}

// ── 控制台 ──────────────────────────────────────────────────
const cons = $("#console");
const say = (message) => { const el = $("#c-msg"); if (el) el.textContent = message; };

function toggleConsole(open = !consoleOpen) {
  consoleOpen = open;
  cons.hidden = !open;
  if (open) { buildConsole(); document.body.classList.remove("idle"); }
  else wake();
}

const slider = (name, label, min, max, step) =>
  `<label class="row"><span>${label}</span><input type="range" data-pref="${name}" min="${min}" max="${max}" step="${step}" /><output data-out="${name}"></output></label>`;

// 控制台分三層：①上方固定（現在進度＋上一步／下一步＋跳題）②中間可收合的分區（依現場常用程度排）③最下面小字（重置、登出、快捷鍵）
const OPEN_STORE = "dmv:console:open";
const MODE_LABEL = { mini: "右上角小視窗", side: "放右側", over: "大視窗" };
const EMPH_LABEL = { marker: "螢光筆", glow: "橘框閃動", spot: "聚光燈", zoom: "放大跳出", none: "不強調" };

function section(id, title, body, open = false) {
  const saved = store.get(OPEN_STORE, {});
  const isOpen = id in saved ? saved[id] : open;
  return `<details class="c-sec" data-sec="${id}"${isOpen ? " open" : ""}>
    <summary><span class="c-sec-title">${title}</span><span class="c-sec-meta" data-meta="${id}"></span></summary>
    <div class="c-sec-body">${body}</div></details>`;
}

function buildConsole() {
  const qOptions = bank.map((q, i) => `<option value="${i}">${esc(splitTitle(q.title).no || `Q${i + 1}`)}　${esc(splitTitle(q.title).text.slice(0, 18))}</option>`).join("");
  cons.innerHTML = `
    <div class="c-top">
      <div class="c-head"><h2>控制台</h2><button id="c-close" class="c-x" title="關閉（C 或 Esc）">✕</button></div>
      <div class="c-now">
        <p class="c-step" id="c-step"></p>
        <p class="c-sub" id="c-sub"></p>
      </div>
      <div class="c-nav">
        <button id="c-back">← 上一步</button>
        <button id="c-next" class="primary">下一步 →</button>
      </div>
      <div class="c-jump">
        <select id="c-jump-q" aria-label="選題目">${qOptions}</select>
        <button id="c-jump-open">題目</button>
        <button id="c-jump-reveal">答案</button>
      </div>
      <p class="c-links"><button id="c-lobby" class="c-link">回進場畫面</button>・<button id="c-final" class="c-link">跳到總排行</button>・跳題不會刪掉作答</p>
      <p class="msg" id="c-msg" role="status"></p>
    </div>

    ${section("reveal", "公布答案畫面", `
      <div class="c-field"><span>答案強調</span>
        <select data-pref="emphasis"><option value="marker">螢光筆</option><option value="glow">橘色外框閃動</option><option value="spot">聚光燈（其他地方變暗）</option><option value="zoom">放大跳出</option><option value="none">不強調</option></select></div>
      <div data-when="mini">
        ${slider("mini", "小視窗大小", 0.8, 2.4, 0.05)}
        <div class="c-btns"><button id="c-mini-reset">小視窗回到預設位置</button><button id="c-replay">重播動畫</button></div>
        <p class="c-hint">畫面上也能直接拖曳小視窗、拖四個角縮放、雙擊回到預設位置；快捷鍵 <kbd>[</kbd> <kbd>]</kbd> 縮放。</p>
      </div>
      <div class="c-checks">
        <label><input type="checkbox" data-pref="showPanel" /> 顯示名次（H）</label>
        <label><input type="checkbox" data-pref="showWinner" /> 左上角顯示第一名</label>
        <label><input type="checkbox" data-pref="showBadge" /> 作答中顯示人數</label>
      </div>
      <details class="c-more"><summary>進階</summary>
        <div class="c-field"><span>名次擺法</span>
          <select data-pref="panelMode"><option value="mini">右上角小視窗（投影片不縮小）</option><option value="side">放右側（投影片縮小讓位）</option><option value="over">大視窗疊在投影片上</option></select></div>
        <div data-when="mini">
          ${slider("miniW", "小視窗寬度", 9, 18, 0.1)}
          <label class="c-check"><input type="checkbox" data-pref="miniAnim" /> 小視窗跳出動畫（0.35 秒）</label>
        </div>
        <div data-when="side over">
          ${slider("panel", "名單字體", 0.9, 2.6, 0.05)}
          ${slider("panelW", "名單寬度", 14, 40, 1)}
          ${slider("maxNames", "最多幾個名字", 0, 80, 1)}
        </div>
        <div data-when="over">
          ${slider("alpha", "底色濃度", 0.4, 1, 0.02)}
          <div class="c-field"><span>位置</span>
            <select data-pref="panelPos"><option value="tr">右上</option><option value="br">右下</option><option value="tl">左上</option><option value="bl">左下</option></select></div>
        </div>
      </details>
    `, true)}

    ${section("screen", "畫面位置與 QR Code", `
      ${slider("offset", "上下位置", -80, 80, 1)}
      ${slider("qr", "QR 大小", 12, 31, 0.5)}
      ${slider("badge", "作答人數大小", 1, 3.5, 0.1)}
      <p class="c-hint"><kbd>↑</kbd> <kbd>↓</kbd> 調上下位置、<kbd>Home</kbd> 歸位。設定記在這台電腦。</p>
      <div class="c-btns"><button id="c-defaults">畫面設定全部回預設</button></div>
    `)}

    ${section("join", "觀眾連結", `
      <p class="c-url" id="c-url"></p>
      <div class="c-btns"><button id="c-copy">複製連結</button></div>
      <details class="c-more"><summary>改用別的網址</summary>
        <input type="text" data-pref="joinUrl" placeholder="留空＝用這個網站的觀眾頁" />
      </details>
    `)}

    ${section("edit", "修改題目頁", `
      <p class="c-hint">團隊替錯誤選項寫更好笑的版本。連結有團隊代碼，只傳給團隊。</p>
      <div class="c-btns">
        <button id="c-edit-open">打開填寫頁</button>
        <button id="c-edit-summary">看建議總表</button>
        <button id="c-edit-copy">複製連結</button>
      </div>
    `)}

    ${section("players", "觀眾名單", `
      <div class="c-btns"><button id="c-players-load">重新整理</button></div>
      <ul class="players" id="c-players"></ul>
      <p class="c-hint">名字不適合上大螢幕就按「請出場」，他的作答也會一起清掉。</p>
    `)}

    ${section("questions", "改題目", `
      <p class="c-hint">只會改手機上的文字與選項；大螢幕的圖是簡報截圖，要改圖請改簡報後重新匯出。</p>
      <div class="c-field"><select id="c-edit-q">${bank.map((q, i) => `<option value="${i}">${esc(q.title.slice(0, 24))}</option>`).join("")}</select></div>
      <div id="c-editor"></div>
    `)}

    <div class="c-foot">
      <p class="c-foot-title">重置</p>
      <div class="c-btns">
        <button id="c-reset-keep" class="danger">清掉作答（觀眾留著）</button>
        <button id="c-reset-all" class="danger">全部清空重來</button>
      </div>
      <p class="c-keys">快捷鍵：空白鍵／→ 下一步・← 上一步・F 全螢幕・C 控制台・H 名次・[ ] 小視窗大小・↑ ↓ 位置</p>
    </div>`;
  for (const d of $$("details.c-sec", cons)) d.addEventListener("toggle", () => {
    const saved = store.get(OPEN_STORE, {});
    saved[d.dataset.sec] = d.open;
    store.set(OPEN_STORE, saved);
    if (d.open && d.dataset.sec === "players") loadPlayers();
  });
  syncPrefInputs();
  paintConsoleStatus();
  $("#c-url").textContent = joinUrl();
  paintEditor(0);
  loadPlayers();
}

function paintConsoleStatus() {
  const step = $("#c-step");
  if (!step || !st) return;
  step.textContent = stepLabel();
  $("#c-sub").innerHTML = `${isRehearsal ? `<b class="c-tag">排練場 ${esc(code)}</b>` : ""}進場 <b>${st.player_count}</b> 人${
    st.phase === "open" ? `・已作答 <b>${st.answered_count}</b>` : ""}`;
  if (st.phase === "open" || st.phase === "reveal") $("#c-jump-q").value = String(st.qindex);
  const pc = $('[data-meta="players"]');
  if (pc) pc.textContent = `${st.player_count} 人`;
}

// 分區標題右邊的小字：不用打開就知道目前設定
function paintSectionMeta() {
  const set = (id, text) => { const el = $(`[data-meta="${id}"]`, cons); if (el) el.textContent = text; };
  set("reveal", `${EMPH_LABEL[prefs.emphasis] || ""}・${MODE_LABEL[prefs.panelMode] || ""}${prefs.panelMode === "mini" ? ` ${Number(prefs.mini).toFixed(1)}` : ""}${prefs.showPanel ? "" : "・名次隱藏"}`);
  set("screen", `位置 ${prefs.offset}・QR ${prefs.qr}`);
  set("join", isRehearsal ? `排練場 ${code}` : "正式場");
  set("questions", `${bank.length} 題`);
}

function syncPrefInputs() {
  for (const input of $$("[data-pref]", cons)) {
    const v = prefs[input.dataset.pref];
    if (input.type === "checkbox") input.checked = !!v; else if (document.activeElement !== input) input.value = v;
  }
  for (const out of $$("[data-out]", cons)) out.textContent = prefs[out.dataset.out];
  for (const el of $$("[data-when]", cons)) el.hidden = !el.dataset.when.split(" ").includes(prefs.panelMode);
  paintSectionMeta();
}

cons.addEventListener("input", (e) => {
  const input = e.target.closest("[data-pref]");
  if (!input) return;
  const name = input.dataset.pref;
  setPref(name, input.type === "checkbox" ? input.checked : input.type === "range" ? Number(input.value) : input.value);
  if (name === "joinUrl") $("#c-url").textContent = joinUrl();
});

cons.addEventListener("change", (e) => {
  if (e.target.id === "c-edit-q") paintEditor(Number(e.target.value));
});

cons.addEventListener("click", async (e) => {
  const id = e.target.closest("button")?.id;
  if (!id) return;
  const qi = Number($("#c-jump-q").value);
  if (id === "c-close") toggleConsole(false);
  else if (id === "c-next") next();
  else if (id === "c-back") back();
  else if (id === "c-jump-open") act("dmv_host_goto", { p_phase: "open", p_qindex: qi });
  else if (id === "c-jump-reveal") act("dmv_host_goto", { p_phase: "reveal", p_qindex: qi });
  else if (id === "c-lobby") act("dmv_host_goto", { p_phase: "lobby", p_qindex: 0 });
  else if (id === "c-final") act("dmv_host_goto", { p_phase: "final", p_qindex: Math.max(0, bank.length - 1) });
  else if (id === "c-replay") replayPanel();
  else if (id === "c-mini-reset") { prefs.mini = DEFAULTS.mini; prefs.miniW = DEFAULTS.miniW; setPref("miniPos", [...DEFAULTS.miniPos]); }
  else if (id === "c-defaults") { prefs = { ...DEFAULTS, joinUrl: prefs.joinUrl }; markKey = ""; setPref("offset", 0); }
  else if (id === "c-copy") { try { await navigator.clipboard.writeText(joinUrl()); say("已複製"); } catch { say("複製失敗，請手動選取上面的網址"); } }
  else if (id === "c-players-load") loadPlayers();
  else if (id === "c-edit-open" || id === "c-edit-summary" || id === "c-edit-copy") openEditPage(id);
  else if (id === "c-save-q") saveQuestion();
  else if (id === "c-reset-keep" || id === "c-reset-all") {
    const all = id === "c-reset-all";
    if (!confirm(all ? "確定把觀眾名單和所有作答全部清空？觀眾要重新輸入名字。" : "確定清掉所有作答、回到進場畫面？（觀眾不用重新進場）")) return;
    results = {}; finalData = null;
    await act("dmv_host_reset", { p_keep_players: !all });
    loadPlayers();
  } else if (id === "c-logout") {
    if (!confirm("登出後要重新輸入控台密碼，確定？")) return;
    store.del(KEY_STORE); location.reload();
  } else if (e.target.dataset.remove) {
    if (!confirm(`把「${e.target.dataset.name}」請出場？他的作答也會清掉。`)) return;
    try { paintPlayers(await host("dmv_host_remove_player", { p_player: e.target.dataset.remove })); results = {}; refresh(); }
    catch (ex) { say(ex.message); }
  }
});

// 修改題目頁：控台密碼驗證過才跟資料庫拿團隊代碼，代碼不寫在公開程式裡
let editToken = null;
async function openEditPage(id) {
  // 先開好空白分頁（瀏覽器只允許點擊當下開新分頁），拿到代碼再導過去
  const win = id === "c-edit-copy" ? null : window.open("about:blank", "_blank");
  try {
    editToken ??= await host("dmv_host_edit_token");
    const url = new URL("./edit.html", location.href);
    url.search = `?t=${encodeURIComponent(editToken)}`;
    if (id === "c-edit-summary") url.hash = "summary";
    if (win) { win.opener = null; win.location.href = url.href; say(id === "c-edit-summary" ? "已在新分頁打開建議總表" : "已在新分頁打開修改題目頁"); }
    else {
      try { await navigator.clipboard.writeText(url.href); say("已複製填寫連結，可以貼給團隊成員"); }
      catch { say(`複製失敗，請手動複製：${url.href}`); }
    }
  } catch (e) { win?.close(); say(e.message); }
}

async function loadPlayers() {
  try { paintPlayers(await host("dmv_host_players")); } catch (e) { say(e.message); }
}
function paintPlayers(list) {
  const ul = $("#c-players");
  if (!ul) return;
  const meta = $('[data-meta="players"]');
  if (meta) meta.textContent = `${list.length} 人`;
  ul.innerHTML = list.map((p) => `<li><span>${esc(p.name)}</span><button data-remove="${p.id}" data-name="${esc(p.name)}">請出場</button></li>`).join("") || `<li>還沒有人進場</li>`;
}

// 題目編輯：選項一行一個，正確答案那一行前面加 *
function paintEditor(qi) {
  const q = bank[qi], box = $("#c-editor");
  if (!q || !box) return;
  box.dataset.q = qi;
  box.innerHTML = `<label>題目<input type="text" id="e-title" value="${esc(q.title)}" /></label>` + q.parts.map((p, pi) => {
    const body = p.kind === "number"
      ? `<label class="row"><span>正確答案</span><input type="number" data-e-answer="${pi}" value="${Number(q.answers[pi])}" /></label>`
      : `<textarea data-e-options="${pi}" spellcheck="false">${esc(p.options.map((o, oi) =>
          ((p.kind === "multi" ? q.answers[pi].includes(oi) : q.answers[pi] === oi) ? "*" : "") + o).join("\n"))}</textarea>`;
    return `<fieldset><legend>第 ${pi + 1} 格（${{ choice: "單選", multi: "多選", number: "填數字" }[p.kind]}）</legend>
      <label>小標<input type="text" data-e-label="${pi}" value="${esc(p.label)}" /></label>${body}</fieldset>`;
  }).join("") + `<p>選項一行一個；正確答案那一行最前面加 <kbd>*</kbd>。${q.parts.some((p) => p.kind === "multi") ? "多選題有幾行加 * 就是要選幾個。" : ""}</p>
    <div class="row"><button id="c-save-q" class="primary">儲存這一題</button></div>`;
}

async function saveQuestion() {
  const box = $("#c-editor"), qi = Number(box.dataset.q), q = bank[qi];
  try {
    const answers = [];
    const parts = q.parts.map((p, pi) => {
      const part = { ...p, label: $(`[data-e-label="${pi}"]`, box).value.trim() || p.label };
      if (p.kind === "number") {
        const n = Number($(`[data-e-answer="${pi}"]`, box).value);
        if (!Number.isFinite(n) || n < 0) throw new Error(`第 ${pi + 1} 格的答案要是數字`);
        answers.push(n);
        return part;
      }
      const lines = $(`[data-e-options="${pi}"]`, box).value.split("\n").map((l) => l.trim()).filter(Boolean);
      const right = lines.map((l, i) => (l.startsWith("*") ? i : -1)).filter((i) => i >= 0);
      part.options = lines.map((l) => l.replace(/^\*+\s*/, ""));
      if (part.options.length < 2) throw new Error(`第 ${pi + 1} 格至少要有兩個選項`);
      if (new Set(part.options).size !== part.options.length) throw new Error(`第 ${pi + 1} 格有重複的選項`);
      if (p.kind === "choice") {
        if (right.length !== 1) throw new Error(`第 ${pi + 1} 格要剛好一行加 *（現在 ${right.length} 行）`);
        answers.push(right[0]);
      } else {
        if (right.length < 1 || right.length >= part.options.length) throw new Error(`第 ${pi + 1} 格請在正確的幾行前面加 *`);
        part.pick = right.length;
        answers.push(right);
      }
      return part;
    });
    bank = await host("dmv_host_save_question", { p_idx: qi, p_title: $("#e-title", box).value, p_parts: parts, p_answers: answers });
    delete results[qi];
    paintEditor(qi);
    say(`Q${qi + 1} 已儲存`);
    refresh();
  } catch (e) { say(e.message); }
}

boot();
