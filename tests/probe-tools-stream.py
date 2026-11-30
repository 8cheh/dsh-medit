"""实测流式（SSE）下模型会不会发出 tool_calls 增量。

medit 的聊天用 `stream: true`（llm.py run_openai），靠解析
`choices[].delta.tool_calls[]` 组装工具调用。所以必须验证流式这条路径，
非流式通了不代表流式也通。

用法：
  python probe-tools-stream.py http://127.0.0.1:<DSH端口>
"""
import json
import sys
import urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:<DSH端口>"
URL = BASE + "/medit/api/llm/v1/chat/completions"

TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "add_drums",
            "description": "Add a drum pattern to the song.",
            "parameters": {
                "type": "object",
                "properties": {
                    "genre": {"type": "string"},
                    "bar": {"type": "number"},
                    "bars": {"type": "number"},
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
    "stream": True,
}

req = urllib.request.Request(
    URL, data=json.dumps(body).encode("utf-8"),
    headers={"content-type": "application/json", "accept": "text/event-stream"}, method="POST",
)

# 像 medit 那样累加 delta
text = ""
calls = {}
finish = None
n_events = 0
done = False

try:
    with urllib.request.urlopen(req, timeout=180) as r:
        print("HTTP", r.status, "content-type:", r.headers.get("content-type"))
        for raw in r:
            line = raw.decode("utf-8", "replace").strip()
            if not line.startswith("data: "):
                continue
            payload = line[6:].strip()
            if payload == "[DONE]":
                done = True
                break
            try:
                ev = json.loads(payload)
            except Exception:
                continue
            n_events += 1
            for ch in ev.get("choices") or []:
                d = ch.get("delta") or {}
                if d.get("content"):
                    text += d["content"]
                for tc in d.get("tool_calls") or []:
                    slot = calls.setdefault(tc.get("index", 0), {"id": "", "name": "", "args": ""})
                    slot["id"] = tc.get("id") or slot["id"]
                    fn = tc.get("function") or {}
                    slot["name"] += fn.get("name") or ""
                    slot["args"] += fn.get("arguments") or ""
                if ch.get("finish_reason"):
                    finish = ch["finish_reason"]

    print("SSE 事件数:", n_events, "| [DONE]:", done, "| finish_reason:", finish)
    print("文本:", repr(text[:200]))
    print("工具调用:", len(calls))
    for i, c in sorted(calls.items()):
        print("   -", c["name"], "| id:", c["id"], "| args:", c["args"])

    ok = bool(calls) and done
    if not calls:
        print("\nRESULT: FAIL - 流式下没有 tool_calls 增量；medit 的聊天因此不会显示工具调用")
    elif not done:
        print("\nRESULT: FAIL - 有工具调用但流没有以 [DONE] 结束")
    else:
        print("\nRESULT: PASS - 流式工具调用正常，medit 能显示")
    sys.exit(0 if ok else 1)
except Exception as e:
    print("ERR", type(e).__name__, str(e)[:400])
    sys.exit(1)
