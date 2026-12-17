// 最後更新：2026-12-17 21:11（台北）
// 誰幫忙的：OpenBot／Claude
// 修改摘要：投影片圖片網址加版本號（換成 PDF 匯出的新圖）
//
// 網址要帶團隊專屬代碼：edit.html?t=代碼（代碼只放在不上傳的 keys.private.json）。
// #edit＝填寫頁、#summary＝總表、沒有 #＝選名字。
// 開放哪幾題由資料庫的 dmv_edit_config.questions 決定（見 supabase-schema.sql）。
import { rpc, store, $, $$, esc, avatarFor, splitTitle } from "./shared.mjs?v=2";

const TOKEN = (new URLSearchParams(location.search).get("t") || "").trim();
// 只有這八位（資料庫 dmv_edit_submit 也只接受這八個名字；要加人兩邊一起改）
const MEMBERS = ["傑哥", "柏文", "大弋", "竹節蟲", "芭樂", "兔子", "巧達", "又又"];
// 各題的小提醒與脈絡（key 是題號 Q 幾）
const NOTES = {
  10: "平常跟巧達感覺感情不好的芭樂，在這個時候居然講出了暖心的話！為了要誤導觀眾，請想想其他平常的芭樂可能會對巧達講的話 🌚",
  11: "脈絡：投影片是兔子和又又的 LINE 搜尋結果，每句最後幾個字被遮住，例如「你覺得我們要＿＿比較好」「我在想安全帽＿＿」「你想＿＿」「那我們今天＿＿」「你們招生影片要＿＿」「啊你有想到情勒＿＿嗎」，同一個詞搜到 55 則。錯誤選項要能接進這些句子都通順。",
  13: "三格共用同一組 8 個名字：綠色的 3 個是正確答案（右邊標了是哪一格），其他 5 個可以建議換成別的名字。",
};
const NAME_KEY = "dmv:edit:name";
const draftKey = (name) => `dmv:edit:draft:${name}`;
const MAX_BODY = 60;
const INVENT_SLOTS = 5;     // 發明模式（Q12）每人最多寫幾個，資料庫記成選項 100～104

const app = $("#app"), dock = $("#dock"), sendBtn = $("#send"), dockHint = $("#dock-hint"), who = $("#who");

let questions = null;       // 可以改的題目（含正解）
let me = store.get(NAME_KEY, "");
if (!MEMBERS.includes(me)) me = "";   // 舊版存過名單外的名字就當沒選過
let saved = {};             // 伺服器上「我」已送出的建議：key → 文字
let values = {};            // 輸入欄目前的文字：key → 文字
let summary = null;         // 總表資料
let filter = { only: false, person: "" };
let sending = false;

const keyOf = (q, part, opt) => `${q}-${part}-${opt}`;
const qno = (q) => q.idx + 1;

// ── 題目整理：同一題裡選項完全一樣的格子合成一組（例如 Q13 三格共用 8 個名字）──
function groupsOf(q) {
  const out = [];
  q.parts.forEach((p, pi) => {
    if (p.kind !== "choice" && p.kind !== "multi") return;
    const sig = p.kind + JSON.stringify(p.options);
    let g = out.find((x) => x.sig === sig);
    if (!g) out.push((g = { sig, first: pi, kind: p.kind, options: p.options, parts: [] }));
    g.parts.push({ pi, label: p.label, answer: q.answers[pi] });
  });
  for (const g of out) {
    g.right = new Map();      // 選項編號 → 是哪幾格的正解
    for (const p of g.parts) {
      const ans = Array.isArray(p.answer) ? p.answer : [p.answer];
      for (const a of ans) g.right.set(Number(a), [...(g.right.get(Number(a)) || []), p.label]);
    }
    g.wrong = g.options.map((_, i) => i).filter((i) => !g.right.has(i));
    g.title = g.parts.length > 1 ? `${g.parts.map((p) => p.label).join("／")}（共用同一組選項）` : g.parts[0].label;
  }
  return out;
}

function rightHtml(g) {
  const shared = g.parts.length > 1;
  const items = [...g.right.keys()].sort((a, b) => a - b).map((i) =>
    `<li><b aria-hidden="true">✓</b><span>${esc(g.options[i])}</span>${shared ? `<small>${esc(g.right.get(i).join("、"))}</small>` : ""}</li>`).join("");
  const n = g.right.size;
  return `<div class="e-right"><p>正確答案${n > 1 ? `（${n} 個）` : ""}</p><ul>${items}</ul></div>`;
}

// 題目投影片（只有題目頁，本來就公開在大螢幕上）；點圖開大圖
function slideHtml(q, folded = false) {
  if (!q.slide || !/^[\w.-]+\.(jpe?g|png)$/i.test(q.slide)) return "";
  const src = `./slides/${q.slide}?v=20261217`;   // 投影片換新圖時改這裡
  const img = `<a class="e-slide" href="${src}" target="_blank" rel="noopener"><img src="${src}" loading="lazy" alt="Q${qno(q)} 題目投影片" /></a>`;
  return folded ? `<details class="e-slide-d"><summary>看題目投影片</summary>${img}</details>` : img;
}

// 發明模式（Q12）：不改原本的選項，請大家直接發明新的（每人最多 5 個）
const INVENT_TITLE = "發明芭樂沒叫過、但聽起來很像他會亂叫的暱稱";
const inventKeys = (q) => Array.from({ length: INVENT_SLOTS }, (_, i) => keyOf(q.idx, 0, 100 + i));

function titleHtml(q) {
  const t = splitTitle(q.title);
  return `<h2 class="e-qt"><span class="qno">${esc(t.no || `Q${qno(q)}`)}</span>${esc(t.text)}</h2>`;
}
// 題目說明放在投影片下面
const noteHtml = (q) => NOTES[qno(q)] ? `<p class="e-note">${esc(NOTES[qno(q)])}</p>` : "";

// ── 小工具 ───────────────────────────────────────────────────
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg; el.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), 3200);
}
const timeText = (s) => new Date(s).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const cleanName = (s) => String(s || "").replace(/\s+/g, " ").trim();
const avatarHtml = (name) => {
  const src = avatarFor(name);
  return src ? `<img src="${src}" alt="" />` : `<i aria-hidden="true">${esc([...name][0] || "?")}</i>`;
};
function setHeadVar() {
  document.documentElement.style.setProperty("--head-h", `${$("#head").offsetHeight}px`);
}

function fail(msg) {
  dock.hidden = true; who.innerHTML = "";
  app.innerHTML = `<div class="p-center"><p class="big-emoji" aria-hidden="true">🔒</p><h1>${esc(msg)}</h1>
    <p class="muted">這個頁面只給看我笑話團隊使用。</p></div>`;
}
function oops(e) {
  if (/專屬連結/.test(e.message)) return fail("請用團隊給的專屬連結開啟");
  app.innerHTML = `<div class="p-center"><h1>連不上</h1><p class="muted">${esc(e.message)}</p>
    <button class="btn-main" id="retry" type="button">再試一次</button></div>`;
}

// ── 路由 ─────────────────────────────────────────────────────
function route() {
  const h = location.hash.replace("#", "");
  if (h === "summary") return showSummary();
  if (h === "edit" && me) return showEdit();
  return showWho();
}
const go = (hash) => { if ((location.hash || "#") === hash) route(); else location.hash = hash; };

function headWho() {
  who.innerHTML = me ? `<button type="button" class="e-whobtn" id="switch">${esc(me)}<span>換人</span></button>` : "";
}

// ── 1. 選名字 ────────────────────────────────────────────────
function showWho() {
  dock.hidden = true; who.innerHTML = "";
  document.body.dataset.view = "who";
  const last = me;
  app.innerHTML = `<div class="e-who">
    <h1 class="e-h1">幫題目想更好笑的錯誤選項</h1>
    <p class="lead">每題會先給你看正確答案（綠色），下面是 AI 先寫的錯誤選項。想到更好笑的就填，不用每題都寫。</p>
    ${last ? `<button type="button" class="e-continue" data-name="${esc(last)}">${avatarHtml(last)}<span>我是 <b>${esc(last)}</b>，繼續</span><em aria-hidden="true">→</em></button>
      <p class="muted small center">不是 ${esc(last)}？從下面重新選</p>` : ""}
    <h2 class="e-h2">你是誰？</h2>
    <div class="e-names">
      ${MEMBERS.map((n) => `<button type="button" class="e-name${n === last ? " on" : ""}" data-name="${esc(n)}">${avatarHtml(n)}<span>${esc(n)}</span></button>`).join("")}
    </div>
    <a class="e-sumlink" href="#summary">直接看大家的建議總表 →</a>
  </div>`;
  window.scrollTo(0, 0);
}

function pickName(name) {
  name = cleanName(name);
  if (!MEMBERS.includes(name)) return false;
  me = name;
  store.set(NAME_KEY, me);
  go("#edit");
  return true;
}

// ── 2. 填寫 ──────────────────────────────────────────────────
async function loadQuestions() {
  if (!questions) questions = await rpc("dmv_edit_questions", { p_token: TOKEN });
  return questions;
}

async function showEdit() {
  document.body.dataset.view = "edit";
  headWho();
  app.innerHTML = `<div class="p-center"><p class="muted">載入中⋯</p></div>`;
  dock.hidden = true;
  try {
    await loadQuestions();
    const mine = await rpc("dmv_edit_mine", { p_token: TOKEN, p_author: me });
    saved = Object.fromEntries(mine.map((m) => [keyOf(m.q, m.part, m.opt), m.body]));
  } catch (e) { return oops(e); }
  const draft = store.get(draftKey(me), {}) || {};
  values = { ...saved, ...draft };
  const hasDraft = Object.keys(draft).some((k) => (draft[k] || "") !== (saved[k] || ""));

  app.innerHTML = `<div class="e-intro">
      <h1 class="e-h1">嗨 ${esc(me)}！</h1>
      <p>綠色是正確答案，灰字是 AI 先寫的錯誤選項。想到更好笑的就填在下面，<b>可以只改幾個、整題跳過</b>，隨時都能送出。</p>
      ${Object.keys(saved).length ? `<p class="e-flag">你之前送過 ${Object.keys(saved).length} 個建議，已經帶回輸入欄，改完再送一次就會覆蓋；清空就是撤回。</p>` : ""}
      ${hasDraft ? `<p class="e-flag warn">有上次還沒送出的草稿，已經幫你帶回來了。</p>` : ""}
    </div>
    <nav class="e-nav" aria-label="跳到某一題">${questions.map((q) => `<a href="#q${q.idx}" data-jump="${q.idx}">Q${qno(q)}<i data-dot="${q.idx}"></i></a>`).join("")}</nav>
    ${questions.map(editCard).join("")}
    <p class="muted center small e-end">到底了！按下面的「送出建議」，送出後會看到大家的總表。</p>`;
  for (const input of $$("input[data-k]", app)) input.value = values[input.dataset.k] || "";
  dock.hidden = false;
  setHeadVar();
  syncEdit();
  window.scrollTo(0, 0);
}

function editCard(q) {
  if (q.invent) {
    return `<section class="e-q" id="q${q.idx}">${titleHtml(q)}${slideHtml(q)}${noteHtml(q)}<div class="e-group">
      <h3>${INVENT_TITLE}</h3>
      <ol class="e-wrongs">${inventKeys(q).map((k, i) => `<li class="e-w" data-row="${k}">
        <label class="e-in"><span class="sr">發明的暱稱 ${i + 1}</span>
          <input type="text" data-k="${k}" maxlength="${MAX_BODY}" enterkeyhint="next" autocomplete="off"
            placeholder="${i ? "再一個…（可留白）" : "例如：大○○前輩"}" /></label></li>`).join("")}</ol></div></section>`;
  }
  const groups = groupsOf(q).map((g) => `<div class="e-group">
      <h3>${esc(g.title)}</h3>
      ${rightHtml(g)}
      <ol class="e-wrongs">${g.wrong.map((oi) => {
        const k = keyOf(q.idx, g.first, oi);
        return `<li class="e-w" data-row="${k}">
          <div class="e-orig"><span class="e-tag">錯誤選項</span><span class="e-text">${esc(g.options[oi])}</span></div>
          <label class="e-in"><span class="sr">「${esc(g.options[oi])}」的建議</span>
            <input type="text" data-k="${k}" maxlength="${MAX_BODY}" enterkeyhint="next" autocomplete="off"
              placeholder="換成更好笑的…（可留白）" /></label>
        </li>`;
      }).join("")}</ol>
    </div>`).join("");
  return `<section class="e-q" id="q${q.idx}">${titleHtml(q)}${slideHtml(q)}${noteHtml(q)}${groups}</section>`;
}

const changedKeys = () => {
  const keys = new Set([...Object.keys(values), ...Object.keys(saved)]);
  return [...keys].filter((k) => cleanName(values[k]) !== (saved[k] || ""));
};

function syncEdit() {
  if (document.body.dataset.view !== "edit") return;
  const changed = new Set(changedKeys());
  for (const row of $$(".e-w", app)) {
    const k = row.dataset.row, v = cleanName(values[k]);
    row.classList.toggle("filled", !!v);
    row.classList.toggle("dirty", changed.has(k));
  }
  for (const q of questions) {
    const n = $$(`#q${q.idx} .e-w.filled`, app).length;
    const dot = $(`[data-dot="${q.idx}"]`, app);
    if (dot) dot.textContent = n ? String(n) : "";
  }
  const filled = $$(".e-w.filled", app).length;
  sendBtn.disabled = sending;
  sendBtn.textContent = sending ? "送出中⋯" : changed.size ? `送出建議（${changed.size} 處更動）` : "送出建議";
  dockHint.textContent = changed.size ? `你目前寫了 ${filled} 個建議・還沒送出的會自動存草稿` : filled ? `你目前寫了 ${filled} 個建議，都已送出` : "可以只改幾個，隨時都能送出";
}

async function send() {
  if (sending) return;
  const keys = changedKeys();
  if (!keys.length) { toast("沒有新的更動"); return go("#summary"); }
  const tooLong = keys.find((k) => [...cleanName(values[k])].length > MAX_BODY);
  if (tooLong) { toast(`每個建議最多 ${MAX_BODY} 個字`); return; }
  const items = keys.map((k) => { const [q, part, opt] = k.split("-").map(Number); return { q, part, opt, body: cleanName(values[k]) }; });
  sending = true; syncEdit();
  try {
    const mine = await rpc("dmv_edit_submit", { p_token: TOKEN, p_author: me, p_items: items });
    saved = Object.fromEntries(mine.map((m) => [keyOf(m.q, m.part, m.opt), m.body]));
    values = { ...saved };
    store.del(draftKey(me));
    sending = false;
    toast(`已送出！你共有 ${mine.length} 個建議`);
    go("#summary");
  } catch (e) {
    sending = false; syncEdit();
    dockHint.textContent = `沒送出去：${e.message}`;
  }
}

// ── 3. 總表 ──────────────────────────────────────────────────
async function showSummary() {
  document.body.dataset.view = "summary";
  dock.hidden = true;
  headWho();
  if (!summary) app.innerHTML = `<div class="p-center"><p class="muted">載入中⋯</p></div>`;
  try {
    summary = await rpc("dmv_edit_summary", { p_token: TOKEN });
    questions = summary.questions;
  } catch (e) { return oops(e); }
  if (filter.person && !summary.suggestions.some((s) => s.author === filter.person)) filter.person = "";
  drawSummary();
  window.scrollTo(0, 0);
}

function drawSummary() {
  const sug = summary.suggestions;
  const people = [...new Set(sug.map((s) => s.author))];
  const count = (n) => sug.filter((s) => s.author === n).length;
  const by = new Map();
  for (const s of sug) {
    if (filter.person && s.author !== filter.person) continue;
    const k = keyOf(s.q, s.part, s.opt);
    by.set(k, [...(by.get(k) || []), s]);
  }
  const narrow = filter.only || !!filter.person;
  const listHtml = (list) => list.length ? `<ul class="s-list">${list.map((s) => `<li class="${s.author === me ? "mine" : ""}">
      <b>${esc(s.author)}</b><span>${esc(s.body)}</span><time>${esc(timeText(s.updated_at))}</time></li>`).join("")}</ul>`
    : `<p class="s-none">還沒有人建議</p>`;
  const cards = summary.questions.map((q) => {
    if (q.invent) {
      const list = inventKeys(q).flatMap((k) => by.get(k) || []).sort((a, b) => a.updated_at.localeCompare(b.updated_at));
      if (narrow && !list.length) return "";
      return `<section class="e-q" id="q${q.idx}">${titleHtml(q)}${slideHtml(q, true)}${noteHtml(q)}<div class="e-group">
        <h3>${INVENT_TITLE}</h3><div class="s-w">${listHtml(list)}</div></div></section>`;
    }
    const groups = groupsOf(q).map((g) => {
      const rows = g.wrong.map((oi) => {
        const list = by.get(keyOf(q.idx, g.first, oi)) || [];
        if (narrow && !list.length) return "";
        return `<li class="s-w">
          <div class="e-orig"><span class="e-tag">錯誤選項</span><span class="e-text">${esc(g.options[oi])}</span></div>
          ${list.length ? `<ul class="s-list">${list.map((s) => `<li class="${s.author === me ? "mine" : ""}">
              <b>${esc(s.author)}</b><span>${esc(s.body)}</span><time>${esc(timeText(s.updated_at))}</time></li>`).join("")}</ul>`
            : `<p class="s-none">還沒有人建議</p>`}
        </li>`;
      }).join("");
      if (narrow && !rows) return "";
      return `<div class="e-group"><h3>${esc(g.title)}</h3>${rightHtml(g)}<ol class="e-wrongs">${rows}</ol></div>`;
    }).join("");
    if (narrow && !groups) return "";
    return `<section class="e-q" id="q${q.idx}">${titleHtml(q)}${slideHtml(q, true)}${noteHtml(q)}${groups}</section>`;
  }).join("");

  app.innerHTML = `<div class="e-intro">
      <h1 class="e-h1">大家的建議總表</h1>
      <p>${people.length ? `目前 <b>${people.length}</b> 個人、共 <b>${sug.length}</b> 個建議。` : "目前還沒有人送出建議。"}柏文會從這裡挑要採用的答案。</p>
      <div class="s-tools">
        <button type="button" class="s-chip" id="only" aria-pressed="${filter.only}">只看有建議的</button>
        <label class="s-sel"><span class="sr">只看某個人</span>
          <select id="person"><option value="">所有人</option>${people.map((n) => `<option value="${esc(n)}"${n === filter.person ? " selected" : ""}>${esc(n)}（${count(n)}）</option>`).join("")}</select></label>
        <button type="button" class="s-chip" id="reload">重新整理</button>
      </div>
      <div class="s-actions">
        ${me ? `<a class="btn-main e-back" href="#edit">← 回去修改我的建議</a>` : `<a class="btn-main e-back" href="#">← 選名字開始寫建議</a>`}
      </div>
    </div>
    ${cards || `<p class="muted center e-end">${narrow ? "沒有符合的建議" : "沒有可以修改的題目"}</p>`}`;
  setHeadVar();
}

// ── 事件 ─────────────────────────────────────────────────────
app.addEventListener("click", (e) => {
  const t = e.target;
  if (t.closest("#retry")) return void loadQuestions().then(route, oops);
  const nameBtn = t.closest(".e-name[data-name], .e-continue");
  if (nameBtn) return void pickName(nameBtn.dataset.name);
  const slide = t.closest(".e-slide");
  if (slide) { e.preventDefault(); return openLightbox(slide.getAttribute("href"), slide.querySelector("img")?.alt || ""); }
  const jump = t.closest("[data-jump]");
  if (jump) { e.preventDefault(); $(`#q${jump.dataset.jump}`)?.scrollIntoView({ behavior: "smooth", block: "start" }); return; }
  if (t.closest("#only")) { filter.only = !filter.only; return drawSummary(); }
  if (t.closest("#reload")) return void showSummary();
});
app.addEventListener("change", (e) => {
  if (e.target.id === "person") { filter.person = e.target.value; drawSummary(); }
});
// 打字只更新資料與小標記，不重畫整頁（輸入欄不會被洗掉）
app.addEventListener("input", (e) => {
  const input = e.target.closest("input[data-k]");
  if (!input) return;
  values[input.dataset.k] = input.value;
  const draft = {};
  for (const k of changedKeys()) draft[k] = values[k] || "";
  store.set(draftKey(me), draft);
  syncEdit();
});
// 手機鍵盤按「下一步」跳到下一個輸入欄
app.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || !e.target.matches("input[data-k]")) return;
  e.preventDefault();
  const all = $$("input[data-k]", app), i = all.indexOf(e.target);
  if (all[i + 1]) all[i + 1].focus(); else e.target.blur();
});
who.addEventListener("click", (e) => { if (e.target.closest("#switch")) go("#"); });
sendBtn.addEventListener("click", send);
// ── 看大圖：全螢幕、點一下放大 2.5 倍（可拖曳）、再點縮回；✕、Esc、手機返回鍵都能關 ──
const lb = $("#lightbox"), lbScroll = $(".lb-scroll", lb), lbImg = $("img", lb);
let lbZoom = false;
function fitWidth() {
  const w = innerWidth - 16, h = innerHeight - 110;             // 上面留關閉鈕、下面留提示
  return Math.min(w, h * 16 / 9, 1600);
}
function lbLayout(cx, cy) {
  const fit = fitWidth(), before = lbImg.getBoundingClientRect();
  lbImg.style.width = `${lbZoom ? fit * 2.5 : fit}px`;
  lb.classList.toggle("zoom", lbZoom);
  if (lbZoom && cx !== undefined) {
    // 讓點的那個位置放大後還在手指下面附近（置中）
    const rx = (cx - before.left) / before.width, ry = (cy - before.top) / before.height;
    const after = lbImg.getBoundingClientRect();
    lbScroll.scrollLeft += after.left + rx * after.width - innerWidth / 2;
    lbScroll.scrollTop += after.top + ry * after.height - innerHeight / 2;
  }
}
function openLightbox(src, alt) {
  lbImg.src = src; lbImg.alt = alt;
  lbZoom = false; lb.hidden = false; document.body.style.overflow = "hidden";
  lbLayout();
  history.pushState({ lb: 1 }, "");
  $(".lb-x", lb).focus({ preventScroll: true });
}
function closeLightbox(fromPop = false) {
  if (lb.hidden) return;
  lb.hidden = true; document.body.style.overflow = "";
  if (!fromPop && history.state?.lb) history.back();
}
lbImg.addEventListener("click", (e) => { lbZoom = !lbZoom; lbLayout(e.clientX, e.clientY); });
lb.addEventListener("click", (e) => { if (e.target.closest(".lb-x") || e.target === lbScroll || e.target.classList.contains("lb-in")) closeLightbox(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeLightbox(); });
window.addEventListener("popstate", () => closeLightbox(true));
window.addEventListener("resize", () => { if (!lb.hidden) lbLayout(); });

window.addEventListener("hashchange", route);
window.addEventListener("resize", setHeadVar);

// ── 開機 ─────────────────────────────────────────────────────
setHeadVar();
if (TOKEN.length < 12) fail("請用團隊給的專屬連結開啟");
else {
  // 先確認代碼對不對，錯了就不顯示任何東西
  loadQuestions().then(route, oops);
}
