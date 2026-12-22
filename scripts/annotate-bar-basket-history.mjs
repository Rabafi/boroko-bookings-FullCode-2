import sharp from 'sharp'

const root = 'docs/bar-manual/assets/screenshots'
const raw = `${root}/raw/43-basket-history.png`
const { width, height } = await sharp(raw).metadata()
const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${width + 48}" height="${height + 48}">
  <g fill="none" stroke="#a65132" stroke-width="2"><path d="M 1056 24 L 1080 55"/><path d="M 1170 24 L 1202 55"/></g>
  ${[[1056, 13], [1170, 13]].map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="11" fill="#a65132"/><text x="${x}" y="${y + 5}" text-anchor="middle" font-family="Arial" font-size="14" font-weight="bold" fill="white">${i + 1}</text>`).join('')}
</svg>`
const padded = await sharp(raw).extend({ left: 48, right: 0, top: 24, bottom: 24, background: '#fff8ef' }).toBuffer()
await sharp(padded).composite([{ input: Buffer.from(overlay) }]).png().toFile(`${root}/annotated/43-basket-history-annotated.png`)
