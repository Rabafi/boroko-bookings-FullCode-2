import sharp from 'sharp'

// Keep fictional captures intact and add numbered callouts in a separate margin.
const root = 'docs/bar-manual/assets/screenshots'
const captures = [
  ['48-stock-planning-demand', [30, 131, 225, 274]],
  ['49-licence-consent', [30, 84, 320, 419]]
]
for (const [name, marks] of captures) {
  const raw = `${root}/raw/${name}.png`
  const { width, height } = await sharp(raw).metadata()
  if (!width || !height || marks.some(y => y < 0 || y >= height)) throw Error(`Invalid capture ${name}`)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width + 48}" height="${height + 48}">${marks.map((y, i) =>
    `<line x1="20" y1="${y + 24}" x2="48" y2="${y + 24}" stroke="#a65132" stroke-width="2"/><circle cx="20" cy="${y + 24}" r="12" fill="#a65132" stroke="#fff8ef" stroke-width="2"/><text x="20" y="${y + 29}" text-anchor="middle" font-family="Arial" font-size="14" font-weight="bold" fill="#fff8ef">${i + 1}</text>`).join('')}</svg>`
  const padded = await sharp(raw).extend({ left: 48, right: 0, top: 24, bottom: 24, background: '#fff8ef' }).toBuffer()
  await sharp(padded).composite([{ input: Buffer.from(svg) }]).png().toFile(`${root}/annotated/${name}-annotated.png`)
}
