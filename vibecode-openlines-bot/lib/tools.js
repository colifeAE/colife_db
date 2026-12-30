import { loadOfferApartments } from './catalog.js';
import { canReplaceCategory } from './categories.js';
import {
  classifyBudgetTarget,
  convertPriceVariants,
  daysToCheckinFromMoveInDate,
  getPriceToCheck,
  addMonthsToMoveInDate,
  mergeSearchExcludeIds,
  calendarMoveInDate,
  upcomingClientMoveInDate,
  periodCoveredByLadder,
  rememberShownCatalogFromText,
  resolveClientMoveInDate,
  searchMoveInDate,
  catalogMoveInSearchArgs,
  searchApartments,
  skipMissingCatalogApartmentTypes,
  catalogMoveInMissKind,
  catalogAvailableFromLabel,
  unitFitsMoveIn,
  unitFitsMoveInWindow,
  catalogSearchLimit,
  budgetPriceForSearch,
  extractApartmentIdsFromUrl,
  extractHttpUrls,
  refreshEmptySearchProbe,
  emptySearchProbeInstruction,
  emptySearchHandoffDue,
  applyOfferedEmptySearchFlex,
  decorateEmptySearchOffer,
  emptySearchOfferInstruction,
  offeredQuotePeriod,
  offeredQuoteMoveIn,
  nextEmptySearchLadderSteps,
  applyEmptySearchLadderStep,
  emptySearchLadderOffer,
  oobRejectLadderDue,
  nextOobRejectLadderSteps,
} from './searchApartment.js';
import { bucketEscalateReason } from './analytics.js';
import {
  activateScenario,
  applyClientMoveInDate,
  blockApartmentCatalogTools,
  extractUnitNumber,
  isCatalogUnitConfirmed,
  isPostponedMoveIn,
  isUnitInFocus,
  namedUnitFromDialog,
  loadScenarioNames,
  resolveApartmentType,
  roomsFromCatalogType,
  scenarioForCategory,
} from './scenarios.js';
import {
  APARTMENT_TYPE_CODES,
  SHARING_TYPE_CODES,
  coerceTypesForApartmentIntent,
  isWholeApartmentIntent,
  occupancyGuestCount,
  occupancySearchMinPrice,
} from './types.js';
import {
  crmWritesAllowed,
  writeCategory,
  writeChatStatus,
  writeLeaveSnapshot,
  writeMoveInDate,
} from './crm.js';
import { clientIntentFlag, shownTypePriceAskAmount } from './clientIntent.js';
import { clientTextHasAmount } from './qualifyExtract.js';
import { classifiedBotReplyActs, classifyBotReplyForText } from './askedQualifyFields.js';
import {
  guardMakeAnswer,
  overBudgetOfferCaption,
  nextOobTypeDown,
  oobApartmentLadderExhausted,
  oobSharingAskDue,
  nonTargetGoodbyeGate,
  oobLeaveGate,
  sharingLeaveGate,
  unitFitLeaveGate,
  leaveReasonAsksHuman,
} from './answerGuard.js';

/**
 * @param {string} unitNumber
 * @param {object[]} apartments
 * @returns {object|null}
 */
/**
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {number}
 */
/**
 * Keep the named districts after search leaves them for island-wide options.
 *
 * @param {import('./state.js').DialogState} state
 * @param {unknown} requestedArea
 * @returns {void}
 */
function rememberDroppedNamedArea(state, requestedArea) {
  const named = (Array.isArray(requestedArea) ? requestedArea : []).map(String).filter(Boolean);
  if (named.length) state.extras.oobRequestedArea = named;
  state.area = [];
  state.extras.areaFlexible = true;
  state.extras.oobAreaDropped = true;
}

function catalogPortalId(state) {
  const id = Number(state?.extras?.portalId);
  return Number.isFinite(id) && id > 0 ? id : 0;
}

export function findByUnitNumber(unitNumber, apartments) {
  const needle = String(unitNumber || '').trim().toLowerCase();
  if (!needle || !Array.isArray(apartments)) return null;
  for (const item of apartments) {
    if (item?.isTest) continue;
    const uid = String(item.uid ?? item.apartmentId ?? '').trim().toLowerCase();
    const unit = String(item.unitNumber || '').trim().toLowerCase();
    const sku = String(item.sku || '').trim().toLowerCase();
    if (uid && uid === needle) return item;
    if (unit && unit === needle) return item;
    if (sku && sku === needle) return item;
  }
  for (const item of apartments) {
    if (item?.isTest) continue;
    const m = String(item.title || '').match(/\b(\d+(?:[./-]\d+[a-zA-Z]?)*)\b/);
    if (m && m[1].toLowerCase() === needle) return item;
  }
  return null;
}

/**
 * @param {number[]|undefined} types
 * @param {number|null|undefined} [portalId]
 * @param {number|null|undefined} [period] stay length in months
 * @param {string|null|undefined} [moveInDate]
 * @param {number|null|undefined} [guests]
 * @param {string|null|undefined} [currency]
 * @param {string|null|undefined} [windowStart]
 * @returns {{ min_price?: number, count?: number, period?: number|null, error?: string }}
 */
export function getMinPrice(types, portalId = null, period = null, moveInDate = null, guests = null, currency = null, windowStart = null) {
  const apartments = loadOfferApartments(portalId);
  const floor = occupancySearchMinPrice(guests, currency);
  let pool = apartments.filter((item) => {
    if (!(floor > 0)) return true;
    const price = budgetPriceForSearch(item, period);
    return Number.isFinite(price) && price >= floor;
  });
  const searchTypes = skipMissingCatalogApartmentTypes(types, apartments);
  if (searchTypes.length) {
    const wanted = new Set(searchTypes);
    pool = pool.filter((item) => wanted.has(roomsFromCatalogType(item.type)));
  }
  const stay = period != null && Number(period) > 0 ? Number(period) : null;
  const moveIn = calendarMoveInDate(moveInDate) || calendarMoveInDate(new Date().toISOString().slice(0, 10));
  const windowFrom = calendarMoveInDate(windowStart);
  pool = pool.filter((item) => {
    const fit = windowFrom && moveIn && windowFrom !== moveIn
      ? unitFitsMoveInWindow(item.availableFrom, windowFrom, moveIn)
      : unitFitsMoveIn(item.availableFrom, moveIn);
    return fit.known && fit.fits === true;
  });
  const prices = pool
    .map((item) => budgetPriceForSearch(item, stay))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!prices.length) return { error: 'not_found' };
  return { min_price: Math.min(...prices), count: pool.length, period: stay };
}

/**
 * Cheapest catalog price for a stay, without the move-in date window.
 *
 * @param {number|null|undefined} portalId
 * @param {number|null|undefined} period
 * @param {number|null|undefined} [guests]
 * @param {string|null|undefined} [currency]
 * @returns {number|null}
 */
export function catalogGeneralMinPrice(portalId, period = null, guests = null, currency = null) {
  const stay = period != null && Number(period) > 0 ? Number(period) : null;
  const floor = occupancySearchMinPrice(guests, currency);
  const prices = loadOfferApartments(portalId)
    .map((item) => budgetPriceForSearch(item, stay))
    .filter((n) => !(floor > 0) || n >= floor)
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!prices.length) return null;
  return Math.min(...prices);
}

/**
 * Raw catalog period label for a stay length (months).
 *
 * @param {Array<{ period?: string, price?: string|number }>} variants
 * @param {number|null|undefined} periodMonths
 * @returns {string}
 */
export function matchPeriodLabel(variants, periodMonths) {
  if (periodMonths == null || !Number.isFinite(Number(periodMonths))) return '';
  const stay = Number(periodMonths);
  for (const v of variants || []) {
    const label = String(v?.period || '').trim();
    if (!label) continue;
    const range = label.match(/(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)/);
    if (range) {
      const min = Number(range[1]);
      const max = Number(range[2]);
      if (stay >= min && stay <= max) return label;
      continue;
    }
    const n = Number.parseFloat(label);
    if (Number.isFinite(n) && n === stay) return label;
  }
  const ladder = convertPriceVariants({ priceVariants: variants || [], priceUnit: 'month' });
  const price = getPriceToCheck(ladder, stay);
  if (price == null) return '';
  for (const v of variants || []) {
    const label = String(v?.period || '').trim();
    const n = Number.parseFloat(label);
    const p = Number.parseFloat(String(v?.price || '').replace(/\s+/g, ''));
    if (Number.isFinite(n) && n >= stay && p === price) return label;
  }
  for (const v of variants || []) {
    const p = Number.parseFloat(String(v?.price || '').replace(/\s+/g, ''));
    if (p === price) return String(v?.period || '').trim();
  }
  return '';
}

/**
 * Apply a catalog unit hit onto dialog state (robot path + get_apartment tool).
 *
 * @param {import('./state.js').DialogState} state
 * @param {object|null} found
 * @returns {object|null}
 */
export function applyCatalogUnitToState(state, found) {
  if (!found) {
    state.unitLookupStatus = 'not_found';
    return null;
  }
  state.unitLookupStatus = 'found';
  const catalogUnit = String(found.unitNumber || found.sku || '').trim();
  if (catalogUnit) state.unitNumber = catalogUnit;
  state.extras.unitLookupKey = String(state.unitNumber || '').trim();
  state.extras.unitAvailableFrom = String(found.availableFrom || '');
  const rooms = roomsFromCatalogType(found.type);
  if (rooms != null && !state.types.length) state.types = [rooms];
  if (found.area && !state.area.length) state.area = [String(found.area)];
  return found;
}

/**
 * Catalog units whose headline or ladder price equals the named listing amount.
 *
 * @param {number|null|undefined} portalId
 * @param {number} amount
 * @returns {object[]}
 */
export function findCatalogByListedPrice(portalId, amount) {
  const n = Math.round(Number(amount));
  if (!Number.isFinite(n) || n <= 0) return [];
  return loadOfferApartments(portalId).filter((item) => {
    if (Math.round(Number(item.price)) === n) return true;
    return convertPriceVariants(item).some((row) => Math.round(Number(row.price)) === n);
  });
}

/**
 * Catalog apartments whose links were already sent to the client.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {object[]}
 */
export function shownCatalogApartments(state) {
  const shownIds = new Set(mergeSearchExcludeIds(state || {}));
  if (!shownIds.size) return [];
  return loadOfferApartments(catalogPortalId(state)).filter((item) => {
    const id = Number(item?.apartmentId ?? item?.uid);
    return Number.isFinite(id) && shownIds.has(id);
  });
}

/**
 * Catalog type facts for units already shown to the client.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {string}
 */
export function shownCatalogFactsLine(state) {
  const bits = shownCatalogApartments(state).map((item) => {
    const unit = String(item?.unitNumber || '').trim();
    const type = String(item?.type || '').trim();
    if (!type) return '';
    return unit ? `unit ${unit} ${type}` : type;
  }).filter(Boolean);
  if (!bits.length) return '';
  return `Shown catalog units: ${bits.join('; ')}. Name each shown unit by this catalog type. Listing copy that says private room means a private bedroom in a shared flat.`;
}

/**
 * True when the model should receive separate room and apartment catalog floors.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @param {number[]|null|undefined} types
 * @returns {boolean}
 */
function shouldQuoteSplitCatalogMins(state, types) {
  if (state?.extras?.housingBoth) return true;
  const codes = (Array.isArray(types) ? types : []).map(Number).filter((n) => Number.isFinite(n));
  const hasApartment = codes.some((code) => APARTMENT_TYPE_CODES.includes(code));
  const hasRoom = codes.some((code) => SHARING_TYPE_CODES.includes(code));
  if (hasApartment && hasRoom) return true;
  return !codes.length && !String(state?.apartmentType || '');
}

/**
 * Room and apartment catalog floors for the saved stay and move-in.
 *
 * @param {number|null|undefined} portalId
 * @param {number|null|undefined} period
 * @param {string|null|undefined} moveIn
 * @param {number|null|undefined} guests
 * @param {string|null|undefined} currency
 * @param {string|null|undefined} windowStart
 * @returns {{ room_min_price?: number, apartment_min_price?: number }}
 */
function splitCatalogMinPrices(portalId, period, moveIn, guests, currency, windowStart) {
  const rooms = getMinPrice(SHARING_TYPE_CODES, portalId, period, moveIn, guests, currency, windowStart);
  const apartments = getMinPrice(APARTMENT_TYPE_CODES, portalId, period, moveIn, guests, currency, windowStart);
  /** @type {{ room_min_price?: number, apartment_min_price?: number }} */
  const out = {};
  if (rooms.min_price != null) out.room_min_price = rooms.min_price;
  if (apartments.min_price != null) out.apartment_min_price = apartments.min_price;
  return out;
}

/**
 * Model instruction for separate room and apartment catalog floors.
 *
 * @param {{ room_min_price?: number, apartment_min_price?: number }|null|undefined} result
 * @returns {string}
 */
function splitCatalogMinInstruction(result) {
  const room = Number(result?.room_min_price);
  const apartment = Number(result?.apartment_min_price);
  const bits = [];
  if (Number.isFinite(room) && room > 0) bits.push(`Rooms start from ${room}.`);
  if (Number.isFinite(apartment) && apartment > 0) bits.push(`Apartments start from ${apartment}.`);
  if (!bits.length) return '';
  return `${bits.join(' ')} If the client asked how much rooms or apartments cost, quote these catalog floors. Do not use a room floor as the apartment floor. Do not invent prices.`;
}

/**
 * True when the named amount is a headline or ladder price of an already shown unit.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @param {number|null|undefined} amount
 * @returns {boolean}
 */
export function shownCatalogHasAmount(state, amount) {
  const n = Math.round(Number(amount));
  if (!Number.isFinite(n) || n <= 0) return false;
  return shownCatalogApartments(state).some((item) => {
    if (Math.round(Number(item.price)) === n) return true;
    return convertPriceVariants(item).some((row) => Math.round(Number(row.price)) === n);
  });
}

/**
 * First already-shown catalog price named in the client text.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @param {string} text
 * @returns {number|null}
 */
export function shownCatalogAmountInText(state, text) {
  const amounts = String(text || '').match(/\d[\d,]{2,}/g) || [];
  for (const raw of amounts) {
    const n = Math.round(Number(String(raw).replace(/,/g, '')));
    if (shownCatalogHasAmount(state, n)) return n;
  }
  return null;
}

/**
 * True when the client text names the already saved monthly budget.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @param {string} text
 * @returns {boolean}
 */
export function shownCatalogSavedBudgetInText(state, text) {
  const saved = Math.round(Number(state?.budget));
  if (!Number.isFinite(saved) || saved <= 0) return false;
  return clientTextHasAmount(text, saved);
}

/**
 * True when the client repeated the monthly budget that was already saved before this turn.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @param {string} text
 * @returns {boolean}
 */
export function shownCatalogRepeatedBudgetThisTurn(state, text) {
  const prior = Number(state?.extras?.slotsBeforeQualifyFlex?.budgetValue);
  const saved = Number.isFinite(prior) && prior > 0 ? prior : Number(state?.budget);
  return shownCatalogSavedBudgetInText({ budget: saved }, text);
}

/**
 * True when the client asked whether already shown options are shared or private.
 *
 * @param {string|null|undefined} text
 * @returns {boolean}
 */
export function clientAskedShownCatalogSharing(text) {
  const t = String(text || '');
  if (!t) return false;
  const sharing = /\b(?:shar(?:e|ed|ing)|private|ensuite|bathroom|washroom)\b/i.test(t)
    || /共用|浴室|廁所|私人/.test(t);
  if (!sharing) return false;
  return /\?/.test(t) || /\b(?:were|are|is|was|do|does|did)\b/i.test(t);
}

/**
 * True when already shown catalog options must be answered instead of searched again.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {boolean}
 */
export function shownCatalogQuestionBlocksSearch(state) {
  if (!(state?.shownLinks || []).length) return false;
  if (state.extras?.shownCatalogPriceAskedThisTurn) return true;
  const text = String(state.extras?.lastClientText || '');
  if (clientAskedShownCatalogSharing(text)) return true;
  return /\?/.test(text)
    && !clientIntentFlag(state, 'moreOptions')
    && !clientIntentFlag(state, 'allOptions');
}

/**
 * True when the client is stating their own monthly budget, not asking about a listing.
 *
 * @param {string} text
 * @returns {boolean}
 */
function clientStatesOwnBudget(text) {
  const t = String(text || '');
  return /\b(?:my budget is|budget is|budget of|i can (?:pay|spend)|ready to pay)\b/i.test(t)
    || /(?:мой\s+)?бюджет\s*(?:—|-|:)?\s*\d/i.test(t)
    || /(?:預算|预算)\s*\d/.test(t);
}

/**
 * After catalog options are shown, a question about a shown price is not a new client budget.
 * A later question also keeps the saved budget and housing type.
 *
 * @param {import('./state.js').DialogState} state
 * @param {Partial<import('./qualifyExtract.js').QualifyExtractResult>|null|undefined} extracted
 * @param {string} text
 * @returns {void}
 */
export function keepBudgetAgainstShownListingPrice(state, extracted, text) {
  if (!state || !extracted) return;
  if (!(state.shownLinks || []).length) return;
  const saved = Number(state.budget);
  const askedShownPrice = saved > 0 ? shownCatalogAmountInText(state, text) : null;
  if (saved > 0 && /\?/.test(String(text || '')) && askedShownPrice != null) {
    extracted.budget = null;
    if (extracted.listingPrice == null) extracted.listingPrice = askedShownPrice;
  } else if (saved > 0) {
    const asked = extracted.listingPrice ?? extracted.budget;
    if (asked != null && Number(asked) !== saved && shownCatalogHasAmount(state, asked)) {
      if (/\?/.test(String(text || '')) || extracted.listingPrice != null || extracted.budget == null) {
        extracted.budget = null;
        if (extracted.listingPrice == null) extracted.listingPrice = Number(asked);
      }
    }
  }
  if (!/\?/.test(String(text || '')) || clientStatesOwnBudget(text)) return;
  const askedShownPriceNow = shownCatalogAmountInText(state, text);
  const askedTypePrice = shownTypePriceAskAmount(text);
  if (askedShownPriceNow == null && askedTypePrice == null && extracted.listingPrice == null) return;
  extracted.budget = null;
  extracted.types = [];
  extracted.housingRoom = false;
  extracted.wholeApartment = false;
  extracted.housingBoth = false;
}

/**
 * Resolve catalog unit into state when number is known but lookup not done yet.
 * Marks not_found only when catalog is already loaded and the unit is absent.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {object|null}
 */
export function ensureUnitCatalogLookup(state) {
  const unit = String(state.unitNumber || '').trim();
  if (!unit) return null;
  const lookedUp = String(state.extras?.unitLookupKey || '').trim();
  if (lookedUp && lookedUp !== unit) {
    state.unitLookupStatus = null;
  }
  if (state.unitLookupStatus === 'found' || state.unitLookupStatus === 'not_found') {
    if (state.unitLookupStatus !== 'found') return null;
    return findByUnitNumber(unit, loadOfferApartments(catalogPortalId(state)));
  }
  const apartments = loadOfferApartments(catalogPortalId(state));
  const found = findByUnitNumber(unit, apartments);
  if (!found) {
    if (Array.isArray(apartments) && apartments.length > 0) {
      state.unitLookupStatus = 'not_found';
      state.extras.unitLookupKey = unit;
    }
    return null;
  }
  state.extras.unitLookupKey = unit;
  return applyCatalogUnitToState(state, found);
}

/**
 * Build quote facts for a resolved catalog unit (period band + availability).
 *
 * @param {import('./state.js').DialogState} state
 * @param {object} found
 * @returns {object}
 */
export function buildUnitQuote(state, found) {
  const quotedPeriod = offeredQuotePeriod(state);
  const period = quotedPeriod != null && Number(quotedPeriod) > 0 ? Number(quotedPeriod) : null;
  const ladder = convertPriceVariants(found);
  const periodSupported = period == null ? true : periodCoveredByLadder(ladder, period);
  const priceForPeriod = periodSupported ? getPriceToCheck(ladder, period) : null;
  const matchedPeriodLabel = periodSupported
    ? matchPeriodLabel(found.priceVariants || [], period)
    : '';
  const currency = String(state.extras?.currency || '').trim();
  const fit = unitFitsMoveIn(
    found.availableFrom,
    offeredQuoteMoveIn(state) || state.routingMoveInDate || state.savedMoveInDate,
  );
  const quote = {
    unitNumber: found.unitNumber || state.unitNumber,
    title: found.title,
    link: found.link,
    area: found.area,
    type: found.type,
    availableFrom: catalogAvailableFromLabel(found.availableFrom),
    price: priceForPeriod != null ? priceForPeriod : found.price,
    priceForPeriod: priceForPeriod != null ? priceForPeriod : null,
    periodMonths: period,
    periodSupported,
    matchedPeriodLabel: matchedPeriodLabel || null,
    priceVariants: found.priceVariants || [],
    currency: currency || null,
    fitsMoveIn: fit.fits,
    availabilityKnown: fit.known,
    fitReason: fit.reason || null,
    maxMoveIn: fit.maxMoveIn || null,
  };
  state.extras.unitQuote = quote;
  return quote;
}

/**
 * Append catalog lines for search hits missing from the client answer.
 *
 * @param {string} text
 * @param {{ lastSearchLinks?: string[], lastSearchApartments?: object[] }} runtime
 * @returns {string}
 */
function appendMissingSearchLinks(text, runtime) {
  const links = Array.isArray(runtime?.lastSearchLinks) ? runtime.lastSearchLinks : [];
  const rows = Array.isArray(runtime?.lastSearchApartments) ? runtime.lastSearchApartments : [];
  if (!links.length) return String(text || '');
  const answerIds = new Set();
  const urls = extractHttpUrls(text);
  for (const raw of urls) {
    for (const id of extractApartmentIdsFromUrl(raw)) answerIds.add(id);
  }
  const missingRows = rows.filter((row) => {
    const link = String(row?.apartment?.link || '').trim();
    if (!link) return false;
    const ids = extractApartmentIdsFromUrl(link);
    if (ids.length) return ids.some((id) => !answerIds.has(id));
    return !String(text || '').includes(link);
  });
  if (!missingRows.length) return String(text || '');
  const extra = missingRows.map((row, idx) => {
    const apt = row.apartment || {};
    const price = apt.priceForPeriod ?? apt.price;
    const bits = [
      `${idx + 1}. ${apt.title || 'Option'}: ${apt.link}`,
      price != null ? `(${price})` : '',
      apt.availableFrom ? `available ${catalogAvailableFromLabel(apt.availableFrom)}` : '',
      apt.comment ? `— ${apt.comment}` : '',
    ].filter(Boolean);
    return bits.join(' ');
  });
  return `${String(text || '').trim()}\n${extra.join('\n')}`.trim();
}

const TERMINAL_HANDOFF_OK = new Set([
  'non_target',
  'short_term',
  'ejari',
  'postponed',
]);

/**
 * Classify window ends the day before postponed booking opens.
 *
 * @param {string|null|undefined} postponedFromDate
 * @returns {number|undefined}
 */
function classifyMaxDays(postponedFromDate) {
  const days = daysToCheckinFromMoveInDate(postponedFromDate);
  if (days == null) return undefined;
  return Math.max(1, days - 1);
}

/**
 * Filters are complete enough that search must run before “no options” / handoff.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {boolean}
 */
export function searchFiltersReady(state) {
  if (isCatalogUnitConfirmed(state)) return false;
  const scenario = state.activeScenario || '';
  const category = state.category || '';
  if (TERMINAL_HANDOFF_OK.has(scenario) || TERMINAL_HANDOFF_OK.has(category)) return false;
  if (scenario === 'corporate_accommodation' || category === 'corporate_accommodation') return false;
  if (blockApartmentCatalogTools(state)) return false;
  if (!(Number(state.budget) > 0)) return false;
  if (!(Number(state.period) > 0)) return false;
  if (!upcomingClientMoveInDate(state.routingMoveInDate || state.savedMoveInDate)) return false;
  const hasType = Boolean(state.apartmentType)
    || (Array.isArray(state.types) && state.types.length > 0);
  if (!hasType) return false;
  return true;
}

/**
 * Latest client utterance from transcript (for handoff intent checks).
 *
 * @param {import('./state.js').DialogState} state
 * @returns {string}
 */
function lastUserUtterance(state) {
  const lines = Array.isArray(state.transcript) ? state.transcript : [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = String(lines[i] || '');
    if (line.startsWith('User: ')) return line.slice(6);
  }
  return '';
}

/**
 * Unified leave/redirect/handoff notice gate (fit → oob → sharing → search/terminal).
 *
 * @param {import('./state.js').DialogState} state
 * @param {string|null|undefined} [leaveReason]
 * @returns {null|{ ok: false, blocked: true, error: string, agentInstruction: string }}
 */
export async function assertHandoffAllowed(state, leaveReason = null, runtime = null, candidateText = '') {
  if (isCatalogUnitConfirmed(state)) {
    const hit = ensureUnitCatalogLookup(state);
    if (hit) buildUnitQuote(state, hit);
  }
  const fitGate = unitFitLeaveGate(state);
  if (fitGate) return fitGate;
  const oobGate = oobLeaveGate(state, leaveReason);
  if (oobGate) return oobGate;
  const sharingGate = sharingLeaveGate(state, leaveReason);
  if (sharingGate) return sharingGate;
  const byeGate = await nonTargetGoodbyeGate(state, runtime, candidateText);
  if (byeGate) return byeGate;
  return handoffSearchGate(state, leaveReason);
}

export function handoffSearchGate(state, leaveReason = null) {
  if (
    clientIntentFlag(state, 'wantsEnd')
    || clientIntentFlag(state, 'wantsOperator')
    || leaveReasonAsksHuman(leaveReason)
  ) return null;
  const scenario = state.activeScenario || '';
  const category = state.category || '';
  if (scenario === 'corporate_accommodation' || category === 'corporate_accommodation') {
    if (clientIntentFlag(state, 'wantsOperator')) return null;
    const reason = String(leaveReason || '').trim();
    if (reason === 'corporate_accommodation' || reason === 'corporate') {
      return null;
    }
    return {
      ok: false,
      blocked: true,
      error: 'corporate_handoff_reason_required',
      agentInstruction:
        'Corporate accommodation: leave_chat only if the client asked for a human, or with reason corporate_accommodation. Do not require catalog search.',
    };
  }
  if (scenario === 'postponed' || category === 'postponed') {
    if (
      clientIntentFlag(state, 'wantsOperator')
      || clientIntentFlag(state, 'wantsEnd')
      || state.extras?.postponedKeepFar
      || state.extras?.postponedClosed
    ) {
      if (
        state.extras?.routedByCode
        || clientIntentFlag(state, 'wantsOperator')
        || clientIntentFlag(state, 'wantsEnd')
      ) {
        return null;
      }
      return {
        ok: false,
        blocked: true,
        error: 'terminal_not_code_routed',
        agentInstruction:
          'Terminal scenario/category was not set by code routing. Continue the active flow (search / script steps). Do not leave_chat until the route is confirmed or the client asks for a human.',
      };
    }
    return {
      ok: false,
      blocked: true,
      error: 'postponed_refusal_required',
      agentInstruction:
        'Postponed: leave_chat only after the client refuses an earlier move-in. Do not treat a type or roommate answer as that refusal. Ask whether they can move in earlier, or continue qualify.',
    };
  }
  if (TERMINAL_HANDOFF_OK.has(scenario) || TERMINAL_HANDOFF_OK.has(category)) {
    if (
      state.extras?.routedByCode
      || state.extras?.tenantIssue
      || clientIntentFlag(state, 'wantsOperator')
    ) {
      return null;
    }
    return {
      ok: false,
      blocked: true,
      error: 'terminal_not_code_routed',
      agentInstruction:
        'Terminal scenario/category was not set by code routing. Continue the active flow (search / script steps). Do not leave_chat until the route is confirmed or the client asks for a human.',
    };
  }
  if (state.extras?.catalogEmpty) return null;
  if (emptySearchHandoffDue(state)) return null;
  if (isCatalogUnitConfirmed(state)) {
    if (
      clientIntentFlag(state, 'wantsOperator')
      || clientIntentFlag(state, 'wantsBooking')
      || clientIntentFlag(state, 'wantsEnd')
    ) return null;
    return {
      ok: false,
      blocked: true,
      error: 'unit_in_focus',
      agentInstruction:
        'Catalog unit is in focus. Keep answering price/dates/availability for that unit. leave_chat only if the client asked for a human/operator, confirmed viewing/booking, or ended the conversation.',
    };
  }

  const attempts = Number(state.searchAttempts) || 0;
  const shown = (state.shownLinks || []).length > 0;
  const rejected = clientIntentFlag(state, 'offerReject');

  if (
    shown
    && (
      rejected
      || state.extras?.lastSearchNotFound
      || state.extras?.awaitingOfferFeedback
      || state.extras?.offerFeedbackDone
    )
  ) {
    if (!state.extras?.lastSearchNotFound && !state.extras?.offerFeedbackDone) {
      return {
        ok: false,
        blocked: true,
        error: 'offer_feedback_required',
        agentInstruction:
          'Client rejected the last option. Ask ONE short question: what does not fit — area, price, type, or something else? Wait for the answer. Do not leave_chat and do not search yet.',
      };
    }
    if (!state.extras?.lastSearchNotFound && state.extras?.offerFeedbackDone) {
      const oob = state.activeScenario === 'out_of_budget' || state.category === 'out_of_budget';
      return {
        ok: false,
        blocked: true,
        error: 'next_options_required',
        agentInstruction: oob
          ? 'Client rejected the out-of-budget options. Call search_apartments. Runtime will continue the OOB ladder: other districts, another stay, then the next lower type. Do not offer a more expensive pack of the same type. Do not leave_chat.'
          : 'Client said what does not fit. Call search_apartments with exclude_ids of already shown apartments and offer the next matches. Do not leave_chat.',
      };
    }
    if (!state.extras?.flexApplied) {
      const probe = state.extras?.emptySearchProbe;
      if (!probe?.kind) return null;
      const budgetHint = !(Number(state.budget) > 0)
        ? ' Prefer asking monthly budget if still unknown.'
        : '';
      return {
        ok: false,
        blocked: true,
        error: 'flex_required',
        agentInstruction:
          `${emptySearchProbeInstruction(probe, { shown: true })}${budgetHint} Do not leave_chat yet.`,
      };
    }
    if (!state.extras?.searchedAfterFlex) {
      return {
        ok: false,
        blocked: true,
        error: 'search_retry_required',
        agentInstruction:
          'Client flexed after exhausted options — call search_apartments again with updated params (keep exclude_ids). Hand off only if that retry still fails.',
      };
    }
    return null;
  }

  if (shown) {
    if (clientIntentFlag(state, 'wantsBooking')) return null;
    return {
      ok: false,
      blocked: true,
      error: 'booking_or_feedback_required',
      agentInstruction:
        'Catalog options are already shown. Keep answering the client and continue the active scenario. leave_chat only if the client asked for a human, confirmed viewing/booking, or ended the conversation.',
    };
  }

  if (attempts < 1) {
    return {
      ok: false,
      blocked: true,
      error: 'search_required',
      agentInstruction:
        'Do not hand off yet. Call search_apartments first (or get_min_price → out_of_budget). Offer concrete options before leaving.',
    };
  }

  if (state.extras?.lastSearchNotFound) {
    if (!state.extras?.flexApplied) {
      const probe = state.extras?.emptySearchProbe;
      if (!probe?.kind) return null;
      return {
        ok: false,
        blocked: true,
        error: 'flex_required',
        agentInstruction:
          `Do not hand off yet. ${emptySearchProbeInstruction(probe)} Wait for the answer, then call search_apartments again.`,
      };
    }
    if (attempts < 2 || !state.extras?.searchedAfterFlex) {
      return {
        ok: false,
        blocked: true,
        error: 'search_retry_required',
        agentInstruction:
          'Do not hand off yet. Client flexed — call search_apartments again with the updated params. Hand off only if that retry still fails.',
      };
    }
  }

  return null;
}

/**
 * Walk the remaining OOB ladder after the client rejects a shown pack.
 *
 * @param {import('./state.js').DialogState} state
 * @param {object[]} catalog
 * @param {import('./searchApartment.js').SearchApartmentsArgs} searchArgs
 * @param {{ emptyOobRejectLadderSteps?: object[], emptyOobRejectLadderIndex?: number, emptySearchLadderDone?: boolean }|null|undefined} runtime
 * @returns {object}
 */
function runOobRejectLadderSearch(state, catalog, searchArgs, runtime) {
  const steps = Array.isArray(runtime?.emptyOobRejectLadderSteps)
    ? runtime.emptyOobRejectLadderSteps
    : nextOobRejectLadderSteps(state, catalog, searchArgs);
  const apartmentOnly = isWholeApartmentIntent(state)
    || (
      (state.types || []).some((code) => [0, 1, 2, 3].includes(Number(code)))
      && !(state.types || []).some((code) => Number(code) === 10 || Number(code) === 11)
    );
  let stayTried = Boolean(state.extras?.oobStayConsidered);
  let stepIndex = Number(runtime?.emptyOobRejectLadderIndex || 0);
  while (stepIndex < steps.length) {
    const step = steps[stepIndex];
    stepIndex += 1;
    if (runtime) runtime.emptyOobRejectLadderIndex = stepIndex;
    const roomStep = (step?.types || []).some((code) => Number(code) === 10 || Number(code) === 11);
    const args = applyEmptySearchLadderStep({
      ...searchArgs,
      nextBatch: false,
      skipTypeDown: true,
      skipFallbackTypes: apartmentOnly && !roomStep,
    }, step);
    const hit = searchApartments(args, catalog);
    if (step?.dropArea) {
      rememberDroppedNamedArea(state, searchArgs.area || state.area);
    }
    if (Number(step?.period) > 0) stayTried = true;
    if ((step?.types || []).some((code) => Number(code) === 0)) {
      state.extras.oobStudioOffered = true;
    }
    if (hit.apartments?.length) {
      if (stayTried) state.extras.oobStayConsidered = true;
      const offer = emptySearchLadderOffer(step, state, hit);
      if (offer) {
        decorateEmptySearchOffer(hit, offer);
        hit.count = hit.apartments.length;
        hit.emptySearchOffer = offer;
        hit.agentInstruction = emptySearchOfferInstruction(offer, {
          apartmentOnly,
          wantedMoveIn: searchMoveInDate(state) || state.routingMoveInDate,
          originalPeriod: state.period,
          budget: state.budget,
        });
        state.extras.emptySearchOffered = offer;
        state.extras.emptySearchProbe = offer;
      } else if (step?.dropArea) {
        const requestedArea = Array.isArray(searchArgs.area) ? searchArgs.area.filter(Boolean) : [];
        hit.count = hit.apartments.length;
        hit.areaRelaxed = true;
        hit.requestedArea = requestedArea;
        hit.agentInstruction = [
          `No options in ${requestedArea.join(', ') || 'the named district'} for the current filters.`,
          `Auto-searched other districts: N=${hit.apartments.length} option(s).`,
          'Tell the client clearly that the named district has no free options, then offer these options from other districts.',
          'Each option MUST include unit number + link + availableFrom + price + short description. Say how any over-budget alternative differs.',
        ].join(' ');
      }
      return hit;
    }
  }
  state.extras.oobStayConsidered = true;
  if (!(state.area || []).length) state.extras.oobAreaDropped = true;
  if (runtime) runtime.emptySearchLadderDone = true;
  state.extras.lastSearchNotFound = true;
  return {
    error: 'not_found',
    agentInstruction: oobSharingAskDue(state)
      ? 'Apartment types are exhausted and budget is below the general catalog minimum. Say apartments/studios do not fit, then ask ONE question about a coliving room. Do not hand off yet.'
      : 'OOB ladder finished with no further options. Say once that nothing fits the agreed filters and leave. Do not offer a more expensive pack of the same type.',
  };
}

/**
 * @param {import('./state.js').DialogState} state
 * @param {string} name
 * @param {object} args
 * @param {{ pendingAnswers?: string[], pendingHandoff?: object|null, searchedThisTurn?: boolean, lastSearchResult?: object, searchCallsThisTurn?: number, emptySearchLadderSteps?: object[], emptySearchLadderIndex?: number, emptySearchLadderDone?: boolean, emptyOobRejectLadderSteps?: object[], emptyOobRejectLadderIndex?: number, areaSearchTried?: boolean }} runtime
 * @returns {Promise<object>}
 */
export async function executeTool(state, name, args, runtime) {
  const a = args && typeof args === 'object' ? args : {};
  const portalId = catalogPortalId(state);

  if (name === 'search_apartments') {
    const previousApartments = Array.isArray(runtime?.lastSearchResult?.apartments)
      ? runtime.lastSearchResult.apartments
      : [];
    if (previousApartments.length) {
      return {
        ...runtime.lastSearchResult,
        agentInstruction: [
          runtime.lastSearchResult.agentInstruction || '',
          'search_apartments already returned options this turn. Do not search again. Call make_answer with the previous result.',
        ].filter(Boolean).join(' '),
      };
    }
    const continueEmptyLadder = runtime?.lastSearchResult?.error === 'not_found';
    if (continueEmptyLadder && (runtime.emptySearchLadderDone || Number(runtime.searchCallsThisTurn) >= 8)) {
      runtime.emptySearchLadderDone = true;
      return {
        ...runtime.lastSearchResult,
        agentInstruction: [
          runtime.lastSearchResult.agentInstruction || '',
          'Flexible catalog search already finished this turn. Call make_answer with the previous result.',
        ].filter(Boolean).join(' '),
      };
    }
    const blocked = blockApartmentCatalogTools(state);
    if (blocked) return { ...blocked };
    if (isCatalogUnitConfirmed(state)) {
      return {
        ok: false,
        error: 'unit_in_focus',
        agentInstruction:
          'Catalog unit already confirmed. Quote that unit with availableFrom + priceVariants. Do not search_apartments while the unit is found. If it does not fit the date/period, say so and ask whether they can move on a fitting date.',
      };
    }
    const priceArg = Number(state.budget);
    if (!(priceArg > 0)) {
      return {
        ok: false,
        error: 'budget_required',
        agentInstruction:
          'Ask monthly budget (ask_budget) before search_apartments. Do not invent a budget. Qualification order: move_in → period → type → budget → search.',
      };
    }
    if (!upcomingClientMoveInDate(state.routingMoveInDate || state.savedMoveInDate)) {
      return {
        ok: false,
        error: 'move_in_required',
        agentInstruction:
          'Ask the exact move-in day (ask_move_in) before search_apartments. A vague month without a day is not a date.',
      };
    }
    const hasType = Boolean(state.apartmentType)
      || (Array.isArray(state.types) && state.types.length > 0)
      || state.activeScenario === 'sharing'
      || state.category === 'sharing'
      || state.activeScenario === 'private_apartment';
    if (!hasType) {
      return {
        ok: false,
        error: 'type_required',
        agentInstruction:
          'Ask apartment type (ask_type) before search_apartments. Do not search the mixed catalog without a type.',
      };
    }
    if (!(Number(state.period) > 0) && !state.extras?.qualifyFlexOffer) {
      return {
        ok: false,
        error: 'period_required',
        agentInstruction:
          'Ask how long they plan to stay before search_apartments. Do not search the catalog until stay length is known.',
      };
    }
    const shownAlready = (state.shownLinks || []).length > 0;
    if (shownCatalogQuestionBlocksSearch(state)) {
      return {
        ok: false,
        error: 'offer_answer_required',
        agentInstruction:
          'Catalog options are already shown. Answer the client question about those options. Do not search again unless they reject the options, ask for more, or ask to see all.',
      };
    }
    const wantsNextPack = clientIntentFlag(state, 'moreOptions')
      || clientIntentFlag(state, 'allOptions')
      || clientIntentFlag(state, 'offerReject')
      || Boolean(state.extras?.clientAskedMoreOptions)
      || Boolean(state.extras?.clientAskedAllOptions)
      || Boolean(state.extras?.offerFeedbackDone)
      || Boolean(state.extras?.lastOfferRejected)
      || Boolean(state.extras?.lastSearchNotFound)
      || Boolean(state.extras?.flexApplied)
      || Boolean(state.extras?.qualifyFlexOffer);
    if (shownAlready && !wantsNextPack) {
      return {
        ok: false,
        error: 'offer_answer_required',
        agentInstruction:
          'Catalog options are already shown. Answer the client question about those options. Do not search again unless they reject the options, ask for more, or ask to see all.',
      };
    }
    if (
      (state.shownLinks || []).length
      && state.extras?.awaitingOfferFeedback
      && !state.extras?.offerFeedbackDone
    ) {
      return {
        ok: false,
        error: 'offer_feedback_required',
        agentInstruction:
          'Ask what does not fit in the last option (area, price, type, or something else) before searching again.',
      };
    }
    const typeLocked = Boolean(state.apartmentType)
      || (Array.isArray(state.types) && state.types.length > 0)
      || state.activeScenario === 'sharing'
      || state.category === 'sharing'
      || state.activeScenario === 'private_apartment';
    if (!typeLocked) {
      state.types = [];
    }
    const lastUser = lastUserUtterance(state);
    const moveIn = resolveClientMoveInDate(
      state,
      lastUser,
      a.move_in_date,
      Number(state.extras?.botDbId) || null,
      portalId,
    );
    if (moveIn) {
      state.routingMoveInDate = moveIn;
      if (!state.savedMoveInDate) {
        state.savedMoveInDate = moveIn;
      }
      const days = daysToCheckinFromMoveInDate(moveIn);
      if (days != null) state.extras.days_to_checkin = days;
      else state.extras.days_to_checkin = null;
    }
    const namedAreaThisTurn = Boolean(state.extras?.lastQualifyAreaNamed)
      && Array.isArray(state.area)
      && state.area.length > 0;
    const dropArea = (
      (clientIntentFlag(state, 'areaFlexible') || state.extras?.areaFlexible)
      && !namedAreaThisTurn
    ) || (
      (clientIntentFlag(state, 'moreOptions') || clientIntentFlag(state, 'allOptions'))
      && !namedAreaThisTurn
      && Boolean(state.extras?.lastSearchNotFound)
    );
    if (dropArea) {
      rememberDroppedNamedArea(state, state.area);
    }
    const exclude = mergeSearchExcludeIds(state, a);
    state.excludeIds = exclude;
    if (state.extras?.flexApplied) state.extras.searchedAfterFlex = true;
    const searchTypes = coerceTypesForApartmentIntent(
      state,
      typeLocked ? (state.types || []) : [],
    );
    if (typeLocked && searchTypes.length) state.types = searchTypes;
    const catalog = loadOfferApartments(portalId);
    const guests = occupancyGuestCount(state);
    const catalogMin = catalogGeneralMinPrice(portalId, state.period, guests, state.extras?.currency);
    if (catalogMin != null) state.extras.catalogMinPrice = catalogMin;
    const originalSearchArgs = {
      area: dropArea ? [] : (state.area || []),
      price: state.budget,
      types: searchTypes,
      period: state.period,
      exclude_ids: exclude,
      exclude_links: state.shownLinks || [],
      ...catalogMoveInSearchArgs(state, moveIn || state.routingMoveInDate),
      maxResults: catalogSearchLimit(state),
      nextBatch: (state.shownLinks || []).length > 0 && !oobRejectLadderDue(state),
      guests: guests ?? undefined,
      occupancyCurrency: String(state.extras?.currency || ''),
    };
    state.extras.lastSearchArgs = {
      area: originalSearchArgs.area,
      price: originalSearchArgs.price,
      types: originalSearchArgs.types,
      period: originalSearchArgs.period,
      move_in_date: originalSearchArgs.move_in_date,
      move_in_window_start: originalSearchArgs.move_in_window_start,
      guests: originalSearchArgs.guests,
      occupancyCurrency: originalSearchArgs.occupancyCurrency,
    };
    let searchArgs = applyOfferedEmptySearchFlex(
      originalSearchArgs,
      state.extras?.emptySearchOffered,
    );
    let ladderStep = null;
    const oobRejectLadder = oobRejectLadderDue(state) && !continueEmptyLadder;
    if (oobRejectLadder) {
      searchArgs.nextBatch = false;
      searchArgs.skipTypeDown = true;
      if (runtime && !runtime.emptyOobRejectLadderSteps) {
        runtime.emptyOobRejectLadderSteps = nextOobRejectLadderSteps(state, catalog, searchArgs);
        runtime.emptyOobRejectLadderIndex = 0;
      }
    }
    if (continueEmptyLadder) {
      if (!runtime.emptySearchLadderSteps) {
        runtime.emptySearchLadderSteps = nextEmptySearchLadderSteps(state, catalog, searchArgs, {
          areaAlreadyTried: Boolean(runtime.areaSearchTried),
        });
        runtime.emptySearchLadderIndex = 0;
      }
      ladderStep = runtime.emptySearchLadderSteps[runtime.emptySearchLadderIndex] || null;
      runtime.emptySearchLadderIndex = Number(runtime.emptySearchLadderIndex || 0) + 1;
      if (!ladderStep) {
        runtime.emptySearchLadderDone = true;
        return {
          ...runtime.lastSearchResult,
          agentInstruction: [
            runtime.lastSearchResult.agentInstruction || '',
            'Flexible catalog search already finished this turn. Call make_answer with the previous result.',
          ].filter(Boolean).join(' '),
        };
      }
      searchArgs = applyEmptySearchLadderStep(searchArgs, ladderStep);
      searchArgs.skipTypeDown = true;
    }
    let result;
    if (oobRejectLadder) {
      result = runOobRejectLadderSearch(state, catalog, searchArgs, runtime);
    } else {
      result = searchApartments(searchArgs, catalog);
    }
    if (runtime) runtime.searchCallsThisTurn = (Number(runtime.searchCallsThisTurn) || 0) + 1;
    if (result.apartments?.length && state.extras?.emptySearchOffered?.kind) {
      decorateEmptySearchOffer(result, state.extras.emptySearchOffered);
      result.agentInstruction = emptySearchOfferInstruction(state.extras.emptySearchOffered, {
        apartmentOnly: isWholeApartmentIntent(state),
        wantedMoveIn: searchMoveInDate(state) || moveIn || state.routingMoveInDate,
        originalPeriod: state.period,
        budget: state.budget,
      });
    }
    if (continueEmptyLadder && result.apartments?.length && ladderStep) {
      const offer = emptySearchLadderOffer(ladderStep, state, result);
      if (offer) {
        decorateEmptySearchOffer(result, offer);
        result.count = result.apartments.length;
        result.agentInstruction = emptySearchOfferInstruction(offer, {
          apartmentOnly: isWholeApartmentIntent(state),
          wantedMoveIn: searchMoveInDate(state) || moveIn || state.routingMoveInDate,
          originalPeriod: state.period,
          budget: state.budget,
        });
        state.extras.emptySearchOffered = offer;
        state.extras.emptySearchProbe = offer;
      } else if (ladderStep.dropArea) {
        const n = result.apartments.length;
        result.count = n;
        result.areaRelaxed = true;
        result.requestedArea = Array.isArray(state.area) ? state.area.filter(Boolean) : [];
        result.agentInstruction = [
          `No options in ${(result.requestedArea || []).join(', ') || 'the named district'} for the current filters.`,
          `Auto-searched other districts: N=${n} option(s).`,
          'Tell the client clearly that the named district has no free options, then offer these options from other districts.',
          'Each option MUST include unit number + link + availableFrom + price + short description. Say how any over-budget alternative differs.',
          isWholeApartmentIntent(state)
            ? 'List rooms only if they are already in this search result as in-budget alternatives.'
            : '',
        ].filter(Boolean).join(' ');
        rememberDroppedNamedArea(state, result.requestedArea);
      }
      if (ladderStep.dropArea) state.extras.oobAreaDropped = true;
      if (Number(ladderStep.period) > 0) state.extras.oobStayConsidered = true;
      if ((ladderStep.types || []).some((t) => Number(t) === 0)) state.extras.oobStudioOffered = true;
    }
    const routingMoveIn = moveIn || state.routingMoveInDate || state.savedMoveInDate || null;
    const wantedMoveIn = searchMoveInDate(state) || routingMoveIn;
    const dateMissKind = (
      result.error === 'not_found'
      && wantedMoveIn
      && !isPostponedMoveIn(routingMoveIn, state.extras?.postponedFromDate)
    )
      ? catalogMoveInMissKind(searchArgs, catalog, wantedMoveIn)
      : null;
    const datedInventory = wantedMoveIn
      ? searchApartments({
        ...searchArgs,
        exclude_ids: [],
        exclude_links: [],
      }, catalog)
      : null;
    const dateFlexAllowed = !(datedInventory?.apartments || []).length;
    if (
      !oobRejectLadder
      && !continueEmptyLadder
      && result.error === 'not_found'
      && wantedMoveIn
      && dateFlexAllowed
      && (dateMissKind === 'before_available' || dateMissKind === 'mixed')
      && !isPostponedMoveIn(routingMoveIn, state.extras?.postponedFromDate)
      && !(Array.isArray(state.extras?.emptySearchRefused) && state.extras.emptySearchRefused.includes('move_in'))
    ) {
      const plusMonth = addMonthsToMoveInDate(wantedMoveIn, 1);
      if (plusMonth && plusMonth !== wantedMoveIn) {
        const flexedArgs = {
          ...searchArgs,
          move_in_date: plusMonth,
        };
        delete flexedArgs.move_in_window_start;
        const flexed = searchApartments(flexedArgs, catalog);
        if (flexed.apartments?.length) {
          const n = flexed.apartments.length;
          flexed.count = n;
          flexed.dateFlexPlusMonth = true;
          flexed.requestedMoveIn = wantedMoveIn;
          flexed.flexMoveIn = plusMonth;
          flexed.agentInstruction = [
            `No options for client move-in ${wantedMoveIn} (for that date inventory is busy/unavailable).`,
            `Auto-searched move-in +1 month (${plusMonth}): N=${n} option(s).`,
            'Tell the client clearly that nothing is free on their date, then offer these as close to their move-in date (+1 month).',
            'Open with: I can offer options with a different move-in date. Each option MUST include unit number + link + availableFrom + price + short description. Ask how the option looks. Do not rewrite the saved move-in until the client accepts.',
            isWholeApartmentIntent(state)
              ? 'List rooms only if they are already in this search result as in-budget alternatives.'
              : '',
          ].filter(Boolean).join(' ');
          result = flexed;
          state.extras.emptySearchOffered = {
            kind: 'move_in',
            period: null,
            moveIn: plusMonth,
            budget: null,
            types: null,
            dropArea: false,
            count: n,
            minPrice: null,
          };
        }
      }
    }
    const requestedArea = Array.isArray(searchArgs.area) ? searchArgs.area.filter(Boolean) : [];
    if (runtime && requestedArea.length) runtime.areaSearchTried = true;
    if (!oobRejectLadder && !continueEmptyLadder && result.error === 'not_found' && requestedArea.length) {
      const island = searchApartments({
        ...searchArgs,
        area: [],
        nextBatch: Boolean(searchArgs.nextBatch) || (state.shownLinks || []).length > 0,
      }, catalog);
      if (island.apartments?.length) {
        const n = island.apartments.length;
        island.count = n;
        island.areaRelaxed = true;
        island.requestedArea = requestedArea;
        island.agentInstruction = [
          `No options in ${requestedArea.join(', ')} for the current filters.`,
          `Auto-searched other districts: N=${n} option(s).`,
          'Tell the client clearly that the named district has no free options, then offer these options from other districts.',
          'Each option MUST include unit number + link + availableFrom + price + short description. Say how any over-budget alternative differs.',
          isWholeApartmentIntent(state)
            ? 'List rooms only if they are already in this search result as in-budget alternatives.'
            : '',
        ].filter(Boolean).join(' ');
        result = island;
        rememberDroppedNamedArea(state, requestedArea);
      }
    }
    const postponedSearch = isPostponedMoveIn(
      moveIn || state.routingMoveInDate || state.savedMoveInDate,
      state.extras?.postponedFromDate,
    );
    if (!oobRejectLadder && !continueEmptyLadder && result.error === 'not_found' && !postponedSearch) {
      const apartmentOnly = isWholeApartmentIntent(state);
      const namedAreaMissed = requestedArea.length > 0;
      const probe = refreshEmptySearchProbe(state, catalog, {
        searchArgs: {
          ...searchArgs,
          area: namedAreaMissed ? [] : searchArgs.area,
        },
        dateMissKind,
        dropArea: namedAreaMissed || Boolean(state.extras?.areaFlexible),
      });
      if (probe?.kind) {
        const offered = decorateEmptySearchOffer(
          searchApartments({
            ...applyOfferedEmptySearchFlex({
              ...searchArgs,
              area: namedAreaMissed ? [] : searchArgs.area,
            }, probe),
            maxResults: searchArgs.maxResults,
            nextBatch: searchArgs.nextBatch,
          }, catalog),
          probe,
        );
        if (offered.apartments?.length) {
          offered.count = offered.apartments.length;
          offered.agentInstruction = emptySearchOfferInstruction(probe, {
            apartmentOnly,
            wantedMoveIn,
            originalPeriod: state.period,
            budget: state.budget,
          });
          result = offered;
          state.extras.emptySearchOffered = probe;
          state.extras.emptySearchProbe = probe;
        }
      }
    }
    state.searchAttempts = (Number(state.searchAttempts) || 0) + 1;
    if (result.emptyCatalog) state.extras.catalogEmpty = true;
    const currency = String(state.extras?.currency || '').trim();
    if (currency) result.currency = currency;
    if (result.apartments) {
      state.extras.lastSearchNotFound = false;
      state.extras.lastSearchDateMiss = null;
      if (!state.extras.emptySearchOffered?.kind) {
        const savedTypes = (state.types || []).map(Number).filter((n) => Number.isFinite(n));
        const shownTypes = [...new Set(
          result.apartments
            .map((row) => roomsFromCatalogType(row.apartment?.type))
            .filter((code) => code != null),
        )];
        if (
          savedTypes.length
          && shownTypes.length
          && shownTypes.every((code) => !savedTypes.includes(code))
        ) {
          const prices = result.apartments
            .map((row) => Number(row.apartment?.priceForPeriod ?? row.apartment?.price))
            .filter((n) => Number.isFinite(n) && n > 0);
          const offer = {
            kind: 'type',
            period: null,
            moveIn: null,
            budget: null,
            types: shownTypes,
            dropArea: false,
            count: result.apartments.length,
            minPrice: prices.length ? Math.min(...prices) : null,
          };
          decorateEmptySearchOffer(result, offer);
          result.emptySearchOffer = offer;
          result.agentInstruction = emptySearchOfferInstruction(offer, {
            apartmentOnly: isWholeApartmentIntent(state),
            wantedMoveIn: searchMoveInDate(state) || moveIn || state.routingMoveInDate,
            originalPeriod: state.period,
            budget: state.budget,
          });
          state.extras.emptySearchOffered = offer;
          state.extras.emptySearchProbe = offer;
        }
      }
      if (result.emptySearchOffer) {
        state.extras.emptySearchProbe = result.emptySearchOffer;
      } else if (!state.extras.emptySearchOffered) {
        state.extras.emptySearchProbe = null;
      }
      state.extras.emptySearchMisses = 0;
      state.extras.offerFeedbackDone = false;
      state.extras.awaitingOfferFeedback = false;
      state.extras.lastOfferRejected = false;
      if (result.dateFlexPlusMonth) state.extras.flexApplied = true;
      if (!(state.area || []).length || result.areaRelaxed) state.extras.oobAreaDropped = true;
      const namedAreas = (state.area || []).map((area) => String(area || '').trim().toLowerCase()).filter(Boolean);
      if (
        namedAreas.length
        && result.apartments.some((row) => {
          const area = String(row.apartment?.area || '').trim().toLowerCase();
          return area && !namedAreas.includes(area);
        })
      ) {
        state.extras.oobAreaDropped = true;
      }
      const shownApartmentTypes = result.apartments
        .map((row) => roomsFromCatalogType(row.apartment?.type))
        .filter((code) => code === 0 || code === 1 || code === 2 || code === 3);
      if (shownApartmentTypes.length) {
        const floor = Math.min(...shownApartmentTypes);
        const prevFloor = Number(state.extras.oobTypeFloor);
        state.extras.oobTypeFloor = Number.isFinite(prevFloor) ? Math.min(prevFloor, floor) : floor;
      }
      runtime.lastSearchCount = result.apartments.length;
      runtime.searchedThisTurn = true;
      runtime.lastSearchApartments = result.apartments;
      runtime.lastSearchLinks = result.apartments
        .map((row) => String(row.apartment?.link || '').trim())
        .filter(Boolean);
      const n = result.apartments.length;
      result.count = n;
      const hasAlt = result.apartments.some((row) => row.apartment?.comment);
      if (hasAlt) state.extras.oobBudgetFlexSearched = true;
      if (result.apartments.some((row) => {
        const code = roomsFromCatalogType(row.apartment?.type);
        return code === 10 || code === 11;
      })) {
        state.extras.oobRoomsOffered = true;
      }
      const mixedRangeOffer = result.apartments.some((row) => {
        const price = Number(row.apartment?.priceForPeriod ?? row.apartment?.price);
        const code = roomsFromCatalogType(row.apartment?.type);
        return Number(state.budget) > 0
          && Number.isFinite(price)
          && price <= Number(state.budget)
          && code != null
          && !(state.types || []).map(Number).includes(code);
      }) && result.apartments.some((row) => {
        const price = Number(row.apartment?.priceForPeriod ?? row.apartment?.price);
        return Number(state.budget) > 0 && Number.isFinite(price) && price > Number(state.budget);
      });
      const mixedSearch = Boolean(state.extras?.housingBoth)
        || (
          searchTypes.some((code) => APARTMENT_TYPE_CODES.includes(Number(code)))
          && searchTypes.some((code) => SHARING_TYPE_CODES.includes(Number(code)))
        );
      const packHasApartment = result.apartments.some((row) => {
        const code = roomsFromCatalogType(row.apartment?.type);
        return code === 0 || code === 1 || code === 2 || code === 3;
      });
      const apartmentFloor = mixedSearch && !packHasApartment
        ? getMinPrice(
          APARTMENT_TYPE_CODES,
          portalId,
          state.period,
          searchMoveInDate(state),
          guests,
          state.extras?.currency,
          catalogMoveInSearchArgs(state).move_in_window_start || null,
        ).min_price
        : null;
      if (apartmentFloor != null) state.extras.lastApartmentMinPrice = apartmentFloor;
      result.agentInstruction = [
        `N=${n} option(s). make_answer MUST list every returned option and include each unit number, link, price and short description.`,
        'Name each option by its catalog type. Listing copy that says private room means a private bedroom in a shared flat.',
        apartmentFloor != null
          ? `This pack has no apartments. Apartments start from ${apartmentFloor}. Say that apartment floor in make_answer.`
          : '',
        n === 1 ? 'Do not say several/a few options — there is exactly one.' : '',
        result.agentInstruction || '',
        hasAlt
          ? 'Say how each alternative differs (price above budget, stay, date, type, or other district).'
          : '',
        mixedRangeOffer
          ? 'Nothing of the requested type fits the budget. Say that, then list the more expensive options of the requested type and the in-budget options of another type. Include every link. Do not ask permission before listing.'
          : '',
        !mixedRangeOffer
        && result.apartments.every((row) => {
          const price = Number(row.apartment?.priceForPeriod ?? row.apartment?.price);
          return Number(state.budget) > 0 && Number.isFinite(price) && price > Number(state.budget);
        })
        && !['period', 'move_in', 'type'].includes(String(state.extras?.emptySearchOffered?.kind || ''))
          ? `Open make_answer with: ${overBudgetOfferCaption(state, n, runtime).split(/(?<=[.!?。])\s/)[0]} Then list every option with unit number, link, price and short description, and ask how the option looks. Show the options first.`
          : '',
      ].filter(Boolean).join(' ');
      if (state.extras.emptySearchOffered?.kind) {
        const offeredLinks = result.apartments
          .map((row) => String(row.apartment?.link || '').trim())
          .filter(Boolean);
        const prevOffered = Array.isArray(state.extras.emptySearchOfferedLinks)
          ? state.extras.emptySearchOfferedLinks
          : [];
        state.extras.emptySearchOfferedLinks = [...new Set([...prevOffered, ...offeredLinks])];
      } else {
        state.extras.emptySearchOfferedLinks = [];
      }
      const occupancyOffer = occupancyGuestCount(state) != null && occupancyGuestCount(state) >= 2;
      if (occupancyOffer) {
        result.agentInstruction = [
          result.agentInstruction,
          'Show these catalog options. Then tell the client a manager will confirm whether the chosen options are available for this number of people, and ask which option they want.',
          'Do not leave_chat until the client asks for a viewing, booking, or a human.',
        ].filter(Boolean).join(' ');
        state.extras.sharingMultiResidentHandoff = true;
      }
      for (const row of result.apartments) {
        if (currency && row.apartment) row.apartment.currency = currency;
      }
      if (
        n > 0
        && (
          (state.types || []).some((t) => Number(t) === 0)
          || result.apartments.some((row) => roomsFromCatalogType(row.apartment?.type) === 0)
        )
      ) {
        state.extras.oobStudioOffered = true;
      }
    } else if (result.error === 'not_found') {
      state.extras.lastSearchNotFound = true;
      state.extras.emptySearchOffered = null;
      state.extras.emptySearchOfferedLinks = [];
      state.extras.lastSearchDateMiss = dateMissKind;
      runtime.lastSearchCount = 0;
      runtime.lastSearchLinks = [];
      runtime.lastSearchApartments = [];
      state.extras.oobBudgetFlexSearched = true;
      if (continueEmptyLadder && ladderStep) {
        if (ladderStep.dropArea) state.extras.oobAreaDropped = true;
        if (Number(ladderStep.period) > 0) state.extras.oobStayConsidered = true;
        if ((ladderStep.types || []).some((t) => Number(t) === 0)) {
          state.extras.oobStudioOffered = true;
        }
      } else {
        if (!(state.area || []).length) state.extras.oobAreaDropped = true;
        if ((state.types || []).some((t) => Number(t) === 0)) {
          state.extras.oobStudioOffered = true;
        }
      }
      const moveInDate = state.routingMoveInDate || state.savedMoveInDate;
      if (oobRejectLadder) {
        if (runtime) runtime.emptySearchLadderDone = true;
      } else if (isPostponedMoveIn(moveInDate, state.extras?.postponedFromDate)) {
        state.extras.emptySearchProbe = null;
        state.extras.emptySearchMisses = 0;
        if (runtime) runtime.emptySearchLadderDone = true;
        result.agentInstruction = state.unitLookupStatus === 'not_found' && state.unitNumber
          ? `Unit ${state.unitNumber} unavailable and move-in is after postponed threshold. Do not ask budget flex. Tell unit unavailable; booking opens 2–3 weeks before move-in; ask if they can move earlier or share catalogUrl. Do not activate postponed.`
          : 'Move-in is after postponed threshold — search for that date is empty. Ask if they can move earlier (before POSTPONED_FROM_DATE) or share catalog for browsing. Do not lead with budget flex.';
      } else {
        const apartmentOnly = isWholeApartmentIntent(state);
        const probe = state.extras.emptySearchProbe || { kind: null };
        if (!continueEmptyLadder) {
          state.extras.emptySearchMisses = (Number(state.extras.emptySearchMisses) || 0) + 1;
        }
        const plusTried = wantedMoveIn ? addMonthsToMoveInDate(wantedMoveIn, 1) : null;
        const missLead = dateMissKind === 'after_max_window'
          ? `No options fit move-in ${wantedMoveIn}: matching units are only bookable inside the 14-day window.`
          : (wantedMoveIn && plusTried && dateFlexAllowed && (dateMissKind === 'before_available' || dateMissKind === 'mixed')
            ? `No options for move-in ${wantedMoveIn}, and none for +1 month (${plusTried}) either.`
            : 'No matches for current filters.');
        const ladderLeft = Boolean(runtime)
          && !runtime.emptySearchLadderDone
          && Number(runtime.searchCallsThisTurn) < 8
          && (
            !runtime.emptySearchLadderSteps
            || Number(runtime.emptySearchLadderIndex) < runtime.emptySearchLadderSteps.length
          );
        if (ladderLeft) {
          result.emptySearchProbe = probe;
          result.agentInstruction = [
            missLead,
            'Call search_apartments again. Runtime will change the next catalog filter (district, stay, or type). Do not make_answer yet.',
            apartmentOnly ? 'Client asked for a whole apartment. List rooms only if the next search already returns in-budget rooms.' : '',
          ].filter(Boolean).join(' ');
        } else {
          if (runtime) runtime.emptySearchLadderDone = true;
          if (!(state.area || []).length) state.extras.oobAreaDropped = true;
          if (Number(state.period) > 0) state.extras.oobStayConsidered = true;
          if (oobSharingAskDue(state)) {
            result.agentInstruction = [
              missLead,
              'Apartment types are exhausted and budget is below the general catalog minimum.',
              'Say apartments/studios do not fit, then ask ONE question about a coliving room. Do not hand off yet.',
            ].join(' ');
          } else if (emptySearchHandoffDue(state) || oobApartmentLadderExhausted(state)) {
            state.extras.emptySearchProbe = { kind: null };
            result.emptySearchProbe = state.extras.emptySearchProbe;
            result.agentInstruction = [
              missLead,
              emptySearchProbeInstruction(state.extras.emptySearchProbe, {
                shown: (state.shownLinks || []).length > 0,
                apartmentOnly,
                wantedMoveIn,
              }),
            ].filter(Boolean).join(' ');
          } else {
            result.emptySearchProbe = probe;
            result.agentInstruction = [
              missLead,
              emptySearchProbeInstruction(probe, {
                shown: (state.shownLinks || []).length > 0,
                apartmentOnly,
                wantedMoveIn,
              }),
            ].filter(Boolean).join(' ');
          }
        }
      }
    }
    if (runtime) runtime.lastSearchResult = result;
    return result;
  }

  if (name === 'get_min_price') {
    if (runtime?.lastMinPriceResult) {
      return {
        ...runtime.lastMinPriceResult,
        agentInstruction: [
          runtime.lastMinPriceResult.agentInstruction || '',
          'get_min_price already returned this turn. Do not call it again. Ask the next missing qualify field or search_apartments.',
        ].filter(Boolean).join(' '),
      };
    }
    const blocked = blockApartmentCatalogTools(state);
    if (blocked) return { ...blocked };
    const period = state.period;
    const types = coerceTypesForApartmentIntent(
      state,
      state.types,
    );
    const moveIn = searchMoveInDate(state);
    if (!moveIn) {
      return {
        ok: false,
        error: 'move_in_required',
        agentInstruction:
          'Ask the exact move-in day before get_min_price. Do not quote a catalog floor from units that are not free on the client date.',
      };
    }
    if (!(Number(period) > 0) && !state.extras?.qualifyFlexOffer) {
      return {
        ok: false,
        error: 'period_required',
        agentInstruction:
          'Ask how long they plan to stay before get_min_price. Do not quote a catalog floor until stay length is known.',
      };
    }
    if (shownCatalogQuestionBlocksSearch(state)) {
      return {
        ok: false,
        error: 'offer_answer_required',
        agentInstruction:
          'Catalog options are already shown. Answer the client question about those options. Do not quote a new catalog floor unless they reject the options, ask for more, or ask to see all.',
      };
    }
    const guests = occupancyGuestCount(state);
    const windowStart = catalogMoveInSearchArgs(state).move_in_window_start || null;
    const result = getMinPrice(
      types,
      portalId,
      period,
      moveIn,
      guests,
      state.extras?.currency,
      windowStart,
    );
    if (shouldQuoteSplitCatalogMins(state, types)) {
      Object.assign(result, splitCatalogMinPrices(
        portalId,
        period,
        moveIn,
        guests,
        state.extras?.currency,
        windowStart,
      ));
      if (result.apartment_min_price != null) {
        state.extras.lastApartmentMinPrice = result.apartment_min_price;
      }
    }
    const catalogMin = catalogGeneralMinPrice(portalId, period, guests, state.extras?.currency);
    if (catalogMin != null) state.extras.catalogMinPrice = catalogMin;
    if (result.min_price != null || result.error === 'not_found') {
      state.extras.oobMinQuoted = true;
    }
    const splitInstruction = splitCatalogMinInstruction(result);
    if (result.min_price != null) {
      state.extras.lastMinPrice = result.min_price;
      const budget = Number(state.budget);
      if (Number.isFinite(budget) && budget > 0 && result.min_price > budget) {
        result.budget_gap = Math.round(result.min_price - budget);
        result.agentInstruction = [
          `Catalog minimum is ${result.min_price}. Client budget ${budget} — need +${result.budget_gap}. Search and offer the closest catalog options now. Open with: ${overBudgetOfferCaption(state, 2, { lastSearchApartments: [{ apartment: { price: result.min_price } }] }).split(/(?<=[.!?。])\s/)[0]} List price and short description, then ask how the option looks. Do not ask them to raise the budget before they see options.`,
          splitInstruction,
        ].filter(Boolean).join(' ');
      } else if (splitInstruction) {
        result.agentInstruction = splitInstruction;
      }
    } else if (splitInstruction) {
      result.agentInstruction = [result.agentInstruction || '', splitInstruction].filter(Boolean).join(' ');
    }
    if (runtime) runtime.lastMinPriceResult = result;
    return result;
  }

  if (name === 'get_apartment_by_unit_number') {
    const named = namedUnitFromDialog(state);
    if (!named) {
      if (state.unitNumber && !extractUnitNumber(String(state.unitNumber))) {
        state.unitNumber = null;
        state.unitLookupStatus = null;
      }
      return {
        error: 'unit_not_named',
        agentInstruction:
          'The client did not name a unit number or catalog link. A listing price is not a unit. Ask for the unit number, listing name, or catalog link. Do not say the property is booked.',
      };
    }
    const unit = named;
    state.unitNumber = unit;
    const found = applyCatalogUnitToState(state, findByUnitNumber(unit, loadOfferApartments(portalId)));
    if (!found) {
      const known = [];
      if (Number(state.budget) > 0) known.push(`budget=${state.budget}`);
      if (Number(state.period) > 0) known.push(`period=${state.period}`);
      if (state.routingMoveInDate || state.savedMoveInDate) {
        known.push(`move_in=${state.routingMoveInDate || state.savedMoveInDate}`);
      }
      if (Array.isArray(state.types) && state.types.length) known.push(`types=${state.types.join(',')}`);
      return {
        error: 'not_found',
        unitNumber: state.unitNumber,
        agentInstruction: [
          `Unit ${state.unitNumber || unit} is unavailable/booked.`,
          'Do not activate postponed/sharing.',
          known.length
            ? `Known filters (${known.join(', ')}): call search_apartments now for alternatives with those filters; do not re-ask known fields or abstract budget/type flex.`
            : 'Ask remaining missing qualify fields, maximum two questions, then search_apartments for alternatives.',
        ].join(' '),
      };
    }
    const quote = buildUnitQuote(state, found);
    const currency = quote.currency || '';
    const ladderText = (found.priceVariants || [])
      .map((v) => `${v.period}: ${v.price}${currency ? ` ${currency}` : ''}`)
      .join('; ');
    let agentInstruction = !quote.availabilityKnown
      ? 'availableFrom unknown — confirm availability; do not claim the unit is free now.'
      : quote.fitsMoveIn === false && quote.fitReason === 'before_available'
        ? `availableFrom ${quote.availableFrom} is AFTER client move-in. Tell that date; ask if they can wait from availableFrom or want another unit — not free on move-in.`
        : quote.fitsMoveIn === false && quote.fitReason === 'after_max_window'
          ? `Client move-in is after the max window (maxMoveIn=${quote.maxMoveIn}, availableFrom=${quote.availableFrom}). Unit does NOT fit — do not offer viewing/booking for that date; offer other units or a later/earlier move-in inside the window.`
          : `availableFrom ${quote.availableFrom || 'n/a'}; maxMoveIn=${quote.maxMoveIn || 'n/a'}; state availableFrom when quoting.`;
    if (quote.periodMonths && quote.periodSupported === false) {
      agentInstruction += ` Stay of ${quote.periodMonths} months is NOT offered for this unit. Available bands only: ${ladderText || 'none'}. Do not say the unit fits that stay; offer listed bands or another unit.`;
    } else if (quote.periodMonths && quote.priceForPeriod != null) {
      agentInstruction += ` For ${quote.periodMonths} months quote ONLY ${quote.priceForPeriod}${currency ? ` ${currency}` : ''}`
        + `${quote.matchedPeriodLabel ? ` (${quote.matchedPeriodLabel})` : ''}. Do not use other bands.`;
    } else {
      agentInstruction += ' List every priceVariants band; never pick the cheapest by default.';
    }
    if (ladderText) agentInstruction += ` Full ladder: ${ladderText}.`;
    return {
      apartment: {
        apartmentId: Number(found.uid) || found.uid,
        title: quote.title,
        link: quote.link,
        area: quote.area,
        type: quote.type,
        price: quote.price,
        priceForPeriod: quote.priceForPeriod != null ? quote.priceForPeriod : undefined,
        periodMonths: quote.periodMonths,
        periodSupported: quote.periodSupported,
        matchedPeriodLabel: quote.matchedPeriodLabel || undefined,
        priceUnit: found.priceUnit,
        currency: currency || undefined,
        priceVariants: quote.priceVariants,
        availableFrom: quote.availableFrom,
        unitNumber: quote.unitNumber || unit,
        fitsMoveIn: quote.fitsMoveIn,
        availabilityKnown: quote.availabilityKnown,
        fitReason: quote.fitReason || undefined,
        maxMoveIn: quote.maxMoveIn || undefined,
      },
      currency: currency || undefined,
      agentInstruction,
    };
  }

  if (name === 'classify_budget_target') {
    const lastUser = lastUserUtterance(state);
    const moveIn = resolveClientMoveInDate(
      state,
      lastUser,
      a.move_in_date,
      Number(state.extras?.botDbId) || null,
      portalId,
    );
    if (moveIn) {
      state.routingMoveInDate = moveIn;
      const days = daysToCheckinFromMoveInDate(moveIn);
      if (days != null) state.extras.days_to_checkin = days;
      else state.extras.days_to_checkin = null;
    }
    const result = classifyBudgetTarget({
      price: Number(state.budget),
      types: coerceTypesForApartmentIntent(
        state,
        state.types,
      ),
      area: state.area,
      period: state.period,
      days_to_checkin: state.extras.days_to_checkin,
      ...catalogMoveInSearchArgs(state, state.savedMoveInDate || state.routingMoveInDate),
      maxDays: classifyMaxDays(state.extras?.postponedFromDate),
      guests: occupancyGuestCount(state) ?? undefined,
      occupancyCurrency: String(state.extras?.currency || ''),
    }, loadOfferApartments(portalId));
    if (
      state.category
      && state.category !== 'no_information'
      && result.category !== 'out_of_budget'
    ) {
      return {
        skipped: true,
        category: state.category,
        agentInstruction: 'category already set; do not re-qualify this turn',
      };
    }
    if (result.category && canReplaceCategory(state.category, result.category, state.extras?.allowedScenarios || null)) {
      state.category = result.category;
      const mapped = scenarioForCategory(result.category, state.extras?.allowedScenarios || null);
      if (mapped) {
        activateScenario(state, mapped, state.extras?.allowedScenarios || null);
      }
    }
    return result;
  }

  if (name === 'qualify_lead') {
    const prevCategory = state.category || null;
    const requestedCategory = String(a.category || '');
    let category = requestedCategory;
    /** @type {string[]} */
    const overrides = [];
    const lastUser = lastUserUtterance(state);
    const leadIntent = String(state.extras?.leadIntent || '');
    if ((leadIntent === 'recruiting' || leadIntent === 'non_target') && category !== 'non_target') {
      category = 'non_target';
      overrides.push('forced non_target (lead intent)');
    }
    if (
      category === 'short_term'
      && (state.extras?.shortTermAccepted || Number(state.period) >= 1)
    ) {
      return {
        ok: false,
        error: 'short_term_accepted',
        category: state.category,
        agentInstruction:
          'Client already accepted 30+ days. Do not qualify short_term. Use sharing (room) or target/supertarget and continue qualify questions.',
      };
    }
    if (state.extras?.days_to_checkin == null) {
      const fromDate = daysToCheckinFromMoveInDate(
        state.routingMoveInDate || state.savedMoveInDate,
      );
      if (fromDate != null) {
        state.extras.days_to_checkin = fromDate;
      }
    }
    const days = state.extras?.days_to_checkin;
    const budget = Number(state.budget);
    const periodVal = Number(state.period);
    const shortStay = Number.isFinite(periodVal) && periodVal > 0 && periodVal < 1
      && !state.extras?.shortTermAccepted;
    const hasMoveIn = Boolean(state.routingMoveInDate || state.savedMoveInDate);
    const hasBudget = Number.isFinite(budget) && budget > 0;
    const hasPeriodLong = Number.isFinite(periodVal) && periodVal >= 1;
    if (category === 'target' && !(hasMoveIn && hasBudget && hasPeriodLong)) {
      overrides.push(
        'target requires move_in + budget + period≥1; not enough slots',
      );
      if (!prevCategory || prevCategory === 'no_information') {
        category = 'no_information';
      } else {
        return {
          ok: false,
          error: 'target_requires_slots',
          category: state.category,
          categoryChange: {
            from: prevCategory,
            requested: requestedCategory || null,
            final: state.category || null,
            replaced: false,
            scenario: state.activeScenario || null,
            reason: a.reason || '',
            overrides,
            move_in: state.routingMoveInDate || state.savedMoveInDate || null,
            days_to_checkin: state.extras?.days_to_checkin ?? null,
            period: state.period ?? null,
            budget: state.budget ?? null,
          },
          agentInstruction:
            'Do not qualify target yet. Need move-in date + monthly budget + stay length (≥30 days). Ask missing slots or use no_information / the matching terminal category.',
        };
      }
    }
    if (
      shortStay
      && !['sharing', 'ejari', 'non_target', 'postponed'].includes(category)
    ) {
      category = 'short_term';
      overrides.push(`forced short_term (period=${periodVal} < 1 month)`);
    } else if (
      Number.isFinite(budget)
      && budget > 0
      && days != null
      && Number(days) <= 1
      && !['short_term', 'ejari', 'non_target', 'postponed'].includes(category)
    ) {
      const classified = classifyBudgetTarget({
        price: budget,
        types: coerceTypesForApartmentIntent(
          state,
          state.types,
        ),
        area: state.area,
        period: periodVal,
        days_to_checkin: Number(days),
        ...catalogMoveInSearchArgs(state, state.routingMoveInDate || state.savedMoveInDate),
        exclude_ids: state.excludeIds,
        maxDays: classifyMaxDays(state.extras?.postponedFromDate),
        guests: occupancyGuestCount(state) ?? undefined,
        occupancyCurrency: String(state.extras?.currency || ''),
      }, loadOfferApartments(portalId));
      if (classified.category === 'out_of_budget') {
        category = 'out_of_budget';
        overrides.push(`classify_budget_target → out_of_budget (days=${days}, budget=${budget})`);
      } else if (classified.category === 'supertarget') {
        category = 'supertarget';
        overrides.push(`classify_budget_target → supertarget (days=${days}, budget=${budget})`);
      }
    }
    if (
      category === 'supertarget'
      && (days == null || Number(days) > 1)
    ) {
      category = hasMoveIn && hasBudget && hasPeriodLong ? 'target' : (prevCategory || 'no_information');
      overrides.push(`supertarget only for today/tomorrow (days=${days})`);
    }
    if (state.extras?.tenantIssue && category !== 'non_target') {
      return {
        ok: false,
        error: 'tenant_issue',
        category: state.category,
        agentInstruction:
          'Current tenant / maintenance case. Keep non_target. Send skill:client_notices#tenant and leave_chat — do not re-qualify into rental categories.',
      };
    }
    if (
      isUnitInFocus(state)
      && (category === 'sharing' || category === 'private_apartment' || category === 'postponed')
    ) {
      return {
        ok: false,
        error: 'unit_in_focus',
        category: state.category,
        agentInstruction: isCatalogUnitConfirmed(state)
          ? 'Catalog unit already confirmed. Keep selling that unit with availableFrom + full priceVariants; do not re-qualify into sharing/private_apartment/postponed.'
          : `Unit ${state.unitNumber} is in focus (lookup=${state.unitLookupStatus || 'pending'}). Do not switch to sharing/private_apartment/postponed. If not_found — search_apartments with known budget/period/move-in for alternatives.`,
      };
    }
    if (
      category === 'postponed'
      && !isPostponedMoveIn(
        state.routingMoveInDate || state.savedMoveInDate,
        state.extras?.postponedFromDate,
      )
    ) {
      return {
        ok: false,
        error: 'move_in_not_postponed',
        category: state.category,
        agentInstruction:
          'Client move-in is before POSTPONED_FROM_DATE. Do not qualify postponed. Continue main search/qualify with known filters.',
      };
    }
    let replaced = false;
    if (category && canReplaceCategory(state.category, category, state.extras?.allowedScenarios || null)) {
      state.category = category;
      replaced = true;
      const mapped = scenarioForCategory(category, state.extras?.allowedScenarios || null);
      if (mapped) {
        activateScenario(state, mapped, state.extras?.allowedScenarios || null);
      }
    } else if (category && category !== state.category) {
      overrides.push(
        `kept ${state.category || 'null'} (canReplaceCategory blocked ${category})`,
      );
    }
    if (category === 'sharing' && !state.apartmentType) state.apartmentType = 'room';
    const qualifyMoveIn = resolveClientMoveInDate(
      state,
      lastUser,
      a.move_in_date,
      Number(state.extras?.botDbId) || null,
      portalId,
    );
    if (qualifyMoveIn) {
      state.routingMoveInDate = qualifyMoveIn;
      if (!state.savedMoveInDate) state.savedMoveInDate = qualifyMoveIn;
      const days = daysToCheckinFromMoveInDate(qualifyMoveIn);
      if (days != null) state.extras.days_to_checkin = days;
      else state.extras.days_to_checkin = null;
    }
    if (!state.apartmentType) state.apartmentType = resolveApartmentType(state);
    if (isCatalogUnitConfirmed(state)) {
      const hit = ensureUnitCatalogLookup(state);
      if (hit) buildUnitQuote(state, hit);
    }
    state.extras.lastQualifyReason = a.reason || '';
    if (a.contactId) state.contactId = String(a.contactId);
    let crm = { ok: true, stub: !crmWritesAllowed(state), sandbox: Boolean(state.extras?.sandbox) };
    try {
      if (state.category && crmWritesAllowed(state)) crm = await writeCategory(state, state.category);
    } catch (err) {
      crm = { ok: false, stub: false, error: err.message };
    }
    state.extras.crmWrites = [...(state.extras.crmWrites || []), { tool: 'qualify_lead', ...crm }];
    const categoryChange = {
      from: prevCategory,
      requested: requestedCategory || null,
      final: state.category || null,
      replaced,
      scenario: state.activeScenario || null,
      reason: a.reason || '',
      overrides,
      move_in: state.routingMoveInDate || state.savedMoveInDate || null,
      days_to_checkin: state.extras?.days_to_checkin ?? null,
      period: state.period ?? null,
      budget: state.budget ?? null,
    };
    return {
      ok: Boolean(crm.ok),
      category: state.category,
      categoryChange,
      stub: Boolean(crm.stub),
      sandbox: Boolean(crm.sandbox),
      dealId: state.dealId || '',
      reason: a.reason || '',
      crm,
    };
  }

  if (name === 'activate_scenario') {
    const botDbId = Number(state.extras?.botDbId) || null;
    const allowed = Array.isArray(state.extras?.allowedScenarios)
      ? state.extras.allowedScenarios
      : (botDbId ? await loadScenarioNames(botDbId) : null);
    const next = String(a.scenario || a.name || '');
    if (
      next === 'short_term'
      && (state.extras?.shortTermAccepted || Number(state.period) >= 1)
    ) {
      return {
        ok: false,
        activeScenario: state.activeScenario,
        error: 'short_term_accepted',
        agentInstruction:
          'Client already accepted 30+ days. Do not activate short_term. Continue with sharing (room) or main qualify/search.',
      };
    }
    if (
      isUnitInFocus(state)
      && (next === 'sharing' || next === 'private_apartment' || next === 'postponed')
    ) {
      return {
        ok: false,
        activeScenario: state.activeScenario,
        error: 'unit_in_focus',
        agentInstruction: isCatalogUnitConfirmed(state)
          ? 'A catalog unit is already confirmed. Stay on that unit: sell it with availableFrom + priceVariants. Do not switch to sharing/private_apartment/postponed.'
          : `Unit ${state.unitNumber} is in focus. Do not activate sharing/private_apartment/postponed. If lookup not_found — search_apartments with known filters for alternatives.`,
      };
    }
    if (
      next === 'postponed'
      && !isPostponedMoveIn(
        state.routingMoveInDate || state.savedMoveInDate,
        state.extras?.postponedFromDate,
      )
    ) {
      return {
        ok: false,
        activeScenario: state.activeScenario,
        error: 'move_in_not_postponed',
        agentInstruction:
          'Client move-in is before POSTPONED_FROM_DATE. Do not activate postponed. Continue main: search/ask missing filters.',
      };
    }
    const activated = activateScenario(state, next || null, allowed);
    if (activated?.ok && activated.activeScenario === 'out_of_budget') {
      const nextType = nextOobTypeDown(state.types);
      activated.agentInstruction = [
        activated.agentInstruction || '',
        'Out of budget: get_min_price, then search_apartments and offer the closest options. Do not ask to raise the budget before showing those options. If search is empty, call search_apartments again so runtime can change the next filter.',
        nextType != null
          ? `Type ladder next step if client refuses budget/date flex: types=[${nextType}] then search.`
          : 'Apartment type ladder exhausted — offer room only if still below catalog min, else leave_chat after goodbye.',
        'Do not leave_chat before studio step unless the client asks for a human.',
      ].filter(Boolean).join(' ');
    }
    return activated;
  }

  if (name === 'set_wikibot_in_chat_status') {
    const status = String(a.status || '');
    if (status === 'connected' && state.statusConnected) {
      return {
        ok: true,
        status: 'connected',
        skipped: true,
        agentInstruction:
          'Already connected. Do not call set_wikibot_in_chat_status(connected) again. Use disconnected only with leave_chat.',
      };
    }
    state.extras.botChatStatus = status;
    if (status === 'connected') state.statusConnected = true;
    if (status === 'disconnected') state.statusConnected = false;
    if (a.contactId) state.contactId = String(a.contactId);
    let crm = { ok: true, stub: !crmWritesAllowed(state), sandbox: Boolean(state.extras?.sandbox) };
    try {
      if (status && crmWritesAllowed(state)) crm = await writeChatStatus(state, status);
    } catch (err) {
      crm = { ok: false, stub: false, error: err.message };
    }
    state.extras.crmWrites = [...(state.extras.crmWrites || []), { tool: 'set_wikibot_in_chat_status', ...crm }];
    return {
      ok: Boolean(crm.ok),
      status,
      stub: Boolean(crm.stub),
      sandbox: Boolean(crm.sandbox),
      dealId: state.dealId || '',
      reason: a.reason || '',
      crm,
    };
  }

  if (name === 'set_move_in_date') {
    if (a.contactId) state.contactId = String(a.contactId);
    const resolvedMoveIn = resolveClientMoveInDate(
      state,
      lastUserUtterance(state),
      null,
      Number(state.extras?.botDbId) || null,
      portalId,
    );
    if (!state.dealId && !crmWritesAllowed(state) && !a.contactId && !state.contactId) {
      if (state.extras?.sandbox) {
        if (!resolvedMoveIn) {
          return { ok: false, error: 'invalid_move_in_date', move_in_date: String(a.move_in_date || '') };
        }
        applyClientMoveInDate(state, resolvedMoveIn);
        if (isCatalogUnitConfirmed(state)) {
          const hit = ensureUnitCatalogLookup(state);
          if (hit) buildUnitQuote(state, hit);
        }
        return {
          ok: true,
          stub: true,
          sandbox: true,
          dealId: '',
          move_in_date: state.savedMoveInDate,
          fitsMoveIn: state.extras?.unitQuote?.fitsMoveIn ?? null,
        };
      }
      return { ok: false, skipped: true, reason: 'dealId required' };
    }
    if (!resolvedMoveIn) {
      return { ok: false, error: 'invalid_move_in_date', move_in_date: String(a.move_in_date || '') };
    }
    applyClientMoveInDate(state, resolvedMoveIn);
    if (isCatalogUnitConfirmed(state)) {
      const hit = ensureUnitCatalogLookup(state);
      if (hit) buildUnitQuote(state, hit);
    }
    let crm = { ok: true, stub: !crmWritesAllowed(state), sandbox: Boolean(state.extras?.sandbox) };
    try {
      if (state.savedMoveInDate && crmWritesAllowed(state)) crm = await writeMoveInDate(state, state.savedMoveInDate);
    } catch (err) {
      crm = { ok: false, stub: false, error: err.message };
    }
    state.extras.crmWrites = [...(state.extras.crmWrites || []), { tool: 'set_move_in_date', ...crm }];
    return {
      ok: Boolean(crm.ok),
      stub: Boolean(crm.stub),
      sandbox: Boolean(crm.sandbox),
      dealId: state.dealId || '',
      move_in_date: state.savedMoveInDate,
      fitsMoveIn: state.extras?.unitQuote?.fitsMoveIn ?? null,
      crm,
    };
  }

  if (name === 'leave_chat') {
    // CRM enums come from enrichStateForLeave — do not take stay/type/planning/residents from model args.
    if (a.contactId) state.contactId = String(a.contactId);
    if (state.routingMoveInDate && !state.savedMoveInDate) {
      state.savedMoveInDate = state.routingMoveInDate;
    }

    if (isCatalogUnitConfirmed(state)) {
      const hit = ensureUnitCatalogLookup(state);
      if (hit) buildUnitQuote(state, hit);
    }
    const fitGate = unitFitLeaveGate(state);
    if (fitGate) return { ...fitGate };
    const oobGate = oobLeaveGate(state, a.reason);
    if (oobGate) return { ...oobGate };
    const sharingGate = sharingLeaveGate(state, a.reason);
    if (sharingGate) return { ...sharingGate };
    const byeGate = await nonTargetGoodbyeGate(state, runtime);
    if (byeGate) return { ...byeGate };
    const oobDone =
      (state.activeScenario === 'out_of_budget' || state.category === 'out_of_budget')
      && Boolean(state.extras?.oobMinQuoted)
      && oobApartmentLadderExhausted(state);
    const gated = handoffSearchGate(state, a.reason);
    if (gated && !oobDone) return { ...gated };

    state.statusConnected = false;
    state.extras.botChatStatus = 'disconnected';
    state.extras.leftChat = true;
    let statusCrm = { ok: true, stub: !crmWritesAllowed(state), sandbox: Boolean(state.extras?.sandbox) };
    try {
      if (crmWritesAllowed(state)) statusCrm = await writeChatStatus(state, 'disconnected');
    } catch (err) {
      statusCrm = { ok: false, stub: false, error: err.message };
    }
    state.extras.crmWrites = [
      ...(state.extras.crmWrites || []),
      { tool: 'set_wikibot_in_chat_status', status: 'disconnected', source: 'leave_chat', ...statusCrm },
    ];

    let crm = { ok: true, stub: !crmWritesAllowed(state), sandbox: Boolean(state.extras?.sandbox) };
    try {
      if (crmWritesAllowed(state)) crm = await writeLeaveSnapshot(state);
    } catch (err) {
      crm = { ok: false, stub: false, error: err.message };
    }
    state.extras.crmWrites = [...(state.extras.crmWrites || []), { tool: 'leave_chat', ...crm }];
    runtime.pendingHandoff = {
      mode: runtime.pendingHandoff?.mode || 'A',
      reason: a.reason || 'leave_chat',
      bucket: bucketEscalateReason(a.reason || 'leave_chat'),
    };
    if (runtime.pendingHandoff.mode === 'A') {
      state.terminalAPendingLeave = true;
    }
    return {
      ok: Boolean(crm.ok),
      stub: Boolean(crm.stub),
      sandbox: Boolean(crm.sandbox),
      left: true,
      status: 'disconnected',
      dealId: state.dealId || '',
      crm,
      statusCrm,
    };
  }

  if (name === 'make_answer') {
    const text = String(a.text || '').trim();
    if (text) await classifyBotReplyForText(state, text);
    const replyActs = classifiedBotReplyActs(state, text);
    const occupancyOffer = Boolean(state.extras?.sharingMultiResidentHandoff);
    const occupancyConfirmOnly = occupancyOffer
      && (replyActs.occupancyConfirm || !replyActs.handoff);
    if (text && replyActs.handoff && !occupancyConfirmOnly) {
      if (
        occupancyOffer
        && !clientIntentFlag(state, 'wantsOperator')
        && !clientIntentFlag(state, 'wantsBooking')
        && !clientIntentFlag(state, 'wantsEnd')
      ) {
        const sharingGate = sharingLeaveGate(state);
        if (sharingGate) return { ...sharingGate };
      }
      const gated = await assertHandoffAllowed(state, null, runtime, text);
      if (gated) return { ...gated };
    }
    let guarded = await guardMakeAnswer(state, text, runtime);
    if (!guarded.ok && guarded.error === 'links_required') {
      const patched = appendMissingSearchLinks(text, runtime);
      guarded = await guardMakeAnswer(state, patched, runtime);
    }
    if (!guarded.ok) return { ...guarded };
    // One client bubble per turn — last make_answer wins (stops duplicate spam).
    if (guarded.text) {
      runtime.pendingAnswers = [guarded.text];
      rememberShownCatalogFromText(state, guarded.text);
      if (
        state.activeScenario === 'short_term'
        || state.category === 'short_term'
        || classifiedBotReplyActs(state, guarded.text).shortTermNotice
      ) {
        state.extras.shortTermNoticeSent = true;
      }
      if (
        state.activeScenario === 'postponed'
        || state.category === 'postponed'
        || classifiedBotReplyActs(state, guarded.text).postponedNotice
      ) {
        state.extras.postponedNoticeSent = true;
      }
    }
    return { ok: true };
  }

  if (name === 'redirect_to_operator') {
    const gated = await assertHandoffAllowed(state, a.reason, runtime);
    if (gated) return { ...gated };
    runtime.pendingHandoff = {
      mode: 'B',
      reason: a.reason || 'redirect_to_operator',
      bucket: bucketEscalateReason(a.reason || 'redirect_to_operator'),
    };
    return { ok: true };
  }

  return { error: `tool_handler_missing:${name}` };
}

/**
 * Tool names that have a runtime handler.
 *
 * @type {Set<string>}
 */
export const TOOL_HANDLER_NAMES = new Set([
  'search_apartments',
  'get_min_price',
  'get_apartment_by_unit_number',
  'classify_budget_target',
  'qualify_lead',
  'leave_chat',
  'set_wikibot_in_chat_status',
  'set_move_in_date',
  'activate_scenario',
  'make_answer',
  'redirect_to_operator',
]);

/**
 * @param {string|null|undefined} name
 * @returns {boolean}
 */
export function hasToolHandler(name) {
  return TOOL_HANDLER_NAMES.has(String(name || ''));
}
