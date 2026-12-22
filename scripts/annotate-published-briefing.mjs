import sharp from 'sharp'
import { copyFileSync, mkdirSync } from 'node:fs'

// The review image keeps the browser's original pixels intact.
const root = 'docs/bar-manual/assets/screenshots'
const source = 'docs/engineering/bar-master-2026-12-22/guide-captures/raw/published-owner-briefing.png'
mkdirSync(`${root}/raw`, { recursive: true })
mkdirSync(`${root}/annotated`, { recursive: true })
copyFileSync(source, `${root}/raw/34-published-owner-briefing.png`)
const { width, height } = await sharp(source).metadata()
const marks = [[20,78,5,32],[20,124,5,63],[20,208,5,158]]
const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${width+48}" height="${height+72}">${marks.map(([x,y,tx,ty],i)=>
  `<line x1="${x}" y1="${y}" x2="${tx+48}" y2="${ty+48}" stroke="#a65132" stroke-width="2"/><circle cx="${x}" cy="${y}" r="12" fill="#a65132" stroke="#fff8ef" stroke-width="2"/><text x="${x}" y="${y+5}" text-anchor="middle" font-family="Arial" font-size="14" font-weight="bold" fill="#fff8ef">${i+1}</text>`).join('')}</svg>`
const padded = await sharp(source).extend({ left:48,right:0,top:48,bottom:24,background:'#fff8ef' }).toBuffer()
await sharp(padded).composite([{ input:Buffer.from(overlay) }]).png().toFile(`${root}/annotated/34-published-owner-briefing-annotated.png`)
