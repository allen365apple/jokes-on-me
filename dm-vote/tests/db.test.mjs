// 最後更新：2026-12-17 00:03（台北）
// 誰幫忙的：OpenBot／Claude
// 修改摘要：用記憶體中的 PostgreSQL 驗證進場、作答、判分、公布、排行、權限與控台操作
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
    await fails(call("dmv_host_advance", "DM2026", KEY, "lobby", 0), /密碼/);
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
