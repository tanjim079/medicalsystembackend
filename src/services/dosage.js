/**
 * Works out how many units (tablets/capsules) a prescription line needs, from the doctor's
 * free-text dosage and duration. Returns null whenever the amount can't be determined safely
 * (syrups, creams, "continue", unusual wording); the pharmacy then enters the quantity by hand.
 */

// Fractions first, so "1/2" isn't read as "1".
const NUM = String.raw`\d+\/\d+|\d+(?:\.\d+)?`;

const toNumber = (token) => {
  if (token.includes('/')) {
    const [a, b] = token.split('/').map(Number);
    return b ? a / b : NaN;
  }
  return Number(token);
};

const normalize = (text) => String(text ?? '')
  .toLowerCase()
  .replace(/½/g, '1/2')
  .replace(/¼/g, '1/4')
  .replace(/¾/g, '3/4')
  .replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d))) // Bangla digits
  .trim();

// Liquids, topicals and devices are not dispensed as a count of doses.
const NON_UNIT_FORM = /\b(ml|tsp|tbsp|spoon|spoonful|drop|drops|puff|puffs|sachet|apply|application|cream|ointment|gel|lotion|syrup|suspension|inhaler|spray|insulin|unit|units|iu)\b/;

const FREQUENCY_WORDS = [
  [/\b(qid|q\.i\.d|four times)\b/, 4],
  [/\b(tds|tid|t\.d\.s|t\.i\.d|thrice|three times)\b/, 3],
  [/\b(bd|bid|b\.d|b\.i\.d|twice|two times)\b/, 2],
  [/\b(od|qd|o\.d|once|hs|at night|daily)\b/, 1],
];

/** Units taken per day, e.g. "1+0+1" → 2, "0+0+1/2" → 0.5, "BD" → 2. Null if unknown. */
export const unitsPerDay = (dosage) => {
  const text = normalize(dosage);
  if (!text || NON_UNIT_FORM.test(text)) return null;

  // Bangladeshi notation: morning + noon + night (2–4 slots), separated by + - or x.
  const slots = text.match(new RegExp(String.raw`^(${NUM})(?:\s*[+\-x×]\s*(${NUM})){1,3}(?![\d/.])`));
  if (slots) {
    const parts = slots[0].split(/\s*[+\-x×]\s*/).map(toNumber);
    if (parts.some((n) => !Number.isFinite(n) || n < 0 || n > 10)) return null;
    const total = parts.reduce((a, b) => a + b, 0);
    return total > 0 ? total : null;
  }

  // "1 tab BD", "2 tablets twice daily", "BD": optional count × frequency word.
  for (const [pattern, perDay] of FREQUENCY_WORDS) {
    if (pattern.test(text)) {
      const count = text.match(new RegExp(String.raw`^(${NUM})\b`));
      const each = count ? toNumber(count[1]) : 1;
      return Number.isFinite(each) && each > 0 && each <= 10 ? each * perDay : null;
    }
  }
  return null;
};

/** Duration in days: "7", "7 days", "2 weeks", "1 month" → 7, 7, 14, 30. Null if unknown. */
export const durationDays = (days) => {
  const text = normalize(days);
  if (!text || /\b(cont|continue|continuous|sos|prn|as needed|when needed)\b/.test(text)) return null;
  const m = text.match(/^(\d+(?:\.\d+)?)\s*(d|day|days|w|wk|wks|week|weeks|m|mo|month|months)?\b/);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2] || 'd';
  const factor = unit.startsWith('w') ? 7 : unit.startsWith('m') ? 30 : 1;
  const total = n * factor;
  return total > 0 && total <= 365 ? total : null;
};

/** Units to dispense for one prescription line, or null if it must be entered manually. */
export const calculateQuantity = (dosage, days) => {
  const perDay = unitsPerDay(dosage);
  const totalDays = durationDays(days);
  if (perDay === null || totalDays === null) return null;
  return Math.ceil(perDay * totalDays - 1e-9);
};
