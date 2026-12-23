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
function todayIso() {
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

/**
 * Few-shot turns so the extractor returns a named past day instead of null.
 *
 * @param {string} todayIso
 * @returns {Array<{ role: 'user'|'assistant', content: string }>}
 */
function moveInExtractFewShots(todayIso) {
  const today = parseIsoDate(todayIso);
  if (!today) return [];
  const past = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 3);
  const friday = upcomingWeekday(today, 5);
  const monday = upcomingWeekday(today, 1);
  const febFirst = new Date(today.getFullYear(), 1, 1);
  if (febFirst.getTime() < today.getTime()) febFirst.setFullYear(febFirst.getFullYear() + 1);
  const endDec = new Date(today.getFullYear(), 11, 31);
  if (endDec.getTime() < today.getTime()) endDec.setFullYear(endDec.getFullYear() + 1);
  const shots = [
    { role: 'user', content: `${past.getDate()} ${MONTHS_EN[past.getMonth()]}` },
    { role: 'assistant', content: JSON.stringify({ move_in_date: isoFromDate(past) }) },
    { role: 'user', content: 'late February' },
    { role: 'assistant', content: '{"move_in_date":null}' },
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
    { role: 'user', content: '15k from 1 February' },
    { role: 'assistant', content: JSON.stringify({ move_in_date: isoFromDate(febFirst) }) },
    { role: 'user', content: 'конец декабря' },
    { role: 'assistant', content: JSON.stringify({ move_in_date: isoFromDate(endDec) }) },
    { role: 'user', content: 'Till the end of December? 20% discount' },
    { role: 'assistant', content: '{"move_in_date":null}' },
    { role: 'user', content: 'on my way to Hong Kong' },
    { role: 'assistant', content: JSON.stringify({ move_in_date: isoFromDate(today) }) },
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
  return /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|christmas|xmas|new year)\b/i.test(text)
    || /(?:январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр|рождеств|новый год)/i.test(text)
    || /\d{1,2}[./-]\d{1,2}/.test(text)
    || /月/.test(text);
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
 * @returns {Promise<{ moveInDate: string|null, credits: number }>}
 */
export async function extractClientMoveInDate(input) {
  const text = String(input?.text || '').trim();
  const previousDate = input?.previousDate ? String(input.previousDate) : null;
  const today = todayIso();
  if (!text) return { moveInDate: null, credits: 0 };
  if (extractHook) {
    const hooked = await extractHook({ text, today, previousDate });
    return { moveInDate: nearestUpcomingMoveInDate(calendarMoveInDate(hooked), text), credits: 0 };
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
          'Dotted and slash dates are day/month: 20.12.2026 is 20 December 2026, 10/01/2027 is 10 January 2027, 01/10/2027 is 1 October 2027.',
          'ASAP, immediately, arriving, landing, or on my way with no other date: today. tomorrow: today plus 1 day. the day after tomorrow: today plus 2 days. in N days or in two weeks: today plus that interval.',
          'Chinese dates such as 十二月二十日 or 1月15日 are named move-in days.',
          'A named weekday with this or next is the next occurrence of that weekday, including next week if this week\'s day already passed. A bare weekday without this or next is null.',
          'A client budget plus a named day, such as 15k from 1 Feb, is still a move-in date. Apartment availability is not.',
          'Christmas or around Christmas: 25 December. Christmas Eve: 24 December. New Year: 1 January. before Christmas: null.',
          'Around or approximately a named day still uses that named day. Use the start date of a stay range for both routing and search.',
          'End of a named month, конец месяца, в конце месяца, EOY, or end of year: last day of that month or 31 December. Beginning, early, first week, 1st week, anytime, in, from, starting, or a bare month name without a day: the 1st. Next month: the 1st of the following month.',
          'Late, mid, or during a named month without a day: null. Q1 or a quarter without a day: null. next week, this weekend, soon, after New Year, after Christmas: null.',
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
  return {
    moveInDate: nearestUpcomingMoveInDate(parseMoveInExtractPayload(content), text),
    credits: Number.isFinite(credits) ? credits : 0,
  };
}
