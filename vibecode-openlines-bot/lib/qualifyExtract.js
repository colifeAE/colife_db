import { chatCompletions } from './vibe.js';
import { areaDirectory, areaMentionSupported, matchAreasInText, resolveHandbookArea } from './handbook.js';
import {
  calendarMoveInDate,
  convertStatedBudget,
  extractStayUntilPeriod,
  extractStayWindow,
  statedBudgetCurrency,
  UNLIMITED_BUDGET,
} from './searchApartment.js';
import { apartmentTypeFromRooms } from './types.js';
import {
  finalizeClientMoveInExtract,
  moveInExtractFewShots,
  nearestUpcomingMoveInDate,
  parseMoveInExtractPayload,
  todayIso,
} from './moveInExtract.js';
import { applyClientIntent, emptyClientIntent, flagTrue, normalizeClientIntent } from './clientIntent.js';
const ALLOWED_TYPES = new Set([0, 1, 2, 3, 10, 11]);
const ALLOWED_RESIDENTS = new Set(['alone', 'couple', 'family', 'friends']);
const ALLOWED_CURRENCIES = new Set(['HKD', 'AED', 'USD']);
const ALLOWED_LEAD_INTENTS = new Set(['rental', 'tenant', 'recruiting', 'corporate', 'non_target']);
const ALLOWED_KB_QUESTIONS = new Set(['long_stay', 'whatsapp', 'discount']);

/** @type {((input: { text: string, today: string, previousDate: string|null }) => Promise<object|string|null>|object|string|null)|null} */
let qualifyHook = null;

/** @type {((input: { text: string }) => Promise<object|null>|object|null)|null} */
let kbQuestionConfirmHook = null;

/** @type {((input: { text: string }) => Promise<object|null>|object|null)|null} */
let allOptionsConfirmHook = null;

/** @type {((input: { text: string }) => Promise<object|null>|object|null)|null} */
let bookingConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let moreOptionsConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let operatorConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let endConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let tenantConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let offerRejectConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let sharingAcceptConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let affirmativeConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let negativeConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let flexAcceptConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let flexRejectConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let shortTermAcceptConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null, claimed?: string|null }) => Promise<object|null>|object|null)|null} */
let leadIntentConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let offerRejectReasonConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let housingRoomConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null, claimed?: number|null }) => Promise<object|null>|object|null)|null} */
let guestsConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let wholeApartmentConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let housingBothConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let qualifyRefusalConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let greetingOnlyConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let imageMentionConfirmHook = null;

/** @type {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} */
let areaFlexibleConfirmHook = null;

/**
 * @typedef {object} QualifyExtractResult
 * @property {string|null} moveInDate
 * @property {string|null} moveInWindowEnd
 * @property {number|null} budget
 * @property {string|null} budgetCurrency
 * @property {boolean} unlimitedBudget
 * @property {number|null} listingPrice
 * @property {number|null} periodMonths
 * @property {number[]} types
 * @property {boolean} housingBoth
 * @property {boolean} housingRoom
 * @property {boolean} wholeApartment
 * @property {string[]} area
 * @property {string|null} residents
 * @property {number|null} guests
 * @property {string|null} leadIntent
 * @property {boolean} shortTermAccept
 * @property {ReturnType<typeof emptyClientIntent>} clientIntent
 * @property {number} credits
 */

/**
 * @param {((input: { text: string, today: string, previousDate: string|null }) => Promise<object|string|null>|object|string|null)|null} hook
 * @returns {void}
 */
export function setQualifyExtractTestHook(hook) {
  qualifyHook = hook;
}

/**
 * @param {((input: { text: string }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setKbQuestionConfirmTestHook(hook) {
  kbQuestionConfirmHook = hook;
}

/**
 * @param {((input: { text: string }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setAllOptionsConfirmTestHook(hook) {
  allOptionsConfirmHook = hook;
}

/**
 * @param {((input: { text: string }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setBookingConfirmTestHook(hook) {
  bookingConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setMoreOptionsConfirmTestHook(hook) {
  moreOptionsConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setOperatorConfirmTestHook(hook) {
  operatorConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setEndConfirmTestHook(hook) {
  endConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setTenantConfirmTestHook(hook) {
  tenantConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setOfferRejectConfirmTestHook(hook) {
  offerRejectConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setSharingAcceptConfirmTestHook(hook) {
  sharingAcceptConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setAffirmativeConfirmTestHook(hook) {
  affirmativeConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setNegativeConfirmTestHook(hook) {
  negativeConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setFlexAcceptConfirmTestHook(hook) {
  flexAcceptConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setFlexRejectConfirmTestHook(hook) {
  flexRejectConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setShortTermAcceptConfirmTestHook(hook) {
  shortTermAcceptConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null, claimed?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setLeadIntentConfirmTestHook(hook) {
  leadIntentConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setOfferRejectReasonConfirmTestHook(hook) {
  offerRejectReasonConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setHousingRoomConfirmTestHook(hook) {
  housingRoomConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null, claimed?: number|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setGuestsConfirmTestHook(hook) {
  guestsConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setWholeApartmentConfirmTestHook(hook) {
  wholeApartmentConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setHousingBothConfirmTestHook(hook) {
  housingBothConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setQualifyRefusalConfirmTestHook(hook) {
  qualifyRefusalConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setGreetingOnlyConfirmTestHook(hook) {
  greetingOnlyConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setImageMentionConfirmTestHook(hook) {
  imageMentionConfirmHook = hook;
}

/**
 * @param {((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null} hook
 * @returns {void}
 */
export function setAreaFlexibleConfirmTestHook(hook) {
  areaFlexibleConfirmHook = hook;
}

/**
 * @returns {QualifyExtractResult}
 */
function emptyQualifyExtract() {
  return {
    moveInDate: null,
    moveInWindowEnd: null,
    budget: null,
    budgetCurrency: null,
    unlimitedBudget: false,
    listingPrice: null,
    periodMonths: null,
    types: [],
    housingBoth: false,
    housingRoom: false,
    wholeApartment: false,
    area: [],
    residents: null,
    guests: null,
    leadIntent: null,
    shortTermAccept: false,
    clientIntent: emptyClientIntent(),
    credits: 0,
  };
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
 * @param {string} raw
 * @returns {object|null}
 */
export function parseQualifyExtractPayload(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  for (let end = text.length - 1; end >= 0; end -= 1) {
    if (text[end] !== '}') continue;
    let depth = 0;
    for (let i = end; i >= 0; i -= 1) {
      const ch = text[i];
      if (ch === '}') depth += 1;
      else if (ch === '{') {
        depth -= 1;
        if (depth === 0) {
          try {
            const parsed = JSON.parse(text.slice(i, end + 1));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
          } catch {
            break;
          }
        }
      }
    }
  }
  return null;
}

/**
 * @param {string} text
 * @returns {boolean}
 */
export function clientMarkedBudget(text) {
  return /hkd|aed|usd|hk\$|us\$|\$|дирхам|дерхам|дирхем|доллар|dollar|бюджет|budget|\bmax\b|under|до/i.test(
    String(text || ''),
  );
}

/**
 * Amount the client wrote, excluding unmarked years 2000-2100.
 *
 * @param {string} text
 * @param {unknown} rawAmount
 * @returns {number|null}
 */
function validatedClientAmount(text, rawAmount) {
  const amount = Number(rawAmount);
  if (!Number.isFinite(amount) || amount < 1000 || amount >= UNLIMITED_BUDGET) return null;
  if (amount >= 2000 && amount <= 2100 && !clientMarkedBudget(text)) return null;
  if (!clientTextHasAmount(text, amount)) return null;
  return Math.round(amount);
}

/**
 * Bare advertised amount such as "9400 hkd".
 *
 * @param {string} text
 * @returns {number|null}
 */
function amountFromBareMoneyText(text) {
  const raw = String(text || '').trim();
  if (!/^(?:hkd|hk\$|\$)?\s*\d{3,6}(?:[.,]\d+)?\s*(?:hkd|hk\$|\$)?$/i.test(raw.replace(/,/g, ''))) {
    return null;
  }
  const hit = raw.replace(/,/g, '').match(/(\d{3,6}(?:\.\d+)?)/);
  if (!hit) return null;
  const amount = Math.round(Number(hit[1]));
  return Number.isFinite(amount) ? amount : null;
}

/**
 * True when the client named a catalog starting price, not a specific listing.
 *
 * @param {string} text
 * @returns {boolean}
 */
function catalogStartingFromAmount(text) {
  const t = String(text || '');
  const hit = t.match(/\b(?:apartments?|units?|rooms?|studios?|listings?|properties)\s+from\s+(?:hkd|hk\$|\$)?\s*([\d,]+)/i)
    || t.match(/\bfrom\s+(?:hkd|hk\$|\$)\s*([\d,]+)/i)
    || t.match(/\bfrom\s+([\d,]+)\s*(?:hkd|hk\$)/i)
    || t.match(/從\s*([\d,]+)/)
    || t.match(/от\s+([\d,]+)\s*(?:hkd|гонконг)/i);
  if (!hit) return false;
  const amount = Number(String(hit[1] || '').replace(/,/g, ''));
  return Number.isFinite(amount) && amount >= 1000;
}

/**
 * Amount-only reply after a listing or unit-detail question is a listing price.
 *
 * @param {string} text
 * @param {{ previousBotText?: string|null, previousClientText?: string|null }} [opts]
 * @returns {boolean}
 */
function listingAmountFollowup(text, opts = {}) {
  if (amountFromBareMoneyText(text) == null) return false;
  const previousBot = String(opts.previousBotText || '');
  if (/\b(?:budget|бюджет)\b/i.test(previousBot) || /預算|预算/.test(previousBot)) return false;
  const previous = `${previousBot}\n${String(opts.previousClientText || '')}`;
  return /\b(?:sq\.?\s*ft|square|washroom|bathroom|listing|posting|unit|apartment)\b/i.test(previous)
    || /面積|呎|廁|單位|公寓/.test(previous);
}

/**
 * @param {string} text
 * @param {number} amount
 * @returns {boolean}
 */
export function clientTextHasAmount(text, amount) {
  const n = Math.round(Number(amount));
  if (!Number.isFinite(n) || n <= 0) return false;
  const raw = String(text || '');
  const compact = raw.replace(/[\s,]/g, '');
  if (new RegExp(`(?:^|[^\\d])${n}(?:[^\\d]|$)`).test(compact)) return true;
  const kMatch = raw.match(/(\d+(?:[.,]\d+)?)\s*k\b/i);
  if (kMatch) {
    const fromK = Math.round(Number.parseFloat(kMatch[1].replace(',', '.')) * 1000);
    if (fromK === n) return true;
  }
  if (n % 1000 === 0) {
    const thousands = n / 1000;
    const kRe = new RegExp(`(?:^|[^\\d])${String(thousands).replace('.', '[.,]')}\\s*k\\b`, 'i');
    if (kRe.test(raw)) return true;
  }
  return false;
}

/**
 * @param {unknown} raw
 * @returns {number[]}
 */
export function normalizeQualifyTypes(raw) {
  const list = Array.isArray(raw) ? raw : (raw == null || raw === '' ? [] : [raw]);
  /** @type {number[]} */
  const types = [];
  for (const item of list) {
    if (item == null || item === '') continue;
    const asNumber = Number(item);
    if (ALLOWED_TYPES.has(asNumber)) {
      if (!types.includes(asNumber)) types.push(asNumber);
      continue;
    }
    const label = String(item).toLowerCase();
    let code = null;
    if (/\bensuite\b/.test(label)) code = 11;
    else if (/\bsingle\b/.test(label)) code = 10;
    else if (/\bstudio\b|студи/.test(label)) code = 0;
    else if (/\b3\b/.test(label) && /br|bed|комнат/.test(label)) code = 3;
    else if (/\b2\b/.test(label) && /br|bed|комнат/.test(label)) code = 2;
    else if (/\b1\b/.test(label) && /br|bed|комнат/.test(label)) code = 1;
    if (code != null && !types.includes(code)) types.push(code);
  }
  return types;
}

/**
 * Deposit length is stripped before stay checks.
 *
 * @param {string} text
 * @returns {string}
 */
function stripDepositStayText(text) {
  return String(text || '')
    .replace(/\b(?:one|a|\d+)\s*-?\s*months?\s+(?:security\s+)?deposit\b/gi, ' ')
    .replace(/\b(?:security\s+)?deposit\s+(?:of\s+)?(?:one|a|\d+)\s*-?\s*months?\b/gi, ' ')
    .replace(/\bдепозит\w*\s+(?:в\s+размере\s+)?\d+\s*месяц\w*/gi, ' ')
    .replace(/\b\d+\s*месяц\w*\s+депозит\w*/gi, ' ');
}

/**
 * Explicit stay numbers the model must match when the client wrote them.
 *
 * @param {string} text
 * @returns {number[]}
 */
export function namedStayPeriods(text) {
  const t = stripDepositStayText(text);
  /** @type {number[]} */
  const periods = [];
  const add = (value) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return;
    if (!periods.some((row) => Math.abs(row - n) < 0.051)) periods.push(n);
  };
  const stayWindow = extractStayWindow(t);
  if (stayWindow) add(stayWindow.period);
  const weeks = t.match(/(?:for|на|сроком)?\s*(\d+(?:[.,]\d+)?)\s*(?:weeks?|недел\p{L}*)/iu);
  if (weeks) add(Number.parseFloat(String(weeks[1]).replace(',', '.')) / 4);
  const frac = t.match(/(?<![\d.])(\d+[.,]\d+)\s*(?:month|months|мес|месяц)/i);
  if (frac) add(Number.parseFloat(frac[1].replace(',', '.')));
  const months = t.match(/(?<![\d.,])(\d+)\s*(?:month|months|мес|месяц)/i);
  if (months) add(Number.parseInt(months[1], 10));
  const cnMonths = t.match(/(?<![\d.,])(\d+)\s*個\s*月/);
  if (cnMonths) add(Number.parseInt(cnMonths[1], 10));
  const range = t.match(/(?<![\d.])(\d+)\s*[-–—]\s*(\d+)\s*(?:month|months|мес|месяц)/i);
  if (range) add(Number.parseInt(range[2], 10));
  return periods;
}

/**
 * Accept a model stay unless a hard veto fires or a written number disagrees.
 *
 * @param {string} text
 * @param {number} period
 * @returns {boolean}
 */
export function clientPeriodAllowed(text, period) {
  const p = Number(period);
  if (!Number.isFinite(p) || p <= 0 || p > 24) return false;
  const raw = String(text || '');
  const stripped = stripDepositStayText(raw);
  const delayOnly = /(?:^|[^\p{L}\p{N}])(?:in|через)\s+(?:about|approximately|approx\.?|roughly|~|примерно|около)?\s*\d+(?:[.,]\d+)?\s*(?:months?|мес|месяц)/iu.test(stripped)
    && !/(?:for|stay|на\s+срок|аренд|прожив|months?\s+stay)/i.test(stripped);
  if (delayOnly) return false;
  if (
    p === 12
    && /(?:\b(?:this|next|last)\s+year\b|明年|下年)/i.test(raw)
    && !/(?:for\s+(?:a\s+|one\s+|1\s+)?year\b|\ba\s+year\b|\bone\s+year\b|на\s+год|год\s+аренд|\b12\s*months?\b|一年)/i.test(stripped)
  ) {
    return false;
  }
  const named = namedStayPeriods(raw);
  if (named.length && !named.some((n) => Math.abs(n - p) < 0.051)) return false;
  if (!named.length && stripped !== raw) return false;
  return true;
}

/**
 * @param {number} guests
 * @returns {string|null}
 */
function residentsFromGuests(guests) {
  const n = Number(guests);
  if (!Number.isInteger(n) || n < 1 || n > 20) return null;
  if (n === 1) return 'alone';
  if (n === 2) return 'couple';
  return 'friends';
}

/**
 * Drop model fields that the client text and catalog rules do not support.
 *
 * @param {string} text
 * @param {object|null|undefined} raw
 * @param {{
 *   botId?: number|null,
 *   portalId?: number|null,
 *   shortTermNoticeSent?: boolean,
 *   previousDate?: string|null,
 *   previousBotText?: string|null,
 *   previousClientText?: string|null,
 * }} [opts]
 * @returns {Omit<QualifyExtractResult, 'moveInDate'|'moveInWindowEnd'|'credits'>}
 */
export function validateClientQualifyExtract(text, raw, opts = {}) {
  const payload = raw && typeof raw === 'object' ? raw : {};
  const result = {
    budget: null,
    budgetCurrency: null,
    unlimitedBudget: false,
    listingPrice: null,
    periodMonths: null,
    types: [],
    housingBoth: false,
    housingRoom: false,
    wholeApartment: false,
    area: [],
    residents: null,
    guests: null,
    leadIntent: null,
    shortTermAccept: false,
    clientIntent: emptyClientIntent(),
  };
  result.listingPrice = validatedClientAmount(text, payload.listing_price ?? payload.listingPrice);
  if (catalogStartingFromAmount(text)) {
    result.listingPrice = null;
  }
  if (listingAmountFollowup(text, opts) && !catalogStartingFromAmount(text)) {
    const listed = validatedClientAmount(text, amountFromBareMoneyText(text));
    if (listed != null) {
      result.listingPrice = listed;
      result.budget = null;
      result.budgetCurrency = statedBudgetCurrency(text);
    }
  } else if (payload.unlimited_budget === true || payload.unlimitedBudget === true) {
    result.unlimitedBudget = true;
    result.budget = UNLIMITED_BUDGET;
  } else {
    const amount = validatedClientAmount(text, payload.budget);
    if (
      amount != null
      && amount !== result.listingPrice
      && !(catalogStartingFromAmount(text) && !/\b(?:budget|бюджет)\b/i.test(text) && !/預算|预算/.test(text))
    ) {
      const modelCurrency = String(payload.budget_currency || payload.budgetCurrency || '').toUpperCase();
      const textCurrency = statedBudgetCurrency(text);
      const currency = textCurrency
        || (ALLOWED_CURRENCIES.has(modelCurrency) ? modelCurrency : null);
      result.budget = amount;
      result.budgetCurrency = currency;
    }
  }
  const period = Number(payload.period_months ?? payload.periodMonths);
  if (clientPeriodAllowed(text, period)) {
    result.periodMonths = period;
  } else {
    const stayWindow = extractStayWindow(text);
    if (stayWindow && clientPeriodAllowed(text, stayWindow.period)) {
      result.periodMonths = stayWindow.period;
    } else {
      const stayUntil = extractStayUntilPeriod(text, opts.previousDate);
      if (stayUntil) result.periodMonths = stayUntil;
    }
  }
  const types = normalizeQualifyTypes(payload.types);
  const apartmentTypes = types.filter((code) => code >= 0 && code <= 3);
  const sharingTypes = types.filter((code) => code === 10 || code === 11);
  if (payload.housing_both === true || payload.housingBoth === true || (apartmentTypes.length && sharingTypes.length)) {
    result.housingBoth = true;
    result.types = [];
  } else {
    result.types = types;
    if (payload.housing_room === true || payload.housingRoom === true || sharingTypes.length) {
      result.housingRoom = true;
    }
    if (
      payload.whole_apartment === true
      || payload.wholeApartment === true
      || (apartmentTypes.length > 0 && !sharingTypes.length)
    ) {
      result.wholeApartment = true;
    }
  }
  const botId = opts.botId ?? null;
  const portalId = opts.portalId ?? null;
  /** @type {string[]} */
  const namedAreas = [];
  const pushArea = (value) => {
    const name = String(value || '').trim();
    if (!name) return;
    if (!namedAreas.some((row) => row.toLowerCase() === name.toLowerCase())) namedAreas.push(name);
  };
  const modelAreas = Array.isArray(payload.area) ? payload.area : [];
  for (const item of modelAreas) {
    const canonical = resolveHandbookArea(item, botId, portalId);
    if (canonical && areaMentionSupported(text, canonical, botId, portalId)) pushArea(canonical);
  }
  for (const item of matchAreasInText(text, botId, portalId)) pushArea(item);
  if (namedAreas.length) result.area = namedAreas;
  const residents = String(payload.residents || '').toLowerCase();
  if (ALLOWED_RESIDENTS.has(residents)) {
    result.residents = residents;
  }
  const guests = Number(payload.guests);
  if (Number.isInteger(guests) && guests >= 1 && guests <= 20) {
    result.guests = guests;
    if (!result.residents) result.residents = residentsFromGuests(guests);
  }
  const leadIntent = String(payload.lead_intent || payload.leadIntent || '').toLowerCase();
  if (ALLOWED_LEAD_INTENTS.has(leadIntent)) {
    result.leadIntent = leadIntent;
  }
  if (
    (payload.short_term_accept === true || payload.shortTermAccept === true)
    && opts.shortTermNoticeSent
  ) {
    result.shortTermAccept = true;
  }
  const intentSource = payload.client_intent && typeof payload.client_intent === 'object'
    ? payload.client_intent
    : (payload.clientIntent && typeof payload.clientIntent === 'object' ? payload.clientIntent : payload);
  result.clientIntent = normalizeClientIntent(intentSource);
  result.clientIntent.kbQuestion = null;
  if (
    result.clientIntent.qualifyRefusal
    && (
      result.budget != null
      || result.periodMonths != null
      || result.types.length
      || result.housingBoth
      || result.housingRoom
      || result.wholeApartment
      || result.area.length
      || result.residents
      || result.guests
      || result.listingPrice != null
    )
  ) {
    result.clientIntent.qualifyRefusal = false;
  }
  return result;
}

/**
 * Write only validated qualify slots. Null leaves the saved value.
 *
 * @param {import('./state.js').DialogState} state
 * @param {Partial<QualifyExtractResult>|null|undefined} extracted
 * @returns {void}
 */
export function applyClientQualifyExtract(state, extracted) {
  if (!state || !extracted) return;
  state.extras = state.extras || {};
  const rentalLocked = state.extras.leadIntent === 'rental'
    || Boolean(state.routingMoveInDate || state.savedMoveInDate)
    || Number(state.budget) > 0
    || Number(state.period) > 0
    || Boolean(state.apartmentType)
    || (Array.isArray(state.shownLinks) && state.shownLinks.length > 0);
  if (extracted.unlimitedBudget) {
    state.budget = UNLIMITED_BUDGET;
  } else if (extracted.budget != null && Number(extracted.budget) > 0) {
    const converted = convertStatedBudget(
      Number(extracted.budget),
      extracted.budgetCurrency || null,
      state.extras?.currency || null,
    );
    if (converted != null && converted > 0) state.budget = converted;
  }
  if (extracted.periodMonths != null && Number(extracted.periodMonths) > 0) {
    state.period = Number(extracted.periodMonths);
  }
  if (extracted.housingBoth) {
    state.extras.housingBoth = true;
    state.apartmentType = 'apartment';
    state.types = [];
  } else if (Array.isArray(extracted.types) && extracted.types.length) {
    state.types = extracted.types.map(Number).filter((n) => ALLOWED_TYPES.has(n));
    if (state.types.length) {
      state.apartmentType = extracted.types.length > 1 && extracted.wholeApartment
        ? 'apartment'
        : apartmentTypeFromRooms(state.types[0]);
      state.extras.housingBoth = false;
    }
  } else if (extracted.housingRoom) {
    const keepApartment = (state.shownLinks || []).length > 0
      && (
        state.apartmentType === 'apartment'
        || (Array.isArray(state.types) && state.types.some((code) => Number(code) >= 0 && Number(code) <= 3))
      )
      && !extracted.clientIntent?.sharingAccept;
    if (!keepApartment) {
      state.apartmentType = 'room';
      state.types = [];
      state.extras.housingBoth = false;
    }
  } else if (extracted.wholeApartment) {
    const savedApartmentTypes = Array.isArray(state.types)
      && state.types.some((code) => Number(code) >= 0 && Number(code) <= 3);
    state.apartmentType = 'apartment';
    if (!savedApartmentTypes) state.types = [];
    state.extras.housingBoth = false;
  }
  if (
    extracted.wholeApartment
    && !extracted.housingBoth
    && !extracted.housingRoom
    && (state.extras.oobRoomsOffered || state.extras.oobSharingAsked)
  ) {
    state.extras.oobSharingDeclined = true;
  }
  if (Array.isArray(extracted.area) && extracted.area.length) {
    state.area = extracted.area.map(String);
  }
  if (extracted.residents) state.residents = String(extracted.residents);
  if (extracted.guests != null && Number(extracted.guests) > 0) {
    state.extras.guests = Number(extracted.guests);
  }
  if (extracted.leadIntent) {
    const nextIntent = String(extracted.leadIntent);
    if (!(nextIntent === 'non_target' && rentalLocked)) {
      state.extras.leadIntent = nextIntent;
    }
  }
  state.extras.shortTermAcceptThisTurn = Boolean(extracted.shortTermAccept);
  if (
    extracted.shortTermAccept
    && (
      state.extras.shortTermNoticeSent
      || state.activeScenario === 'short_term'
      || state.category === 'short_term'
    )
  ) {
    if (!(Number(state.period) >= 1)) state.period = 1;
    state.extras.shortTermAccepted = true;
  }
  if (extracted.clientIntent) {
    applyClientIntent(state, { ...extracted.clientIntent, kbQuestion: null });
  }
}

/**
 * @param {object|string|null|undefined} hooked
 * @param {string} text
 * @param {{ botId?: number|null, portalId?: number|null }} opts
 * @returns {QualifyExtractResult}
 */
function finalizeQualifyHook(hooked, text, opts) {
  const empty = emptyQualifyExtract();
  if (hooked == null || hooked === '') return empty;
  if (typeof hooked === 'string') {
    const finalized = finalizeClientMoveInExtract(
      text,
      nearestUpcomingMoveInDate(calendarMoveInDate(hooked), text),
    );
    return { ...empty, ...finalized };
  }
  const dateRaw = Object.prototype.hasOwnProperty.call(hooked, 'move_in_date')
    || Object.prototype.hasOwnProperty.call(hooked, 'moveInDate')
    ? (hooked.move_in_date ?? hooked.moveInDate)
    : null;
  const finalized = finalizeClientMoveInExtract(
    text,
    nearestUpcomingMoveInDate(calendarMoveInDate(dateRaw), text),
  );
  const qualify = validateClientQualifyExtract(text, hooked, opts);
  return {
    ...empty,
    ...finalized,
    ...qualify,
  };
}

/**
 * Combined few-shots keep the date examples and add qualify JSON keys.
 *
 * @param {string} today
 * @returns {Array<{ role: 'user'|'assistant', content: string }>}
 */
function qualifyExtractFewShots(today) {
  return moveInExtractFewShots(today).map((shot) => {
    if (shot.role !== 'assistant') return shot;
    try {
      const parsed = JSON.parse(shot.content);
      return {
        role: 'assistant',
        content: JSON.stringify({
          move_in_date: parsed.move_in_date ?? null,
          budget: null,
          budget_currency: null,
          unlimited_budget: false,
          listing_price: null,
          period_months: null,
          types: [],
          housing_both: false,
          area: [],
          residents: null,
          guests: null,
          lead_intent: null,
        }),
      };
    } catch {
      return shot;
    }
  }).concat([
    {
      role: 'user',
      content: '1 bedroom for 3 months budget 12000 HKD in JVC, just me',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: 12000,
        budget_currency: 'HKD',
        unlimited_budget: false,
        listing_price: null,
        period_months: 3,
        types: [1],
        housing_both: false,
        area: ['JVC'],
        residents: 'alone',
        guests: 1,
        lead_intent: 'rental',
      }),
    },
    {
      role: 'user',
      content: 'I leave in 2027',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: null,
        budget_currency: null,
        unlimited_budget: false,
        listing_price: null,
        period_months: null,
        types: [],
        housing_both: false,
        area: [],
        residents: null,
        guests: null,
        lead_intent: null,
      }),
    },
    {
      role: 'user',
      content: 'interested in the listing that i commented on the $8400 property',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: null,
        budget_currency: null,
        unlimited_budget: false,
        listing_price: 8400,
        period_months: null,
        types: [],
        housing_both: false,
        area: [],
        residents: null,
        guests: null,
        lead_intent: null,
      }),
    },
    {
      role: 'user',
      content: 'hi 請問你地呢個8900hkd仲有無得租？',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: null,
        budget_currency: null,
        unlimited_budget: false,
        listing_price: 8900,
        period_months: null,
        types: [],
        housing_both: false,
        area: [],
        residents: null,
        guests: null,
        lead_intent: null,
      }),
    },
    {
      role: 'user',
      content: 'apartments from 8,400hkd I am moving on February 13',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: null,
        budget_currency: null,
        unlimited_budget: false,
        listing_price: null,
        period_months: null,
        types: [],
        housing_both: false,
        area: [],
        residents: null,
        guests: null,
        lead_intent: null,
      }),
    },
    {
      role: 'user',
      content: '$8000 per month?',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: 8000,
        budget_currency: null,
        unlimited_budget: false,
        listing_price: null,
        period_months: null,
        types: [],
        housing_both: false,
        area: [],
        residents: null,
        guests: null,
        lead_intent: null,
      }),
    },
    {
      role: 'user',
      content: 'budget 8400 HKD',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: 8400,
        budget_currency: 'HKD',
        unlimited_budget: false,
        listing_price: null,
        period_months: null,
        types: [],
        housing_both: false,
        area: [],
        residents: null,
        guests: null,
        lead_intent: null,
      }),
    },
    {
      role: 'user',
      content: '如果ok的話我地應該會租一年以上',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: null,
        budget_currency: null,
        unlimited_budget: false,
        listing_price: null,
        period_months: 12,
        types: [],
        housing_both: false,
        housing_room: false,
        whole_apartment: false,
        area: [],
        residents: null,
        guests: null,
        lead_intent: 'rental',
      }),
    },
    {
      role: 'user',
      content: '我地兩個人想租套房',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: null,
        budget_currency: null,
        unlimited_budget: false,
        listing_price: null,
        period_months: null,
        types: [11],
        housing_both: false,
        housing_room: true,
        whole_apartment: false,
        area: [],
        residents: 'couple',
        guests: 2,
        lead_intent: 'rental',
      }),
    },
    {
      role: 'user',
      content: 'Я уже живу в вашей квартире, поломка — течёт вода',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: null,
        budget_currency: null,
        unlimited_budget: false,
        listing_price: null,
        period_months: null,
        types: [],
        housing_both: false,
        housing_room: false,
        whole_apartment: false,
        area: [],
        residents: null,
        guests: null,
        lead_intent: 'tenant',
      }),
    },
    {
      role: 'user',
      content: '>>In the meantime, our support team is working on the issue and will confirm a date and time to fix it shortly. Would it be possible for us to come by for two quick viewings: today at 4:30 pm and tomorrow at 3:00 pm?\nToday is not possible. Let\'s do another day',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: null,
        budget_currency: null,
        unlimited_budget: false,
        listing_price: null,
        period_months: null,
        types: [],
        housing_both: false,
        housing_room: false,
        whole_apartment: false,
        area: [],
        residents: null,
        guests: null,
        lead_intent: 'rental',
        wants_booking: false,
      }),
    },
    {
      role: 'user',
      content: 'Hello, any job vacancies?',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: null,
        budget_currency: null,
        unlimited_budget: false,
        listing_price: null,
        period_months: null,
        types: [],
        housing_both: false,
        housing_room: false,
        whole_apartment: false,
        area: [],
        residents: null,
        guests: null,
        lead_intent: 'recruiting',
      }),
    },
    {
      role: 'user',
      content: 'Previous bot message: The minimum stay at Colife Hong Kong is 30 days. Are you open to staying 30 days or longer?\nClient: Yes I am',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: null,
        budget_currency: null,
        unlimited_budget: false,
        listing_price: null,
        period_months: null,
        types: [],
        housing_both: false,
        housing_room: false,
        whole_apartment: false,
        area: [],
        residents: null,
        guests: null,
        lead_intent: 'rental',
        short_term_accept: true,
      }),
    },
    {
      role: 'user',
      content: 'I am looking for a long-term apartment located in Central. And I would like to start from January.',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: null,
        budget_currency: null,
        unlimited_budget: false,
        listing_price: null,
        period_months: 12,
        types: [0, 1, 2, 3],
        housing_both: false,
        housing_room: false,
        whole_apartment: true,
        area: ['Central'],
        residents: null,
        guests: null,
        lead_intent: 'rental',
      }),
    },
    {
      role: 'user',
      content: 'May I check if the bathroom is private or shared?',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: null,
        budget_currency: null,
        unlimited_budget: false,
        listing_price: null,
        period_months: null,
        types: [],
        housing_both: false,
        housing_room: false,
        whole_apartment: false,
        area: [],
        residents: null,
        guests: null,
        lead_intent: 'rental',
        kb_question: null,
      }),
    },
    {
      role: 'user',
      content: '可以長租嗎',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: null,
        budget_currency: null,
        unlimited_budget: false,
        listing_price: null,
        period_months: null,
        types: [],
        housing_both: false,
        housing_room: false,
        whole_apartment: false,
        area: [],
        residents: null,
        guests: null,
        lead_intent: 'rental',
        kb_question: 'long_stay',
      }),
    },
    {
      role: 'user',
      content: 'Are there full apartments available or just rooms?',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: null,
        budget_currency: null,
        unlimited_budget: false,
        listing_price: null,
        period_months: null,
        types: [],
        housing_both: false,
        housing_room: false,
        whole_apartment: false,
        area: [],
        residents: null,
        guests: null,
        lead_intent: 'rental',
      }),
    },
    {
      role: 'user',
      content: 'Can I stay long-term?',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: null,
        budget_currency: null,
        unlimited_budget: false,
        listing_price: null,
        period_months: null,
        types: [],
        housing_both: false,
        housing_room: false,
        whole_apartment: false,
        area: [],
        residents: null,
        guests: null,
        lead_intent: 'rental',
        kb_question: 'long_stay',
      }),
    },
    {
      role: 'user',
      content: 'What is the minimum stay?',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: null,
        budget_currency: null,
        unlimited_budget: false,
        listing_price: null,
        period_months: null,
        types: [],
        housing_both: false,
        housing_room: false,
        whole_apartment: false,
        area: [],
        residents: null,
        guests: null,
        lead_intent: 'rental',
        kb_question: null,
        all_options: false,
      }),
    },
    {
      role: 'user',
      content: 'Previous bot message: Here are some options within your budget.\nClient: Will check all',
    },
    {
      role: 'assistant',
      content: JSON.stringify({
        move_in_date: null,
        budget: null,
        budget_currency: null,
        unlimited_budget: false,
        listing_price: null,
        period_months: null,
        types: [],
        housing_both: false,
        housing_room: false,
        whole_apartment: false,
        area: [],
        residents: null,
        guests: null,
        lead_intent: 'rental',
        kb_question: null,
        all_options: false,
      }),
    },
  ]);
}

/**
 * Confirm a claimed knowledge-base question against the client message.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 * }} input
 * @returns {Promise<{ kbQuestion: 'long_stay'|'whatsapp'|'discount'|null, statesOwnStay: boolean, credits: number }>}
 */
export async function confirmClientKbQuestion(input) {
  const text = String(input?.text || '').trim();
  if (!text) return { kbQuestion: null, statesOwnStay: false, credits: 0 };
  if (kbQuestionConfirmHook) {
    const hooked = await kbQuestionConfirmHook({ text });
    const payload = hooked && typeof hooked === 'object' ? hooked : {};
    const kbQuestion = String(payload.kb_question ?? payload.kbQuestion ?? '').toLowerCase();
    return {
      kbQuestion: ALLOWED_KB_QUESTIONS.has(kbQuestion) ? kbQuestion : null,
      statesOwnStay: payload.states_own_stay === true || payload.statesOwnStay === true,
      credits: 0,
    };
  }
  const apiKey = String(input?.apiKey || '').trim();
  const model = String(input?.model || '').trim();
  if (!apiKey || !model) {
    throw new Error('kb_question_confirm_config_missing');
  }
  const completion = await chatCompletions(apiKey, {
    model,
    temperature: 0,
    messages: [
      {
        role: 'system',
        content: [
          'Classify whether this client message asks a knowledge-base question.',
          'Return JSON only with keys kb_question and states_own_stay.',
          'kb_question is long_stay only when the client asks whether a long-term stay is allowed, or whether they can stay long-term or for a year.',
          'A question about the minimum stay, the shortest stay, or whether a short stay such as 2 weeks is allowed is not long_stay.',
          'kb_question is whatsapp only when the client asks for WhatsApp or another phone contact.',
          'kb_question is discount only when the client asks about a discount or promo.',
          'Any other question is null, including bathroom, sharing, location, pets, furniture, or another amenity.',
          'A statement that the client wants a long-term stay is not kb_question.',
          'states_own_stay is true only when the client names their own stay length, otherwise false.',
        ].join(' '),
      },
      {
        role: 'user',
        content: 'May I check if the bathroom is private or shared?',
      },
      {
        role: 'assistant',
        content: '{"kb_question":null,"states_own_stay":false}',
      },
      {
        role: 'user',
        content: '可以長租嗎',
      },
      {
        role: 'assistant',
        content: '{"kb_question":"long_stay","states_own_stay":false}',
      },
      {
        role: 'user',
        content: 'I want a long-term apartment for 12 months',
      },
      {
        role: 'assistant',
        content: '{"kb_question":null,"states_own_stay":true}',
      },
      {
        role: 'user',
        content: 'What is the minimum stay?',
      },
      {
        role: 'assistant',
        content: '{"kb_question":null,"states_own_stay":false}',
      },
      { role: 'user', content: text },
    ],
  });
  const usage = completion?.usage || {};
  const credits = Number(usage.total_tokens || usage.prompt_tokens || 0) / 1000;
  const parsed = parseQualifyExtractPayload(completionText(completion?.choices?.[0]?.message?.content));
  if (!parsed || !Object.prototype.hasOwnProperty.call(parsed, 'kb_question')) {
    throw new Error('kb_question_confirm_invalid_payload');
  }
  const kbQuestion = String(parsed.kb_question ?? '').toLowerCase();
  return {
    kbQuestion: ALLOWED_KB_QUESTIONS.has(kbQuestion) ? kbQuestion : null,
    statesOwnStay: parsed.states_own_stay === true || parsed.statesOwnStay === true,
    credits: Number.isFinite(credits) ? credits : 0,
  };
}

/**
 * Keep a claimed kb_question only when the confirm call agrees.
 *
 * @param {ReturnType<typeof emptyQualifyExtract>} qualify
 * @param {{ kbQuestion: 'long_stay'|'whatsapp'|'discount'|null, statesOwnStay: boolean }} confirmed
 * @returns {ReturnType<typeof emptyQualifyExtract>}
 */
function applyConfirmedKbQuestion(qualify, confirmed) {
  const claimed = qualify.clientIntent?.kbQuestion || null;
  if (claimed && confirmed.kbQuestion !== claimed) {
    console.error('ol-bot kb_question confirm mismatch', {
      claimed,
      confirmed: confirmed.kbQuestion,
    });
    qualify.clientIntent.kbQuestion = null;
  }
  if (qualify.clientIntent?.kbQuestion === 'long_stay' && !confirmed.statesOwnStay) {
    qualify.periodMonths = null;
  }
  return qualify;
}

/**
 * Confirm a claimed all-listings request against the client message.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 * }} input
 * @returns {Promise<{ allOptions: boolean, credits: number }>}
 */
export async function confirmClientAllOptions(input) {
  const text = String(input?.text || '').trim();
  if (!text) return { allOptions: false, credits: 0 };
  if (allOptionsConfirmHook) {
    const hooked = await allOptionsConfirmHook({ text });
    const payload = hooked && typeof hooked === 'object' ? hooked : {};
    return {
      allOptions: payload.all_options === true || payload.allOptions === true,
      credits: 0,
    };
  }
  const apiKey = String(input?.apiKey || '').trim();
  const model = String(input?.model || '').trim();
  if (!apiKey || !model) {
    throw new Error('all_options_confirm_config_missing');
  }
  const completion = await chatCompletions(apiKey, {
    model,
    temperature: 0,
    messages: [
      {
        role: 'system',
        content: [
          'Classify whether this client message asks to see all matching listings.',
          'Return JSON only with key all_options.',
          'all_options is true only when the client asks to see all matching listings or every available option.',
          'Saying they will check, look at, or review the shown options is false.',
          'A request for the next options is false.',
        ].join(' '),
      },
      {
        role: 'user',
        content: 'Will check all',
      },
      {
        role: 'assistant',
        content: '{"all_options":false}',
      },
      {
        role: 'user',
        content: 'Show me all available options',
      },
      {
        role: 'assistant',
        content: '{"all_options":true}',
      },
      { role: 'user', content: text },
    ],
  });
  const usage = completion?.usage || {};
  const credits = Number(usage.total_tokens || usage.prompt_tokens || 0) / 1000;
  const parsed = parseQualifyExtractPayload(completionText(completion?.choices?.[0]?.message?.content));
  if (!parsed || !Object.prototype.hasOwnProperty.call(parsed, 'all_options')) {
    throw new Error('all_options_confirm_invalid_payload');
  }
  return {
    allOptions: parsed.all_options === true || parsed.allOptions === true,
    credits: Number.isFinite(credits) ? credits : 0,
  };
}

/**
 * Confirm a claimed next-options request against the client message.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ moreOptions: boolean, credits: number }>}
 */
export async function confirmClientMoreOptions(input) {
  const text = String(input?.text || '').trim();
  if (!text) return { moreOptions: false, credits: 0 };
  if (moreOptionsConfirmHook) {
    const hooked = await moreOptionsConfirmHook({
      text,
      previousBotText: input.previousBotText || null,
    });
    const payload = hooked && typeof hooked === 'object' ? hooked : {};
    return {
      moreOptions: payload.more_options === true || payload.moreOptions === true,
      credits: 0,
    };
  }
  const apiKey = String(input?.apiKey || '').trim();
  const model = String(input?.model || '').trim();
  if (!apiKey || !model) {
    throw new Error('more_options_confirm_config_missing');
  }
  const previousBotText = String(input?.previousBotText || '').trim();
  const completion = await chatCompletions(apiKey, {
    model,
    temperature: 0,
    messages: [
      {
        role: 'system',
        content: [
          'Classify whether this client message asks for the next catalog options.',
          'Return JSON only with key more_options.',
          'more_options is true only when the client asks for more, other, or next options.',
          'Asking whether any option exists within the saved budget is false.',
          'A price, sharing, or availability question about shown options is false.',
          previousBotText ? `Previous bot message: ${previousBotText}` : 'No previous bot message.',
        ].join(' '),
      },
      {
        role: 'user',
        content: 'There won\'t be any private options within 10k?',
      },
      {
        role: 'assistant',
        content: '{"more_options":false}',
      },
      {
        role: 'user',
        content: 'Can you send more options?',
      },
      {
        role: 'assistant',
        content: '{"more_options":true}',
      },
      { role: 'user', content: text },
    ],
  });
  const usage = completion?.usage || {};
  const credits = Number(usage.total_tokens || usage.prompt_tokens || 0) / 1000;
  const parsed = parseQualifyExtractPayload(completionText(completion?.choices?.[0]?.message?.content));
  if (!parsed || !Object.prototype.hasOwnProperty.call(parsed, 'more_options')) {
    throw new Error('more_options_confirm_invalid_payload');
  }
  return {
    moreOptions: parsed.more_options === true || parsed.moreOptions === true,
    credits: Number.isFinite(credits) ? credits : 0,
  };
}

/**
 * Confirm a claimed viewing or booking request against the client message.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 * }} input
 * @returns {Promise<{ wantsBooking: boolean, credits: number }>}
 */
export async function confirmClientWantsBooking(input) {
  const text = String(input?.text || '').trim();
  if (!text) return { wantsBooking: false, credits: 0 };
  if (bookingConfirmHook) {
    const hooked = await bookingConfirmHook({ text });
    const payload = hooked && typeof hooked === 'object' ? hooked : {};
    return {
      wantsBooking: payload.wants_booking === true || payload.wantsBooking === true,
      credits: 0,
    };
  }
  const apiKey = String(input?.apiKey || '').trim();
  const model = String(input?.model || '').trim();
  if (!apiKey || !model) {
    throw new Error('wants_booking_confirm_config_missing');
  }
  const completion = await chatCompletions(apiKey, {
    model,
    temperature: 0,
    messages: [
      {
        role: 'system',
        content: [
          'Classify whether this client message asks to book, view, or take a unit.',
          'Return JSON only with key wants_booking.',
          'wants_booking is true only when the client asks to book, schedule a viewing, or take a unit.',
          'Naming a unit, asking for more info, price, or availability is false.',
          'Saying interested in a unit is false.',
          'Saying I want unit 42.2 with a move-in date is interest, not booking.',
          'Quoted or forwarded support-team text that asks the client about a viewing is false.',
        ].join(' '),
      },
      {
        role: 'user',
        content: 'Interested in unit 42.2',
      },
      {
        role: 'assistant',
        content: '{"wants_booking":false}',
      },
      {
        role: 'user',
        content: 'I want unit 42.2 from 15 May 2027 for 5 months',
      },
      {
        role: 'assistant',
        content: '{"wants_booking":false}',
      },
      {
        role: 'user',
        content: '>>In the meantime, our support team is working on the issue and will confirm a date and time to fix it shortly. Would it be possible for us to come by for two quick viewings: today at 4:30 pm and tomorrow at 3:00 pm?\nToday is not possible. Let\'s do another day',
      },
      {
        role: 'assistant',
        content: '{"wants_booking":false}',
      },
      {
        role: 'user',
        content: 'Can I book this unit?',
      },
      {
        role: 'assistant',
        content: '{"wants_booking":true}',
      },
      { role: 'user', content: text },
    ],
  });
  const usage = completion?.usage || {};
  const credits = Number(usage.total_tokens || usage.prompt_tokens || 0) / 1000;
  const parsed = parseQualifyExtractPayload(completionText(completion?.choices?.[0]?.message?.content));
  if (!parsed || !Object.prototype.hasOwnProperty.call(parsed, 'wants_booking')) {
    throw new Error('wants_booking_confirm_invalid_payload');
  }
  return {
    wantsBooking: parsed.wants_booking === true || parsed.wantsBooking === true,
    credits: Number.isFinite(credits) ? credits : 0,
  };
}

/**
 * Read a claimed boolean intent from the extract payload, including nested client_intent.
 *
 * @param {object|null|undefined} parsed
 * @param {string} snake
 * @param {string} camel
 * @returns {boolean}
 */
function claimedIntentFlag(parsed, snake, camel) {
  const nested = parsed?.client_intent && typeof parsed.client_intent === 'object'
    ? parsed.client_intent
    : (parsed?.clientIntent && typeof parsed.clientIntent === 'object' ? parsed.clientIntent : null);
  const value = parsed?.[snake] ?? parsed?.[camel] ?? nested?.[snake] ?? nested?.[camel];
  return flagTrue(value);
}

/**
 * Confirm one claimed boolean intent with a second model call.
 *
 * @param {{
 *   hook: ((input: { text: string, previousBotText?: string|null }) => Promise<object|null>|object|null)|null,
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 *   key: string,
 *   camel: string,
 *   missingError: string,
 *   invalidError: string,
 *   system: string[],
 *   shots: Array<{ role: 'user'|'assistant', content: string }>,
 * }} input
 * @returns {Promise<{ value: boolean, credits: number }>}
 */
async function confirmClaimedBoolean(input) {
  const text = String(input?.text || '').trim();
  if (!text) return { value: false, credits: 0 };
  if (input.hook) {
    const hooked = await input.hook({
      text,
      previousBotText: input.previousBotText || null,
    });
    const payload = hooked && typeof hooked === 'object' ? hooked : {};
    return {
      value: payload[input.key] === true || payload[input.camel] === true,
      credits: 0,
    };
  }
  const apiKey = String(input?.apiKey || '').trim();
  const model = String(input?.model || '').trim();
  if (!apiKey || !model) {
    throw new Error(input.missingError);
  }
  const previousBotText = String(input?.previousBotText || '').trim();
  const completion = await chatCompletions(apiKey, {
    model,
    temperature: 0,
    messages: [
      {
        role: 'system',
        content: [
          ...input.system,
          previousBotText ? `Previous bot message: ${previousBotText}` : 'No previous bot message.',
        ].join(' '),
      },
      ...input.shots,
      { role: 'user', content: text },
    ],
  });
  const usage = completion?.usage || {};
  const credits = Number(usage.total_tokens || usage.prompt_tokens || 0) / 1000;
  const parsed = parseQualifyExtractPayload(completionText(completion?.choices?.[0]?.message?.content));
  if (!parsed || !Object.prototype.hasOwnProperty.call(parsed, input.key)) {
    throw new Error(input.invalidError);
  }
  return {
    value: parsed[input.key] === true || parsed[input.camel] === true,
    credits: Number.isFinite(credits) ? credits : 0,
  };
}

/**
 * Confirm a claimed operator request against the client message.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ wantsOperator: boolean, credits: number }>}
 */
export async function confirmClientWantsOperator(input) {
  const confirmed = await confirmClaimedBoolean({
    hook: operatorConfirmHook,
    apiKey: input?.apiKey,
    model: input?.model,
    text: input?.text,
    previousBotText: input?.previousBotText,
    key: 'wants_operator',
    camel: 'wantsOperator',
    missingError: 'wants_operator_confirm_config_missing',
    invalidError: 'wants_operator_confirm_invalid_payload',
    system: [
      'Classify whether this client message asks for a human, manager, or operator.',
      'Return JSON only with key wants_operator.',
      'wants_operator is true when the client asks to speak with a person, manager, or operator, asks whether they are talking to a real person rather than a bot, asks to stop using AI or not talk to a bot, asks to be contacted later and leaves a phone number, or agrees to the previous bot offer to connect a specialist.',
      'A viewing request or a question about a unit is false unless they also ask to talk to a human.',
    ],
    shots: [
      { role: 'user', content: 'Interested in unit 42.2' },
      { role: 'assistant', content: '{"wants_operator":false}' },
      { role: 'user', content: 'Can I speak to a manager?' },
      { role: 'assistant', content: '{"wants_operator":true}' },
      { role: 'user', content: 'I want more from a place, stop using ai' },
      { role: 'assistant', content: '{"wants_operator":true}' },
      { role: 'user', content: '飞机要起飞了，落地联系，69160792，加我' },
      { role: 'assistant', content: '{"wants_operator":true}' },
    ],
  });
  return { wantsOperator: confirmed.value, credits: confirmed.credits };
}

/**
 * Confirm a claimed conversation close against the client message.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ wantsEnd: boolean, credits: number }>}
 */
export async function confirmClientWantsEnd(input) {
  const confirmed = await confirmClaimedBoolean({
    hook: endConfirmHook,
    apiKey: input?.apiKey,
    model: input?.model,
    text: input?.text,
    previousBotText: input?.previousBotText,
    key: 'wants_end',
    camel: 'wantsEnd',
    missingError: 'wants_end_confirm_config_missing',
    invalidError: 'wants_end_confirm_invalid_payload',
    system: [
      'Classify whether this client message ends the conversation.',
      'Return JSON only with key wants_end.',
      'wants_end is true when the client ends the conversation, including thanks and no need, goodbye, or not interested after seeing options.',
      'Saying they will look first is false, even if the same message also says thanks.',
      'A short yes, ys, or thanks that agrees to the previous bot question is false, including ys thx after an offer to find other options.',
      'A price, sharing, or availability question is false.',
    ],
    shots: [
      { role: 'user', content: 'I see, I will have a look first thanks' },
      { role: 'assistant', content: '{"wants_end":false}' },
      { role: 'user', content: 'Previous bot: If that studio is unavailable, would you like me to find other studio options?\nys thx' },
      { role: 'assistant', content: '{"wants_end":false}' },
      { role: 'user', content: 'no need then, it is too high and out of my budget, thank you' },
      { role: 'assistant', content: '{"wants_end":true}' },
    ],
  });
  return { wantsEnd: confirmed.value, credits: confirmed.credits };
}

/**
 * Confirm a claimed current-resident tenant intent against the client message.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ tenant: boolean, credits: number }>}
 */
export async function confirmClientTenantIntent(input) {
  const confirmed = await confirmClaimedBoolean({
    hook: tenantConfirmHook,
    apiKey: input?.apiKey,
    model: input?.model,
    text: input?.text,
    previousBotText: input?.previousBotText,
    key: 'tenant',
    camel: 'tenant',
    missingError: 'tenant_confirm_config_missing',
    invalidError: 'tenant_confirm_invalid_payload',
    system: [
      'Classify whether this client is a current resident writing about their own stay.',
      'Return JSON only with key tenant.',
      'tenant is true only when this client writes about their own current stay, repair, move-out, or renewal.',
      'Quoted or forwarded support-team text, a repair of a listing, or a viewing request is false.',
    ],
    shots: [
      {
        role: 'user',
        content: '>>In the meantime, our support team is working on the issue and will confirm a date and time to fix it shortly. Would it be possible for us to come by for two quick viewings: today at 4:30 pm and tomorrow at 3:00 pm?\nToday is not possible. Let\'s do another day',
      },
      { role: 'assistant', content: '{"tenant":false}' },
      { role: 'user', content: 'I already live in your apartment, the tap is leaking' },
      { role: 'assistant', content: '{"tenant":true}' },
    ],
  });
  return { tenant: confirmed.value, credits: confirmed.credits };
}

/**
 * Confirm a claimed rejection of shown catalog options.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ offerReject: boolean, credits: number }>}
 */
export async function confirmClientOfferReject(input) {
  const confirmed = await confirmClaimedBoolean({
    hook: offerRejectConfirmHook,
    apiKey: input?.apiKey,
    model: input?.model,
    text: input?.text,
    previousBotText: input?.previousBotText,
    key: 'offer_reject',
    camel: 'offerReject',
    missingError: 'offer_reject_confirm_config_missing',
    invalidError: 'offer_reject_confirm_invalid_payload',
    system: [
      'Classify whether this client message refuses the shown catalog options.',
      'Return JSON only with key offer_reject.',
      'offer_reject is true when the client refuses the shown options, including a price or budget refusal.',
      'A price, sharing, or availability question about a shown option is false.',
      'A question whether private options exist in the saved budget is false.',
      'Ending the conversation is false.',
    ],
    shots: [
      { role: 'user', content: '$22000 per month? 23900??' },
      { role: 'assistant', content: '{"offer_reject":false}' },
      { role: 'user', content: 'There won\'t be any private options within 10k?' },
      { role: 'assistant', content: '{"offer_reject":false}' },
      { role: 'user', content: 'No, these do not suit me, show other options' },
      { role: 'assistant', content: '{"offer_reject":true}' },
    ],
  });
  return { offerReject: confirmed.value, credits: confirmed.credits };
}

/**
 * Confirm a claimed agreement to consider a coliving room.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ sharingAccept: boolean, credits: number }>}
 */
export async function confirmClientSharingAccept(input) {
  const confirmed = await confirmClaimedBoolean({
    hook: sharingAcceptConfirmHook,
    apiKey: input?.apiKey,
    model: input?.model,
    text: input?.text,
    previousBotText: input?.previousBotText,
    key: 'sharing_accept',
    camel: 'sharingAccept',
    missingError: 'sharing_accept_confirm_config_missing',
    invalidError: 'sharing_accept_confirm_invalid_payload',
    system: [
      'Classify whether this client message agrees to consider a coliving room.',
      'Return JSON only with key sharing_accept.',
      'sharing_accept is true only when the client agrees to consider a room or sharing.',
      'Asking whether a shown place has a shared living room or bathroom is false.',
    ],
    shots: [
      { role: 'user', content: 'This is shared living room and bathrr?' },
      { role: 'assistant', content: '{"sharing_accept":false}' },
      { role: 'user', content: 'Ok, a room in a shared apartment is fine' },
      { role: 'assistant', content: '{"sharing_accept":true}' },
    ],
  });
  return { sharingAccept: confirmed.value, credits: confirmed.credits };
}

/**
 * Confirm a claimed agreement with the previous bot question.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ affirmative: boolean, credits: number }>}
 */
export async function confirmClientAffirmative(input) {
  const confirmed = await confirmClaimedBoolean({
    hook: affirmativeConfirmHook,
    apiKey: input?.apiKey,
    model: input?.model,
    text: input?.text,
    previousBotText: input?.previousBotText,
    key: 'affirmative',
    camel: 'affirmative',
    missingError: 'affirmative_confirm_config_missing',
    invalidError: 'affirmative_confirm_invalid_payload',
    system: [
      'Classify whether this client message agrees with the previous bot question.',
      'Return JSON only with key affirmative.',
      'affirmative is true only when the client accepts that question, including yes, ok, or that they can do it.',
      'A new rental detail, a question, or a refusal is false.',
    ],
    shots: [
      { role: 'user', content: 'What is your monthly budget?' },
      { role: 'assistant', content: '{"affirmative":false}' },
      { role: 'user', content: 'Yes I am' },
      { role: 'assistant', content: '{"affirmative":true}' },
    ],
  });
  return { affirmative: confirmed.value, credits: confirmed.credits };
}

/**
 * Confirm a claimed refusal of the previous bot question.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ negative: boolean, credits: number }>}
 */
export async function confirmClientNegative(input) {
  const confirmed = await confirmClaimedBoolean({
    hook: negativeConfirmHook,
    apiKey: input?.apiKey,
    model: input?.model,
    text: input?.text,
    previousBotText: input?.previousBotText,
    key: 'negative',
    camel: 'negative',
    missingError: 'negative_confirm_config_missing',
    invalidError: 'negative_confirm_invalid_payload',
    system: [
      'Classify whether this client message refuses the previous bot question.',
      'Return JSON only with key negative.',
      'negative is true only when the client refuses that question, including no, cannot, or they cannot move earlier.',
      'A price question or a request for other options is false.',
    ],
    shots: [
      { role: 'user', content: '$22000 per month?' },
      { role: 'assistant', content: '{"negative":false}' },
      { role: 'user', content: 'No, I cannot move in earlier' },
      { role: 'assistant', content: '{"negative":true}' },
    ],
  });
  return { negative: confirmed.value, credits: confirmed.credits };
}

/**
 * Confirm a claimed agreement to a shown alternative stay, date, type, or budget.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ flexAccept: boolean, credits: number }>}
 */
export async function confirmClientFlexAccept(input) {
  const confirmed = await confirmClaimedBoolean({
    hook: flexAcceptConfirmHook,
    apiKey: input?.apiKey,
    model: input?.model,
    text: input?.text,
    previousBotText: input?.previousBotText,
    key: 'flex_accept',
    camel: 'flexAccept',
    missingError: 'flex_accept_confirm_config_missing',
    invalidError: 'flex_accept_confirm_invalid_payload',
    system: [
      'Classify whether this client message agrees to a shown alternative stay, date, type, or budget.',
      'Return JSON only with key flex_accept.',
      'flex_accept is true only when the client accepts that shown alternative.',
      'A question about the shown option, or a refusal, is false.',
    ],
    shots: [
      { role: 'user', content: 'How much is this one?' },
      { role: 'assistant', content: '{"flex_accept":false}' },
      { role: 'user', content: 'Yes, that stay works' },
      { role: 'assistant', content: '{"flex_accept":true}' },
    ],
  });
  return { flexAccept: confirmed.value, credits: confirmed.credits };
}

/**
 * Confirm a claimed refusal of a shown alternative stay, date, type, or budget.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ flexReject: boolean, credits: number }>}
 */
export async function confirmClientFlexReject(input) {
  const confirmed = await confirmClaimedBoolean({
    hook: flexRejectConfirmHook,
    apiKey: input?.apiKey,
    model: input?.model,
    text: input?.text,
    previousBotText: input?.previousBotText,
    key: 'flex_reject',
    camel: 'flexReject',
    missingError: 'flex_reject_confirm_config_missing',
    invalidError: 'flex_reject_confirm_invalid_payload',
    system: [
      'Classify whether this client message refuses a shown alternative stay, date, type, or budget.',
      'Return JSON only with key flex_reject.',
      'flex_reject is true only when the client refuses that shown alternative.',
      'A question about the shown option is false.',
    ],
    shots: [
      { role: 'user', content: 'Is this available in January?' },
      { role: 'assistant', content: '{"flex_reject":false}' },
      { role: 'user', content: 'No, I cannot stay that long' },
      { role: 'assistant', content: '{"flex_reject":true}' },
    ],
  });
  return { flexReject: confirmed.value, credits: confirmed.credits };
}

/**
 * Confirm a claimed agreement to the 30-day minimum stay.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ shortTermAccept: boolean, credits: number }>}
 */
export async function confirmClientShortTermAccept(input) {
  const confirmed = await confirmClaimedBoolean({
    hook: shortTermAcceptConfirmHook,
    apiKey: input?.apiKey,
    model: input?.model,
    text: input?.text,
    previousBotText: input?.previousBotText,
    key: 'short_term_accept',
    camel: 'shortTermAccept',
    missingError: 'short_term_accept_confirm_config_missing',
    invalidError: 'short_term_accept_confirm_invalid_payload',
    system: [
      'Classify whether this client message agrees to stay 30 days or longer.',
      'Return JSON only with key short_term_accept.',
      'short_term_accept is true only when the bot already asked the 30-day minimum and the client agrees.',
      'Naming a stay shorter than 30 days, or asking a question, is false.',
    ],
    shots: [
      { role: 'user', content: 'I still need 2 weeks' },
      { role: 'assistant', content: '{"short_term_accept":false}' },
      { role: 'user', content: 'Yes I am' },
      { role: 'assistant', content: '{"short_term_accept":true}' },
    ],
  });
  return { shortTermAccept: confirmed.value, credits: confirmed.credits };
}

/**
 * Confirm a claimed refusal reason for shown catalog options.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ offerRejectReason: boolean, credits: number }>}
 */
export async function confirmClientOfferRejectReason(input) {
  const confirmed = await confirmClaimedBoolean({
    hook: offerRejectReasonConfirmHook,
    apiKey: input?.apiKey,
    model: input?.model,
    text: input?.text,
    previousBotText: input?.previousBotText,
    key: 'offer_reject_reason',
    camel: 'offerRejectReason',
    missingError: 'offer_reject_reason_confirm_config_missing',
    invalidError: 'offer_reject_reason_confirm_invalid_payload',
    system: [
      'Classify whether this client message names why the shown catalog options do not fit.',
      'Return JSON only with key offer_reject_reason.',
      'offer_reject_reason is true only when the client names price, area, type, size, or another reason.',
      'A bare no without a reason is false.',
    ],
    shots: [
      { role: 'user', content: 'No' },
      { role: 'assistant', content: '{"offer_reject_reason":false}' },
      { role: 'user', content: 'Too expensive, show cheaper rooms' },
      { role: 'assistant', content: '{"offer_reject_reason":true}' },
    ],
  });
  return { offerRejectReason: confirmed.value, credits: confirmed.credits };
}

/**
 * Confirm a claimed non-rental lead intent against the client message.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 *   claimed?: string|null,
 * }} input
 * @returns {Promise<{ leadIntent: string, credits: number }>}
 */
export async function confirmClientLeadIntent(input) {
  const text = String(input?.text || '').trim();
  const claimed = String(input?.claimed || '').toLowerCase();
  if (!text) return { leadIntent: 'rental', credits: 0 };
  if (leadIntentConfirmHook) {
    const hooked = await leadIntentConfirmHook({
      text,
      previousBotText: input?.previousBotText || null,
      claimed,
    });
    const payload = hooked && typeof hooked === 'object' ? hooked : {};
    const leadIntent = String(payload.lead_intent || payload.leadIntent || '').toLowerCase();
    return {
      leadIntent: ALLOWED_LEAD_INTENTS.has(leadIntent) ? leadIntent : 'rental',
      credits: 0,
    };
  }
  const apiKey = String(input?.apiKey || '').trim();
  const model = String(input?.model || '').trim();
  if (!apiKey || !model) {
    throw new Error('lead_intent_confirm_config_missing');
  }
  const previousBotText = String(input?.previousBotText || '').trim();
  const completion = await chatCompletions(apiKey, {
    model,
    temperature: 0,
    messages: [
      {
        role: 'system',
        content: [
          'Classify the lead intent of this client message.',
          'Return JSON only with key lead_intent.',
          'lead_intent is rental, tenant, recruiting, corporate, or non_target.',
          'recruiting is a job or vacancy request. corporate is company or staff housing. non_target is partnership, cooperation, or another non-rental request.',
          'A rental, viewing, WhatsApp, discount, or long-stay question is rental.',
          previousBotText ? `Previous bot message: ${previousBotText}` : 'No previous bot message.',
        ].join(' '),
      },
      { role: 'user', content: 'Can I apply for a job with you?' },
      { role: 'assistant', content: '{"lead_intent":"recruiting"}' },
      { role: 'user', content: 'We need corporate housing for 4 employees' },
      { role: 'assistant', content: '{"lead_intent":"corporate"}' },
      { role: 'user', content: 'I want to discuss a partnership' },
      { role: 'assistant', content: '{"lead_intent":"non_target"}' },
      { role: 'user', content: 'Need a studio from January' },
      { role: 'assistant', content: '{"lead_intent":"rental"}' },
      { role: 'user', content: text },
    ],
  });
  const usage = completion?.usage || {};
  const credits = Number(usage.total_tokens || usage.prompt_tokens || 0) / 1000;
  const parsed = parseQualifyExtractPayload(completionText(completion?.choices?.[0]?.message?.content));
  const leadIntent = String(parsed?.lead_intent || parsed?.leadIntent || '').toLowerCase();
  if (!ALLOWED_LEAD_INTENTS.has(leadIntent)) {
    throw new Error('lead_intent_confirm_invalid_payload');
  }
  return {
    leadIntent,
    credits: Number.isFinite(credits) ? credits : 0,
  };
}

/**
 * Confirm a claimed request for a coliving room.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ housingRoom: boolean, credits: number }>}
 */
export async function confirmClientHousingRoom(input) {
  const confirmed = await confirmClaimedBoolean({
    hook: housingRoomConfirmHook,
    apiKey: input?.apiKey,
    model: input?.model,
    text: input?.text,
    previousBotText: input?.previousBotText,
    key: 'housing_room',
    camel: 'housingRoom',
    missingError: 'housing_room_confirm_config_missing',
    invalidError: 'housing_room_confirm_invalid_payload',
    system: [
      'Classify whether this client message asks to rent a room in a shared apartment.',
      'Return JSON only with key housing_room.',
      'housing_room is true only when the client wants a room, including single, ensuite, or sharing.',
      'A question whether a place is a shared room, or whether the living room or bathroom is shared, is false.',
    ],
    shots: [
      { role: 'user', content: 'Is it shared room?' },
      { role: 'assistant', content: '{"housing_room":false}' },
      { role: 'user', content: 'I need a single room' },
      { role: 'assistant', content: '{"housing_room":true}' },
    ],
  });
  return { housingRoom: confirmed.value, credits: confirmed.credits };
}

/**
 * Confirm how many people will occupy the requested stay.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 *   claimed?: number|null,
 * }} input
 * @returns {Promise<{ guests: number|null, credits: number }>}
 */
export async function confirmClientGuests(input) {
  const text = String(input?.text || '').trim();
  if (!text) return { guests: null, credits: 0 };
  if (guestsConfirmHook) {
    const hooked = await guestsConfirmHook({
      text,
      previousBotText: input.previousBotText || null,
      claimed: input.claimed ?? null,
    });
    const payload = hooked && typeof hooked === 'object' ? hooked : {};
    const guests = Number(payload.guests);
    return {
      guests: Number.isInteger(guests) && guests >= 1 && guests <= 20 ? guests : null,
      credits: 0,
    };
  }
  const apiKey = String(input?.apiKey || '').trim();
  const model = String(input?.model || '').trim();
  if (!apiKey || !model) {
    throw new Error('guests_confirm_config_missing');
  }
  const previousBotText = String(input?.previousBotText || '').trim();
  const completion = await chatCompletions(apiKey, {
    model,
    temperature: 0,
    messages: [
      {
        role: 'system',
        content: [
          'Count how many people will occupy the requested stay.',
          'Return JSON only with key guests.',
          'guests is an integer from 1 to 20, or null if this message does not name who will stay.',
          'Count only people who will live there for the requested stay. Later arrivals after that stay are not included.',
          previousBotText ? `Previous bot message: ${previousBotText}` : 'No previous bot message.',
        ].join(' '),
      },
      { role: 'user', content: 'My friend and I are looking for a room' },
      { role: 'assistant', content: '{"guests":2}' },
      { role: 'user', content: 'I will stay first, my family arrives after I leave' },
      { role: 'assistant', content: '{"guests":1}' },
      { role: 'user', content: text },
    ],
  });
  const usage = completion?.usage || {};
  const credits = Number(usage.total_tokens || usage.prompt_tokens || 0) / 1000;
  const parsed = parseQualifyExtractPayload(completionText(completion?.choices?.[0]?.message?.content));
  if (!parsed || !Object.prototype.hasOwnProperty.call(parsed, 'guests')) {
    throw new Error('guests_confirm_invalid_payload');
  }
  const guests = Number(parsed.guests);
  return {
    guests: Number.isInteger(guests) && guests >= 1 && guests <= 20 ? guests : null,
    credits: Number.isFinite(credits) ? credits : 0,
  };
}

/**
 * Confirm a claimed request for a whole apartment.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ wholeApartment: boolean, credits: number }>}
 */
export async function confirmClientWholeApartment(input) {
  const confirmed = await confirmClaimedBoolean({
    hook: wholeApartmentConfirmHook,
    apiKey: input?.apiKey,
    model: input?.model,
    text: input?.text,
    previousBotText: input?.previousBotText,
    key: 'whole_apartment',
    camel: 'wholeApartment',
    missingError: 'whole_apartment_confirm_config_missing',
    invalidError: 'whole_apartment_confirm_invalid_payload',
    system: [
      'Classify whether this client message asks to rent a whole apartment or flat.',
      'Return JSON only with key whole_apartment.',
      'whole_apartment is true only when the client wants a whole apartment, studio, or flat, not a room.',
      'A question whether private apartments exist in a budget, or whether a shown place is private, is false.',
    ],
    shots: [
      { role: 'user', content: 'There won\'t be any private options within 10k?' },
      { role: 'assistant', content: '{"whole_apartment":false}' },
      { role: 'user', content: 'I only want an apartment, not a room' },
      { role: 'assistant', content: '{"whole_apartment":true}' },
    ],
  });
  return { wholeApartment: confirmed.value, credits: confirmed.credits };
}

/**
 * Confirm a claimed request for both a whole apartment and a room.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ housingBoth: boolean, credits: number }>}
 */
export async function confirmClientHousingBoth(input) {
  const confirmed = await confirmClaimedBoolean({
    hook: housingBothConfirmHook,
    apiKey: input?.apiKey,
    model: input?.model,
    text: input?.text,
    previousBotText: input?.previousBotText,
    key: 'housing_both',
    camel: 'housingBoth',
    missingError: 'housing_both_confirm_config_missing',
    invalidError: 'housing_both_confirm_invalid_payload',
    system: [
      'Classify whether this client message asks to consider both a whole apartment and a room.',
      'Return JSON only with key housing_both.',
      'housing_both is true only when the client wants both housing types, not only one of them.',
      'A question whether apartments, rooms, or both are available is false.',
      'A question how much a room or an apartment costs is false.',
    ],
    shots: [
      { role: 'user', content: 'Are there full apartments available or just rooms?' },
      { role: 'assistant', content: '{"housing_both":false}' },
      { role: 'user', content: 'How much for room? And how much for apartment?' },
      { role: 'assistant', content: '{"housing_both":false}' },
      { role: 'user', content: 'Apartment and room too' },
      { role: 'assistant', content: '{"housing_both":true}' },
    ],
  });
  return { housingBoth: confirmed.value, credits: confirmed.credits };
}

/**
 * Confirm a claimed refusal to name a still-missing qualify field.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ qualifyRefusal: boolean, credits: number }>}
 */
export async function confirmClientQualifyRefusal(input) {
  const confirmed = await confirmClaimedBoolean({
    hook: qualifyRefusalConfirmHook,
    apiKey: input?.apiKey,
    model: input?.model,
    text: input?.text,
    previousBotText: input?.previousBotText,
    key: 'qualify_refusal',
    camel: 'qualifyRefusal',
    missingError: 'qualify_refusal_confirm_config_missing',
    invalidError: 'qualify_refusal_confirm_invalid_payload',
    system: [
      'Classify whether this client message refuses to name a still-missing qualify field.',
      'Return JSON only with key qualify_refusal.',
      'qualify_refusal is true only when the client refuses to give a still-missing field, such as I do not know or I will not say.',
      'Saying they do not know the exact date, asking a question, or giving another rental detail is false.',
      'Not knowing a listing name, unit number, or apartment after a photo or file is false.',
    ],
    shots: [
      { role: 'user', content: 'I do not know the exact date yet' },
      { role: 'assistant', content: '{"qualify_refusal":false}' },
      { role: 'user', content: 'I will not say my budget' },
      { role: 'assistant', content: '{"qualify_refusal":true}' },
      { role: 'user', content: "I don't know it" },
      { role: 'assistant', content: '{"qualify_refusal":false}' },
    ],
  });
  return { qualifyRefusal: confirmed.value, credits: confirmed.credits };
}

/**
 * Confirm a claimed greeting with no rental details.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ greetingOnly: boolean, credits: number }>}
 */
export async function confirmClientGreetingOnly(input) {
  const confirmed = await confirmClaimedBoolean({
    hook: greetingOnlyConfirmHook,
    apiKey: input?.apiKey,
    model: input?.model,
    text: input?.text,
    previousBotText: input?.previousBotText,
    key: 'greeting_only',
    camel: 'greetingOnly',
    missingError: 'greeting_only_confirm_config_missing',
    invalidError: 'greeting_only_confirm_invalid_payload',
    system: [
      'Classify whether this client message is only a greeting.',
      'Return JSON only with key greeting_only.',
      'greeting_only is true only when the message is a greeting with no rental details, question, or listing.',
      'A greeting plus a rental request, budget, date, or listing question is false.',
    ],
    shots: [
      { role: 'user', content: 'Hi, I need a studio' },
      { role: 'assistant', content: '{"greeting_only":false}' },
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: '{"greeting_only":true}' },
    ],
  });
  return { greetingOnly: confirmed.value, credits: confirmed.credits };
}

/**
 * Confirm a claimed mention of a photo the bot cannot see.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ imageMention: boolean, credits: number }>}
 */
export async function confirmClientImageMention(input) {
  const confirmed = await confirmClaimedBoolean({
    hook: imageMentionConfirmHook,
    apiKey: input?.apiKey,
    model: input?.model,
    text: input?.text,
    previousBotText: input?.previousBotText,
    key: 'image_mention',
    camel: 'imageMention',
    missingError: 'image_mention_confirm_config_missing',
    invalidError: 'image_mention_confirm_invalid_payload',
    system: [
      'Classify whether this client message says they already sent a photo the bot cannot see.',
      'Return JSON only with key image_mention.',
      'image_mention is true only when the client says they sent a photo or image.',
      'Asking the bot to send a picture is false.',
    ],
    shots: [
      { role: 'user', content: 'Can you send a picture of the room?' },
      { role: 'assistant', content: '{"image_mention":false}' },
      { role: 'user', content: 'I already sent a photo' },
      { role: 'assistant', content: '{"image_mention":true}' },
    ],
  });
  return { imageMention: confirmed.value, credits: confirmed.credits };
}

/**
 * Confirm a claimed request to ignore or change the named area.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   previousBotText?: string|null,
 * }} input
 * @returns {Promise<{ areaFlexible: boolean, credits: number }>}
 */
export async function confirmClientAreaFlexible(input) {
  const confirmed = await confirmClaimedBoolean({
    hook: areaFlexibleConfirmHook,
    apiKey: input?.apiKey,
    model: input?.model,
    text: input?.text,
    previousBotText: input?.previousBotText,
    key: 'area_flexible',
    camel: 'areaFlexible',
    missingError: 'area_flexible_confirm_config_missing',
    invalidError: 'area_flexible_confirm_invalid_payload',
    system: [
      'Classify whether this client message says the area does not matter or should change.',
      'Return JSON only with key area_flexible.',
      'area_flexible is true only when the client says any area is fine or asks to change the area.',
      'Naming a district, or asking about a shown location, is false.',
    ],
    shots: [
      { role: 'user', content: 'Is this in Central?' },
      { role: 'assistant', content: '{"area_flexible":false}' },
      { role: 'user', content: 'Any area is fine' },
      { role: 'assistant', content: '{"area_flexible":true}' },
    ],
  });
  return { areaFlexible: confirmed.value, credits: confirmed.credits };
}

/**
 * Ask the model for move-in and qualify slots from the current client utterance.
 *
 * @param {{
 *   apiKey: string,
 *   model: string,
 *   text: string,
 *   previousDate?: string|null,
 *   previousBotText?: string|null,
 *   previousClientText?: string|null,
 *   shortTermNoticeSent?: boolean,
 *   botId?: number|null,
 *   portalId?: number|null,
 * }} input
 * @returns {Promise<QualifyExtractResult>}
 */
export async function extractClientQualify(input) {
  const text = String(input?.text || '').trim();
  const previousDate = input?.previousDate ? String(input.previousDate) : null;
  const previousBotText = String(input?.previousBotText || '').trim();
  const previousClientText = String(input?.previousClientText || '').trim();
  const shortTermNoticeSent = Boolean(input?.shortTermNoticeSent);
  const today = todayIso();
  const opts = {
    botId: input?.botId ?? null,
    portalId: input?.portalId ?? null,
    shortTermNoticeSent,
    previousDate,
    previousBotText,
    previousClientText,
  };
  if (!text) return emptyQualifyExtract();
  const areaBook = areaDirectory(opts.botId, opts.portalId);
  const handbookAreaNames = [...new Set(
    areaBook.names.map((name) => areaBook.aliases[String(name).toLowerCase()] || name),
  )].join(', ');
  if (qualifyHook) {
    return finalizeQualifyHook(
      await qualifyHook({ text, today, previousDate, previousBotText, shortTermNoticeSent }),
      text,
      opts,
    );
  }
  const completion = await chatCompletions(input.apiKey, {
    model: input.model,
    temperature: 0,
    messages: [
      {
        role: 'system',
        content: [
          'Extract rental qualify slots from the client message.',
          `Today is ${today}.`,
          previousDate ? `Previously saved move-in date: ${previousDate}.` : 'No move-in date is saved yet.',
          previousBotText ? `Previous bot message: ${previousBotText}` : 'No previous bot message.',
          shortTermNoticeSent
            ? 'The bot already asked whether the client can stay 30 days or longer.'
            : 'The bot has not asked the 30-day minimum yet.',
          'Return JSON only with keys move_in_date, budget, budget_currency, unlimited_budget, listing_price, period_months, types, housing_both, housing_room, whole_apartment, area, residents, guests, lead_intent, short_term_accept, wants_operator, wants_booking, wants_end, offer_reject, offer_reject_reason, affirmative, negative, qualify_refusal, more_options, all_options, area_flexible, image_mention, greeting_only, language_switch, kb_question, flex_accept, flex_reject, sharing_accept.',
          'Use null, false, or [] when this message does not name that slot. Do not invent unnamed values.',
          'Boolean intent flags are true only when this message means that, in any language or phrasing. wants_operator is a request for a human, manager, or operator, including asking to stop using AI or not talk to a bot, asking to be contacted later, adding a phone number after a flight, or agreeing to the previous bot offer to connect a specialist. wants_booking is viewing, booking, or taking a unit. Naming a unit, asking for more info, saying interested in a unit, or saying I want unit 42.2 with a move-in date is not wants_booking. Quoted or forwarded support-team text that asks the client about a viewing is not wants_booking. wants_end is true when the client ends the conversation, including thanks and no need, goodbye, or not interested after seeing options. Saying they will look first is not wants_end. A short yes, ys, or thanks that agrees to the previous bot question, including ys thx after an offer to find other options, is not wants_end. offer_reject is refusing the shown options, including saying the shown price is too high or out of budget. A price question about a shown option is not offer_reject. A question whether private options exist in the saved budget is not offer_reject. offer_reject_reason is true, or the named reason such as price, area, type, size, or nicer, when that refusal names why the shown options do not fit. affirmative is agreement with the previous bot question. negative is refusal of that question. qualify_refusal is refusing to name a still-missing qualify field, such as I do not know, not I do not know the exact date. more_options asks for the next options. all_options asks to see all matching listings or every available option. Saying the client will check, look at, or review the shown options is not all_options. area_flexible says the area does not matter or should change. image_mention says the client already sent a photo the bot cannot see; asking the bot to send a picture is false. greeting_only is a greeting with no rental details. language_switch is en, ru, or yue only when the client asks to change reply language, otherwise null. kb_question is long_stay only when this message asks whether a long-term stay is allowed, or whether they can stay long-term or for a year. A question about the minimum stay, the shortest stay, or whether a short stay such as 2 weeks is allowed is not kb_question. kb_question is whatsapp only when this message asks for WhatsApp or another phone contact. kb_question is discount only when this message asks about a discount or promo. A question about bathroom, sharing, location, pets, furniture, or another amenity is not kb_question. A statement that the client wants a long-term stay is the stay length, not kb_question. flex_accept agrees to a shown alternative stay, date, type, or budget. flex_reject refuses that alternative. sharing_accept agrees to consider a coliving room.',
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
          'Discount deadlines, promo windows, checkout dates, until or till a named month, I leave on, leaving, moving out, lease end, visa expiry, and apartment availability dates are not move-in. A discount question is not a move-in even if it mentions the end of a month. A stay-until date does not replace a previously saved move-in.',
          'budget is the monthly amount the client is ready to pay, as a number. 15k is 15000. For a range use the high end. unlimited_budget true only if the client said the budget is unlimited. budget_currency is HKD, AED, or USD only when named, otherwise null. Years 2000-2100 are not a budget unless marked as money.',
          'listing_price is the advertised or asked unit price, as a number, when the client is asking about that listing rather than stating their own budget. 15k is 15000. A listing or property price is not the client budget unless they say it is their budget. Asking whether a named listing price is still available is listing_price, not budget. After options are shown, asking whether a shown monthly price is 22000 or 23900 is listing_price, not a new client budget. A starting catalog amount such as apartments from 8400 or from 8,400 HKD is neither listing_price nor the client budget. Restating or asking about the client monthly amount, such as 8000 or less or $8000 per month, is budget, not listing_price. If the same amount is both, put it in listing_price and leave budget null.',
          'period_months is the stay length. 2 weeks is 0.5. weekly, per week, or less than a month is under 1, for example 0.25 or 0.5. A stay range such as 26th of Dec to Jan 4th is the length of that range in months, under 1 when it is shorter than 30 days. a year is 12. 一年 or 一年以上 is 12. A long-term apartment, long stay, long-term rent, 長租, or долгосрочная аренда without a shorter named stay is 12. A question whether long stay is allowed is not the client stay length. in N months as a move-in delay is not a stay length. A deposit length such as 1 month deposit is not a stay length. next year in a move-in phrase is not a stay length.',
          'types uses 0 studio, 1 one-bedroom, 2 two-bedroom, 3 three-bedroom, 10 single room, 11 ensuite. housing_both true only if the client asked for apartment and room. A question whether apartments, rooms, or both are available is not housing_both, housing_room, whole_apartment, or types. A question how much a room or an apartment costs is not housing_both, housing_room, whole_apartment, or types. housing_room true if the client wants a room, including when no bedroom or sharing code is named. A question whether a shown place has a shared living room or bathroom is not housing_room. whole_apartment true if the client wants a whole apartment or flat. A question whether private apartments exist in a budget is not whole_apartment.',
          `area is only a district the client named. Return canonical handbook names: ${handbookAreaNames}. Map typos, missing letters, and short forms to those names. If the client did not name a district, return [].`,
          'residents is alone, couple, family, or friends. guests is the people who will occupy the requested stay, not later arrivals.',
          'lead_intent is rental, tenant, recruiting, corporate, or non_target. tenant is only when this client is a current resident writing about their own stay, repair, move-out, or renewal. Quoted or forwarded support-team text, a repair of a listing, or a viewing request is rental, not tenant. recruiting is a job or vacancy request. corporate is company or staff housing. non_target is partnership, cooperation, or another non-rental request. A WhatsApp, phone, Instagram, viewing, discount, or long-stay question is rental, not non_target. Otherwise rental. short_term_accept true only if the bot already asked the 30-day minimum and the client agrees, including yes, yes I am, ok, or 30 days is fine. Do not invent unnamed slots.',
        ].join(' '),
      },
      ...qualifyExtractFewShots(today),
      { role: 'user', content: text },
    ],
  });
  const content = completionText(completion?.choices?.[0]?.message?.content);
  const usage = completion?.usage || {};
  const credits = Number(usage.total_tokens || usage.prompt_tokens || 0) / 1000;
  const parsed = parseQualifyExtractPayload(content) || {};
  const modelDate = Object.prototype.hasOwnProperty.call(parsed, 'move_in_date')
    ? (parsed.move_in_date == null || parsed.move_in_date === ''
      ? null
      : calendarMoveInDate(parsed.move_in_date))
    : parseMoveInExtractPayload(content);
  const finalized = finalizeClientMoveInExtract(
    text,
    nearestUpcomingMoveInDate(modelDate, text),
  );
  const qualify = validateClientQualifyExtract(text, parsed, opts);
  let creditsTotal = Number.isFinite(credits) ? credits : 0;
  if (qualify.clientIntent.allOptions) {
    const confirmed = await confirmClientAllOptions({ apiKey: input.apiKey, model: input.model, text });
    creditsTotal += confirmed.credits;
    if (!confirmed.allOptions) {
      console.error('ol-bot all_options confirm mismatch', { text });
      qualify.clientIntent.allOptions = false;
    }
  }
  if (qualify.clientIntent.moreOptions) {
    const confirmed = await confirmClientMoreOptions({
      apiKey: input.apiKey,
      model: input.model,
      text,
      previousBotText,
    });
    creditsTotal += confirmed.credits;
    if (!confirmed.moreOptions) {
      console.error('ol-bot more_options confirm mismatch', { text });
      qualify.clientIntent.moreOptions = false;
    }
  }
  if (qualify.clientIntent.wantsBooking) {
    const confirmed = await confirmClientWantsBooking({ apiKey: input.apiKey, model: input.model, text });
    creditsTotal += confirmed.credits;
    if (!confirmed.wantsBooking) {
      console.error('ol-bot wants_booking confirm mismatch', { text });
      qualify.clientIntent.wantsBooking = false;
    }
  }
  const confirmInput = {
    apiKey: input.apiKey,
    model: input.model,
    text,
    previousBotText,
  };
  if (qualify.clientIntent.wantsOperator) {
    const confirmed = await confirmClientWantsOperator(confirmInput);
    creditsTotal += confirmed.credits;
    if (!confirmed.wantsOperator) {
      console.error('ol-bot wants_operator confirm mismatch', { text });
      qualify.clientIntent.wantsOperator = false;
    }
  }
  if (claimedIntentFlag(parsed, 'wants_end', 'wantsEnd') && !qualify.clientIntent.wantsOperator) {
    const confirmed = await confirmClientWantsEnd(confirmInput);
    creditsTotal += confirmed.credits;
    if (!confirmed.wantsEnd) {
      console.error('ol-bot wants_end confirm mismatch', { text });
      qualify.clientIntent.wantsEnd = false;
    } else {
      qualify.clientIntent.wantsEnd = true;
    }
  } else if (qualify.clientIntent.wantsOperator) {
    qualify.clientIntent.wantsEnd = false;
  }
  if (qualify.leadIntent === 'tenant') {
    const confirmed = await confirmClientTenantIntent(confirmInput);
    creditsTotal += confirmed.credits;
    if (!confirmed.tenant) {
      console.error('ol-bot tenant confirm mismatch', { text });
      qualify.leadIntent = 'rental';
    }
  } else if (
    qualify.leadIntent === 'recruiting'
    || qualify.leadIntent === 'corporate'
    || qualify.leadIntent === 'non_target'
  ) {
    const confirmed = await confirmClientLeadIntent({
      ...confirmInput,
      claimed: qualify.leadIntent,
    });
    creditsTotal += confirmed.credits;
    if (confirmed.leadIntent !== qualify.leadIntent) {
      console.error('ol-bot lead_intent confirm mismatch', {
        text,
        claimed: qualify.leadIntent,
        confirmed: confirmed.leadIntent,
      });
      qualify.leadIntent = 'rental';
    }
  }
  if (qualify.shortTermAccept) {
    const confirmed = await confirmClientShortTermAccept(confirmInput);
    creditsTotal += confirmed.credits;
    if (!confirmed.shortTermAccept) {
      console.error('ol-bot short_term_accept confirm mismatch', { text });
      qualify.shortTermAccept = false;
    }
  }
  if (qualify.clientIntent.affirmative) {
    const confirmed = await confirmClientAffirmative(confirmInput);
    creditsTotal += confirmed.credits;
    if (!confirmed.affirmative) {
      console.error('ol-bot affirmative confirm mismatch', { text });
      qualify.clientIntent.affirmative = false;
    }
  }
  if (qualify.clientIntent.negative) {
    const confirmed = await confirmClientNegative(confirmInput);
    creditsTotal += confirmed.credits;
    if (!confirmed.negative) {
      console.error('ol-bot negative confirm mismatch', { text });
      qualify.clientIntent.negative = false;
    }
  }
  if (qualify.clientIntent.flexAccept) {
    const confirmed = await confirmClientFlexAccept(confirmInput);
    creditsTotal += confirmed.credits;
    if (!confirmed.flexAccept) {
      console.error('ol-bot flex_accept confirm mismatch', { text });
      qualify.clientIntent.flexAccept = false;
    }
  }
  if (qualify.clientIntent.flexReject) {
    const confirmed = await confirmClientFlexReject(confirmInput);
    creditsTotal += confirmed.credits;
    if (!confirmed.flexReject) {
      console.error('ol-bot flex_reject confirm mismatch', { text });
      qualify.clientIntent.flexReject = false;
    }
  }
  if (qualify.clientIntent.offerRejectReason) {
    const confirmed = await confirmClientOfferRejectReason(confirmInput);
    creditsTotal += confirmed.credits;
    if (!confirmed.offerRejectReason) {
      console.error('ol-bot offer_reject_reason confirm mismatch', { text });
      qualify.clientIntent.offerRejectReason = false;
    }
  }
  if (
    qualify.housingRoom
    || qualify.types.some((code) => code === 10 || code === 11)
  ) {
    const confirmed = await confirmClientHousingRoom(confirmInput);
    creditsTotal += confirmed.credits;
    if (!confirmed.housingRoom) {
      console.error('ol-bot housing_room confirm mismatch', { text });
      qualify.housingRoom = false;
      qualify.types = qualify.types.filter((code) => code !== 10 && code !== 11);
    }
  }
  if (qualify.guests != null) {
    const confirmed = await confirmClientGuests({
      ...confirmInput,
      claimed: qualify.guests,
    });
    creditsTotal += confirmed.credits;
    if (confirmed.guests !== qualify.guests) {
      console.error('ol-bot guests confirm mismatch', {
        text,
        claimed: qualify.guests,
        confirmed: confirmed.guests,
      });
      qualify.guests = confirmed.guests;
      qualify.residents = confirmed.guests == null
        ? null
        : residentsFromGuests(confirmed.guests);
    }
  }
  if (
    claimedIntentFlag(parsed, 'offer_reject', 'offerReject')
    && !qualify.clientIntent.wantsOperator
    && !qualify.clientIntent.wantsEnd
  ) {
    const confirmed = await confirmClientOfferReject(confirmInput);
    creditsTotal += confirmed.credits;
    if (!confirmed.offerReject) {
      console.error('ol-bot offer_reject confirm mismatch', { text });
      qualify.clientIntent.offerReject = false;
    } else {
      qualify.clientIntent.offerReject = true;
    }
  } else if (qualify.clientIntent.wantsOperator || qualify.clientIntent.wantsEnd) {
    qualify.clientIntent.offerReject = false;
  }
  if (qualify.clientIntent.sharingAccept) {
    const confirmed = await confirmClientSharingAccept(confirmInput);
    creditsTotal += confirmed.credits;
    if (!confirmed.sharingAccept) {
      console.error('ol-bot sharing_accept confirm mismatch', { text });
      qualify.clientIntent.sharingAccept = false;
    }
  }
  if (qualify.wholeApartment) {
    const confirmed = await confirmClientWholeApartment(confirmInput);
    creditsTotal += confirmed.credits;
    if (!confirmed.wholeApartment) {
      console.error('ol-bot whole_apartment confirm mismatch', { text });
      qualify.wholeApartment = false;
    }
  }
  if (qualify.housingBoth) {
    const confirmed = await confirmClientHousingBoth(confirmInput);
    creditsTotal += confirmed.credits;
    if (!confirmed.housingBoth) {
      console.error('ol-bot housing_both confirm mismatch', { text });
      qualify.housingBoth = false;
    }
  }
  if (qualify.clientIntent.qualifyRefusal) {
    const confirmed = await confirmClientQualifyRefusal(confirmInput);
    creditsTotal += confirmed.credits;
    if (!confirmed.qualifyRefusal) {
      console.error('ol-bot qualify_refusal confirm mismatch', { text });
      qualify.clientIntent.qualifyRefusal = false;
    }
  }
  if (qualify.clientIntent.greetingOnly) {
    const confirmed = await confirmClientGreetingOnly(confirmInput);
    creditsTotal += confirmed.credits;
    if (!confirmed.greetingOnly) {
      console.error('ol-bot greeting_only confirm mismatch', { text });
      qualify.clientIntent.greetingOnly = false;
    }
  }
  if (qualify.clientIntent.imageMention) {
    const confirmed = await confirmClientImageMention(confirmInput);
    creditsTotal += confirmed.credits;
    if (!confirmed.imageMention) {
      console.error('ol-bot image_mention confirm mismatch', { text });
      qualify.clientIntent.imageMention = false;
    }
  }
  if (qualify.clientIntent.areaFlexible) {
    const confirmed = await confirmClientAreaFlexible(confirmInput);
    creditsTotal += confirmed.credits;
    if (!confirmed.areaFlexible) {
      console.error('ol-bot area_flexible confirm mismatch', { text });
      qualify.clientIntent.areaFlexible = false;
    }
  }
  return {
    ...emptyQualifyExtract(),
    ...finalized,
    ...qualify,
    credits: creditsTotal,
  };
}
