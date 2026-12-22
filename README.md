# B站实时悬浮字幕 Pro (BiliSub Pro)

[![Manifest V3](https://img.shields.io/badge/Chrome%20%2F%20Edge-Manifest%20V3-23ade5)](#安装扩展)
[![Version](https://img.shields.io/badge/version-1.12.0-fb7299)](#更新亮点)
[![Local ASR](https://img.shields.io/badge/Local%20ASR-SenseVoiceSmall%20~45ms-4ade80)](#本地极速语音识别与声纹断句推荐)

一款适用于 **Chrome / Edge（Manifest V3）** 的 Bilibili 实时字幕浏览器扩展，覆盖 **B 站视频（普通视频 / 分 P / 番剧 / 播单）** 与 **B 站直播间（`live.bilibili.com`）**。

优先自动加载 B 站自带 CC / AI 字幕；在无官方字幕或直播间场景下，支持一键开启**静默内录实时语音转字幕**（内置本地纯 CPU ~45ms 极速 **SenseVoiceSmall + 3D-Speaker 中文声纹换人断句**，同时兼容 Groq / 硅基流动 / Gemini / 本地 Whisper）。

---

## 核心功能

### 1. B 站自带字幕 + 实时语音识别双引擎
* **B 站原生 CC / AI 字幕**：`MAIN` 世界无感嗅探 `/x/player/wbi/v2` + WBI 签名主动拉取双保险；完整支持 B 站 SPA 切换推荐视频、分 P 与番剧自动清理旧字幕并重载新轨道。
* **零麦克风静默内录音频**：直接捕获 `<video>` 数字音轨（支持 `captureStream` / `MediaElementAudioSourceNode` **静音看播内录**，以及 MV3 `tabCapture` + Offscreen 兜底）。
* **多 ASR 引擎一键切换**：
  * **本地 SenseVoiceSmall ONNX（默认推荐）**：基于 `sherpa-onnx` INT8 量化版，**纯 CPU 推理 2 秒中文音频仅 ~45ms**，零网络延迟、不限流、不排队、永久免费，支持点击扩展按钮后台无黑框自动拉起。
  * **云端免费预设**：内置 **Groq (`whisper-large-v3-turbo`)**、**硅基流动 (`SenseVoiceSmall`)**、**OpenAI Whisper**、**Google Gemini Flash（一步直出双语）**。
  * **本地 Whisper 兼容**：支持 `faster-whisper`、`/v1/audio/transcriptions`、`whisper.cpp (/inference)`、`whisper-asr-webservice (/asr)`。
  * **浏览器原生 Web Speech API**：可选降级方案。

### 2. 低延迟流式整句 + 中文声纹按音色断句
* **边说边出流式预览 + 智能整句合并**：开口约 `0.5s` 即在当前行原地生长草稿；支持未完句自动原地合句，减少频繁换行。
* **3D-Speaker 中文声纹说话人区分**：
  * 本地集成阿里 `3dspeaker_speech_campplus` 192 维声纹模型（与 SenseVoiceSmall 合并推理总计仅 **~80ms**）；
  * 检测到换人/音色变化时**强制禁止合句并立刻起新行**，且支持对 `>=2.6s` 无停顿接话片段做**句内换人自动切分**；
  * 行首与历史记录抽屉自动展示极简**说话人颜色小圆点 + 编号**（`● 1` / `● 2` / `● 3`…），切视频或清空记录时自动重置。

### 3. 全链路准确率增强套件
* **Web Audio 人声增强预处理**：仅接在 ASR 内录分支（不影响原视频/直播扬声器音质），串联 `85Hz` 高通 + `1800Hz` 人声增益 + `7200Hz` 低通 + 动态压缩器，抗游戏音效与 BGM 干扰。
* **直播间与视频场景识别 + 弹幕热词挖掘**：自动识别 9 大常见分区（鸣潮、王者荣耀/KPL、LOL、星穹铁道、原神、FPS、科技编程、体育、虚拟主播等），后台无感挖掘直播聊天区/视频弹幕与简介高频专有名词，过滤“天选福袋”抽奖刷屏与水词。
* **自定义热词与纠错本**：支持纯词条与 `错词=正词` 强制纠偏（如 `明朝=鸣潮`），同时内置 Whisper 静音幻觉拦截、复读循环折叠、跨段重叠音频去重。
* **可选极速小模型上下文精修**：使用云端 Key 时自动异步润色同音错字与标点，**0ms 额外首字等待**。

### 4. 可自由拖拽、缩放与动态行数的悬浮字幕 UI（Shadow DOM 隔离）
* **全场景自适应挂载**：普通 / 宽屏 / 网页全屏 / **原生全屏**自动跟随；无语音/无字幕空档期默认保持背景不消失（可在样式页开关）。
* **自由拖拽位置 & 边缘拖拽改大小**：悬停字幕框可拖拽任意位置或拉动左右/底部/角落手柄调整宽高（双击手柄恢复自适应），并支持位置锁定。
* **字幕行数随框高实时调整（1 ~ 10 行）**：拉高字幕框自动向上展开更多上下文历史行，拉矮自动收为单行，同时兼容实时 ASR 与 B 站自带字幕。
* **极简右上角声轨电平**：去掉冗余文字横幅，仅在字幕框右上角保留 4 柱实时声轨波形。
* **双语对照与导出**：支持双语/仅主/仅副切换、单轨实时翻译（Google 免费翻译或 OpenAI 兼容模型）、历史记录抽屉一键复制，以及导出 `.srt` / `.txt`。

---

## 安装扩展

1. 克隆或下载本项目到本地。
2. 打开浏览器扩展管理页：
   * Edge：`edge://extensions`
   * Chrome：`chrome://extensions`
3. 开启 **开发者模式（Developer mode）**。
4. 点击 **加载解压缩的扩展（Load unpacked）**，选择本项目根目录。
5. 打开任意 B 站视频页（`bilibili.com/video/...`）或直播间（`live.bilibili.com/...`）刷新即可使用。

---

## 本地极速语音识别与声纹断句（推荐）

本地服务零重型依赖（无需 `fastapi` / `uvicorn` / `ffmpeg` / `torch`），纯 CPU 即可跑到 **~45ms（含声纹 ~80ms）**：

### 1. 安装依赖并下载模型（仅首次需要）

```powershell
# 1. 安装轻量推理引擎 sherpa-onnx（约 21 MB）
pip install -U sherpa-onnx numpy

# 2. 下载 SenseVoiceSmall INT8 中文多语语音模型（约 228 MB，自动走国内镜像）
python server/download_sensevoice.py

# 3. 下载 3D-Speaker 中文声纹模型（约 27 MB，用于按音色断句与说话人编号）
python server/download_speaker_model.py
```

### 2. 启动方式（三选一）

* **方式一：插件内全自动按需拉起（推荐，无黑框）**
  1. 双击运行一次 [server/install_native_host.bat](server/install_native_host.bat)（免管理员权限，写入当前用户 Edge / Chrome Native Messaging 注册表）。
  2. 在扩展管理页重新加载一次插件。
  3. 此后在 B 站点击 **「开启直播字幕 / 语音识别」** 时，插件会自动在后台静默启动本地服务。如需卸载自动拉起，运行 [server/uninstall_native_host.bat](server/uninstall_native_host.bat)。
* **方式二：手动终端启动（可实时查看转写与耗时日志）**
  双击 [server/start_whisper_server.bat](server/start_whisper_server.bat)，或运行：
  ```powershell
  python server/whisper_server.py --model sensevoice --host 127.0.0.1 --port 8000 --lang zh
  ```
* **方式三：切换回 faster-whisper（可选）**
  ```powershell
  python server/whisper_server.py --model small --host 127.0.0.1 --port 8000 --device auto
  ```

---

## 快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Alt + S` | 显示 / 隐藏悬浮字幕 |
| `Alt + R` | 开启 / 停止实时语音字幕（直播间与视频通用） |
| `Alt + H` | 展开 / 收起实时字幕历史记录抽屉 |
| `Alt + B` | 循环切换双语模式（双语对照 / 仅主字幕 / 仅副字幕） |
| `Alt + [` / `Alt + ]` | 字幕时间轴提前 / 延后 `0.5s` |

---

## 项目结构

```text
subtitle/
├── manifest.json                   # MV3 扩展清单 (v1.12.0)
├── icons/                          # 扩展图标
├── src/
│   ├── background/
│   │   └── service-worker.js       # B 站 WBI 字幕拉取、ASR/声纹代理、小模型纠错、Native Host 拉起
│   ├── content/
│   │   ├── page-bridge.js          # MAIN 世界嗅探播放器数据与 SPA 路由元数据
│   │   ├── audio-capturer.js       # 静默内录、人声滤波链、静音看播路由与流式采集
│   │   ├── overlay-ui.js           # Shadow DOM 悬浮字幕条、拖拽缩放、动态行数与说话人标识
│   │   └── content-main.js         # 字幕渲染主控、热词挖掘、整句合并与声纹换人断行
│   ├── offscreen/                  # MV3 tabCapture 后台静默音频采集文档
│   ├── popup/                      # 扩展弹窗设置界面（字幕 / 直播 / 外观 / 语音与翻译）
│   └── shared/
│       ├── constants.js            # 全局默认配置、预设与消息协议
│       ├── audio-utils.js          # 16kHz WAV 编码、自适应底噪 VAD 与流式快照
│       ├── context-booster.js      # 分区识别、弹幕热词挖掘、词典纠错、幻觉拦截与整句合并
│       ├── subtitle-engine.js      # 字幕轨解析、二分检索与 SRT/TXT 导出
│       └── md5.js                  # WBI 签名所需 MD5 实现
├── server/
│   ├── whisper_server.py           # 本地 SenseVoiceSmall + 3D-Speaker 声纹 + Whisper 服务
│   ├── native_host.py              # Chrome/Edge Native Messaging 自动拉起宿主
│   ├── download_sensevoice.py      # 一键下载 SenseVoiceSmall INT8 模型
│   ├── download_speaker_model.py   # 一键下载 3D-Speaker 中文声纹模型
│   └── *.bat / *.vbs               # Windows 一键启动与注册表安装脚本
└── tests/
    └── core.test.mjs               # Node.js 内置单元测试套件
```

---

## 运行单元测试

```powershell
node --test tests/core.test.mjs
```
