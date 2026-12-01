"""诊断「导出音频到 C 盘失败」的根因。

症状：

    writing ~<pid>_Some Song.wav failed:
    Error opening 'C:\\Users\\<you>\\Music\\~<pid>_Some Song.wav': System error.

这不是 medit 的 bug。常见原因是工作区目录被打了「低完整性标签」
(Low Mandatory Level)，从这个目录启动的进程会被降到 Low IL 运行，
而 Windows 的完整性级别机制下，Low IL 进程写不了 Medium IL 的对象
（用户目录默认就是 Medium）—— 所以能读、不能写，但工作区所在盘能写。

用法：

    # 用装了 medit 的 python 跑
    <medit-venv>/bin/python check-export-permission.py

    # 指定要测试的导出目录
    <medit-venv>/bin/python check-export-permission.py "C:\\Users\\you\\Music"

输出里 `Level:` 就是当前进程的完整性级别。
如果它是 Low，而目标目录是用户目录，那就是这个问题。
"""

import ctypes
import os
import sys
import tempfile
from ctypes import wintypes


def integrity_level() -> str:
    """读当前进程的完整性级别。"""
    advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    kernel32.GetCurrentProcess.argtypes = []

    advapi32.OpenProcessToken.restype = wintypes.BOOL
    advapi32.OpenProcessToken.argtypes = [
        wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE)
    ]
    advapi32.GetTokenInformation.restype = wintypes.BOOL
    advapi32.GetTokenInformation.argtypes = [
        wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p,
        wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)
    ]
    advapi32.ConvertSidToStringSidW.restype = wintypes.BOOL
    advapi32.ConvertSidToStringSidW.argtypes = [
        ctypes.c_void_p, ctypes.POINTER(wintypes.LPWSTR)
    ]

    TOKEN_QUERY = 0x0008
    TokenIntegrityLevel = 25

    proc = kernel32.GetCurrentProcess()
    token = wintypes.HANDLE()
    if not advapi32.OpenProcessToken(proc, TOKEN_QUERY, ctypes.byref(token)):
        return "unknown"

    try:
        needed = wintypes.DWORD(0)
        advapi32.GetTokenInformation(
            token, TokenIntegrityLevel, None, 0, ctypes.byref(needed)
        )
        if needed.value == 0:
            return "unknown"
        buf = ctypes.create_string_buffer(needed.value)
        if not advapi32.GetTokenInformation(
            token, TokenIntegrityLevel, buf, needed, ctypes.byref(needed)
        ):
            return "unknown"
        sid = ctypes.cast(buf, ctypes.POINTER(ctypes.c_void_p))[0]
        strsid = wintypes.LPWSTR()
        if not advapi32.ConvertSidToStringSidW(sid, ctypes.byref(strsid)):
            return "unknown"
        mapping = {
            "S-1-16-0": "Untrusted",
            "S-1-16-4096": "Low",
            "S-1-16-8192": "Medium",
            "S-1-16-8448": "Medium Plus",
            "S-1-16-12288": "High",
            "S-1-16-16384": "System",
        }
        return mapping.get(strsid.value, strsid.value)
    finally:
        kernel32.CloseHandle(token)


def try_write(directory: str) -> tuple[bool, str]:
    """在目录里真的写一个 wav，返回 (成功?, 错误信息)。"""
    try:
        import numpy as np
        import soundfile as sf
    except ImportError:
        # 没有 soundfile 就退回普通文件写，足够判断权限
        path = os.path.join(directory, "~permission_probe.txt")
        try:
            with open(path, "w") as f:
                f.write("x")
            os.remove(path)
            return True, ""
        except Exception as exc:
            return False, f"{type(exc).__name__}: {exc}"

    # 用和 medit 一样的临时文件命名（~<pid>_<name>）
    path = os.path.join(directory, f"~{os.getpid()}_permission_probe.wav")
    try:
        sf.write(path, np.zeros((1000, 2), dtype=np.float32), 44100, subtype="PCM_24")
        os.remove(path)
        return True, ""
    except Exception as exc:
        return False, f"{type(exc).__name__}: {exc}"


def main() -> int:
    level = integrity_level()
    print(f"python:            {sys.executable}")
    print(f"prefix:            {sys.prefix}")
    print(f"integrity level:   {level}")
    print(f"cwd:               {os.getcwd()}")
    print()

    home = os.path.expanduser("~")
    if len(sys.argv) > 1:
        targets = [sys.argv[1]]
    else:
        targets = [
            os.path.join(home, "Music"),
            os.path.join(home, "Desktop"),
            tempfile.gettempdir(),
            os.getcwd(),
        ]

    failed = []
    print("写测试:")
    for d in targets:
        if not d:
            continue
        if not os.path.isdir(d):
            print(f"  SKIP  {d}  (不存在)")
            continue
        ok, err = try_write(d)
        if ok:
            print(f"  OK    {d}")
        else:
            print(f"  FAIL  {d}")
            print(f"        {err}")
            failed.append(d)

    print()
    if failed:
        print("=" * 64)
        print("有目录写不进去。按这个顺序排查：")
        print()
        if level == "Low":
            print("  ★ 当前进程是 Low 完整性级别，这是最可能的原因。")
            print("    Low IL 进程写不了 Medium IL 的对象（用户目录默认 Medium）。")
            print()
            print("    修复：把工作区目录的完整性级别设回 Medium，需要管理员权限：")
            print(f'      icacls "{os.getcwd()}" /setintegritylevel Medium')
            print()
            print("    确认是否被打了标签：")
            print(f'      icacls "{os.getcwd()}" | findstr /i Mandatory')
            print("    如果输出里有 Low Mandatory Level，就是它。")
        else:
            print("  1. 目录是否存在、是否可写（手动建个文件试试）")
            print("  2. 磁盘空间是否够")
            print("  3. 是否有杀毒软件/受控文件夹访问在拦截")
            print()
            print("    查受控文件夹访问：")
            print("      Get-MpPreference | Select EnableControlledFolderAccess")
        print("=" * 64)
        return 1

    print("所有目录都能写，导出应该正常。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
