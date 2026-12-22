import sharp from 'sharp'
import { copyFile, mkdir } from 'node:fs/promises'

const root = 'docs/bar-manual/assets/screenshots'
const source = 'docs/engineering/bar-master-2026-12-22/guide-captures/raw/today-reviewed-cash-difference.png'
await mkdir(`${root}/raw`, { recursive: true })
await mkdir(`${root}/annotated`, { recursive: true })
const raw = `${root}/raw/35-reviewed-cash-briefing.png`
await copyFile(source, raw)
const { width, height } = await sharp(raw).metadata()
const marks = [[20, 108, 8, 60], [20, 188, 8, 140], [1000, 20, 870, 118]]
const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${width + 48}" height="${height + 72}">${marks.map(([x,y,tx,ty],i) =>
  `<line x1="${x}" y1="${y}" x2="${tx+48}" y2="${ty+48}" stroke="#a65132" stroke-width="2"/><circle cx="${x}" cy="${y}" r="12" fill="#a65132" stroke="#fff8ef" stroke-width="2"/><text x="${x}" y="${y+5}" text-anchor="middle" font-family="Arial" font-size="14" font-weight="bold" fill="#fff8ef">${i+1}</text>`).join('')}</svg>`
const padded = await sharp(raw).extend({ left: 48, right: 0, top: 48, bottom: 24, background: '#fff8ef' }).toBuffer()
await sharp(padded).composite([{ input: Buffer.from(overlay) }]).png()
  .toFile(`${root}/annotated/35-reviewed-cash-briefing-annotated.png`)
