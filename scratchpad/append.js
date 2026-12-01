const fs = require('fs');
const p = 'C:/Users/Botswapelo Studios/Documents/Work/Tsa Bonno HospitalityOS/src/shared/dayUseConfig.js';
const content = fs.readFileSync(p, 'utf8');
const add = `

export function evaluateDayUseRules(template, payload = {}) {
  const t = (template && typeof template === "object") ? template : {}
  const p = (payload && typeof payload === "object") ? payload : {}
  const errors = []
  const warnings = []

  const date = String(p.date || "").trim()
  const adults = Math.max(0, Number(p.adults || 0))
  const children = Math.max(0, Number(p.children || 0))
  const totalGuests = adults + children

  const operatingDays = Array.isArray(t.operating_days) && t.operating_days.length > 0
    ? t.operating_days.map((d) => Number(d))
    : [0, 1, 2, 3, 4, 5, 6]
  if (date) {
    const day = new Date(date + "T00:00:00").getDay()
    if (!operatingDays.includes(day)) {
      const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
      errors.push("This activity is closed on " + names[day] + ".")
    }
  }

  const seasonStart = String(t.season_start || "").trim()
  const seasonEnd = String(t.season_end || "").trim()
  if (date && seasonStart && date < seasonStart) {
    errors.push("This activity is only available from " + seasonStart + ".")
  }
  if (date && seasonEnd && date > seasonEnd) {
    errors.push("This activity ended on " + seasonEnd + ".")
  }

  const maxParticipants = Number(t.max_participants || 0)
  if (maxParticipants > 0 && totalGuests > maxParticipants) {
    errors.push("This activity allows at most " + maxParticipants + " guests.")
  }

  const minParticipants = Number(t.min_participants || 0)
  if (minParticipants > 0 && totalGuests > 0 && totalGuests < minParticipants) {
    warnings.push("This activity needs at least " + minParticipants + " guests. Save as a private departure at the flat vehicle rate?")
  }

  const minAge = Number(t.min_age || 0)
  if (minAge > 0 && children > 0) {
    warnings.push("This activity is " + minAge + "+. Make sure every child meets the age limit.")
  }

  return { errors, warnings }
}
`;
fs.writeFileSync(p, content + add);
console.log('done');
`;
fs.writeFileSync('C:/Users/Botswapelo Studios/Documents/Work/Tsa Bonno HospitalityOS/scratchpad/append.js', appendCode);
`
// Actually just run inline via node -e with file write
`;
const fs2 = require('fs');
const code = `const fs = require('fs');\nconst p = 'C:/Users/Botswapelo Studios/Documents/Work/Tsa Bonno HospitalityOS/src/shared/dayUseConfig.js';\nconst content = fs.readFileSync(p, 'utf8');\nconst add = ${JSON.stringify(add)};\nfs.writeFileSync(p, content + add);\nconsole.log('done');\n`;
fs.writeFileSync('C:/Users/Botswapelo Studios/Documents/Work/Tsa Bonno HospitalityOS/scratchpad/run-append.js', code);
console.log('written');