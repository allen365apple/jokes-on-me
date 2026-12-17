// 最後更新：2026-12-17 22:40（台北）
// 誰幫忙的：OpenBot／Claude
// 修改摘要：Q13 加測「答對最多格的人贏」的手機與大螢幕畫面
//
// 用法：先 npm start，再 node tools/browser-check.mjs [截圖資料夾]
// 只會動排練場 DMTEST，跑完會重置。需要主機上有 Chromium。
import assert from "node:assert/strict";
import { mkdirSync, existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { rpc, hostKey } from "./rpc.mjs";

const BASE = process.env.DM_VOTE_BASE || "http://127.0.0.1:8770";
const CODE = "DMTEST", KEY = hostKey(CODE);
const out = process.argv[2] || "/tmp/dm-vote-shots";
mkdirSync(out, { recursive: true });

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const cache = join(homedir(), ".cache/ms-playwright");
  for (const dir of existsSync(cache) ? readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse() : []) {
    for (const sub of readdirSync(join(cache, dir))) {
      const exe = join(cache, dir, sub, "chrome");
      if (existsSync(exe)) return exe;
    }
  }
  return "/usr/bin/google-chrome";
}

const host = (fn, extra = {}) => rpc(fn, { p_code: CODE, p_secret: KEY, ...extra });
await host("dmv_host_reset", { p_keep_players: false });

const browser = await chromium.launch({ executablePath: findChrome(), args: ["--no-sandbox"] });
const errors = [];
const watch = (page, who) => {
  page.on("pageerror", (e) => errors.push(`${who}: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|ERR_/.test(m.text())) errors.push(`${who}: ${m.text()}`); });
};

const screenCtx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
// 名次小視窗現在預設關閉；測試要檢查名單內容，所以先打開
await screenCtx.addInitScript(() => localStorage.setItem("dmv:screen:prefs", JSON.stringify({ v: 7, showPanel: true })));
const screen = await screenCtx.newPage();
watch(screen, "大螢幕");
await screen.goto(`${BASE}/screen.html?code=${CODE}&key=${KEY}`);
await screen.waitForSelector("#lobby:not([hidden])");
assert.ok(!screen.url().includes("key="), "密碼不該留在網址列");
const shot = async (page, name) => { await page.waitForTimeout(700); await page.screenshot({ path: join(out, `${name}.png`) }); };  // 等轉場動畫結束

async function phone(name) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  watch(page, name);
  await page.goto(`${BASE}/?code=${CODE}`);
  await page.waitForSelector("#name");
  return page;
}
const A = await phone("手機A"), B = await phone("手機B"), C = await phone("手機C");
await shot(A, "p01-join");
const join_ = async (page, name) => { await page.fill("#name", name); await page.click("#join button[type=submit]"); await page.waitForSelector("#rename"); };
await join_(A, "阿明"); await join_(B, "小美"); await join_(C, "超級無敵長的名字喔");
await shot(A, "p02-lobby");
await screen.waitForFunction(() => document.querySelector("#player-count").textContent === "3");
await screen.waitForFunction(() => /已載入/.test(document.querySelector("#hud-text").textContent), null, { timeout: 30000 });
await shot(screen, "s01-lobby");
console.log("✓ 進場：大螢幕顯示 3 人，投影片全部載入");

const view = (page) => page.evaluate(() => document.body.dataset.view);
const waitView = (page, v) => page.waitForFunction((x) => document.body.dataset.view === x, v, { timeout: 15000 });
const step = async (keyName = " ") => { await screen.waitForTimeout(600); await screen.keyboard.press(keyName); };
const pick = (page, part, opt) => page.click(`.opt[data-part="${part}"][data-opt="${opt}"]`);
const send = async (page) => { await page.click("#send"); await waitView(page, "sent"); };
const status = () => screen.evaluate(() => document.querySelector("#hud-text").textContent);

// ── Q1 猜人（左右兩格）──
await step();
for (const p of [A, B, C]) await waitView(p, "question");
assert.equal(await A.isDisabled("#send"), true, "沒選完不能送出");
await pick(A, 0, 0); assert.equal(await A.isDisabled("#send"), true);
await pick(A, 1, 2);
await shot(A, "p03-q1-picked");
await send(A); await shot(A, "p04-q1-sent");
await pick(B, 0, 1); await pick(B, 1, 2); await send(B);
await screen.waitForFunction(() => /已作答\s*2/.test(document.querySelector("#badge").textContent));
await shot(screen, "s02-q1-open");
// 手機重新整理後要記得自己已經送出
await A.reload(); await waitView(A, "sent");
await step();
for (const p of [A, B, C]) await waitView(p, "reveal");
await screen.waitForSelector("#panel:not([hidden])");
await shot(screen, "s03-q1-reveal"); await shot(A, "p05-q1-win"); await shot(B, "p06-q1-lose"); await shot(C, "p07-q1-none");
assert.match(await screen.textContent("#panel"), /答對\s*1\s*人/);
assert.match(await screen.textContent("#panel"), /阿明/);
assert.match(await A.textContent(".board"), /你目前第\s*1\s*名/);
assert.match(await B.textContent(".board"), /你目前第\s*2\s*名/);
assert.equal(await B.locator(".board ol li").count(), 3);
assert.match(await B.textContent(".board ol li:first-child"), /阿明/);
console.log("✓ Q1 猜人：作答、人數、公布、答對名單、手機累計排行");

// 連按兩下空白鍵（沒等）只會前進一步
await screen.waitForTimeout(600);
await screen.keyboard.press(" "); await screen.keyboard.press(" ");
await screen.waitForTimeout(1200);
assert.match(await status(), /Q2／15 作答中/, "連按不可以跳過題目");
console.log("✓ 連按空白鍵不會跳題");

// ── Q2 選擇題 ──
for (const p of [A, B, C]) await waitView(p, "question");
await pick(A, 0, 1); await shot(A, "p08-q2-choice"); await send(A);
await pick(B, 0, 1); await send(B); await pick(C, 0, 0); await send(C);
await step(); await screen.waitForSelector("#panel:not([hidden])");
await shot(screen, "s04-q2-reveal");
assert.match(await screen.textContent("#panel"), /答對\s*2\s*人/);

// 上一步回到作答中、再往前，作答都還在
await step("ArrowLeft"); await screen.waitForTimeout(900);
assert.match(await status(), /Q2／15 作答中/);
await waitView(A, "sent");
await step(); await screen.waitForSelector("#panel:not([hidden])");
assert.match(await screen.textContent("#panel"), /答對\s*2\s*人/);
console.log("✓ Q2 選擇題；上一步不會弄丟作答");

const jump = async (qi) => { await host("dmv_host_goto", { p_phase: "open", p_qindex: qi }); for (const p of [A, B, C]) await p.waitForFunction((n) => document.body.dataset.view === "question" && document.querySelector(".qno")?.textContent === `Q${n}`, qi + 1, { timeout: 15000 }); };

// ── Q4 兩格長選項 ──
await jump(3);
await pick(A, 0, 2); await pick(A, 1, 0); await shot(A, "p09-q4-two-parts"); await send(A);

// ── Q12 多選 3 個 ──
await jump(11);
await pick(A, 0, 2); await pick(A, 0, 3);
assert.equal(await A.isDisabled("#send"), true, "多選沒選滿不能送");
await pick(A, 0, 7); await pick(A, 0, 0);          // 第四個選不上去
assert.equal(await A.locator('.opt[aria-pressed="true"]').count(), 3);
await shot(A, "p10-q12-multi"); await send(A);
await pick(B, 0, 0); await pick(B, 0, 1); await pick(B, 0, 2); await send(B);
await step(); await screen.waitForSelector("#panel:not([hidden])"); await shot(screen, "s05-q12-reveal"); await waitView(B, "reveal"); await shot(B, "p11-q12-lose");

// ── Q13 三格各選一位 ──
await jump(12);
await pick(A, 0, 1); await pick(A, 1, 3); await pick(A, 2, 0); await shot(A, "p12-q13-three"); await send(A);   // 答對 2 格
await pick(B, 0, 1); await pick(B, 1, 0); await pick(B, 2, 0); await send(B);                                      // 答對 1 格
await step(); await screen.waitForSelector("#winner:not([hidden])");
assert.match(await screen.textContent("#winner"), /答對 2／3 格/, "沒人全對時，第一名是答對最多格的人");
await shot(screen, "s05b-q13-partial");
await waitView(A, "reveal"); assert.match(await A.textContent(".card.win"), /答對最多.*2／3/s); await shot(A, "p12b-q13-most");
await waitView(B, "reveal"); assert.match(await B.textContent(".card.lose"), /答對 1／3 格/); await shot(B, "p12c-q13-one");

// ── Q14 猜金額 ──
await jump(13);
await A.fill('.num input[data-part="0"]', "300");
assert.equal(await A.isDisabled("#send"), true);
await A.fill('.num input[data-part="1"]', "1000"); await shot(A, "p13-q14-number"); await send(A);
await B.fill('.num input[data-part="0"]', "250"); await B.fill('.num input[data-part="1"]', "999"); await send(B);
await C.fill('.num input[data-part="0"]', "abc12"); assert.equal(await C.inputValue('.num input[data-part="0"]'), "12");
await C.fill('.num input[data-part="0"]', "2000"); await C.fill('.num input[data-part="1"]', "5"); await send(C);
await step(); await screen.waitForSelector("#panel:not([hidden])"); await shot(screen, "s06-q14-reveal");
await waitView(A, "reveal"); await shot(A, "p14-q14-win"); await waitView(C, "reveal"); await shot(C, "p15-q14-lose");
assert.match(await screen.textContent("#panel ol li:first-child"), /阿明/);

// ── Q15 百分比（上限 100）──
await step(); for (const p of [A, B, C]) await waitView(p, "question");
await A.fill(".num input", "150"); assert.equal(await A.isDisabled("#send"), true, "超過 100% 不能送");
await A.fill(".num input", "97"); await shot(A, "p16-q15-percent"); await send(A);
await step(); await screen.waitForSelector("#panel:not([hidden])"); await shot(screen, "s07-q15-reveal");
console.log("✓ 多格、多選、三格、金額、百分比題型");

// ── 遲到的人中途加入 ──
const D = await phone("手機D");
await D.fill("#name", "遲到王"); await D.click("#join button[type=submit]"); await waitView(D, "reveal");

// ── 總排行 ──
await step(); for (const p of [A, B]) await waitView(p, "final");
await screen.waitForSelector("#final .row"); await shot(screen, "s08-final"); await shot(A, "p17-final");
assert.match(await screen.textContent("#final .row:first-child"), /阿明/);
await step(); await screen.waitForTimeout(800);
assert.match(await status(), /總排行/, "最後一頁再按空白鍵不會跑掉");
console.log("✓ 總排行");

// ── 控制台 ──
await screen.keyboard.press("c"); await screen.waitForSelector("#console:not([hidden])");
await screen.waitForFunction(() => document.querySelectorAll("#c-players li").length >= 4);
await shot(screen, "s09-console");
await screen.keyboard.press(" "); await screen.waitForTimeout(500);       // 開著控制台時空白鍵不動場控
assert.match(await status(), /總排行/);
await screen.keyboard.press("Escape");
await screen.keyboard.press("ArrowDown"); await screen.keyboard.press("ArrowDown");
assert.equal(await screen.evaluate(() => getComputedStyle(document.querySelector("#stage")).getPropertyValue("--offset").trim()), "2");
await screen.keyboard.press("Home");
console.log("✓ 控制台與上下位置調整");

// ── 重置後手機回到輸入名字 ──
await host("dmv_host_reset", { p_keep_players: false });
await waitView(A, "join");
await screen.waitForSelector("#lobby:not([hidden])");
console.log("✓ 重置後手機回到進場畫面");

await browser.close();
if (errors.length) { console.error("瀏覽器錯誤：\n" + errors.join("\n")); process.exit(1); }
console.log(`全部通過，截圖在 ${out}`);
