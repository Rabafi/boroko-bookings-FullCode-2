import sharp from 'sharp'

// Preserve the raw fictional component capture and place callouts in the margin.
const root = 'docs/bar-manual/assets/screenshots'
const raw = `${root}/raw/45-posted-expense-briefing.png`
const { width, height } = await sharp(raw).metadata()
const marks = [11, 55, 99]
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width + 48}" height="${height + 48}">${marks.map((y, i) =>
  `<line x1="20" y1="${y+24}" x2="55" y2="${y+24}" stroke="#a65132" stroke-width="2"/><circle cx="20" cy="${y+24}" r="12" fill="#a65132" stroke="#fff8ef" stroke-width="2"/><text x="20" y="${y+29}" text-anchor="middle" font-family="Arial" font-size="14" font-weight="bold" fill="#fff8ef">${i+1}</text>`).join('')}</svg>`
const padded = await sharp(raw).extend({ left: 48, right: 0, top: 24, bottom: 24, background: '#fff8ef' }).toBuffer()
await sharp(padded).composite([{ input: Buffer.from(svg) }]).png().toFile(`${root}/annotated/45-posted-expense-briefing-annotated.png`)
