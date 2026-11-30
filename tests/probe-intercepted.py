"""拦截 medit 真正发出的 LLM 请求，看它和我的探针差在哪。

做法：import medit 的 llm 模块，把 `_post_stream` 换成会先打印请求体、
再原样转发给真实端点的版本，然后真的跑一次 chat_mod.run()。
这样能同时看到「发出去什么」和「收回来什么」。

用法（必须用装了 medit 的那个 Python 跑，否则 import 不到）：
  <medit-venv>/bin/python probe-intercepted.py [medit-base]
"""
import json
import sys
import urllib.request

# 直接 import medit：这个脚本要用 medit 自己的解释器跑，不猜 site-packages 路径。
from medit import chat as chat_mod
from medit import llm

MEDIT = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8780"

real_post = llm._post_stream


def spy_post(url, key, body):
    """打印请求摘要，再走真实请求，并把收到的事件数量打出来。"""
    tools = body.get("tools") or []
    msgs = body.get("messages") or []
    summary = {
        "url": url,
        "model": body.get("model"),
        "stream": body.get("stream"),
        "tools": len(tools),
        "messages": len(msgs),
        "roles": [m.get("role") for m in msgs],
        "body_kb": round(len(json.dumps(body)) / 1024, 1),
        "auth": "Bearer " + ("<set>" if key else "<none>"),
    }
    print("\n===== 发出去的请求 =====")
    print(json.dumps(summary, ensure_ascii=False, indent=2))

    # 打印 system 提示的长度和 user 内容的长度
    for i, m in enumerate(msgs):
        c = m.get("content")
        if isinstance(c, str):
            print(f"  msg[{i}] {m.get('role')}: str len={len(c)}  首行={c.splitlines()[0][:80] if c else ''!r}")
        elif isinstance(c, list):
            kinds = [x.get("type") for x in c if isinstance(x, dict)]
            print(f"  msg[{i}] {m.get('role')}: list {kinds}")
        else:
            print(f"  msg[{i}] {m.get('role')}: {type(c).__name__}")
    if tools:
        print("  前 3 个工具:", [t.get("function", {}).get("name") for t in tools[:3]])

    print("\n===== 收回来的事件 =====")
    n = 0
    for ev in real_post(url, key, body):
        n += 1
        if n <= 12:
            print("   ", json.dumps(ev, ensure_ascii=False)[:220])
        yield ev
    print(f"  （共 {n} 个事件）")


llm._post_stream = spy_post

# 拿当前打开的歌
import urllib.request as ur

state = json.load(ur.urlopen(MEDIT + "/api/state", timeout=20))
print("当前工程:", (state.get("project") or {}).get("name"), "| 轨道数:", len((state.get("project") or {}).get("tracks") or []))
print("助手 provider/model:", (state.get("chat") or {}).get("provider"), (state.get("chat") or {}).get("model"))

# 用 api 的 store；没有就建一个
import medit.api as api
from medit.store import Store

store = api.S.store
if store is None:
    print("（没有打开的工程，新建一个用于测试）")
    store = Store.create(name="probe-intercepted")
api.attach(store)

stato = {"provider": "", "messaggi": [], "sessione": None}
question = "给这首歌加一个 4 小节的摇滚鼓组，然后一句话说明你做了什么。"

events = {}
for ev in chat_mod.run(store, stato, question, [], None, lambda: False):
    t = ev.get("type", "?")
    events[t] = events.get(t, 0) + 1
    if t in ("text", "tool", "tool_done", "tool_error", "error", "thinking", "done"):
        print(f"  -> {t}: {json.dumps(ev, ensure_ascii=False)[:200]}")

print("\n===== 事件统计 =====")
print(json.dumps(events, ensure_ascii=False))
