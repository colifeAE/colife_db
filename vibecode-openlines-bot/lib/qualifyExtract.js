import { chatCompletions } from './vibe.js';
import { areaDirectory, matchAreasInText } from './handbook.js';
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
import { looksLikeBothApartmentAndRoom, looksLikeRoomRequest } from './scenarios.js';

const ALLOWED_TYPES = new Set([0, 1, 2, 3, 10, 11]);
const ALLOWED_RESIDENTS = new Set(['alone', 'couple', 'family', 'friends']);
const ALLOWED_CURRENCIES = new Set(['HKD', 'AED', 'USD']);

/** @type {((input: { text: string, today: string, previousDate: string|null }) => Promise<object|string|null>|object|string|null)|null} */
let qualifyHook = null;

/**
 * @typedef {object} QualifyExtractResult
 * @property {string|null} moveInDate
 * @property {string|null} moveInWindowEnd
 * @property {number|null} budget
 * @property {string|null} budgetCurrency
 * @property {boolean} unlimitedBudget
 * @property {number|null} periodMonths
 * @property {number[]} types
 * @property {boolean} housingBoth
 * @property {string[]} area
 * @property {string|null} residents
 * @property {number|null} guests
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
 * @returns {QualifyExtractResult}
 */
function emptyQualifyExtract() {
  return {
    moveInDate: null,
    moveInWindowEnd: null,
    budget: null,
    budgetCurrency: null,
    unlimitedBudget: false,
    periodMonths: null,
    types: [],
    housingBoth: false,
    area: [],
    residents: null,
    guests: null,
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
 * True when the amount is the price of a named listing, not the client budget.
 *
 * @param {string} text
 * @param {number} amount
 * @returns {boolean}
 */
export function clientAmountIsListingPrice(text, amount) {
  const t = String(text || '');
  if (/\b(budget|бюджет|afford|can pay|i can do|up to|max(?:imum)?|under)\b|до\s+\d/i.test(t)) {
    return false;
  }
  if (!clientTextHasAmount(t, amount)) return false;
  return /\b(listing|property|apartment|room|ad|comment(?:ed)?)\b|объявлен|квартир|комнат/i.test(t);
}

/**
 * @param {string} text
 * @returns {boolean}
 */
export function clientUnlimitedBudget(text) {
  return /бюджет\s*не\s*(ограничен|важен|имеет\s*значения)|не\s*ограничен\s*бюджет|unlimited\s*budget|no\s*budget\s*limit|budget\s*(doesn'?t|does\s*not)\s*matter|any\s*budget/i.test(
    String(text || ''),
  );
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
 * @param {string} text
 * @param {number} code
 * @returns {boolean}
 */
function typeNamedInText(text, code) {
  const t = String(text || '');
  if (code === 11) return /\bensuite(?:\s+room)?\b|ensuit|ансьют|ансуит/i.test(t);
  if (code === 10) return /\bsingle(?:\s+room)?\b|сингл/i.test(t);
  if (code === 0) return /\bstudio\b|студи/i.test(t);
  if (code === 3) return /\b3\s*-?\s*br\b|\b3\s*bedrooms?\b|3[- ]?комнат|трёхкомнат|трехкомнат/i.test(t);
  if (code === 2) return /\b2\s*-?\s*br\b|\b2\s*bedrooms?\b|2[- ]?комнат|двухкомнат/i.test(t);
  if (code === 1) return /\b1\s*-?\s*br\b|\b1\s*bedrooms?\b|1[- ]?комнат|однокомнат|\b1\s*bh\b/i.test(t);
  return false;
}

/**
 * @param {string} text
 * @param {number} period
 * @returns {boolean}
 */
export function clientPeriodMatchesText(text, period) {
  const t = String(text || '')
    .replace(/\b(?:one|a|\d+)\s*-?\s*months?\s+(?:security\s+)?deposit\b/gi, ' ')
    .replace(/\b(?:security\s+)?deposit\s+(?:of\s+)?(?:one|a|\d+)\s*-?\s*months?\b/gi, ' ')
    .replace(/\bдепозит\w*\s+(?:в\s+размере\s+)?\d+\s*месяц\w*/gi, ' ')
    .replace(/\b\d+\s*месяц\w*\s+депозит\w*/gi, ' ');
  const p = Number(period);
  if (!Number.isFinite(p) || p <= 0) return false;
  const stayWindow = extractStayWindow(t);
  if (stayWindow && Math.abs(Number(stayWindow.period) - p) < 0.051) return true;
  const delayOnly = /(?:^|[^\p{L}\p{N}])(?:in|через)\s+(?:about|approximately|approx\.?|roughly|~|примерно|около)?\s*\d+(?:[.,]\d+)?\s*(?:months?|мес|месяц)/iu.test(t)
    && !/(?:for|stay|на\s+срок|аренд|прожив|months?\s+stay)/i.test(t);
  if (delayOnly) return false;
  const weeks = t.match(/(?:for|на|сроком)?\s*(\d+(?:[.,]\d+)?)\s*(?:weeks?|недел\p{L}*)/iu)
    || t.match(/住兩個星期|住两星期|兩個星期|两个星期/);
  if (weeks) {
    const n = weeks[1] ? Number.parseFloat(String(weeks[1]).replace(',', '.')) : 2;
    if (Number.isFinite(n) && n > 0 && Math.abs((n / 4) - p) < 0.051) return true;
    if (n === 2 && Math.abs(p - 0.5) < 0.051) return true;
  }
  const frac = t.match(/(?<![\d.])(\d+[.,]\d+)\s*(?:month|months|мес|месяц)/i);
  if (frac && Math.abs(Number.parseFloat(frac[1].replace(',', '.')) - p) < 0.051) return true;
  const months = t.match(/(?<![\d.,])(\d+)\s*(?:month|months|мес|месяц)/i);
  if (months && Number.parseInt(months[1], 10) === p) return true;
  if (p === 1 && /на\s*месяц|for\s*a?\s*month|1\s*month|one\s*month|a\s*month/i.test(t)) return true;
  if (p === 2 && /(?:two|2)\s*months?|два\s*месяц|на\s*два\s*месяц/i.test(t)) return true;
  if (p === 3 && /(?:three|3)\s*months?|три\s*месяц|на\s*три\s*месяц/i.test(t)) return true;
  if (
    p === 12
    && /(?:for\s+)?(?:a\s+|one\s+|1\s+)?year\b|на\s+год|год\s+аренд|\b12\s*months?\b|ejari/i.test(t)
    && !/\b(?:this|next|last)\s+year\b/i.test(t)
  ) {
    return true;
  }
  const range = t.match(/(?<![\d.])(\d+)\s*[-–—]\s*(\d+)\s*(?:month|months|мес|месяц)/i);
  if (range && Number.parseInt(range[2], 10) === p) return true;
  return false;
}

/**
 * @param {string} name
 * @param {number|null|undefined} botId
 * @param {number|null|undefined} portalId
 * @returns {string|null}
 */
function canonicalizeAreaName(name, botId, portalId) {
  const raw = String(name || '').trim();
  if (!raw) return null;
  const { names, aliases } = areaDirectory(botId, portalId);
  const key = raw.toLowerCase();
  if (aliases[key]) return String(aliases[key]);
  const hit = names.find((row) => String(row).toLowerCase() === key);
  if (!hit) return null;
  const canonical = aliases[String(hit).toLowerCase()];
  return canonical ? String(canonical) : String(hit);
}

/**
 * @param {string} text
 * @param {string} residents
 * @returns {boolean}
 */
function residentsNamedInText(text, residents) {
  const t = String(text || '');
  if (residents === 'family') {
    return /(?:child|children|kids?|семья|семь|с\s+реб[её]н|с\s+детьми)/i.test(t)
      || (/\b\d+\s*adults?\b/i.test(t) && /(?:child|children|kids?)/i.test(t));
  }
  if (residents === 'alone') {
    return /\b(myself|alone|1\s*person|one\s*person|один|одна|solo)\b/i.test(t)
      || /(?:^|[^\d])1\s*(?:person|people|adult|человек|чел)/i.test(t);
  }
  if (residents === 'couple') {
    return /\b(couple|двое|пара|for\s*two|2\s*people|2\s*adults?|на\s*двоих)\b/i.test(t);
  }
  if (residents === 'friends') {
    return /\b(friends|друзья)\b/i.test(t)
      || /(?:[3-9]|1\d|20)\s*(?:people|persons|guests|adults?|человек|чел)/i.test(t);
  }
  return false;
}

/**
 * @param {string} text
 * @param {number} guests
 * @returns {boolean}
 */
function guestsNamedInText(text, guests) {
  const t = String(text || '');
  const n = Number(guests);
  if (!Number.isInteger(n) || n < 1 || n > 20) return false;
  if (new RegExp(`(?:^|[^\\d])${n}\\s*(?:adults?|people|persons|guests|человек|чел|employees?)`, 'i').test(t)) {
    return true;
  }
  if (n === 1 && /\b(myself|alone|one\s*person|один|одна|solo)\b/i.test(t)) return true;
  if (n === 2 && /\b(couple|двое|пара|for\s*two|на\s*двоих)\b/i.test(t)) return true;
  const adultsChild = t.match(/(\d+)\s*adults?\s*(?:\+|and|&)?\s*(\d+)\s*(?:children|child|kids?)/i);
  if (adultsChild && Number(adultsChild[1]) + Number(adultsChild[2]) === n) return true;
  const adultsPlus = t.match(/(\d+)\s*adults?\s*[+]?\s*(?:and\s+)?(?:a\s+)?(?:child|kid)\b/i);
  if (adultsPlus && Number(adultsPlus[1]) + 1 === n) return true;
  return false;
}

/**
 * Drop model fields that the client text and catalog rules do not support.
 *
 * @param {string} text
 * @param {object|null|undefined} raw
 * @param {{ botId?: number|null, portalId?: number|null }} [opts]
 * @returns {Omit<QualifyExtractResult, 'moveInDate'|'moveInWindowEnd'|'credits'>}
 */
export function validateClientQualifyExtract(text, raw, opts = {}) {
  const payload = raw && typeof raw === 'object' ? raw : {};
  const result = {
    budget: null,
    budgetCurrency: null,
    unlimitedBudget: false,
    periodMonths: null,
    types: [],
    housingBoth: false,
    area: [],
    residents: null,
    guests: null,
  };
  if (payload.unlimited_budget === true || payload.unlimitedBudget === true) {
    if (clientUnlimitedBudget(text)) {
      result.unlimitedBudget = true;
      result.budget = UNLIMITED_BUDGET;
    }
  } else {
    const amount = Number(payload.budget);
    if (Number.isFinite(amount) && amount >= 1000 && amount < UNLIMITED_BUDGET) {
      const yearLike = amount >= 2000 && amount <= 2100 && !clientMarkedBudget(text);
      if (!yearLike && clientTextHasAmount(text, amount) && !clientAmountIsListingPrice(text, amount)) {
        const modelCurrency = String(payload.budget_currency || payload.budgetCurrency || '').toUpperCase();
        const textCurrency = statedBudgetCurrency(text);
        const currency = textCurrency
          || (ALLOWED_CURRENCIES.has(modelCurrency) ? modelCurrency : null);
        result.budget = Math.round(amount);
        result.budgetCurrency = currency;
      }
    }
  }
  const period = Number(payload.period_months ?? payload.periodMonths);
  if (Number.isFinite(period) && period > 0 && period <= 24 && clientPeriodMatchesText(text, period)) {
    result.periodMonths = period;
  }
  const types = normalizeQualifyTypes(payload.types);
  const namedTypes = types.filter((code) => typeNamedInText(text, code));
  if (looksLikeRoomRequest(text)) {
    result.types = namedTypes.filter((code) => code === 10 || code === 11);
  } else if (looksLikeBothApartmentAndRoom(text)) {
    result.housingBoth = true;
    result.types = [];
  } else {
    result.types = namedTypes.filter((code) => code >= 0 && code <= 3);
  }
  if (payload.housing_both === true || payload.housingBoth === true) {
    if (looksLikeBothApartmentAndRoom(text)) {
      result.housingBoth = true;
      result.types = [];
    }
  }
  const namedAreas = matchAreasInText(text, opts.botId ?? null, opts.portalId ?? null);
  const namedSet = new Set(namedAreas.map((row) => String(row).toLowerCase()));
  const rawAreas = Array.isArray(payload.area) ? payload.area : (payload.area ? [payload.area] : []);
  for (const item of rawAreas) {
    const canonical = canonicalizeAreaName(item, opts.botId ?? null, opts.portalId ?? null);
    if (canonical && namedSet.has(canonical.toLowerCase()) && !result.area.includes(canonical)) {
      result.area.push(canonical);
    }
  }
  const residents = String(payload.residents || '').toLowerCase();
  if (ALLOWED_RESIDENTS.has(residents) && residentsNamedInText(text, residents)) {
    result.residents = residents;
  }
  const guests = Number(payload.guests);
  if (guestsNamedInText(text, guests)) {
    result.guests = guests;
    if (!result.residents) {
      if (residentsNamedInText(text, 'family')) result.residents = 'family';
      else if (guests <= 1 && residentsNamedInText(text, 'alone')) result.residents = 'alone';
      else if (guests === 2 && residentsNamedInText(text, 'couple')) result.residents = 'couple';
      else if (guests >= 3 && residentsNamedInText(text, 'friends')) result.residents = 'friends';
    }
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
      state.apartmentType = apartmentTypeFromRooms(state.types[0]);
      state.extras.housingBoth = false;
    }
  }
  if (Array.isArray(extracted.area) && extracted.area.length) {
    state.area = extracted.area.map(String);
  }
  if (extracted.residents) state.residents = String(extracted.residents);
  if (extracted.guests != null && Number(extracted.guests) > 0) {
    state.extras.guests = Number(extracted.guests);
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
          period_months: null,
          types: [],
          housing_both: false,
          area: [],
          residents: null,
          guests: null,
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
        period_months: 3,
        types: [1],
        housing_both: false,
        area: ['JVC'],
        residents: 'alone',
        guests: 1,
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
        period_months: null,
        types: [],
        housing_both: false,
        area: [],
        residents: null,
        guests: null,
      }),
    },
  ]);
}

/**
 * Ask the model for move-in and qualify slots from the current client utterance.
 *
 * @param {{
 *   apiKey: string,
 *   model: string,
 *   text: string,
 *   previousDate?: string|null,
 *   botId?: number|null,
 *   portalId?: number|null,
 * }} input
 * @returns {Promise<QualifyExtractResult>}
 */
export async function extractClientQualify(input) {
  const text = String(input?.text || '').trim();
  const previousDate = input?.previousDate ? String(input.previousDate) : null;
  const today = todayIso();
  const opts = {
    botId: input?.botId ?? null,
    portalId: input?.portalId ?? null,
  };
  if (!text) return emptyQualifyExtract();
  if (qualifyHook) {
    return finalizeQualifyHook(await qualifyHook({ text, today, previousDate }), text, opts);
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
          'Return JSON only with keys move_in_date, budget, budget_currency, unlimited_budget, period_months, types, housing_both, area, residents, guests.',
          'Use null, false, or [] when this message does not name that slot. Do not invent unnamed values.',
          'A named day and month is a move-in date. If no year is written and that day already passed this year, still return this year\'s calendar day; runtime will move it to the next upcoming date.',
          'If the client wrote a year, including a two-digit year such as 20th Dec 26 or 20/12/26, keep that year. If that explicit-year date is already past, return null.',
          'Dotted dates are day/month: 20.12.2026 is 20 December 2026. Slash dates keep day/month only when one part cannot be a month: 20/12/2026 is 20 December 2026, 12/20/2026 is 20 December 2026. If both slash parts are 12 or less and different, such as 01/10/2027 or 10/01/2027, return null.',
          'ASAP, immediately, arriving, or landing with no other date: today. on my way with no other date: null. tomorrow: today plus 1 day. the day after tomorrow: today plus 2 days. in N days or in two weeks: today plus that interval.',
          'Chinese dates such as 十二月二十日 or 1月15日 are named move-in days.',
          'A named weekday with this or next is the next occurrence of that weekday, including next week if this week\'s day already passed. A bare weekday without this or next is null.',
          'A client budget plus a named day, such as 15k from 1 Feb, is still a move-in date. Apartment availability is not.',
          'Christmas or around Christmas: 25 December. Christmas Eve: 24 December. New Year: 1 January. before Christmas: null.',
          'Around or approximately a named day still uses that named day. Use the start date of a stay range for both routing and search.',
          'End of a named month, конец месяца, в конце месяца, EOY, or end of year: last day of that month or 31 December. Beginning, first week, 1st week, anytime, in, from, starting, or a bare month name without a day: the 1st. Next month: the 1st of the following month.',
          'Early or ранний named month without a day: the 1st of that month. Mid, middle, or середина: the 10th. Late or поздний: the 20th. During a named month without a day: null. Q1 or a quarter without a day: null. next week, this weekend, soon, after New Year, after Christmas: null.',
          previousDate
            ? 'If the client names only a day, use the saved month, not the current month. Keep that saved month when the day is still today or later. Use the month after the saved month only when that day in the saved month has already passed.'
            : 'A day without a month and no saved move-in date: null.',
          'Discount deadlines, promo windows, checkout dates, I leave on, leaving, moving out, lease end, visa expiry, and apartment availability dates are not move-in. A discount question is not a move-in even if it mentions the end of a month.',
          'budget is the monthly amount the client wrote, as a number. 15k is 15000. For a range use the high end. unlimited_budget true only if the client said the budget is unlimited. budget_currency is HKD, AED, or USD only when named, otherwise null. Years 2000-2100 are not a budget unless marked as money. A listing or property price is not the client budget unless they say it is their budget.',
          'period_months is the stay length. 2 weeks is 0.5. a year is 12. in N months as a move-in delay is not a stay length. A deposit length such as 1 month deposit is not a stay length.',
          'types uses 0 studio, 1 one-bedroom, 2 two-bedroom, 3 three-bedroom, 10 single room, 11 ensuite. housing_both true only if the client asked for apartment and room.',
          'area is only a district the client named. residents is alone, couple, family, or friends. guests is the people count.',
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
  return {
    ...emptyQualifyExtract(),
    ...finalized,
    ...qualify,
    credits: Number.isFinite(credits) ? credits : 0,
  };
}
