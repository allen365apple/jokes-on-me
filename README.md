<!--
最後更新：2026-12-17 01:08 台北時間
誰幫忙的：OpenBot／Claude
修改摘要：企劃列表新增「看我私訊投票」
-->
# 看我笑話工作室

「看我笑話工作室」現場演出用的網頁工具集。每個企劃一個網頁，陸續增加中。

## 企劃列表

| 企劃 | 網頁 | 說明 |
|------|------|------|
| 看我戀愛 | [love-improv/index.html](love-improv/index.html) | 現場即興劇投影、選角、觀眾投稿與答案抽選工具；快捷鍵與 Firebase 設定見 [love-improv/README.md](love-improv/README.md) |
| 看我笑話現場投票 | [live-vote/index.html](live-vote/index.html) | 單場雙隊觀眾投票；本機排練與正式 Supabase 設定見 [live-vote/README.md](live-vote/README.md) |
| 看我私訊投票 | [dm-vote/screen.html](dm-vote/screen.html) | 「看我私訊」LINE 真實訊息問答：大螢幕放簡報題目，觀眾掃 QR Code 用手機作答，空白鍵公布答案、答對名單與總排行；操作與題目維護見 [dm-vote/README.md](dm-vote/README.md) |
| 陪伴動物心理測驗 | [companion-animals.html](companion-animals.html) | 8 題互動測驗：交叉比對「你怎麼陪人」與「你想被怎麼陪」，產生 16 種陪伴動物結果 |
| 看我摸牌 | [mahjong-draw.html](mahjong-draw.html) | 即興劇用的麻將抽牌機：按空白鍵或「摸牌」抽出一張臺灣麻將，顯示牌面與唸法，演員須將其加入臺詞 |
| 看我動作片 | [action-draw.html](action-draw.html) | 即興劇用的肢體動作抽籤機：按空白鍵抽出一個動作圖（畫面上只有圖、沒有文字），演員須將該動作融入劇情。多回合制，**一個資料夾＝一個回合**（動作／動漫／迷因⋯⋯），抽完一回合自動換下一個圖庫。圖片來源＝網站上的圖（保底）＋ Google Drive（開場對照、有新圖即時補；讀不到就略過）。沒有任何照片時用內建的 30 個火柴人。操作與檔名規則見 [action-poses/README.md](action-poses/README.md)，Drive 端程式見 [drive-images.gs](drive-images.gs) |
| 看我心臟病 | [heart-attack.html](heart-attack.html) | 撲克牌心臟病的現場投影版：空白鍵翻一張牌（每輪一副洗好的 52 張），演員輪流喊數字；喊的數字和牌對上時按 Enter 亮紅燈並持續播放心跳聲，台上完成任務後再按 Enter 亮綠燈加成功音效，再按一次進入下一輪。Backspace 可退回一步，音量與心跳速度在控制台調，音效為程式合成、不需音檔 |
| 現場抽籤機 | [comment-lottery.html](comment-lottery.html) | 觀眾留言抽籤機：觀眾掃 QR Code 填 Google 表單，現場隨機抽出留言，同回合不重複 |

## 使用方式

線上入口（工具箱首頁）：https://allen365apple.github.io/jokes-on-me/

單一 HTML 工具可直接以瀏覽器開啟。看我笑話現場投票是多頁網頁，需執行 [live-vote/README.md](live-vote/README.md) 的本機預覽伺服器，不能用 `file://` 雙擊開啟。

## 之後新增企劃

- 單一檔案的企劃：直接放在根目錄，如 `企劃名稱.html`
- 有多個檔案（圖片、音效等）的企劃：開一個資料夾，如 `企劃名稱/index.html`
- 新增後記得回來更新上面的企劃列表
