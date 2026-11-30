/** 在大文件里找关键词上下文（minified 单行文件用 grep 看不清） */
import fs from 'node:fs'

const file = process.argv[2]
const needle = process.argv[3]
const before = Number(process.argv[4] || 300)
const after = Number(process.argv[5] || 500)

const text = fs.readFileSync(file, 'utf8')
let from = 0
let n = 0
while (n < 6) {
  const i = text.indexOf(needle, from)
  if (i < 0) break
  n++
  console.log(`\n===== match ${n} at offset ${i} =====`)
  console.log(text.slice(Math.max(0, i - before), i + after))
  from = i + needle.length
}
if (n === 0) console.log('no match for:', needle)
