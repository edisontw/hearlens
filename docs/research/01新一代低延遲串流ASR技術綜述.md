# 新一代低延遲串流ASR技術綜述

在 HearLens 等助聽與會議平台中，**串流ASR**（Streaming ASR）需即時將語音轉為字幕，對設備延遲、語種與語境有嚴苛要求。主要可選擇的商業與開源方案包括：  

- **Google Gemini Transcribe Live 1**：2026年12月10日推出的即時轉錄模型，專為電話音頻與語音助理場景設計。支援實時串流輸出 interim 與 final 字幕，涵蓋88種語言（含臺灣華語），可接受8kHz/16kHz PCM音訊。官方評測顯示其串流模式WER僅2.6%（VoiceArena最高排名）、在嘈雜語境下優於以往版本。Gemini Live 1開放於 Google AI Studio/Gemini API 串流，使用WebSocket接口；定價約 \$0.0038/分鐘音訊輸入，\$0.0026/分鐘文字輸出（合計約\$0.0064/分鐘，約\$0.38/小時）（免費額度除外）。可使用自訂詞彙（最多1000條）增強醫療術語或專有名詞的辨識。付費方案明文承諾不將輸入資料用於改善模型。  

- **OpenAI Whisper 系列**：Whisper large-v3/turbo 等開源模型，支援近百種語言，包含華語、粵語等。原始架構為編碼-解碼模型，不內建串流；後續衍生如 *Whisper large-v3-turbo* 是經過剪枝（將解碼層從32降至4）的版本，可大幅提速（約快5倍）但微降精度。若要即時輸出，可採切片滑動重疊方案（如 `faster-whisper`採用CTranslate2引擎實現）。整體而言，Whisper 在批次（offline）場景準確率高，但原生不支持真正跨片段連續辨識，需要以增量方式（保持編碼器狀態或多段後拼接）才能提供即時反饋。其開放授權（MIT）方便本地部署。

- **Microsoft Azure 語音服務**：Azure Speech-to-Text 支援全球語言，提供實時串流API，可透過自訂語法（Phrase Hints）和自訂語言模型提升特定領域詞彙辨識。雖無公開中文專文，但微軟不斷更新模型，例如支援中文（簡繁）和混合語言輸入。一般採按秒計價（約\$0.00024–\$0.0007/秒，取決於語言/區域），支援嘈雜環境和口音自適應。其SDK通常也能在WSL或Windows下運行GPU加速推理。

- **AWS Transcribe & Transcribe Medical**：AWS Transcribe 支援串流辨識，含一般語音與醫療專用版。一般版多語言（含英、中），醫療版優化臨床詞彙。轉錄品質良好但具體WER不公開，價格約\$0.0004/秒音訊（$0.024/分鐘）。AWS 支持實時轉錄回調機制，可選擇是否傳輸文字回雲端保存（HIPAA合規）。  

- **NVIDIA NeMo / Riva (Nemotron)**：NVIDIA發展了專門的串流ASR架構 **Nemotron**。Nemotron Speech Streaming 0.6B 是基於快Conformer+RNN-T的600M參數模型，內建**快取感知(Cache-Aware)** 設計，能跨語音塊保留上下文，避免重複運算。Nemotron 3.5多語言版支援40種語言（包括普通話 zh-CN），並可設定語言ID自動標記。NVIDIA官方報告顯示：Nemotron 設定為最低延遲模式時（80ms chunk）可在單顆H100 GPU上同時服務約240–2400個實時語音流，且奈氏模型已公開量化版本(q8.gguf)可在本地推理。獨立基準研究指出，針對資源受限環境，Nemotron 在串流ASR領域表現最佳。

- **其他開源/商業模型**：其他如 Meta 的 wav2vec2、Conformer Transducer、DeepSpeech 演算法，以及開源工具 Kaldi/Vosk 等，也可用於串流辨識，但大多需要自行訓練或調校以支援台灣環境。Nvidia Parakeet TDT、Canary、Qwen3-ASR 等在英語上表現亮眼，但多為批次優化非串流；研究顯示 Nemotron 相對它們在資源受限情境下更適合低延遲串流。

綜合而言，最先進的選項為 Google Gemini Live 1、NVIDIA Nemotron 與 OpenAI Whisper-turbo 等：前兩者原生支持跨塊狀態的串流處理，後者則需借助滑窗。推薦組合為：**主要模型：NVIDIA Nemotron 3.5 0.6B**（可量化，加快推理）作為 RTX3060 本地首選；**次候補：Whisper large-v3-turbo** 或**Gemini Transcribe Live**（若容許雲端）。Whisper 可作為回饋確認或精修，因其多語言能力佳。**Whisper**基線必做以便比較；**Gemini**因需付費且數據出雲，私隱風險高，可作為雲端備用選項。

## 評估指標與基準設計

串流ASR需多維度評測，建議包括：  

- **延遲指標**：  
  - **首字延遲 (First Token Latency)**：語者開口到模型輸出第一個字的時間。  
  - **即時部分延遲 (Interim/Partial Latency)**：模型輸入一段音訊到產出可見 partial 文本的延遲。  
  - **最終結果延遲 (Final Latency)**：語句結束後到輸出最終確定文本的時間，可視為 End-of-Speech 到 Final Response 的時間。  
  - 延遲與塊長（例如 Nemotron 的 `att_context_size` 對應 80–1120ms 塊）高度相關：塊長80ms可達極低延遲，長塊可提升準確度。  
  - **中值/百分位延遲**：可計算P50/P95/P99等，評估系統在不同負載下的響應。  

- **準確度指標**：  
  - **詞錯率(WER) / 字錯率(CER)**：主流衡量，對話體可用WER。需分語種分開報告（例如日本語用CER）。  
  - **數字、醫療詞命中率**：臺灣場景要求數字、藥品名、醫學術語完全匹配（exact match），可單列評分。  
  - **多語混合**：考察代碼切換語音輸出正確率，例如中英混語情境下的WER。  

- **效能指標**：  
  - **實時因子(RTF)**：模型處理一秒音訊所需時間比率。<1表示實時運行。Nemotron int4在CPU上RTF≈0.56；在GPU上應更低。  
  - **VRAM佔用**：不同模型需用的GPU顯存（RTX3060 6/8/12GB不同版）。例如 Nemotron 0.6B量化版大小約0.67GB，未量化約2.47GB。  
  - **GPU/CPU使用率**：持續推理下的資源佔用。需測試長期（soak test），防止熱降頻或記憶體泄漏等問題。  
  - **並發穩定度**：在多使用者情境下，每秒/每GPU可處理幾路獨立串流（Nemotron在H100上可達數百；RTX3060預期數十路）。可測試1/2/4/8路併發。

進行評測時應明確：測試硬體（RTX3060具體型號和VRAM）、推理環境（PyTorch、TensorRT版本等）、語料來源（公開臺灣語料或自建語音、speaker-disjoint；繁體正規化規則；口譯字典/藥品名庫）和模型版本。**不同條件不宜直接交叉排名**，應分組別報告。若缺臺灣專用語料，可參考開源庫如 *Mozilla CommonVoice zh-TW* 等，並以實際錄音彙集長者或醫療訪談音檔補強。保持測試條件可重現（固定 seed、清單檔案(manifest)、報告信賴區間等）。

## 台灣場景與語言需求

**臺灣華語與長者口音**：需注意普通話的地域變體和老人音色（音量/速度變化）。現有大模型多以標準華語訓練，對臺灣腔或老人語調未必最佳，可能需要後續蒐集語料做微調。**台語**（閩南語）則普遍不支援，業界通常將其視為獨立語言，需要專門語料訓練；在資源不足時可考慮先在按鍵或語言切換上告知系統語種。**國英混合**：Whisper等多語模型能夠自動識別語言並輸出混合句，Nemotron 3.5支援多語自動識別標籤，有助處理中英混雜。**醫療詞與數字**：這些通常在一般語料中樣本較少，建議：  
- 自訂詞庫／片語提示：如 Gemini 及 Azure 提供自定義詞彙功能（可偏重藥名、醫學術語），提高正確率。  
- 後處理：對辨識結果中常見數字或藥名做詞典對齊，補正。  

**背景噪音與抗噪**：Gemini Live 1對嘈雜語音有優化，Nvidia Nemo 也內建對話降噪特性；但較舊模型如Whisper對噪聲仍較敏感。必要時可在前端加入**噪音抑制、語音增強**模組，再送ASR。**注意**：HearLens系統已區分「耳側DSP（低延遲增益補償）」與「手機端ASR」兩部分，切勿將兩者混淆。ASR報告專注字幕部分，保持耳機信號處理和助聽DSP在5ms目標之內獨立運行。

## 優化技術

為降低延遲並提高吞吐量，可採用多種技術：  

- **VAD和動態分段**：使用語音活動檢測自動切分輸入，避免在無聲時浪費計算。部分服務提供**自動/混合/手動**三種VAD模式（例如 Google Gemini），可依需求設置。必要時可在端側先行執行VAD，手機送入ASR前做簡易過濾。  

- **增量解碼與快取**：對於支持RNN-T的模型（如Nemotron），可保留先前塊的隱藏狀態，僅對新增語音計算，實現真正的串流輸出。這能避免傳統滑窗每次重算歷史語音的浪費。對Transformer-ASR（如Whisper），可以考慮類似KV-cache的機制（保存編碼器狀態）或使用特殊串流推理腳本（如NeMo提供的asr_cache_aware_streaming）。  

- **模型量化**：將模型轉為低精度（int8/4）可顯著減少模型大小和計算量。如研究指出，Nemotron經ONNX量化至int4後，模型從2.47GB縮至0.67GB，僅增加約1%絕對WER，在CPU上即可低於實時延遲（0.56s）。可使用ONNX Runtime或NVIDIA TensorRT對模型做混合精度或INT8量化，以加速推理。  

- **TensorRT/ONNX Runtime**：對於CUDA平台，可將模型導出至TensorRT引擎，提高GPU推理效能；或使用ONNX Runtime做跨平台優化，並搭配OpenVINO等工具。NVIDIA NeMo提供NeMo-Speech.cpp C++執行時，並已釋出量化後的GGUF模型以便本地推理。Whisper等可透過 [Faster-Whisper (CTranslate2)](https://github.com/openai/whisper) 加速，或使用OPENAI的ORT/GPU方案。  

- **WSL兼容性**：在Windows 10/WSL環境下需安裝對應的NVIDIA CUDA驅動與CUDA-toolkit，以啟用TensorRT或GPU加速。大多主流推理框架（PyTorch+CUDA、ONNX Runtime GPU、TensorRT）在WSL2均可運行，但須確保使用適用的WSL版本和GPU驅動。  

- **系統優化**：可設計線程池/GPU池讓模型常駐，避免反覆載入帶來的開銷。彈性調整右側上下文（如Nemotron的att_context_size）可在效能與精度間權衡。長時間運行需監控記憶體洩漏與溫度，必要時做定期重啟或降頻處理。  

## 字幕質量提升策略

字幕跳動、重複或遺漏常因部分輸出修改造成。緩解方法包括：  

- **穩定提交機制**：只在模型發出最終結果時才正式「提交」文字（commit）。在前端顯示時，可先用斜體或灰字標示暫定（partial）內容，最終確定後再更新，避免用戶閱讀到閃爍文字。  
- **去重與插補**：對重複片段使用去重算法（如移除連續相同詞）。對可能遺漏的詞，可嘗試挖掘殘留模型信心輸出或利用語言模型預測補全。  
- **語義校驗**：簡易後處理規則，如把明顯的「雜音」／假詞去掉，或對藥物名稱進行別名匹配。  
- **上下文一致性**：使用詞彙一致性（如全句大寫、標點）格式化，避免文字片段中忽略大小寫或標點。  
- **避免幻覺**：幻覺指模型無中生有的詞語，通常可通過加入關鍵詞黑名單或置信度閥值過濾。訓練時亦可加強樣本多樣度，減少錯假。

## 雲端與地端成本與隱私

- **雲端API**：按量計價並覆蓋維護成本。以 Gemini 為例，每分鐘\$0.0064（美元），且不包含閒置費；AWS/Azure也類似按秒計費。雲端可動態擴展多路並發，但長時間大量使用成本不菲。語音數據傳輸有隱私疑慮：醫療語音通常不宜輕易上傳。如使用雲端服務，需確認合規（HIPAA/ISO）與數據不被二次利用政策（Google Gemini付費版**不**用於模型訓練；AWS Transcribe Medical為HIPAA合規）。  
- **地端部署**：一次性硬體投資（RTX3060約幾千元新台幣），加上電力消耗與折舊。以RTX3060典型功耗150W、每度電 \$3元計，全年24小時運行耗電成本可估算。多機併發時須考慮更大電費與硬體數量。優點是語音資料保留本地（符合醫療隱私要求），且省去API雲端費用。開源模型使用（如Whisper、Nemo）需遵守其開源許可；商業模型則可能有額外專利/商用限制。  
- **授權與資料**：雲端API的商業授權由服務商掌控，模型內部更新不可控；本地模型則受開源授權（如Whisper MIT、Nemotron OMLA/Python License等）制約，權重與訓練語料來源須檢查許可。有些模型在商用前可能需付費或簽署協議。

## 統一串流ASR服務設計

為滿足多使用者場景，可設計一套**WebSocket 串流API**，具體規範示例如下：  

- **連線與封包格式**：客戶端與伺服器建立WebSocket連線，雙方交換 JSON 封包。客戶端訊息包括：`{session_id, seq, audio_chunk, timestamp}`，`seq` 用以訂單號排序；伺服器回傳實時字幕：`{session_id, seq, partial: "...", final: "...", timestamp}`，其中 `final` 字段在輸出最終結果時填充，其它時送回 `partial` 中的增量文字。 `session_id` 用於識別使用者或會話。  

- **序號與時間戳**：每段音訊以固定幀長（如100ms PCM幀）傳送，客戶端須保留幀序。伺服器依幀序處理並標記時間戳，確保部分結果可對應原始時序。  

- **不可變提交**：一旦語音結束且確定已經傳送 `final` 字幕，此後該語句不應更改。部分結果可以通過逐字調整，但最終結果一旦送出後不再更改（commit）。可設計一個 revision 機制：若模型識別到先前輸出錯誤，可用 revision 操作覆寫某些範圍，如返回 `{..., final: "...", revision: true}`。  

- **壓控機制**：若伺服器處理速度低於實時，應實施流控(backpressure)策略。可在回傳消息中加入如 `{"status":"BUSY"}`讓客戶端暫停發送，或直接延長兩個塊之間等待間隔。連線中斷時可利用最後成功的 `seq` 重新連線並續傳。  

- **多路與模型切換**：伺服器可將每個 session 映射到 GPU Worker 或佇列。支持並發時，可為不同使用者動態調度（輪詢或佇列）。可實現本地/雲端雙路：若本地資源不足，可將請求轉發至雲端API，統一由同一API返回。  

- **認證與隔離**：API需加入授權機制（如 JWT token），保護私密會話。不同會話嚴格隔離，避免上下文混淆。對錯誤應返回明確代碼（如錯誤的音訊編碼、認證失敗），並在模型不可用時提供退避(fallback)方案，比如自動切換另一ASR服務。  

- **Python參考程式**：以下示例使用 `websockets` 套件簡述資料傳輸流程：  
  ```python
  import asyncio, websockets
  async def stream_asr(uri, audio_stream):
      async with websockets.connect(uri) as ws:
          session_id = "user123"
          seq = 0
          for chunk in audio_stream:
              data = {"session": session_id, "seq": seq, "audio": chunk}
              await ws.send(json.dumps(data))
              response = await ws.recv()
              result = json.loads(response)
              print("Partial:", result.get("partial"), "Final:", result.get("final"))
              seq += 1
          # 標記語音結束 (語音流收尾)
          await ws.send(json.dumps({"session": session_id, "seq": seq, "audio_end": True}))
          final_res = await ws.recv()
          print("Final commit:", final_res.get("final"))
  ```  
  以上示意：客戶端逐塊發送原始PCM音訊，伺服器回應包含 `partial` 與 `final` 文字。`audio_end` 字段通知語音結束，伺服器將最後結果放入 `final` 交付並結束對話。實際實作時需加入異常重連、壓控與多路管理等機制。  

## 建議交付成果

- **模型比較表與優先級排名**：列出各模型實測數據與來源。例如：Gemini Live 1（Streaming #1 WER）、Nemotron 3.5 多語（FLEURS WER穩定）、Whisper v3-turbo（加速版高效能）等。依據定量結果與場景需求給出首選及候補方案。

- **RTX3060 優選模型**：初選 Nemotron 3.5-0.6B（量化版），備選 Whisper v3-turbo；如允許雲端，則可並行使用 Gemini Live 1 作為高精度補充。此排名需有依據，避免憑空列名次。

- **臺灣語料評測流程**：提供公開語料集及自建數據（如針對長者/醫療對話錄音），要求講者不重複。標註繁體中文輸出（可套用簡轉繁規則、數字全形化）、醫學名詞與數字需精確匹配標註、台語標註或標籤（若有）。載入背景噪音（定SNR）模擬實際環境。評測包括單路與多路（1/2/4/8路同時）情境，採中值與95/99百分位延遲。所有測試在固定軟硬體配置、固定版本下執行，並報告信賴區間。

- **WebSocket 串流API規格與Python範例**：如上所述的JSON協議以及 Python 示例程式碼。細節應包含音訊分幀方法、序號、時間戳、會話管理、部分與最終字幕字段說明。示例程式展示如何連接伺服器、逐塊發送音訊並接收部分與最終結果。  

- **延遲與準確度優化方案**：列舉可行技術，例如音訊預處理（噪音抑制、增強）、模型Runtime優化（量化、TensorRT、ONNX）、詞彙表擴充、預測終止（End-of-Utterance）策略等。  

- **推薦資源**：給出相關開源專案與模型權重下載連結。例如 NVIDIA Nemotron (NGC/HuggingFace)、OpenAI Whisper（HuggingFace）、相關GitHub庫（NeMo Toolkit、CTranslate2等），並註明授權條款。  

- **開發驗收計畫**：分成5–10階段，如：需求分析→環境準備（安裝驅動、工具）→資料蒐集與標註→模型部署（本地量化、雲端測試）→API開發與整合→性能測試與基準→優化迭代→安全驗證→用戶測試→系統交付。每階段明確目標、交付物（程式、模組、測試）、驗收指標（例如 WER/CER 閾值、延遲目標）與回滾方案。  

以上建議基於最新文獻與官方資料制定，並區分實測結果與廠商宣稱。由於台灣語料公測缺乏，排行榜僅作指標性參考，具體排名需實測確定。建議後續根據實驗數據及耳機聲學設計需求（如《HearLens 助聽架構研究》所定義的設備延遲界線）做微調與優化。