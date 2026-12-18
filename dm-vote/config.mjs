// 最後更新：2026-12-18 22:09（台北）
// 誰幫忙的：OpenBot／Claude
// 修改摘要：拿掉大螢幕控台密碼：改用公開的 hostKey 自動登入
//
// 這裡只能放「可以公開」的設定。正解絕對不要寫在這裡。
// 柏文 2026-12-18 要求大螢幕不用輸入密碼：hostKey 是公開的控台密碼，網頁打開就自動登入。
// 任何拿到 screen.html 的人都能操作控台；要恢復密碼，刪掉 hostKey 並在資料庫換一組新的 host_secret。
export const CONFIG = Object.freeze({
  supabaseUrl: "https://tieobkzoxmrjmnqjjrxm.supabase.co",
  publishableKey: "sb_publishable_IXeAUUpk-ODv72j_ZoZmrw_h2U00cJ1",
  defaultCode: "DM2026", // 正式場；網址加 ?code=DMTEST 是排練場
  hostKey: "open-34_yVHEFGuCs6_Dt",
});
