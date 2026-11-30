"""复现 medit 的真实请求：一次带 90+ 个工具，看流式返回是否还有内容。

我的探针只带 1 个工具时正常；medit 的聊天带全部 MCP 工具（~91 个）。
怀疑工具数量 / 请求体大小是瓶颈。

用法：
  python probe-many-tools.py http://127.0.0.1:<DSH端口>
"""
import json
import sys
import urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:<DSH端口>"
URL = BASE + "/medit/api/llm/v1/chat/completions"


def make_tool(i):
    """造一个和真实 medit 工具形状接近的定义（带 JSON Schema 和说明）。"""
    return {
        "type": "function",
        "function": {
            "name": f"tool_{i}",
            "description": (
                f"Tool number {i} of the medit music editor. Adds or edits something "
                f"in the currently open song. Every change is undoable with Ctrl+Z."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "track": {"type": "string", "description": "track name or id"},
                    "bar": {"type": "number", "description": "start bar, 1-based"},
                    "bars": {"type": "number", "description": "length in bars"},
                    "style": {"type": "string", "description": "one of the accepted styles"},
                },
                "required": ["track"],
            },
        },
    }


def run(n_tools, stream):
    tools = [make_tool(i) for i in range(n_tools)]
    body = {
        "model": "ignored",
        "messages": [
            {"role": "system", "content": "You are a music assistant with tools. Call a tool when asked."},
            {"role": "user", "content": "Use any tool to add a drum pattern, then say one short sentence."},
        ],
        "tools": tools,
        "stream": stream,
    }
    payload = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        URL, data=payload,
        headers={"content-type": "application/json",
                 **({"accept": "text/event-stream"} if stream else {})},
        method="POST",
    )
    size_kb = len(payload) / 1024
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            if not stream:
                d = json.load(r)
                ch = (d.get("choices") or [{}])[0]
                msg = ch.get("message") or {}
                return {
                    "ok": True, "size_kb": size_kb,
                    "text_len": len(msg.get("content") or ""),
                    "tools": len(msg.get("tool_calls") or []),
                }
            text, calls, events, done = "", 0, 0, False
            for raw in r:
                line = raw.decode("utf-8", "replace").strip()
                if not line.startswith("data: "):
                    continue
                p = line[6:].strip()
                if p == "[DONE]":
                    done = True
                    break
                try:
                    ev = json.loads(p)
                except Exception:
                    continue
                events += 1
                for c in ev.get("choices") or []:
                    dd = c.get("delta") or {}
                    if dd.get("content"):
                        text += dd["content"]
                    if dd.get("tool_calls"):
                        calls += len(dd["tool_calls"])
            return {"ok": True, "size_kb": size_kb, "text_len": len(text),
                    "tool_deltas": calls, "events": events, "done": done}
    except urllib.error.HTTPError as e:
        return {"ok": False, "size_kb": size_kb, "code": e.code,
                "body": e.read()[:300].decode("utf-8", "replace")}
    except Exception as e:
        return {"ok": False, "size_kb": size_kb, "err": f"{type(e).__name__}: {str(e)[:200]}"}


print("=== 非流式 ===")
for n in (1, 10, 50, 91):
    r = run(n, False)
    print(f"  {n:>3} 个工具 ({r.get('size_kb',0):.0f} KB):", r)

print("\n=== 流式（medit 实际用的）===")
bad = 0
for n in (1, 10, 50, 91):
    r = run(n, True)
    print(f"  {n:>3} 个工具 ({r.get('size_kb',0):.0f} KB):", r)
    if r.get("ok") and r.get("events", 0) == 0:
        bad += 1

print()
if bad:
    print(f"RESULT: FAIL —— {bad} 个流式请求返回了空流（就是聊天框什么都不显示的原因）")
    sys.exit(1)
print("RESULT: PASS —— 工具数量不是瓶颈")
