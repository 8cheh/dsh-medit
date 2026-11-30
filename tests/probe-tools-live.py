"""实测：通过插件的 OpenAI 兼容端点，模型会不会发出工具调用。

用户反馈"聊天框根本不显示 AI 在做什么"。medit 的聊天靠 tool 事件显示进度
（chat.py 发 `tool` / `tool_done`），而 tool 事件只在模型真的返回 tool_calls
时才产生。所以先验证这条链：给了 tools，模型会不会调。

用法：
  python probe-tools-live.py http://127.0.0.1:<DSH端口>
"""
import json
import sys
import urllib.error
import urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:<DSH端口>"
URL = BASE + "/medit/api/llm/v1/chat/completions"

# 一个最小但真实的工具定义（形状按 OpenAI 协议给，插件负责翻译成 DSH 的）
TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "add_drums",
            "description": "Add a drum pattern to the song.",
            "parameters": {
                "type": "object",
                "properties": {
                    "genre": {"type": "string", "description": "pop, rock, house, lofi, trap..."},
                    "bar": {"type": "number", "description": "start bar, 1-based"},
                    "bars": {"type": "number", "description": "how many bars"},
                },
                "required": ["genre"],
            },
        },
    }
]

body = {
    "model": "ignored",
    "messages": [
        {"role": "system", "content": "You are a music assistant with tools. Call a tool when asked."},
        {"role": "user", "content": "Add a 4-bar rock drum pattern starting at bar 1. Use the tool."},
    ],
    "tools": TOOLS,
    "stream": False,
}

req = urllib.request.Request(
    URL, data=json.dumps(body).encode("utf-8"),
    headers={"content-type": "application/json"}, method="POST",
)

try:
    r = urllib.request.urlopen(req, timeout=180)
    d = json.load(r)
    choice = (d.get("choices") or [{}])[0]
    msg = choice.get("message") or {}
    print("HTTP", r.status)
    print("finish_reason:", choice.get("finish_reason"))
    content = msg.get("content")
    print("content:", repr((content or "")[:200]))
    tcs = msg.get("tool_calls") or []
    print("tool_calls:", len(tcs))
    for tc in tcs:
        fn = tc.get("function") or {}
        print("   -", fn.get("name"), fn.get("arguments"))
    if tcs:
        print("\nRESULT: PASS - the model issued tool calls (medit would show them)")
        sys.exit(0)
    print("\nRESULT: FAIL - the model replied without calling any tool")
    sys.exit(1)
except urllib.error.HTTPError as e:
    print("HTTPError", e.code)
    print(e.read()[:800].decode("utf-8", "replace"))
    sys.exit(1)
except Exception as e:
    print("ERR", type(e).__name__, str(e)[:400])
    sys.exit(1)
