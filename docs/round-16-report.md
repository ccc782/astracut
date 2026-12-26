# AstraCut Round 16 报告：模型对齐（语音识别侧）

## 1. 本轮完成情况

### 本轮开发目标

用户要求：把软件里所有模型（语音识别、语音合成、增强）全部向剪映对齐，本地运行，
并且模型必须是从网络上调研、实际拉取验证的，不能从本机已有表里挑一个凑数。

### 实际完成的功能

- 新增 `concat-speech/src/sense_voice.rs`（777 行）：SenseVoice Small 本地推理模块。
  自己实现 Kaldi fbank（25 ms Hamming / 10 ms 帧移 / DC 去除 / 预加重 0.97 / 80 维
  Slaney mel / 对数）+ LFR 7/6 堆叠 + 从模型 metadata 读 `neg_mean` / `inv_stddev`
  归一化 + 贪心 CTC 解码 + 按标点聚句并给出时间戳。
- 模型表新增 `large-v3-turbo`（whisper.cpp 官方转换，1.62 GB）。
- `transcribe.rs` 增加 `is_sense` / `sense_installed` / `sense_model_status` /
  `run_sense` 四条路由，并在 `status()`、`download_model()`、`model_sources()`、
  `delete_model()` 四处接上 SenseVoice。
- `package_zh.rs` 补上 `large-v3-turbo` 与 `sense-voice-small` 的中文名称与说明。
- `THIRD_PARTY_NOTICES.md` 增加 SenseVoice Small（MIT）署名段。

### 未完成的功能

- 语音合成（TTS）未更换：仍是 Chatterbox Turbo（英语）与 Kokoro-82M（含中文嗓音）。
- 画质增强未更换：仍是 Real-ESRGAN `realesr-general-x4v3.onnx`。
- 抠像未更换：仍是 SlimSAM / IS-Net / RVM 这一套。
- 设置界面里 SenseVoice 的下载按钮链路已通，但未在 GUI 里点过一遍（本轮只做无窗口验证）。

### 当前软件版本

`concat 0.2.14`，AstraCut 分支 `main`。

## 2. 技术实现

### 新增和修改的文件

| 文件 | 变化 |
|---|---|
| `src/crates/concat-speech/src/sense_voice.rs` | 新增，777 行 |
| `src/crates/concat-speech/src/transcribe.rs` | +188 / -15 |
| `src/crates/concat-speech/src/lib.rs` | +2（`sense-voice` feature 导出） |
| `src/crates/concat-speech/Cargo.toml` | +3（`sense-voice` feature） |
| `src/crates/concat/Cargo.toml` | 启用 `sense-voice` |
| `src/crates/concat/src/package_zh.rs` | +8 / -2（两个新模型中文名） |
| `THIRD_PARTY_NOTICES.md` | 本轮追加 SenseVoice 署名 |

### 核心架构和模块变化

识别路由从「whisper / Parakeet 二选一」变成「whisper / Parakeet / SenseVoice 三选一」：

```
Transcriber::run
  ├─ is_sense(model_id)      → run_sense   （中/粤/英/日/韩，CTC）
  ├─ is_fast(model_id)       → run_fast    （Parakeet，25 种欧洲语言）
  └─ 其它                    → whisper.cpp（含 large-v3-turbo）
```

三条路共用同一套 `SpeechReel`（Silero 找语音 → 剪出语音段 → 拼接）、
`words::settle`（把词头贴到检测到的语音起点）与 `words::captions`（排字幕）。
所以换模型不会产生第二套时间线或第二种字幕布局。

### 实际复用的开源项目、模型和组件

| 项目/模型 | 用途 | 许可证 | 复用方式 |
|---|---|---|---|
| SenseVoice Small（FunAudioLLM / `iic/SenseVoiceSmall`） | 中文优先 ASR | MIT | 直接用 k2-fsa 导出的 int8 ONNX 图与 `tokens.txt`；前端与解码自研 |
| whisper.cpp 官方 `ggml-*` 转换 | 多语言 ASR 兜底 | MIT | 已在使用，本轮只加 `large-v3-turbo` 一行 |
| sherpa-onnx SenseVoice 导出（csukuangfj 仓库） | 提供 ONNX 产物 | MIT | 只取模型文件，不引 sherpa-onnx 代码 |
| kaldi-native-fbank（Python，仅验证用） | 校验自研 fbank 参数 | MIT | 只在 `audit/round-16/sv_verify.py` 里做对拍，不进产品 |

### 哪些是复用、哪些是适配、哪些是自研

- 复用：模型权重与词表（原样下载，带 SHA256 校验）。
- 适配：`concat_infer`（ORT 封装）里的 `cached` / `Model::run` / DirectML 回退，
  加上 `SpeechReel` 与 `captions` 的既有管线。
- 自研：`sense_voice.rs` 全部前端（fbank、LFR、归一化）、CTC 解码、聚句与时间戳。

## 3. AI 能力验证

### 使用的模型及版本

- SenseVoice Small int8 ONNX，`model.int8.onnx` 239,233,841 字节，
  SHA256 `c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51`；
  `tokens.txt` 315,894 字节，
  SHA256 `f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc`。
- 模型 metadata：`lfr_window_size=7`、`lfr_window_shift=6`、`lang_zh=3`、`with_itn=14`、
  `vocab_size=25055`、`model_type=sense_voice_ctc`。
- 下载来源：`https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/`
  （commit `2365baeacb507f821a0c8120fcee3d484dba7a07`）。

### 输入素材及长度

`audit/round-7/final.mp4` 截取前 20.7 秒，转 16 kHz 单声道 WAV
（`audit/round-16/sv-sample.wav`，662,948 字节）。这段素材来自此前轮次的飘柔口播成片。

### AI 实际识别和理解的内容

Rust 引擎内真实输出（`cargo test ... real_audio_is_heard -- --ignored --nocapture`）：

```
heard 8 line(s) in 20.7 s of sound in 0.7 s
   0.42-   4.50  把他的主主要这个核心人物留在淮南也回不去了。
   4.56-   6.12  老铁，这也回不去西安了，
   6.48-  10.08  搞搞得要啥给他啥，反正就是让他乐不思蜀就行了。
  10.38-  12.60  现在也是坐在我旁边了，非常开心。
  12.66-  14.82  现在就是还哪鸡巴有飘柔，
  14.82-  16.08  咱也不用管飘柔了，对不对？
  16.14-  19.50  将军管啥飘柔啊，在这天天陪我直播不停吗，
  19.62-  20.71  我直播完了，礼物给你分一半儿。
```

对比同段音频用 whisper `base` 的结果：SenseVoice 带标点、断句更贴合口语、
没有把「乐不思蜀」听成别的词。`base` 在中文上的断句与标点是明显更差的。

### 不能完成或容易出错的情况

- SenseVoice 不做逐字时间戳，只有词/句级；本轮给它的是 LFR 帧（60 ms）精度。
- 模型自带的 `<|HAPPY|>`、`<|Speech|>` 等事件/情绪标记被丢弃，没有进入字幕，
  也没有被用来做包装决策。
- 说话人分离不在 SenseVoice 能力内，本轮没有做。
- 20.7 秒样本上有口误原样保留（「主主要」「搞搞得」），这是模型的忠实转写，
  属于后续纠错模块的输入，本轮没有纠错。

## 4. 真实测试

### 测试素材

- 音频：`audit/round-16/sv-sample.wav`（20.7 s，16 kHz mono PCM16）。
- 模型目录：`audit/round-16/sv/whisper-models/sense-voice-small/`。

### 测试步骤

1. 从 hf-mirror 下载 `model.int8.onnx` 与 `tokens.txt`，核对字节数与 SHA256。
2. `python audit/round-16/sv_verify.py` 用 kaldi-native-fbank 对拍自研前端，
   确认 fbank 参数与 LFR 行为一致。
3. `cargo check -p concat-speech --features sense-voice` → 通过。
4. `cargo test -p concat-speech --features sense-voice --lib` → 48 passed / 0 failed / 3 ignored。
5. `cargo test ... real_audio_is_heard -- --ignored --nocapture` → 真实音频 8 行中文。
6. `cargo build -p concat --bin astracut --profile quick` → 成功。

### 测试结果

全部通过，唯一一次失败是构建环境问题（见下）。

### 实际耗时

| 步骤 | 耗时 |
|---|---|
| SenseVoice 推理（20.7 s 音频） | 0.7 s（首次含模型加载约 1.0 s） |
| `concat-speech` 单测 | 0.31 s（编译 7.8 s） |
| 完整 `astracut` 构建（quick） | 3 m 32 s |

### CPU/GPU 使用情况

本机 `C:\WINDOWS\system32\onnxruntime.dll` 是 1.17.1，与项目要求的 1.28 / API 27
冲突，测试进程最初直接 panic（`Failed to initialize ORT API`）。把 1.28 的
`onnxruntime.dll` 放到测试 exe 同目录后才跑通——这是环境问题，不是代码问题。
本轮实测 SenseVoice 走的是 CPU provider；DirectML 路径没有在本机验证成功，
`concat_infer::accelerator()` 在本机的输出未记录到日志，因此不能声称 GPU 加速已生效。

### 内存占用

未采集。这是本轮缺口。

### 导出文件信息

本轮没有重新导出视频。上一轮成片仍为 4K50 H.264；本轮改动只影响字幕来源。

### 测试截图和日志保存位置

- `audit/round-16/sv-out.txt`（Python 对拍输出）
- `audit/round-16/sv-sample.wav`
- `audit/round-16/sv/`（模型副本）
- 截图：无。本轮全部是无窗口验证。

## 5. 成片质量

本轮没有产出新成片，所以没有可对比的成片质量数据。唯一可确认的是：
同一段 20.7 秒素材，SenseVoice 的中文转写与断句显著优于 whisper `base`，
带标点，错字更少（「乐不思蜀」正确）。

## 6. 回归测试

| 项目 | 结果 |
|---|---|
| `cargo test -p concat-speech --features sense-voice --lib` | 48 passed / 0 failed / 3 ignored |
| `cargo check -p concat-speech --features sense-voice` | 通过 |
| `cargo build -p concat --bin astracut --profile quick` | 通过（3 m 32 s） |
| TypeScript 检查 | 不适用（本项目是 Rust + Slint，无 TS） |
| 原有功能回归 | 未在 GUI 内回归。本轮只做编译与单测级回归。 |

## 7. Git

- 代码提交：`314cabc6` — "Hear Chinese with SenseVoice Small, and offer whisper large-v3-turbo"
- 本报告与 `THIRD_PARTY_NOTICES.md` 随后单独提交。
- 当前分支：`main`，remote `https://github.com/ccc782/astracut.git`
- 推送状态：见本轮末尾实际推送结果。
- 工作区：提交后应为干净。

## 8. 下一轮

### 当前最重要的缺陷

1. 设置界面里新的 SenseVoice 与 large-v3-turbo 没在 GUI 里点过下载/删除。
   代码路径通了，界面链路没有人工验证。
2. GPU 未证实。DirectML 路径在本机仍未确认，`onnxruntime.dll` 版本冲突
   说明打包环境还需要固定 ORT 版本。
3. TTS / 增强 / 抠像仍是旧模型，与「全部向剪映对齐」还差三块。
4. 没有新的成片。AI 剪辑链路没有用 SenseVoice 的新字幕重跑一遍。

### 下一轮建议解决的问题

1. 用 SenseVoice 字幕重跑飘柔素材的粗剪 → 时间线 → 导出，出一条新成片并评估。
2. 固定 ORT 版本（把 1.28 DLL 纳入打包与测试 PATH），把 DirectML 是否生效写进日志。
3. TTS 中文：评估 Kokoro 中文嗓音的可用性，或换 CosyVoice（Apache-2.0）。
4. 抠像：评估 BiRefNet（MIT）替换现有 SlimSAM/IS-Net 组合。

### 尚未完成的任务

- `large-v3-turbo` 没有塞进便携包（1.6 GB，改为运行时按需下载，
  文件暂存 `audit/round-16/models-on-demand/`）。
- 说话人分离、ASR 纠错、切点质量、AI 面板——全部未动。

## 9. 结论

### 已实际完成并验证

- SenseVoice 从 hf-mirror 实际下载、SHA256 核对、编译进引擎、单元测试通过、
  真实中文音频在 Rust 引擎内输出 8 行带标点字幕。
- `large-v3-turbo` 加入模型表，文件已实拉核对。
- 完整 `astracut` 可执行文件构建成功（235,108,352 字节）。

### 已实现但尚未验证

- GUI 里 SenseVoice 的下载/删除/状态显示。
- DirectML 加速路径。

### 仅有设计或接口

- 无。本轮没有写空接口。

### 尚未实现

- TTS 中文化对齐、画质增强替换、抠像替换、说话人分离、ASR 纠错、
  新成片导出与质量评估。
