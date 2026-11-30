/** 只在 DOM 里检查（剥掉 <style>），避免把 CSS 类名当成元素。 */
import fs from 'node:fs'

const file = process.argv[2] || '.qa/preview/light-zh-running.html'
const html = fs.readFileSync(file, 'utf8')
const body = html.slice(html.indexOf('</head>'))
const dom = body.replace(/<style>[\s\S]*?<\/style>/g, '')

let failures = 0
const check = (label, ok, detail) => {
  if (ok) console.log('PASS:', label)
  else {
    failures++
    console.log('FAIL:', label, detail === undefined ? '' : String(detail).slice(0, 200))
  }
}

check('mode line is shown while collapsed', dom.includes('用内置合成器作曲'))
check('the old alarming note is gone', !dom.includes('本机没有装歌曲'))
check('a details toggle exists', dom.includes('>详情<'))
check('the item list is hidden by default', !dom.includes('class="medit-caps-item'))
check('the ready chip is shown', /\d+\/\d+ 可用/.test(dom))
check('the assistant card is still there', dom.includes('medit-assistant'))
check('the DAW iframe is still there', dom.includes('medit-frame'))

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
