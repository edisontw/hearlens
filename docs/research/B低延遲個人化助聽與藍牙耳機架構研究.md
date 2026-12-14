# HearLens 低延遲個人化助聽與藍牙耳機架構研究

## 執行摘要

本報告將 **HearLens** 視為待開發的個人化聽覺輔助平台，而不假設它已具有特定耳機、DSP、韌體或廠商 API 能力。公開檢索未找到足以可靠辨識、且具有正式技術規格的同名 HearLens 助聽產品，因此以下結論以「HearLens App／演算法＋可選擇的耳戴硬體」作為系統邊界。

**核心結論很明確：若 HearLens 將「環境聲 → 個人化補償 → 使用者耳朵」的端到端延遲上限設定為 20 ms，則不應把「手機麥克風＋一般市售藍牙耳機」當成主要產品架構。** Classic Bluetooth A2DP 幾乎可以直接排除；LE Audio/LC3 雖大幅改善傳輸時序、同步與功耗，而且標準本身明確支援 hearing-aid use cases，但 LC3 已有 7.5 或 10 ms 的 frame interval，再加上手機 capture buffer、App DSP、ISO 排程、presentation delay、耳機 decoder/render buffer，第三方 App 在通用 Android/iOS 與消費型耳機組合上很難**保證** acoustic-in → acoustic-out ≤20 ms。Bluetooth LE Isochronous Channels 的 CIS 確實提供 time-bounded、可同步、可雙向的傳輸，但規格同時存在 ISO interval、retransmission/flush timing 與 presentation delay；這些都是可靠性與延遲的工程取捨。citeturn6view0turn5view2turn7search1

對「開放耳道、自然聲與電子增益同時到達鼓膜」而言，**20 ms 更適合作為失敗上限，而不是理想設計目標**。近年的 open-fit 研究顯示，典型現代助聽器處理延遲約 **5–10 ms**，但 0.5 ms 等級的短延遲在聲質、自己聲音與偏好上往往優於 5–10 ms；2025 年的一系列研究更發現 ≤0.5 ms 明顯優於 ≥2 ms。2024 年另一研究中，8 ms 處理延遲已使 stop-consonant 的 voiced/unvoiced crossover 發生約 5.8 ms 的 VOT 位移並降低分類斜率。換言之，在開放式配戴條件下，「聽不到明顯 echo」並不等於「聲音自然」。citeturn17view0turn17view3turn17view4

因此，本報告建議 HearLens 採用三層延遲門檻：

| 系統情境 | 建議端到端 acoustic latency | 判定 |
|---|---:|---|
| **開放式、環境聲與直達聲同時存在** | **≤5 ms** | HearLens 的首選產品目標；≤2 ms 更理想 |
| 封閉度較高／直達聲被明顯衰減 | **≤10 ms** | 可接受，但仍須驗證自己聲音與定位 |
| 手機 remote-mic／輔助聆聽模式 | **≤20 ms** | 專案允許上限，不應稱為真正透明 passthrough |
| >20 ms | 不接受於主要 live-hearing path | 可保留給媒體、電話、遠端麥克風等非透明場景 |

這套分級是本報告的工程定義；其中 ≤5 ms 的優先級來自 open-fit 聲質與語音時間線索研究，而 ≤20 ms 則沿用 HearLens 的指定產品上限。citeturn17view3turn17view4

**最可行的產品架構是「耳側本地麥克風 → 本地低延遲 DSP → receiver/open-ear transducer」，手機只負責 fitting、控制、紀錄與非即時 AI 功能。** 若不想自行開發完整耳機，次佳方案是找能提供正式 DSP SDK／firmware hooks 的 ODM/OEM，而不是依賴 Apple AirPods、Samsung Galaxy Buds、Sony 或 Bose 等消費耳機的第三方控制。Android 公開 `BluetoothA2dp`、`BluetoothLeAudio` 與 `BluetoothHearingAid` API 主要是 profile/connection state 等系統功能；公開介面沒有一般化的 transparency、ANC feed-forward microphone、per-band WDRC 或左右耳 fitting 控制。Apple 的 CoreBluetooth、AVAudioSession 與 ExternalAccessory 同樣不等於 AirPods DSP API；ExternalAccessory 是 MFi accessory protocol 通道，而 Apple 自己提供給使用者的 AirPods Transparency 調整功能，也沒有因此成為第三方 App 可呼叫的公開控制 API。citeturn21view4turn12view1turn12view4turn21view0turn21view1turn21view2turn8search3turn8search9

對 HearLens 最值得優先驗證的技術路線，是：

**P0：自有／ODM 開放式耳戴硬體＋耳側 DSP** → 唯一能同時可靠控制延遲、左右耳 fitting、WDRC、多頻帶增益、feedback cancellation 與音質的路徑。

**P1：與耳機晶片／ODM 廠合作取得 local DSP control** → 可以保留商品化 TWS 外型，但要把 SDK/韌體權限當作採購前置條件，而不是開發後再想辦法 reverse-engineer。

**P2：手機 App＋LE Audio 耳機** → 適合 Proof-of-Concept、remote microphone、會議增強與非透明助聽，應以實測證明 ≤20 ms 才能升格，不宜在規格階段直接假設可達成。

Classic A2DP、未公開的 AirPods/Galaxy Buds/Sony/Bose 私有協定，以及「利用 consumer earbuds ANC microphones 直接做 HearLens processing」都應從主要產品 dependency 中排除。

## 助聽器低延遲與個人化 DSP

數位助聽器真正困難的地方，不是單純把聲音「放大」，而是同時滿足四個彼此牽制的要求：**多頻帶頻率補償、WDRC、noise/feedback management，以及極短 acoustic processing latency**。WDRC 通常在多個頻帶中獨立施加 level-dependent gain，使環境中很寬的 SPL 範圍映射到聽損使用者較窄的剩餘動態範圍。2025 年 Neural-WDRC 論文也以此為現代助聽器基本架構描述；該研究進一步指出，把一般 noise reduction 與 WDRC 串接可能使 speech/noise envelope 互相調變，因此聲音自然度不只取決於頻率增益準不準，也取決於 compressor dynamics 與 source interaction。citeturn19view0turn18search4

需要先區分幾種常被混在一起的「延遲」：

\[
T_{\text{acoustic E2E}}
=
T_{\text{ADC}}
+
T_{\text{buffer}}
+
T_{\text{filterbank}}
+
T_{\text{DSP}}
+
T_{\text{DAC}}
+
T_{\text{receiver}}
\]

其中 filter-bank 的 **group delay** 與 audio buffering 才是真正把波形整體向後移動的主要項目。WDRC 的 attack/release time 則描述**增益追蹤速度**，並不等同於整條訊號鏈的 transport delay。例如 100 ms 的 release time 不代表所有聲音都延後 100 ms；但 fast-acting compression 會更強烈地改變語音 envelope，而 slow compression 較自然卻可能犧牲短暫低音量語音的可聽度。Neural-WDRC 因而採取「estimated speech 快速 compression、estimated noise 慢速 compression、保留可控 residual noise」的設計，目的就是降低 cross-source modulation 同時保留環境自然感。citeturn19view0

對 open fitting 特別危險的是：鼓膜同時收到不經 DSP 的直接聲 \(x(t)\) 和延遲 \(\tau\) 的電子聲 \(g x(t-\tau)\)。兩者相加形成類似 comb filtering：

\[
|H(f)| = |1 + g e^{-j2\pi f\tau}|
\]

因此，即使 DSP 的頻率響應本身完全平坦，只要 \(\tau\) 改變，耳內合成聲場就會出現頻率相依的峰谷與音色改變。2022 年 open-fit 研究以 0.5–10 ms 模擬，正常聽力受試者明顯偏好最短延遲；有較輕低頻聽損的 hearing-impaired participants 也呈現相似趨勢。2025 年整合研究更將典型現代 HA 延遲描述為約 5–10 ms，並報告 ≤0.5 ms 明顯優於 ≥2 ms。citeturn17view0turn17view4

這導出 HearLens 一個很重要的設計原則：**若耳道保持開放，低頻應盡可能保留天然 direct path，而不是把全頻環境聲重新經電子鏈播放一次。** HearLens 可以主要補償使用者真正需要的頻率，例如高頻聽損者讓較低頻帶以自然直達聲為主、電子增益逐漸在較高頻進入；這不等於可以容忍數十毫秒延遲，但會降低 direct/processed overlap 所產生的 coloration。

以下是適合 HearLens 評估的 DSP 方法。延遲欄中的 FIR/STFT 數值是依 48 kHz 取樣率及標準 group-delay/frame-length 關係計算的工程值；實際產品還要加 ADC/DAC 與 buffering。

| 架構／演算法 | 典型演算法延遲 | 計算需求 | 相對功耗 | 聲質與優缺點 | HearLens 可實作性 |
|---|---:|---|---|---|---|
| **Minimum-phase IIR filter bank + per-band WDRC** | 約 <1–3 ms，可進一步最佳化 | 低 | **低** | phase 非線性但 group delay 極小；最符合助聽器超低延遲需求 | **極高；首選** |
| **Multirate / polyphase filter bank + WDRC** | 約 1–5 ms，依低頻分析深度 | 低～中 | **低～中** | 各頻段可使用不同 sample rate，以較少運算取得較窄低頻 band | **極高** |
| **短 FIR linear-phase filter bank** | 64/128/256 taps 約 **0.66/1.32/2.66 ms**；512 taps 約 5.32 ms | 中 | 中 | 相位漂亮且容易預測，但高頻率解析度需要更多 taps | **高** |
| **短時 FFT/STFT WDRC** | 64/128/256 samples 本身為 **1.33/2.67/5.33 ms**，另加 hop/buffer | 中 | 中 | 很容易做 multiband gain、NR；window 太長直接吃掉 latency budget | **高，但 frame 必須短** |
| **傳統 fast WDRC** | 本身不必加入 look-ahead；系統 delay 取決於 filter bank | 低 | 低 | 提升瞬時 soft speech audibility，但可能加強 envelope modulation | **極高** |
| **傳統 slow/dual-time-constant WDRC** | 同上 | 低 | 低 | 通常較自然；短暫低音量語音增益反應較慢 | **極高；建議作基線** |
| **Noise reduction → WDRC 串接** | 取決於 NR frame，常高於純 WDRC | 中～高 | 中 | 容易實作，但 speech/noise interaction 可能造成 modulation distortion | **高** |
| **Neural-WDRC** | 論文為 causal frame-based；實際 delay 取決於 STFT/frame implementation | **約 720 MMAC/s，2.67M parameters** | **高** | 非平穩噪音中主觀偏好優於多種 conventional compression；可控制 residual noise | 手機/NPU **可行**；HA DSP **目前風險高** |
| **Neural-WDRC 的 WDRC-Net 部分** | frame dependent | **160 MMAC/s，0.41M parameters** | 中～高 | 比完整模型低很多，但仍遠高於傳統 compressor | Prototype 可行，量產需壓縮 |

Neural-WDRC 原論文報告完整模型約 2.67M parameters、720 million MAC/s，WDRC-Net 本身約 0.41M parameters、160 million MAC/s，作者也明確指出直接部署於目前多數 hearing-aid DSP 仍有挑戰。這意味 HearLens 不宜為了「AI」而把超低延遲 hearing path 全部換成 DNN；更合理的是以 deterministic low-delay WDRC 作 always-on path，而把較重的 source separation、scene classification 或 fitting optimization 放到可選的高運算層。citeturn19view0

推薦的本地訊號流如下：

```mermaid
flowchart LR
    A[近耳麥克風] --> B[ADC / 小區塊 DMA]
    B --> C[低延遲 minimum-phase<br/>或 multirate filter bank]
    C --> D[左右耳個別頻帶增益]
    D --> E[WDRC<br/>fast / slow / dual time constant]
    E --> F[低延遲 feedback cancellation]
    F --> G[選配 NR / scene adaptation]
    G --> H[Limiter / MPO]
    H --> I[DAC / Receiver]

    J[手機 HearLens App] -. fitting parameters .-> D
    J -. compressor parameters .-> E
    J -. mode / telemetry .-> G
```

**關鍵是手機不在即時 acoustic loop 中。** 在這個架構裡，BLE/LE Audio 可以有幾十毫秒甚至更高的控制延遲而不影響主要助聽聲路；手機只下載 audiogram-derived gains、compression ratio、kneepoints、attack/release、noise mode 等參數。這是專業助聽器能同時得到低功耗、低延遲與可個人化的根本原因之一。現代助聽研究也顯示，open-fit 場景對延遲極為敏感，因此把最時間敏感的 path 保留於裝置端具有直接的聲學理由。citeturn17view3turn17view4

在聲音自然度方面，HearLens 不應只驗證 audiogram fitting error。至少還應同時控制：低延遲、鄰頻增益平滑、左右耳 phase/level consistency、compression-induced modulation、feedback canceller artifact，以及 residual environmental sound。2025 Neural-WDRC 使用 HASPI-V2/HASQI-V2 與 listening preference 評估，也說明「語音可懂度」與「聲質」應分開評估。citeturn19view0

## 藍牙與手機端即時助聽的延遲可行性

手機端架構的真正端到端延遲為：

\[
\begin{aligned}
T_\text{E2E} ={}&
T_\text{phone-mic/ADC}
+T_\text{OS input buffer}\\
&+T_\text{App DSP}
+T_\text{OS output buffer}\\
&+T_\text{codec encode}
+T_\text{transport/queue}\\
&+T_\text{codec decode}
+T_\text{earbud DSP/DAC}
\end{aligned}
\]

這就是為什麼只問「LC3 codec latency 幾 ms？」會低估問題。**codec frame duration 只是整體延遲的一部分。**

Bluetooth SIG 的 LC3 規格明確支援 **7.5 ms 與 10 ms frame interval**。LE Audio 則使用 LE Isochronous communication；Connected Isochronous Stream（CIS）為 connection-oriented 且可雙向，資料有時間有效期限，超時資料可被 flush，而 CIG/CIS 的同步延遲與 higher-layer presentation delay 用來保證左右耳或多 stream 同步播放。也就是說，LE Audio 的優點是「time-bounded、可同步、可控制可靠性」，並不是「Bluetooth 本身變成零延遲」。citeturn6view0turn5view2

Bluetooth SIG 同時將 LE Audio 的 LC3、Multi-Stream Audio 和 hearing aid support 視為核心功能；與 Classic Audio 相比，它的架構確實更適合左右耳同步、低功耗與 hearing devices。citeturn7search1

但對 HearLens 的 ≤20 ms 要求，可以做一個很直觀的下限分析。假設採用最短的 7.5 ms LC3 frame：

```mermaid
flowchart LR
    A[環境聲] --> B[手機 Mic / ADC]
    B --> C[OS capture buffer]
    C --> D[HearLens DSP]
    D --> E[LC3 frame<br/>7.5 ms]
    E --> F[LE ISO scheduling<br/>+ retransmission budget]
    F --> G[Presentation buffer]
    G --> H[耳機 LC3 decode]
    H --> I[耳機 DSP / DAC]
    I --> J[耳朵]
```

即使把 App DSP 壓到 1 ms，**單一 7.5 ms codec frame 加一次 radio/ISO scheduling 已經消耗大部分 20 ms budget**；還沒加入 microphone capture、Android/iOS audio stack、presentation buffering 與耳機 DAC。這是根據 Bluetooth timing model 的工程推論，而不是宣稱所有 LE Audio 裝置都具有固定延遲。citeturn5view2turn6view0

Android 本身可以透過 AAudio/Oboe 做 high-performance、low-latency native audio。Google 目前亦明確建議新的高效能 audio app 採用 AAudio 或 Oboe 而不是新的 OpenSL ES 設計；然而這主要最佳化 **App ↔ 本機音訊裝置** 的音訊路徑，不能消除 Bluetooth sink 端的 codec、radio 與 buffering。citeturn21view5turn14search13

以下表格因此把「文獻／產品觀察」與「HearLens 工程估算」分開看。估算值不是 Bluetooth 規格保證值，而是為 architecture selection 建立的 budget；量產前必須對指定手機×指定耳機逐一量測。

| 配置 | 主要延遲來源 | acoustic E2E 合理估算 | ≤20 ms 可行性 | HearLens 判定 |
|---|---|---:|---|---|
| **耳機／助聽器本地 DSP** | ADC + filter bank + WDRC + DAC | **0.5–10 ms 實際研究範圍** | **是** | **首選**；研究顯示 0.5 ms 對 open-fit 尤佳。citeturn17view4 |
| 手機＋有線／USB Audio＋open-ear receiver | phone capture + DSP + wired render | 約 **8–25 ms**，極度 device dependent | **有機會** | 適合作為演算法 prototype；必須實測 |
| **Classic A2DP SBC/AAC consumer path** | OS buffers + codec + BT buffering + sink | 常見實作約 **100–250 ms 級** | **否** | 排除主 hearing path；部分 A2DP 實作甚至以 150–200 ms 作一般 codec latency 觀察。citeturn15search0 |
| 專用低延遲 Classic BT／aptX-LL 類型 | proprietary codec + optimized source/sink | 約 **40–60 ms 級** | **否** | 即使很低的 A2DP 特化方案仍高於 20 ms；第三方手機支援亦不一致。citeturn15search0 |
| 一般 **LE Audio LC3 10 ms** mobile stack | capture + 10 ms frame + ISO + presentation + sink | 約 **35–80+ ms** | 通常否 | 比 A2DP 好，但不應假設符合 HearLens |
| **LE Audio LC3 7.5 ms**、高度最佳化手機＋耳機 | 7.5 ms frame + minimal buffers/ISO | 約 **25–50 ms** | 很難保證 | 可做 POC，不應作產品前提 |
| **自有 LE Audio source/sink firmware**，可控制 ISO interval／presentation buffer | 全 stack 可控 | 約 **15–35 ms** 可作為工程攻關區間 | **邊界案例** | 若一定要無線 remote-mic，可研究；仍不如 local DSP |
| 手機 App + consumer earbuds transparency | App path 與耳機 local transparency 為兩套獨立路徑 | 不可由 App 確定 | 不可保證 | 不適合做核心架構 |

Classic A2DP 的實際延遲跨度非常大。例如 Silicon Labs 的嵌入式技術資料曾展示約 30–40 ms 的特化 A2DP/SBC 實作，而一般 OS/consumer Bluetooth pipeline 往往高得多；這個落差恰好說明 **codec 名稱不能代表系統 E2E latency**。HearLens 應只認 acoustic measurement，不認 datasheet codec number。citeturn22search17turn15search0

因此，「LE Audio 能不能做手機端實時助聽？」應分成兩句回答：

**功能上：可以。** LE Audio 的架構、LC3、多 stream 和 hearing-device use case 都是正向條件。citeturn7search1turn6view0

**以第三方 App＋任意市售耳機，可靠保證 ≤20 ms：目前不應假設可以。** LE ISO 與 LC3 解決了一部分 transport 問題，但第三方 App 通常無法直接設定耳機 decoder buffer、ISO retransmission policy、controller scheduling、presentation delay 或耳機內 DSP pipeline；而這些剛好都是最後十幾到數十毫秒的重要來源。Bluetooth 規格明確存在 synchronization delay、flush/retransmission 與 presentation delay 機制。citeturn5view2

## Android、iOS 與耳機廠商的控制邊界

第三方 App 最容易踩到的誤區是把「Bluetooth 連得上」等同於「能控制耳機 DSP」。事實上這是三個完全不同的層：

**Audio transport** 決定 PCM/codec audio 怎麼送；**GATT/Accessory control** 決定產品是否提供參數 characteristic/protocol；**earbud internal DSP** 則是 ANC/transparency、microphone routing、beamforming、limiter、EQ、local sidetone 等廠商韌體。只有廠商主動公開第三層的介面，HearLens 才能真正控制 passthrough。

Android 的 `BluetoothA2dp` 是公開 API，但目前列出的功能主要是取得已連接裝置、connection state、playing state、支援 codec 類型等；它不是「寫耳機 EQ／ANC／transparency DSP」的介面。citeturn21view4

`BluetoothLeAudio` 自 API 31 起提供 LE Audio profile 公開 API，但公開 methods 同樣主要圍繞 connected devices、group ID、connection state 等 profile management；本次查閱的公開 class 沒有一般化的 `setTransparency()`、per-band gain 或 earbud-DSP control。Android 的 `BluetoothHearingAid` 亦主要公開 hearing-aid connection/profile 查詢，而不是 fitting parameters。citeturn12view1turn12view4

Generic BLE 則不同：如果 HearLens 自己的耳機或合作 ODM 願意公開 proprietary GATT service，Android BLE App 可以把 fitting parameters 寫到裝置。這正是「自有耳機＋手機 fitting App」非常可行的原因。問題不在 BLE 技術，而在 **consumer earbud manufacturer 是否公開 characteristic 與授權協定**。

Apple 的情況類似。CoreBluetooth 是 BLE peripheral/GATT 的應用框架；AVAudioSession/AVAudioEngine 管理 App audio session、input/output route 與音訊處理；ExternalAccessory 則提供與支援之 MFi accessory protocol 溝通的框架。三者都不能自動轉化成「控制 AirPods 內部 ANC/transparency/WDRC」的通用 SDK。citeturn21view0turn21view1turn21view2

Apple 確實允許使用者在系統設定中調整支援 AirPods 的 Transparency amplification、balance、tone、ambient noise reduction 等功能；但「Apple 自己的設定 UI 有這個功能」和「第三方 App 有公開 API」是不同事情。本次查閱 Apple 公開 developer frameworks 並未找到相應的通用 AirPods transparency/DSP control API。citeturn8search3turn8search7

ExternalAccessory 也不是捷徑。它的用途是讓 App 與支援 MFi accessory protocol 的配件溝通，因此只有**你自己的 MFi accessory 或與廠商協議過的 protocol**才是實用場景，不能把它當成任意 Apple/Sony/Bose/Samsung 耳機的秘密控制介面。citeturn8search9turn21view1

截至本報告研究日 **2026 年 10 月 12 日**，主要平台的實務可控性可整理如下：

| 平台／介面 | 音訊串流 | 系統音量 | 左右耳 App-side DSP | 耳機 transparency/ANC | 耳機內多頻帶 WDRC | 直接取得 ANC 外部 mic | 實務限制 |
|---|---|---|---|---|---|---|---|
| Android AAudio / Oboe | **是**，App PCM | 是 | **是，在手機端** | 否 | 否 | 否 | 最佳化本機 audio latency，但 Bluetooth latency 仍存在。citeturn21view5turn14search13 |
| Android A2DP API | 系統負責 | 間接 | App PCM 可先處理 | **否** | **否** | 否 | 公開 API 以 profile state/codec information 為主。citeturn21view4 |
| Android `BluetoothLeAudio` | 系統負責 | 系統層 | App PCM 可處理 | **無通用公開 API** | **無** | 否 | 公開 API 主要為 profile/group/connection 管理。citeturn12view1 |
| Android `BluetoothHearingAid` | 系統負責 | 系統層 | 有限 | **無通用 fitting API** | 無 | 否 | 公開 class 主要為 hearing-aid profile connection state。citeturn12view4 |
| Android Generic BLE GATT | 否，通常為 control/data | 可寫**自有協定** | 可 | **只有廠商 characteristic 有公開才可** | 同左 | 同左 | **HearLens 自有硬體的推薦控制介面** |
| iOS AVAudioSession / AVAudioEngine | **是** | route/system | **是，在 App audio path** | 否 | 否 | 否 | 不等於 AirPods firmware API。citeturn21view2 |
| iOS CoreBluetooth | BLE GATT | 自有協定可 | 可 | 只有 accessory 公開 GATT 才可 | 同左 | 同左 | 不提供任意 system Bluetooth audio DSP control。citeturn21view0 |
| iOS ExternalAccessory | MFi protocol | accessory-defined | 可 | accessory-defined | accessory-defined | accessory-defined | 需支援 MFi accessory protocol。citeturn8search9turn21view1 |
| Apple AirPods | system audio | 是 | App-side 可 | 使用者/OS **可調** | 第三方無公開通用控制 | **否** | Apple 有系統 Transparency controls，但不是第三方 DSP SDK。citeturn8search3turn8search7 |
| Samsung Galaxy Buds | system audio | 是 | App-side 可 | Samsung first-party app 可 | 未找到公開通用 SDK | 未找到 | Samsung Developer 目前也將舊 Professional Audio SDK 列為 retired。citeturn21view3 |
| Sony consumer headphones | system audio | 是 | App-side 可 | first-party App 可 | **未找到公開通用 earbud DSP SDK** | 未找到 | 在取得正式 partner SDK 前應視為不可控 |
| Bose consumer earbuds | system audio | 是 | App-side 可 | first-party App 可 | **未找到公開通用 earbud DSP SDK** | 未找到 | 同樣不應依賴 undocumented commands |

因此，對 Sony/Bose 等項目，最嚴謹的工程表述不是「永遠不可能」，而是：

> **截至 2026-10-12 未找到可作為通用第三方產品 dependency 的公開 earbud DSP-control SDK；在廠商提供正式 partner/NDA SDK 並證實可操控 microphone passthrough、latency、per-ear gain 前，architecture review 應將該能力視為不存在。**

這個判定方式也適用 Apple 與 Samsung。Reverse-engineering first-party app 的 BLE/private commands 可能在單一 firmware version 暫時可用，但 API 隨 firmware 改變、配對認證、加密、App Store policy、授權與相容性風險都使其不適合作為醫療／assistive product 的核心 dependency。

另外，「左右耳補償」要區分兩種情況。HearLens 在**手機輸出的 stereo PCM** 上做不同 L/R gain 或 EQ 是可行的；但這只影響**從手機播放的串流音訊**。它不會改變耳機自己的 transparency microphone → local DSP → speaker 路徑。若產品需求是「左耳 2 kHz +8 dB、右耳 +3 dB，且直接作用於環境 passthrough」，就必須取得 earbud local DSP fitting control。

## 耳機本地 DSP 不可控時的替代架構

在「不增加額外麥克風」與「不封閉耳道」兩個條件下，可行選擇仍有數種，但要先接受一個物理限制：**只要環境聲是由手機麥克風收音，再經 Bluetooth 回耳朵，Bluetooth latency 就沒有被解決。** 換成骨傳導或 open-ear speaker 可以解決 occlusion，卻不會解決無線 transmission delay。

以下評估中的「近耳麥克風」是利用耳機已存在的麥克風，因此不增加實體 mic；問題是能否從公開 API 取得它。

| 替代設計 | 額外 mic | 封耳 | 延遲潛力 | 音質／助聽價值 | 關鍵障礙 | 評價 |
|---|---|---|---|---|---|---|
| **手機 mic → App WDRC → Bluetooth earbuds** | 否 | 可選 open earbuds | 差 | 可快速驗證演算法 | BT latency、手機距離、direct/delayed mixing | **POC 可，產品主路徑不建議** |
| 手機 mic → App → **USB-C/有線 open-ear receiver** | 否 | 否 | 中～佳 | 移除 BT 最大不確定性 | 配戴線材、手機 OS capture latency | **很好的演算法驗證平台** |
| consumer earbud microphone → App → earbud | 否 | 視產品 | 理論上可較好 | mic 位置理想 | 大多只公開 telephony mic，不公開 raw transparency mic | **高度平台依賴** |
| **自有 open-ear earhook + 原有內建 mic + local DSP** | 否，mic 為產品本身既有 | 否 | **最佳** | 可做到 bilateral fitting/WDRC/AFC | 需要硬體開發 | **首選產品架構** |
| 骨傳導 transducer + 手機 mic | 否 | **完全開放** | 若 BT 則差；wired 較佳 | 保留環境 awareness | 高頻效率、定位、振動感；BT 問題仍在 | **特殊族群／次要路線** |
| 骨傳導＋local mic/DSP | 裝置原有 mic | 否 | **佳** | 可低延遲 | 需自有硬體，非所有感音性聽損適合 | 特殊 indication 可行 |
| open-ear speaker + **direct acoustic mixing，只補高頻** | 裝置既有 mic | 否 | **佳** | 自然感高、降低低頻 comb filtering | 必須精準控制 crossover/feedback | **非常值得 HearLens 採用** |

骨傳導尤其不能被視為「感音性聽損的萬用替代」。Bone conduction 是繞過外耳／中耳的傳導路徑，因此對傳導性、中耳結構問題等場景特別重要；但它最終仍刺激 cochlea，不能自動恢復 sensorineural cochlear deficit。本質上它解決的是傳導方式與 open-ear comfort，而不是 WDRC、SNR 或 neural coding 本身。citeturn22search3

**最值得研究的無封耳方案其實是 open-ear local augmentation，而不是 phone streaming。** HearLens 可以保留天然低頻 direct sound，局部補強中高頻，利用非常短的 local processing delay 讓電子聲與直達聲較自然地相加。這比把所有環境音先收到手機再「重播」到耳邊更接近 hearing-aid acoustic architecture，而近年的 open-fit latency 研究正好支持這種方向。citeturn17view0turn17view4

「利用耳機自己的近耳麥克風」看似最誘人，但 consumer TWS 通常有多顆 feed-forward/feed-back/voice microphones，App 能看到的卻常只有被 OS 選為通訊 input 的單一或處理後訊號；內部 ANC/transparency microphone buses 並不等於公開 audio input channels。因此要把這條路列為 **discovery experiment**，而不能在產品架構圖上先假定可取得。

若使用手機 mic 或 externalized open-ear speaker，還有一個容易低估的問題：**acoustic feedback / echo**。若 HearLens output 又被 microphone 收回，會形成：

\[
x[n]\rightarrow G(z)\rightarrow speaker\rightarrow H_\text{acoustic}(z)
\rightarrow mic\rightarrow G(z)
\]

增益足夠高時會 howling；即使未振盪，也會產生 coloration。因此需要 adaptive feedback cancellation／AEC。延遲敏感的 HearLens 不適合用很長的 frame-based suppressor，應優先採 sample/block-level adaptive filtering、phase decorrelation 或局部 notch，並限制 high-gain bands。若只是通話 echo cancellation，長 frame 尚可；若放在 open-fit live hearing path，任何額外 frame 都必須進入 ≤5 ms latency budget。

另外，手機麥克風的空間位置本身就是音質問題。人在桌上放手機、口袋放手機和手持手機時，talker-to-mic SNR、HRTF、遮蔽及 reverberation 全部改變，所以「依 audiogram 精準地在手機端做 EQ」不代表抵達鼓膜的頻譜也精準。這也是近耳 microphones 對 hearing assistance 的價值所在：不只是延遲較低，也因聲學 transfer path 比較穩定。

因此，若 HearLens 暫時不能做自有耳機，最合理的研發順序是：

1. **手機 mic + wired/USB open-ear transducer**：驗證 audiogram fitting、WDRC、NR、主觀聲質。
2. **同一演算法移入自有/ODM local DSP prototype**：驗證 0.5–5 ms hearing path。
3. **最後才把 LE Audio wireless remote-mic 作獨立模式加入**，而不是反過來用 Bluetooth prototype 定義核心產品。

## 一頁式技術決策摘要與開發路徑

| 技術路徑 | ≤5 ms local hearing | ≤20 ms 保證 | 個人化 L/R WDRC | 不封耳 | 可由 HearLens 完整控制 | 開發難度 | 主要風險 | 建議優先級 |
|---|---:|---:|---:|---:|---:|---:|---|---|
| **自有／ODM open-ear wearable：near-ear mic + local DSP** | **可** | **可** | **完整** | **可** | **完整** | 高 | 硬體、聲學 feedback、量產、法規 | **P0 — 主架構** |
| **ODM/TWS + 正式 DSP/firmware SDK** | 視 SDK/SoC | 可能 | 可能完整 | 可 | 高 | 中～高 | vendor lock-in、SDK 權限不足 | **P1 — 積極洽談** |
| Android/iOS App + **LE Audio LC3** consumer earbud | 否／極難 | **不可預先保證** | App-stream 可 | 可 | 低 | 中 | OS/earbud buffering、API 不可控 | **P2 — POC/remote mic** |
| 手機＋wired/USB open-ear output | 可能 | **可能** | App 端完整 | **可** | 高 | 低～中 | 配戴體驗、不是真正 TWS | **P1 — 最佳研究平台** |
| Classic A2DP consumer earbuds | 否 | **否** | App-stream 可 | 可 | 低 | 低 | 典型 E2E 過高 | **排除** |
| AirPods 第三方控制 transparency DSP | 未知 | 不可保證 | **無公開 local fitting API** | 視型號 | **低** | 表面低 | proprietary API | **排除 dependency** |
| Galaxy Buds 第三方 local DSP | 未知 | 不可保證 | 未找到通用公開 SDK | 視型號 | 低 | 表面低 | proprietary；Samsung 舊 Professional Audio SDK 已 retired。citeturn21view3 | **排除 dependency** |
| Sony/Bose consumer earbuds private control | 未知 | 不可保證 | 未找到通用公開 SDK | 視型號 | 低 | 表面低 | private protocol/firmware change | **排除 dependency** |
| 骨傳導 + phone Bluetooth path | 否 | 通常否 | App 端可 | **是** | 中 | 中 | BT delay＋高頻/空間音質 | **P3 — 特殊用途** |
| 骨傳導 / open-ear + **local DSP** | **可** | **可** | 完整 | **是** | 完整 | 高 | transducer/acoustic limits | **P1–P2** |

從 architecture risk 的角度，HearLens 應把需求文件寫成：

> **即時環境助聽功能不得依賴任何未公開的耳機 DSP API。所有影響 acoustic E2E latency、per-ear gain、WDRC、feedback stability 與 maximum output 的元件，必須由 HearLens 或契約合作方掌握。**

這比指定「一定使用 Bluetooth」更重要。Bluetooth 應該是 **control plane 與 media/remote-mic plane**；local acoustic assist 則是 **real-time plane**。

推薦的產品分層可以是：

```mermaid
flowchart TB
    subgraph Earwear["HearLens Earwear：Real-Time Plane"]
        M1[L/R 近耳麥克風]
        DSP[Low-delay DSP<br/>Filter bank + WDRC + AFC]
        RX[Open-fit / Open-ear Receiver]
        M1 --> DSP --> RX
    end

    subgraph Phone["HearLens App：Control / Intelligence Plane"]
        FIT[Audiogram / fitting]
        AI[Scene analysis / optional AI]
        LOG[Telemetry / personalization]
    end

    FIT -. BLE control .-> DSP
    AI -. Slow parameter updates .-> DSP
    DSP -. Metrics .-> LOG

    PHONE_MIC[手機麥克風] --> REMOTE[Remote-mic mode]
    REMOTE -. LE Audio / wireless<br/>非 primary hearing loop .-> DSP
```

這個設計把最嚴格的 latency SLA 與變化最大的手機/Bluetooth ecosystem 分離。LC3/LE Audio 仍非常有價值：它可以負責手機媒體、電話、remote mic 或未來 Auracast/hearing-access use cases；只是它不再決定使用者聽到自己聲音與周遭直接聲的 timing。LE Audio 原本就以低功耗音訊、多 stream 與 hearing aid applications 為重要設計目標。citeturn7search1turn6view0

演算法層則建議採 **兩級架構**：

**Always-on real-time core：** 8–24 bands minimum-phase/multirate filter bank、NAL-like prescription mapping、自訂 WDRC、MPO/limiter、AFC、低成本 spectral NR。這一層目標 acoustic E2E **≤5 ms，最好 ≤2–3 ms**。

**Optional intelligence layer：** scene classifier、DNN denoising、speech/noise separation、Neural-WDRC 類方法。它可以低頻率更新核心 DSP parameters，或者只在使用者明確啟動「Speech Focus」時加入。這樣不會因 720 MMAC/s 等重模型運算，把整個 always-on hearing path 的功耗與 latency 拉高。Neural-WDRC 的研究結果顯示 DNN 路徑值得長期研究，但作者本人也指出完整 2.67M/720-MMAC/s 模型對一般 hearing-aid DSP 仍具有部署挑戰。citeturn19view0

最後，在 procurement/RFP 階段，任何候選 earbud/ODM 至少必須在簽約前回答以下四個問題：是否能取得**原始或低處理延遲的近耳 microphone signal**；是否能在裝置端施作左右耳獨立 multiband gains/WDRC；是否能保證 acoustic-in→acoustic-out latency；以及 firmware/API 是否有量產產品等級的版本承諾。只回答「支援 LE Audio」並不足夠。

## 一頁式實驗驗證計畫與最終建議

HearLens 不應用軟體 timestamp 估算 latency，而應以**同一時間基準測量 acoustic stimulus 與耳機實際 acoustic output**。Android/iOS audio timestamp 可以用於分解問題，但真正 acceptance criterion 應是 acoustic E2E。Bluetooth 的 presentation delay、buffering 與耳機內 DSP 都可能不存在於 App timestamp 中；LE Isochronous 規格本身也將 synchronization/presentation timing 視為端到端 rendering 的一部分。citeturn5view2

推薦實驗平台至少包含 HATS/KEMAR 或 IEC 60318-4 類 ear simulator、校正 reference microphone、雙通道以上量測介面／Audio Precision 等級 analyzer、示波器、Bluetooth protocol analyzer、功耗分析器，以及涵蓋不同 SoC 的 Android/iPhone test matrix。演算法聲質則使用 calibrated loudspeaker array 或至少單一 reference speaker，在 45/65/80 dB SPL 與安靜、stationary noise、babble、transient noise 等條件測試。近年的 Neural-WDRC 工作即同時採 objective intelligibility/quality metrics 與 listening preference，而 open-fit delay 研究則顯示單純 frequency-response measurement 無法取代 perceptual validation。citeturn19view0turn17view4

### 一頁式實驗驗證計畫

| 測試項目 | 儀器／環境 | 量測方法 | 主要輸出 | 建議接受標準 |
|---|---|---|---|---|
| **Acoustic E2E latency** | reference speaker、測試 mic、ear simulator/HATS、同步 ADC | 播放 click／MLS／chirp；stimulus mic 與 ear-output mic 同時錄製；cross-correlation 求延遲 | median、p95、p99 latency | **local assist：median ≤5 ms、p95 ≤8 ms；stretch goal ≤2–3 ms** |
| **Phone → Bluetooth E2E latency** | 同上＋Android/iPhone matrix | phone mic 接收 acoustic impulse，測耳機 acoustic output | 各手機×耳機×codec distribution | HearLens realtime mode **p95 ≤20 ms**；達不到則只能列 remote-mic/non-transparent mode |
| **Latency jitter** | 同一測試連續 1,000+ 次 | 長時間 impulse train/cross-correlation | SD、p95-p50、outliers | 建議 **p95–p50 <2 ms**；不可有明顯 buffer re-sync |
| **LE Audio timing decomposition** | Bluetooth LE protocol analyzer | 對照 App timestamp、LC3 frame、ISO event、presentation time | capture/encode/ISO/render 分項 | 找出 >2 ms 非必要 buffer 並逐項消除 |
| **多頻帶 fitting accuracy** | ear simulator／REM system | 50/65/80 dB SPL speech-like stimulus；比較 target insertion gain | 各頻帶 gain error | 主要 fitting bands **±3 dB**；內部 R&D stretch **±2 dB** |
| **WDRC input/output curve** | calibrated acoustic source | 40–90 dB SPL stepped/swept levels | CR、kneepoint、attack/release behavior | 與 fitting model target 相符；左右耳可獨立設定 |
| **Open-fit comb filtering** | HATS/open fixture | 分別測 0.5/2/5/10/20 ms artificial delay | frequency ripple、HASQI、偏好 | 以 0.5–2 ms 為 reference；HearLens 不應比 5 ms condition 顯著惡化 |
| **自己聲音自然度** | 真人／own-voice recorded protocol | 0.5/2/5/10/20 ms AB/paired comparison | preference、tonality、own-voice rating | HearLens 版本顯著不劣於 ≤5 ms reference；短延遲研究可作基準。citeturn17view4 |
| **語音時間線索** | calibrated speech set | VOT/consonant discrimination | psychometric crossover/slope | 不得出現類似 8 ms condition 的顯著 VOT distortion；2024 研究可作警戒基準。citeturn17view3 |
| **Speech-in-noise** | HATS＋speaker/noise array | quiet、SSN、babble、transient noise；多 SNR | HASPI-V2、speech recognition | 個人化處理相對 unaided／linear amplification 有預先定義 improvement |
| **Sound quality** | 同上 | HASQI-V2＋AB preference | objective＋subjective | 不以 intelligibility gain 犧牲明顯自然度；Neural-WDRC 文獻亦採 quality/preference 驗證。citeturn19view0 |
| **Acoustic feedback margin** | 真人/HATS，多配戴位置 | 逐步提高 prescribed gain，移動手掌/電話/帽子 | stable added gain、howling incidence | 日常姿勢無 audible oscillation；安全 margin 另依產品規格制定 |
| **左右耳同步** | bilateral HATS channels | 同一 impulse 比較 L/R arrival | interaural timing mismatch | HearLens DSP path 建議 **<0.5 ms**；任何 adaptive process 不應破壞 spatial cues |
| **功耗** | Otii/Joulescope 類 power analyzer | idle、assist、NR、DNN、BT streaming 分別量測 | mW、mAh/h | DSP 新增功耗控制在整機平均 power budget 的 **≤20%**；最終依 battery Wh/目標續航反推 |
| **熱與長時間穩定性** | thermal logger、8–12 h playback | sustained assist mode | temperature、dropout、latency drift | 無 thermal throttling；latency p95 不隨時間明顯上升 |
| **API/firmware robustness** | 多 firmware、多 OS versions | OTA 前後 regression | feature availability | **任何核心助聽功能不得依賴 undocumented command** |
| **使用者 field test** | 輕～中度聽損 cohort | open-fit daily use，短／長 delay crossover | preference、own voice、comfort、speech | 以 short-delay condition 為 non-inferiority/superiority target |

特別值得先做一個非常便宜、卻能決定整個 architecture 的 **Latency Shootout**：固定一支手機與同一 HearLens WDRC，依次測「phone speaker/有線 output」、「USB-C open-ear」、「A2DP SBC/AAC」、「LE Audio LC3」、「自有 local DSP prototype」。所有方案使用同一 acoustic click、同一 reference mic、同一 ear simulator，以 acoustic cross-correlation 量測。這個實驗會立刻回答「瓶頸究竟是 HearLens DSP 還是 Bluetooth/OS」，而不是花數月嘗試從程式碼優化 1 ms，最後才發現耳機 buffer 有 50 ms。

第二個決定性實驗是 **Delay Perception Ladder**：以同一 open-ear transducer，人為設定 0.5、2、5、10、20、40 ms，進行 speech、music、own-voice 與日常環境聲 AB/paired comparison。這可以直接建立 HearLens 自己目標族群的 latency tolerance curve，而不是只套用一般 audio/gaming latency 標準。2022–2025 的 open-fit 文獻已顯示，0.5 ms 相對 2–10 ms 可產生可測量的 preference difference，因此這不是過度工程化。citeturn17view0turn17view4

第三個實驗應是 **Vendor Capability Gate**。拿 AirPods、Galaxy Buds、Sony、Bose 與一款可修改 firmware 的 ODM prototype，各自測試 App 是否能取得：raw near-ear microphones、transparency enable/gain、L/R independent EQ、per-band WDRC、local path latency、firmware-stable control。只要任一核心能力需要 undocumented protocol，就把該產品標為「demo only」。Android 公開 A2DP/LE Audio/Hearing Aid APIs 的範圍並未提供上述一般化 DSP fitting control，而 Apple 公開框架亦沒有形成 AirPods internal-DSP API，因此這個 gate 很可能會很早排除大多數品牌 consumer earbuds。citeturn21view4turn12view1turn12view4turn21view0turn21view1turn21view2

**最終技術判斷：**

HearLens 若定位為真正的「個人化即時助聽」，其技術核心不應是「一個把手機變成助聽器的 Bluetooth App」，而應是**一個由手機設定、但在耳側執行的 low-latency hearing platform**。這項區別直接決定產品能否同時做到 open-ear、自然自己聲音、多頻帶 WDRC、左右耳個人化與穩定的 <20 ms——更理想是 <5 ms——聲路。

現代 hearing-aid evidence 顯示，open-fit 的聲音自然度在 5–10 ms 已不是沒有代價；0.5 ms 級處理在偏好與自己聲音上具有明顯優勢，而且 8 ms 已能改變語音 VOT perception。citeturn17view3turn17view4 因此 **HearLens 的 20 ms 規格應視為 phone/remote-mic mode 的最高容忍線，而 local hearing mode 的產品設計目標應降至 ≤5 ms。**

LE Audio 值得採用，但應使用在正確的位置：LC3 7.5/10 ms、LE Isochronous Channels、Multi-Stream Audio 與 hearing aid support 使它明顯比 Classic Audio 更適合作為下一代無線介面；然而 ISO synchronization、retransmission/flush 與 presentation delay 仍代表它是一套「有明確 timing semantics 的無線音訊系統」，而不是零延遲 wire replacement。citeturn6view0turn5view2turn7search1

因此，最值得投資的 HearLens 技術組合為：

**open-ear acoustics + near-ear microphones + local minimum-phase/multirate DSP + multiband WDRC + low-latency feedback cancellation + bilateral fitting + BLE parameter control；LE Audio 則作為 streaming/remote-mic plane。**

至於 Neural-WDRC、source separation 等先進 AI 技術，應作為第二階段能力：其 2025 年研究在非平穩噪音中的客觀指標與使用者偏好均具吸引力，但 2.67M parameters／約 720 MMAC/s 的完整模型仍不適合作為 HearLens 第一版 always-on ultra-low-power hearing core。citeturn19view0

換句話說，對 HearLens 而言最重要的 architecture decision 不是「A2DP 還是 LC3」，而是 **「即時 acoustic loop 究竟在手機，還是在耳朵旁邊？」**。在 ≤20 ms，尤其是 open-ear 希望達到 ≤5 ms 的需求下，研究證據、Bluetooth timing model 與目前 Android/iOS API 邊界都指向同一答案：**即時核心應在耳側；手機負責智慧與控制。**