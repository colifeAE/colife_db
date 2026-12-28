import { chatCompletions } from './vibe.js';
import { calendarMoveInDate, parseIsoDate, upcomingClientMoveInDate } from './searchApartment.js';

/** @type {((input: { text: string, today: string, previousDate: string|null }) => Promise<string|null>|string|null)|null} */
let extractHook = null;

/**
 * @param {((input: { text: string, today: string, previousDate: string|null }) => Promise<string|null>|string|null)|null} hook
 * @returns {void}
 */
export function setMoveInExtractTestHook(hook) {
  extractHook = hook;
}

/**
 * @returns {string}
 */
export function todayIso() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

const MONTHS_EN = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/**
 * @param {Date} value
 * @returns {string}
 */
function isoFromDate(value) {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
}

/**
 * @param {Date} today
 * @param {number} weekday
 * @returns {Date}
 */
function upcomingWeekday(today, weekday) {
  const next = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  next.setDate(next.getDate() + ((weekday - next.getDay() + 7) % 7 || 7));
  return next;
}

const MONTH_PART_EN = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const MONTH_PART_RU = '(январ[ьяе]|феврал[ьяе]|март[ае]?|апрел[ьяе]|ма[йяе]|июн[ьяе]|июл[ьяе]|август[ае]?|сентябр[ьяе]|октябр[ьяе]|ноябр[ьяе]|декабр[ьяе])';

/**
 * English "may" followed by a pronoun is the modal verb, not the month.
 *
 * @param {string} text
 * @param {RegExpExecArray|{ 0?: string, index?: number }|null|undefined} match
 * @returns {boolean}
 */
function monthTokenIsModalMay(text, match) {
  if (!/^may$/i.test(String(match?.[0] || ''))) return false;
  const after = String(text || '').slice(Number(match.index) + String(match[0]).length);
  return /^\s+(?:i|we|you|he|she|they|it)\b/i.test(after);
}

/**
 * @param {string} name
 * @returns {number}
 */
function monthIndexFromPartName(name) {
  const raw = String(name || '').toLowerCase();
  const en = [
    ['jan', 0],
    ['feb', 1],
    ['mar', 2],
    ['apr', 3],
    ['may', 4],
    ['jun', 5],
    ['jul', 6],
    ['aug', 7],
    ['sep', 8],
    ['oct', 9],
    ['nov', 10],
    ['dec', 11],
  ];
  for (const [prefix, index] of en) {
    if (raw.startsWith(prefix)) return index;
  }
  const ru = [
    ['январ', 0],
    ['феврал', 1],
    ['март', 2],
    ['апрел', 3],
    ['ма', 4],
    ['июн', 5],
    ['июл', 6],
    ['август', 7],
    ['сентябр', 8],
    ['октябр', 9],
    ['ноябр', 10],
    ['декабр', 11],
  ];
  for (const [prefix, index] of ru) {
    if (raw.startsWith(prefix)) return index;
  }
  return -1;
}

/**
 * @param {Date} value
 * @returns {string}
 */
function ddMmYyyyFromDate(value) {
  return `${String(value.getDate()).padStart(2, '0')}-${String(value.getMonth() + 1).padStart(2, '0')}-${value.getFullYear()}`;
}

/**
 * Early / mid / late month window: 1–10, 10–20, 20–30 or month end.
 *
 * @param {string} text
 * @returns {{ start: string, end: string }|null}
 */
export function resolveMonthPartMoveInWindow(text) {
  const raw = String(text || '');
  if (stayEndNotMoveIn(raw)) return null;
  if (/\d{1,2}[./-]\d{1,2}/.test(raw)) return null;
  if (new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH_PART_EN}\\b`, 'i').test(raw)) return null;
  if (new RegExp(`\\b${MONTH_PART_EN}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b`, 'i').test(raw)) return null;
  const match = raw.match(new RegExp(
    `(?:^|[^\\p{L}\\p{N}])(?:(early|mid|middle|late)|(ранн\\p{L}*|середин\\p{L}*|поздн\\p{L}*))\\s+(?:of\\s+)?(?:${MONTH_PART_EN}|${MONTH_PART_RU})(?:\\s+(20\\d{2}))?`,
    'iu',
  ));
  if (!match) return null;
  const part = String(match[1] || match[2] || '').toLowerCase();
  const monthIndex = monthIndexFromPartName(match[3] || match[4]);
  if (monthIndex < 0) return null;
  let startDay = 1;
  let endDay = 10;
  if (part === 'mid' || part === 'middle' || part.startsWith('середин')) {
    startDay = 10;
    endDay = 20;
  } else if (part === 'late' || part.startsWith('поздн')) {
    startDay = 20;
    endDay = 30;
  } else if (!(part === 'early' || part.startsWith('ранн'))) {
    return null;
  }
  const explicitYear = match[5] ? Number(match[5]) : null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let year = explicitYear || today.getFullYear();
  const build = (valueYear) => {
    const lastDay = new Date(valueYear, monthIndex + 1, 0).getDate();
    const end = Math.min(endDay, lastDay);
    const start = Math.min(startDay, end);
    return {
      start: new Date(valueYear, monthIndex, start),
      end: new Date(valueYear, monthIndex, end),
    };
  };
  let window = build(year);
  if (!explicitYear && window.end.getTime() < today.getTime()) {
    year += 1;
    window = build(year);
  }
  if (window.end.getTime() < today.getTime()) return null;
  if (window.start.getTime() < today.getTime()) window.start = today;
  return {
    start: ddMmYyyyFromDate(window.start),
    end: ddMmYyyyFromDate(window.end),
  };
}

/**
 * Named week of a month: 1st=1–7, 2nd=8–14, 3rd=15–21, 4th=22–28, 5th=29–end, last=last 7 days.
 *
 * @param {string} text
 * @returns {{ start: string, end: string }|null}
 */
export function resolveNamedWeekMoveInWindow(text) {
  const raw = String(text || '');
  if (!raw.trim()) return null;
  if (/\d{1,2}[./-]\d{1,2}/.test(raw)) return null;
  if (stayEndNotMoveIn(raw)) return null;
  const monthRe = new RegExp(`(?:\\b${MONTH_PART_EN}\\b|${MONTH_PART_RU})`, 'giu');
  const months = [];
  let hit = monthRe.exec(raw);
  while (hit) {
    if (!monthTokenIsModalMay(raw, hit)) {
      const index = monthIndexFromPartName(hit[0]);
      if (index >= 0) months.push(index);
    }
    hit = monthRe.exec(raw);
  }
  const unique = [...new Set(months)];
  if (unique.length !== 1) return null;
  let week = null;
  if (/\b(?:first|1st)\s+week\b/i.test(raw) || /перв\p{L}*\s+недел/iu.test(raw)) week = 1;
  else if (/\b(?:second|2nd)\s+week\b/i.test(raw) || /втор\p{L}*\s+недел/iu.test(raw)) week = 2;
  else if (/\b(?:third|3rd)\s+week\b/i.test(raw) || /треть\p{L}*\s+недел/iu.test(raw)) week = 3;
  else if (/\b(?:fourth|4th)\s+week\b/i.test(raw) || /четверт\p{L}*\s+недел/iu.test(raw)) week = 4;
  else if (/\b(?:fifth|5th)\s+week\b/i.test(raw) || /пят\p{L}*\s+недел/iu.test(raw)) week = 5;
  else if (/\blast\s+week\b/i.test(raw) || /последн\p{L}*\s+недел/iu.test(raw)) week = 'last';
  else {
    const numbered = raw.match(/\bweek\s*(?:#|no\.?|number)?\s*([1-5])\b/i)
      || raw.match(/недел[ьяиюе]\s*([1-5])/iu);
    if (numbered) week = Number(numbered[1]);
  }
  if (week == null) return null;
  const yearHit = raw.match(/\b(20\d{2})\b/);
  const nextYear = /\bnext year\b/i.test(raw) || /следующ\p{L}*\s+год/iu.test(raw);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let year = yearHit ? Number(yearHit[1]) : today.getFullYear();
  if (nextYear && !yearHit) year = today.getFullYear() + 1;
  const monthIndex = unique[0];
  const build = (valueYear) => {
    const lastDay = new Date(valueYear, monthIndex + 1, 0).getDate();
    if (week === 'last') {
      return {
        start: new Date(valueYear, monthIndex, Math.max(1, lastDay - 6)),
        end: new Date(valueYear, monthIndex, lastDay),
      };
    }
    const startDay = (Number(week) - 1) * 7 + 1;
    if (startDay > lastDay) return null;
    return {
      start: new Date(valueYear, monthIndex, startDay),
      end: new Date(valueYear, monthIndex, Math.min(Number(week) * 7, lastDay)),
    };
  };
  let window = build(year);
  if (!window) return null;
  if (!yearHit && !nextYear && window.end.getTime() < today.getTime()) {
    year += 1;
    window = build(year);
  }
  if (!window) return null;
  if ((yearHit || nextYear) && window.end.getTime() < today.getTime()) return null;
  if (window.start.getTime() < today.getTime() && window.end.getTime() >= today.getTime()) {
    window.start = today;
  }
  if (window.start.getTime() < today.getTime()) return null;
  return { start: ddMmYyyyFromDate(window.start), end: ddMmYyyyFromDate(window.end) };
}

/**
 * Slash dates: unambiguous order only. Both parts ≤ 12 and different → ask the day.
 *
 * @param {string} text
 * @returns {{ date: string|null, ambiguous: boolean }|null}
 */
export function resolveSlashMoveInDate(text) {
  const raw = String(text || '');
  const matches = [...raw.matchAll(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?\b/g)];
  if (matches.length !== 1) return null;
  const first = Number(matches[0][1]);
  const second = Number(matches[0][2]);
  const yearRaw = matches[0][3] || null;
  if (!first || !second) return null;
  let day = 0;
  let month = 0;
  if (first > 12 && second <= 12) {
    day = first;
    month = second;
  } else if (second > 12 && first <= 12) {
    day = second;
    month = first;
  } else if (first <= 12 && second <= 12 && first === second) {
    day = first;
    month = second;
  } else if (first <= 12 && second <= 12) {
    return { date: null, ambiguous: true };
  } else {
    return { date: null, ambiguous: false };
  }
  let year = yearRaw ? Number(yearRaw) : null;
  if (year != null && year < 100) year += 2000;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (year == null) year = today.getFullYear();
  const candidate = new Date(year, month - 1, day);
  if (
    candidate.getFullYear() !== year
    || candidate.getMonth() !== month - 1
    || candidate.getDate() !== day
  ) {
    return { date: null, ambiguous: false };
  }
  if (yearRaw) {
    if (candidate.getTime() < today.getTime()) return { date: null, ambiguous: false };
    return { date: ddMmYyyyFromDate(candidate), ambiguous: false };
  }
  let next = candidate;
  while (next.getTime() < today.getTime()) {
    next = new Date(next.getFullYear() + 1, next.getMonth(), next.getDate());
  }
  return { date: ddMmYyyyFromDate(next), ambiguous: false };
}

/**
 * Listing caption or stay-end wording that must not become a client move-in.
 *
 * @param {string} text
 * @returns {boolean}
 */
function christmasCaptionNotMoveIn(text) {
  const t = String(text || '');
  if (!/\b(?:christmas|xmas)\b/i.test(t) && !/рождеств/i.test(t)) return false;
  if (/\bchristmas\s+eve\b/i.test(t) || /сочельник/i.test(t)) return false;
  if (
    /\b(?:around|from|at|by|on|starting)\s+(?:christmas|xmas)\b/i.test(t)
    || /(?:около|с|к|на)\s+рождеств/i.test(t)
    || /\b(?:move(?:-|\s)?in|moving in|arriv(?:e|ing)|check-?in).{0,48}(?:christmas|xmas)\b/i.test(t)
    || /\b(?:christmas|xmas).{0,48}(?:move(?:-|\s)?in|moving in|arriv(?:e|ing)|check-?in)\b/i.test(t)
  ) {
    return false;
  }
  return true;
}

/**
 * Checkout or stay-until date is not a new move-in.
 *
 * @param {string} text
 * @returns {boolean}
 */
function stayEndNotMoveIn(text) {
  const t = String(text || '');
  if (
    !/\b(?:until|till|through|checkout|check-out|leave on|leaving|moving out|lease end)\b/i.test(t)
    && !/(?:выезд|съезд|окончани[ея] аренды)/i.test(t)
  ) {
    return false;
  }
  if (
    /\b(?:from|starting|check-?in)\b/i.test(t)
    || /\b(?:i|we)\s+(?:(?:am|are|will|would|'ll)\s+)?(?:arriv(?:e|ing)|move(?:-|\s)?in|moving in)\b/i.test(t)
    || /(?:заезд|переезд)/i.test(t)
  ) {
    return false;
  }
  return true;
}

/**
 * Client asked to move in immediately.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function clientAskedAsapMoveIn(text) {
  const t = String(text || '');
  return /\b(?:asap|as soon as possible|immediately|right away)\b/i.test(t)
    || /как можно скорее|срочно/i.test(t);
}

/**
 * Named month or month range without a day: 1st of the first month.
 *
 * @param {string} text
 * @returns {{ start: string, end: string }|null}
 */
export function resolveNamedMonthMoveInWindow(text) {
  const raw = String(text || '');
  if (!raw.trim()) return null;
  if (/\d{1,2}[./-]\d{1,2}/.test(raw)) return null;
  if (new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH_PART_EN}\\b`, 'i').test(raw)) return null;
  if (new RegExp(`\\b${MONTH_PART_EN}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b`, 'i').test(raw)) return null;
  if (/\b(?:during|around|approximately|approx\.?)\b/i.test(raw) || /(?:в течение|около|примерно)/i.test(raw)) {
    return null;
  }
  if (/\b(?:q[1-4]|quarter)\b/i.test(raw) || /квартал/i.test(raw)) return null;
  if (stayEndNotMoveIn(raw)) return null;
  if (resolveEndOfMonthMoveInDate(raw)) return null;
  const monthRe = new RegExp(`(?:\\b${MONTH_PART_EN}\\b|${MONTH_PART_RU})`, 'giu');
  const months = [];
  let hit = monthRe.exec(raw);
  while (hit) {
    if (!monthTokenIsModalMay(raw, hit)) {
      const index = monthIndexFromPartName(hit[0]);
      if (index >= 0) months.push(index);
    }
    hit = monthRe.exec(raw);
  }
  if (!months.length) return null;
  const unique = [...new Set(months)];
  const yearHit = raw.match(/\b(20\d{2})\b/);
  const nextYear = /\bnext year\b/i.test(raw) || /следующ\p{L}*\s+год/iu.test(raw);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let year = yearHit ? Number(yearHit[1]) : today.getFullYear();
  if (nextYear && !yearHit) year = today.getFullYear() + 1;
  const startMonth = unique[0];
  const endMonth = unique[unique.length - 1];
  const range = unique.length > 1;
  const build = (valueYear) => {
    const start = new Date(valueYear, startMonth, 1);
    const end = range
      ? new Date(valueYear + (endMonth < startMonth ? 1 : 0), endMonth + 1, 0)
      : new Date(valueYear, startMonth, 1);
    const monthEnd = new Date(valueYear + (endMonth < startMonth ? 1 : 0), endMonth + 1, 0);
    return { start, end, monthEnd };
  };
  let window = build(year);
  if (!yearHit && !nextYear && window.monthEnd.getTime() < today.getTime()) {
    year += 1;
    window = build(year);
  }
  if ((yearHit || nextYear) && window.monthEnd.getTime() < today.getTime()) return null;
  if (window.start.getTime() < today.getTime() && window.monthEnd.getTime() >= today.getTime()) {
    return {
      start: ddMmYyyyFromDate(today),
      end: ddMmYyyyFromDate(range ? window.end : today),
    };
  }
  if (window.start.getTime() < today.getTime()) return null;
  return { start: ddMmYyyyFromDate(window.start), end: ddMmYyyyFromDate(window.end) };
}

/**
 * End of a named month, or end of year: last calendar day.
 *
 * @param {string} text
 * @returns {string|null}
 */
export function resolveEndOfMonthMoveInDate(text) {
  const raw = String(text || '');
  if (!raw.trim()) return null;
  if (stayEndNotMoveIn(raw)) return null;
  if (/\b(?:discount|promo)\b/i.test(raw) || /скидк/i.test(raw)) return null;
  if (/\b(?:during|around|approximately|approx\.?)\b/i.test(raw) || /(?:в течение|около|примерно)/i.test(raw)) {
    return null;
  }
  const eoy = /\b(?:eoy|end of (?:the )?year)\b/i.test(raw) || /конец года|к концу года/i.test(raw);
  const monthHit = raw.match(new RegExp(
    `(?:\\bend of\\s+(?:the\\s+)?|\\bby (?:the )?end of\\s+(?:the\\s+)?|\\bat the end of\\s+(?:the\\s+)?|(?:в конце|к концу|конец)\\s+)(?:${MONTH_PART_EN}|${MONTH_PART_RU})(?:\\s+(20\\d{2}))?`,
    'iu',
  ));
  if (!eoy && !monthHit) return null;
  const monthIndex = eoy && !monthHit ? 11 : monthIndexFromPartName(monthHit?.[1] || monthHit?.[2] || '');
  if (monthIndex < 0) return null;
  const yearHit = (monthHit?.[3] || raw.match(/\b(20\d{2})\b/)?.[1]) ?? null;
  const nextYear = /\bnext year\b/i.test(raw) || /следующ\p{L}*\s+год/iu.test(raw);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let year = yearHit ? Number(yearHit) : today.getFullYear();
  if (nextYear && !yearHit) year = today.getFullYear() + 1;
  let last = new Date(year, monthIndex + 1, 0);
  if (!yearHit && !nextYear && last.getTime() < today.getTime()) {
    year += 1;
    last = new Date(year, monthIndex + 1, 0);
  }
  if ((yearHit || nextYear) && last.getTime() < today.getTime()) return null;
  if (last.getTime() < today.getTime()) return null;
  return ddMmYyyyFromDate(last);
}

/**
 * Apply deterministic date rules after the model or test hook.
 *
 * @param {string} text
 * @param {string|null} modelDate
 * @returns {{ moveInDate: string|null, moveInWindowEnd: string|null }}
 */
export function finalizeClientMoveInExtract(text, modelDate) {
  const slash = resolveSlashMoveInDate(text);
  if (slash?.ambiguous) return { moveInDate: null, moveInWindowEnd: null };
  if (slash?.date) return { moveInDate: slash.date, moveInWindowEnd: null };
  if (slash && !slash.date) return { moveInDate: null, moveInWindowEnd: null };
  if (stayEndNotMoveIn(text)) {
    return { moveInDate: null, moveInWindowEnd: null };
  }
  if (clientAskedAsapMoveIn(text) && !/\b\d{1,2}(?:st|nd|rd|th)?\b/.test(String(text || ''))) {
    const today = new Date();
    return {
      moveInDate: ddMmYyyyFromDate(new Date(today.getFullYear(), today.getMonth(), today.getDate())),
      moveInWindowEnd: null,
    };
  }
  if (christmasCaptionNotMoveIn(text)) {
    const monthWindow = resolveMonthPartMoveInWindow(text);
    if (monthWindow) return { moveInDate: monthWindow.start, moveInWindowEnd: monthWindow.end };
    const weekWindow = resolveNamedWeekMoveInWindow(text);
    if (weekWindow) return { moveInDate: weekWindow.start, moveInWindowEnd: weekWindow.end };
    const namedMonth = resolveNamedMonthMoveInWindow(text);
    if (namedMonth) {
      return {
        moveInDate: namedMonth.start,
        moveInWindowEnd: namedMonth.end !== namedMonth.start ? namedMonth.end : null,
      };
    }
    return { moveInDate: null, moveInWindowEnd: null };
  }
  const window = resolveMonthPartMoveInWindow(text);
  if (window) return { moveInDate: window.start, moveInWindowEnd: window.end };
  const weekWindow = resolveNamedWeekMoveInWindow(text);
  if (weekWindow) return { moveInDate: weekWindow.start, moveInWindowEnd: weekWindow.end };
  const endOfMonth = resolveEndOfMonthMoveInDate(text);
  if (endOfMonth) return { moveInDate: endOfMonth, moveInWindowEnd: null };
  const namedMonth = resolveNamedMonthMoveInWindow(text);
  if (namedMonth) {
    return {
      moveInDate: namedMonth.start,
      moveInWindowEnd: namedMonth.end !== namedMonth.start ? namedMonth.end : null,
    };
  }
  return { moveInDate: modelDate || null, moveInWindowEnd: null };
}

/**
 * Few-shot turns so the extractor returns a named past day instead of null.
 *
 * @param {string} todayIso
 * @returns {Array<{ role: 'user'|'assistant', content: string }>}
 */
export function moveInExtractFewShots(todayIso) {
  const today = parseIsoDate(todayIso);
  if (!today) return [];
  const past = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 3);
  const friday = upcomingWeekday(today, 5);
  const monday = upcomingWeekday(today, 1);
  const febFirst = new Date(today.getFullYear(), 1, 1);
  if (febFirst.getTime() < today.getTime()) febFirst.setFullYear(febFirst.getFullYear() + 1);
  const febMid = new Date(febFirst.getFullYear(), 1, 10);
  const febLate = new Date(febFirst.getFullYear(), 1, 20);
  const slashDay = new Date(today.getFullYear(), 11, 20);
  if (slashDay.getTime() < today.getTime()) slashDay.setFullYear(slashDay.getFullYear() + 1);
  const endDec = new Date(today.getFullYear(), 11, 31);
  if (endDec.getTime() < today.getTime()) endDec.setFullYear(endDec.getFullYear() + 1);
  const shots = [
    { role: 'user', content: `${past.getDate()} ${MONTHS_EN[past.getMonth()]}` },
    { role: 'assistant', content: JSON.stringify({ move_in_date: isoFromDate(past) }) },
    { role: 'user', content: 'late February' },
    { role: 'assistant', content: JSON.stringify({ move_in_date: isoFromDate(febLate) }) },
    { role: 'user', content: 'mid February' },
    { role: 'assistant', content: JSON.stringify({ move_in_date: isoFromDate(febMid) }) },
    { role: 'user', content: 'early February' },
    { role: 'assistant', content: JSON.stringify({ move_in_date: isoFromDate(febFirst) }) },
    { role: 'user', content: `I leave on ${past.getDate()} ${MONTHS_EN[past.getMonth()]}` },
    { role: 'assistant', content: '{"move_in_date":null}' },
    { role: 'user', content: `${past.getDate()} ${MONTHS_EN[past.getMonth()]} ${past.getFullYear()}` },
    { role: 'assistant', content: '{"move_in_date":null}' },
    { role: 'user', content: 'next Friday' },
    { role: 'assistant', content: JSON.stringify({ move_in_date: isoFromDate(friday) }) },
    { role: 'user', content: 'this Monday' },
    { role: 'assistant', content: JSON.stringify({ move_in_date: isoFromDate(monday) }) },
    { role: 'user', content: 'apartment available from 1 February' },
    { role: 'assistant', content: '{"move_in_date":null}' },
    { role: 'user', content: 'Christmas\nHi Kate! I have immediate availability' },
    { role: 'assistant', content: '{"move_in_date":null}' },
    { role: 'user', content: 'Christmas' },
    { role: 'assistant', content: '{"move_in_date":null}' },
    { role: 'user', content: 'christmas as soon as possible' },
    { role: 'assistant', content: JSON.stringify({ move_in_date: todayIso }) },
    { role: 'user', content: 'I will stay until around mid May' },
    { role: 'assistant', content: '{"move_in_date":null}' },
    { role: 'user', content: '15k from 1 February' },
    { role: 'assistant', content: JSON.stringify({ move_in_date: isoFromDate(febFirst) }) },
    { role: 'user', content: 'конец декабря' },
    { role: 'assistant', content: JSON.stringify({ move_in_date: isoFromDate(endDec) }) },
    { role: 'user', content: 'Till the end of December? 20% discount' },
    { role: 'assistant', content: '{"move_in_date":null}' },
    { role: 'user', content: 'on my way to Hong Kong' },
    { role: 'assistant', content: '{"move_in_date":null}' },
    { role: 'user', content: '01/10/2027' },
    { role: 'assistant', content: '{"move_in_date":null}' },
    { role: 'user', content: `20/12/${slashDay.getFullYear()}` },
    { role: 'assistant', content: JSON.stringify({ move_in_date: isoFromDate(slashDay) }) },
  ];
  return shots;
}

/**
 * @param {unknown} content
 * @returns {string}
 */
function completionText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (typeof part === 'string' ? part : String(part?.text || '')))
    .join('')
    .trim();
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function clientNamedMonthOrNumericDate(text) {
  const raw = String(text || '');
  const monthRe = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|christmas|xmas|new year)\b/gi;
  let hit = monthRe.exec(raw);
  while (hit) {
    if (!monthTokenIsModalMay(raw, hit)) return true;
    hit = monthRe.exec(raw);
  }
  return /(?:январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр|рождеств|новый год)/i.test(raw)
    || /\d{1,2}[./-]\d{1,2}/.test(raw)
    || /月/.test(raw);
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function clientWroteYear(text) {
  return /\b20\d{2}\b/.test(text)
    || /\b\d{1,2}[./-]\d{1,2}[./-]\d{2}\b/.test(text)
    || /\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?,?\s+'?\d{2}\b/i.test(text);
}

/**
 * If the client did not write a year, keep the extracted day on the nearest today-or-later date.
 *
 * @param {string|null|undefined} moveInDate
 * @param {string} clientText
 * @returns {string|null}
 */
export function nearestUpcomingMoveInDate(moveInDate, clientText) {
  const calendar = calendarMoveInDate(moveInDate);
  if (!calendar) return null;
  const text = String(clientText || '');
  if (clientWroteYear(text)) return upcomingClientMoveInDate(calendar);
  if (!clientNamedMonthOrNumericDate(text)) return calendar;
  const parsed = parseIsoDate(calendar);
  if (!parsed) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let next = parsed;
  while (next.getTime() < today.getTime()) {
    next = new Date(next.getFullYear() + 1, next.getMonth(), next.getDate());
  }
  const dd = String(next.getDate()).padStart(2, '0');
  const mm = String(next.getMonth() + 1).padStart(2, '0');
  return `${dd}-${mm}-${next.getFullYear()}`;
}

/**
 * @param {string} raw
 * @returns {string|null}
 */
export function parseMoveInExtractPayload(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const matches = text.match(/\{[^{}]*\}/g) || [];
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(matches[i]);
      if (!parsed || !Object.prototype.hasOwnProperty.call(parsed, 'move_in_date')) continue;
      if (parsed.move_in_date == null || parsed.move_in_date === '') return null;
      return calendarMoveInDate(parsed.move_in_date);
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Ask the model for the client's move-in date as a calendar day.
 *
 * @param {{ apiKey: string, model: string, text: string, previousDate?: string|null }} input
 * @returns {Promise<{ moveInDate: string|null, moveInWindowEnd: string|null, credits: number }>}
 */
export async function extractClientMoveInDate(input) {
  const text = String(input?.text || '').trim();
  const previousDate = input?.previousDate ? String(input.previousDate) : null;
  const today = todayIso();
  if (!text) return { moveInDate: null, moveInWindowEnd: null, credits: 0 };
  if (extractHook) {
    const hooked = await extractHook({ text, today, previousDate });
    const finalized = finalizeClientMoveInExtract(
      text,
      nearestUpcomingMoveInDate(calendarMoveInDate(hooked), text),
    );
    return { ...finalized, credits: 0 };
  }
  const completion = await chatCompletions(input.apiKey, {
    model: input.model,
    temperature: 0,
    messages: [
      {
        role: 'system',
        content: [
          'Extract the rental move-in date from the client message.',
          `Today is ${today}.`,
          previousDate ? `Previously saved move-in date: ${previousDate}.` : 'No move-in date is saved yet.',
          'Return JSON only: {"move_in_date":"YYYY-MM-DD"} or {"move_in_date":null}.',
          'A named day and month is a move-in date. If no year is written and that day already passed this year, still return this year\'s calendar day; runtime will move it to the next upcoming date.',
          'If the client wrote a year, including a two-digit year such as 20th Dec 26 or 20/12/26, keep that year. If that explicit-year date is already past, return null.',
          'Dotted dates are day/month: 20.12.2026 is 20 December 2026. Slash dates keep day/month only when one part cannot be a month: 20/12/2026 is 20 December 2026, 12/20/2026 is 20 December 2026. If both slash parts are 12 or less and different, such as 01/10/2027 or 10/01/2027, return null.',
          'ASAP, immediately, arriving, or landing with no other date: today. on my way with no other date: null. tomorrow: today plus 1 day. the day after tomorrow: today plus 2 days. in N days or in two weeks: today plus that interval.',
          'Chinese dates such as 十二月二十日 or 1月15日 are named move-in days.',
          'A named weekday with this or next is the next occurrence of that weekday, including next week if this week\'s day already passed. A bare weekday without this or next is null.',
          'A client budget plus a named day, such as 15k from 1 Feb, is still a move-in date. Apartment availability is not. A listing or host caption such as immediate availability, Hi Kate, or Christmas next to availability is apartment availability, not the client move-in.',
          'Christmas or around Christmas: 25 December, but only when the client is naming their own move-in. If the message says ASAP, immediately, or as soon as possible, return today even when Christmas is also written. Christmas Eve: 24 December. New Year: 1 January. before Christmas: null.',
          'Around or approximately a named day still uses that named day. Around or approximately a named month without a day, such as around April next year, is null. Use the start date of a stay range for both routing and search.',
          'End of a named month, конец месяца, в конце месяца, EOY, or end of year: last day of that month or 31 December. Beginning, anytime, in, from, starting, or a bare month name without a day: the 1st. A range of named months without a day, such as July or August 2027, is the 1st of the first named month. Next month: the 1st of the following month. First, 1st, second, 2nd, third, 3rd, fourth, 4th, or last week of a named month: the first day of that week.',
          'Early or ранний named month without a day: the 1st of that month. Mid, middle, or середина: the 10th. Late or поздний: the 20th. During a named month without a day: null. Q1 or a quarter without a day: null. next week, this weekend, soon, after New Year, after Christmas: null.',
          previousDate
            ? 'If the client names only a day, use the saved month, not the current month. Keep that saved month when the day is still today or later. Use the month after the saved month only when that day in the saved month has already passed.'
            : 'A day without a month and no saved move-in date: null.',
          'Discount deadlines, promo windows, checkout dates, I leave on, leaving, moving out, lease end, visa expiry, and apartment availability dates are not move-in. A discount question is not a move-in even if it mentions the end of a month.',
          'If this message has no move-in date, return null. Do not invent an unnamed day.',
        ].join(' '),
      },
      ...moveInExtractFewShots(today),
      { role: 'user', content: text },
    ],
  });
  const content = completionText(completion?.choices?.[0]?.message?.content);
  const usage = completion?.usage || {};
  const credits = Number(usage.total_tokens || usage.prompt_tokens || 0) / 1000;
  const finalized = finalizeClientMoveInExtract(
    text,
    nearestUpcomingMoveInDate(parseMoveInExtractPayload(content), text),
  );
  return {
    ...finalized,
    credits: Number.isFinite(credits) ? credits : 0,
  };
}
