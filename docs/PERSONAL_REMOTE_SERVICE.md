# HearLens 個人服務

HearLens 控制程式持續在 Windows 執行。關閉服務只停止 HearLens 專用程序，Edison 與 MeetingFlow 繼續運行。Qwen 與 GPU 租用由 Edison 管理，模型在開始字幕時載入。

## Windows 設定

使用現有 Node.js，在 HearLens 專案目錄執行

~~~powershell
.\scripts\remote\Install-HearLensRemote.ps1
~~~

安裝程式建立桌面啟用、停止、狀態與設定密碼捷徑。它也建立目前使用者的登入啟動捷徑，無需管理員權限。啟動後控制程式保持待命。若已有舊版 HearLens 開機排程，安裝程式會保留該排程。

先開啟桌面「HearLens 設定密碼」，輸入並確認至少 12 個字元。也可直接執行

~~~powershell
.\scripts\remote\Set-HearLensPassword.ps1
~~~

密碼不放在命令列或版本庫。設定檔只儲存加鹽的 scrypt 雜湊，存於目前使用者的 LocalAppData。變更密碼後，既有工作階段會失效，進行中的串流會停止。請勿分享設定檔。

桌面捷徑可直接透過 Windows 本機權限啟停服務。瀏覽器操作須先登入。啟用捷徑也會開啟本機控制頁。

~~~powershell
.\scripts\remote\Start-HearLens.ps1 -Open
.\scripts\remote\Stop-HearLens.ps1
.\scripts\remote\Get-HearLensStatus.ps1
~~~

控制、網站及代理入口僅監聽 Windows loopback。預設本機控制頁為 http://127.0.0.1:18445/。Edison 原始 API 維持在 127.0.0.1:8765。

## 私人 HTTPS 入口

遠端瀏覽器需要能從 iPhone 到達的私人網路與受 Safari 信任的 HTTPS 入口。密碼驗證本身不會建立網路路徑。預設不開放公網連接埠，也不會安裝網路代理或修改防火牆。

若已有私人 HTTPS 反向代理，將專用入口指向 http://127.0.0.1:18446，保留原始 Host 與 Origin，並允許 WebSocket 升級。代理須提供受信任的 TLS 憑證，並僅讓本人可達的私人網路存取。不要代理 Windows 管理埠 18443 或 Edison 連接埠 8765。代理日誌不應記錄密碼、Cookie、音訊或字幕。

設定實際的 HTTPS 來源，以下網址僅為格式範例

~~~powershell
.\scripts\remote\Set-HearLensPrivateOrigin.ps1 -Origin 'https://hearlens.example.test'
~~~

來源設定會即時生效。關閉遠端入口授權可執行

~~~powershell
.\scripts\remote\Set-HearLensPrivateOrigin.ps1 -Clear
~~~

此工具不建立 HTTPS 代理或私人網路。行動網路無法到達私人入口時，須先提供既有的私人連線方式。請勿將原始 Edison API 或控制埠轉送至公網。

## iPhone Safari

1. 連上可到達私人入口的網路，在 Safari 開啟已設定的 HTTPS 網址。
2. 輸入 HearLens 密碼。登入工作階段最長八小時，登出或變更密碼後需重新登入。
3. 點「啟用服務」，再點「開始字幕」並允許麥克風。首次載入模型可能需要數分鐘。
4. 點「停止字幕」完成串流。點「關閉服務」停止 HearLens 專用資源。控制頁仍可重新啟用服務。
5. 在「字幕設定」選擇中文、自動偵測或英文，輸入密碼後儲存。設定在下次開始字幕時套用，預設為中文。
6. 可用 Safari 分享選單加入主畫面。離開頁面或斷線後字幕停止，重新連線後需手動開始。

無可見登入頁面活動且無串流達 30 分鐘時，控制程式會停止 HearLens 專用資源。字幕僅暫存在頁面記憶體，離開頁面或關閉服務後清除。音訊不預設保存，且不轉送雲端。

## 驗收

無 GPU 的自動測試使用合成密碼及本機模擬服務

~~~powershell
$tests = Get-ChildItem services/remote -Filter '*.test.mjs' | ForEach-Object FullName
node --test @tests apps/web/stt/providers/edison-qwen3-stream.test.mjs
node services/remote/browser-password-check.mjs
~~~

瀏覽器測試使用獨立的暫時 Chromium 設定檔與合成服務，驗證登入拒絕、密碼確認設定、啟停、離線重連、登出及密碼輪替。TLS/WSS 測試會在記憶體產生短期憑證。實際 iPhone、行動網路與私人入口需實機驗證。

有需要時，可在確認 HearLens 與 Edison 閒置後執行使用真實 GPU 的測試。密碼會透過隱藏輸入傳給測試程序

~~~powershell
.\scripts\remote\Invoke-HearLensCheck.ps1 -Check Browser
.\scripts\remote\Invoke-HearLensCheck.ps1 -Check Stream
~~~

串流測試預設使用合成靜音，也可提供既有合成音訊和 FFmpeg。也可用獨立暫時設定執行一次真實 GPU 串流檢查，無需設定正式密碼

~~~powershell
node services/remote/isolated-live-check.mjs --live
~~~
MeetingFlow 同時運行測試需明確提供既有 checkout、Python、FFmpeg 與合成音訊

~~~powershell
.\scripts\remote\Invoke-HearLensCheck.ps1 -Check Concurrency -MeetingFlowRoot $MeetingFlowRoot -Python $Python -Ffmpeg $Ffmpeg -InputAudio $SyntheticAudio
~~~

測試只會停止自己啟用的 HearLens 專用服務。共享 GPU 租用由 Edison 交接。

## 停用與回退

先停止 HearLens。可關閉控制程式並停用目前使用者的登入啟動捷徑

~~~powershell
.\scripts\remote\Stop-HearLens.ps1
.\scripts\remote\Set-HearLensPrivateOrigin.ps1 -Clear
.\scripts\remote\Uninstall-HearLensStartup.ps1
Import-Module .\scripts\remote\HearLensRemote.psm1 -Force
if (Test-HearLensController) { Invoke-HearLensControl -Action shutdown }
~~~

若使用舊版的 HearLens 開機排程，停用該排程可能需要管理員權限。回退程式碼可依 PR 合併順序建立反向提交。保留其他本機變更與私人設定。Edison 和 MeetingFlow 無需變更。
