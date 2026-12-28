# StepAudio Studio

本地版 [audio.stepfun.com/playground](https://audio.stepfun.com/playground)（StepFun 的 Voice AI Lab）复刻。
区别只有一处：官方 playground 只吃积分，这里全部走 **Step Plan 套餐额度**（`/step_plan/v1`）。

> 非官方项目，与 StepFun（阶跃星辰）无关联；接口按公开文档调用。

零依赖：Python 3.9+ 标准库 + 原生 HTML/CSS/JS，无 npm、无 pip 安装。

## 启动

```bash
cd stepaudio-studio
python3 server.py                 # http://127.0.0.1:8188（只监听本机）
python3 server.py --host 0.0.0.0  # 局域网 / 反代可达
python3 server.py --port 9000     # 换端口
```

Key 读取顺序：环境变量 `STEPFUN_API_KEY` / `STEP_API_KEY` → 本目录 `.env`（也会尝试 `~/.hermes/.env`，Hermes Agent 用户的默认位置）。

本地打开 http://127.0.0.1:8188 即可。

**对外暴露时**请自行加一层反代认证；应用本身也支持可选 HTTP Basic：
`STEPAUDIO_AUTH=user:pass`，或 `STEPAUDIO_AUTH_USER` + `STEPAUDIO_AUTH_PASS_ENV`
（口令变量名，从 `~/.hermes/.env` 读）。启用后除 `/api/health` 外都要认证。

## 七个页面 → Step Plan 端点

| 页面 | 功能 | Step Plan 端点 |
|---|---|---|
| 语音合成 | TTS、语气 instruction、语速/音量/格式 | `POST /step_plan/v1/audio/speech`（`stepaudio-3-tts`） |
| 声音设计 | 一句话描述音色 + 试听 | `POST /step_plan/v1/audio/generate`（`stepaudio-3-gen`，`text_to_audio`） |
| 语音识别 | 上传 / 录音，带时间戳文本（SSE） | `POST /step_plan/v1/audio/asr/sse`（`stepaudio-3-asr-max`） |
| 实时语音 | 全双工语音对话 | `WS /step_plan/v1/realtime?model=stepaudio-3-realtime` |
| 生成 | 场景 + 角色 + 脚本（人声/音效/BGM） | `POST /step_plan/v1/audio/generate`（`stepaudio-3-gen`） |
| 音乐 | 歌曲创作 / 歌曲改编 / 清唱配乐（异步） | `POST /step_plan/v1/audio/music/submit` + `/query`（`stepaudio-3-music`） |
| 声音库 | 6 个系统音色 + 复制 ID | 静态清单（来自官方声音库） |

## 说明与限制

- **Realtime**：浏览器直连 `wss://api.stepfun.com/step_plan/v1/realtime`，认证走 OpenAI 风格的
  `Sec-WebSocket-Protocol: realtime, openai-insecure-api-key.<STEPFUN_API_KEY>` 子协议；
  所以 `/api/realtime/session` 会把 key 交给页面（仅同源、经认证的请求拿得到；对外部署时认证层不能关）。
  麦克风 24 kHz PCM16，播放 `response.audio.delta`（24 kHz PCM16）。
- **声音克隆**没做：`create-voice` 不在 Step Plan 公告的接口清单里。
- **音乐**是异步长任务：提交 → 每 5 秒轮询（查询抖动自动重试）→ `SUCCESS` 返回 base64 `audio`，一般 1–3 分钟。
  `SUCCESS` 时服务端把音频和元数据落盘到 `data/music/`（gitignored），刷新页面后「我的创作」仍在；
  没填歌名/歌词时：歌词用 `rewritten_lyrics`，歌名由 `step-3.5-flash` 根据歌词自动起（`/api/music/library` 列表 + `/api/music/library/<id>` 音频 + `DELETE /api/music/library/<id>` 删除，音频一起删）。
  「AI 写词」按钮走 `POST /api/music/lyrics`（`step-3.7-flash`，`reasoning_effort: low`）按描述/主题写一版歌词；
  「随机灵感」走 `POST /api/music/idea`（`step-3.7-flash`）现写一条音乐描述，失败回退本地 7 条；
  「AI 优化」走 `POST /api/music/optimize` 把你自己写的描述改写成更适合音乐生成的版本；
  提交后的 task_id 存在 localStorage，刷新页面会接着轮询（15 分钟内有效）。
- **额度**：顶栏的「额度」pill 来自 `GET /api/usage`（转发 `GET /step_plan/v1/usage`），点击可刷新。
- **ASR 时间戳**来自 SSE 的 `transcript.text.delta`（`start_time`/`end_time`，ms），服务端聚合后返回。
- 浏览器只和 `server.py` 说话；key 只在 `server.py` 进程里（仅 `/api/realtime/session` 按 realtime 协议需要下发），不写进前端文件。
- 录音（ASR 页）用 AudioContext PCM → WAV(16k) 处理；Realtime 页直接 PCM16 24k 流。

## 文件

```
server.py           # 本地 HTTP 服务 + Step Plan 代理（stdlib）
static/index.html   # 七页 UI
static/style.css
static/app.js       # 页面逻辑（TTS/设计/ASR/Realtime/Gen/Music/声音库）
```

## License

MIT
