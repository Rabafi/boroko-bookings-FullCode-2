import sharp from 'sharp'

const root = 'docs/bar-manual/assets/screenshots'
const raw = `${root}/raw/36-daily-count.png`
const { width, height } = await sharp(raw).metadata()
const marks = [[14, 28], [14, 305], [14, 518]]
const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${width + 48}" height="${height + 24}">${marks.map(([x,y],i) =>
  `<circle cx="${x}" cy="${y + 12}" r="11" fill="#a65132"/><text x="${x}" y="${y + 17}" text-anchor="middle" font-family="Arial" font-size="14" font-weight="bold" fill="white">${i+1}</text>`).join('')}</svg>`
const padded = await sharp(raw).extend({ left: 48, right: 0, top: 12, bottom: 12, background: '#fff8ef' }).toBuffer()
await sharp(padded).composite([{ input: Buffer.from(overlay) }]).png()
  .toFile(`${root}/annotated/36-daily-count-annotated.png`)
