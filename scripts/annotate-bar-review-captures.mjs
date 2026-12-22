import sharp from 'sharp'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

// Review derivatives retain the original pixels. Numbered callouts occupy
// added margins, so they do not cover the captured controls.
const root = 'docs/engineering/bar-master-2026-12-22/guide-captures'
const captures = {
  'today-sales-briefing': [[20, 108, 8, 60], [1120, 20, 1110, 110]],
  'today-sales-comparison': [[22, 108, 8, 89], [22, 188, 8, 142], [1120, 20, 1110, 110]],
  'sales-alternatives': [[22, 84, 8, 36], [22, 164, 8, 116], [22, 236, 8, 188]]
}
mkdirSync(join(root, 'annotated'), { recursive: true })
for (const [name, marks] of Object.entries(captures)) {
  const input = join(root, 'raw', `${name}.png`)
  const meta = await sharp(input).metadata()
  const width = meta.width + 48, height = meta.height + 72
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${marks.map(([x,y,tx,ty],i)=>
    `<line x1="${x}" y1="${y}" x2="${tx+48}" y2="${ty+48}" stroke="#a65132" stroke-width="2"/><circle cx="${x}" cy="${y}" r="12" fill="#a65132" stroke="#fff8ef" stroke-width="2"/><text x="${x}" y="${y+5}" text-anchor="middle" font-family="Arial" font-size="14" font-weight="bold" fill="#fff8ef">${i+1}</text>`).join('')}</svg>`
  const padded = await sharp(input).extend({left:48,right:0,top:48,bottom:24,background:'#fff8ef'}).toBuffer()
  await sharp(padded).composite([{input:Buffer.from(svg)}]).png().toFile(join(root,'annotated',`${name}-annotated.png`))
}
