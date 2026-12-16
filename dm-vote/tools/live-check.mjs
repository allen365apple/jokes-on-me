// 最後更新：2026-12-17 00:03（台北）
// 誰幫忙的：OpenBot／Claude
// 修改摘要：對「排練場 DMTEST」跑一輪模擬觀眾，確認正式資料庫的行為與權限
//
// 用法：node tools/live-check.mjs [人數，預設 40]
// 只會動排練場 DMTEST，跑完會重置，不會碰正式場 DM2026。
import assert from "node:assert/strict";
import { CONFIG } from "../config.mjs";
import { rpc, hostKey } from "./rpc.mjs";

const CODE = "DMTEST", KEY = hostKey(CODE);
const N = Number(process.argv[2] || 40);
const host = (fn, extra = {}) => rpc(fn, { p_code: CODE, p_secret: KEY, ...extra });
const rest = async (path) => {
  const r = await fetch(`${CONFIG.supabaseUrl}/rest/v1/${path}`, {
    headers: { apikey: CONFIG.publishableKey, Authorization: `Bearer ${CONFIG.publishableKey}` },
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const fails = async (p, re) => assert.rejects(p, re);

await host("dmv_host_reset", { p_keep_players: false });
const bank = await host("dmv_host_questions");
assert.equal(bank.length, 15);

// 權限：題目、作答、名單、密碼都不能直接讀；內部函式不能直接叫
for (const t of ["dmv_questions", "dmv_answers", "dmv_players", "dmv_private"]) {
  const r = await rest(`${t}?select=*`);
  assert.ok(r.status >= 400 || (Array.isArray(r.body) && r.body.length === 0), `${t} 不應該讀得到`);
}
await fails(rpc("dmv_scored", { p_sid: "00000000-0000-0000-0000-000000000000" }), /./);
await fails(rpc("dmv_set_phase", { p_sid: "00000000-0000-0000-0000-000000000000", p_phase: "final", p_qindex: 0 }), /./);
await fails(rpc("dmv_host_advance", { p_code: CODE, p_secret: "x", p_from_phase: "lobby", p_from_qindex: 0 }), /密碼/);
console.log("✓ 權限檢查");

let t0 = Date.now();
const players = await Promise.all(Array.from({ length: N }, (_, i) => rpc("dmv_join", { p_code: CODE, p_name: `測試${i + 1}` })));
console.log(`✓ ${N} 人同時進場（${Date.now() - t0} ms）`);
let s = await rpc("dmv_state", { p_code: CODE });
assert.equal(s.player_count, N);

const rand = (n) => Math.floor(Math.random() * n);
function randomPicks(q) {
  return q.parts.map((p) => {
    if (p.kind === "choice") return rand(p.options.length);
    if (p.kind === "multi") return [...p.options.keys()].sort(() => Math.random() - 0.5).slice(0, p.pick);
    return rand(p.max || 1200);
  });
}
for (const qi of [0, 11, 12, 13, 14]) {
  s = await host("dmv_host_goto", { p_phase: "open", p_qindex: qi });
  const pub = (await rpc("dmv_state", { p_code: CODE, p_player: players[0].id }));
  assert.ok(!JSON.stringify(pub).includes("answers"), "作答中不可出現正解");
  await fails(rpc("dmv_result", { p_code: CODE, p_qindex: qi }), /還沒公布/);
  t0 = Date.now();
  // 第 1 位一定答對、第 2 位重複送兩次
  const jobs = players.map((p, i) =>
    rpc("dmv_submit", { p_player: p.id, p_qindex: qi, p_picks: i === 0 ? bank[qi].answers : randomPicks(bank[qi]) }));
  await Promise.all(jobs);
  await fails(rpc("dmv_submit", { p_player: players[1].id, p_qindex: qi, p_picks: bank[qi].answers }), /已經送出/);
  const ms = Date.now() - t0;
  s = await host("dmv_host_advance", { p_from_phase: "open", p_from_qindex: qi });
  assert.equal(s.phase, "reveal");
  assert.equal(s.answered_count, N, "人數計數要等於實際作答數");
  const res = await rpc("dmv_result", { p_code: CODE, p_qindex: qi });
  assert.equal(res.answered, N);
  assert.ok(res.winners.some((w) => w.name === "測試1"), "全對的人要在名單裡");
  console.log(`✓ Q${qi + 1}：${N} 人同時送出（${ms} ms），答對 ${res.win_count} 人` +
    (res.closest.length ? `，最接近：${res.closest[0].name} ${JSON.stringify(res.closest[0].picks)}` : ""));
}
await host("dmv_host_goto", { p_phase: "reveal", p_qindex: 14 });
s = await host("dmv_host_advance", { p_from_phase: "reveal", p_from_qindex: 14 });
assert.equal(s.phase, "final");
const f = await rpc("dmv_final", { p_code: CODE });
assert.equal(f.top[0].name, "測試1");
console.log(`✓ 總排行第一名：${f.top[0].name}（答對 ${f.top[0].correct} 題）`);

if (!process.argv.includes("--keep")) {
  await host("dmv_host_reset", { p_keep_players: false });
  console.log("✓ 排練場已重置");
}
const prod = await rpc("dmv_state", { p_code: "DM2026" });
console.log(`正式場 DM2026：${prod.phase}，${prod.player_count} 人，${prod.question_count} 題`);
