// Lists model: categorisation rules, templates, weekly reset times, and parsing (TPT Solutions, MIT OR Apache-2.0).
// Pure functions, so the rules can be tested without a browser or Yjs. Schema: docs/adr/0019-lists-schema.md.

export const LIST_KINDS = ['shopping', 'chores', 'notes'];

/** Default categorisation rules. The family can edit these in the Lists tab; the edited copy is shared in the document. */
// Order matters: the first matching category wins, so "ice cream" is Frozen before "cream" is Dairy.
export const DEFAULT_RULES = {
  Frozen: ['frozen', 'ice cream'],
  Dairy: ['milk', 'cheese', 'yogurt', 'yoghurt', 'butter', 'cream', 'egg'],
  Produce: ['apple', 'banana', 'lettuce', 'tomato', 'onion', 'potato', 'carrot', 'spinach', 'broccoli', 'grape', 'lemon', 'avocado', 'capsicum'],
  Meat: ['chicken', 'beef', 'mince', 'pork', 'lamb', 'fish', 'salmon', 'bacon', 'sausage'],
  Bakery: ['bread', 'bagel', 'bun', 'roll', 'muffin', 'tortilla'],
  Pantry: ['rice', 'pasta', 'flour', 'sugar', 'oat', 'cereal', 'bean', 'lentil', 'sauce', 'oil', 'honey'],
  Drinks: ['juice', 'water', 'coffee', 'tea', 'soda'],
  Household: ['soap', 'bin bag', 'toilet paper', 'detergent', 'shampoo', 'nappy', 'nappies'],
};

export const OTHER_CATEGORY = 'Other';

export const TEMPLATES = {
  weeklyGroceries: {
    name: 'Weekly Groceries',
    kind: 'shopping',
    resetWeekly: true,
    items: ['Milk', 'Eggs', 'Bread', 'Bananas', 'Chicken', 'Rice', 'Pasta', 'Apples'],
  },
};

/** Words a name is matched on: lowercase, split on anything that is not a letter. */
function words(name) {
  return String(name).toLowerCase().split(/[^a-z]+/).filter(Boolean);
}

/** Whether a rule keyword appears in a name as a whole word, allowing a plural 's' or 'es'. */
function matches(keyword, name) {
  const kw = keyword.toLowerCase();
  const kwWords = kw.split(' ');
  const tokens = words(name);
  for (let i = 0; i + kwWords.length <= tokens.length; i++) {
    let ok = true;
    for (let j = 0; j < kwWords.length; j++) {
      const t = tokens[i + j];
      const w = kwWords[j];
      if (!(t === w || t === `${w}s` || t === `${w}es`)) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

/**
 * The category for an item name, using the first rule (in rule order) whose keyword matches.
 * @param {string} name
 * @param {Record<string, string[]>} rules
 */
export function categorise(name, rules = DEFAULT_RULES) {
  for (const [category, keywords] of Object.entries(rules)) {
    if (keywords.some((kw) => matches(kw, name))) return category;
  }
  return OTHER_CATEGORY;
}

/**
 * Parse the editable rule text: one category per line, "Dairy: milk, cheese".
 * Blank lines and lines without a colon are ignored. Returns the rules object.
 */
export function parseRules(text) {
  const rules = {};
  for (const line of String(text ?? '').split('\n')) {
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const category = line.slice(0, idx).trim();
    const keywords = line
      .slice(idx + 1)
      .split(',')
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
    if (category && keywords.length) rules[category] = keywords;
  }
  return rules;
}

/** The inverse of parseRules: text the family can edit. */
export function serializeRules(rules) {
  return Object.entries(rules)
    .map(([category, keywords]) => `${category}: ${keywords.join(', ')}`)
    .join('\n');
}

/**
 * Turn chat text into a list item when it is a shopping request, such as "Buy milk".
 * Returns the item name, or null when the text is not a request.
 */
export function itemFromPhrase(text) {
  const match = /^\s*(?:buy|get|grab|pick up|add)\s+(.{1,60}?)\s*[.!]?\s*$/i.exec(String(text ?? ''));
  return match ? match[1] : null;
}

// ---- Weekly reset, in the device's own time zone ----

/** Local calendar parts of an instant in a time zone. */
export function zonedParts(instantMs, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hourCycle: 'h23',
  });
  const get = Object.fromEntries(fmt.formatToParts(new Date(instantMs)).map((p) => [p.type, p.value]));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get.weekday);
  return {
    year: Number(get.year),
    month: Number(get.month),
    day: Number(get.day),
    hour: Number(get.hour),
    minute: Number(get.minute),
    second: Number(get.second),
    weekday,
  };
}

/** The instant of local midnight on a calendar date in a time zone. */
export function localMidnight(year, month, day, timeZone) {
  const guess = Date.UTC(year, month - 1, day);
  // The zone's offset at the guessed instant: local wall-clock time, read as if it were UTC, minus the instant.
  const p = zonedParts(guess, timeZone);
  const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - guess;
  return guess - offset;
}

/**
 * The most recent Sunday midnight, in `timeZone`, at or before `nowMs`.
 * A list reset at or after this instant is up to date.
 */
export function lastWeeklyBoundary(nowMs, timeZone) {
  const p = zonedParts(nowMs, timeZone);
  const sundayDate = new Date(Date.UTC(p.year, p.month - 1, p.day - p.weekday));
  return localMidnight(sundayDate.getUTCFullYear(), sundayDate.getUTCMonth() + 1, sundayDate.getUTCDate(), timeZone);
}

/** Whether a weekly-reset list was last reset before the most recent Sunday midnight. */
export function needsWeeklyReset({ resetWeekly, lastResetAt }, nowMs, timeZone) {
  if (!resetWeekly) return false;
  return (lastResetAt ?? 0) < lastWeeklyBoundary(nowMs, timeZone);
}
