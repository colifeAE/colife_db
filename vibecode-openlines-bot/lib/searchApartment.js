import olBotConfig from '../config/ol-bot.js';
import { isTestListing, loadOfferApartments } from './catalog.js';
import { matchAreasInText } from './handbook.js';
import {
  APARTMENT_TYPE_CODES,
  SHARING_TYPE_CODES,
  apartmentTypeFromRooms,
  occupancyGuestCount,
  occupancySearchMinPrice,
  typeToLabel,
} from './types.js';

const MAX_RESULT_SIZE = olBotConfig.search.maxResults;
const MAX_RESULT_SIZE_ALL = olBotConfig.search.maxResultsAll;
const CLASSIFY_MAX_DAYS = olBotConfig.classify.maxDays;
export const UNLIMITED_BUDGET = olBotConfig.classify.unlimitedBudget;
const PRICE_FLEX = olBotConfig.search.priceFlex;
const PREFER_RENT_TYPE = olBotConfig.search.preferRentType;
const PREFER_CATEGORY = olBotConfig.search.preferCategory;

/**
 * @typedef {object} SearchApartmentsArgs
 * @property {string[]} [area]
 * @property {number} [price]
 * @property {string} [priceCurrency]
 * @property {number[]} [types]
 * @property {number} [period]
 * @property {number[]} [exclude_ids]
 * @property {string[]} [exclude_links]
 * @property {number} [days_to_checkin]
 * @property {string} [move_in_date]
 * @property {string} [move_in_window_start]
 * @property {boolean} [areaFlexible]
 * @property {number} [guests]
 * @property {string} [occupancyCurrency]
 * @property {boolean} [family]
 * @property {boolean} [hasChild]
 * @property {string} [residents]
 * @property {number} [maxResults]
 * @property {boolean} [exactOnly]
 * @property {boolean} [skipTypeDown]
 * @property {boolean} [skipFallbackTypes]
 * @property {boolean} [nextBatch]
 */

/**
 * Normalize a catalog URL for dedupe (strip trailing punctuation/slash).
 *
 * @param {string} url
 * @returns {string}
 */
export function normalizeCatalogLink(url) {
  return String(url || '')
    .trim()
    .replace(/\[\/url\].*$/i, '')
    .replace(/[.,;:!?)\]]+$/g, '')
    .replace(/\/$/, '')
    .toLowerCase();
}

/**
 * Catalog and other http(s) URLs from client-facing text, including Bitrix BBCode.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function extractHttpUrls(text) {
  return String(text || '').match(/https?:\/\/[^\s)\]\[]+/gi) || [];
}

/**
 * Apartment uid(s) embedded in a Colife /tproduct/ URL (HK: uid-…, AE: storepart-uid-…).
 *
 * @param {string} url
 * @returns {number[]}
 */
export function extractApartmentIdsFromUrl(url) {
  const slug = String(url || '').match(/\/tproduct\/([^/?#]+)/i)?.[1] || '';
  const nums = slug.match(/\d{9,}/g) || [];
  if (nums.length >= 2) {
    const id = Number(nums[1]);
    return Number.isFinite(id) && id > 0 ? [id] : [];
  }
  if (nums.length === 1) {
    const id = Number(nums[0]);
    return Number.isFinite(id) && id > 0 ? [id] : [];
  }
  return [];
}

/**
 * Exclude only apartments whose links were actually sent to the client.
 *
 * @param {{ excludeIds?: number[], shownLinks?: string[] }} state
 * @param {{ exclude_ids?: number[] }} [args]
 * @returns {number[]}
 */
export function mergeSearchExcludeIds(state, args = {}) {
  void args;
  /** @type {Set<number>} */
  const ids = new Set();
  for (const link of state?.shownLinks || []) {
    for (const id of extractApartmentIdsFromUrl(link)) {
      if (Number.isFinite(id) && id > 0) ids.add(id);
    }
  }
  return [...ids];
}

/**
 * Remember catalog links/ids from client-facing text so each unit is offered once.
 *
 * @param {{ excludeIds?: number[], shownLinks?: string[] }} state
 * @param {string} text
 * @returns {void}
 */
export function rememberShownCatalogFromText(state, text) {
  if (!state) return;
  if (!Array.isArray(state.shownLinks)) state.shownLinks = [];
  if (!Array.isArray(state.excludeIds)) state.excludeIds = [];
  const urls = extractHttpUrls(text);
  const catalog = loadOfferApartments(state.extras?.portalId);
  for (const raw of urls) {
    const url = normalizeCatalogLink(raw);
    if (!/\/tproduct\//i.test(url)) continue;
    const ids = extractApartmentIdsFromUrl(url);
    if (
      catalog.length
      && ids.length
      && !ids.some((id) => catalog.some((item) => Number(item.uid || item.apartmentId) === Number(id)))
    ) {
      continue;
    }
    if (!state.shownLinks.some((l) => normalizeCatalogLink(l) === url)) {
      state.shownLinks.push(url);
    }
    for (const id of ids) {
      if (!state.excludeIds.includes(id)) state.excludeIds.push(id);
    }
  }
}

const MONTH_ALIASES = [
  ['январ', 'jan'],
  ['феврал', 'feb'],
  ['март', 'mar'],
  ['апрел', 'apr'],
  ['ма', 'may'],
  ['июн', 'jun'],
  ['июл', 'jul'],
  ['август', 'aug'],
  ['сентябр', 'sep'],
  ['октябр', 'oct'],
  ['ноябр', 'nov'],
  ['декабр', 'dec'],
];

/**
 * @param {string} mon
 * @returns {number}
 */
function monthIndexFromName(mon) {
  const m = String(mon || '').toLowerCase();
  return MONTH_ALIASES.findIndex((aliases) => aliases.some((a) => m.startsWith(a)));
}

/**
 * @param {number} day
 * @param {number} month
 * @param {number} [year]
 * @returns {number|undefined}
 */
function daysUntilDate(day, month, year) {
  if (!Number.isFinite(day) || !Number.isFinite(month) || month < 0) return undefined;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let y = year != null ? year : now.getFullYear();
  let target = new Date(y, month, day);
  if (Number.isNaN(target.getTime())) return undefined;
  if (year == null && target.getTime() < today.getTime()) {
    target = new Date(y + 1, month, day);
  }
  const diff = Math.round((target.getTime() - today.getTime()) / 86400000);
  return Number.isFinite(diff) && diff >= 0 ? diff : undefined;
}

// RU stems need [а-яё]* endings; EN forms must not match inside "month"/"months".
const MONTH_RU_RE = 'январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр';
const MONTH_EN_RE =
  'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec';

/**
 * Calendar date at local midnight; rolls to next year when day/month already passed.
 *
 * @param {number} day
 * @param {number} month zero-based
 * @param {number|undefined} year
 * @param {{ nextDay?: boolean }} [opts]
 * @returns {Date|null}
 */
function calendarDate(day, month, year, opts = {}) {
  if (!Number.isFinite(day) || !Number.isFinite(month) || month < 0 || day < 1 || day > 31) {
    return null;
  }
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let y = year != null ? Number(year) : now.getFullYear();
  let d = new Date(y, month, day);
  if (Number.isNaN(d.getTime())) return null;
  if (year == null && d.getTime() < today.getTime()) {
    if (opts.pastAsToday) {
      const daysPast = Math.round((today.getTime() - d.getTime()) / 86400000);
      // Recent "From" badge (≤14d) → available today; older month/day → next year.
      d = daysPast <= 14
        ? today
        : new Date(y + 1, month, day);
    } else {
      d = new Date(y + 1, month, day);
    }
  }
  if (opts.nextDay) {
    d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    if (opts.pastAsToday && d.getTime() < today.getTime()) {
      const daysPast = Math.round((today.getTime() - d.getTime()) / 86400000);
      d = daysPast <= 14 ? today : new Date(d.getFullYear() + 1, d.getMonth(), d.getDate());
    }
  }
  return d;
}

/**
 * @param {string|null|undefined} value
 * @returns {Date|null}
 */
export function parseIsoDate(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/^(now|available|immediately|asap|сразу|сейчас|сегодня|today)$/i.test(raw)) {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }
  if (/^(tomorrow|завтр\p{L}*)$/iu.test(raw)) {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    d.setDate(d.getDate() + 1);
    return d;
  }
  if (/^(day\s+after\s+tomorrow|послезавтра)$/i.test(raw)) {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    d.setDate(d.getDate() + 2);
    return d;
  }
  if (/^(next\s+week|следующ\w*\s+недел\w*)$/i.test(raw)) {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    d.setDate(d.getDate() + 7);
    return d;
  }
  let m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  m = raw.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (m) {
    const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  m = raw.match(
    new RegExp(
      `^(?:from|till|until|to)\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_EN_RE})\\b(?:\\s+(\\d{4}))?$`,
      'i',
    ),
  );
  if (m) {
    const till = /^till|^until|^to\b/i.test(raw);
    return calendarDate(
      Number.parseInt(m[1], 10),
      monthIndexFromName(m[2]),
      m[3] ? Number(m[3]) : undefined,
      { nextDay: till, pastAsToday: true },
    );
  }
  m = raw.match(
    new RegExp(
      `^(?:from\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_EN_RE})\\b(?:\\s+(\\d{4}))?$`,
      'i',
    ),
  );
  if (m) {
    const hasFrom = /^from\s+/i.test(raw);
    return calendarDate(
      Number.parseInt(m[1], 10),
      monthIndexFromName(m[2]),
      m[3] ? Number(m[3]) : undefined,
      { pastAsToday: hasFrom },
    );
  }
  m = raw.match(
    new RegExp(
      `^(?:from\\s+)?(${MONTH_EN_RE})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+(\\d{4}))?$`,
      'i',
    ),
  );
  if (m) {
    return calendarDate(
      Number.parseInt(m[2], 10),
      monthIndexFromName(m[1]),
      m[3] ? Number(m[3]) : undefined,
    );
  }
  m = raw.match(new RegExp(`^(${MONTH_EN_RE})$`, 'i'));
  if (m) {
    return monthOnlyAvailability(monthIndexFromName(m[1]));
  }
  m = raw.match(new RegExp(`^(${MONTH_RU_RE})[а-яё]*$`, 'i'));
  if (m) {
    return monthOnlyAvailability(monthIndexFromName(m[1]));
  }
  return null;
}

/**
 * Bare month on a listing: if that month already started/passed this year — available today;
 * otherwise 1st of that month this year (no next-year roll).
 *
 * @param {number} month zero-based
 * @returns {Date|null}
 */
function monthOnlyAvailability(month) {
  if (!Number.isFinite(month) || month < 0) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const first = new Date(now.getFullYear(), month, 1);
  if (Number.isNaN(first.getTime())) return null;
  return first.getTime() <= today.getTime() ? today : first;
}

/**
 * Format local date as DD-MM-YYYY.
 *
 * @param {Date} date
 * @returns {string}
 */
function formatDdMmYyyyDate(date) {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = date.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

/**
 * @param {number} days
 * @param {Date} [now]
 * @returns {string|null}
 */
export function moveInDateFromDays(days, now = new Date()) {
  const n = Number(days);
  if (!Number.isFinite(n) || n < 0) return null;
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  d.setDate(d.getDate() + Math.round(n));
  return formatDdMmYyyyDate(d);
}

/**
 * Normalize client/tool move-in: relative phrases → today+days; past calendar years bump forward.
 *
 * @param {string|null|undefined} value
 * @returns {string|null}
 */
export function normalizeMoveInDate(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const relativeDays = extractDaysToCheckin(raw);
  if (relativeDays != null && !/^\d{4}-\d{2}-\d{2}$/.test(raw) && !/^\d{2}-\d{2}-\d{4}$/.test(raw)) {
    return moveInDateFromDays(relativeDays);
  }
  const parsed = parseIsoDate(raw);
  if (!parsed) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let d = parsed;
  while (d.getTime() < today.getTime()) {
    d = new Date(d.getFullYear() + 1, d.getMonth(), d.getDate());
  }
  return formatDdMmYyyyDate(d);
}

/**
 * Calendar move-in only: YYYY-MM-DD or DD-MM-YYYY. Relative phrases stay empty.
 * Past calendar days stay past; the year is not rolled forward.
 *
 * @param {string|null|undefined} value
 * @returns {string|null}
 */
export function calendarMoveInDate(value) {
  const raw = String(value || '').trim().replace(/\./g, '-');
  if (!raw) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) && !/^\d{2}-\d{2}-\d{4}$/.test(raw)) return null;
  const parsed = parseIsoDate(raw);
  if (!parsed) return null;
  const formatted = formatDdMmYyyyDate(parsed);
  const expected = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? `${raw.slice(8, 10)}-${raw.slice(5, 7)}-${raw.slice(0, 4)}`
    : raw;
  return formatted === expected ? formatted : null;
}

/**
 * Calendar move-in that is today or later. Past days stay empty.
 *
 * @param {string|null|undefined} value
 * @returns {string|null}
 */
export function upcomingClientMoveInDate(value) {
  const calendar = calendarMoveInDate(value);
  if (!calendar) return null;
  return daysToCheckinFromMoveInDate(calendar) == null ? null : calendar;
}

/**
 * Catalog availableFrom as DD-MM-YYYY using the same parse as unit fit.
 *
 * @param {string|null|undefined} availableFrom
 * @returns {string|null}
 */
export function catalogAvailableFromDate(availableFrom) {
  const parsed = parseIsoDate(availableFrom);
  return parsed ? formatDdMmYyyyDate(parsed) : null;
}

/**
 * Catalog availableFrom without a leading From prefix for client quotes.
 *
 * @param {string|null|undefined} availableFrom
 * @returns {string}
 */
export function catalogAvailableFromLabel(availableFrom) {
  return String(availableFrom || '').trim().replace(/^from\s+/i, '');
}

/**
 * Shift a move-in date by N calendar months (DD-MM-YYYY).
 *
 * @param {string|null|undefined} value
 * @param {number} [months]
 * @returns {string|null}
 */
export function addMonthsToMoveInDate(value, months = 1) {
  const normalized = calendarMoveInDate(value);
  if (!normalized) return null;
  const parsed = parseIsoDate(normalized);
  if (!parsed) return null;
  const n = Number(months);
  if (!Number.isFinite(n)) return null;
  const d = new Date(parsed.getFullYear(), parsed.getMonth() + n, parsed.getDate());
  return formatDdMmYyyyDate(d);
}

/**
 * Days from today until a normalized move-in date (DD-MM-YYYY / ISO).
 *
 * @param {string|null|undefined} value
 * @returns {number|null}
 */
export function daysToCheckinFromMoveInDate(value) {
  const normalized = calendarMoveInDate(value);
  if (!normalized) return null;
  const parsed = parseIsoDate(normalized);
  if (!parsed) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((parsed.getTime() - today.getTime()) / 86400000);
  return Number.isFinite(diff) && diff >= 0 ? diff : null;
}

/**
 * Resolve tool move-in: relative phrase first; if model sends a past absolute date while
 * hydrate already has days_to_checkin, keep today+days (do not year-roll a wrong "today").
 *
 * @param {string|null|undefined} value
 * @param {{ daysToCheckin?: number|null }} [opts]
 * @returns {string|null}
 */
export function resolveMoveInDateInput(value, opts = {}) {
  const raw = String(value || '').trim();
  const stateDays = opts.daysToCheckin;
  const fromStateDays = stateDays != null && Number.isFinite(Number(stateDays))
    ? moveInDateFromDays(Number(stateDays))
    : null;
  if (!raw) return fromStateDays;

  const explicitAbsolute = /^\d{4}-\d{2}-\d{2}$/.test(raw) || /^\d{2}-\d{2}-\d{4}$/.test(raw);
  const parsedRaw = explicitAbsolute ? parseIsoDate(raw) : null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (fromStateDays && parsedRaw && parsedRaw.getTime() < today.getTime()) {
    return fromStateDays;
  }
  return normalizeMoveInDate(raw) || fromStateDays;
}

/**
 * Client move-in comes from the saved upcoming calendar date. Tool args do not fill a miss.
 *
 * @param {{ savedMoveInDate?: string|null, routingMoveInDate?: string|null, extras?: { days_to_checkin?: number|null } }} state
 * @param {string} [lastUser]
 * @param {string|null|undefined} [toolDate]
 * @param {number|null|undefined} [botId]
 * @param {number|null|undefined} [portalId]
 * @returns {string|null}
 */
export function resolveClientMoveInDate(state, lastUser = '', toolDate = null, botId = null, portalId = null) {
  void lastUser;
  void toolDate;
  void botId;
  void portalId;
  return upcomingClientMoveInDate(state?.savedMoveInDate || state?.routingMoveInDate);
}

/**
 * Catalog search date: window end when the client named early/mid/late, otherwise the saved day.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {string|null}
 */
export function searchMoveInDate(state) {
  const start = upcomingClientMoveInDate(state?.savedMoveInDate || state?.routingMoveInDate);
  if (!start) return null;
  const end = upcomingClientMoveInDate(state?.extras?.moveInWindowEnd);
  if (!end) return start;
  const startDate = parseIsoDate(start);
  const endDate = parseIsoDate(end);
  if (!startDate || !endDate || endDate.getTime() < startDate.getTime()) return start;
  return end;
}

/**
 * Catalog search args for the saved move-in, including the early/mid/late window start.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @param {string|null|undefined} [fallbackDate]
 * @returns {{ move_in_date?: string, move_in_window_start?: string }}
 */
export function catalogMoveInSearchArgs(state, fallbackDate = null) {
  const moveIn = searchMoveInDate(state) || fallbackDate || undefined;
  if (!moveIn) return {};
  const start = upcomingClientMoveInDate(state?.savedMoveInDate || state?.routingMoveInDate);
  if (!start || start === moveIn) return { move_in_date: moveIn };
  const startDate = parseIsoDate(start);
  const endDate = parseIsoDate(moveIn);
  if (!startDate || !endDate || endDate.getTime() < startDate.getTime()) {
    return { move_in_date: moveIn };
  }
  return { move_in_date: moveIn, move_in_window_start: start };
}

/**
 * Max allowed move-in for a unit (Main HK step 3): if already available → today+14,
 * else availableFrom+14.
 *
 * @param {Date} available
 * @param {Date} [today]
 * @returns {Date}
 */
export function maxMoveInFromAvailability(available, today = new Date()) {
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const avail = new Date(available.getFullYear(), available.getMonth(), available.getDate());
  const anchor = avail.getTime() <= start.getTime() ? start : avail;
  const max = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
  max.setDate(max.getDate() + 14);
  return max;
}

/**
 * Unit fits move-in when move-in is on/after availableFrom and on/before maxMoveIn (14-day window).
 *
 * @param {string|null|undefined} availableFrom
 * @param {string|null|undefined} moveInDdMmYyyy
 * @returns {{ known: boolean, fits: boolean|null, availableFrom: string, moveIn: string|null, maxMoveIn: string|null, reason: string|null }}
 */
export function unitFitsMoveIn(availableFrom, moveInDdMmYyyy) {
  const availableRaw = String(availableFrom || '').trim();
  const moveRaw = String(moveInDdMmYyyy || '').trim() || null;
  const available = parseIsoDate(availableRaw);
  const moveIn = parseIsoDate(moveRaw);
  if (!availableRaw || !available) {
    return {
      known: false,
      fits: null,
      availableFrom: availableRaw,
      moveIn: moveRaw,
      maxMoveIn: null,
      reason: null,
    };
  }
  const maxMove = maxMoveInFromAvailability(available);
  const maxMoveIn = formatDdMmYyyyDate(maxMove);
  if (!moveIn) {
    return {
      known: true,
      fits: null,
      availableFrom: availableRaw,
      moveIn: moveRaw,
      maxMoveIn,
      reason: null,
    };
  }
  if (moveIn.getTime() < available.getTime()) {
    return {
      known: true,
      fits: false,
      availableFrom: availableRaw,
      moveIn: moveRaw,
      maxMoveIn,
      reason: 'before_available',
    };
  }
  if (moveIn.getTime() > maxMove.getTime()) {
    return {
      known: true,
      fits: false,
      availableFrom: availableRaw,
      moveIn: moveRaw,
      maxMoveIn,
      reason: 'after_max_window',
    };
  }
  return {
    known: true,
    fits: true,
    availableFrom: availableRaw,
    moveIn: moveRaw,
    maxMoveIn,
    reason: null,
  };
}

/**
 * Unit fits a move-in window when any day in [start, end] is inside the 14-day availability window.
 *
 * @param {string|null|undefined} availableFrom
 * @param {string|null|undefined} startDdMmYyyy
 * @param {string|null|undefined} endDdMmYyyy
 * @returns {{ known: boolean, fits: boolean|null, availableFrom: string, moveIn: string|null, maxMoveIn: string|null, reason: string|null }}
 */
export function unitFitsMoveInWindow(availableFrom, startDdMmYyyy, endDdMmYyyy) {
  const startRaw = String(startDdMmYyyy || '').trim() || null;
  const endRaw = String(endDdMmYyyy || '').trim() || startRaw;
  if (!startRaw || !endRaw || startRaw === endRaw) {
    return unitFitsMoveIn(availableFrom, endRaw || startRaw);
  }
  const start = parseIsoDate(startRaw);
  const end = parseIsoDate(endRaw);
  if (!start || !end) return unitFitsMoveIn(availableFrom, endRaw);
  if (start.getTime() > end.getTime()) {
    return unitFitsMoveInWindow(availableFrom, endRaw, startRaw);
  }
  const availableRaw = String(availableFrom || '').trim();
  const available = parseIsoDate(availableRaw);
  if (!availableRaw || !available) {
    return {
      known: false,
      fits: null,
      availableFrom: availableRaw,
      moveIn: endRaw,
      maxMoveIn: null,
      reason: null,
    };
  }
  const maxMove = maxMoveInFromAvailability(available);
  const maxMoveIn = formatDdMmYyyyDate(maxMove);
  const overlapStart = Math.max(start.getTime(), available.getTime());
  const overlapEnd = Math.min(end.getTime(), maxMove.getTime());
  if (overlapStart <= overlapEnd) {
    return {
      known: true,
      fits: true,
      availableFrom: availableRaw,
      moveIn: endRaw,
      maxMoveIn,
      reason: null,
    };
  }
  return {
    known: true,
    fits: false,
    availableFrom: availableRaw,
    moveIn: endRaw,
    maxMoveIn,
    reason: end.getTime() < available.getTime() ? 'before_available' : 'after_max_window',
  };
}

/**
 * True when the unit fits the search date or any day of the named move-in window.
 *
 * @param {string|null|undefined} availableFrom
 * @param {SearchApartmentsArgs} args
 * @returns {boolean}
 */
function catalogUnitFitsSearchArgs(availableFrom, args) {
  const end = args?.move_in_date;
  const start = args?.move_in_window_start;
  if (start && end && start !== end) {
    const fit = unitFitsMoveInWindow(availableFrom, start, end);
    return fit.known && fit.fits === true;
  }
  const moveIn = parseIsoDate(end) || new Date();
  return availableByMoveIn(availableFrom, moveIn);
}

/**
 * Keep listing only when availableFrom is known and <= move-in.
 *
 * @param {string|null|undefined} availableFrom
 * @param {Date} moveIn
 * @returns {boolean}
 */
function availableByMoveIn(availableFrom, moveIn) {
  const yyyy = moveIn.getFullYear();
  const mm = String(moveIn.getMonth() + 1).padStart(2, '0');
  const dd = String(moveIn.getDate()).padStart(2, '0');
  const fit = unitFitsMoveIn(availableFrom, `${yyyy}-${mm}-${dd}`);
  return fit.known && fit.fits === true;
}

/**
 * @param {string} text
 * @returns {number|undefined}
 */
export function extractDaysToCheckin(text) {
  // Unit SKUs (7.1) are not stripped here — two-part dotted tokens are simply
  // not accepted as dates (year required for dots; / or - for day/month only).
  const t = String(text || '').replace(/\bunit\s+\d+(?:[./-]\d+[a-zA-Z]?)*/gi, ' ');
  // Same urgency bucket: today / now / asap → 0 days (planning=urgent).
  // Unicode boundaries: JS \\b is ASCII-only and misses Cyrillic «сегодня/завтра».
  if (
    /(?:^|[^\p{L}\p{N}])(?:today|сегодня|сейчас|immediately|немедленн\p{L}*|asap|urgent|as soon as)(?=[^\p{L}\p{N}]|$)/iu.test(
      t,
    )
  ) {
    return 0;
  }
  if (
    /(?:^|[^\p{L}\p{N}])(?:day\s+after\s+tomorrow|послезавтра)(?=[^\p{L}\p{N}]|$)/iu.test(t)
  ) {
    return 2;
  }
  if (/(?:^|[^\p{L}\p{N}])(?:tomorrow|завтр\p{L}*)(?=[^\p{L}\p{N}]|$)/iu.test(t)) return 1;
  if (
    /(?:^|[^\p{L}\p{N}])(?:next\s+week|следующ\p{L}*\s+недел\p{L}*)(?=[^\p{L}\p{N}]|$)/iu.test(t)
  ) {
    return 7;
  }
  if (
    /(?:^|[^\p{L}\p{N}])(?:this\s+weekend|на\s+выходн\p{L}*|в\s+выходн\p{L}*)(?=[^\p{L}\p{N}]|$)/iu.test(
      t,
    )
  ) {
    const now = new Date();
    const day = now.getDay();
    const toSat = (6 - day + 7) % 7 || 7;
    return toSat;
  }
  if (
    /(?:^|[^\p{L}\p{N}])(?:end\s+of\s+(?:the\s+)?month|конец\s+месяца|к\s+концу\s+месяца)(?=[^\p{L}\p{N}]|$)/iu.test(
      t,
    )
  ) {
    const now = new Date();
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.max(0, Math.round((end.getTime() - today.getTime()) / 86400000));
  }
  const endOfNamedMonth = t.match(
    new RegExp(
      `(?:^|[^\\p{L}\\p{N}])(?:by\\s+)?(?:the\\s+)?(?:end\\s+of|к\\s+концу|до\\s+конца)\\s+(?:(${MONTH_EN_RE})\\b|(${MONTH_RU_RE})[а-яё]*)(?=[^\\p{L}\\p{N}]|$)`,
      'iu',
    ),
  );
  if (endOfNamedMonth) {
    const idx = monthIndexFromName(endOfNamedMonth[1] || endOfNamedMonth[2]);
    if (idx >= 0) {
      const now = new Date();
      let year = now.getFullYear();
      let end = new Date(year, idx + 1, 0);
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      if (end.getTime() < today.getTime()) {
        year += 1;
        end = new Date(year, idx + 1, 0);
      }
      return daysUntilDate(end.getDate(), idx, year);
    }
  }
  if (
    /(?:^|[^\p{L}\p{N}])(?:beginning\s+of\s+next\s+month|start\s+of\s+next\s+month|начало\s+следующ\p{L}*\s+месяц\p{L}*)(?=[^\p{L}\p{N}]|$)/iu.test(
      t,
    )
  ) {
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.max(0, Math.round((next.getTime() - today.getTime()) / 86400000));
  }
  if (
    /(?:^|[^\p{L}\p{N}])(?:in\s+a\s+couple\s+of\s+days|a\s+couple\s+of\s+days|через\s+пару\s+дн\p{L}*)(?=[^\p{L}\p{N}]|$)/iu.test(
      t,
    )
  ) {
    return 2;
  }
  if (
    /(?:^|[^\p{L}\p{N}])(?:in\s+a\s+few\s+days|a\s+few\s+days|через\s+несколько\s+дн\p{L}*)(?=[^\p{L}\p{N}]|$)/iu.test(
      t,
    )
  ) {
    return 3;
  }

  // Bare "N days/weeks" is often stay length ("30 days rent") — only treat as
  // move-in offset when not clearly a rental duration.
  const daysMatch = t.match(
    /(\d+)\s*(?:day|days|дн(?:я|ей|ень)?|сутки|суток)(?=[^\p{L}\p{N}]|$)(?!\s*(?:rent|stay|lease|rental|аренд|прожив|найм))/iu,
  );
  if (
    daysMatch
    && !/(?:^|[^\p{L}\p{N}])(?:for|на)(?=[^\p{L}\p{N}]|$)\s*\d+\s*(?:day|days|дн)/iu.test(t)
  ) {
    return Number.parseInt(daysMatch[1], 10);
  }

  const weeksMatch = t.match(
    /(\d+)\s*(?:week|weeks|недел\p{L}*)(?=[^\p{L}\p{N}]|$)(?!\s*(?:rent|stay|lease|rental|аренд|прожив))/iu,
  );
  if (
    weeksMatch
    && !/(?:^|[^\p{L}\p{N}])(?:for|на)(?=[^\p{L}\p{N}]|$)\s*\d+\s*(?:week|weeks|недел)/iu.test(t)
  ) {
    return Number.parseInt(weeksMatch[1], 10) * 7;
  }

  const monthsMatch = t.match(
    /(\d+)\s*(?:month|months|мес(?:яц|яца|яцев)?)\s*(?:до\s*заезд|before\s*check|до\s*переезд)?/i,
  );
  if (monthsMatch && /заезд|check[\s-]?in|переезд|заселен/i.test(t)) {
    return Number.parseInt(monthsMatch[1], 10) * 30;
  }

  const throughMatch = t.match(
    /через\s+(\d+(?:[.,]\d+)?)\s*(?:день|дня|дней|недел|неделю|недели|месяц)/i,
  );
  if (throughMatch) {
    const n = Number.parseFloat(throughMatch[1].replace(',', '.'));
    if (/недел/i.test(throughMatch[0])) return Math.round(n * 7);
    if (/месяц/i.test(throughMatch[0])) return Math.round(n * 30);
    return Math.round(n);
  }

  // "in about 1.5 months" / "in 2 months" — timing, not stay length.
  const inMatch = t.match(
    /\bin\s+(?:about|approximately|approx\.?|roughly|~|примерно|около)?\s*(\d+(?:[.,]\d+)?)\s*(days?|weeks?|months?)\b/i,
  );
  if (inMatch) {
    const n = Number.parseFloat(inMatch[1].replace(',', '.'));
    const unit = inMatch[2].toLowerCase();
    if (unit.startsWith('week')) return Math.round(n * 7);
    if (unit.startsWith('month')) return Math.round(n * 30);
    return Math.round(n);
  }

  const aboutMonths = t.match(
    /(?:about|approximately|approx\.?|roughly|~|примерно|около)\s+(\d+(?:[.,]\d+)?)\s*(?:months?|мес(?:яц|яца|яцев)?)\b/i,
  );
  if (aboutMonths) {
    return Math.round(Number.parseFloat(aboutMonths[1].replace(',', '.')) * 30);
  }

  const rangeDayMonth = t.match(
    new RegExp(
      `(?:с|from)?\\s*(\\d{1,2})\\s*[-–—]\\s*(\\d{1,2})\\s*(?:(${MONTH_RU_RE})[а-яё]*|(${MONTH_EN_RE})\\b)`,
      'i',
    ),
  );
  if (rangeDayMonth) {
    const idx = monthIndexFromName(rangeDayMonth[3] || rangeDayMonth[4]);
    if (idx >= 0) return daysUntilDate(Number.parseInt(rangeDayMonth[1], 10), idx);
  }

  /** @type {Array<{ re: RegExp, dayIdx: number, monIdx: number|number[] }>} */
  const singleDayMonthPatterns = [
    {
      re: new RegExp(
        `(?:с|from|заезд|check[\\s-]?in|переезд)\\s*(?:с|from)?\\s*(\\d{1,2})\\s*(?:(${MONTH_RU_RE})[а-яё]*|(${MONTH_EN_RE})\\b)`,
        'i',
      ),
      dayIdx: 1,
      monIdx: [2, 3],
    },
    // bare: 15 декабря / 15 December (no \\b before Cyrillic)
    {
      re: new RegExp(
        `(?:^|[^0-9A-Za-zА-Яа-яЁё])(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:(${MONTH_RU_RE})[а-яё]*|(${MONTH_EN_RE})\\b)`,
        'i',
      ),
      dayIdx: 1,
      monIdx: [2, 3],
    },
    // month-first: January 1st / January 1 / декабрь 22
    {
      re: new RegExp(
        `(?:(${MONTH_EN_RE})\\b|(${MONTH_RU_RE})[а-яё]*)\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`,
        'i',
      ),
      dayIdx: 3,
      monIdx: [1, 2],
    },
    // dashed EN month: 22-Dec / From 22-Dec
    {
      re: new RegExp(`(\\d{1,2})[-/ ]?(${MONTH_EN_RE})\\b`, 'i'),
      dayIdx: 1,
      monIdx: 2,
    },
    // glued EN month+day: Jan1 / Dec22 / january1st
    {
      re: new RegExp(`\\b(${MONTH_EN_RE})(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'i'),
      dayIdx: 2,
      monIdx: 1,
    },
    // "1st of January" / "15 of December"
    {
      re: new RegExp(
        `(\\d{1,2})(?:st|nd|rd|th)?\\s+of\\s+(?:(${MONTH_EN_RE})\\b|(${MONTH_RU_RE})[а-яё]*)`,
        'i',
      ),
      dayIdx: 1,
      monIdx: [2, 3],
    },
  ];
  /** @type {{ index: number, day: number, month: number }|null} */
  let earliestDayMonth = null;
  for (const { re, dayIdx, monIdx } of singleDayMonthPatterns) {
    const m = t.match(re);
    if (!m || m.index == null) continue;
    const day = Number.parseInt(m[dayIdx], 10);
    const monRaw = Array.isArray(monIdx) ? m[monIdx[0]] || m[monIdx[1]] : m[monIdx];
    const idx = monthIndexFromName(monRaw);
    if (idx < 0 || day < 1 || day > 31) continue;
    if (!earliestDayMonth || m.index < earliestDayMonth.index) {
      earliestDayMonth = { index: m.index, day, month: idx };
    }
  }
  if (earliestDayMonth) return daysUntilDate(earliestDayMonth.day, earliestDayMonth.month);

  // Mid-month: mid-December / середина декабря → 15th
  const midMonth = t.match(
    new RegExp(
      `(?:mid[-\\s]?|middle\\s+of\\s+|середин[аеы]\\s+)(?:(${MONTH_EN_RE})\\b|(${MONTH_RU_RE})[а-яё]*)`,
      'i',
    ),
  );
  if (midMonth) {
    const idx = monthIndexFromName(midMonth[1] || midMonth[2]);
    if (idx >= 0) return daysUntilDate(10, idx);
  }
  const lateMonth = t.match(
    new RegExp(
      `(?:late[-\\s]?|поздн\\p{L}*\\s+)(?:(${MONTH_EN_RE})\\b|(${MONTH_RU_RE})[а-яё]*)`,
      'iu',
    ),
  );
  if (lateMonth) {
    const idx = monthIndexFromName(lateMonth[1] || lateMonth[2]);
    if (idx >= 0) return daysUntilDate(20, idx);
  }

  const dateWithYear = t.match(/(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})\b/);
  if (dateWithYear) {
    let year = Number.parseInt(dateWithYear[3], 10);
    if (year < 100) year += 2000;
    return daysUntilDate(
      Number.parseInt(dateWithYear[1], 10),
      Number.parseInt(dateWithYear[2], 10) - 1,
      year,
    );
  }

  // Two-part numeric dates with / or - (unpadded ok).
  // Skip period ranges like "2-3 month" / "1-2 weeks".
  const dateNoYear = t.match(
    /(\d{1,2})[/-](\d{1,2})(?![./-\d])(?!\s*(?:months?|мес|weeks?|days?|дн|years?|год))/i,
  );
  if (dateNoYear) {
    const day = Number.parseInt(dateNoYear[1], 10);
    const month = Number.parseInt(dateNoYear[2], 10) - 1;
    if (day >= 1 && day <= 31 && month >= 0 && month <= 11) {
      return daysUntilDate(day, month);
    }
  }

  // Dotted DD.MM without year: require zero-padded month (06.01, 15.12)
  // so unit SKUs like 7.1 / 107.1 / 469.1 stay untouched.
  const dottedDayMonth = t.match(/(\d{1,2})\.(\d{2})(?!\d)/);
  if (dottedDayMonth) {
    const day = Number.parseInt(dottedDayMonth[1], 10);
    const month = Number.parseInt(dottedDayMonth[2], 10) - 1;
    if (day >= 1 && day <= 31 && month >= 0 && month <= 11) {
      return daysUntilDate(day, month);
    }
  }

  // Month-only: "in January" / "в январе" → 1st of that month.
  // Avoid \\b before Cyrillic — JS \\b is ASCII-only without the /u flag.
  const monthOnly = t.match(
    new RegExp(
      `(?:\\bin\\s+|\\bduring\\s+|(?:^|[^\\p{L}\\p{N}_])в\\s+)(?:(${MONTH_RU_RE})[а-яё]*|(${MONTH_EN_RE})\\b)`,
      'iu',
    ),
  );
  if (monthOnly) {
    const idx = monthIndexFromName(monthOnly[1] || monthOnly[2]);
    if (idx >= 0) return daysUntilDate(1, idx);
  }

  const earlyEn = t.match(
    new RegExp(`\\bearly\\s+(?:of\\s+)?(${MONTH_EN_RE})\\b`, 'i'),
  );
  if (earlyEn) {
    const idx = monthIndexFromName(earlyEn[1]);
    if (idx >= 0) return daysUntilDate(1, idx);
  }
  const beginningEn = t.match(
    new RegExp(
      `(?:beginning|start)\\s+(?:of\\s+)?(${MONTH_EN_RE})\\b`,
      'i',
    ),
  );
  if (beginningEn) {
    const idx = monthIndexFromName(beginningEn[1]);
    if (idx >= 0) return daysUntilDate(1, idx);
  }
  const beginningRu = t.match(
    new RegExp(`(?:начал[оеа]|в начале)\\s+(${MONTH_RU_RE})[а-яё]*`, 'iu'),
  );
  if (beginningRu) {
    const idx = monthIndexFromName(beginningRu[1]);
    if (idx >= 0) return daysUntilDate(1, idx);
  }

  if (/\b(friday|пятниц)/i.test(t)) {
    const now = new Date();
    const day = now.getDay();
    const delta = (5 - day + 7) % 7 || 7;
    return delta;
  }

  return undefined;
}

/**
 * Whole months between two calendar dates (end after start; year-roll if needed).
 *
 * @param {Date|null} start
 * @param {Date|null} end
 * @returns {number|undefined}
 */
function monthsBetweenStay(start, end) {
  if (!start || !end || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return undefined;
  }
  let e = end;
  if (e.getTime() <= start.getTime()) {
    e = new Date(e.getFullYear() + 1, e.getMonth(), e.getDate());
  }
  const days = Math.round((e.getTime() - start.getTime()) / 86400000);
  if (days < 1) return undefined;
  if (days < 30) return Math.round((days / 30.437) * 100) / 100;
  const months = Math.max(1, Math.round(days / 30.437));
  return months > 24 ? undefined : months;
}

/**
 * Stay window from→to (mid Feb–mid June, Feb to June, 15 Feb–15 Jun).
 * Explicit «N months» wins for period; start feeds move-in when no other date.
 *
 * @param {string} text
 * @returns {{ period: number, startDay: number, startMonth: number }|undefined}
 */
export function extractStayWindow(text) {
  const t = String(text || '');
  if (!t.trim()) return undefined;
  const mid = '(?:mid[-\\s]?|middle\\s+of\\s+|середин[аеы]\\s+)';
  const mon = `(?:(${MONTH_EN_RE})\\b|(${MONTH_RU_RE})[а-яё]*)`;
  const sep = '(?:\\s*[-–—]\\s*|\\s+(?:to|till|until|through|по|до)\\s+)';

  const day = '(\\d{1,2})(?:st|nd|rd|th)?';
  const of = '(?:\\s+of)?';
  const dayWindows = [
    {
      re: new RegExp(`${day}${of}\\s+${mon}${sep}${day}${of}\\s+${mon}`, 'iu'),
      startDay: 1,
      startMon: [2, 3],
      endDay: 4,
      endMon: [5, 6],
    },
    {
      re: new RegExp(`${day}${of}\\s+${mon}${sep}${mon}\\s+${day}`, 'iu'),
      startDay: 1,
      startMon: [2, 3],
      endDay: 6,
      endMon: [4, 5],
    },
    {
      re: new RegExp(`${mon}\\s+${day}${sep}${mon}\\s+${day}`, 'iu'),
      startDay: 3,
      startMon: [1, 2],
      endDay: 6,
      endMon: [4, 5],
    },
    {
      re: new RegExp(`${mon}\\s+${day}${sep}${day}${of}\\s+${mon}`, 'iu'),
      startDay: 3,
      startMon: [1, 2],
      endDay: 4,
      endMon: [5, 6],
    },
  ];
  for (const win of dayWindows) {
    const hit = t.match(win.re);
    if (!hit) continue;
    const startMon = monthIndexFromName(hit[win.startMon[0]] || hit[win.startMon[1]]);
    const endMon = monthIndexFromName(hit[win.endMon[0]] || hit[win.endMon[1]]);
    const startDay = Number.parseInt(hit[win.startDay], 10);
    const endDay = Number.parseInt(hit[win.endDay], 10);
    if (startMon < 0 || endMon < 0 || startDay < 1 || endDay < 1) continue;
    const months = monthsBetweenStay(
      calendarDate(startDay, startMon),
      calendarDate(endDay, endMon),
    );
    if (months != null) return { period: months, startDay, startMonth: startMon };
    return undefined;
  }

  let m = t.match(
    new RegExp(
      `(?:(?:from|с)\\s+)?(${mid})?${mon}${sep}(${mid})?${mon}`,
      'iu',
    ),
  );
  if (m) {
    const startMon = monthIndexFromName(m[2] || m[3]);
    const endMon = monthIndexFromName(m[5] || m[6]);
    if (startMon >= 0 && endMon >= 0 && startMon !== endMon) {
      const startDay = m[1] ? 15 : 1;
      const endDay = m[4] ? 15 : 1;
      const months = monthsBetweenStay(
        calendarDate(startDay, startMon),
        calendarDate(endDay, endMon),
      );
      if (months != null) return { period: months, startDay, startMonth: startMon };
    }
  }

  m = t.match(
    /(?:from|с)\s*(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?\s*(?:to|till|until|по|до|-|–|—)\s*(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?/i,
  );
  if (m) {
    let y1 = m[3] != null ? Number.parseInt(m[3], 10) : undefined;
    let y2 = m[6] != null ? Number.parseInt(m[6], 10) : undefined;
    if (y1 != null && y1 < 100) y1 += 2000;
    if (y2 != null && y2 < 100) y2 += 2000;
    const startDay = Number.parseInt(m[1], 10);
    const startMonth = Number.parseInt(m[2], 10) - 1;
    const months = monthsBetweenStay(
      calendarDate(startDay, startMonth, y1),
      calendarDate(Number.parseInt(m[4], 10), Number.parseInt(m[5], 10) - 1, y2),
    );
    if (months != null) return { period: months, startDay, startMonth };
  }

  return undefined;
}

/**
 * Stay length from a saved move-in to a named checkout month.
 *
 * @param {string} text
 * @param {string|null|undefined} previousDate
 * @returns {number|undefined}
 */
export function extractStayUntilPeriod(text, previousDate) {
  const raw = String(text || '');
  const start = parseIsoDate(previousDate);
  if (!start || !raw.trim()) return undefined;
  if (
    !/\b(?:until|till|through)\b/i.test(raw)
    && !/(?:^|[^\p{L}\p{N}])(?:до|выезд)/iu.test(raw)
  ) {
    return undefined;
  }
  const monthRe = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|январ[ьяе]|феврал[ьяе]|март[ае]?|апрел[ьяе]|ма[йяе]|июн[ьяе]|июл[ьяе]|август[ае]?|сентябр[ьяе]|октябр[ьяе]|ноябр[ьяе]|декабр[ьяе])';
  const hit = raw.match(new RegExp(
    `(?:until|till|through|до)\\s+(?:around\\s+|about\\s+)?(?:(early|mid|middle|late|начал\\p{L}*|середин\\p{L}*|конц\\p{L}*|конец)\\s+(?:of\\s+)?)?${monthRe}(?:\\s+(20\\d{2}))?`,
    'iu',
  ));
  if (!hit) return undefined;
  const part = String(hit[1] || '').toLowerCase();
  const monthName = String(hit[2] || '').toLowerCase();
  const monthMap = [
    ['jan', 0], ['feb', 1], ['mar', 2], ['apr', 3], ['may', 4], ['jun', 5],
    ['jul', 6], ['aug', 7], ['sep', 8], ['oct', 9], ['nov', 10], ['dec', 11],
    ['январ', 0], ['феврал', 1], ['март', 2], ['апрел', 3], ['ма', 4], ['июн', 5],
    ['июл', 6], ['август', 7], ['сентябр', 8], ['октябр', 9], ['ноябр', 10], ['декабр', 11],
  ];
  let monthIndex = -1;
  for (const [prefix, index] of monthMap) {
    if (monthName.startsWith(prefix)) {
      monthIndex = index;
      break;
    }
  }
  if (monthIndex < 0) return undefined;
  let day = 1;
  if (part === 'mid' || part === 'middle' || part.startsWith('середин')) day = 10;
  else if (part === 'late' || part.startsWith('конц') || part.startsWith('конец')) day = 20;
  const explicitYear = hit[3] ? Number(hit[3]) : null;
  let year = explicitYear || start.getFullYear();
  let end = new Date(year, monthIndex, Math.min(day, new Date(year, monthIndex + 1, 0).getDate()));
  if (!explicitYear && end.getTime() <= start.getTime()) {
    year += 1;
    end = new Date(year, monthIndex, Math.min(day, new Date(year, monthIndex + 1, 0).getDate()));
  }
  return monthsBetweenStay(start, end);
}

/**
 * @param {string} text
 * @returns {number|undefined}
 */
export function extractPeriodFromDateRange(text) {
  return extractStayWindow(text)?.period;
}

/**
 * @param {string} text
 * @returns {string|null}
 */
export function statedBudgetCurrency(text) {
  const t = String(text || '');
  if (/\bhkd\b|hk\$/i.test(t)) return 'HKD';
  if (/\baed\b|дирхам|дерхам|дирхем/i.test(t)) return 'AED';
  if (/\busd\b|us\$|\b(?:us\s*)?dollars?\b|доллар/i.test(t)) return 'USD';
  return null;
}

/**
 * @param {number} amount
 * @param {string} currency
 * @returns {number|null}
 */
function amountToUsd(amount, currency) {
  const code = String(currency || '').toUpperCase();
  if (code === 'USD') return amount;
  const rate = Number(olBotConfig.fxUsd?.[code]);
  if (!Number.isFinite(rate) || rate <= 0) return null;
  return amount / rate;
}

/**
 * @param {number} amountUsd
 * @param {string} currency
 * @returns {number|null}
 */
function amountFromUsd(amountUsd, currency) {
  const code = String(currency || '').toUpperCase();
  if (code === 'USD') return amountUsd;
  const rate = Number(olBotConfig.fxUsd?.[code]);
  if (!Number.isFinite(rate) || rate <= 0) return null;
  return amountUsd * rate;
}

/**
 * Convert a client-stated budget into the bot catalog currency.
 *
 * @param {number|null|undefined} amount
 * @param {string|null|undefined} statedCurrency
 * @param {string|null|undefined} portalCurrency
 * @returns {number|null}
 */
export function convertStatedBudget(amount, statedCurrency, portalCurrency) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n >= UNLIMITED_BUDGET) return Math.round(n);
  const from = String(statedCurrency || '').toUpperCase();
  const to = String(portalCurrency || '').toUpperCase();
  if (!from || !to || from === to) return Math.round(n);
  const usd = amountToUsd(n, from);
  if (usd == null) {
    throw new Error(`No FX rate for ${from}`);
  }
  const converted = amountFromUsd(usd, to);
  if (converted == null) {
    throw new Error(`No FX rate for ${to}`);
  }
  return Math.round(converted);
}

/**
 * Client said the area does not matter or asked to change it.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function clientAreaFlexible(text) {
  return /б[еэ]?з\s*разниц|без\s*разницы|любой\s*район|район\s*не\s*важен|смен\p{L}*\s+район|друг(ой|ие)\s+район|area\s*(doesn'?t|does\s*not)\s*matter|any\s*area|no\s*area\s*preference|change\s+(the\s+)?area|another\s+area|other\s+area|different\s+area/iu.test(
    String(text || ''),
  );
}

/**
 * @param {string} text
 * @param {number|null|undefined} [botId] handbook scope
 * @param {number|null|undefined} [portalId] catalog scope
 * @returns {SearchApartmentsArgs}
 */
export function extractSearchArgs(text, botId = null, portalId = null) {
  const t = String(text || '');
  const argsBotId = botId;
  const argsPortalId = portalId;

  /** @type {number[]} */
  const types = [];
  if (/\bensuite(?:\s+room)?\b|ensuit|ансьют|ансуит/i.test(t)) types.push(11);
  if (/\bsingle(?:\s+room)?\b|сингл/i.test(t)) types.push(10);
  if (/\bstudio\b|студи/i.test(t)) types.push(0);
  if (/\b3\s*-?\s*br\b|\b3\s*bedrooms?\b|3[- ]?комнат|трёхкомнат|трехкомнат/i.test(t)) types.push(3);
  if (/\b2\s*-?\s*br\b|\b2\s*bedrooms?\b|2[- ]?комнат|двухкомнат/i.test(t)) types.push(2);
  if (/\b1\s*-?\s*br\b|\b1\s*bedrooms?\b|1[- ]?комнат|однокомнат/i.test(t)) types.push(1);

  let price;
  if (
    /бюджет\s*не\s*(ограничен|важен|имеет\s*значения)|не\s*ограничен\s*бюджет|unlimited\s*budget|no\s*budget\s*limit|budget\s*(doesn'?t|does\s*not)\s*matter|any\s*budget/i.test(
      t,
    )
  ) {
    price = UNLIMITED_BUDGET;
  } else {
    const kMatch = t.match(/(\d+(?:[.,]\d+)?)\s*k\b/i);
    if (kMatch) {
      const n = Number.parseFloat(kMatch[1].replace(',', '.')) * 1000;
      if (Number.isFinite(n) && n >= 1000) price = Math.round(n);
    }
    if (price == null) {
      const rangeMatch = t.match(
        /(\d{1,2})\s*[-–—]\s*(\d{1,2})\s*([0-9]{3})\b|(\d{3,5})\s*[-–—]\s*(\d{3,5})\b/,
      );
      if (rangeMatch) {
        let hi;
        if (rangeMatch[1] && rangeMatch[3]) {
          hi = Number.parseInt(`${rangeMatch[2]}${rangeMatch[3]}`, 10);
        } else {
          hi = Number.parseInt(rangeMatch[5], 10);
        }
        if (Number.isFinite(hi) && hi >= 1000) price = hi;
      }
    }
    if (price == null) {
      const moneyRe =
        /(?:(?:hkd|aed|usd|hk\$|us\$|\$)\s*)?(\d{1,3}(?:[\s,]?\d{3})+|\d{4,6}|\d+)\s*(?:hkd|aed|usd|hk\$|us\$|\$|дирхам|дерхам|дирхем|доллар|dollar|бюджет|budget|max|under|до)?/gi;
      let m;
      while ((m = moneyRe.exec(t)) != null) {
        const n = Number.parseInt(m[1].replace(/[\s,]/g, ''), 10);
        if (!Number.isFinite(n) || n < 1000) continue;
        const marked =
          /hkd|aed|usd|hk\$|us\$|\$|дирхам|дерхам|дирхем|доллар|dollar|бюджет|budget|max|under|до/i.test(m[0]);
        if (!marked && n >= 2000 && n <= 2100) continue;
        if (marked || n >= 1000) {
          price = n;
          if (marked) break;
        }
      }
    }
  }

  const priceCurrency = price != null && price < UNLIMITED_BUDGET
    ? statedBudgetCurrency(t)
    : null;

  let period;
  const fracPeriod = t.match(/(?<![\d.])(\d+[.,]\d+)\s*(?:month|months|мес|месяц)/i);
  if (
    fracPeriod
    && !/\bin\s+(?:about|approximately|approx\.?|roughly|~|примерно|около)?\s*\d+[.,]\d+\s*months?\b/i.test(t)
  ) {
    period = Number.parseFloat(fracPeriod[1].replace(',', '.'));
  }
  const periodMatch = t.match(/(?<![\d.,])(\d+)\s*(?:month|months|мес|месяц)/i);
  if (period == null && periodMatch) period = Number.parseInt(periodMatch[1], 10);
  else if (period == null && /на\s*месяц|for\s*a?\s*month|1\s*month|one\s*month|a\s*month/i.test(t)) period = 1;
  else if (period == null && /(?:two|2)\s*months?|(?:three|3)\s*months?/i.test(t)) {
    period = /\bthree\b|\b3\b/i.test(t) ? 3 : 2;
  } else if (
    period == null
    && /(?:for\s+)?(?:a\s+|one\s+|1\s+)?year\b|на\s+год|год\s+аренд|\b12\s*months?\b|ejari/i.test(t)
    && !/\b(?:this|next|last)\s+year\b/i.test(t)
  ) {
    period = 12;
  }

  const stayWindow = extractStayWindow(t);
  if (period == null && stayWindow) period = stayWindow.period;

  let guests;
  let family = false;
  let hasChild = false;
  const adultsChild = t.match(
    /(\d+)\s*adults?\s*(?:\+|and|&)?\s*(\d+)\s*(?:children|child|kids?)/i,
  );
  const adultsPlusChild = t.match(
    /(\d+)\s*adults?\s*[+]?\s*(?:and\s+)?(?:a\s+)?(?:child|kid)\b/i,
  );
  if (adultsChild) {
    guests = Number.parseInt(adultsChild[1], 10) + Number.parseInt(adultsChild[2], 10);
    family = true;
    hasChild = true;
  } else if (adultsPlusChild) {
    guests = Number.parseInt(adultsPlusChild[1], 10) + 1;
    family = true;
    hasChild = true;
  } else if (/\b(?:child|children|kids?|семья|с\s+реб[её]н|с\s+детьми)\b/i.test(t)) {
    hasChild = true;
    family = true;
    const adultsOnly = t.match(/(\d+)\s*adults?/i);
    if (adultsOnly) guests = Number.parseInt(adultsOnly[1], 10) + 1;
  } else if (/на\s*двоих|2\s*(человек|чел|people|persons|guests|adults?)|двое|couple|for\s*two/i.test(t)) {
    guests = 2;
  } else {
    const guestsMatch = t.match(/(\d+)\s*(человек|чел|people|persons|guests|adults?)/i);
    if (guestsMatch) guests = Number.parseInt(guestsMatch[1], 10);
  }

  const areaFlexible = clientAreaFlexible(t);

  let daysToCheckin = extractDaysToCheckin(t);
  if (daysToCheckin == null && stayWindow) {
    daysToCheckin = daysUntilDate(stayWindow.startDay, stayWindow.startMonth);
  }
  const area = matchAreasInText(t, argsBotId, argsPortalId);

  return {
    area,
    ...(price != null ? { price } : {}),
    ...(priceCurrency ? { priceCurrency } : {}),
    ...(types.length ? { types } : {}),
    ...(period != null ? { period } : {}),
    ...(daysToCheckin != null ? { days_to_checkin: daysToCheckin } : {}),
    ...(guests != null ? { guests } : {}),
    ...(family ? { family: true } : {}),
    ...(hasChild ? { hasChild: true } : {}),
    ...(areaFlexible ? { areaFlexible: true } : {}),
    exclude_ids: [],
  };
}

/**
 * @param {string|null|undefined} label
 * @param {number} fallback
 * @returns {{ period: number, periodMax: number }}
 */
function parsePeriodBounds(label, fallback) {
  const s = String(label || '').trim();
  const range = s.match(/(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)/);
  if (range) {
    return { period: Number(range[1]), periodMax: Number(range[2]) };
  }
  const upTo = s.match(/^[-–—]\s*(\d+(?:\.\d+)?)/);
  if (upTo) {
    return { period: 1, periodMax: Number(upTo[1]) };
  }
  const n = Number.parseFloat(s);
  if (Number.isFinite(n) && n > 0) return { period: n, periodMax: n };
  return { period: fallback, periodMax: fallback };
}

/**
 * @param {object} item
 * @returns {Array<{period:number, periodMax:number, price:number}>}
 */
export function convertPriceVariants(item) {
  const fallback = item.priceUnit === 'year' ? 12 : 1;
  const raw = item.priceVariants || [];
  const variants = raw
    .map((v) => {
      const bounds = parsePeriodBounds(v.period, fallback);
      return {
        period: bounds.period,
        periodMax: bounds.periodMax,
        price: Number.parseFloat(String(v.price || '').replace(/\s+/g, '')),
      };
    })
    .filter((v) => Number.isFinite(v.price))
    .sort((a, b) => a.period - b.period);
  if (!variants.length && Number.isFinite(item.price)) {
    variants.push({
      period: fallback,
      periodMax: fallback,
      price: item.price,
    });
  }
  return variants;
}

/**
 * Stay months to try for ladder/search. Whole months → itself; 3.5 → [3, 4].
 *
 * @param {number|null|undefined} period
 * @returns {number[]}
 */
export function periodCandidates(period) {
  const p = Number(period);
  if (!Number.isFinite(p) || p <= 0) return [];
  if (p < 1) return [p];
  const rounded = Math.round(p);
  if (Math.abs(p - rounded) < 1e-9) return [rounded];
  const lo = Math.max(1, Math.floor(p));
  const hi = Math.ceil(p);
  return lo === hi ? [lo] : [lo, hi];
}

/**
 * Whether stay length is covered by a ladder band (exact or nearest whole months).
 *
 * @param {Array<{period:number, periodMax?:number, price?:number}>} priceVariants
 * @param {number|null|undefined} period
 * @returns {boolean}
 */
export function periodCoveredByLadder(priceVariants, period) {
  const cands = periodCandidates(period);
  if (!cands.length) return false;
  for (const stay of cands) {
    for (const pv of priceVariants || []) {
      const min = Number(pv.period);
      const max = pv.periodMax != null ? Number(pv.periodMax) : min;
      if (!Number.isFinite(min)) continue;
      if (stay >= min && stay <= (Number.isFinite(max) ? max : min)) return true;
    }
  }
  return false;
}

/**
 * Pick ladder price for a stay length (months). Without period — cheapest rung.
 * Fractional stay (e.g. 3.5) tries nearest whole months (3 then 4).
 *
 * @param {Array<{period:number, periodMax?:number, price:number}>} priceVariants
 * @param {number|null|undefined} period
 * @returns {number|null}
 */
export function getPriceToCheck(priceVariants, period) {
  if (!priceVariants.length) return null;
  if (period) {
    for (const stay of periodCandidates(period)) {
      const ranged = priceVariants.find((pv) => {
        const min = pv.period;
        const max = pv.periodMax != null ? pv.periodMax : pv.period;
        return stay >= min && stay <= max;
      });
      if (ranged) return ranged.price;
    }
    return null;
  }
  return Math.min(...priceVariants.map((item) => item.price));
}

/**
 * Budget price for catalog search. Known stay → that band; unknown stay → headline monthly price.
 *
 * @param {object} item
 * @param {number|null|undefined} period
 * @returns {number|null}
 */
export function budgetPriceForSearch(item, period) {
  const variants = convertPriceVariants(item);
  if (period) return getPriceToCheck(variants, period);
  const headline = Number(item?.price);
  if (Number.isFinite(headline) && headline > 0) return headline;
  return getPriceToCheck(variants, 1);
}

/**
 * Two or more guests keep only units at or above the HK couple floor.
 *
 * @param {object} item
 * @param {SearchApartmentsArgs} args
 * @returns {boolean}
 */
function catalogFitsOccupancyPrice(item, args) {
  const floor = occupancySearchMinPrice(args?.guests, args?.occupancyCurrency);
  if (!(floor > 0)) return true;
  const price = budgetPriceForSearch(item, args?.period);
  return Number.isFinite(price) && price >= floor;
}

/**
 * Client asked for the next catalog options after a previous offer or empty search.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function wantsMoreCatalogOptions(text) {
  const t = String(text || '');
  return (
    /\b(any other|more options?|other options?|more listings?|another option|next options?)\b/i.test(t)
    || /ещ[её]\s+вариант|друг(ие|ой)\s+вариант|больше\s+вариант/i.test(t)
  );
}

/**
 * Client asked to see all matching listings.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function wantsAllCatalogOptions(text) {
  return /(?<![\p{L}\p{N}_])(?:all|вс[её]|全部)(?![\p{L}\p{N}_])/iu.test(String(text || ''));
}

/**
 * Offer cap: 3 by default, 5 if the client asked for all listings.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {number}
 */
export function catalogSearchLimit(state) {
  return state?.extras?.clientAskedAllOptions ? MAX_RESULT_SIZE_ALL : MAX_RESULT_SIZE;
}

/**
 * Other apartment types in budget when the requested apartment type has no exact match.
 * Room types stay out of an apartment-only search.
 *
 * @param {SearchApartmentsArgs} args
 * @returns {string[]}
 */
function inBudgetFallbackTypeLabels(args) {
  const codes = (args.types || []).map(Number).filter((n) => Number.isFinite(n));
  if (!codes.length) return [];
  const apt = codes.filter((code) => APARTMENT_TYPE_CODES.includes(code));
  const share = codes.filter((code) => SHARING_TYPE_CODES.includes(code));
  /** @type {string[]} */
  const labels = [];
  if (apt.length) {
    for (const code of APARTMENT_TYPE_CODES) {
      if (!apt.includes(code)) labels.push(typeToLabel(code));
    }
  } else if (share.length) {
    if (!share.includes(10)) labels.push(typeToLabel(10));
    if (!share.includes(11)) labels.push(typeToLabel(11));
    labels.push(...APARTMENT_TYPE_CODES.map((code) => typeToLabel(code)));
  }
  return labels.filter(Boolean);
}

/**
 * @param {SearchApartmentsArgs} args
 * @returns {number}
 */
function searchResultLimit(args) {
  const requested = Number(args?.maxResults);
  if (Number.isFinite(requested) && requested > 0) {
    return Math.min(MAX_RESULT_SIZE_ALL, Math.max(1, requested));
  }
  return MAX_RESULT_SIZE;
}

/**
 * Apartment type codes that have at least one offer listing.
 *
 * @param {object[]} sourceApartments
 * @returns {Set<number>}
 */
function presentApartmentTypeCodes(sourceApartments) {
  const present = new Set();
  for (const item of sourceApartments || []) {
    if (isTestListing(item)) continue;
    const label = String(item.type || '').toLowerCase();
    for (const code of APARTMENT_TYPE_CODES) {
      if (typeToLabel(code).toLowerCase() === label) present.add(code);
    }
  }
  return present;
}

/**
 * Apartment types that exist in the catalog. A requested type with no catalog units is skipped.
 *
 * @param {number[]|null|undefined} types
 * @param {object[]} sourceApartments
 * @returns {number[]}
 */
export function skipMissingCatalogApartmentTypes(types, sourceApartments) {
  const codes = (Array.isArray(types) ? types : []).map(Number).filter((n) => Number.isFinite(n));
  if (!codes.length) return codes;
  const apt = codes.filter((code) => APARTMENT_TYPE_CODES.includes(code));
  const share = codes.filter((code) => SHARING_TYPE_CODES.includes(code));
  if (!apt.length) return codes;
  const present = presentApartmentTypeCodes(sourceApartments);
  const kept = apt.filter((code) => present.has(code));
  if (kept.length) return [...kept, ...share];
  return [...APARTMENT_TYPE_CODES.filter((code) => present.has(code)), ...share];
}

/**
 * @param {SearchApartmentsArgs} args
 * @param {object[]} sourceApartments
 * @returns {{ matches: object[], apartmentsPool: object[], emptyCatalog: boolean }}
 */
function findMatchingApartments(args, sourceApartments) {
  if (!sourceApartments.length) {
    return { matches: [], exactCount: 0, apartmentsPool: [], emptyCatalog: true };
  }
  args = { ...args, types: skipMissingCatalogApartmentTypes(args.types, sourceApartments) };

  const excludeIds = args.exclude_ids ?? [];
  const excludeLinkKeys = new Set(
    (args.exclude_links || []).map((l) => normalizeCatalogLink(l)).filter(Boolean),
  );
  let apartments = sourceApartments
    .map((item) => ({
      ...item,
      apartmentId: Number(item.apartmentId ?? item.uid),
    }))
    .filter((item) => !isTestListing(item))
    .filter((item) => !excludeIds.some((v) => Number(v) === Number(item.apartmentId)))
    .filter((item) => {
      if (!excludeLinkKeys.size) return true;
      const key = normalizeCatalogLink(item.link);
      return !key || !excludeLinkKeys.has(key);
    });

  apartments = apartments.filter((item) => catalogUnitFitsSearchArgs(item.availableFrom, args));
  apartments = apartments.filter((item) => catalogFitsOccupancyPrice(item, args));

  const areas = (args.area ?? []).filter(Boolean);
  const types = (args.types ?? []).map((item) => typeToLabel(item)).filter(Boolean);
  const price = args.price ?? 0;
  const period = args.period;
  apartments.sort((a, b) => {
    const pa = budgetPriceForSearch(a, period);
    const pb = budgetPriceForSearch(b, period);
    const na = Number.isFinite(pa) ? pa : Number.POSITIVE_INFINITY;
    const nb = Number.isFinite(pb) ? pb : Number.POSITIVE_INFINITY;
    return na - nb;
  });

  const downgradedType = (() => {
    const result = Math.min(...(args.types || [])) - 1;
    if (!Number.isFinite(result) || result < 0) return [];
    const label = typeToLabel(result);
    return label ? [label] : [];
  })();

  /**
   * @param {object} item
   */
  const checkArea = (item) =>
    !areas.length ||
    areas.some((v) => String(item.area || '').toLowerCase() === String(v).toLowerCase());

  /**
   * @param {object} item
   * @param {string[]} typeLabels
   */
  const checkType = (item, typeLabels) => {
    if (!typeLabels.length) return true;
    const itemType = String(item.type || '').toLowerCase();
    return typeLabels.some((v) => String(v).toLowerCase() === itemType);
  };

  /**
   * @param {object} item
   * @param {number} maxPrice
   */
  const checkPrice = (item, maxPrice) => {
    if (!maxPrice) return true;
    const priceToCheck = budgetPriceForSearch(item, period);
    return Boolean(priceToCheck) && priceToCheck <= maxPrice;
  };

  const maxResults = searchResultLimit(args);

  /** @type {object[]} */
  const result = [];

  /**
   * @param {object[]} list
   * @param {number} maxPrice
   * @param {string[]} typeLabels
   * @param {string} [comment]
   * @param {number} [cap]
   * @param {boolean} [ignoreArea]
   */
  const find = (list, maxPrice, typeLabels, comment, cap = maxResults, ignoreArea = false) => {
    for (const item of list) {
      if (!ignoreArea && !checkArea(item)) continue;
      if (!checkType(item, typeLabels)) continue;
      if (!checkPrice(item, maxPrice)) continue;
      const areaNote = ignoreArea && areas.length && !checkArea(item)
        ? ' Other district because the named district has no in-budget option of this type.'
        : '';
      const rowComment = comment ? `${comment}${areaNote}` : areaNote.trim();
      result.push(rowComment ? { ...item, comment: rowComment } : item);
      apartments = apartments.filter((v) => v !== item);
      if (result.length === cap) break;
    }
  };

  /**
   * @param {number} maxPrice
   * @param {string[]} typeLabels
   * @param {string} [comment]
   * @param {number} [cap]
   * @param {boolean} [ignoreArea]
   */
  const findPerPriceAndTypes = (maxPrice, typeLabels, comment, cap = maxResults, ignoreArea = false) => {
    find(
      apartments.filter((v) => v.rentType === PREFER_RENT_TYPE && v.category === PREFER_CATEGORY),
      maxPrice,
      typeLabels,
      comment,
      cap,
      ignoreArea,
    );
    if (result.length < cap) {
      find(
        apartments.filter((v) => v.rentType === PREFER_RENT_TYPE || v.category === PREFER_CATEGORY),
        maxPrice,
        typeLabels,
        comment,
        cap,
        ignoreArea,
      );
    }
    if (result.length < cap) {
      find(apartments, maxPrice, typeLabels, comment, cap, ignoreArea);
    }
  };

  const typeCodes = (args.types || []).map(Number).filter((n) => Number.isFinite(n));
  const aptTypeLabels = typeCodes
    .filter((code) => APARTMENT_TYPE_CODES.includes(code))
    .map((code) => typeToLabel(code))
    .filter(Boolean);
  const shareTypeLabels = typeCodes
    .filter((code) => SHARING_TYPE_CODES.includes(code))
    .map((code) => typeToLabel(code))
    .filter(Boolean);
  if (aptTypeLabels.length && shareTypeLabels.length) {
    const roomsInBudget = apartments.some((item) => (
      checkArea(item) && checkType(item, shareTypeLabels) && checkPrice(item, price)
    ));
    const aptCap = roomsInBudget ? Math.max(1, maxResults - 1) : maxResults;
    findPerPriceAndTypes(price, aptTypeLabels, undefined, aptCap);
    if (result.length < maxResults) {
      findPerPriceAndTypes(price, shareTypeLabels);
    }
  } else {
    findPerPriceAndTypes(price, types);
  }
  const exactCount = result.length;
  const fallbackLabels = !args.exactOnly && !args.skipFallbackTypes && !exactCount && price
    ? inBudgetFallbackTypeLabels(args)
    : [];
  const fallbackInArea = fallbackLabels.length > 0 && apartments.some((item) => (
    checkArea(item) && checkType(item, fallbackLabels) && checkPrice(item, price)
  ));
  const fallbackAnyArea = fallbackLabels.length > 0 && apartments.some((item) => (
    checkType(item, fallbackLabels) && checkPrice(item, price)
  ));
  const requestedTypeInArea = !areas.length || apartments.some((item) => (
    checkArea(item) && checkType(item, types)
  ));
  const fallbackReady = fallbackInArea || (fallbackAnyArea && requestedTypeInArea);
  const overBudgetCap = fallbackReady ? Math.max(1, maxResults - 1) : maxResults;
  if (!args.exactOnly && result.length < maxResults) {
    if (args.nextBatch) {
      findPerPriceAndTypes(
        Number.POSITIVE_INFINITY,
        types,
        exactCount
          ? 'Price is above the requested budget.'
          : 'Price is higher because nothing fits the requested budget.',
        overBudgetCap,
      );
    } else {
      const increasedPrice = price * PRICE_FLEX;
      if (increasedPrice) {
        findPerPriceAndTypes(
          increasedPrice,
          types,
          exactCount
            ? 'Price is slightly above the requested budget.'
            : 'Price is higher because nothing fits the requested budget.',
          overBudgetCap,
        );
      }
      if (!exactCount && !result.length) {
        findPerPriceAndTypes(
          Number.POSITIVE_INFINITY,
          types,
          'Price is higher because nothing fits the requested budget.',
          overBudgetCap,
        );
      }
      if (!args.skipTypeDown && !exactCount && result.length < overBudgetCap && downgradedType.length) {
        findPerPriceAndTypes(
          price,
          downgradedType,
          'Fewer rooms because other options are unavailable.',
          overBudgetCap,
        );
      }
      if (!args.skipTypeDown && !exactCount && !result.length && increasedPrice && downgradedType.length) {
        findPerPriceAndTypes(
          increasedPrice,
          downgradedType,
          'Price is higher and rooms are fewer because nothing fits the requested budget.',
          overBudgetCap,
        );
      }
      if (!args.skipTypeDown && !exactCount && !result.length && downgradedType.length) {
        findPerPriceAndTypes(
          Number.POSITIVE_INFINITY,
          downgradedType,
          'Price is higher and rooms are fewer because nothing fits the requested budget.',
          overBudgetCap,
        );
      }
    }
    if (fallbackReady && result.length < maxResults) {
      const aptFallbackLabels = fallbackLabels.filter((label) => (
        APARTMENT_TYPE_CODES.some((code) => typeToLabel(code).toLowerCase() === String(label).toLowerCase())
      ));
      const shareFallbackLabels = fallbackLabels.filter((label) => (
        SHARING_TYPE_CODES.some((code) => typeToLabel(code).toLowerCase() === String(label).toLowerCase())
      ));
      if (aptFallbackLabels.length) {
        findPerPriceAndTypes(
          price,
          aptFallbackLabels,
          'Different type within the requested budget.',
          maxResults,
          !fallbackInArea,
        );
      }
      if (shareFallbackLabels.length && result.length < maxResults) {
        findPerPriceAndTypes(
          price,
          shareFallbackLabels,
          'Different type within the requested budget.',
          maxResults,
          !fallbackInArea,
        );
      }
    }
  }

  return {
    matches: result,
    exactCount,
    apartmentsPool: apartments,
    emptyCatalog: false,
    checkArea,
    checkType,
    checkPrice,
    types,
    period,
  };
}

/**
 * Catalog rows matching budget/type/area, ignoring move-in and the offer cap.
 *
 * @param {SearchApartmentsArgs} args
 * @param {object[]} sourceApartments
 * @returns {object[]}
 */
function listUndatedSearchMatches(args, sourceApartments) {
  const excludeIds = args.exclude_ids ?? [];
  const excludeLinkKeys = new Set(
    (args.exclude_links || []).map((l) => normalizeCatalogLink(l)).filter(Boolean),
  );
  const areas = (args.area ?? []).filter(Boolean);
  const types = skipMissingCatalogApartmentTypes(args.types, sourceApartments)
    .map((item) => typeToLabel(item))
    .filter(Boolean);
  const price = args.price ?? 0;
  const period = args.period;
  return sourceApartments
    .map((item) => ({
      ...item,
      apartmentId: Number(item.apartmentId ?? item.uid),
    }))
    .filter((item) => !isTestListing(item))
    .filter((item) => !excludeIds.some((v) => Number(v) === Number(item.apartmentId)))
    .filter((item) => {
      if (!excludeLinkKeys.size) return true;
      const key = normalizeCatalogLink(item.link);
      return !key || !excludeLinkKeys.has(key);
    })
    .filter((item) =>
      !areas.length
      || areas.some((v) => String(item.area || '').toLowerCase() === String(v).toLowerCase()),
    )
    .filter((item) => {
      if (!types.length) return true;
      const itemType = String(item.type || '').toLowerCase();
      return types.some((v) => String(v).toLowerCase() === itemType);
    })
    .filter((item) => {
      if (!price) return true;
      const priceToCheck = budgetPriceForSearch(item, period);
      return Boolean(priceToCheck) && priceToCheck <= price;
    })
    .filter((item) => catalogFitsOccupancyPrice(item, args));
}

/**
 * Why a dated search missed while budget/type still match: late vs early vs mixed.
 *
 * @param {SearchApartmentsArgs} args
 * @param {object[]} sourceApartments
 * @param {string} moveInDdMmYyyy
 * @returns {'after_max_window'|'before_available'|'mixed'|null}
 */
export function catalogMoveInMissKind(args, sourceApartments, moveInDdMmYyyy) {
  if (!Array.isArray(sourceApartments) || !sourceApartments.length) return null;
  const pool = listUndatedSearchMatches(args, sourceApartments);
  if (!pool.length) return null;
  let late = 0;
  let early = 0;
  for (const item of pool) {
    const fit = args.move_in_window_start && moveInDdMmYyyy && args.move_in_window_start !== moveInDdMmYyyy
      ? unitFitsMoveInWindow(item.availableFrom, args.move_in_window_start, moveInDdMmYyyy)
      : unitFitsMoveIn(item.availableFrom, moveInDdMmYyyy);
    if (!fit.known || fit.fits) return null;
    if (fit.reason === 'after_max_window') late += 1;
    else if (fit.reason === 'before_available') early += 1;
    else return null;
  }
  if (late && !early) return 'after_max_window';
  if (early && !late) return 'before_available';
  if (late && early) return 'mixed';
  return null;
}

/**
 * @param {SearchApartmentsArgs} args
 * @param {object[]} [sourceApartments]
 * @returns {{ apartments?: object[], error?: string, agentInstruction?: string }}
 */
export function searchApartments(args, sourceApartments) {
  if (!Array.isArray(sourceApartments)) {
    return { error: 'not_found', emptyCatalog: true, agentInstruction: 'Catalog source missing (portalId).' };
  }
  const found = findMatchingApartments(args, sourceApartments);
  if (found.emptyCatalog) {
    return {
      error: 'not_found',
      emptyCatalog: true,
      agentInstruction: 'каталог пустой, переведи на оператора',
    };
  }

  if (!found.matches.length) {
    const pricesToCheck = found.apartmentsPool
      .filter(
        (item) =>
          found.checkArea(item) &&
          found.checkType(item, found.types) &&
          found.checkPrice(item, 0),
      )
      .map((item) => budgetPriceForSearch(item, found.period))
      .filter((v) => Number.isFinite(v));
    const minPrice = pricesToCheck.length ? Math.min(...pricesToCheck) : null;
    if (!minPrice) {
      return {
        error: 'not_found',
        agentInstruction:
          'No matches. Do NOT hand off yet. Ask ONE flex question only (budget OR type OR move-in), wait for the answer, then call search_apartments again. Do not ask area. Hand off only after that second search still fails.',
      };
    }
    return {
      error: 'not_found',
      agentInstruction:
        `Matches from ${minPrice} exist only outside the current date/area/type filters. Do NOT hand off yet. Ask ONE catalog-proven flex (date, stay, or type). Do not ask the client to raise the budget before showing options. Do not ask area. Hand off only after the retry still fails.`,
    };
  }

  return {
    apartments: found.matches.map((item) => {
      const variants = convertPriceVariants(item);
      const stay = found.period != null && Number(found.period) > 0 ? Number(found.period) : null;
      const priceForPeriod = stay != null ? getPriceToCheck(variants, stay) : null;
      const apartment = {
        apartmentId: item.apartmentId,
        link: item.link,
        area: item.area,
        type: item.type,
        title: item.title,
        unitNumber: String(item.unitNumber || ''),
        text: String(item.text || ''),
        price: priceForPeriod != null ? priceForPeriod : (budgetPriceForSearch(item, stay) ?? item.price),
        period: stay,
        priceUnit: item.priceUnit,
        priceVariants: item.priceVariants,
        availableFrom: catalogAvailableFromLabel(item.availableFrom),
      };
      if (priceForPeriod != null) apartment.priceForPeriod = priceForPeriod;
      if (item.comment) apartment.comment = item.comment;
      return { apartment };
    }),
    ...(found.matches.some((item) => item.comment)
      ? {
          agentInstruction:
            'Some options are alternatives (slightly over budget or fewer exact matches). List every returned option with its link and say how each alternative differs from the request.',
        }
      : {}),
  };
}

/**
 * Catalog options while qualify fields are still missing: known filters stay, missing ones stay open.
 *
 * @param {import('./state.js').DialogState} state
 * @param {object[]} catalog
 * @param {number[]} [types]
 * @returns {ReturnType<typeof searchApartments> & { areaDropped?: boolean }}
 */
export function searchQualifyFlexOffers(state, catalog, types = []) {
  const moveIn = searchMoveInDate(state);
  if (!moveIn) {
    return { apartments: [], count: 0 };
  }
  const base = {
    area: Array.isArray(state?.area) ? state.area : [],
    types: Array.isArray(types) ? types.map(Number).filter((n) => Number.isFinite(n)) : [],
    price: Number(state?.budget) > 0 ? Number(state.budget) : 0,
    period: Number(state?.period) > 0 ? Number(state.period) : undefined,
    ...catalogMoveInSearchArgs(state),
    maxResults: 3,
    exclude_links: state?.shownLinks || [],
    guests: occupancyGuestCount(state) ?? undefined,
    occupancyCurrency: String(state?.extras?.currency || ''),
  };
  let result = searchApartments(base, catalog);
  if (!(result.apartments || []).length && base.area.length) {
    result = searchApartments({ ...base, area: [] }, catalog);
    if ((result.apartments || []).length) {
      result.areaDropped = true;
      result.requestedArea = base.area.filter(Boolean);
    }
  }
  return result;
}

/**
 * Early budget classification for target|supertarget|out_of_budget.
 * Call only when budget was stated and days_to_checkin is within maxDays (default classify.maxDays).
 *
 * @param {SearchApartmentsArgs & { price: number }} args
 * @param {object[]} [sourceApartments]
 * @returns {{ category?: string, hasMatch?: boolean, agentInstruction: string, error?: string }}
 */
export function classifyBudgetTarget(args, sourceApartments) {
  const price = args.price ?? 0;
  const days = args.days_to_checkin;
  const maxDays = Number(args.maxDays) > 0 ? Number(args.maxDays) : CLASSIFY_MAX_DAYS;

  if (!(price > 0) || days == null || days > maxDays) {
    return {
      agentInstruction: 'Продолжай сценарий в соответствии с инструкциями',
    };
  }

  if (!Array.isArray(sourceApartments) || !sourceApartments.length) {
    return {
      error: 'not_found',
      agentInstruction: 'каталог пустой, переведи на оператора',
    };
  }

  const period = Number(args.period);
  if (!(period >= 1)) {
    return {
      hasMatch: false,
      days_to_checkin: days,
      agentInstruction:
        'Stay length (≥30 days) still missing — do not qualify target/supertarget yet. Ask period (and any other missing slot), then classify/qualify again. If stay < 30 days use short_term instead.',
    };
  }

  // Absolute catalog floor (no PRICE_FLEX): below min → out_of_budget even if today/tomorrow.
  const typeLabels = skipMissingCatalogApartmentTypes(args.types, sourceApartments)
    .map((item) => typeToLabel(item))
    .filter(Boolean);
  const floorPrices = sourceApartments
    .filter((item) => !isTestListing(item))
    .filter((item) => catalogFitsOccupancyPrice(item, args))
    .filter((item) => {
      if (!typeLabels.length) return true;
      const itemType = String(item.type || '').toLowerCase();
      return typeLabels.some((v) => String(v).toLowerCase() === itemType);
    })
    .filter((item) => catalogUnitFitsSearchArgs(item.availableFrom, args))
    .map((item) => budgetPriceForSearch(item, args.period))
    .filter((n) => Number.isFinite(n) && n > 0);
  const catalogMin = floorPrices.length ? Math.min(...floorPrices) : null;
  if (catalogMin != null && price < catalogMin) {
    return {
      category: 'out_of_budget',
      hasMatch: false,
      min_price: catalogMin,
      agentInstruction:
        `*ВЫЗОВИ* qualify_lead(out_of_budget). Budget ${price} < catalog min ${catalogMin}. Follow out_of_budget steps (flex date/area/type); do not quote room prices; do not leave quietly.`,
    };
  }

  const classifyArgs = { ...args, exclude_ids: [], exclude_links: [], exactOnly: true };
  const found = findMatchingApartments(classifyArgs, sourceApartments);
  const islandExact = (args.area || []).length
    ? findMatchingApartments({ ...classifyArgs, area: [] }, sourceApartments)
    : found;
  const datedBudgetEmpty = Boolean(args.move_in_date) && !(islandExact.exactCount > 0);
  if (datedBudgetEmpty) {
    return {
      category: 'out_of_budget',
      hasMatch: false,
      min_price: catalogMin ?? undefined,
      days_to_checkin: days,
      agentInstruction:
        `*ВЫЗОВИ* qualify_lead(out_of_budget). No in-budget rooms on the client move-in date. Catalog min ${catalogMin ?? 'n/a'}. Follow out_of_budget ladder: min+gap → small budget plus → other districts without asking area → other stay length. Do not leave quietly.`,
    };
  }

  // Today/tomorrow + budget at/above catalog floor → always supertarget (even if no exact match yet).
  if (days <= 1) {
    return {
      category: 'supertarget',
      hasMatch: found.exactCount > 0,
      days_to_checkin: days,
      min_price: catalogMin ?? undefined,
      agentInstruction:
        '*ВЫЗОВИ* qualify_lead(supertarget): move-in today/tomorrow and budget meets catalog minimum. Continue search/offer; do not use out_of_budget.',
    };
  }

  if (!found.exactCount) {
    return {
      hasMatch: false,
      agentInstruction:
        'No match for current filters — not automatically out_of_budget. Ask ONE flex (type OR move-in OR budget), then search_apartments. Do not ask area. qualify_lead(out_of_budget) only when budget is below catalog min or no in-budget rooms fit the move-in date.',
    };
  }

  const category = days <= 1 ? 'supertarget' : 'target';
  return {
    category,
    hasMatch: true,
    days_to_checkin: days,
    agentInstruction:
      '*ВЫЗОВИ* qualify_lead с категорией target|supertarget в зависимости от срока заезда и затем продолжай сценарий в соответствии с инструкциями.',
  };
}

const EMPTY_SEARCH_PROBE_ORDER = ['period', 'move_in', 'budget', 'type'];
const APARTMENT_TYPE_LADDER = [3, 2, 1, 0];

/**
 * @param {SearchApartmentsArgs} args
 * @param {object[]} catalog
 * @returns {{ apartments: object[], count: number, minPrice: number|null }|null}
 */
function runEmptySearchProbeHit(args, catalog) {
  const hit = searchApartments({
    ...args,
    maxResults: MAX_RESULT_SIZE,
    nextBatch: Boolean((args.exclude_links || []).length),
  }, catalog);
  const apartments = Array.isArray(hit.apartments) ? hit.apartments : [];
  if (!apartments.length) return null;
  const prices = apartments
    .map((row) => Number(row?.apartment?.priceForPeriod ?? row?.apartment?.price))
    .filter((n) => Number.isFinite(n) && n > 0);
  return {
    apartments,
    count: apartments.length,
    minPrice: prices.length ? Math.min(...prices) : null,
  };
}

/**
 * Stay lengths present on the catalog ladder, longest first.
 *
 * @param {object[]} catalog
 * @param {number|null|undefined} currentPeriod
 * @returns {number[]}
 */
function emptySearchPeriodCandidates(catalog, currentPeriod) {
  const set = new Set([12, 7, 6, 4, 3, 1]);
  for (const item of catalog || []) {
    for (const pv of convertPriceVariants(item)) {
      if (Number(pv.period) > 0) set.add(Number(pv.period));
      if (Number(pv.periodMax) > 0) set.add(Number(pv.periodMax));
    }
  }
  const current = Number(currentPeriod);
  return [...set]
    .filter((period) => period > 0 && period !== current)
    .sort((a, b) => b - a);
}

/**
 * Candidate move-in dates taken from catalog availability windows.
 *
 * @param {SearchApartmentsArgs} args
 * @param {object[]} catalog
 * @returns {string[]}
 */
function emptySearchMoveInCandidates(args, catalog) {
  const dates = new Set();
  const today = moveInDateFromDays(0);
  if (today) dates.add(today);
  const plusMonth = addMonthsToMoveInDate(args.move_in_date, 1);
  if (plusMonth) dates.add(plusMonth);
  const pool = listUndatedSearchMatches({ ...args, price: 0 }, catalog);
  for (const item of pool) {
    const from = catalogAvailableFromDate(item.availableFrom);
    if (from) dates.add(from);
    const fit = unitFitsMoveIn(item.availableFrom, args.move_in_date || today);
    if (fit.maxMoveIn) dates.add(fit.maxMoveIn);
  }
  const current = calendarMoveInDate(args.move_in_date);
  return [...dates].filter((date) => date && date !== current);
}

/**
 * Cheapest dated match ignoring the client budget.
 *
 * @param {SearchApartmentsArgs} args
 * @param {object[]} catalog
 * @returns {number|null}
 */
function emptySearchUncappedMinPrice(args, catalog) {
  const moveIn = calendarMoveInDate(args.move_in_date);
  const pool = listUndatedSearchMatches({ ...args, price: 0 }, catalog).filter((item) => {
    if (!moveIn) return true;
    return catalogUnitFitsSearchArgs(item.availableFrom, args);
  });
  const prices = pool
    .map((item) => budgetPriceForSearch(item, args.period))
    .filter((n) => Number.isFinite(n) && n > 0);
  return prices.length ? Math.min(...prices) : null;
}

/**
 * Next type filters to try after an empty search.
 *
 * @param {number[]|null|undefined} types
 * @param {{ apartmentOnly?: boolean, sharing?: boolean, guests?: number|null, catalog?: object[] }} opts
 * @returns {number[][]}
 */
function emptySearchTypeCandidates(types, opts = {}) {
  const current = Array.isArray(types) ? types.map(Number).filter((n) => Number.isFinite(n)) : [];
  if (opts.sharing || current.some((t) => t === 10 || t === 11)) {
    if (current.length === 1 && current[0] === 10) return [[11], [10, 11]];
    if (current.length === 1 && current[0] === 11) return [[10], [10, 11]];
    return [];
  }
  if (opts.apartmentOnly || current.some((t) => APARTMENT_TYPE_LADDER.includes(t))) {
    if (current.length !== 1) return [];
    const idx = APARTMENT_TYPE_LADDER.indexOf(current[0]);
    if (idx < 0) return [];
    const present = presentApartmentTypeCodes(opts.catalog);
    return APARTMENT_TYPE_LADDER.slice(idx + 1)
      .filter((code) => present.has(code))
      .map((code) => [code]);
  }
  return [];
}

/**
 * Pick a probed move-in that already returns catalog options.
 *
 * @param {SearchApartmentsArgs} args
 * @param {object[]} catalog
 * @param {string|null|undefined} dateMissKind
 * @returns {{ moveIn: string, hit: { apartments: object[], count: number, minPrice: number|null } }|null}
 */
function probeMoveInFlex(args, catalog, dateMissKind) {
  const current = calendarMoveInDate(args.move_in_date);
  const currentDate = parseIsoDate(current);
  if (!current || !currentDate) return null;
  const hits = [];
  for (const moveIn of emptySearchMoveInCandidates(args, catalog)) {
    const parsed = parseIsoDate(moveIn);
    if (!parsed) continue;
    const probeArgs = { ...args, move_in_date: moveIn };
    delete probeArgs.move_in_window_start;
    const hit = runEmptySearchProbeHit(probeArgs, catalog);
    if (!hit) continue;
    hits.push({ moveIn, hit, time: parsed.getTime() });
  }
  if (!hits.length) return null;
  const currentTime = currentDate.getTime();
  if (dateMissKind === 'after_max_window') {
    const earlier = hits.filter((row) => row.time < currentTime).sort((a, b) => b.time - a.time);
    if (earlier[0]) return earlier[0];
  }
  if (dateMissKind === 'before_available' || dateMissKind === 'mixed') {
    const later = hits.filter((row) => row.time > currentTime).sort((a, b) => a.time - b.time);
    if (later[0]) return later[0];
  }
  hits.sort((a, b) => Math.abs(a.time - currentTime) - Math.abs(b.time - currentTime));
  return hits[0];
}

/**
 * Local catalog probe: which single filter change already yields options.
 *
 * @param {SearchApartmentsArgs} baseArgs
 * @param {object[]} catalog
 * @param {{ dateMissKind?: string|null, apartmentOnly?: boolean, sharing?: boolean, dropArea?: boolean, skipKinds?: string[] }} [opts]
 * @returns {{ kind: 'period'|'move_in'|'budget'|'type'|null, period: number|null, moveIn: string|null, budget: number|null, types: number[]|null, dropArea: boolean, count: number, minPrice: number|null }}
 */
export function probeEmptySearchFlex(baseArgs, catalog, opts = {}) {
  const empty = {
    kind: null,
    period: null,
    moveIn: null,
    budget: null,
    types: null,
    dropArea: Boolean(opts.dropArea),
    count: 0,
    minPrice: null,
  };
  if (!Array.isArray(catalog) || !catalog.length) return empty;
  const skip = new Set(opts.skipKinds || []);
  const args = {
    ...baseArgs,
    area: opts.dropArea ? [] : (baseArgs.area || []),
  };

  if (!skip.has('period')) {
    for (const period of emptySearchPeriodCandidates(catalog, args.period)) {
      const hit = runEmptySearchProbeHit({ ...args, period }, catalog);
      if (!hit) continue;
      return {
        ...empty,
        kind: 'period',
        period,
        count: hit.count,
        minPrice: hit.minPrice,
      };
    }
  }

  if (!skip.has('move_in')) {
    const dated = probeMoveInFlex(args, catalog, opts.dateMissKind);
    if (dated) {
      return {
        ...empty,
        kind: 'move_in',
        moveIn: dated.moveIn,
        count: dated.hit.count,
        minPrice: dated.hit.minPrice,
      };
    }
  }

  if (!skip.has('budget')) {
    const minPrice = emptySearchUncappedMinPrice(args, catalog);
    const currentBudget = Number(args.price);
    if (minPrice != null && Number.isFinite(currentBudget) && minPrice > currentBudget) {
      const hit = runEmptySearchProbeHit({ ...args, price: minPrice }, catalog);
      if (hit) {
        return {
          ...empty,
          kind: 'budget',
          budget: minPrice,
          count: hit.count,
          minPrice: hit.minPrice ?? minPrice,
        };
      }
    }
  }

  if (!skip.has('type')) {
    for (const types of emptySearchTypeCandidates(args.types, { ...opts, catalog })) {
      const hit = runEmptySearchProbeHit({ ...args, types }, catalog);
      if (!hit) continue;
      return {
        ...empty,
        kind: 'type',
        types,
        count: hit.count,
        minPrice: hit.minPrice,
      };
    }
  }

  return empty;
}

/**
 * Two empty catalog searches mean the bot should stop asking and hand off.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {boolean}
 */
export function emptySearchHandoffDue(state) {
  return Boolean(state?.extras?.lastSearchNotFound)
    && Number(state?.extras?.emptySearchMisses) >= 2;
}

/**
 * Store the proven empty-search flex on dialog extras.
 *
 * @param {import('./state.js').DialogState} state
 * @param {object[]} catalog
 * @param {{ searchArgs: SearchApartmentsArgs, dateMissKind?: string|null, dropArea?: boolean }} payload
 * @returns {ReturnType<typeof probeEmptySearchFlex>}
 */
export function refreshEmptySearchProbe(state, catalog, payload) {
  const probe = probeEmptySearchFlex(payload.searchArgs, catalog, {
    dateMissKind: payload.dateMissKind,
    apartmentOnly: String(state?.apartmentType || '') === 'apartment',
    sharing: state?.activeScenario === 'sharing'
      || state?.category === 'sharing'
      || String(state?.apartmentType || '') === 'room',
    dropArea: Boolean(payload.dropArea),
    skipKinds: Array.isArray(state?.extras?.emptySearchRefused) ? state.extras.emptySearchRefused : [],
  });
  state.extras.lastSearchArgs = payload.searchArgs;
  state.extras.emptySearchProbe = probe;
  return probe;
}

/**
 * Apply the probed change after the client agrees.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {boolean}
 */
export function applyEmptySearchProbe(state) {
  const probe = state?.extras?.emptySearchProbe;
  if (!probe?.kind) return false;
  if (probe.dropArea) {
    state.area = [];
    state.extras.areaFlexible = true;
  }
  if (probe.kind === 'period' && Number(probe.period) > 0) {
    state.period = Number(probe.period);
  } else if (probe.kind === 'move_in' && probe.moveIn) {
    state.routingMoveInDate = probe.moveIn;
    state.savedMoveInDate = probe.moveIn;
    const days = daysToCheckinFromMoveInDate(probe.moveIn);
    if (days != null) state.extras.days_to_checkin = days;
  } else if (probe.kind === 'budget' && Number(probe.budget) > 0) {
    state.budget = Number(probe.budget);
  } else if (probe.kind === 'type' && Array.isArray(probe.types) && probe.types.length) {
    state.types = probe.types.map(Number);
    if (state.types.length === 1) {
      const apt = apartmentTypeFromRooms(state.types[0]);
      if (apt) state.apartmentType = apt;
    }
    if (Number(probe.period) > 0) state.period = Number(probe.period);
  } else {
    return false;
  }
  return true;
}

/**
 * Overlay a catalog-proven empty-search offer onto search args without rewriting client slots.
 *
 * @param {SearchApartmentsArgs} searchArgs
 * @param {ReturnType<typeof probeEmptySearchFlex>|null|undefined} offered
 * @returns {SearchApartmentsArgs}
 */
export function applyOfferedEmptySearchFlex(searchArgs, offered) {
  const next = { ...searchArgs };
  if (!offered?.kind) return next;
  if (offered.dropArea) next.area = [];
  if (offered.kind === 'move_in' && offered.moveIn) {
    next.move_in_date = offered.moveIn;
    delete next.move_in_window_start;
  } else if (offered.kind === 'budget' && Number(offered.budget) > 0) {
    next.price = Number(offered.budget);
  }
  if ((offered.kind === 'period' || offered.kind === 'type') && Number(offered.period) > 0) {
    next.period = Number(offered.period);
  }
  if (offered.kind === 'type' && Array.isArray(offered.types) && offered.types.length) {
    next.types = offered.types.map(Number);
  }
  return next;
}

/**
 * @typedef {object} EmptySearchLadderStep
 * @property {boolean} dropArea
 * @property {number|null} period
 * @property {number[]|null} types
 * @property {string|null} [moveIn]
 */

/**
 * Sequential catalog filter changes after an empty search in the same client turn.
 *
 * @param {import('./state.js').DialogState} state
 * @param {object[]} catalog
 * @param {SearchApartmentsArgs} searchArgs
 * @param {{ areaAlreadyTried?: boolean }} [opts]
 * @returns {EmptySearchLadderStep[]}
 */
export function nextEmptySearchLadderSteps(state, catalog, searchArgs, opts = {}) {
  /** @type {EmptySearchLadderStep[]} */
  const steps = [];
  const namedArea = (searchArgs.area || []).filter(Boolean);
  const dropArea = namedArea.length > 0;
  const catalogStays = new Set();
  for (const item of catalog || []) {
    for (const pv of convertPriceVariants(item)) {
      if (Number(pv.period) > 0) catalogStays.add(Number(pv.period));
      if (Number(pv.periodMax) > 0) catalogStays.add(Number(pv.periodMax));
    }
  }
  const stays = emptySearchPeriodCandidates(catalog, searchArgs.period)
    .filter((period) => catalogStays.has(period));
  const typeSteps = emptySearchTypeCandidates(searchArgs.types, {
    apartmentOnly: String(state?.apartmentType || '') === 'apartment'
      || isWholeApartmentLadder(searchArgs.types),
    sharing: state?.activeScenario === 'sharing'
      || state?.category === 'sharing'
      || String(state?.apartmentType || '') === 'room',
    guests: searchArgs?.guests,
    catalog,
  });
  const push = (step) => {
    const key = [
      step.dropArea ? '1' : '0',
      step.period == null ? '' : String(step.period),
      Array.isArray(step.types) ? step.types.join(',') : '',
    ].join('|');
    if (steps.some((row) => [
      row.dropArea ? '1' : '0',
      row.period == null ? '' : String(row.period),
      Array.isArray(row.types) ? row.types.join(',') : '',
    ].join('|') === key)) {
      return;
    }
    steps.push(step);
  };
  if (dropArea && !opts.areaAlreadyTried) {
    push({ dropArea: true, period: null, types: null });
  }
  for (const types of typeSteps) {
    push({ dropArea, period: null, types });
    for (const period of stays) {
      push({ dropArea, period, types });
    }
  }
  for (const period of stays) {
    push({ dropArea, period, types: null });
  }
  return steps;
}

/**
 * @param {number[]|null|undefined} types
 * @returns {boolean}
 */
function isWholeApartmentLadder(types) {
  const current = Array.isArray(types) ? types.map(Number) : [];
  return current.length === 1 && APARTMENT_TYPE_LADDER.includes(current[0]);
}

/**
 * Overlay one empty-search ladder step onto search args without rewriting client slots.
 *
 * @param {SearchApartmentsArgs} searchArgs
 * @param {EmptySearchLadderStep|null|undefined} step
 * @returns {SearchApartmentsArgs}
 */
export function applyEmptySearchLadderStep(searchArgs, step) {
  const next = { ...searchArgs };
  if (!step) return next;
  if (step.dropArea) next.area = [];
  if (Number(step.period) > 0) next.period = Number(step.period);
  if (Array.isArray(step.types) && step.types.length) next.types = step.types.map(Number);
  if (step.moveIn) {
    next.move_in_date = String(step.moveIn);
    delete next.move_in_window_start;
  }
  return next;
}

/**
 * True when an out-of-budget reject should continue the OOB ladder.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {boolean}
 */
export function oobRejectLadderDue(state) {
  const oob = state?.activeScenario === 'out_of_budget' || state?.category === 'out_of_budget';
  if (!oob) return false;
  if (!(Array.isArray(state?.shownLinks) && state.shownLinks.length)) return false;
  const intent = state?.extras?.clientIntent || {};
  if (intent.moreOptions || intent.allOptions) return false;
  return Boolean(
    state.extras?.offerFeedbackDone
    || state.extras?.lastOfferRejected
    || state.extras?.lastSearchNotFound,
  );
}

/**
 * Next OOB filters after the client rejects a shown pack.
 *
 * @param {import('./state.js').DialogState} state
 * @param {object[]} catalog
 * @param {SearchApartmentsArgs} searchArgs
 * @returns {EmptySearchLadderStep[]}
 */
export function nextOobRejectLadderSteps(state, catalog, searchArgs) {
  /** @type {EmptySearchLadderStep[]} */
  const steps = [];
  const namedArea = (searchArgs.area || []).filter(Boolean);
  const dropArea = namedArea.length > 0 && !state?.extras?.oobAreaDropped;
  const stays = state?.extras?.oobStayConsidered
    ? []
    : emptySearchPeriodCandidates(catalog, searchArgs.period);
  const typeSteps = oobRejectTypeSteps(state, searchArgs.types, catalog);
  const push = (step) => {
    const key = [
      step.dropArea ? '1' : '0',
      step.period == null ? '' : String(step.period),
      Array.isArray(step.types) ? step.types.join(',') : '',
      step.moveIn || '',
    ].join('|');
    if (steps.some((row) => [
      row.dropArea ? '1' : '0',
      row.period == null ? '' : String(row.period),
      Array.isArray(row.types) ? row.types.join(',') : '',
      row.moveIn || '',
    ].join('|') === key)) {
      return;
    }
    steps.push(step);
  };
  if (dropArea) {
    push({ dropArea: true, period: null, types: null, moveIn: null });
  }
  for (const period of stays) {
    push({ dropArea, period, types: null, moveIn: null });
  }
  for (const types of typeSteps) {
    push({ dropArea, period: null, types, moveIn: null });
  }
  const currentMoveIn = calendarMoveInDate(searchArgs.move_in_date);
  const moveIns = emptySearchMoveInCandidates(searchArgs, catalog)
    .map((date) => ({ date, time: parseIsoDate(date)?.getTime() || 0 }))
    .filter((row) => row.date && row.date !== currentMoveIn && row.time > 0)
    .sort((a, b) => {
      const currentTime = parseIsoDate(currentMoveIn)?.getTime() || 0;
      return Math.abs(a.time - currentTime) - Math.abs(b.time - currentTime);
    });
  for (const row of moveIns) {
    push({ dropArea, period: null, types: null, moveIn: row.date });
  }
  const apartmentIntent = (searchArgs.types || []).some((code) => APARTMENT_TYPE_CODES.includes(Number(code)));
  const budget = Number(state?.budget);
  const catalogMin = Number(state?.extras?.catalogMinPrice);
  if (
    apartmentIntent
    && !state?.extras?.oobRoomsOffered
    && !state?.extras?.oobSharingDeclined
    && budget > 0
    && catalogMin > 0
    && budget < catalogMin
  ) {
    push({ dropArea, period: null, types: [10, 11], moveIn: null });
  }
  return steps;
}

/**
 * Type filters still unused on the OOB ladder.
 *
 * @param {import('./state.js').DialogState} state
 * @param {number[]|null|undefined} types
 * @param {object[]} catalog
 * @returns {number[][]}
 */
function oobRejectTypeSteps(state, types, catalog) {
  const current = Array.isArray(types) ? types.map(Number).filter((n) => Number.isFinite(n)) : [];
  if (current.some((code) => SHARING_TYPE_CODES.includes(code))) {
    if (current.length === 1 && current[0] === 10) return [[11], [10, 11]];
    if (current.length === 1 && current[0] === 11) return [[10], [10, 11]];
    return [];
  }
  const apt = current.filter((code) => APARTMENT_TYPE_CODES.includes(code));
  if (!apt.length) return [];
  const floor = Number(state?.extras?.oobTypeFloor);
  const start = Number.isFinite(floor) ? floor : Math.max(...apt);
  const ladder = [3, 2, 1, 0];
  const idx = ladder.indexOf(start);
  if (idx < 0) return [];
  const present = presentApartmentTypeCodes(catalog);
  return ladder.slice(idx + 1)
    .filter((code) => present.has(code))
    .map((code) => [code]);
}

/**
 * Offer payload for a ladder hit that used a changed stay and/or type.
 *
 * @param {EmptySearchLadderStep} step
 * @param {import('./state.js').DialogState} state
 * @param {{ apartments?: object[], count?: number }} hit
 * @returns {ReturnType<typeof probeEmptySearchFlex>|null}
 */
export function emptySearchLadderOffer(step, state, hit) {
  const apartments = Array.isArray(hit?.apartments) ? hit.apartments : [];
  if (!apartments.length) return null;
  const prices = apartments
    .map((row) => Number(row?.apartment?.priceForPeriod ?? row?.apartment?.price))
    .filter((n) => Number.isFinite(n) && n > 0);
  const minPrice = prices.length ? Math.min(...prices) : null;
  const typeChanged = Array.isArray(step?.types) && step.types.length
    && step.types.map(Number).join(',') !== (state.types || []).map(Number).join(',');
  const stayChanged = Number(step?.period) > 0 && Number(step.period) !== Number(state.period);
  const moveInChanged = Boolean(step?.moveIn)
    && calendarMoveInDate(step.moveIn) !== calendarMoveInDate(state.routingMoveInDate || state.savedMoveInDate);
  if (typeChanged) {
    return {
      kind: 'type',
      period: stayChanged ? Number(step.period) : null,
      moveIn: null,
      budget: null,
      types: step.types.map(Number),
      dropArea: Boolean(step.dropArea),
      count: apartments.length,
      minPrice,
    };
  }
  if (stayChanged) {
    return {
      kind: 'period',
      period: Number(step.period),
      moveIn: null,
      budget: null,
      types: null,
      dropArea: Boolean(step.dropArea),
      count: apartments.length,
      minPrice,
    };
  }
  if (moveInChanged) {
    return {
      kind: 'move_in',
      period: null,
      moveIn: calendarMoveInDate(step.moveIn),
      budget: null,
      types: null,
      dropArea: Boolean(step.dropArea),
      count: apartments.length,
      minPrice,
    };
  }
  return null;
}

/**
 * Stay length used for a unit quote while an offered stay change is still pending.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {number|null|undefined}
 */
export function offeredQuotePeriod(state) {
  const offered = state?.extras?.emptySearchOffered;
  if ((offered?.kind === 'period' || offered?.kind === 'type') && Number(offered.period) > 0) {
    return Number(offered.period);
  }
  return state?.period;
}

/**
 * Move-in used for a unit quote while an offered date change is still pending.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {string|null}
 */
export function offeredQuoteMoveIn(state) {
  const offered = state?.extras?.emptySearchOffered;
  if (offered?.kind === 'move_in' && offered.moveIn) return offered.moveIn;
  return searchMoveInDate(state);
}

/**
 * Catalog comment that states how an offered empty-search option differs from the request.
 *
 * @param {ReturnType<typeof probeEmptySearchFlex>} probe
 * @returns {string}
 */
export function emptySearchOfferComment(probe) {
  if (probe?.kind === 'period' && Number(probe.period) > 0) {
    return `Stay length is ${probe.period} months because nothing fits the requested stay.`;
  }
  if (probe?.kind === 'move_in' && probe.moveIn) {
    return `Move-in is ${probe.moveIn} because nothing fits the requested date.`;
  }
  if (probe?.kind === 'type') {
    const labels = (probe.types || []).map((code) => typeToLabel(code)).filter(Boolean).join(', ');
    const stayBit = Number(probe.period) > 0 ? ` Stay length is ${probe.period} months.` : '';
    return `Type is ${labels || 'another type'} because nothing fits the requested type.${stayBit}`;
  }
  if (probe?.kind === 'budget') {
    return 'Price is higher because nothing fits the requested budget.';
  }
  return '';
}

/**
 * Attach the offered-flex comment and mark the search result as an empty-search offer.
 *
 * @param {ReturnType<typeof searchApartments>} result
 * @param {ReturnType<typeof probeEmptySearchFlex>} probe
 * @returns {ReturnType<typeof searchApartments>}
 */
export function decorateEmptySearchOffer(result, probe) {
  const comment = emptySearchOfferComment(probe);
  for (const row of result?.apartments || []) {
    if (!row?.apartment || !comment) continue;
    const current = String(row.apartment.comment || '').trim();
    if (!current) row.apartment.comment = comment;
    else if (!current.includes(comment)) row.apartment.comment = `${current} ${comment}`;
  }
  if (result && typeof result === 'object') result.emptySearchOffer = probe;
  return result;
}

/**
 * Model instruction for closest options already found by an empty-search offer.
 *
 * @param {ReturnType<typeof probeEmptySearchFlex>} probe
 * @param {{ apartmentOnly?: boolean, wantedMoveIn?: string|null, originalPeriod?: number|null, budget?: number|null }} [ctx]
 * @returns {string}
 */
export function emptySearchOfferInstruction(probe, ctx = {}) {
  const apartmentNote = ctx.apartmentOnly
    ? 'Client asked for a whole apartment. List rooms only if the current search result already includes in-budget rooms.'
    : '';
  const priceBit = probe?.minPrice != null ? ` from ${probe.minPrice}` : '';
  let differ = 'List every returned option now.';
  if (probe?.kind === 'period') {
    const stay = ctx.originalPeriod != null && Number(ctx.originalPeriod) > 0
      ? `${ctx.originalPeriod} months`
      : 'the requested stay';
    differ = `Nothing fits stay ${stay}. These closest options are for ${probe.period} months${priceBit}. Open with: I can offer options with a different stay length. List every option with unit number, link, availableFrom, price and short description, then ask how the option looks. Do not ask permission before listing. Do not rewrite the saved stay until the client accepts.`;
  } else if (probe?.kind === 'move_in') {
    differ = `Nothing fits move-in ${ctx.wantedMoveIn || 'the requested date'}. These closest options are for move-in ${probe.moveIn}${priceBit}. Open with: I can offer options with a different move-in date. List every option with unit number, link, availableFrom, price and short description, then ask how the option looks. Do not ask permission before listing. Do not rewrite the saved move-in until the client accepts.`;
  } else if (probe?.kind === 'type') {
    const labels = (probe.types || []).map((code) => typeToLabel(code)).filter(Boolean).join(', ');
    differ = `Nothing fits the requested type. These closest options are ${labels || 'another type'}${priceBit}. Open with: I can offer options of another type. List every option with unit number, link, availableFrom, price and short description, then ask how the option looks. Do not ask permission before listing. Do not rewrite the saved type until the client accepts.`;
  } else if (probe?.kind === 'budget') {
    const closest = Number(probe.minPrice || probe.budget);
    const budget = Number(ctx.budget);
    const slight = budget > 0 && closest > 0 && closest <= budget * olBotConfig.search.slightOverBudget;
    differ = `Nothing fits the requested budget. These closest options start${priceBit || ` from ${probe.budget}`}. Open with: I can offer options ${slight ? 'slightly ' : ''}above your budget. List every option with unit number, link, availableFrom, price and short description, then ask how the option looks. Do not ask the client to raise the budget before they see the options. Do not rewrite the saved budget until the client accepts.`;
  }
  return [differ, apartmentNote].filter(Boolean).join(' ');
}

/**
 * Model instruction for the probed empty-search flex.
 *
 * @param {ReturnType<typeof probeEmptySearchFlex>} probe
 * @param {{ shown?: boolean, apartmentOnly?: boolean, wantedMoveIn?: string|null }} [ctx]
 * @returns {string}
 */
export function emptySearchProbeInstruction(probe, ctx = {}) {
  const apartmentNote = ctx.apartmentOnly
    ? 'Client asked for a whole apartment. List rooms only if the current search result already includes in-budget rooms.'
    : '';
  const shownNote = ctx.shown
    ? 'Options for this date were already offered. Do not say there are no free options for the client date.'
    : 'In make_answer first state clearly that nothing matched for their date.';
  if (!probe?.kind) {
    return [
      shownNote,
      'No stay/date/budget/type change opens catalog options.',
      'Say once that nothing fits, then hand off. Do not ask another flex. Do not repeat the same empty notice.',
      apartmentNote,
    ].filter(Boolean).join(' ');
  }
  const priceBit = probe.minPrice != null ? ` from ${probe.minPrice}` : '';
  let ask = '';
  if (probe.kind === 'period') {
    ask = `Catalog already has ${probe.count} option(s) if stay is ${probe.period} months${priceBit}. List those closest options now, say the stay length differs, and ask if that stay works. Do not ask permission before listing.`;
  } else if (probe.kind === 'move_in') {
    ask = `Catalog already has ${probe.count} option(s) if move-in is ${probe.moveIn}${priceBit}. List those closest options now, say the date differs, and ask if that date works. Do not ask permission before listing. Do not offer a later +1 month date.`;
  } else if (probe.kind === 'budget') {
    ask = `Catalog already has ${probe.count} option(s) from ${probe.budget}${priceBit}. Offer those closest options now and ask if they fit. Do not ask the client to raise the budget before they see the options.`;
  } else if (probe.kind === 'type') {
    const labels = (probe.types || []).map((code) => typeToLabel(code)).filter(Boolean).join(', ');
    ask = `Catalog already has ${probe.count} option(s) for ${labels || 'another type'}${priceBit}. List those closest options now, say the type differs, and ask if that type works. Do not ask permission before listing.`;
  }
  return [
    shownNote,
    ask,
    'Do not ask any other flex. Do not ask area. Do not rewrite the saved stay/date/type/budget until the client accepts.',
    apartmentNote,
    'Hand off only if no catalog change opens options, or a later search still fails after the client refused every proven alternative.',
  ].filter(Boolean).join(' ');
}

/**
 * Safety client text when the model returned an empty reply after not_found.
 *
 * @param {ReturnType<typeof probeEmptySearchFlex>|null|undefined} probe
 * @param {string} lang
 * @param {string} [currency]
 * @returns {string}
 */
export function emptySearchProbeSafetyText(probe, lang, currency = '') {
  const ru = lang === 'ru';
  const yue = lang === 'yue';
  const money = (n) => (currency ? `${n} ${currency}` : String(n));
  if (!probe?.kind) {
    if (ru) return 'Сейчас нет вариантов, которые подходят под эти даты и бюджет.';
    if (yue) return '而家冇符合呢啲日期同預算嘅選擇。';
    return 'I could not find options that fit these dates and budget right now.';
  }
  if (probe.kind === 'period') {
    if (ru) return `На эти даты и бюджет свободных вариантов нет. Ближайшие варианты в каталоге — при сроке ${probe.period} мес.${probe.minPrice != null ? ` от ${money(probe.minPrice)}` : ''}. Подойдёт такой срок?`;
    if (yue) return `呢啲日期同預算冇空房。目錄最近嘅選項要租 ${probe.period} 個月${probe.minPrice != null ? `，由 ${money(probe.minPrice)} 起` : ''}。呢個租期得唔得？`;
    return `No options fit these dates and budget. The closest catalog options need a ${probe.period}-month stay${probe.minPrice != null ? ` from ${money(probe.minPrice)}` : ''}. Would that stay work?`;
  }
  if (probe.kind === 'move_in') {
    if (ru) return `На вашу дату заезда свободных вариантов нет. Ближайшие варианты появляются при заезде до ${probe.moveIn}. Подойдёт эта дата?`;
    if (yue) return `你嘅入住日冇空房。最近嘅選項要 ${probe.moveIn} 入住。呢個日期得唔得？`;
    return `No options fit that move-in date. The closest options appear for move-in ${probe.moveIn}. Would that date work?`;
  }
  if (probe.kind === 'budget') {
    if (ru) return `По текущим параметрам в бюджете вариантов нет. Ближайшие варианты в каталоге от ${money(probe.budget)}. Подойдёт такой вариант?`;
    if (yue) return `而家預算冇合適選項。目錄最近嘅選項由 ${money(probe.budget)} 起。呢個得唔得？`;
    return `Nothing fits the current budget. The closest catalog options start from ${money(probe.budget)}. Would one of those work?`;
  }
  const labels = (probe.types || []).map((code) => typeToLabel(code)).filter(Boolean).join(', ');
  if (ru) return `На эти даты и бюджет свободных вариантов нет. Ближайшие варианты в каталоге — ${labels}. Подойдёт этот тип?`;
  if (yue) return `呢啲日期同預算冇空房。目錄最近嘅選項係 ${labels}。呢個類型得唔得？`;
  return `No options fit these dates and budget. The closest catalog options are ${labels}. Would that type work?`;
}

/**
 * Whether a client-facing empty-search question asks about the proven probe.
 *
 * @param {string} text
 * @param {ReturnType<typeof probeEmptySearchFlex>|null|undefined} probe
 * @returns {boolean}
 */
export function emptySearchAnswerMatchesProbe(text, probe) {
  const t = String(text || '');
  if (!probe?.kind) {
    return !(/\?/.test(t) && /(budget|бюджет|type|тип|move-?in|заезд|stay|срок|raise|увелич|area|район)/i.test(t));
  }
  const asksBudget = /budget|бюджет|raise|increase|увелич/i.test(t);
  const asksStayChange = /(?:stay|срок).{0,48}(?:\d+|longer|year|год)|(?:consider|change|instead|rather|can you|could you|можете|рассмотр).{0,40}(?:\d+\s*(?:months?|месяц)|stay|срок|year|год)|(?:\d+|twelve|12)[- ]month stay/i.test(t);
  const asksMoveInChange = /earlier|later|move in by|can you move|check-?in by|заезд до|заехать к|раньше|позже|другую дату|another date|change.{0,16}(?:date|move)/i.test(t);
  const asksTypeChange = /(?:consider|change|instead|rather|can you|можете|рассмотр).{0,32}(?:type|тип|studio|bedroom|ensuite|single|студи|спальн|комнат)|(?:studio|1\s*br|2\s*br|ensuite|single room)/i.test(t);
  const offersClosest = /option|вариант|from |от |fits?|подойд|see them|показать|closest|ближайш|tproduct/i.test(t);
  if (probe.kind === 'period') {
    return (asksStayChange || offersClosest) && !(asksBudget && !asksStayChange && !offersClosest);
  }
  if (probe.kind === 'move_in') {
    return asksMoveInChange || offersClosest;
  }
  if (probe.kind === 'budget') {
    return asksBudget || offersClosest;
  }
  return asksTypeChange || offersClosest;
}
