import { chatCompletions } from './vibe.js';
import { matchAreasInText } from './handbook.js';
import {
  calendarMoveInDate,
  convertStatedBudget,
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
import { applyClientIntent, emptyClientIntent, normalizeClientIntent } from './clientIntent.js';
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
 * @param {{ botId?: number|null, portalId?: number|null, shortTermNoticeSent?: boolean }} [opts]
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
  if (payload.unlimited_budget === true || payload.unlimitedBudget === true) {
    result.unlimitedBudget = true;
    result.budget = UNLIMITED_BUDGET;
  } else {
    const amount = validatedClientAmount(text, payload.budget);
    if (amount != null && amount !== result.listingPrice) {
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
  const namedAreas = matchAreasInText(text, opts.botId ?? null, opts.portalId ?? null);
  if (namedAreas.length) {
    result.area = namedAreas.map(String);
  }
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
    state.apartmentType = 'room';
    state.types = [];
    state.extras.housingBoth = false;
  } else if (extracted.wholeApartment) {
    state.apartmentType = 'apartment';
    state.types = [];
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
    const rentalLocked = state.extras.leadIntent === 'rental'
      || Boolean(state.routingMoveInDate || state.savedMoveInDate)
      || Number(state.budget) > 0
      || Number(state.period) > 0
      || Boolean(state.apartmentType)
      || (Array.isArray(state.shownLinks) && state.shownLinks.length > 0);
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
    state.period = 1;
    state.extras.shortTermAccepted = true;
  }
  if (extracted.clientIntent) {
    applyClientIntent(state, extracted.clientIntent);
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
 * Ask the model for move-in and qualify slots from the current client utterance.
 *
 * @param {{
 *   apiKey: string,
 *   model: string,
 *   text: string,
 *   previousDate?: string|null,
 *   previousBotText?: string|null,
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
  const shortTermNoticeSent = Boolean(input?.shortTermNoticeSent);
  const today = todayIso();
  const opts = {
    botId: input?.botId ?? null,
    portalId: input?.portalId ?? null,
    shortTermNoticeSent,
  };
  if (!text) return emptyQualifyExtract();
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
          'Return JSON only with keys move_in_date, budget, budget_currency, unlimited_budget, listing_price, period_months, types, housing_both, housing_room, whole_apartment, area, residents, guests, lead_intent, short_term_accept, wants_operator, wants_booking, offer_reject, offer_reject_reason, affirmative, negative, qualify_refusal, more_options, all_options, area_flexible, image_mention, greeting_only, language_switch, kb_question, flex_accept, flex_reject, sharing_accept.',
          'Use null, false, or [] when this message does not name that slot. Do not invent unnamed values.',
          'Boolean intent flags are true only when this message means that, in any language or phrasing. wants_operator is a request for a human, manager, or operator. wants_booking is viewing, booking, or taking a shown unit. offer_reject is refusing the shown options. offer_reject_reason is true when that refusal names price, area, type, size, or another reason. affirmative is agreement with the previous bot question. negative is refusal of that question. qualify_refusal is refusing to name a still-missing qualify field, such as I do not know, not I do not know the exact date. more_options asks for the next options. all_options asks to see all matching listings or every available option. Saying the client will check, look at, or review the shown options is not all_options. area_flexible says the area does not matter or should change. image_mention says the client already sent a photo the bot cannot see; asking the bot to send a picture is false. greeting_only is a greeting with no rental details. language_switch is en, ru, or yue only when the client asks to change reply language, otherwise null. kb_question is long_stay only when this message asks whether a long-term stay is allowed, or whether they can stay long-term or for a year. A question about the minimum stay, the shortest stay, or whether a short stay such as 2 weeks is allowed is not kb_question. kb_question is whatsapp only when this message asks for WhatsApp or another phone contact. kb_question is discount only when this message asks about a discount or promo. A question about bathroom, sharing, location, pets, furniture, or another amenity is not kb_question. A statement that the client wants a long-term stay is the stay length, not kb_question. flex_accept agrees to a shown alternative stay, date, type, or budget. flex_reject refuses that alternative. sharing_accept agrees to consider a coliving room.',
          'A named day and month is a move-in date. If no year is written and that day already passed this year, still return this year\'s calendar day; runtime will move it to the next upcoming date.',
          'If the client wrote a year, including a two-digit year such as 20th Dec 26 or 20/12/26, keep that year. If that explicit-year date is already past, return null.',
          'Dotted dates are day/month: 20.12.2026 is 20 December 2026. Slash dates keep day/month only when one part cannot be a month: 20/12/2026 is 20 December 2026, 12/20/2026 is 20 December 2026. If both slash parts are 12 or less and different, such as 01/10/2027 or 10/01/2027, return null.',
          'ASAP, immediately, arriving, or landing with no other date: today. on my way with no other date: null. tomorrow: today plus 1 day. the day after tomorrow: today plus 2 days. in N days or in two weeks: today plus that interval.',
          'Chinese dates such as 十二月二十日 or 1月15日 are named move-in days.',
          'A named weekday with this or next is the next occurrence of that weekday, including next week if this week\'s day already passed. A bare weekday without this or next is null.',
          'A client budget plus a named day, such as 15k from 1 Feb, is still a move-in date. Apartment availability is not.',
          'Christmas or around Christmas: 25 December. Christmas Eve: 24 December. New Year: 1 January. before Christmas: null.',
          'Around or approximately a named day still uses that named day. Around or approximately a named month without a day, such as around April next year, is null. Use the start date of a stay range for both routing and search.',
          'End of a named month, конец месяца, в конце месяца, EOY, or end of year: last day of that month or 31 December. Beginning, first week, 1st week, anytime, in, from, starting, or a bare month name without a day: the 1st. Next month: the 1st of the following month.',
          'Early or ранний named month without a day: the 1st of that month. Mid, middle, or середина: the 10th. Late or поздний: the 20th. During a named month without a day: null. Q1 or a quarter without a day: null. next week, this weekend, soon, after New Year, after Christmas: null.',
          previousDate
            ? 'If the client names only a day, use the saved month, not the current month. Keep that saved month when the day is still today or later. Use the month after the saved month only when that day in the saved month has already passed.'
            : 'A day without a month and no saved move-in date: null.',
          'Discount deadlines, promo windows, checkout dates, I leave on, leaving, moving out, lease end, visa expiry, and apartment availability dates are not move-in. A discount question is not a move-in even if it mentions the end of a month.',
          'budget is the monthly amount the client is ready to pay, as a number. 15k is 15000. For a range use the high end. unlimited_budget true only if the client said the budget is unlimited. budget_currency is HKD, AED, or USD only when named, otherwise null. Years 2000-2100 are not a budget unless marked as money.',
          'listing_price is the advertised or asked unit price, as a number, when the client is asking about that listing rather than stating their own budget. 15k is 15000. A listing or property price is not the client budget unless they say it is their budget. Asking whether a named price is still available is listing_price, not budget. If the same amount is both, put it in listing_price and leave budget null.',
          'period_months is the stay length. 2 weeks is 0.5. weekly, per week, or less than a month is under 1, for example 0.25 or 0.5. A stay range such as 26th of Dec to Jan 4th is the length of that range in months, under 1 when it is shorter than 30 days. a year is 12. 一年 or 一年以上 is 12. A long-term apartment, long stay, long-term rent, 長租, or долгосрочная аренда without a shorter named stay is 12. A question whether long stay is allowed is not the client stay length. in N months as a move-in delay is not a stay length. A deposit length such as 1 month deposit is not a stay length. next year in a move-in phrase is not a stay length.',
          'types uses 0 studio, 1 one-bedroom, 2 two-bedroom, 3 three-bedroom, 10 single room, 11 ensuite. housing_both true only if the client asked for apartment and room. housing_room true if the client wants a room, including when no bedroom or sharing code is named. whole_apartment true if the client wants a whole apartment or flat.',
          'area is only a district the client named. residents is alone, couple, family, or friends. guests is the people count.',
          'lead_intent is rental, tenant, recruiting, corporate, or non_target. tenant is a current resident with a stay, repair, move-out, or renewal issue. recruiting is a job or vacancy request. corporate is company or staff housing. non_target is partnership, cooperation, or another non-rental request. A WhatsApp, phone, Instagram, viewing, discount, or long-stay question is rental, not non_target. Otherwise rental. short_term_accept true only if the bot already asked the 30-day minimum and the client agrees, including yes, yes I am, ok, or 30 days is fine. Do not invent unnamed slots.',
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
  if (qualify.clientIntent.kbQuestion) {
    const confirmed = await confirmClientKbQuestion({ apiKey: input.apiKey, model: input.model, text });
    creditsTotal += confirmed.credits;
    applyConfirmedKbQuestion(qualify, confirmed);
  }
  if (qualify.clientIntent.allOptions) {
    const confirmed = await confirmClientAllOptions({ apiKey: input.apiKey, model: input.model, text });
    creditsTotal += confirmed.credits;
    if (!confirmed.allOptions) {
      console.error('ol-bot all_options confirm mismatch', { text });
      qualify.clientIntent.allOptions = false;
    }
  }
  return {
    ...emptyQualifyExtract(),
    ...finalized,
    ...qualify,
    credits: creditsTotal,
  };
}
