"""真实调用一次插件的 OpenAI 兼容端点，确认 DSH 模型能应答。

这是整个"音乐生成助理用 DSH 模型"链路的最终验证：
medit 助手 → 插件 /medit/api/llm/v1 → ctx.llm.stream() → DSH provider。

用非流式，因为最容易判断成败；流式由 llm-proxy-test.mjs 的 30 项协议测试覆盖。
"""
import json
import sys
import urllib.error
import urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:<DSH端口>"
URL = BASE + "/medit/api/llm/v1/chat/completions"

body = {
    "model": "ignored-by-proxy",
    "messages": [
        {"role": "system", "content": "You are a music assistant. Answer in Chinese, very short."},
        {"role": "user", "content": "只回答四个字：我在这里"},
    ],
    "stream": False,
}

req = urllib.request.Request(
    URL,
    data=json.dumps(body).encode("utf-8"),
    headers={"content-type": "application/json"},
    method="POST",
)

try:
    r = urllib.request.urlopen(req, timeout=180)
    d = json.load(r)
    choice = (d.get("choices") or [{}])[0]
    msg = choice.get("message") or {}
    print("HTTP", r.status)
    print("object:", d.get("object"))
    print("model: ", d.get("model"))
    print("finish:", choice.get("finish_reason"))
    print("content:", repr(msg.get("content")))
    print("usage: ", d.get("usage"))
    ok = bool(msg.get("content"))
    print("\nRESULT:", "PASS - the DSH model answered" if ok else "FAIL - empty reply")
    sys.exit(0 if ok else 1)
except urllib.error.HTTPError as e:
    print("HTTPError", e.code)
    print(e.read()[:600].decode("utf-8", "replace"))
    sys.exit(1)
except Exception as e:
    print("ERR", type(e).__name__, str(e)[:400])
    sys.exit(1)
