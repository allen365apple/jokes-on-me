// 最後更新：2026-12-18 00:10（台北）
// 誰幫忙的：OpenBot／Claude
// 修改摘要：兩格以上的題目（Q1、Q4、Q5、Q12、Q13）公布時顯示答對幾格（答對最多也算贏）
import { code, isRehearsal, rpc, watchSession, store, $, $$, esc, secs, avatarFor, splitTitle, pickText, partRight } from "./shared.mjs?v=2";

const app = $("#app"), dock = $("#dock"), sendBtn = $("#send"), dockHint = $("#dock-hint");
const PLAYER_KEY = `dmv:${code}:player`;

let st = null;              // 伺服器給的最新狀態
let player = store.get(PLAYER_KEY);
let drafts = {};            // 題號 → 還沒送出的作答
let renaming = false;
let sending = false;
let shownKey = "";          // 目前畫面對應的狀態，一樣就不重畫（避免把正在選的東西洗掉）
let watcher = null;

// ── 抓狀態 ──────────────────────────────────────────────────
let refreshing = null;
async function refresh() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const next = await rpc("dmv_state", { p_code: code, p_player: player?.id ?? null });
      st = next;
      watcher?.note(st.rev);
      if (st.me) { player = st.me; store.set(PLAYER_KEY, player); }
      else if (player) { player = null; store.del(PLAYER_KEY); drafts = {}; }  // 被重置或請出場
      $("#conn").hidden = true;
      render();
    } catch (e) {
      if (!st) app.innerHTML = `<div class="p-center"><h1>連不上</h1><p class="muted">${esc(e.message)}</p><button class="btn-main" id="retry">再試一次</button></div>`;
      else $("#conn").hidden = false;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

// ── 畫面 ────────────────────────────────────────────────────
function viewName() {
  if (!st) return "loading";
  if (!st.me || renaming) return "join";
  if (st.phase === "lobby") return "lobby";
  if (st.phase === "open") return st.my ? "sent" : "question";
  if (st.phase === "reveal") return "reveal";
  return "final";
}

function render() {
  const view = viewName();
  const key = [view, st.phase, st.qindex, st.rev, st.me?.name, !!st.my].join("|");
  $("#who").textContent = st.me && view !== "join" ? st.me.name : "";
  if (key === shownKey) return;
  shownKey = key;
  dock.hidden = view !== "question";
  document.body.dataset.view = view;
  app.innerHTML = { join: joinView, lobby: lobbyView, question: questionView, sent: sentView, reveal: revealView, final: finalView }[view]();
  if (view === "question") syncQuestionUi();
  if (view === "join") $("#name")?.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

const rehearsalTag = () => (isRehearsal ? `<p class="tag-test">排練場（${esc(code)}）</p>` : "");

function joinView() {
  const late = st.phase !== "lobby" && !renaming;
  return `<form id="join" class="p-center join" autocomplete="off">
    ${rehearsalTag()}
    <h1 class="hero">看我私訊投票</h1>
    <p class="lead">從看笑成員 LINE 真實訊息大考驗，<br />誰才是真正的重度笑ㄟ？</p>
    <label class="field"><span>${renaming ? "改個名字" : "你的名字"}</span>
      <input id="name" name="name" type="text" maxlength="10" enterkeyhint="done" placeholder="最多 10 個字"
             value="${esc(renaming ? st.me.name : store.get("dmv:lastname", ""))}" required /></label>
    <p id="join-error" class="error" role="alert" hidden></p>
    <button class="btn-main" type="submit">${renaming ? "改好了" : "準備好了"}</button>
    ${renaming ? `<button class="btn-link" type="button" id="cancel-rename">不改了</button>` : ""}
    ${late ? `<p class="muted small">已經開始了，輸入名字就能馬上加入。</p>` : `<p class="muted small">名字會出現在大螢幕的答對名單上。</p>`}
  </form>`;
}

function lobbyView() {
  return `<div class="p-center">
    ${rehearsalTag()}
    <p class="big-emoji" aria-hidden="true">📱</p>
    <h1>${esc(st.me.name)}，準備好了！</h1>
    <p class="lead">請看大螢幕，題目出現時<br />這裡會自動跳出作答畫面。</p>
    <button class="btn-link" id="rename">改名字</button>
  </div>`;
}

function titleHtml(q) {
  const t = splitTitle(q.title);
  return `<h1 class="q-title">${t.no ? `<span class="qno">${esc(t.no)}</span>` : ""}${esc(t.text)}</h1>`;
}

const isShort = (part) => part.kind !== "number" && part.options.every((o) => [...o].length <= 4);

function optionHtml(part, pi, oi) {
  const text = part.options[oi], av = part.options.every(avatarFor) ? avatarFor(text) : null;
  return `<button type="button" class="opt" data-part="${pi}" data-opt="${oi}" aria-pressed="false">${
    av ? `<img src="${av}" alt="" loading="lazy" />` : ""}<span>${esc(text)}</span></button>`;
}

function questionView() {
  const q = st.question;
  const cols = q.parts.length >= 2 && q.parts.every(isShort);
  const parts = q.parts.map((part, pi) => {
    let body;
    if (part.kind === "number") {
      body = `<label class="num">${part.prefix ? `<span>${esc(part.prefix)}</span>` : ""}
        <input type="text" inputmode="numeric" pattern="[0-9]*" maxlength="8" data-part="${pi}" placeholder="?" autocomplete="off" />
        ${part.suffix ? `<span>${esc(part.suffix)}</span>` : ""}</label>`;
    } else {
      body = `<div class="opts ${isShort(part) ? "chips" : "rows"}">${part.options.map((_, oi) => optionHtml(part, pi, oi)).join("")}</div>`;
    }
    const need = part.kind === "multi" ? `<em class="count" data-count="${pi}"></em>` : "";
    return `<section class="part" data-kind="${part.kind}"><h2>${esc(part.label)}${need}</h2>${body}</section>`;
  }).join("");
  return `${titleHtml(q)}<p class="muted small center">看大螢幕的對話，在這裡作答</p>
    <div class="parts ${cols ? `cols cols-${Math.min(q.parts.length, 3)}` : ""}">${parts}</div>`;
}

function draft() {
  const q = st.question;
  drafts[q.idx] ??= q.parts.map((p) => (p.kind === "multi" ? [] : null));
  return drafts[q.idx];
}

function partDone(part, pick) {
  if (part.kind === "choice") return pick !== null;
  if (part.kind === "multi") return pick.length === (part.pick ?? Math.max(pick.length, 1)) && pick.length > 0;
  return Number.isInteger(pick) && pick >= 0 && pick <= (part.max ?? 99999999);
}

function syncQuestionUi() {
  const q = st.question, d = draft();
  for (const b of $$(".opt", app)) {
    const pi = +b.dataset.part, oi = +b.dataset.opt, part = q.parts[pi];
    b.setAttribute("aria-pressed", String(part.kind === "multi" ? d[pi].includes(oi) : d[pi] === oi));
  }
  for (const el of $$("[data-count]", app)) {
    const pi = +el.dataset.count;
    el.textContent = `已選 ${d[pi].length}／${q.parts[pi].pick ?? "?"}`;
  }
  for (const input of $$(".num input", app)) {
    const pi = +input.dataset.part;
    if (d[pi] !== null && input.value === "") input.value = String(d[pi]);
    const part = q.parts[pi];
    input.closest(".num").classList.toggle("bad", input.value !== "" && !partDone(part, d[pi]));
  }
  const left = q.parts.filter((p, i) => !partDone(p, d[i])).length;
  sendBtn.disabled = left > 0 || sending;
  sendBtn.textContent = sending ? "送出中⋯" : "確認送出";
  dockHint.textContent = left === 0 ? "選好了就送出，送出後不能改" : q.parts.length > 1 ? `還有 ${left} 格沒填` : hintFor(q.parts[0], d[0]);
}

function hintFor(part, pick) {
  if (part.kind === "multi") return `要選 ${part.pick} 個`;
  if (part.kind === "number") return part.max !== undefined && pick > part.max ? `最多 ${part.max}` : "請填數字";
  return "請選一個";
}

function mySummary() {
  const q = st.question;
  return `<ul class="summary">${q.parts.map((p, i) => `<li><span>${esc(p.label)}</span><b>${esc(pickText(p, st.my.picks[i]))}</b></li>`).join("")}</ul>`;
}

function sentView() {
  return `${titleHtml(st.question)}
    <div class="card sent"><h2>已送出</h2><p>花了 ${secs(st.my.elapsed_ms)} 秒・等公布答案</p></div>
    ${mySummary()}
    <p class="muted center">答案公布時，這裡會告訴你有沒有答對。</p>`;
}

function revealView() {
  const q = st.question, r = st.reveal, numeric = q.parts.some((p) => p.kind === "number");
  // 兩格以上的題目（Q1、Q4、Q5、Q12、Q13）：答對最多格的人贏，同格數比速度
  const partial = r.hits !== null && r.hits !== undefined;
  let banner;
  if (!st.my) banner = `<div class="card none"><h2>這題沒作答</h2><p>下一題要快一點！</p></div>`;
  else if (r.win) banner = `<div class="card win"><h2>${numeric ? (Number(r.err) === 0 ? "完全猜中！" : "你最接近！")
        : partial && r.hits < r.total ? "答對最多！" : "答對了！"}</h2>
      <p>${partial && r.hits < r.total ? `答對 ${r.hits}／${r.total} 格・` : ""}${r.rank ? `你是第 ${r.rank} 快的` : ""}${r.rank ? "・" : ""}${secs(st.my.elapsed_ms)} 秒</p></div>`;
  else if (partial) banner = `<div class="card lose"><h2>${r.hits ? `答對 ${r.hits}／${r.total} 格` : "可惜沒中"}</h2>
      <p>${r.best ? `最多答對 ${r.best} 格，有 ${r.win_count} 人` : "這題沒有人答對"}</p></div>`;
  else banner = `<div class="card lose"><h2>${numeric ? `差了 ${Number(r.err)}` : "可惜沒中"}</h2>
      <p>${numeric ? "有人比你更接近" : `這題有 ${r.win_count} 人答對`}</p></div>`;
  const rows = q.parts.map((p, i) => {
    const mine = st.my ? st.my.picks[i] : null, right = st.my && partRight(p, mine, r.answers[i]);
    return `<li><span>${esc(p.label)}</span><b class="answer">${esc(pickText(p, r.answers[i]))}</b>${
      st.my ? `<small class="${right ? "right" : "wrong"}">你${p.kind === "number" ? "猜" : "選"}：${esc(pickText(p, mine))}</small>` : ""}</li>`;
  }).join("");
  return `${titleHtml(q)}${banner}${boardHtml()}<ul class="summary reveal">${rows}</ul><p class="muted center">等下一題出現⋯</p>`;
}

const MEDALS = ["🥇", "🥈", "🥉"];

// 目前累計排行：自己第幾名＋前三名
function boardHtml() {
  const b = st.board;
  if (!b || !b.top?.length) return "";
  const myRank = b.rank === null || b.rank === undefined ? null : Number(b.rank);
  const top = b.top.map((r, i) => `<li class="${myRank === i + 1 ? "me" : ""}"><i>${MEDALS[i]}</i><span>${esc(r.name)}${
    myRank === i + 1 ? "（你）" : ""}</span><em>答對 ${Number(r.correct)} 題</em></li>`).join("");
  const mine = myRank ? `<p class="mine">你目前第 <b>${myRank}</b> 名<span>答對 ${Number(b.correct)} 題・共 ${Number(b.players)} 人</span></p>` : "";
  return `<section class="board"><h2>目前總排行</h2>${mine}<ol>${top}</ol></section>`;
}

function finalView() {
  const f = st.final;
  return `<div class="p-center">
    <p class="big-emoji" aria-hidden="true">🏁</p>
    <h1>全部結束！</h1>
    ${f ? `<div class="card win"><h2>第 ${f.rank} 名</h2><p>答對 ${f.correct}／${st.question_count} 題・共 ${f.players} 人</p></div>` : ""}
    <p class="lead">${f && Number(f.rank) === 1 ? "你就是真正的重度笑ㄟ！" : "謝謝你一起玩，請看大螢幕的總排行。"}</p>
  </div>`;
}

// ── 互動 ────────────────────────────────────────────────────
app.addEventListener("click", (e) => {
  if (e.target.closest("#retry")) return void refresh();
  if (e.target.closest("#rename")) { renaming = true; return render(); }
  if (e.target.closest("#cancel-rename")) { renaming = false; return render(); }
  const b = e.target.closest(".opt");
  if (!b || viewName() !== "question") return;
  const pi = +b.dataset.part, oi = +b.dataset.opt, part = st.question.parts[pi], d = draft();
  if (part.kind === "multi") {
    if (d[pi].includes(oi)) d[pi] = d[pi].filter((x) => x !== oi);
    else if (!part.pick || d[pi].length < part.pick) d[pi] = [...d[pi], oi];
    else return flash(b);
  } else {
    d[pi] = oi;
  }
  syncQuestionUi();
});

function flash(el) {
  el.classList.remove("shake"); void el.offsetWidth; el.classList.add("shake");
}

app.addEventListener("input", (e) => {
  const input = e.target.closest(".num input");
  if (!input || viewName() !== "question") return;
  input.value = input.value.replace(/[^0-9]/g, "").replace(/^0+(?=\d)/, "");
  draft()[+input.dataset.part] = input.value === "" ? null : Number(input.value);
  syncQuestionUi();
});

app.addEventListener("submit", async (e) => {
  if (e.target.id !== "join") return;
  e.preventDefault();
  const name = $("#name").value.trim(), err = $("#join-error"), btn = e.target.querySelector("[type=submit]");
  if (!name) return;
  btn.disabled = true; err.hidden = true;
  try {
    if (renaming) player = await rpc("dmv_rename", { p_player: player.id, p_name: name });
    else player = await rpc("dmv_join", { p_code: code, p_name: name });
    store.set(PLAYER_KEY, player);
    store.set("dmv:lastname", player.name);
    renaming = false;
    await refresh();
  } catch (ex) {
    err.textContent = ex.message; err.hidden = false; btn.disabled = false;
  }
});

sendBtn.addEventListener("click", async () => {
  if (sending || viewName() !== "question") return;
  const q = st.question, picks = draft();
  if (!q.parts.every((p, i) => partDone(p, picks[i]))) return;
  sending = true; syncQuestionUi();
  try {
    st.my = await rpc("dmv_submit", { p_player: player.id, p_qindex: q.idx, p_picks: picks });
    sending = false;
    render();
  } catch (ex) {
    sending = false;
    dockHint.textContent = ex.message;
    await refresh();                 // 多半是剛好截止，或已經送過
    if (viewName() === "question") { syncQuestionUi(); dockHint.textContent = ex.message; }
  }
});

// ── 開機 ────────────────────────────────────────────────────
watcher = watchSession({
  onRev: () => refresh(),
  onConn: ({ online }) => { if (st) $("#conn").hidden = online; },
});
refresh().then(() => watcher.start());
