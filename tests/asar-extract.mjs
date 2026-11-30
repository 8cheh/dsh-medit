/**
 * 从 app.asar 里按需提取一个文件（Electron asar 格式：8 字节 pickle 头 + JSON 目录 + 数据区）。
 * 用法: node asar-extract.mjs <asar> <内部路径> <输出路径>
 */
import fs from 'node:fs'

const [, , asarPath, innerPath, outPath] = process.argv
if (!asarPath || !innerPath) {
  console.error('usage: node asar-extract.mjs <asar> <innerPath> [outPath]')
  process.exit(2)
}

const fd = fs.openSync(asarPath, 'r')

// Electron asar: 4B uint32 = 4, 4B uint32 = headerPickleSize, then pickle:
//   4B uint32 = payloadSize, 4B uint32 = jsonLen, then jsonLen bytes of JSON
const head = Buffer.alloc(16)
fs.readSync(fd, head, 0, 16, 0)
const pickleSize = head.readUInt32LE(4)
const jsonLen = head.readUInt32LE(12)

const jsonBuf = Buffer.alloc(jsonLen)
fs.readSync(fd, jsonBuf, 0, jsonLen, 16)
const header = JSON.parse(jsonBuf.toString('utf8'))

// 数据区起点 = 16 + pickleSize 对齐到 4 字节
const dataStart = 16 + pickleSize

function find(node, parts) {
  let cur = node
  for (const p of parts) {
    if (!cur || !cur.files || !cur.files[p]) return null
    cur = cur.files[p]
  }
  return cur
}

const parts = innerPath.split('/').filter(Boolean)
const entry = find(header, parts)
if (!entry) {
  console.error('not found in asar:', innerPath)
  process.exit(1)
}
if (entry.files) {
  // 是目录，列出内容
  console.log(JSON.stringify(Object.keys(entry.files), null, 2))
  process.exit(0)
}
if (entry.unpacked) {
  console.error('entry is unpacked; read it from app.asar.unpacked instead:', innerPath)
  process.exit(3)
}

const size = Number(entry.size)
const offset = Number(entry.offset)
const buf = Buffer.alloc(size)
fs.readSync(fd, buf, 0, size, dataStart + offset)
fs.closeSync(fd)
fs.writeFileSync(outPath, buf)
console.log(`extracted ${innerPath} -> ${outPath} (${size} bytes)`)
