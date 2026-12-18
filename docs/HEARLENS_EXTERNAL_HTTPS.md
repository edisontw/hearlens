# HearLens 外網 HTTPS

Cloudflare Tunnel 僅轉送 `http://127.0.0.1:18446`。原始 Edison API、Windows 控制與本機頁面維持 loopback。通道啟動前會確認密碼已設定、未登入的控制 API 被拒絕，以及遠端閘道尚未啟用。網址啟用後仍須登入，HTTP 和 WebSocket 都檢查指定的 HTTPS Origin。

## 短期測試

安裝官方 cloudflared 後，在專案目錄執行下列命令。將路徑換成實際執行檔位置。

~~~powershell
.\scripts\remote\Set-HearLensTunnel.ps1 -CloudflaredPath 'C:\path\cloudflared.exe'
.\scripts\remote\Install-HearLensTunnelShortcuts.ps1
.\scripts\remote\Start-HearLensTunnel.ps1
.\scripts\remote\Get-HearLensTunnelStatus.ps1
.\scripts\remote\Stop-HearLensTunnel.ps1
~~~

Quick Tunnel 的公開網址每次啟動可能改變，音訊與字幕經 Cloudflare 傳輸。請僅在需要時啟用，使用後停止。此通道不會關閉 HearLens、Edison 或 MeetingFlow。停止時會撤銷 HearLens 的 HTTPS Origin。若控制程式異常退出且狀態檔仍存在，先確認該通道程序與 Origin 狀態，再進行人工復原。

## 固定網域

先在有權管理網域的 Cloudflare 帳號建立命名通道，將公開主機名稱指向 `http://127.0.0.1:18446`，保留原始 Host 與 Origin，啟用 WebSocket。確認 DNS 管理方式與既有服務後才新增記錄。將通道 Token 於本機隱藏輸入，Windows DPAPI 會以目前使用者加密儲存。

~~~powershell
.\scripts\remote\Set-HearLensTunnel.ps1 -CloudflaredPath 'C:\path\cloudflared.exe' -Managed -Origin 'https://hearlens.example.com'
.\scripts\remote\Start-HearLensTunnel.ps1
~~~

不要將 Token、密碼、音訊或字幕提交至 Git。固定網域設定需要 Cloudflare 帳號與 DNS 管理授權。停止通道並執行 `Set-HearLensPrivateOrigin.ps1 -Clear` 可撤銷入口。若已建立 Cloudflare DNS 記錄，須由網域管理者在 Cloudflare 停用或移除該路由。

## Android USB 測試

確認 `adb devices -l` 顯示 `device` 後，執行 `adb reverse tcp:18445 tcp:18445`，在 Chrome 直接開啟 `http://127.0.0.1:18445/`。登入並允許麥克風。測試完畢可執行 `adb reverse --remove tcp:18445`，保留其他轉送。
