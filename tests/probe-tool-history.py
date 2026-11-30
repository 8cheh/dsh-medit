"""验证 DSH 的 messages 能不能表示"工具调用 + 工具结果"的多轮对话。

背景：medit 的聊天每一轮都会把上一轮的工具调用和结果放进 history
（role: assistant 带 tool_calls，role: tool 带结果）。我的代理最初把
role:"tool" 整个丢掉、也不保留 assistant 的 tool_calls，于是模型第二轮
看不到工具结果 → 返回空 → 聊天框什么都不显示。

DSH 的 Message 形状（从 dsh-llm 源码读到）：
  assistant: { role:"assistant", content:[{type:"tool-call", id, name, arguments}], source:{kind:"model",...} }
  tool 结果: { role:"tool", source:{kind:"tool", callId}, toolCallId, content:[...], isError }
  另外每条都要 id。

这个探针把这套形状直接喂给 /medit/api/llm/v1/chat/completions，
看 DSH 接受不接受、模型能不能基于工具结果给出最终回答。
"""
import json
import sys
import urllib.error
import urllib.request
import uuid

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:<DSH端口>"
URL = BASE + "/medit/api/llm/v1/chat/completions"


def uid():
    return str(uuid.uuid4())


# 用 OpenAI 协议把多轮工具对话表达出来（代理负责翻译成 DSH 的 Message）
messages = [
    {"role": "system", "content": "You are a music assistant. Be very short."},
    {"role": "user", "content": "Add a rock drum pattern, then tell me in one word what you did."},
    {
        "role": "assistant",
        "content": None,
        "tool_calls": [
            {
                "id": "call_probe_1",
                "type": "function",
                "function": {"name": "add_drums", "arguments": '{"genre":"rock","bars":4}'},
            }
        ],
    },
    {
        "role": "tool",
        "tool_call_id": "call_probe_1",
        "content": '{"clip":"C123","track":"Drums","bars":4,"notes":48}',
    },
]

body = {"model": "ignored", "messages": messages, "stream": False}
req = urllib.request.Request(
    URL, data=json.dumps(body).encode("utf-8"),
    headers={"content-type": "application/json"}, method="POST",
)

try:
    r = urllib.request.urlopen(req, timeout=180)
    d = json.load(r)
    ch = (d.get("choices") or [{}])[0]
    msg = ch.get("message") or {}
    text = msg.get("content") or ""
    print("HTTP", r.status, "| finish:", ch.get("finish_reason"))
    print("reply:", repr(text[:300]))
    print("tool_calls:", len(msg.get("tool_calls") or []))
    if text.strip():
        print("\nRESULT: PASS —— 模型看得到工具结果，并给出了最终回答")
        sys.exit(0)
    print("\nRESULT: FAIL —— 模型没有产出文本（说明工具结果没传进去）")
    sys.exit(1)
except urllib.error.HTTPError as e:
    print("HTTPError", e.code)
    print(e.read()[:1000].decode("utf-8", "replace"))
    sys.exit(1)
except Exception as e:
    print("ERR", type(e).__name__, str(e)[:400])
    sys.exit(1)
