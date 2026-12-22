import sharp from 'sharp'

const root = 'docs/bar-manual/assets/screenshots'
const raw = `${root}/raw/46-stock-movement-review.png`
const { width, height } = await sharp(raw).metadata()
const markers = [[13, 140, 30, 140], [13, 242, 30, 242], [13, 282, 42, 282]]
const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${width + 40}" height="${height + 24}">
  ${markers.map(([x,y,tx,ty],i) => `<path d="M ${x} ${y} L ${tx+40} ${ty}" stroke="#a65132" stroke-width="2"/><circle cx="${x}" cy="${y}" r="10" fill="#a65132"/><text x="${x}" y="${y+5}" text-anchor="middle" font-family="Arial" font-size="13" font-weight="bold" fill="white">${i+1}</text>`).join('')}
</svg>`
const padded = await sharp(raw).extend({ left: 40, right: 0, top: 0, bottom: 24, background: '#fff8ef' }).toBuffer()
await sharp(padded).composite([{ input: Buffer.from(overlay) }]).png().toFile(`${root}/annotated/46-stock-movement-review-annotated.png`)
