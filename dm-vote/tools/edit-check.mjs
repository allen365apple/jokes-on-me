// 最後更新：2026-12-17 03:46（台北）
// 誰幫忙的：OpenBot／Claude
// 修改摘要：加上投影片點了在頁面裡看大圖、放大可拖曳、關閉回原處的檢查
//
// 用法：先 npm start，再 node tools/edit-check.mjs [截圖資料夾]
// 會寫入正式的 dmv_suggestions（用四位成員的名字），跑完用網站自己的「清空＝撤回」把這些筆數刪掉。
// 開始前如果這四個名字已經有人寫過建議，就不跑（避免蓋掉真的建議）。不會碰 dmv_questions 與任何場次。
import assert from "node:assert/strict";
import { mkdirSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { rpc } from "./rpc.mjs";

const BASE = process.env.DM_VOTE_BASE || "http://127.0.0.1:8770";
const TOKEN = JSON.parse(readFileSync(new URL("../keys.private.json", import.meta.url), "utf8")).EDIT_TOKEN;
const out = process.argv[2] || "/tmp/dm-edit-shots";
mkdirSync(out, { recursive: true });
const RUNS = [
  { label: "mobile", viewport: { width: 390, height: 844 }, dpr: 2, mobile: true, a: "巧達", b: "兔子" },
  { label: "desktop", viewport: { width: 1440, height: 900 }, dpr: 1, mobile: false, a: "竹節蟲", b: "又又" },
];
const TEST_NAMES = RUNS.flatMap((r) => [r.a, r.b]);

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

// ── 開始前：確認測試用的名字沒有真的建議 ──
const before = await rpc("dmv_edit_summary", { p_token: TOKEN });
const taken = before.suggestions.filter((s) => TEST_NAMES.includes(s.author));
if (taken.length) { console.error(`這些名字已經有建議，不跑測試：${[...new Set(taken.map((s) => s.author))].join("、")}`); process.exit(2); }
const beforeCount = before.suggestions.length;

const browser = await chromium.launch({ executablePath: findChrome(), args: ["--no-sandbox"] });
const errors = [];
const results = [];
const ok = (msg) => { results.push(msg); console.log("✓", msg); };

async function noOverflow(page, where) {
  const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth }));
  assert.ok(sw <= iw + 1, `${where} 有橫向捲動（${sw} > ${iw}）`);
}

async function run(cfg) {
  const ctx = await browser.newContext({ viewport: cfg.viewport, deviceScaleFactor: cfg.dpr, isMobile: cfg.mobile, hasTouch: cfg.mobile, locale: "zh-TW" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`${cfg.label}: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|ERR_/.test(m.text())) errors.push(`${cfg.label}: ${m.text()}`); });
  const shot = (name, full = false) => page.screenshot({ path: join(out, `${cfg.label}-${name}.png`), fullPage: full });
  const L = (s) => `${cfg.label}：${s}`;

  // 沒帶代碼、帶錯代碼 → 擋下，看不到題目
  for (const q of ["", "?t=wrong-token-123456"]) {
    await page.goto(`${BASE}/edit.html${q}`);
    await page.getByText("請用團隊給的專屬連結開啟").waitFor();
    assert.ok(!(await page.content()).includes("春雨喜劇力"), "被擋時不能出現題目");
  }
  await shot("0-blocked");
  ok(L("沒帶或帶錯代碼都顯示「請用團隊給的專屬連結開啟」，看不到題目"));

  // 選名字頁
  await page.goto(`${BASE}/edit.html?t=${TOKEN}`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.locator(".e-name").first().waitFor();
  const names = await page.locator(".e-name").allTextContents();
  assert.deepEqual(names.map((s) => s.trim()), ["傑哥", "柏文", "大弋", "竹節蟲", "芭樂", "兔子", "巧達", "又又"]);
  assert.equal(await page.getByText("林靖").count(), 0);
  assert.equal(await page.getByText("其他").count(), 0);
  assert.ok(await page.locator('a[href="#summary"]').isVisible(), "進入頁要有總表連結");
  await noOverflow(page, "選名字頁");
  await shot("1-names");
  ok(L("選名字頁只有八位成員，沒有林靖與「其他」，有總表連結"));

  // A 進來寫建議
  await page.click(`.e-name[data-name="${cfg.a}"]`);
  await page.waitForURL(/#edit$/);
  await page.locator("#q1 input[data-k]").first().waitFor();
  // 要填哪幾格從畫面讀（不把選項編號寫死在會上傳的檔案）
  const kAt = (sel, n) => page.locator(sel).nth(n).getAttribute("data-k");
  const K2 = await kAt("#q1 input[data-k]", 0), K3 = await kAt("#q2 input[data-k]", 2);
  const K4 = await page.locator("#q3 .e-group").nth(1).locator("input[data-k]").nth(1).getAttribute("data-k");
  const K12 = await kAt("#q11 input[data-k]", 0), K13 = await kAt("#q12 input[data-k]", 4);
  const qCount = await page.locator(".e-q").count();
  assert.equal(qCount, 11, "要有 11 題");
  const navText = await page.locator(".e-nav").textContent();
  for (const n of [1, 6, 14, 15]) assert.ok(!new RegExp(`Q${n}(?!\\d)`).test(navText), `不該有 Q${n}`);
  // 正確答案標亮且不能填
  assert.equal(await page.locator("#q1 .e-right li").count(), 1);
  assert.equal(await page.locator("#q1 .e-w").count(), 3, "Q2 有 3 個錯誤選項可寫");
  assert.equal(await page.locator("#q3 .e-group").count(), 2, "Q4 兩格各自列");
  assert.equal(await page.locator("#q12 .e-group").count(), 1, "Q13 三格合成一組");
  assert.equal(await page.locator("#q12 .e-right li").count(), 3);
  assert.equal(await page.locator("#q12 .e-w").count(), 5);
  assert.ok((await page.locator("#q11 h3").textContent()).includes("沒叫過"), "Q12 有發明說明");
  assert.equal(await page.locator("#q11 .e-right, #q11 .e-called, #q11 .e-note").count(), 0, "Q12 不再列叫過的暱稱與正確答案");
  assert.equal(await page.locator("#q11 input[data-k]").count(), 5, "Q12 有 5 格可發明");
  assert.ok((await page.locator("#q9 .e-note").textContent()).includes("暖心的話"), "Q10 要有說明");
  assert.ok((await page.locator("#q10 .e-note").textContent()).startsWith("脈絡"), "Q11 要有脈絡");
  assert.ok(await page.locator("#q9 .e-slide + .e-note").count() === 1, "說明要在投影片下面");
  // 每題都有題目投影片，而且真的載得出來
  assert.equal(await page.locator(".e-q .e-slide img").count(), 11);
  await page.evaluate(async () => { for (const img of document.querySelectorAll(".e-slide img")) { img.loading = "eager"; await img.decode().catch(() => {}); } });
  assert.equal(await page.evaluate(() => [...document.querySelectorAll(".e-slide img")].filter((i) => !i.naturalWidth).length), 0, "投影片都要載入");
  // 點投影片 → 頁面裡看大圖；點一下放大（可以左右拖曳）；關閉後還在原本的填寫頁
  await page.click("#q9 .e-slide");
  await page.locator("#lightbox").waitFor({ state: "visible" });
  assert.ok((await page.locator("#lightbox img").getAttribute("src")).includes("slides/"));
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(out, `${cfg.label}-8-lightbox.png`) });
  await page.click("#lightbox img");
  await page.waitForTimeout(200);
  assert.ok(await page.evaluate(() => { const s = document.querySelector(".lb-scroll"); return s.scrollWidth > s.clientWidth * 1.5; }), "放大後要比螢幕寬、可以拖曳");
  await page.screenshot({ path: join(out, `${cfg.label}-9-lightbox-zoom.png`) });
  await page.click(".lb-x");
  await page.locator("#lightbox").waitFor({ state: "hidden" });
  assert.match(page.url(), /#edit$/, "關掉大圖要回到填寫頁");
  // 手機返回鍵也能關
  await page.click("#q10 .e-slide");
  await page.locator("#lightbox").waitFor({ state: "visible" });
  await page.goBack();
  await page.locator("#lightbox").waitFor({ state: "hidden" });
  assert.match(page.url(), /#edit$/, "返回鍵只關大圖，不離開填寫頁");
  ok(L("投影片點了在頁面裡看大圖，點一下放大可拖曳，✕ 或返回鍵關閉後還在原處"));
  await noOverflow(page, "填寫頁");
  await shot("2-edit-top");

  const A1 = { [K2]: `${cfg.a}：我們太會脫稿`, [K4]: `${cfg.a}：晚上我開罵`, [K13]: `${cfg.a}：路過的阿伯`, [K12]: `${cfg.a}：大章魚前輩` };
  for (const [k, v] of Object.entries(A1)) await page.fill(`input[data-k="${k}"]`, v);
  // 打字中重新整理 → 草稿還在
  await page.reload();
  await page.locator(`input[data-k="${K2}"]`).waitFor();
  assert.equal(await page.inputValue(`input[data-k="${K4}"]`), A1[K4], "草稿要自動存");
  assert.ok(await page.getByText("還沒送出的草稿").isVisible());
  ok(L("打字後重新整理，草稿自動帶回"));
  await page.locator("#q3").scrollIntoViewIfNeeded();
  await page.evaluate(() => document.querySelector("#q3").scrollIntoView({ block: "start" }));
  await page.waitForTimeout(300);
  await shot("3-edit-q4");
  await page.evaluate(() => document.querySelector("#q12").scrollIntoView({ block: "start" }));
  await page.waitForTimeout(300);
  await shot("4-edit-q13");
  await page.evaluate(() => document.querySelector("#q11").scrollIntoView({ block: "start" }));
  await page.waitForTimeout(300);
  await shot("4b-edit-q12");
  await page.evaluate(() => document.querySelector("#q9").scrollIntoView({ block: "start" }));
  await page.waitForTimeout(300);
  await shot("4c-edit-q10");
  assert.match(await page.locator("#send").textContent(), /4 處更動/);

  await page.click("#send");
  await page.waitForURL(/#summary$/);
  await page.locator(".s-list").first().waitFor();
  for (const v of Object.values(A1)) assert.ok(await page.getByText(v).isVisible(), `總表要有：${v}`);
  ok(L(`${cfg.a} 改 4 個、跳過其他題 → 送出 → 自動跳到總表`));

  // 換 B
  await page.click("#switch");
  await page.click(`.e-name[data-name="${cfg.b}"]`);
  await page.locator(`input[data-k="${K2}"]`).waitFor();
  assert.equal(await page.inputValue(`input[data-k="${K2}"]`), "", "B 不該看到 A 的內容");
  const B1 = { [K2]: `${cfg.b}：因為我們太老`, [K3]: `${cfg.b}：交換襪子一週` };
  for (const [k, v] of Object.entries(B1)) await page.fill(`input[data-k="${k}"]`, v);
  await page.click("#send");
  await page.waitForURL(/#summary$/);
  await page.getByText(B1[K3]).waitFor();
  const q2row = page.locator("#q1 .s-w").first();
  assert.equal(await q2row.locator(".s-list li").count(), 2, "Q2 第一個錯誤選項要有兩人的建議");
  assert.ok((await q2row.textContent()).includes(cfg.a) && (await q2row.textContent()).includes(cfg.b));
  assert.ok(await page.getByText("還沒有人建議").first().isVisible());
  await noOverflow(page, "總表");
  await page.evaluate(() => scrollTo(0, 0));
  await shot("5-summary-top");
  await page.evaluate(() => document.querySelector("#q1").scrollIntoView({ block: "start" }));
  await page.waitForTimeout(200);
  await shot("6-summary-q2");
  // 依人篩選
  await page.selectOption("#person", cfg.b);
  assert.equal(await page.locator(".s-list li").count(), 2);
  await page.selectOption("#person", "");
  await page.click("#only");
  assert.equal(await page.getByText("還沒有人建議").count(), 0, "只看有建議的");
  await page.click("#only");
  ok(L(`換 ${cfg.b} 送出 → 總表兩人都在，可依人篩選`));

  // A 回來：看到自己之前寫的，改一個、清空一個
  await page.click("#switch");
  await page.click(`.e-name[data-name="${cfg.a}"]`);
  await page.locator(`input[data-k="${K2}"]`).waitFor();
  for (const [k, v] of Object.entries(A1)) assert.equal(await page.inputValue(`input[data-k="${k}"]`), v, `${cfg.a} 回來要看到 ${k}`);
  assert.ok(await page.getByText("你之前送過 4 個建議").isVisible());
  await page.fill(`input[data-k="${K2}"]`, `${cfg.a}：改過的版本`);
  await page.fill(`input[data-k="${K12}"]`, "");
  await page.click("#send");
  await page.waitForURL(/#summary$/);
  await page.getByText(`${cfg.a}：改過的版本`).waitFor();
  assert.equal(await page.getByText(A1[K12]).count(), 0, "清空＝撤回");
  assert.equal(await page.getByText(A1[K2]).count(), 0, "舊版本被覆蓋");
  const mine = await rpc("dmv_edit_mine", { p_token: TOKEN, p_author: cfg.a });
  assert.equal(mine.length, 3);
  ok(L(`${cfg.a} 回來看到之前寫的 4 個，改 1 個、清空 1 個後送出，總表跟著更新`));

  // 下次開啟會記住名字
  await page.goto(`${BASE}/edit.html?t=${TOKEN}`);
  await page.locator(".e-continue").waitFor();
  assert.ok((await page.locator(".e-continue").textContent()).includes(cfg.a));
  await shot("7-names-remembered");
  ok(L("再開一次會記住這台裝置上次選的名字"));
  await ctx.close();
}

// ── 清掉測試寫入的建議（只動測試用的四個名字，開始前已確認它們原本是空的）──
async function cleanup() {
  for (const name of TEST_NAMES) {
    const mine = await rpc("dmv_edit_mine", { p_token: TOKEN, p_author: name });
    if (mine.length) await rpc("dmv_edit_submit", { p_token: TOKEN, p_author: name, p_items: mine.map((m) => ({ q: m.q, part: m.part, opt: m.opt, body: "" })) });
  }
}

try {
  for (const cfg of RUNS) { await run(cfg); await cleanup(); }
} finally {
  await cleanup();
  const after = await rpc("dmv_edit_summary", { p_token: TOKEN });
  console.log(`清理完成：建議總數 ${beforeCount} → ${after.suggestions.length}`);
  await browser.close();
}
assert.deepEqual(errors, [], `頁面錯誤：\n${errors.join("\n")}`);
console.log(`\n全部通過（${results.length} 項），截圖在 ${out}`);
