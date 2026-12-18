# 私人入口共用字幕面板

私人入口由既有閘道的 / 提供。私人頁面專用檔放在 services/remote/private-ui，位於公開 Pages 目錄外。登入與服務控制保留在閘道，字幕面板與回顧面板從 apps/web/index.html 的明確標記區段取得。原版與私人入口共用 caption-view.mjs、caption-recall-view.mjs、字幕時間窗、捲動、專注模式、字級、喚醒鎖、分頁生命週期及停止清理元件。私人入口只建立既有 Edison Qwen 串流或分段辨識提供者。

原版頁面的其他辨識來源、診斷錄音與匯出控制不會出現在私人入口。閘道維持原本的來源、登入、WebSocket、路由與 CSP 限制。新增字幕模組需登入後才能取得。字幕僅保留於頁面記憶體。切換分頁預設停止，使用者可明確勾選背景繼續。關閉頁面一律停止。

## 驗收

從專案根目錄執行下列命令。瀏覽器測試使用既有 Playwright 與 Chrome 或 Edge。

- npm test
- node --test services/remote/*.test.mjs
- node services/remote/browser-lifecycle-check.mjs
- node services/remote/browser-password-check.mjs

上述瀏覽器測試使用隔離閘道與合成事件。若需要一次真實推論驗收，可在 Edison 佇列及 GPU 閒置、1.7B Q8 已載入且支援暫存清理時執行 node services/remote/browser-edison-smoke.mjs --run-loaded-quality-model。測試以 Windows 已安裝的語音合成器在記憶體產生測試語音，透過隔離 HTTPS 閘道送至 Edison。測試禁止模型載入，不保存音訊或字幕。測試憑證僅用於本機隔離 HTTPS，瀏覽器僅在該測試環境忽略憑證信任錯誤。

## 部署與回退

共用字幕頁預設關閉。設定不會改動既有密碼、來源或其他服務。準備切換時，先確認沒有 HearLens 串流，再於專案根目錄執行 scripts/remote/Set-HearLensCaptionUi.ps1 -Mode Shared。設定會在 HearLens 私人控制程式下次啟動時套用。另行安排只重啟 HearLens 私人控制程式。切換後以私人入口登入，確認面板、字幕與停止再開始。共用 Edison 與 MeetingFlow 不需重啟。

若要回退，執行 scripts/remote/Set-HearLensCaptionUi.ps1 -Mode Legacy，再於無串流時只重啟 HearLens 私人控制程式。舊私人頁面檔案暫時保留供回退使用。確認切換後再評估移除舊頁面。

行動裝置的實體麥克風、背景限制及外網瀏覽器行為仍需裝置驗收。背景繼續受瀏覽器與作業系統限制。
