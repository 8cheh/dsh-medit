@echo off
REM ============================================================
REM 修复 medit 导出音频到 C 盘失败（Windows）
REM
REM 症状：
REM   writing ~<pid>_Some Song.wav failed:
REM   Error opening '...': System error.
REM
REM 原因：
REM   工作区目录被打了「低完整性标签」(Low Mandatory Level)。
REM   从这个目录启动的进程会被降到 Low IL 运行，而 Windows 的
REM   完整性级别机制下 Low IL 进程写不了 Medium IL 的对象
REM   （C:\Users\<you> 默认就是 Medium），所以导出被拒；
REM   但工作区所在盘能写，因为那里的对象 IL 也低。
REM
REM 修复：
REM   把目录的完整性级别设回 Medium，子目录和文件会继承。
REM
REM 需要管理员权限（改 SACL 需要 SeSecurityPrivilege）。
REM
REM 用法：
REM   fix-export-permission.bat [目录]
REM   不带参数默认修当前目录。
REM ============================================================

setlocal enabledelayedexpansion

set "TARGET=%~1"
if "%TARGET%"=="" set "TARGET=%CD%"

echo.
echo 目标目录: %TARGET%
echo.

if not exist "%TARGET%" (
    echo [错误] 目录不存在: %TARGET%
    exit /b 1
)

echo [1/3] 修复前的完整性标签:
icacls "%TARGET%" | findstr /i "Mandatory"
if errorlevel 1 echo        ^(没有显式标签，默认 Medium^)

echo.
echo [2/3] 设置为 Medium...
icacls "%TARGET%" /setintegritylevel Medium >nul 2>&1
if errorlevel 1 (
    echo.
    echo [错误] 设置失败。
    echo        改 SACL 需要管理员权限，请右键「以管理员身份运行」。
    exit /b 1
)
echo        完成

echo.
echo [3/3] 修复后的完整性标签:
icacls "%TARGET%" | findstr /i "Mandatory"
if errorlevel 1 echo        ^(已无显式标签，等于 Medium^)

echo.
echo 完成。子目录和文件会继承新的完整性级别。
echo.
echo 验证方法（把 ^<venv^> 换成你的 medit venv 路径）:
echo   ^<venv^>\Scripts\python.exe tests\check-export-permission.py
echo.

endlocal
