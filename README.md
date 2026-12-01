<p align="center">
  <img src="docs/screenshot.jpg" alt="dsh-medit：左栏 medit 入口，整页音乐编辑器面板，顶部是助理模型与音频 AI 引擎状态" width="440" />
</p>

# dsh-medit

把 [medit-mcp](https://pypi.org/project/medit-mcp/) 变成 [DSH](https://github.com/deepseek-ai) 插件：
左栏一个入口，点开是完整的音乐编辑器（DAW）；同时把 medit 的 95 个 MCP 工具交给智能体；
编辑器自带的「音乐生成助理」改用**你已经在 DSH 里配好的模型**，不用另外填 API key。

```
├── src/
│   ├── index.js          Host 半边：进程管理 + /medit/api 路由 + OpenAI 兼容端点
│   └── llm-proxy.js      OpenAI ↔ DSH ctx.llm.stream() 的协议翻译
├── client.js             Client 半边：左栏入口 + 整页面板（React 元素树，无构建步骤）
├── locale/{en,zh}.json   界面词表
├── cordis.patch.yml      bundle patch（两条：插件本体 + medit MCP 连接）
├── tests/                13 套测试（10 个自动 + live/host 需环境）
└── docs/medit-tools.md   95 个工具的清单与验证
```

## 为什么值得装

medit 本身是个很好用的非破坏性 DAW，但它的「音乐生成助理」要你自己去配
Anthropic / OpenAI / Gemini / Ollama 的 key。这个插件把这一层拆掉了：

- **助理直接用它已经在用的模型**。Host 半边在 `/medit/api/llm/v1` 开一个
  OpenAI 兼容端点，内部把请求翻译成 DSH 的 `ctx.llm.stream()`，再把流式 chunk
  翻回 OpenAI SSE。medit 以为自己连的是个 OpenAI 服务，实际上连的是你的 DSH。
- **跟随或固定**。默认跟随 DSH 当前选中的模型（你在 Harness 里换模型，助理跟着换）；
  也可以在配置里钉死某个 provider/model。
- **95 个工具双向可用**。智能体通过 MCP 拿 `mcp__medit__<tool>`；编辑器里的助理
  用的是同一批工具、同一套 schema。

## 安装

### 1. 准备 Python 环境

需要一个装了 `medit-mcp` 的 Python 3.12：

```bash
uv venv --python 3.12 /path/to/medit-venv
uv pip install --python /path/to/medit-venv/bin/python medit-mcp==0.4.0
```

Windows 上路径是 `C:\path\to\medit-venv\Scripts\python.exe`。

### 2. 装 bundle

用 DSH 的 `plugin_manager`（`action: install_bundle`）装这个仓库，不要手工改
profile 的 `package.json`。

### 3. 填配置

编辑 `cordis.patch.yml`（或装好后在设置里改），**至少填 `pythonPath`**：

```yaml
- id: dsh-medit
  config:
    pythonPath: '/path/to/medit-venv/bin/python'   # 必填
    meditHome: ''                                  # 留空 = medit 默认的 ~/.medit
```

`medit-mcp` 那条的 `command` 也要填成同一个解释器。

**这个仓库不带任何机器相关的默认值**：`pythonPath` / `meditHome` / `demucsPython`
默认都是空。留空时编辑器不会启动，面板会提示「pythonPath 未配置」。

### 4. 重启 DSH

Host 代码只在启动时加载。重启后左栏出现 medit 图标。

装好后可以打开 `GET /medit/api/doctor`，它会真的去 `import medit`，告诉你解释器
对不对、版本多少、工具数量是不是 95。

## 配置项

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `pythonPath` | `''`（**必填**） | 装了 medit-mcp 的解释器绝对路径 |
| `meditHome` | `''` | medit 的数据目录（预设 / 记忆 / 云配置）；留空 = `~/.medit` |
| `uiHost` | `127.0.0.1` | 编辑器监听地址 |
| `uiPort` | `8780` | 编辑器端口（medit 的默认值，不是 8000） |
| `autoStart` | `false` | 插件加载时是否直接拉起编辑器 |
| `startTimeoutMs` | `60000` | 等待 `/api/state` 就绪的上限 |
| `projectPath` | `''` | 打开指定工程；留空则用 medit 的默认新歌 |
| `demucsPython` | `''` | 分轨引擎（Demucs）所在 Python；留空 = 不启用分轨 |
| `assistantProvider` | `''` | 助理用哪个 DSH provider；留空 = 跟随 DSH 当前模型 |
| `assistantModel` | `''` | 助理用哪个模型；留空同上 |
| `exposeLlmEndpoint` | `true` | 把 DSH 模型暴露成 OpenAI 兼容端点 |

## 音乐生成助理用 DSH 的模型

面板上有一行「助理模型」，显示当前用的是哪个模型，点「让编辑器用它」就把它写进
medit 的助手配置（provider 设成 `custom`，地址指向本插件）。

地址必须是**绝对 URL**——medit 内部用字符串拼接再交给 urllib，相对路径解析不了。
插件用 `webServer.getOrigin()` 取 Host 的真实 origin，所以 DSH 端口变了也不用改。

### 一个踩过的坑：多轮工具对话必须完整保留

medit 的每次聊天是个循环，不是一问一答：

```
第 1 轮  模型返回 tool_calls  →  medit 执行工具
第 2 轮  把 [assistant(带 tool_calls), tool(工具结果)] 放进 history 再请求
```

代理最初只处理 `system`/`user`/`assistant`，把 `role: "tool"` **整个丢掉**，
也不保留 assistant 的 `tool_calls`。后果是第 1 轮工具真的执行了（歌里加了鼓），
但第 2 轮模型看不到工具结果，只能返回空答复 —— 用户看到的就是「AI 什么都不做」。

这比「不显示进度」严重得多，而且单轮探针完全测不出来（单轮是通的）。
现在 `tests/llm-proxy-test.mjs` 有 18 条断言锁住它，并用变异测试验证过：
把 `role:"tool"` 改回丢弃，会报 7 条 FAIL。

## 音频 AI 引擎（另一套东西）

别把「助理模型」和「音频生成引擎」搞混：

| | 干什么 | 靠什么 |
| --- | --- | --- |
| 助理模型 | 陪聊、出主意、调 95 个工具 | DSH 的模型（本插件代理） |
| 音频生成引擎 | `generate_song` / `generate_audio` 真正生成音频 | ComfyUI 或 ElevenLabs / Replicate |

看到 `no AI engine available: ComfyUI is not running ...` **不是插件坏了**，是没装
生成引擎。面板上的「音频 AI 引擎」卡片会逐项显示哪些能用、缺什么、装什么。

**没有生成引擎也完全能作曲**：medit 的内置合成器（synth / FM / 拨弦 / 鼓组 / 采样器）
和 31 种效果都是纯软件合成。实测在零生成引擎的机器上：建工程 → 曲式 → 鼓 → 和弦 →
贝斯 → 旋律 → 分析 → 母带 → 导出，全链路可用。

### 装上分轨（Demucs）

分轨是真跑在本机的神经网络音源分离，不需要 GPU：

```bash
python -m venv --without-pip "$DEMUCS"
uv pip install --python "$DEMUCS/bin/python" \
  --default-index https://download.pytorch.org/whl/cpu torch torchaudio
uv pip install --python "$DEMUCS/bin/python" demucs numpy
```

然后把它的解释器路径填进 `demucsPython`。实测在 Ryzen 7 8845HS（8 核 16 线程，纯 CPU）
上约 **0.1x 实时** —— 3 分钟的歌要 26 分钟。能用，适合挂着跑。

## 测试

```bash
npm test              # 10 套自动测试
npm run test:live     # 真实浏览器渲染（需要本机装了 Chrome/Edge）
npm run test:host     # 真实起停 medit（需要设 DSH_MEDIT_PYTHON）
npm run preview       # 生成 UI 静态预览
```

`test:host` 需要本机路径：

```powershell
$env:DSH_MEDIT_PYTHON = '<venv>\Scripts\python.exe'
$env:DSH_MEDIT_HOME   = '<medit 数据目录>'    # 可选
npm run test:host
```

不设也能跑：那时它断言的是「未配置时的行为」（`installed=false`、`start` 干净拒绝）。

测试清单和每套在验什么，见 [`tests/README.md`](tests/README.md)。

## 故障排查

### 导出音频失败：`System error`

```
writing ~47768_Electro Funk.wav failed:
Error opening 'C:\Users\you\Music\~47768_Electro Funk.wav': System error.
```

**这不是 medit 的 bug，也不是插件的 bug。** 这是 Windows 的**完整性级别**问题。

`~47768` 是 medit 导出时的临时文件（PID），它先写临时文件再改名，避免写一半崩掉
留下坏文件。失败发生在写临时文件那一步。

#### 原因

Windows 有「完整性级别」（Integrity Level）机制：低级别进程不能写高级别的对象。

如果你的**工作区目录被打了 Low 标签**，从这里启动的 Python 会被降到 Low IL 运行，
于是：

| | Low IL 进程 | Medium IL 进程 |
| --- | --- | --- |
| 写工作区（D 盘，Low） | ✅ | ✅ |
| 写用户目录（C 盘，Medium） | ❌ | ✅ |
| 读用户目录 | ✅ | ✅ |

这就解释了为什么「能读不能写」，而且「导出到工作区正常、导出到 Music 失败」。

#### 诊断

```powershell
<medit-venv>\Scripts\python.exe tests\check-export-permission.py
```

输出里的 `integrity level:` 如果是 `Low`，就是这个问题。

也可以直接看目录有没有标签：

```powershell
icacls "D:\your\workspace" | findstr /i Mandatory
```

有 `Low Mandatory Level` 就是它。

#### 修复

**Windows**（需要管理员权限，改 SACL 要 `SeSecurityPrivilege`）：

```powershell
# 修复当前目录
tests\fix-export-permission.bat

# 或指定目录
tests\fix-export-permission.bat "D:\your\workspace"
```

等价于一条命令：

```powershell
icacls "D:\your\workspace" /setintegritylevel Medium
```

**macOS / Linux**：

```bash
tests/fix-export-permission.sh ~/Music
```

这两个平台的导出失败通常是别的原因（目录不存在、没有写权限、macOS 的 TCC 保护），
脚本会给出对应的提示。

#### 为什么不改代码修

因为根因在操作系统层面，改代码只能绕过（比如导出到临时目录再复制），
但那样会引入新问题（跨盘复制、清理不干净）。把目录标签修对是更干净的解法。

## 已知限制

- **思考链不显示**。medit 的前端 bundle 里没有 `thinking` / `reasoning` 的渲染代码
  （`tool_done` 有，思考链没有）。工具调用会显示，思考过程不会。这是上游的限制，
  插件补不了。
- **参考图不转发**。请求里的 base64 `image_url` 会被丢弃 —— DSH 的图片必须经过它
  自己的 attachment 服务。纯图片没有文本时端点会回一句说明，不会返回空回复。
- **端口固定 8780**。这是 medit 自己的默认值；改 `uiPort` 也可以，但别和别的实例撞。

## 上游

- PyPI：<https://pypi.org/project/medit-mcp/>
- 本插件只做集成，不含 medit 源码。

## License

MIT
