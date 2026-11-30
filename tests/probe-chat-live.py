"""端到端跑一次 medit 的聊天，看它到底吐出哪些事件。

这是「聊天框没有显示 AI 在做什么」的决定性测试：
medit 的 UI 靠这些事件渲染进度（chat.py 的 text/tool/tool_done/thinking/error）。

用法：
  python probe-chat-live.py [medit地址] [问题]
"""
import json
import sys
import urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8780"
QUESTION = sys.argv[2] if len(sys.argv) > 2 else "给这首歌加一个 4 小节的摇滚鼓组，然后用一句话报告你做了什么。"

body = json.dumps({"question": QUESTION, "refs": []}).encode("utf-8")
req = urllib.request.Request(
    BASE + "/api/chat", data=body,
    headers={"content-type": "application/json", "accept": "application/x-ndjson"},
    method="POST",
)

counts = {}
printed = 0
try:
    with urllib.request.urlopen(req, timeout=600) as r:
        print("HTTP", r.status, "| content-type:", r.headers.get("content-type"))
        print("-" * 60)
        for raw in r:
            line = raw.decode("utf-8", "replace").strip()
            if not line:
                continue
            try:
                ev = json.loads(line)
            except Exception:
                print("[不可解析]", line[:120])
                continue
            t = ev.get("type", "?")
            counts[t] = counts.get(t, 0) + 1
            if printed < 40:
                printed += 1
                detail = ""
                if t == "text":
                    detail = repr(ev.get("text", "")[:100])
                elif t == "tool":
                    detail = ev.get("name", "") + " " + json.dumps(ev.get("input", {}), ensure_ascii=False)[:120]
                elif t == "tool_done":
                    detail = ev.get("name", "")
                elif t == "tool_error":
                    detail = ev.get("name", "") + " -> " + str(ev.get("message", ""))[:120]
                elif t == "error":
                    detail = str(ev.get("message", ""))[:200]
                elif t == "thinking":
                    detail = "(thinking)"
                print(f"  {t:<12} {detail}")
    print("-" * 60)
    print("事件统计:", json.dumps(counts, ensure_ascii=False))
    has_tool = counts.get("tool", 0) > 0
    has_text = counts.get("text", 0) > 0
    has_err = counts.get("error", 0) > 0
    print()
    if has_err:
        print("RESULT: 有 error 事件 —— 助理链路有问题")
        sys.exit(1)
    if has_tool:
        print("RESULT: PASS —— 有 tool 事件，medit 的聊天框应该会显示这些调用")
        sys.exit(0)
    if has_text:
        print("RESULT: 只回了文字，没有调用工具（模型选择直接回答）")
        sys.exit(2)
    print("RESULT: FAIL —— 没有任何实质事件")
    sys.exit(1)
except Exception as e:
    print("ERR", type(e).__name__, str(e)[:400])
    sys.exit(1)
