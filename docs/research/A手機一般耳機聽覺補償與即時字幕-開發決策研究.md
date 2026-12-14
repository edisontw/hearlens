# 手機＋一般耳機聽覺補償與即時字幕：開發決策研究

## 執行結論與 Web MVP 邊界

這個專案最重要的結論不是「手機可以模仿助聽器」，而是要把三個能力拆開看：

1. **字幕／溝通輔助**：現在就非常適合做，而且最適合先做 Web MVP。
2. **Audiogram-aware hearing DSP**：技術上 Web 可以做 multiband EQ、WDRC、limiter，但「算得出 gain」和「知道耳膜實際收到多少 dB SPL」是兩件完全不同的事。
3. **可被信任的個人化 hearing compensation**：瓶頸不是 DSP 算法，而是 **input SPL calibration、耳機 output calibration、audio routing、latency、background lifecycle、real-ear uncertainty 與安全邊界**。這些因素使「任意手機＋任意耳機＋瀏覽器」目前不適合作為具有醫療可信度的 hearing-aid replacement。NAL-NL2 與 DSL v5 都是以可聽度、語音理解與舒適響度為核心的非線性 prescription framework，而不是單純把 audiogram 的 hearing loss 數字加回去；DSL v5 也明確包含成人處方。citeturn1search0turn1search4turn2search5

因此，我會把產品架構明確切成三層：

| 層級 | 定位 | 建議 |
|---|---|---|
| **Caption Assistant** | 即時字幕、最近 15–30 秒、剛剛說什麼、手機靠近說話者 | **立即做 Web MVP，跨裝置** |
| **Experimental Hearing DSP** | audiogram profile、multiband EQ、WDRC、limiter | **Web 可做，但只在 foreground；標示 experimental** |
| **Calibrated Hearing Compensation** | 已知 SPL、指定硬體、可靠 routing、screen-off/background、Bluetooth/USB 控制 | **應進 Native，且進入醫材／臨床驗證思維** |

NAL-NL2 的公開論文足以理解其設計目標、成人調整及主要 prescription 邏輯；DSL v5 的公開文獻也詳細說明 multi-stage input/output 與成人 target。但我不建議把「從論文重建出的 implementation」直接視為與臨床 fitting software 數值完全等價。比較安全的工程策略是：**研究原型可 reimplement，之後建立 golden audiogram cases，與可信臨床 fitting reference 的 target output 做 numerical parity test**。成人 DSL v5 實際 fitting 的研究顯示，中等輸入下多數耳朵可在 ±5 dB target 內，但 hearing loss 大於約 85 dB HL、陡降型 hearing loss 與 venting 會增加誤差，也說明 severe loss 不適合用簡化 consumer path 處理。citeturn2search5turn2search14

**Web MVP 最應停止的地方**是：不要承諾任意耳機上的絕對 SPL 準確度；不要依賴 browser 做 screen-off/background hearing；不要把 Bluetooth 當低延遲透明 hearing path；不要宣稱在未經 output calibration、real-ear verification 的硬體上已完成「clinically fitted hearing aid」。Web Audio 確實能在 audio-rendering thread 以 AudioWorklet 做自訂 DSP，而且 processing quantum 通常是 128 frames；但 128 frames 只是 DSP block size，不等於 microphone-to-ear 總 latency。citeturn18search0turn18search8

我的產品優先順序會是：

**第一版的殺手功能不是「普通耳機變助聽器」，而是「手機靠近聲源＋非常快的台灣華語字幕＋剛剛說什麼＋可選擇的低風險聽覺補償」。**

這個定位同時有最大的實用價值、最小的聲學安全風險，以及最清楚的 Web MVP 邊界。

## Audiogram 到實際補償、WDRC 與安全輸出

### Audiogram 不能直接變成 EQ gain

假設每耳輸入：

\[
H_e(f)=\{250,500,1000,2000,4000,8000\ {\rm Hz}\}
\]

單位是 dB HL，`e = L/R`。錯誤的做法是：

> 2 kHz loss = 40 dB HL → EQ +40 dB。

NAL-NL2 的設計是最大化 speech intelligibility、同時控制總體 loudness；DSL v5 則依輸入 level 建立 audibility 與舒適響度 target。兩者本質都是 nonlinear prescription，而不是 hearing-loss replacement gain。citeturn1search0turn1search4turn2search5

比較正確的 implementation pipeline 是：

\[
\text{Audiogram dB HL}
\rightarrow
\text{Prescription}
\rightarrow
G(f,L)
\rightarrow
\text{WDRC target I/O}
\rightarrow
\text{headphone transfer correction}
\rightarrow
\text{output limiter}
\]

其中 \(L\) 是輸入 speech level。

對每一耳分別計算：

\[
G_{L}(f,L),\qquad G_{R}(f,L)
\]

**左右耳從 audiogram、WDRC、MPO 到 user fine-tune 都必須完全獨立。**只有 timing、overall processing latency 等應盡可能維持雙耳一致，避免額外破壞 binaural cues。

250、500、1k、2k、4k、8k Hz 中間點應在 **log-frequency axis** 內插，而不是在線性 Hz 軸。例如可以：

\[
x=\log_2 f
\]

後對 threshold／prescription target 做 interpolation。真正 filterbank 可以比 audiogram 頻點多，例如 6–8 個 bands；不需要把「6 個 audiogram 頻率」誤認成只能有 6 個 DSP band。

### 最適合實作的是 target I/O，而不是手工 compression ratio

建議 prescription engine 對每個 frequency band 產生至少三個 target：

\[
G_b(50),\quad G_b(65),\quad G_b(80)
\]

也就是 soft、medium、loud speech 的 gain target。NAL-NL2／DSL 類 fitting 的價值正是在於 gain 隨 input level 改變，而不是一條固定 EQ。DSL v5 的設計本身即為 multi-stage input/output prescription；成人 target 相較兒童也有不同設定。citeturn2search5turn2search7

由此直接形成：

\[
O_{50}=50+G_{50}
\]

\[
O_{65}=65+G_{65}
\]

\[
O_{80}=80+G_{80}
\]

然後在 `(50,O50) → (65,O65) → (80,O80)` 之間做 piecewise input-output curve。

有效 compression ratio 可從 target 自動推導：

\[
CR=\frac{\Delta Input}{\Delta Output}
\]

這比先硬編：

> CT = 50 dB SPL、CR = 2.4:1

再想辦法逼近 prescription 更合理。

因此 **compression threshold 最好是 prescription-derived，而不是 universal constant**。在沒有完整 reference implementation 的 prototype 裡，可以使用約 45–55 dB SPL 的 knee 作為工程起點，但必須把它當作可驗證參數，而不是 NAL-NL2 本身的規定。

### 幾個 bands 比較合理

研究比較 3、6、12、22 compression channels 時，增加 channel 數並沒有自動改善 speech recognition；過多 channels 配合快速 compression 反而可能減少 spectro-temporal contrast。該研究所比較的 fast setting 約為 10 ms attack / 100 ms release，slow setting約為 50 ms / 3000 ms，也顯示 channel 數與 compression speed 是交互問題。citeturn3search16

因此第一版我建議：

| 參數 | MVP 建議 | 理由 |
|---|---:|---|
| WDRC bands | **6–8** | 足以表現 audiogram slope，又不會先付出 16–32 band 的 CPU、phase、tuning 複雜度 |
| Target levels | **約 50 / 65 / 80 dB SPL** | 建立 soft / conversational / loud target grid |
| Attack | **10–20 ms 起始值** | 能抑制突發 loud input，又不需極度快速 compression |
| Release | **約 300–1000 ms 起始值** | 降低 pumping；應 A/B 測試 |
| Gain smoothing | 頻率與時間皆做 | 避免 band boundary artifact |
| Limiter | **所有 processing 之後** | speech enhancement 或 EQ 都不能繞過安全限制 |

這些 attack/release 數字是**建議的工程起始區間，不是 NAL-NL2/DSL 的固定參數**；應以 hearing-impaired listener test 決定，而不是只看 waveform。現有 channel/compression-time 實驗也不支持「越快、越多 band 必然越好」。citeturn3search16

### Loudness recruitment 是為何不能「loss 幾 dB 就補幾 dB」

Cochlear sensorineural loss 常伴隨 usable dynamic range 壓縮，因此 soft sound 需要較大 gain，而 loud sound 需要顯著較少 gain。這正是 WDRC prescription 的核心；NAL-NL2 會兼顧 intelligibility 與 overall loudness，DSL v5 亦包含避免 uncomfortable loudness 的目標。citeturn1search0turn2search5

所以：

\[
G(50)>G(65)>G(80)
\]

通常比固定 gain 合理。

這也代表 user fine-tuning 最好不是「每 band ±20 dB」。應提供像：

- 「聲音太小／剛好／太大」
- 「人聲太悶／剛好／太尖」
- 「小聲聽不到」
- 「大聲太刺激」

然後轉換成有界的 target adjustment。

我會把使用者可調範圍限制在例如 **overall ±6 dB、spectral tilt 小幅調整**；MPO 不允許一般 UX 隨意往上推。

### Conductive、sensorineural、mixed 不應只靠 air audiogram 猜

只有 air-conduction audiogram 不足以安全判定 conductive、sensorineural 或 mixed hearing loss。真正的 classification 需要 bone conduction、air-bone gap 與臨床 assessment。

因此產品邏輯最好是：

| Hearing loss | 自行 fitting 策略 |
|---|---|
| 穩定、雙側 mild–moderate SNHL | **主要 self-fit target population** |
| Conductive | 不自行發明另一套 EQ；優先專業／醫療 evaluation |
| Mixed | prescription 可研究，但列入 professional-fitting path |
| 明顯 asymmetric / unilateral | 不把它當單純左右耳 gain 問題 |
| Severe / profound | **排除 self-fitting MVP** |

美國 FDA 的 OTC hearing-aid framework 本身就限於 **18 歲以上、自覺 mild-to-moderate hearing loss 的成人**；severe/profound loss 應進 prescription/professional pathway。這不是台灣法規門檻，但非常適合拿來當本專案的保守 safety boundary。citeturn3search9

### dB HL、dB SPL、耳機輸出是整個專案最重要的 calibration 問題

`dB HL` 並不是耳膜位置的 absolute dB SPL。

Audiometry 的 hearing level 是依標準 reference hearing thresholds 與指定 audiometric transducer 建立的量；IEC 60645-1 定義 audiometer 與標準 hearing-threshold reference 的關係。citeturn0search3

因此不存在：

\[
dB SPL = dB HL + \text{一個固定常數}
\]

可適用所有頻率、所有耳機。

實際 pipeline 至少有：

\[
\text{Audiogram HL}
\rightarrow
\text{prescribed ear-level target}
\]

以及另一條完全獨立的工程 calibration：

\[
\text{PCM dBFS}
\rightarrow
\text{phone/DAC}
\rightarrow
\text{headphone}
\rightarrow
\text{coupler / ear simulator SPL}
\]

更麻煩的是 WDRC input level 也要知道：

\[
\text{environmental SPL}
\rightarrow
\text{phone microphone}
\rightarrow
\text{ADC/browser processing}
\rightarrow
dBFS
\]

所以要真正說「50 dB SPL input 用 G50、80 dB SPL input 用 G80」，**手機 microphone 本身也要有 acoustic input calibration**。

只把 browser 的 AGC 關掉，不會神奇地使 `-24 dBFS = 65 dB SPL`。

這是本計畫的一個非常關鍵的設計發現：**output calibration 只是問題的一半；WDRC 若要遵循 prescription input levels，input calibration 同樣必要。**

### 一般耳機可以做到多少 REAR / REIG

臨床 hearing-aid fitting 的理想驗證是 real-ear measurement，而不是「DSP graph 看起來正確」。DSL 成人 fitting 研究用 fit-to-target 差異來判斷實際配戴結果，也顯示 venting、loss severity 等會造成 target deviation。citeturn2search14

在本產品中應把術語嚴格區分：

- **REAR**：真實耳道中、助聽狀態下的 SPL response。
- **REIG / insertion gain**：真實配戴狀態相較 unaided condition 的實際 gain。
- **digital filter gain**：只是 app 裡 DSP 加了多少 dB。

後者絕對不能標成 REIG。

普通耳機環境可做的是：

**實驗室：**人工耳／ear simulator 測「device output response」。

**研究受試者：**用 probe microphone 真正測 REAR，再與 prescription target 比較。

**一般使用者手機 alone：**只能得到 **estimated fitting**，無法知道 individual ear-canal acoustics，因此不應宣稱已做 real-ear verification。

### 是否可以 audiogram initial fit 再讓使用者微調

**可以，而且我建議這樣做；但條件是限定 population 與 output。**

安全模式應是：

\[
\text{Prescription initial fit}
\rightarrow
\text{conservative gain}
\rightarrow
\text{slow ramp-up}
\rightarrow
\text{bounded user fine tuning}
\]

而不是：

\[
\text{audiogram}\rightarrow
\text{full target gain immediately}
\]

對未校準耳機，建議甚至把 hearing DSP 分成兩種狀態：

**Calibrated mode**：已知 phone/headphone matrix，可做 absolute-output ceiling。

**Uncalibrated mode**：只能稱「personalized frequency shaping」，限制額外 gain，不能宣稱 MPO 已按 dB SPL 保證。

FDA OTC 規範的最高 output ceiling 可達約 111 dB SPL，若具有符合條件的 input-controlled compression 則可到更高的法規上限；但那是**法規 maximum ceiling，不是你應該採用的正常 design target**。citeturn3search23

工程上應使用更保守、經 calibration 的 maximum output，並把 limiter 放在：

> EQ → WDRC → noise reduction → makeup gain → **final calibrated limiter** → output

若耳機沒有 absolute calibration，**軟體 limiter 只能保證 dBFS 不 clipping，不能保證耳膜端的 dB SPL 安全。**

## 手機、耳機、延遲與麥克風位置

### 第一版應只支援指定耳機

答案是 **是，而且最好連手機型號一起形成 supported-device matrix**。

「同一個 PCM signal」透過不同 consumer headphones 並不代表相同 frequency response 或 SPL。更重要的是 microphone sensitivity、OS volume、DAC、Bluetooth codec/DSP、fit leakage 都會加入變異。

因此產品資料庫最好不是：

> AirPods = calibration X

而是：

> phone model + OS + output route + headphone model + volume state → calibration profile

對 wired USB-C earbud，DAC 通常位在 USB audio chain 內，硬體組合較容易固定；這比「3.5 mm 耳機＋不同 dongle」更容易形成 reproducible calibration。

### 各種 reference device 的實際開發價值

| 裝置 | 優點 | 問題 | 建議 |
|---|---|---|---|
| **指定 USB-C wired earbud** | 無 Bluetooth transport latency；SKU 可固定；容易 bench calibration | 不同 Android routing 還需驗證 | **最佳第一個 hearing-DSP reference** |
| **EarPods 類 semi-open wired** | 易取得、低 latency、較自然 | leakage 大、低頻 fit variability、direct sound 混入 | 適合 latency prototype；需實測 |
| **AirPods** | 硬體一致度佳；Apple ecosystem 整合佳 | Bluetooth、內部 DSP、模式切換及 Web routing 不透明 | 不當 Web reference calibration 首選 |
| **Android TWS** | 使用者已有、方便 | codec/OEM/TWS DSP/latency fragmentation 最大 | 字幕可用；hearing compensation 後期 |
| **sealed wired IEM** | direct acoustic path 較少，output 較容易控制 | occlusion、own-voice、不自然、隔絕環境 | 實驗室與 hearing-DSP prototype 很有價值 |

Bluetooth LE Audio 加入 LC3、multi-stream 及 hearing-aid-oriented capabilities，但「Bluetooth 標準能做到」不代表 Web app 能控制手機實際選到的 transport、codec 或 buffering。Bluetooth SIG 將 LE Audio、LC3、Multi-Stream Audio 與 hearing-aid support 列為核心能力。citeturn18search7

所以在 architecture 上應分開：

> **LE Audio 是 Native roadmap 的優勢，不是 Web MVP 的可靠 latency guarantee。**

### Open-fit 最大問題其實是 direct + processed 混音

假設耳邊同時收到：

\[
x(t)
\]

以及 app 處理後：

\[
a x(t-\tau)
\]

則總和是：

\[
y(t)=x(t)+a x(t-\tau)
\]

頻率響應為：

\[
H(f)=1+a e^{-j2\pi f\tau}
\]

因此只要 direct path 與 delayed path 振幅都不可忽略，就會形成 constructive/destructive interference，也就是 comb filtering。

delay 為 \(\tau\) 時，comb spacing 大約為：

\[
\Delta f=\frac{1}{\tau}
\]

所以：

| processing delay | comb spacing |
|---:|---:|
| 10 ms | 100 Hz |
| 20 ms | 50 Hz |
| 30 ms | 33 Hz |
| 50 ms | 20 Hz |
| 100 ms | 10 Hz |

早期 hearing-aid delay 研究已把可接受 processing delay 視為 open acoustic path 與 feedback-control 的重要限制；後續 hearing-aid feedback 文獻也持續引用 Stone/Moore 與 Laugesen 等人的 tolerable-delay 工作。citeturn16search9turn16search17

因此我的產品判斷是：

| End-to-end mic → ear latency | Live conversation 判斷 |
|---:|---|
| **<10 ms** | **應設定為 production hearing path 的目標** |
| 10–20 ms | 可察覺風險開始增加；open-fit 要特別測 |
| 20–30 ms | 不建議稱 transparent hearing assistance |
| 30–50 ms | 越來越像 delayed monitor / slap sensation |
| 50–100 ms | **不適合作為真人即時聽覺放大** |
| >100 ms | 字幕可以接受，hearing audio 不可以 |

這裡必須強調：這不是說「20.0 ms 是生理上的神奇臨界點」。可接受度取決於 direct-sound level、耳塞 sealing、processed gain、own voice 與 scene。真正產品 KPI 應測 **P50/P95 end-to-end acoustic latency**，而不是只讀 `AudioContext.baseLatency`。

Web Audio 也提供 `outputLatency` 估計資訊，但它仍不是整條 microphone→DSP→OS→headphone acoustic path 的 measurement。citeturn5search9

### Bluetooth 為何特別危險

對字幕而言，Bluetooth output delay 幾乎不是問題。

對 live amplification 而言，問題不是只有「說話慢半拍」，而是：

> 使用者耳朵仍收到自然聲，而耳機又送來較晚的同一聲音。

所以可能形成 coloration、flanging、comb filtering，延遲再大則逐漸成為 echo sensation。

這也是為什麼 Bluetooth headset 看影片可能完全正常，卻不代表適合 microphone pass-through hearing assistance。

**第一版 live-hearing audio 應以 wired USB-C 為 baseline；Bluetooth 用字幕，不保證 hearing path。**

### 「把手機靠近說話者」其實可能是整個專案最有效的 speech enhancement

這個問題可以先用聲學做非常有用的上限估計。

假設 hearing-aid microphone 在耳邊，距離 speaker 1 m；手機 microphone 距離 speaker \(r\)。在 direct field、background diffuse noise 近似不變的理想條件：

\[
\Delta SNR \approx 20\log_{10}\frac{1\;m}{r}
\]

得到：

| 手機離說話者 | 相對於耳邊 mic 距說話者 1 m 的**理想 direct-sound 優勢** |
|---:|---:|
| **20 cm** | **+14.0 dB** |
| **50 cm** | **+6.0 dB** |
| 1 m | 0 dB |
| 2 m | −6.0 dB |

如果使用者本來離說話者 2 m，而手機放到距 speaker 20 cm：

\[
20\log_{10}(2/0.2)=20\ {\rm dB}
\]

這是非常大的物理優勢。

真實餐廳、診間與客廳因 reverberation、noise source location、手機 directionality 與桌面反射，實際改善必然小於或不同於這個理想值；但它揭示了一件產品設計上極重要的事：

> **先把 microphone 搬近 talker，常常比在耳邊收一個低 SNR signal 再用 AI「救回來」更有物理優勢。**

所以 UI 應直接教老人：

> 「聽不清楚時，把手機放到對方附近。」

而不是把這個功能藏在 technical settings 裡。

### 建議真正做的距離實驗

用同一組 speaker/noise：

- phone mic：20 cm / 50 cm / 1 m / 2 m
- reference hearing-aid position：受試者耳旁
- 場景：quiet / cafeteria noise / TV / clinic / car passenger
- 同時記錄 clean reference、phone capture、ear-position capture

計算：

\[
\Delta SNR=SNR_{phone}-SNR_{ear}
\]

並做 listening test。

這會比「手機有幾顆 microphone」這個規格更能回答產品真正價值。

內建 multi-mic directionality 則不要列入 Web MVP 的核心假設。即使實體手機有多顆 microphone，`getUserMedia()` 並不等價於「取得每顆 raw synchronized microphone」。Web capture API 提供的是 browser/device 的 media track abstraction，並受裝置與實作支援的 constraints 限制。citeturn6search2turn5search15

## Web 與 Android／iOS 的實際分工

### Web Audio 能做到的 hearing-aid DSP 其實很多

AudioWorklet processor 在 Web Audio rendering thread 執行自訂 DSP，典型 process quantum 為 128 samples。48 kHz 時單一 quantum 僅：

\[
128/48000=2.67\ {\rm ms}
\]

但仍須加上 capture buffering、browser graph、OS mixer、output buffer 與 Bluetooth/wired device latency。citeturn18search0

因此 Web 本身可以做：

- IIR/FIR multiband EQ
- filter bank
- per-band envelope detector
- WDRC
- left/right independent gain
- limiter／soft-start
- feedback detection prototype
- RNNoise／DeepFilterNet 類 WASM processing
- STT stream preprocessing
- spectrum／level monitoring

WebAssembly 也能讓計算密集 DSP 在 browser 中取得相當好的 native-like execution efficiency。citeturn5search12

所以：

> **WDRC 本身不是逼你 Native 的原因。**

逼你 Native 的是周邊系統控制。

### AGC、echo cancellation、noise suppression 可以要求關閉，但不能只相信 request

`getUserMedia()` 需要 secure context／權限，並透過 media constraints 要求 capture properties。citeturn6search2turn5search15

hearing-DSP capture 建議要求：

```text
echoCancellation: false
noiseSuppression: false
autoGainControl: false
channelCount: desired
sampleRate: desired
```

然後必須再讀 actual track settings。

原因很重要：

如果 microphone path 還存在 AGC：

\[
SPL_{input} \not\propto dBFS
\]

則你的 WDRC level detector 已失去 acoustic meaning。

同樣，如果 browser noise suppression 已改變 signal，再進入 RNNoise／WDRC，你其實是在處理「unknown preprocessing output」。

因此 startup diagnostic 應記錄：

- requested constraints
- supported constraints
- actual settings
- AudioContext sample rate
- input channel count
- output route
- current latency metrics

若關鍵條件不成立，UI 應顯示：

> 「目前可使用字幕，但此裝置不支援精準聽覺補償。」

而不是偷偷降級。

### Output device selection：Android Web 與 iOS Web 已經分流

現在 Web Audio 已有 `AudioContext.setSinkId()`，而 `<audio>` 也有 `setSinkId()`；API 需要 secure context 並受到 audio-output permission/security model 約束。Chrome 從 110 起開始支援 AudioContext output routing。citeturn18search2turn18search22

截至目前 MDN compatibility data 顯示：

- Samsung Internet 已有 `AudioContext.setSinkId()` 支援；
- **iOS Safari 不支援 AudioContext.setSinkId()`**。citeturn18search6

這直接回答你提到的假設：

> 「瀏覽器可以選部分 audio output」是對的，但**不能據此設計跨 Android/iOS 的安全 routing architecture**。

因此：

**Android Chrome / Samsung Internet**：可以實驗真正指定 sink。

**iOS Safari/PWA**：不要把 application-level output selection 當成可靠能力。

### Wired USB-C

對 Web 而言，USB-C headset 最理想的情況是 OS 已將它當普通 media input/output，browser 再取得 route。

但 Web 缺少的是「像 native audio session 一樣強制、監聽、恢復路由」的可靠控制。

因此第一版可以：

> 偵測＋提示＋測試音確認。

不應假設：

> 「程式指定 USB-C，所以永遠不可能突然切到 speaker。」

對 hearing application，這不是 UX 小 bug，而是 output-safety issue。

### Background 與 screen lock 是 Web MVP 明確停止點

Web standards 提供了 AudioWorklet、Media Capture 與 Audio Output APIs，但沒有一個跨平台契約可以把 ordinary web page 變成「不可被 suspend、鎖屏後仍保證 continuous real-time microphone→DSP→headphone」的 hearing service。Web Audio 與 Media Capture 標準能處理 audio graph/capture，不等同於 mobile OS background-service entitlement。citeturn18search0turn6search2turn5search15

因此即使某個版本、某台手機實測「鎖屏似乎還會跑」，產品需求也不該依賴它。

對 Web MVP：

> **螢幕亮、前景執行 = supported。**

對 production hearing：

> **背景／鎖屏 = Native requirement。**

### Web、Android Chrome、Samsung Internet、iOS Safari/PWA 的決策矩陣

| 能力 | Android Chrome | Samsung Internet | iOS Safari / PWA | 判斷 |
|---|---|---|---|---|
| getUserMedia mic | ✓ | ✓ | ✓ | Web MVP 可用 citeturn6search2 |
| AudioWorklet DSP | ✓ | ✓ | ✓ | EQ/WDRC 可做 citeturn18search0 |
| WASM neural DSP | ✓ | ✓ | ✓ | CPU 必須實機測 citeturn5search12 |
| AGC/AEC/NS constraint request | 可 | 可 | 可，但實作需驗證 | 每次讀 actual settings |
| AudioContext output sink | ✓ | ✓ | **不可靠／未支援** | iOS 成為主要 blocker citeturn18search6turn18search22 |
| 絕對 SPL calibration | 不由 Web API 提供 | 同 | 同 | 必須自行校準 |
| 固定 USB-C routing | 部分 | 部分 | OS-managed | Native 較可靠 |
| Bluetooth codec/buffer 控制 | 否 | 否 | 否 | Native／OS 層問題 |
| background hearing | 不應保證 | 不應保證 | 不應保證 | **Native** |
| screen locked continuous hearing | 不應保證 | 不應保證 | 不應保證 | **Native** |
| multi-mic raw array | 不應假設 | 不應假設 | 不應假設 | 不做 Web MVP |
| audio-focus / interruption recovery | 有限 | 有限 | 有限 | Native |

### 哪些功能確定值得 Native

真正跨過 Native boundary 的 trigger 應是：

**可靠性需求，而不是 DSP 複雜度。**

需要 Native 的 priority 順序：

**最高優先級**

- reliable audio routing
- headset attach/detach state
- screen-off/background continuous hearing
- low-latency native audio path
- interruption/recovery
- system audio session / audio focus
- reproducible on-device STT path

**次高優先級**

- USB-C external directional microphone routing
- Bluetooth LE Audio integration
- codec/device capability inspection
- stronger battery/CPU control
- OEM-specific route workaround

Bluetooth LE Audio 本身已針對 low-power audio、multi-stream 及 hearing aids 提供新的標準能力，因此 production native roadmap 值得投入；但 Web app 並沒有直接得到整套 LE Audio control plane。citeturn18search7

## Speech enhancement、即時字幕與台灣華語

### Speech enhancement 的 KPI 必須從「乾淨」改成「老人真的多聽懂幾個字」

這點非常重要。

對 hearing loss，PESQ、SI-SDR 或「聽起來較乾淨」不能作為最終 success criterion。

已有 hearing-impaired listener studies 顯示，某些 DNN noise-reduction/hearing-aid systems 確實可以改善實際 speech reception 或 sentence recognition；例如一項包含 hearing-impaired listeners 的研究觀察到 DNN processing 改善 speech reception threshold，另一項 DNN hearing-aid program 研究也報告 speech recognition 的顯著改善。citeturn7search9turn7search16

但這些結果**不能外推成「RNNoise 一定提高老人 intelligibility」或「DeepFilterNet 一定提高 intelligibility」**。它們證明的是：

> Neural enhancement 有可能產生真實聽懂度 benefit，但每個算法都要在人類 hearing-loss cohort 上驗證。

### 各方案的開發判斷

| 方法 | Web 可行性 | latency / compute | 對 SNHL intelligibility 的證據 | 我的建議 |
|---|---|---|---|---|
| **RNNoise** | 很高 | 輕 | 沒有足夠證據說 RNNoise 本身會提高老人 intelligibility | **MVP 可做 optional** |
| **DeepFilterNet** | 可，WASM 要測 | 高於 RNNoise | objective enhancement 強；特定 HI benefit 不能直接假設 | Phase 2 |
| **WebRTC NS** | browser 現成 | 低 | implementation 不透明；不適合 calibrated hearing path | Caption path 可用；hearing path 盡量關 |
| **Beamforming** | Web phone 難可靠取得 raw array | 視 channels | 若真正改善 SNR，原理上很有價值 | Native / external mic 後期 |
| **Dereverberation** | 可研究 | 中～高 | artifacts 可能抵銷 benefit | 非 MVP |
| **Custom hearing-loss-aware DNN** | 技術可行 | 高 | 最有研究價值 | Research track |

RNNoise 官方 implementation 是 48 kHz mono 的 RNN noise-suppression library，設計本身就是 lightweight realtime processing。citeturn7search1turn7search7

DeepFilterNet2 則以 full-band 48 kHz realtime enhancement 為目標，研究報告在 notebook-class CPU 上可達很低的 real-time factor；但這並不能直接換算成「老人手機 browser battery cost 很低」，仍需在目標 Android/iPhone 測試。citeturn8academia37

我的排序因此不是：

> DeepFilterNet > RNNoise > nothing。

而是：

> **mic proximity > calibrated amplification > conservative enhancement > aggressive AI enhancement。**

因為前兩者改善的是 signal acquisition 與 audibility，而 aggressive denoiser 可能刪除對 SNHL listener 仍有用的 speech cues。

### 第一版 speech-enhancement strategy

建議提供三個內部 mode：

```text
OFF
LIGHT
EXPERIMENTAL
```

不是讓老人看到這三個技術詞，而是在研究 build 中做 blinded A/B。

Production UX 只顯示：

> 「減少背景聲」

而且預設最好是 conservative。

RNNoise 很適合先放入 benchmark，因為 implementation footprint 小；DeepFilterNet 則應等 CPU、latency、battery 與 hearing-impaired listening tests 通過後再決定。

### 字幕應該是第一級核心功能

在本產品裡，我甚至建議 captions 的 reliability priority **高於 hearing DSP**。

原因是字幕不需要知道：

- 耳機 SPL
- loudness recruitment
- output calibration
- Bluetooth latency 到幾 ms
- individual ear-canal acoustics

而且 hearing loss 越重，visual speech support 的相對價值反而越高。

### Browser SpeechRecognition 不應當核心 backend

Web Speech `SpeechRecognition` API 可以啟動 microphone recognition，但 browser implementation 與 underlying service 並不形成一個你完全可控制的、跨平台一致的 STT backend。citeturn20search1

新的 `processLocally` 能要求 local processing，但目前仍屬 experimental capability；因此不應把它當 2026 年台灣長者 production caption system 的唯一 backend。citeturn11search2

換句話說：

> **Web Speech API 可以當 opportunistic fallback，不應當核心 SLA。**

### Android native recognition 的優勢很明確

Android `SpeechRecognizer` 支援建立 on-device recognizer，平台也提供 availability check 與 model download 能力；recognition callback 可回 partial results，部分版本亦能要求 word confidence/timing，而 API 35 又加入較完整的 language switching controls。不過 service 對 optional extras 是否完整實作仍可能不同。citeturn12search0turn12search3turn12search7turn9search5

這很適合：

> native app → on-device partial result → 若品質不足再 cloud fallback。

### iOS native recognition

Apple Speech framework 可提供 live speech transcription、alternative hypotheses 與 confidence；`requiresOnDeviceRecognition` 可以要求 speech recognition 留在裝置端，Apple 也明確說明 on-device recognition 可避免將相關 speech data 傳送至伺服器並在沒有網路時工作。citeturn7search0turn10search2turn10search37

因此，若問題是：

> **哪一種 architecture 最有機會得到手機上的最低 partial-caption latency？**

答案是：

> **Native streaming/on-device recognizer 優先。**

但若問題是：

> **哪一個 recognizer 在台灣 70–85 歲、台灣口音、醫院藥名、國英混說環境 WER 最低？**

目前沒有足夠、同一 corpus、同一手機條件的公開 head-to-head evidence 可以讓我負責任地指定一個絕對 winner。因此這必須變成你們自己的 benchmark，而不能靠 vendor demo 決定。

### 我建議的 STT architecture

**Web MVP**

```text
phone mic
   ↓
optional light preprocessing
   ↓
streaming cloud STT
   ↓
partial/interim transcript
   ↓
local transcript state machine
   ↓
15–30 s rolling display buffer
```

Browser SpeechRecognition 只當：

```text
fallback / demo / offline-if-supported
```

**Native**

```text
on-device native STT
      ↓
confidence / partial
      ↓
sufficient? ─ yes → UI
      │
      no
      ↓
optional cloud fallback
```

這樣把「低 latency」、「offline privacy」與「較穩定的 cloud accuracy」解耦，而不是強迫一個 engine 做所有事情。

### 台灣華語、英中混用與台語

應分成三個 evaluation set，而不是叫做一個「中文 accuracy」。

**台灣華語**

要包含老人聲音、台灣常見發音、電話號碼、日期、地址、醫療情境、人名。

**Mandarin–English code switching**

例如：

> 「我下禮拜要去做 MRI。」  
> 「醫生說 HbA1c 是 7.2。」  
> 「幫我把 LINE 打開。」  
> 「AirPods 有沒有連到？」

Android 新版 recognition API 已開始提供更明確的 language switching controls，但這並不代表所有 device recognizer 對句內 code-switching 都有相同準確率。citeturn9search5

**台語**

應當成獨立 feature gate，而不是假定 Mandarin model 能順便處理。

MVP UI 最好讓家庭設定時選：

> 國語  
> 國語＋英文  
> 台語實驗模式

而不要只依 auto language detection。

### 字幕 latency 要怎麼定 KPI

音訊 latency 與字幕 latency 是完全不同產品指標。

我建議量三個 timestamp：

\[
T_0=\text{speech acoustic onset}
\]

\[
T_1=\text{first meaningful partial appears}
\]

\[
T_2=\text{stable/final text appears}
\]

因此：

\[
L_{partial}=T_1-T_0
\]

\[
L_{final}=T_2-T_0
\]

MVP 應把 **partial latency** 當 primary UX metric，而不是只測 final transcript。

一個 caption engine final result 99% accurate、但每句等 3 秒才出現，真人交談 UX 仍可能輸給 95% accurate、數百毫秒即開始正確顯示 partial 的系統。

### 「剛剛說什麼？」其實非常值得優先做

這甚至不需要重新跑 STT。

維護：

```text
rolling transcript buffer = 最近 15–30 秒
```

按：

> **剛剛說什麼？**

畫面立即放大顯示最近一至兩句。

這個 feature：

- latency 接近零；
- 不增加 acoustic output risk；
- 對記憶／注意力不佳的長者特別直覺；
- Web 就能完整實作。

建議預設只保存文字在 memory；離開 session 即刪除。要保存歷史才另外取得明確 consent。

### Confidence 不應直接顯示「73%」

Android recognition callback 有能力提供 confidence-related information，但不同 recognizer/service 能力仍有差異。citeturn12search3turn9search5

老人 UX 應把 confidence 轉成：

> 「可能有誤」

並特別標示：

- 人名
- 藥名
- 數字
- 日期
- 劑量

例如：

> 明天 **下午 3 點？** 回診

而不是：

> confidence = 0.64

數字、日期、藥名、人名應另外建立 normalization／domain lexicon 層，因為這些錯一個字的實際風險遠高於漏掉語助詞。

## 老人 UX 與客觀驗證 protocol

### 首頁真的應該只有一個主要動作

第一個使用流程應接近：

```text
開 App / PWA
      ↓
    開始
      ↓
字幕立即啟動
      ↓
若偵測到合格耳機 → 同時提供「加強聲音」
```

而不是：

```text
登入
→ 選模式
→ 選 microphone
→ 選 sample rate
→ 選 hearing-loss type
→ 選 NAL/DSL
→ pair device
→ 開始
```

技術設定應在 family/admin mode。

長者首頁只需要：

**開始**

**剛剛說什麼？**

**字再大一點**

必要時才有：

**聲音太小 / 太大**

### 建議的實際 UI specification

這些可以直接變成 GitHub acceptance criteria：

| UX 元素 | 建議 |
|---|---|
| Main CTA | 一頁只突出一個「開始」 |
| 最小主要按鈕 | 建議至少約 48×48 CSS px，重要按鈕更大 |
| Caption font | 預設約 24–32 px 起，直接可增大 |
| Contrast | 以高對比為預設，不使用淺灰小字 |
| Login | **MVP 不要登入** |
| 技術詞 | 不顯示 WDRC、MPO、NAL-NL2 |
| Permission | permission 前先用一句人話解釋原因 |
| Audiogram | 由 family setup 完成 |
| Pairing | wired device 第一版最好完全不用 pairing |
| Error | 一次只告訴使用者「現在該做什麼」 |

例如 microphone permission 不要寫：

> MediaDevices NotAllowedError

而是：

> **需要麥克風才能顯示字幕。**  
> 請按「允許麥克風」。

### 耳機插拔一定要 fail safe

耳機中途斷線時：

1. **立即停止 hearing audio output path。**
2. 字幕繼續。
3. 不要自動把 amplified microphone 放到手機喇叭，否則極容易 feedback。
4. 顯示：

> **耳機沒有連好**  
> 字幕仍可使用。

重新接上時也不要瞬間以之前最大 gain 恢復：

\[
gain: -\infty \rightarrow target
\]

應做短時間 controlled ramp。

### 家人設定 audiogram

建議 family/setup mode 讓家人輸入：

| Hz | 左耳 | 右耳 |
|---|---:|---:|
| 250 |  |  |
| 500 |  |  |
| 1000 |  |  |
| 2000 |  |  |
| 4000 |  |  |
| 8000 |  |  |

然後產生：

```text
Profile:
- left thresholds
- right thresholds
- prescription version
- supported hardware ID
- max safe gain state
- calibration version
```

不要讓長者每天看到 audiogram。

若需要家人遠端傳 profile，可以用 QR／local export，但最好不包含姓名、生日等不必要識別資料。

### Automated acoustic test bench 應該從第一天建立

建議 GitHub CI 分成：

**DSP unit tests**

不需要真手機：

- filter response
- WDRC I/O
- limiter
- L/R independence
- clipping
- deterministic golden vectors

**device bench**

需要手機＋reference acoustic fixture：

- latency
- microphone response
- headphone response
- absolute output
- routing
- disconnect behavior
- CPU/battery

**human test**

- speech intelligibility
- listening effort
- comfort
- preference
- caption usefulness

### End-to-end latency 不要只用 browser API 數字

真正測量：

```text
speaker impulse/chirp
       ↓
phone microphone
       ↓
app DSP
       ↓
earphone
       ↓
measurement microphone / ear simulator
```

同時用 reference microphone 記錄原始 acoustic event 與 earphone output，再以 cross-correlation 找：

\[
\tau_{E2E}
\]

至少報：

- median
- P95
- worst case
- wired/Bluetooth
- DSP off
- WDRC on
- RNNoise on
- DeepFilterNet on

這才能知道 neural model 實際增加多少 acoustic latency。

### Frequency response 與 gain accuracy

在 45/50、65、80 dB SPL 等不同 input level 測：

\[
G(f,L)=SPL_{out}(f,L)-SPL_{reference}(f,L)
\]

並與 prescription target：

\[
G_{target}(f,L)
\]

比較：

\[
Error(f,L)=G_{measured}-G_{target}
\]

成人 DSL fitting 研究常以接近 target 的 dB error 判定 fitting quality，並報告約 ±5 dB target matching 的表現；因此對你們的 research prototype，**±5 dB 可作為有意義的初始 verification tolerance，而不是宣稱成法規規格**。citeturn2search14

### Maximum output 與 clipping 測試

必須測所有 worst-case combination：

```text
maximum allowed app gain
+ loud microphone input
+ speech enhancement makeup gain
+ EQ peak
+ user fine tuning
+ OS volume state
```

確認：

- DSP internal no overflow
- DAC digital signal no unintended clipping
- limiter acts before clipping
- measured ear-simulator SPL below configured ceiling
- headphone disconnect/reconnect 不會瞬間 full-scale

尤其應建立 regression test：

> **任何 future feature 不得 bypass final limiter。**

### CPU 與 battery

每一個 supported phone 至少跑：

- captions only
- WDRC only
- WDRC + RNNoise
- WDRC + DeepFilterNet
- full captions + hearing

紀錄：

- CPU
- thermal throttling
- dropped audio callbacks
- underruns
- battery %/hour
- device temperature
- screen on/off 差異

DeepFilterNet 的 desktop real-time factor 很有希望，但不能取代 mobile thermal/battery measurement。citeturn8academia37

### STOI、ESTOI、HASPI、HASQI 怎麼用

STOI 是以 clean reference 與 degraded speech 建立的 objective intelligibility metric，原始研究報告對其測試資料的 subjective intelligibility 具有高相關性。citeturn15search9

但是對這個專案，我會把 objective metrics 排成：

> **HASPI v2 > ESTOI/STOI 作 intelligibility secondary metric**

因為 HASPI 特別為 hearing-aid / hearing-impaired auditory modeling 設計；HASQI 則針對 hearing-aid speech/audio quality。Kates 等人的 overview 明確整理 HASPI v2 與 HASQI 的用途與 auditory model。citeturn21search2turn21search14

因此：

| Metric | 用途 |
|---|---|
| SI-SDR / SNR | signal improvement |
| STOI | general intelligibility proxy |
| ESTOI | modulated/noisy speech supplementary |
| **HASPI v2** | **hearing-loss-aware intelligibility primary objective metric** |
| **HASQI** | **quality / distortion** |
| Human SRT / keyword score | **最終 ground truth** |

甚至 2026 年最新大型 commercial hearing-aid perceptual dataset 已提出：HASPI v2 雖有價值，但對真實 commercial device 的「聽懂容易程度」仍不是完美代理，新的 listener-derived metric 在該 dataset 上可表現更高相關性。這再次支持「objective metric 不能取代真人測試」。citeturn21academia37

### 你提出的 A–F 真人比較是正確方向

我建議保留：

**A 無輔助**

**B 原助聽器**

**C 字幕 only**

**D 普通耳機 + generic amplification**

**E 普通耳機 + audiogram fitting**

**F audiogram fitting + speech enhancement + caption**

但測試設計需要做成 **within-subject randomized crossover**。

主要 endpoint 建議：

\[
SRT_{50}\ ({\rm dB\ SNR})
\]

也就是 50% sentence/keyword recognition 所需 SNR。

另測：

- keyword correct %
- sentence correct %
- listening effort
- comfort
- preference
- caption reading correctness
- response latency

條件順序用 counterbalancing，並使用 parallel sentence lists，否則同一句聽第二次會污染結果。

B 條件要用受試者平常的 hearing aid 與其既有 fitting，不要研究人員臨時重設，因為你真正要比較的是：

> 「我們的 system 和他的 daily-care baseline 比如何？」

### D 條件非常重要，但要做得公平

Generic amplification 不應 simply：

> +15 dB everything。

最好讓 D 與 E 的 overall loudness 大致相近，但 D 沒有 audiogram-dependent spectral/WDRC fitting。

否則若 E 勝出，你不知道是：

> 「audiogram personalization 有效」

還是單純：

> 「E 比 D 大聲」。

### F 還有一個實驗設計 confound

F 同時增加：

- audiogram fitting
- speech enhancement
- captions

因此 F 比 E 好時，你無法知道 improvement 從哪裡來。

所以完整 research build 建議加一個 exploratory ablation：

**G audiogram fitting + speech enhancement，沒有字幕**

不是取代你的 A–F，而是讓：

\[
G-E
\]

估 speech-enhancement effect，

而：

\[
F-G
\]

估 caption incremental effect。

### 場景一定要包含 realistic acoustics

建議固定：

| 場景 | 主要問題 |
|---|---|
| Quiet conversation | 基本 audibility |
| TV | 距離＋room reverb |
| Restaurant | diffuse competing speech |
| Car passenger | broadband road noise |
| Clinic | 藥名、數字、人名、口罩 speech |
| Family table | multi-talker / turn taking |

Clinic 特別有價值，因為它同時測：

- mild/moderate hearing loss
- masks/reverberation
- medical vocabulary
- numbers
- caption risk

而且很符合真正產品價值。

## 法規、安全控制與最終產品決策

### 台灣：產品宣稱比「是不是 Web app」重要得多

TFDA 的醫療器材說明明確把用於**診斷、治療、緩解或直接預防疾病**，以及**調節或改善人體結構及機能**的產品納入醫療器材目的範圍；台灣醫療器材並依風險分第一、第二、第三等級。TFDA 也明確提供「若無法判定是否屬醫療器材，可申請醫療器材屬性管理查詢」的途徑。citeturn22search2

因此下列產品語言的法規風險明顯不同：

**較像 accessibility / communication assistant**

> 即時顯示談話字幕  
> 幫助在吵雜環境閱讀對話  
> 放大環境中的聲音  
> experimental personalized sound profile

相對地：

> 根據 audiogram 補償聽力損失  
> 治療／改善 sensorineural hearing loss  
> clinical hearing-aid fitting  
> 取代助聽器  
> medical-grade hearing compensation

會非常直接地把 intended use 推向醫療用途。

尤其當軟體：

1. 收 audiogram；
2. 依 hearing loss 處方演算法計算 gain；
3. 以耳機輸出作 hearing-loss compensation；

即使硬體本來只是 consumer headphone，**從功能與 intended-use 角度看，也不能只靠一句「本產品不是醫療器材」就假設能脫離醫材評估。**這是根據 TFDA intended-purpose framework 作出的法規風險推論；正式上市前最合理的動作應是直接做 TFDA 屬性判定，而不是靠 marketing wording 猜。citeturn22search2

### 美國 OTC 模式很適合當安全參考，而不是照搬法律

FDA 的 OTC hearing aid category 限成人 18+、自覺 mild-to-moderate hearing loss；對 severe/profound loss 則不屬 OTC fitting target。citeturn3search9

這非常適合作為 prototype eligibility：

> **成人 + stable mild/moderate hearing loss + no concerning symptoms → self-fit research path**

其他：

> severe/profound、明顯單側、突然變差、懷疑 conductive/mixed、極低 uncomfortable loudness threshold → professional path。

這不表示 FDA 規則在台灣具有法律效力，而是它提供了一個已有 regulator 實際採用的 consumer self-fitting risk boundary。

### EU 參考

EU 的判斷方向同樣應把 **intended medical purpose、software function 與 risk classification** 當核心，而不是用「這只是 app」作為豁免邏輯。對真正要進 EU 市場的版本，我不建議在 prototype 階段自行猜 Rule 11 最終 class；應在確定 intended use、clinical claims、hardware combination 後另外做正式 MDR classification assessment。

因此從美國、EU、台灣三者的產品策略來看，最安全的共同原則都是：

> **Caption-only accessibility product 與 audiogram-prescribed hearing-loss treatment product 應在 claims、risk file、verification evidence 上分開管理。**

### Audiogram 與 transcript 的 privacy

不論最終法律分類如何，audiogram 都應當成敏感健康資訊設計。

MVP 根本沒有理由收：

- 身分證號
- 真實姓名
- 完整生日
- 地址
- 永久 voice recording

即可完成 hearing profile。

建議：

```text
Audiogram → local encrypted storage
Transcript → RAM rolling buffer by default
Audio → not stored by default
Cloud STT → explicit disclosure
Analytics → no raw speech
```

family setup profile 可以只是：

```json
{
  "left": {...},
  "right": {...},
  "prescription": "...",
  "calibrationProfile": "...",
  "version": "..."
}
```

不要把醫療資料與 marketing identity 不必要地綁在一起。

### 從原型第一天就要有的安全控制

這些不能等「以後產品化」才補：

| Safety control | 原型第一天？ |
|---|---|
| final output limiter | **一定** |
| per-ear max gain | **一定** |
| gain ramp on start/reconnect | **一定** |
| headphone disconnect immediate mute | **一定** |
| no amplified output to phone speaker fallback | **一定** |
| clipping detection | **一定** |
| DSP watchdog / audio underrun logging | **一定** |
| supported-device ID / calibration version | **一定** |
| AGC/AEC/NS actual-state logging | **一定** |
| severe/profound self-fit exclusion | **一定** |
| medical-red-flag screen | **一定** |
| L/R independent profile | **一定** |
| test that new DSP cannot bypass limiter | **一定** |

這也是為什麼我不建議先寫一個「EQ demo」，幾個月後才想 MPO。Limiter 應從 architecture 第一版就在 final output stage。

### 合理的 research-prototype 定位

目前最合理的定位文字不是：

> 「用普通耳機取代助聽器。」

而是：

> **研究型 hearing-assistance / communication-accessibility prototype，研究即時字幕、近端手機收音及個人化聲音處理能否改善有聽力困難成人的日常溝通。**

這個 framing 也讓研究 endpoint 比較合理：

> 「sentence recognition、SRT、listening effort 是否改善？」

而不是一開始就宣稱 medical efficacy。

真正做到 calibrated audiogram prescription、MPO、validated benefit，並準備公開對 hearing loss 做治療／補償 claim 時，就應主動進入醫療器材品質、risk management、clinical evidence 的路線。TFDA 本身也明確要求對無法判定屬性的產品可提出屬性管理查詢。citeturn22search2

### 最終決策表

| 功能 | Web 可做 | Web 有限制 | Native 必要 | MVP 是否做 |
|---|---|---|---|---|
| **即時字幕** | ✓ | browser STT 不一致；建議 cloud streaming | 未必 | **是，第一核心** citeturn20search1turn11search2 |
| **15–30 秒 transcript buffer** | ✓ | 幾乎無 | 否 | **是** |
| **「剛剛說什麼？」** | ✓ | 幾乎無 | 否 | **是** |
| **Audiogram profile** | ✓ | 無臨床 verification 本身 | 否 | **是** |
| **左右耳獨立 profile** | ✓ | — | 否 | **是** |
| **NAL-NL2 / DSL target engine** | ✓ | reference parity 要驗證 | 否 | **是，research implementation** citeturn1search0turn2search5 |
| **Multiband EQ** | ✓ | 耳機 FR 未校準時只是 digital gain | 否 | **是** |
| **6–8 band WDRC** | ✓ | input SPL calibration、CPU/latency 需測 | 未必 | **是** citeturn3search16 |
| **soft/medium/loud prescription targets** | ✓ | 未校準 mic 無法知道 absolute input SPL | 否 | **是，但標記 calibration state** |
| **Digital output limiter** | ✓ | 未校準耳機只能限 dBFS，不能保證 SPL | 未必 | **是，必須** |
| **Absolute SPL MPO** | 理論可 | phone＋DAC＋headphone calibration 必要 | ✓較可靠 | **只對指定硬體做** |
| **任意 consumer headphone 的 clinical fitting** | DSP 可以 | FR/SPL/fit/volume unknown | Native 也不能消除物理 calibration 問題 | **否** |
| **指定 USB-C wired earbud** | 部分 | routing/device detection 差異 | ✓較可靠 | **是，作 reference platform** |
| **AirPods hearing compensation via Web** | 部分 | Bluetooth latency、routing、內部 DSP | ✓ | **不作第一 reference** |
| **任意 Android TWS** | 部分 | fragmentation 最大 | ✓ | **後期** |
| **AudioContext 指定 output** | Android 部分可 | iOS Safari 不支援 | ✓若要跨平台可靠 | **Android 測試功能** citeturn18search6turn18search22 |
| **<10 ms low-latency hearing path** | 有機會 | browser/OS/device variability | **✓ production 建議** | **Web/Native comparative benchmark** |
| **20–100 ms live amplification** | 能播放 | open-fit coloration/echo risk | Native 仍須降低 latency | **不當 production target** |
| **Background hearing** | 差 | browser lifecycle 無可靠 SLA | **✓** | **後期 Native** |
| **Screen-locked hearing** | 差 | 同上 | **✓** | **後期 Native** |
| **關閉 AGC/AEC/NS** | 可要求 | 不代表所有 device path 完全一致 | Native 較可控 | **是，並驗證 actual settings** citeturn6search2turn5search15 |
| **RNNoise** | ✓ | 需證明 HI intelligibility，不只是 clean sound | 否 | **Optional experiment** citeturn7search1 |
| **DeepFilterNet** | ✓/WASM | CPU、battery、latency | 未必 | **Phase 2 benchmark** citeturn8academia37 |
| **WebRTC NS** | Browser 已有 | algorithm/version 不透明 | 否 | **字幕可用；hearing path 不依賴** |
| **Phone raw multi-mic beamforming** | 差 | raw synchronized array 不可靠 | **✓較可能** | **後期** |
| **USB-C directional mic** | 部分 | input selection/routing | **✓較可靠** | **後期，但高潛力** |
| **Bluetooth LE Audio control** | 非直接控制 | browser abstraction | **✓** | **Native roadmap** citeturn18search7 |
| **On-device Android STT** | Web 不可靠 | browser API 不等於 Android recognizer | **✓** | **Native priority** citeturn12search7 |
| **On-device iOS STT** | Web 不可靠 | Safari/Web Speech 路徑不同 | **✓** | **Native priority** citeturn10search2turn10search37 |
| **台灣華語 caption** | ✓ | 必須建立自己的老人/台灣語料 benchmark | 未必 | **是，最高優先** |
| **國英 code-switch** | ✓ | engine/device 差異 | Native 新 API 較有控制 | **是，benchmark** citeturn9search5 |
| **台語 STT** | 技術可串服務 | accuracy 不應與華語合併宣稱 | 未必 | **Experimental track** |
| **Phone-near-talker mode** | ✓ | 要教育使用者擺位 | 否 | **是，核心 UX** |
| **REAR / REIG verification** | app 本身不能量 | 需要 probe microphone/real-ear setup | Native 也無法取代 probe mic | **Research validation 做；consumer MVP 不做** |
| **Severe/profound self fitting** | 程式能算 | safety/output/clinical risk 高 | Native 也不代表安全 | **明確排除** citeturn3search9 |
| **Professional audiologist fitting mode** | profile UI 可做 | real-ear equipment/interface | Native 不一定，但產品化較適合 | **Phase 2/3** |
| **醫療級 hearing-aid claim** | 技術與平台不是關鍵 | validation、calibration、法規是核心 | Native 很可能 | **MVP 不宣稱** citeturn22search2 |

**整體開發判斷：Web MVP 應做到「caption-first + audiogram-aware experimental DSP」，但在「任意耳機 absolute SPL、可靠 background hearing、iOS output routing、Bluetooth low-latency、clinical-grade hearing-loss compensation」之前明確停下來。**

最合理的第一個硬體 baseline 是：

> **少數指定 Android 手機 + 一款指定 wired USB-C earbud + 完整 bench calibration。**

同時讓字幕功能：

> **所有支援 microphone 的 Android/iOS Web 裝置都能使用。**

這形成非常清楚的兩條產品線：

\[
\boxed{\text{Web：Communication Assistance}}
\]

與

\[
\boxed{\text{Controlled Hardware / Native：Hearing Compensation}}
\]

而真正最值得先驗證的產品假說，不是「我們的 WDRC 是否比某助聽器演算法漂亮」，而是：

\[
\boxed{
\text{手機靠近 talker}
+
\text{低延遲台灣華語字幕}
+
\text{保守 audiogram fitting}
}
\]

是否能讓 mild-to-moderate sensorineural hearing loss 的長者，在 restaurant、TV、clinic 等真實場景中，比 **A 無輔助、B 原助聽器、C 字幕 only、D generic amplification** 得到可量測的 speech-intelligibility / listening-effort benefit。現有 DNN hearing-enhancement研究證明改善 hearing-impaired listener 的 intelligibility 是可能的，但 HASPI/HASQI 與其他 objective metrics 仍只能當輔助指標，最後必須用真正 hearing-impaired listeners 決定。citeturn7search9turn7search16turn21search2