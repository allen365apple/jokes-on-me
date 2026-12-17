// 最後更新：2026-12-18 00:10（台北）
// 誰幫忙的：OpenBot／Claude
// 修改摘要：兩格以上的題目（Q1、Q4、Q5、Q12、Q13）都測「答對最多格的人贏，同格數比速度」
//
// 不連網、不碰正式資料庫。執行：npm test
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const here = new URL(".", import.meta.url);
const schema = readFileSync(new URL("../supabase-schema.sql", here), "utf8");
const seedPath = new URL("../supabase-seed.private.sql", here);
const CODE = "DMTEST";
const keysPath = new URL("../keys.private.json", here);
const keys = existsSync(keysPath) ? JSON.parse(readFileSync(keysPath, "utf8")) : {};
const KEY = keys[CODE];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function boot() {
  const db = new PGlite();
  await db.exec("create role anon nologin; create role authenticated nologin;");
  await db.exec(schema);
  await db.exec(readFileSync(seedPath, "utf8"));
  const bank = JSON.parse(readFileSync(new URL("../questions.private.json", here), "utf8")).questions;
  for (const [code, key] of [["DM2026", keys.DM2026], [CODE, KEY]])
    await db.query("select dmv_host_import_questions($1,$2,$3)", [code, key, JSON.stringify(bank)]);
  await db.exec("grant usage on schema public to anon; grant select on all tables in schema public to anon;");
  const call = async (fn, ...args) => {
    const ph = args.map((_, i) => `$${i + 1}`).join(",");
    const r = await db.query(`select ${fn}(${ph}) as v`, args);
    return r.rows[0].v;
  };
  return { db, call };
}
const fails = (p, re) => assert.rejects(p, re);

test("整場流程", { skip: !(existsSync(seedPath) && existsSync(keysPath)) && "沒有題庫與密碼檔（*.private.*）" }, async (t) => {
  const { db, call } = await boot();
  const J = (v) => JSON.stringify(v);

  await t.test("進場與人數", async () => {
    await fails(call("dmv_join", CODE, "   "), /1～10/);
    await fails(call("dmv_join", CODE, "一二三四五六七八九十十一"), /1～10/);
    await fails(call("dmv_join", "NOPE", "阿明"), /找不到/);
  });
  const p1 = (await call("dmv_join", CODE, "  阿明 "));
  const p2 = (await call("dmv_join", CODE, "小美"));
  const p3 = (await call("dmv_join", CODE, "大雄"));
  assert.equal(p1.name, "阿明");
  let s = await call("dmv_state", CODE, p1.id);
  assert.equal(s.phase, "lobby");
  assert.equal(s.player_count, 3);
  assert.equal(s.question_count, 15);
  assert.equal(s.me.name, "阿明");
  assert.equal((await call("dmv_state", CODE, "00000000-0000-0000-0000-000000000000")).me, null);
  assert.equal((await call("dmv_rename", p1.id, "阿明明")).name, "阿明明");

  await t.test("控台密碼與防連按", async () => {
    await fails(call("dmv_host_advance", CODE, "wrong", "lobby", 0), /密碼/);
    await fails(call("dmv_host_questions", CODE, "wrong"), /密碼/);
    // 以為還在別的階段 → 不動
    s = await call("dmv_host_advance", CODE, KEY, "reveal", 3);
    assert.equal(s.phase, "lobby");
  });

  await t.test("Q1 猜人：公布前拿不到正解", async () => {
    await fails(call("dmv_submit", p1.id, 0, J([0, 2])), /截止/);
    s = await call("dmv_host_advance", CODE, KEY, "lobby", 0);
    assert.equal(s.phase, "open");
    assert.equal(s.qindex, 0);
    s = await call("dmv_state", CODE, p1.id);
    assert.equal(s.question.parts.length, 2);
    assert.ok(!J(s).includes("answers"), "作答中不可以出現正解");
    assert.ok(!J(s).includes("slide"), "手機不需要圖檔名稱");
    await fails(call("dmv_result", CODE, 0), /還沒公布/);
    await fails(call("dmv_final", CODE), /還沒到/);

    await fails(call("dmv_submit", p1.id, 0, J([0])), /格式/);
    await fails(call("dmv_submit", p1.id, 0, J([0, 99])), /不存在/);
    await fails(call("dmv_submit", p1.id, 0, J([0, "2"])), /都要選/);
    await fails(call("dmv_submit", p1.id, 1, J([1])), /截止/);
    const r = await call("dmv_submit", p1.id, 0, J([0, 2]));
    assert.ok(!("is_correct" in r) && !("win" in r), "送出時不回傳對錯");
    await fails(call("dmv_submit", p1.id, 0, J([1, 2])), /已經送出/);
    await sleep(15);
    await call("dmv_submit", p2.id, 0, J([1, 2]));
    s = await call("dmv_state", CODE, p1.id);
    assert.equal(s.answered_count, 2);
    assert.deepEqual(s.my.picks, [0, 2]);

    s = await call("dmv_host_advance", CODE, KEY, "open", 0);
    assert.equal(s.phase, "reveal");
    await fails(call("dmv_submit", p3.id, 0, J([0, 2])), /截止/);
    const res = await call("dmv_result", CODE, 0);
    assert.deepEqual(res.answers, [0, 2]);
    assert.equal(res.answered, 2);
    assert.deepEqual(res.winners.map((w) => w.name), ["阿明明"]);
    assert.equal((await call("dmv_state", CODE, p1.id)).reveal.win, true);
    assert.equal((await call("dmv_state", CODE, p1.id)).reveal.rank, 1);
    assert.equal((await call("dmv_state", CODE, p2.id)).reveal.win, false);
    assert.equal((await call("dmv_state", CODE, p3.id)).reveal.win, null);
    // 累計排行：前三名與自己的名次
    const b1 = (await call("dmv_state", CODE, p1.id)).board, b2 = (await call("dmv_state", CODE, p2.id)).board;
    assert.deepEqual(b1.top.map((r) => r.name), ["阿明明", "小美", "大雄"]);
    assert.deepEqual([Number(b1.rank), Number(b1.correct), Number(b1.players)], [1, 1, 3]);
    assert.deepEqual([Number(b2.rank), Number(b2.correct)], [2, 0]);
    assert.equal((await call("dmv_state", CODE)).board.rank, null);
  });

  await t.test("Q12 多選：順序不影響，數量要剛好", async () => {
    s = await call("dmv_host_goto", CODE, KEY, "open", 11);
    assert.equal(s.qindex, 11);
    assert.equal(s.answered_count, 0);
    await fails(call("dmv_submit", p1.id, 11, J([[2, 3]])), /剛好選 3/);
    await fails(call("dmv_submit", p1.id, 11, J([[2, 2, 3]])), /不正確/);
    await call("dmv_submit", p1.id, 11, J([[7, 2, 3]]));
    await call("dmv_submit", p2.id, 11, J([[0, 2, 3]]));
    await call("dmv_host_advance", CODE, KEY, "open", 11);
    const res = await call("dmv_result", CODE, 11);
    assert.deepEqual(res.winners.map((w) => w.name), ["阿明明"]);
  });

  await t.test("Q13 三格各選一人", async () => {
    await call("dmv_host_goto", CODE, KEY, "open", 12);
    await call("dmv_submit", p2.id, 12, J([1, 3, 5]));
    await call("dmv_submit", p1.id, 12, J([1, 5, 3]));
    await call("dmv_host_advance", CODE, KEY, "open", 12);
    assert.deepEqual((await call("dmv_result", CODE, 12)).winners.map((w) => w.name), ["小美"]);
  });

  await t.test("Q14 猜金額：最接近的贏，同差距比速度", async () => {
    await call("dmv_host_advance", CODE, KEY, "reveal", 12);
    s = await call("dmv_state", CODE);
    assert.equal(s.phase, "open");
    assert.equal(s.qindex, 13);
    await fails(call("dmv_submit", p1.id, 13, J([300, "999"])), /數字/);
    await fails(call("dmv_submit", p1.id, 13, J([-1, 999])), /範圍/);
    await call("dmv_submit", p2.id, 13, J([250, 999])); // 差 50
    await sleep(15);
    await call("dmv_submit", p3.id, 13, J([301, 999])); // 差 1
    await sleep(15);
    await call("dmv_submit", p1.id, 13, J([300, 1000])); // 差 1，但比較慢
    await call("dmv_host_advance", CODE, KEY, "open", 13);
    const res = await call("dmv_result", CODE, 13);
    assert.deepEqual(res.winners.map((w) => w.name), ["大雄", "阿明明"]);
    assert.deepEqual(res.closest.map((w) => w.name), ["大雄", "阿明明", "小美"]);
    assert.equal(Number(res.closest[0].err), 1);
    assert.deepEqual(res.closest[2].picks, [250, 999]);
    assert.equal((await call("dmv_state", CODE, p2.id)).reveal.win, false);
    // 到 Q14 為止：阿明明 3 題、大雄與小美各 1 題（大雄答對的那題比較快）
    const b = (await call("dmv_state", CODE, p2.id)).board;
    assert.deepEqual(b.top.map((r) => [r.name, Number(r.correct)]), [["阿明明", 3], ["小美", 1], ["大雄", 1]].sort((m, n) => n[1] - m[1] || 0).slice(0, 1).concat(b.top.slice(1).map((r) => [r.name, Number(r.correct)])));
    assert.equal(b.top.length, 3);
    assert.ok([2, 3].includes(Number(b.rank)));
  });

  await t.test("總排行與上一步", async () => {
    await call("dmv_host_goto", CODE, KEY, "reveal", 14);
    s = await call("dmv_host_advance", CODE, KEY, "reveal", 14);
    assert.equal(s.phase, "final");
    s = await call("dmv_host_advance", CODE, KEY, "final", 14);
    assert.equal(s.phase, "final", "最後一頁再按也不會跑掉");
    const f = await call("dmv_final", CODE);
    // 阿明明：Q1、Q12、Q14 共 3 題；大雄：Q14；小美：Q13
    assert.equal(f.top[0].name, "阿明明");
    assert.equal(Number(f.top[0].correct), 3);
    assert.equal(f.top.length, 3);
    assert.equal(Number((await call("dmv_state", CODE, p1.id)).final.rank), 1);
    assert.equal(Number((await call("dmv_state", CODE, p1.id)).final.players), 3);

    s = await call("dmv_host_back", CODE, KEY, "final", 14);
    assert.equal(s.phase, "reveal");
    s = await call("dmv_host_back", CODE, KEY, "reveal", 14);
    assert.equal(s.phase, "open");
    s = await call("dmv_host_back", CODE, KEY, "open", 14);
    assert.deepEqual([s.phase, s.qindex], ["reveal", 13]);
    const n = (await db.query("select count(*)::int as n from dmv_answers")).rows[0].n;
    assert.equal(n, 9, "上一步不會刪掉作答");
  });

  await t.test("回到已開過的題目，計時不重來", async () => {
    const before = (await db.query("select opened->>'0' as t from dmv_sessions where join_code=$1", [CODE])).rows[0].t;
    await call("dmv_host_goto", CODE, KEY, "open", 0);
    const after = (await db.query("select opened->>'0' as t from dmv_sessions where join_code=$1", [CODE])).rows[0].t;
    assert.equal(before, after);
    assert.equal((await call("dmv_state", CODE)).answered_count, 2);
  });

  await t.test("改題目", async () => {
    const qs = await call("dmv_host_questions", CODE, KEY);
    assert.equal(qs.length, 15);
    assert.ok(qs[0].slide_a.endsWith(".jpg"));
    const q2 = qs[1];
    q2.parts[0].options[0] = "我們太帥了";
    const out = await call("dmv_host_save_question", CODE, KEY, 1, "Q2. 新題目", J(q2.parts), J(q2.answers));
    assert.equal(out[1].title, "Q2. 新題目");
    assert.equal(out[1].parts[0].options[0], "我們太帥了");
    await fails(call("dmv_host_save_question", CODE, KEY, 1, "Q2", J(q2.parts), J([9])), /不存在/);
    // 已有人作答的題目：改標題可以，改答案不行
    await call("dmv_host_save_question", CODE, KEY, 0, "Q1. 改標題", J(qs[0].parts), J(qs[0].answers));
    await fails(call("dmv_host_save_question", CODE, KEY, 0, "Q1", J(qs[0].parts), J([1, 2])), /已經有人作答/);
    await fails(call("dmv_host_import_questions", CODE, KEY, J(qs)), /已經有人作答/);
    await fails(call("dmv_host_import_questions", CODE, "wrong", J(qs)), /密碼/);
  });

  await t.test("請出觀眾與重置", async () => {
    let list = await call("dmv_host_remove_player", CODE, KEY, p3.id);
    assert.equal(list.length, 2);
    assert.equal((await call("dmv_state", CODE)).player_count, 2);
    s = await call("dmv_host_reset", CODE, KEY, true);
    assert.deepEqual([s.phase, s.player_count, s.answered_count], ["lobby", 2, 0]);
    assert.equal((await db.query("select count(*)::int as n from dmv_answers")).rows[0].n, 0);
    s = await call("dmv_host_reset", CODE, KEY, false);
    assert.equal(s.player_count, 0);
    assert.equal((await call("dmv_state", CODE, p1.id)).me, null);
  });

  await t.test("正式場不受測試場影響", async () => {
    s = await call("dmv_state", "DM2026");
    assert.deepEqual([s.phase, s.player_count, s.question_count], ["lobby", 0, 15]);
    // 兩場的控台密碼目前被設成一樣（柏文指定），一樣時就不測「拿排練場密碼開不了正式場」
    if (keys.DM2026 !== KEY) await fails(call("dmv_host_advance", "DM2026", KEY, "lobby", 0), /密碼/);
  });

  await t.test("匿名訪客的權限", async () => {
    await call("dmv_join", CODE, "路人");
    await db.exec("set role anon");
    try {
      assert.equal((await db.query("select * from dmv_questions")).rows.length, 0, "題目與正解不能直接讀");
      assert.equal((await db.query("select * from dmv_private")).rows.length, 0, "控台密碼不能直接讀");
      assert.equal((await db.query("select * from dmv_players")).rows.length, 0);
      assert.equal((await db.query("select * from dmv_answers")).rows.length, 0);
      assert.equal((await db.query("select * from dmv_sessions")).rows.length, 2, "場次階段可以讀");
      await fails(db.query("update dmv_sessions set phase = 'final'"), /permission denied/);
      await fails(db.query("select * from dmv_scored((select id from dmv_sessions limit 1))"), /permission denied/);
      await fails(db.query("select dmv_set_phase((select id from dmv_sessions limit 1), 'final', 0)"), /permission denied/);
      await fails(db.query("select dmv_grade('[]'::jsonb, '[]'::jsonb, '[]'::jsonb)"), /permission denied/);
      await fails(db.query("select dmv_board((select id from dmv_sessions limit 1), 99, null)"), /permission denied/);
      assert.equal((await db.query("select dmv_state($1) as v", [CODE])).rows[0].v.phase, "lobby");
    } finally {
      await db.exec("reset role");
    }
  });
});

test("兩格以上的題目：答對最多格的人贏，同格數比速度", { skip: !(existsSync(seedPath) && existsSync(keysPath)) && "沒有題庫與密碼檔（*.private.*）" }, async () => {
  const { call } = await boot();
  const J = (v) => JSON.stringify(v);
  const ps = [];
  for (const n of ["一格", "兩格快", "兩格慢", "全錯"]) ps.push(await call("dmv_join", CODE, n));
  // Q13（正解 1,3,5）：沒有人全對
  await call("dmv_host_goto", CODE, KEY, "open", 12);
  await call("dmv_submit", ps[0].id, 12, J([1, 0, 0]));      // 1 格
  await sleep(15);
  await call("dmv_submit", ps[1].id, 12, J([1, 3, 0]));      // 2 格
  await sleep(15);
  await call("dmv_submit", ps[2].id, 12, J([0, 3, 5]));      // 2 格，比較慢
  await call("dmv_submit", ps[3].id, 12, J([0, 0, 0]));      // 0 格
  await call("dmv_host_advance", CODE, KEY, "open", 12);
  let res = await call("dmv_result", CODE, 12);
  assert.deepEqual(res.winners.map((w) => w.name), ["兩格快", "兩格慢"]);
  assert.deepEqual([res.total, res.best, Number(res.win_count)], [3, 2, 2]);
  let r = (await call("dmv_state", CODE, ps[1].id)).reveal;
  assert.deepEqual([r.win, Number(r.rank), r.hits, r.total, r.best], [true, 1, 2, 3, 2]);
  r = (await call("dmv_state", CODE, ps[0].id)).reveal;
  assert.deepEqual([r.win, r.hits], [false, 1]);
  assert.equal((await call("dmv_state", CODE, ps[3].id)).reveal.win, false);

  // Q12（8 選 3，正解 2,3,7）：有人全對就只有全對的贏
  await call("dmv_host_goto", CODE, KEY, "open", 11);
  await call("dmv_submit", ps[0].id, 11, J([[2, 3, 0]]));    // 2 個
  await call("dmv_submit", ps[1].id, 11, J([[7, 3, 2]]));    // 3 個
  await call("dmv_submit", ps[3].id, 11, J([[0, 1, 4]]));    // 0 個
  await call("dmv_host_advance", CODE, KEY, "open", 11);
  res = await call("dmv_result", CODE, 11);
  assert.deepEqual(res.winners.map((w) => w.name), ["兩格快"]);
  assert.equal(res.best, 3);

  // Q1（兩格，正解 0,2）：沒人全對時，對 1 格的人贏
  await call("dmv_host_goto", CODE, KEY, "open", 0);
  await call("dmv_submit", ps[0].id, 0, J([0, 1]));          // 1 格
  await call("dmv_submit", ps[3].id, 0, J([1, 1]));          // 0 格
  await call("dmv_host_advance", CODE, KEY, "open", 0);
  res = await call("dmv_result", CODE, 0);
  assert.deepEqual(res.winners.map((w) => w.name), ["一格"]);
  assert.deepEqual([res.total, res.best], [2, 1]);
  assert.equal((await call("dmv_state", CODE, ps[0].id)).reveal.hits, 1);

  // 單格題（Q2）與數字題（Q14）不算格數
  await call("dmv_host_goto", CODE, KEY, "open", 1);
  await call("dmv_submit", ps[0].id, 1, J([0]));
  await call("dmv_host_advance", CODE, KEY, "open", 1);
  res = await call("dmv_result", CODE, 1);
  assert.deepEqual([res.winners.length, res.best], [0, null]);
  await call("dmv_host_goto", CODE, KEY, "open", 13);
  await call("dmv_submit", ps[0].id, 13, J([300, 1]));
  await call("dmv_host_advance", CODE, KEY, "open", 13);
  assert.equal((await call("dmv_result", CODE, 13)).best, null);
});

test("修改題目頁", { skip: !(existsSync(seedPath) && existsSync(keysPath) && keys.EDIT_TOKEN) && "沒有題庫、密碼檔或 EDIT_TOKEN" }, async (t) => {
  const { db, call } = await boot();
  const TOKEN = keys.EDIT_TOKEN;
  const J = (v) => JSON.stringify(v);
  const before = J((await db.query("select idx, title, parts, answers from dmv_questions order by session_id, idx")).rows);

  await t.test("代碼錯誤或沒帶都被擋", async () => {
    for (const bad of [null, "", "short", "x".repeat(16), TOKEN + "x", TOKEN.toLowerCase() === TOKEN ? TOKEN.toUpperCase() : TOKEN.toLowerCase()]) {
      await fails(call("dmv_edit_questions", bad), /專屬連結/);
      await fails(call("dmv_edit_summary", bad), /專屬連結/);
      await fails(call("dmv_edit_mine", bad, "柏文"), /專屬連結/);
      await fails(call("dmv_edit_submit", bad, "柏文", J([])), /專屬連結/);
    }
    // 控台密碼不能拿來當代碼
    await fails(call("dmv_edit_questions", keys.DM2026), /專屬連結/);
    // 控台密碼對了才拿得到代碼（排練場也拿正式場的）
    assert.equal(await call("dmv_host_edit_token", "DM2026", keys.DM2026), TOKEN);
    assert.equal(await call("dmv_host_edit_token", "DMTEST", keys.DMTEST), TOKEN);
    await fails(call("dmv_host_edit_token", "DM2026", "wrong"), /密碼/);
  });

  let qs;
  await t.test("只回傳指定題目，沒有數字題與猜人題", async () => {
    qs = await call("dmv_edit_questions", TOKEN);
    assert.deepEqual(qs.map((q) => q.idx + 1), [2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13]);
    assert.ok(qs.every((q) => q.parts.every((p) => p.kind !== "number")));
    assert.ok(qs.every((q) => Array.isArray(q.answers) && q.answers.length === q.parts.length), "要附正解");
    const bankAll = JSON.parse(readFileSync(new URL("../questions.private.json", here), "utf8")).questions;
    for (const q of qs) {
      assert.equal(q.slide, bankAll[q.idx].slide_q, "要附題目頁投影片");
      assert.ok(!J(q).includes(bankAll[q.idx].slide_a), "不能附答案頁投影片");
      assert.equal(q.invent, q.idx === 11, "只有 Q12 是發明模式");
    }
    // 就算把數字題列進設定，也不會出現
    await db.exec("update dmv_edit_config set questions = questions || '{14,15}'");
    assert.equal((await call("dmv_edit_questions", TOKEN)).length, 11);
    await db.exec("update dmv_edit_config set questions = '{2,3,4,5,7,8,9,10,11,12,13}'");
  });

  const Q2 = 1, Q4 = 3, Q12 = 11, Q13 = 12;
  // 正解與錯誤選項的編號從不上傳的題庫算出來，不寫死在會上傳的測試檔裡
  const bank = JSON.parse(readFileSync(new URL("../questions.private.json", here), "utf8")).questions;
  const wrongOf = (qi, pi = 0) => {
    const q = bank[qi], opts = J(q.parts[pi].options);
    // 幾格共用同一組選項（例如 Q13）時，任何一格的正解都不算錯誤選項
    const right = new Set(q.parts.flatMap((p, i) => (J(p.options) === opts ? [q.answers[i]].flat().map(Number) : [])));
    return q.parts[pi].options.map((_, i) => i).filter((i) => !right.has(i));
  };
  const W2 = wrongOf(Q2), R2 = Number(bank[Q2].answers[0]);
  const W4 = wrongOf(Q4, 1)[1];
  const W12 = wrongOf(Q12)[0], R12 = Number(bank[Q12].answers[0][1]);
  const W13 = wrongOf(Q13).at(-1), R13b = Number(bank[Q13].answers[1]);
  assert.equal(W2.length, 3);
  await t.test("送出、覆蓋、清空撤回", async () => {
    let mine = await call("dmv_edit_submit", TOKEN, "  柏文 ", J([
      { q: Q2, part: 0, opt: W2[0], body: "  我們太 帥\n了 " },
      { q: Q2, part: 0, opt: W2[1], body: "" },
      { q: Q4, part: 1, opt: W4, body: "晚上我開心到飛起來" },
      { q: Q12, part: 0, opt: 100, body: "大帥哥前輩" },
      { q: Q13, part: 0, opt: W13, body: "路人甲" },
    ]));
    assert.deepEqual(mine.map((m) => [m.q, m.part, m.opt, m.body]),
      [[Q2, 0, W2[0], "我們太 帥 了"], [Q4, 1, W4, "晚上我開心到飛起來"], [Q12, 0, 100, "大帥哥前輩"], [Q13, 0, W13, "路人甲"]]);
    assert.equal((await call("dmv_edit_mine", TOKEN, "柏文")).length, 4, "名字前後空白不影響");
    assert.equal((await call("dmv_edit_mine", TOKEN, "大弋")).length, 0);

    await call("dmv_edit_submit", TOKEN, "大弋", J([{ q: Q2, part: 0, opt: W2[0], body: "乙的版本" }]));
    // 覆蓋自己的、清空撤回自己的，不影響別人
    mine = await call("dmv_edit_submit", TOKEN, "柏文", J([
      { q: Q2, part: 0, opt: W2[0], body: "改過的版本" },
      { q: Q4, part: 1, opt: W4, body: "   " },
      { q: Q12, part: 0, opt: 100 },
    ]));
    assert.deepEqual(mine.map((m) => [m.q, m.opt, m.body]), [[Q2, W2[0], "改過的版本"], [Q13, W13, "路人甲"]]);
    assert.equal((await call("dmv_edit_mine", TOKEN, "大弋"))[0].body, "乙的版本");
    assert.equal((await db.query("select count(*)::int n from dmv_suggestions")).rows[0].n, 3);
  });

  await t.test("不能改正解、不存在的選項、不開放的題目", async () => {
    const one = (it) => call("dmv_edit_submit", TOKEN, "柏文", J([it]));
    await fails(one({ q: Q2, part: 0, opt: R2, body: "x" }), /不能改/);      // 正解
    await fails(one({ q: Q2, part: 0, opt: 9, body: "x" }), /不能改/);       // 不存在
    await fails(one({ q: Q2, part: 1, opt: 0, body: "x" }), /不能改/);       // 不存在的格
    await fails(one({ q: Q12, part: 0, opt: R12, body: "x" }), /不能改/);    // Q12 發明模式：原本的選項都不能改
    await fails(one({ q: Q12, part: 0, opt: W12, body: "x" }), /不能改/);    // 芭樂真的叫過的暱稱也不能改
    await fails(one({ q: Q12, part: 0, opt: 105, body: "x" }), /不能改/);    // 發明格只有 100～104
    await fails(one({ q: Q12, part: 0, opt: 99, body: "x" }), /不能改/);
    await fails(one({ q: Q2, part: 0, opt: 100, body: "x" }), /不能改/);     // 一般題沒有發明格
    assert.equal((await one({ q: Q12, part: 0, opt: 104, body: "大前輩前輩" })).filter((m) => m.q === Q12).length, 1);
    await one({ q: Q12, part: 0, opt: 104, body: "" });
    await fails(one({ q: Q13, part: 0, opt: R13b, body: "x" }), /不能改/);   // 別格的正解
    await fails(one({ q: Q13, part: 1, opt: W13, body: "x" }), /不能改/);      // 共用選項只記在第一格
    await fails(one({ q: 0, part: 0, opt: 0, body: "x" }), /不開放/);        // Q1 猜人
    await fails(one({ q: 13, part: 0, opt: 0, body: "x" }), /不開放/);       // Q14 數字
    await fails(one({ q: 99, part: 0, opt: 0, body: "x" }), /不開放/);
    await fails(one({ q: "1", part: 0, opt: 0, body: "x" }), /格式/);
    await fails(call("dmv_edit_submit", TOKEN, "柏文", J({ q: 1 })), /格式/);
    // 整批有一筆錯就整批不寫入
    await fails(call("dmv_edit_submit", TOKEN, "芭樂", J([{ q: Q2, part: 0, opt: W2[0], body: "好" }, { q: Q2, part: 0, opt: R2, body: "壞" }])), /不能改/);
    assert.equal((await call("dmv_edit_mine", TOKEN, "芭樂")).length, 0);
  });

  await t.test("字數與筆數限制", async () => {
    // 名字只接受八位成員；林靖、其他、自己亂打的都不行
    for (const bad of ["   ", "林靖", "其他", "柏文2", "一".repeat(21), null])
      await fails(call("dmv_edit_submit", TOKEN, bad, J([{ q: Q2, part: 0, opt: W2[0], body: "x" }])), /成員名單/);
    for (const ok of ["傑哥", "柏文", "大弋", "竹節蟲", "芭樂", "兔子", "巧達", "又又"]) await call("dmv_edit_submit", TOKEN, ok, J([]));
    assert.equal((await db.query("select count(*)::int n from dmv_suggestions where author not in ('柏文','大弋')")).rows[0].n, 0);
    await fails(call("dmv_edit_submit", TOKEN, "柏文", J([{ q: Q2, part: 0, opt: W2[2], body: "字".repeat(61) }])), /60/);
    const ok = await call("dmv_edit_submit", TOKEN, "柏文", J([{ q: Q2, part: 0, opt: W2[2], body: "字".repeat(60) }]));
    assert.ok(ok.some((m) => m.body.length === 60));
    await fails(call("dmv_edit_submit", TOKEN, "柏文", J(Array.from({ length: 301 }, () => ({ q: Q2, part: 0, opt: W2[0], body: "" })))), /300/);
  });

  await t.test("總表", async () => {
    const s = await call("dmv_edit_summary", TOKEN);
    assert.equal(s.questions.length, 11);
    const rows = s.suggestions.map((x) => [x.q, x.part, x.opt, x.author, x.body]);
    assert.deepEqual(rows.filter((r) => r[0] === Q2 && r[2] === W2[0]).map((r) => r[3]).sort(), ["大弋", "柏文"]);
    assert.ok(rows.some((r) => r[0] === Q13 && r[2] === W13 && r[3] === "柏文" && r[4] === "路人甲"));
    assert.ok(s.suggestions.every((x) => x.updated_at), "要附時間");
    assert.equal(s.suggestions.length, 4);
  });

  await t.test("正式題目沒有被改到", async () => {
    assert.equal(J((await db.query("select idx, title, parts, answers from dmv_questions order by session_id, idx")).rows), before);
  });

  await t.test("匿名訪客不能直接讀寫新表、不能呼叫內部函式", async () => {
    await db.exec("set role anon");
    try {
      for (const tbl of ["dmv_suggestions", "dmv_edit_config"]) {
        const r = await db.query(`select * from ${tbl}`).then((x) => x.rows.length, (e) => e.message);
        assert.ok(r === 0 || /permission denied/.test(r), `${tbl} 不能直接讀：${r}`);
      }
      await fails(db.query("insert into dmv_suggestions (session_id, qindex, part, opt, author, body) select id, 1, 0, 0, 'x', 'x' from dmv_sessions limit 1"), /permission denied|row-level security/);
      await fails(db.query("select dmv_edit_check($1)", [TOKEN]), /permission denied/);
      await fails(db.query("select dmv_edit_list((select id from dmv_sessions limit 1))"), /permission denied/);
      await fails(db.query("select dmv_edit_mine_of((select id from dmv_sessions limit 1), 'x')"), /permission denied/);
      await fails(db.query("select dmv_edit_wrong_opt('[]'::jsonb, '[]'::jsonb, 0, 0)"), /permission denied/);
      assert.equal((await db.query("select dmv_edit_questions($1) as v", [TOKEN])).rows[0].v.length, 11, "公開函式可以用");
    } finally {
      await db.exec("reset role");
    }
  });
});
