/**
 * 断言"真实浏览器里加载真实 client.js 不会抛异常"。
 *
 * 这个测试的由来：2026-11-29 用户报告面板永远转圈。根因是 client.js
 * 里一个 ReferenceError（setErrorDetail 未声明），在渲染时抛出来，
 * setStatus() 从未执行，status 永远是 null，界面永远停在"加载中"。
 *
 * 静态检查能抓到"未定义的标识符"，但抓不到"某个渲染分支崩了"。
 * 所以这里用真实浏览器引擎跑一遍真实的组件代码。
 *
 * 做法：起一个静态服务器，用 headless 浏览器打开 .qa/live/live-test.html
 * （由 make-live-test.mjs 生成，它内嵌真实的 client.js），读回页面里的
 * window.__result 并断言。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 从脚本自身位置往上两级得到仓库根，不写死任何绝对路径
const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(TESTS_DIR)
const LIVE_DIR = path.join(ROOT, '.out', 'live')
const PORT = 8919

let failures = 0
const check = (label, ok, detail) => {
  if (ok) console.log('PASS:', label)
  else {
    failures++
    console.log('FAIL:', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400))
  }
}

// 先确保测试页是最新的
{
  const gen = spawn(process.execPath, [path.join(TESTS_DIR, 'make-live-test.mjs')], { stdio: 'ignore' })
  await new Promise((resolve) => gen.on('exit', resolve))
}
check('live-test.html exists', fs.existsSync(path.join(LIVE_DIR, 'live-test.html')))

// 起一个只服务 .qa/live 的静态服务器
const server = http.createServer((req, res) => {
  const name = (req.url || '/').split('?')[0]
  const file = path.join(LIVE_DIR, name === '/' ? 'live-test.html' : name)
  if (!file.startsWith(LIVE_DIR) || !fs.existsSync(file)) {
    res.writeHead(404)
    res.end('not found')
    return
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(fs.readFileSync(file))
})
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve))

// 用 playwright-core 驱动本机已装的 Chromium（Chrome 或 Edge）
let chromiumPath = null
const home = os.homedir()
for (const candidate of [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  path.join(home, 'AppData/Local/Google/Chrome/Application/chrome.exe'),
]) {
  if (fs.existsSync(candidate)) {
    chromiumPath = candidate
    break
  }
}

/**
 * 找 playwright-core。
 *
 * 优先用当前 DSH profile 里那份（它一定和正在跑的 Harness 匹配），
 * 找不到就退回普通的裸导入——不写死任何用户名或安装路径。
 */
async function loadPlaywright() {
  const tries = []
  if (process.env.DSH_PROFILE_DIR) {
    tries.push(path.join(process.env.DSH_PROFILE_DIR, 'node_modules/playwright-core/index.mjs'))
  }
  // 从 .qa 往上找 node_modules（bundle 装在 profile 里时也命中）
  let dir = TESTS_DIR
  for (let i = 0; i < 6; i++) {
    tries.push(path.join(dir, 'node_modules/playwright-core/index.mjs'))
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  for (const t of tries) {
    if (fs.existsSync(t)) {
      try {
        return await import(pathToFileURL(t).href)
      } catch {
        /* 试下一个 */
      }
    }
  }
  try {
    return await import('playwright-core')
  } catch {
    return {}
  }
}

let result = null
if (chromiumPath) {
  const { chromium } = await loadPlaywright()
  if (chromium) {
    const browser = await chromium.launch({ executablePath: chromiumPath, headless: true })
    const page = await browser.newPage()
    const pageErrors = []
    page.on('pageerror', (e) => pageErrors.push(String(e)))
    await page.goto(`http://127.0.0.1:${PORT}/live-test.html`, { waitUntil: 'load' })
    await page.waitForFunction('window.__result !== undefined', { timeout: 15000 }).catch(() => {})
    result = await page.evaluate('window.__result')
    result.pageErrors = pageErrors
    await browser.close()
  }
}

server.close()

if (!result) {
  check('a headless browser was available to run the live test', false, 'no chromium/edge found')
} else {
  check('the client mounted without throwing', result.ok === true, result.error)
  check('no uncaught errors in the page', Array.isArray(result.errors) && result.errors.length === 0, result.errors)
  check('no page errors', Array.isArray(result.pageErrors) && result.pageErrors.length === 0, result.pageErrors)
  check('the panel requested the Host status endpoint', (result.fetched || []).some((u) => u.includes('/medit/api/status')), result.fetched)
  check('the request used the same-origin relative path', (result.fetched || []).some((u) => u.startsWith('/medit/api/status')), result.fetched)
  check('the panel rendered a title', result.hasTitle === true, result)
  check('the panel rendered the status strip', result.hasStrip === true, result)
  check('the panel rendered the DAW frame', result.hasFrame === true, result)
  check('the sidebar icon rendered', result.hasIcon === true, result)
  check('both dictionaries are populated', result.dictKeys > 0, result)
  check('the zh dictionary really contains Chinese', result.zhHasCJK === true, result)
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
