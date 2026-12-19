# 测试

十二套自动测试 + 两个需要本机环境的套件。全部通过才算完。

```bash
npm test              # 十二套自动测试（不需要 DSH 在跑，不需要装 medit）
npm run test:live     # 真实浏览器渲染
npm run test:host     # 真实起停 medit 进程
```

## 自动测试（`npm test`）

| 文件 | 验什么 |
| --- | --- |
| `check.mjs` | 静态检查 9 项：`package.json` 清单、`dsh.bundle.patch` 指向存在、`files[]` 覆盖所有运行时文件、`client.js` 的 loader 契约（id 与包名一致、id === main key）、`locale/*.json` 结构、`icon.svg` 无 `<script>`、无硬编码 hex 颜色、主题 token 使用 |
| `host-contract-test.mjs` | Host 契约 26 项：`inject` 必须是**字符串数组**（对象写法会让 Cordis 去等两个叫 `required`/`optional` 的服务，插件永远 pending、所有路由 404）、可选服务必须走 `optionalService()`、面板要用的每条路由都注册了、`status()` 带 assistant 字段、端点地址是绝对 URL |
| `client-test.mjs` | 用假 `__ModuleLoader__` + React 垫片真跑 `client.js`：四种 UI 状态都能出元素树、`props.t` 缺失不崩、零 hex 颜色、词表 key 中英双向对齐 |
| `contract-test.mjs` | `client.js` 的静态契约：slot 注册形状、状态分支判定、API 调用有超时和多基址、收到 HTTP 响应就停止轮换基址、错误有出口 |
| `undefined-ref-test.mjs` | 所有被调用的标识符都有声明。这条是「面板永远转圈」那个 bug 的护栏——`ReferenceError` 发生在渲染时，`setStatus` 从未执行，界面停在加载中 |
| `llm-proxy-test.mjs` | OpenAI 兼容代理 48 项：SSE 协议、`tool_calls` 增量、`[DONE]` 终止、usage、非流式、请求翻译、图片丢弃、空 messages 拒绝、上游中途报错仍能干净收尾。**另含 18 条多轮工具对话断言**：`role:"tool"` 必须保留、assistant 的 `tool_calls` 必须变成 `tool-call` 块、每条消息要有 `id`、第二轮请求要能完整转发 |
| `assistant-route-test.mjs` | 助理模型路由 20 项：默认**跟随 DSH 当前模型**、配置固定模型能覆盖、端点地址是绝对 URL、`status` 带助理信息、没有 llm 服务时给 503 而不是崩 |
| `capabilities-test.mjs` | 音频 AI 能力清单 28 项：空机器（只有 `audio_to_midi` 可用、`noEngine=true`、每项 hint 是可操作的安装指引）、全装的机器（6/6）、编辑器没跑（200 + 说明）、`/api/state` 返回 500（不崩） |
| `probe-cache-test.mjs` | 探活缓存的并发与失效：两条并发 `/status` 只打一次 `/api/state`（在途 Promise 合并）、失败的探活不进缓存、`stop()` 之后重新探活而不是报旧状态 |
| `mutation-test.mjs` | 变异验证 `llm-proxy-test.mjs`：把 usage 的嵌套剥离改回去（`chunk.usage` → `chunk`），对应的断言必须 FAIL——防止断言变成永远绿的空壳 |
| `verify-docs.mjs` | `docs/medit-tools.md` 与代码的一致性：文档里的工具名集合和 `mcp_server.py` 的注册表比对（上游源码不在时打印 `SKIP`，不假装比对过）；`client.js` 里报的 hex 颜色是否真实存在 |
| `selftest.mjs` | **测试自己的变异验证** 17 项：往副本里注入已知 bug（删 `inject`、加未定义标识符、改 loader id、塞 hex 颜色、加未列出的文件…），确认对应的检查真的会 FAIL。防止测试变成永远绿的空壳 |

## 需要本机环境的

| 文件 | 需要什么 | 验什么 |
| --- | --- | --- |
| `live-test.mjs` | 本机装了 Chrome 或 Edge | 用 headless 浏览器加载真实 `client.js`，确认渲染不抛异常、DAW iframe 和侧栏图标都出现、两套词表都填好了 |
| `host-test.mjs` | `DSH_MEDIT_PYTHON` 指向装了 medit 的解释器 | import 真 `index.js` 跑 `apply()`，起真端口打路由：`/status`、`/doctor`（报 95 工具）、`/ping`、`/start`。两种场景分别断言——端口空着时插件自起（`managed=true`，stop 会停掉它），端口已有 medit 时复用（`managed=false`，不去动别人起的进程）。DAW 页面 200 且无 `X-Frame-Options`（要能嵌 iframe） |

`host-test.mjs` 不设 `DSH_MEDIT_PYTHON` 也能跑，那时它断言的是「未配置时的行为」：
`installed=false`、`start` 干净拒绝并说明要配 `pythonPath`。

## 手动探针

`probe-*.py` 是排查用的，不在自动回归里（会真的调模型、消耗额度）：

| 文件 | 用途 |
| --- | --- |
| `probe-tools-stream.py` | 单轮：给一个工具，看流式下模型会不会发 `tool_calls` |
| `probe-tool-history.py` | **多轮**：把 `[assistant(tool_calls), tool(结果)]` 喂进去，看模型能不能基于工具结果回答。这个能抓到「AI 什么都不做」那个 bug |
| `probe-tools-live.py` | 单轮非流式 |
| `probe-many-tools.py` | 工具数量是不是瓶颈（1/10/50/91 个） |
| `probe-chat-live.py` | 直接打 medit 的 `/api/chat`，看它吐出哪些事件 |
| `probe-intercepted.py` | 拦截 medit 真正发出的 LLM 请求，同时看「发出去什么」和「收回来什么」 |
| `probe-assistant-live.py` | 向插件的 OpenAI 兼容端点发一次对话，确认 DSH 模型能应答 |

用 medit 自己的解释器跑（`probe-intercepted.py` 要 `import medit`）：

```bash
<medit-venv>/bin/python tests/probe-tool-history.py http://127.0.0.1:<DSH端口>
```

## 辅助工具

- `asar-extract.mjs` —— 从 `app.asar` 按需提取单个文件（排查 DSH 内部实现时用）
- `ctx.mjs` —— 在 minified 大文件里找关键词上下文
- `make-preview.mjs` —— 生成 UI 静态预览到 `.out/preview/`
- `make-live-test.mjs` —— 生成 `live-test.mjs` 用的 HTML

## 故障排查脚本

这几个不是测试，是用户遇到问题时用的。

| 文件 | 用途 |
| --- | --- |
| `check-export-permission.py` | 诊断「导出音频失败：System error」。打印当前进程的**完整性级别**，并真的往用户目录写一个 wav，指出哪个目录写不进去、为什么 |
| `fix-export-permission.bat` | Windows 修复：把目录的完整性级别从 Low 设回 Medium（需要管理员权限） |
| `fix-export-permission.sh` | macOS / Linux 的对应脚本，处理目录权限和 TCC 保护 |

用 medit 的 python 跑诊断：

```powershell
<medit-venv>\Scripts\python.exe tests\check-export-permission.py
```

细节见主 README 的「故障排查」一节。

