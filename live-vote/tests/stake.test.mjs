// 最後更新：2026-12-17 08:35
// 誰幫忙的：OpenBot／Claude
// 修改摘要：新增：輸贏附帶存進固定房間的本場設定（未開放即時生效、收盤後下一輪生效、舊版前端存檔不清掉、格式檢查）
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { DEFAULT_TEAMS } from "../core.mjs";

const read = (name) => readFile(new URL("../" + name, import.meta.url), "utf8");
const commandFunction = (sql) => {
  const start = sql.indexOf(
    "create or replace function public.jlv_live_command",
  );
  return sql.slice(start, sql.indexOf("end $$;", start));
};

test("stake migration matches the command function in supabase-live.sql", async () => {
  assert.equal(
    commandFunction(await read("supabase-stake-migration.sql")),
    commandFunction(await read("supabase-live.sql")),
  );
});

test("fixed room stores the stake with session settings", async () => {
  const db = new PGlite();
  try {
    await db.exec("create role anon; create role authenticated;");
    // 種子房間沒有輸贏附帶，和正式資料庫目前一樣；再套遷移（可重複執行）。
    await db.exec(await read("supabase-live.sql"));
    await db.exec(await read("supabase-stake-migration.sql"));
    await db.exec(await read("supabase-stake-migration.sql"));
    const state = async () =>
      (await db.query("select public.jlv_live_state(null) as r")).rows[0].r
        .session;
    const command = async (round, op, settings = null) =>
      (
        await db.query(
          "select public.jlv_live_command(null,$1,$2,$3,$4::jsonb) as r",
          [round, op, randomUUID(), settings && JSON.stringify(settings)],
        )
      ).rows[0].r;
    const base = { title: "看我笑話", expected: 150, teams: DEFAULT_TEAMS };

    let s = await state();
    assert.equal(s.stakeType, undefined);
    // 未開放：存了立刻生效。
    s = await command(s.id, "save", {
      ...base,
      stakeType: "penalty",
      stake: "要穿囚服拍照！",
    });
    assert.equal(s.stakeType, "penalty");
    assert.equal((await state()).stake, "要穿囚服拍照！");
    // 舊版前端不送輸贏附帶：保留原本的。
    s = await command(s.id, "save", base);
    assert.equal(s.stake, "要穿囚服拍照！");
    // 格式錯誤一律拒絕。
    for (const bad of [
      { stakeType: "bogus", stake: "x" },
      { stakeType: "reward", stake: 3 },
      { stakeType: "reward", stake: "字".repeat(121) },
      { stakeType: null, stake: "x" },
    ])
      await assert.rejects(
        () => command(s.id, "save", { ...base, ...bad }),
        /輸贏附帶格式不正確/,
      );
    s = await command(s.id, "save", {
      ...base,
      stakeType: "reward",
      stake: "😀".repeat(120),
    });
    assert.equal(s.stakeType, "reward");
    // 投票中不能存。
    s = await command(s.id, "open");
    await assert.rejects(
      () =>
        command(s.id, "save", { ...base, stakeType: "penalty", stake: "x" }),
      /狀態已變更/,
    );
    // 收盤後存：這一輪的揭曉不變，下一輪才套用。
    s = await command(s.id, "close");
    const closed = s.id;
    s = await command(closed, "save", {
      ...base,
      stakeType: "penalty",
      stake: "要唱歌",
    });
    assert.equal(s.stakeType, "reward");
    assert.equal(s.next_settings.stake, "要唱歌");
    s = await command(closed, "restart");
    assert.equal(s.stakeType, "penalty");
    assert.equal(s.stake, "要唱歌");
    assert.equal(s.next_settings, undefined);
    const history = (
      await db.query("select public.jlv_live_history(null) as r")
    ).rows[0].r;
    assert.equal(history[0].id, closed);
    assert.equal(history[0].stakeType, "reward");
    // 沒有新設定的換輪：沿用上一輪的輸贏附帶。
    s = await command(s.id, "close");
    s = await command(s.id, "restart");
    assert.equal(s.stake, "要唱歌");
  } finally {
    await db.close();
  }
});
