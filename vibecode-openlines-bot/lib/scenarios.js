import { canReplaceCategory } from './categories.js';
import { loadOfferApartments } from './catalog.js';
import { getBotSettingJson } from './settings.js';
import {
  APARTMENT_TYPE_CODES,
  apartmentTypeFromRooms,
  coerceTypesForApartmentIntent,
  occupancyGuestCount,
  roomsFromCatalogType,
} from './types.js';
import {
  isLanguageNeutralUtterance,
  localizeReplyTypeLabels,
} from './reply.js';
import { applyClientIntent, clientIntentFlag, emptyClientIntent } from './clientIntent.js';
import {
  classifyBudgetTarget,
  daysToCheckinFromMoveInDate,
  extractApartmentIdsFromUrl,
  upcomingClientMoveInDate,
  catalogMoveInSearchArgs,
  parseIsoDate,
  applyEmptySearchProbe,
  refreshEmptySearchProbe,
  emptySearchHandoffDue,
  normalizeCatalogLink,
} from './searchApartment.js';

/**
 * Scenario ↔ CRM category (null = scenario-only, e.g. urgent).
 * Allowed keys per bot come from ol_bot_settings.scenario_keys.
 *
 * @type {Record<string, { scenario: string, category: string|null }>}
 */
export const ROUTES = {
  ejari: { scenario: 'ejari', category: 'ejari' },
  non_target: { scenario: 'non_target', category: 'non_target' },
  out_of_budget: { scenario: 'out_of_budget', category: 'out_of_budget' },
  postponed: { scenario: 'postponed', category: 'postponed' },
  sharing: { scenario: 'sharing', category: 'sharing' },
  short_term: { scenario: 'short_term', category: 'short_term' },
  urgent_move_in: { scenario: 'urgent_move_in', category: null },
  private_apartment: { scenario: 'private_apartment', category: 'private_apartment' },
  corporate_accommodation: { scenario: 'corporate_accommodation', category: 'corporate_accommodation' },
};

export const SCENARIO_NAMES = Object.keys(ROUTES);

/**
 * Unit mentioned or confirmed — blocks postponed/sharing/private auto-routes.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {boolean}
 */
export function isUnitInFocus(state) {
  if (!state) return false;
  if (state.unitLookupStatus === 'found') return true;
  return Boolean(String(state.unitNumber || '').trim());
}

/**
 * Catalog hit confirmed — sell/quote/leave gates for that unit.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {boolean}
 */
export function isCatalogUnitConfirmed(state) {
  if (!state) return false;
  return state.unitLookupStatus === 'found' && Boolean(String(state.unitNumber || '').trim());
}

/**
 * @param {string|null|undefined} name
 * @returns {boolean}
 */
export function isValidScenarioKey(name) {
  return /^[a-z][a-z0-9_]*$/.test(String(name || ''));
}

/**
 * @param {string|null|undefined} name
 * @returns {boolean}
 */
export function isScenarioName(name) {
  const key = String(name || '');
  return SCENARIO_NAMES.includes(key) || isValidScenarioKey(key);
}

/**
 * Allowed scenario keys for a bot from ol_bot_settings.scenario_keys.
 *
 * @param {number|null|undefined} botId
 * @returns {Promise<string[]>}
 */
export async function loadScenarioNames(botId = null) {
  const id = botId != null ? Number(botId) : 0;
  const fromSettings = await getBotSettingJson(id || null, 'scenario_keys', null);
  if (Array.isArray(fromSettings) && fromSettings.length) {
    return [...new Set(fromSettings.map(String).filter(isValidScenarioKey))];
  }
  if (id > 0) {
    throw new Error(`scenario_keys missing for bot_id=${id}`);
  }
  return [...SCENARIO_NAMES];
}

/**
 * @param {string|null|undefined} category
 * @param {string[]|null} [allowedNames]
 * @returns {string|null}
 */
export function scenarioForCategory(category, allowedNames = null) {
  const key = String(category || '');
  if (!key) return null;
  const hit = Object.values(ROUTES).find((r) => r.category === key);
  if (hit) {
    if (Array.isArray(allowedNames) && !allowedNames.includes(hit.scenario)) return null;
    return hit.scenario;
  }
  if (!isValidScenarioKey(key)) return null;
  if (!Array.isArray(allowedNames) || !allowedNames.includes(key)) return null;
  return key;
}

/**
 * @param {string|null|undefined} scenario
 * @returns {string|null}
 */
export function categoryForScenario(scenario) {
  const key = String(scenario || '');
  const hit = ROUTES[key];
  if (hit) return hit.category || null;
  return isValidScenarioKey(key) ? key : null;
}

/**
 * @param {import('./state.js').DialogState} state
 * @param {string|null} scenario
 * @param {string[]|null} [allowedNames]
 * @returns {{ ok: boolean, activeScenario: string|null, error?: string, agentInstruction?: string }}
 */
export function activateScenario(state, scenario, allowedNames = null) {
  if (!scenario || scenario === 'main') {
    state.activeScenario = null;
    return { ok: true, activeScenario: null };
  }
  const key = String(scenario);
  if (Array.isArray(allowedNames)) {
    if (!allowedNames.includes(key)) {
      return { ok: false, activeScenario: state.activeScenario, error: 'unknown_scenario' };
    }
  } else if (!isScenarioName(key)) {
    return { ok: false, activeScenario: state.activeScenario, error: 'unknown_scenario' };
  }
  state.activeScenario = key;
  if (key === 'sharing' && !state.apartmentType) {
    state.apartmentType = 'room';
  }
  const mappedCategory = categoryForScenario(key);
  if (mappedCategory && !state.category) {
    state.category = mappedCategory;
  }
  return {
    ok: true,
    activeScenario: key,
    agentInstruction:
      `Scenario "${key}" is now active for THIS turn. Follow that scenario's first-reply steps and call make_answer with the required client message before ending. Do not end the turn silently.`,
  };
}

export { apartmentTypeFromRooms, roomsFromCatalogType };

/**
 * Active sharing scenario/category (not merely apartmentType=room).
 *
 * @param {import('./state.js').DialogState} state
 * @returns {boolean}
 */
export function isSharingRoute(state) {
  return state.category === 'sharing' || state.activeScenario === 'sharing';
}

/**
 * HK catalog room products (Single/Ensuite), not AE sharing bedspace.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {boolean}
 */
export function isCatalogRoomType(state) {
  return (state?.types || []).some((t) => Number(t) === 10 || Number(t) === 11);
}

/**
 * Sharing lead: scenario/category or room / Single / Ensuite intent.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {boolean}
 */
export function isSharingLead(state) {
  const apt = String(state.apartmentType || '');
  return (
    isSharingRoute(state)
    || apt === 'room'
    || apt === 'single_room'
    || apt === 'ensuite_room'
    || isCatalogRoomType(state)
  );
}

/**
 * Sharing uses catalog Single/Ensuite search (same as private_apartment flow).
 * Kept for call sites; always allows catalog tools.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {false|{ error: string, agentInstruction: string }}
 */
export function blockApartmentCatalogTools(state) {
  void state;
  return false;
}

/**
 * @param {import('./state.js').DialogState} state
 * @returns {string|null}
 */
export function resolveApartmentType(state) {
  // Room wins only on an active sharing route (stale types must not override).
  if (isSharingRoute(state) && state.apartmentType === 'room') return 'room';
  const aptKey = String(state.apartmentType || '');
  const types = Array.isArray(state.types)
    ? state.types.map(Number).filter((n) => Number.isFinite(n))
    : [];
  // Generic "apartment" must not collapse to studio just because the search pool starts with 0.
  if (aptKey === 'apartment') {
    if (types.length === 1 && APARTMENT_TYPE_CODES.includes(types[0])) {
      return apartmentTypeFromRooms(types[0]);
    }
    return 'apartment';
  }
  if (types.length === 1) {
    return apartmentTypeFromRooms(types[0]);
  }
  if (aptKey) return aptKey;
  if (types.length) return apartmentTypeFromRooms(types[0]);
  if (isSharingRoute(state)) return 'room';
  return null;
}

/**
 * Postponed threshold: today + 4 months + 1 day (YYYY-MM-DD).
 *
 * @param {Date} [now]
 * @returns {string}
 */
export function computePostponedFromDate(now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  d.setMonth(d.getMonth() + 4);
  d.setDate(d.getDate() + 1);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Move-in strictly after postponed threshold (formula, or explicit override for tests).
 *
 * @param {string|null|undefined} ddMmYyyy
 * @param {string|null|undefined} [postponedFromDate]
 * @returns {boolean}
 */
export function isPostponedMoveIn(ddMmYyyy, postponedFromDate = null) {
  const move = parseIsoDate(ddMmYyyy);
  if (!move) return false;
  const from = parseIsoDate(postponedFromDate || computePostponedFromDate());
  if (!from) return false;
  return move.getTime() > from.getTime();
}

/**
 * @param {number|null|undefined} period
 * @returns {string|null}
 */
export function stayDurationFromPeriod(period) {
  const p = Number(period);
  if (!Number.isFinite(p) || p <= 0) return null;
  if (p <= 0.5) return '1-14_days';
  if (p < 1) return '15-29_days';
  if (p < 2) return '1_month';
  if (p <= 3) return '2-3_months';
  if (p <= 6) return '4-6_months';
  if (p <= 8) return '7-8_months';
  return '9-12_months';
}

/**
 * @param {number|null|undefined} days
 * @returns {string|null}
 */
export function planningFromDays(days) {
  if (days == null || !Number.isFinite(Number(days))) return null;
  const n = Number(days);
  if (n <= 1) return 'urgent';
  if (n <= 14) return 'within_two_weeks';
  if (n <= 31) return 'during_this_month';
  return 'in_a_month_or_more';
}

/**
 * Enrich CRM leave fields from known dialog state before snapshot write.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {void}
 */
export function enrichStateForLeave(state) {
  const resolvedType = resolveApartmentType(state);
  if (resolvedType) state.apartmentType = resolvedType;
  if (state.period != null) {
    const derived = stayDurationFromPeriod(state.period);
    if (derived) state.stayDuration = derived;
  }
  if (state.extras?.days_to_checkin != null) {
    state.planningToMove = planningFromDays(state.extras.days_to_checkin);
  }
  if (!state.savedMoveInDate && state.routingMoveInDate && /^\d{2}-\d{2}-\d{4}$/.test(state.routingMoveInDate)) {
    state.savedMoveInDate = state.routingMoveInDate;
  }
  if (!state.category) {
    state.category = categoryForScenario(state.activeScenario) || 'no_information';
  }
  state.extras.leaveSnapshot = {
    budget: state.budget,
    residents: state.residents,
    stay_duration: state.stayDuration,
    apartment_type: state.apartmentType,
    planning_to_move: state.planningToMove,
    category: state.category,
    move_in: state.savedMoveInDate || state.routingMoveInDate || null,
  };
}

/**
 * Re-scan transcript user lines into state (before leave).
 *
 * @param {import('./state.js').DialogState} state
 * @returns {void}
 */
export function hydrateStateFromTranscript(state) {
  const lines = Array.isArray(state.transcript) ? state.transcript : [];
  const savedIntent = state.extras?.clientIntent || emptyClientIntent();
  applyClientIntent(state, emptyClientIntent());
  applyPostponedFromTranscript(state);
  for (const line of lines) {
    if (!String(line).startsWith('User: ')) continue;
    const body = String(line).slice(6);
    if (isRobotOnlyMessage(body)) continue;
    hydrateStateFromText(state, body);
  }
  applyShortTermAcceptFromTranscript(state);
  applyPostponedFromTranscript(state);
  applyClientIntent(state, savedIntent);
}

/**
 * Drop Bitrix/WhatsApp quote echoes (dashed previous-bot blocks) so hydrate
 * does not pick dates/types from the pasted assistant message.
 *
 * @param {string} text
 * @returns {string}
 */
export function clientTextForHydrate(text) {
  let t = String(text || '');
  // Blocks between long dash separators: keep only the client tail.
  if (/-{20,}/.test(t)) {
    const parts = t.split(/\n?-{20,}\n?/);
    const last = parts[parts.length - 1] || '';
    if (String(last).trim()) t = last;
    else t = parts.filter((p) => String(p).trim()).pop() || t;
  }
  return String(t).trim();
}

/**
 * Route scenario from already saved qualify slots and this turn's extract intent flags.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @param {{ postponedFromDate?: string|null, allowedScenarios?: string[]|null }} [opts]
 * @returns {void}
 */
export function hydrateStateFromText(state, text, opts = {}) {
  text = clientTextForHydrate(text);
  if (!text) return;

  const prevBudget = state.budget;
  const prevPeriod = state.period;
  const prevTypes = JSON.stringify(state.types || []);
  const prevArea = JSON.stringify(state.area || []);
  const prevMoveIn = state.routingMoveInDate || state.savedMoveInDate || null;

  const portalId = Number(state?.extras?.portalId) || null;
  const postponedFrom = opts.postponedFromDate
    || state.extras?.postponedFromDate
    || computePostponedFromDate();
  const allowedScenarios = Array.isArray(opts.allowedScenarios)
    ? opts.allowedScenarios
    : (Array.isArray(state.extras?.allowedScenarios) ? state.extras.allowedScenarios : null);
  const route = (name) => {
    const activated = activateScenario(state, name, allowedScenarios);
    if (activated?.ok !== false && name) state.extras.routedByCode = true;
    return activated;
  };
  const areaFlexible = clientIntentFlag(state, 'areaFlexible');
  if (areaFlexible) {
    state.area = [];
  } else if (
    state.extras?.lastSearchNotFound
    && (clientIntentFlag(state, 'moreOptions') || clientIntentFlag(state, 'allOptions'))
  ) {
    state.area = [];
  }
  if (state.routingMoveInDate || state.savedMoveInDate) {
    const upcoming = upcomingClientMoveInDate(
      state.routingMoveInDate || state.savedMoveInDate,
    );
    if (upcoming) {
      state.routingMoveInDate = upcoming;
      state.savedMoveInDate = upcoming;
      const fromDate = daysToCheckinFromMoveInDate(upcoming);
      state.extras.days_to_checkin = fromDate;
      state.planningToMove = planningFromDays(fromDate);
    } else {
      state.routingMoveInDate = null;
      state.savedMoveInDate = null;
      state.extras.days_to_checkin = null;
      delete state.extras.moveInWindowEnd;
    }
    if (state.extras?.moveInWindowEnd && !upcomingClientMoveInDate(state.extras.moveInWindowEnd)) {
      delete state.extras.moveInWindowEnd;
    }
  }
  const extractedUnit = extractUnitNumber(text);
  if (extractedUnit && !state.unitNumber) state.unitNumber = extractedUnit;
  const unitInFocus = isUnitInFocus(state);

  const shareType = ['room', 'single_room', 'ensuite_room'].includes(String(state.apartmentType || ''));
  if (state.extras?.housingBoth && !unitInFocus) {
    if (!state.apartmentType || shareType) {
      state.apartmentType = 'apartment';
    }
    state.types = [];
    if (state.activeScenario === 'sharing') {
      route(null);
      if (state.category === 'sharing') state.category = null;
    }
  } else if (Array.isArray(state.types) && state.types.length) {
    const apartmentPool = state.types.every((code) => Number(code) >= 0 && Number(code) <= 3);
    state.apartmentType = state.types.length > 1 && apartmentPool
      ? 'apartment'
      : apartmentTypeFromRooms(state.types[0]);
    const savedShareType = ['room', 'single_room', 'ensuite_room'].includes(String(state.apartmentType || ''));
    if (
      state.activeScenario === 'sharing'
      && state.apartmentType
      && !savedShareType
    ) {
      route(null);
      if (state.category === 'sharing') state.category = null;
    }
  }

  if (
    (state.activeScenario === 'short_term' || state.category === 'short_term')
    && state.extras?.shortTermAcceptThisTurn
    && !(Number(state.period) >= 1)
  ) {
    state.period = 1;
  }

  if (areaFlexible) state.extras.areaFlexible = true;

  const leadIntent = String(state.extras?.leadIntent || '');
  const tenantNow = !unitInFocus && leadIntent === 'tenant';

  const terminalLock = state.activeScenario === 'non_target'
    || state.category === 'non_target'
    || state.extras?.tenantIssue;

  if (tenantNow) {
    route('non_target');
    if (canReplaceCategory(state.category, 'non_target')) state.category = 'non_target';
    state.extras.tenantIssue = true;
  } else if (
    !terminalLock
    && (leadIntent === 'recruiting' || leadIntent === 'non_target')
    && !unitInFocus
  ) {
    route('non_target');
    if (canReplaceCategory(state.category, 'non_target')) state.category = 'non_target';
  } else if (
    !terminalLock
    && !unitInFocus
    && leadIntent === 'corporate'
    && (!Array.isArray(allowedScenarios) || allowedScenarios.includes('corporate_accommodation'))
  ) {
    route('corporate_accommodation');
    if (canReplaceCategory(state.category, 'corporate_accommodation')) {
      state.category = 'corporate_accommodation';
    }
  } else if (
    !terminalLock
    && isPostponedMoveIn(state.routingMoveInDate, postponedFrom)
    && !unitInFocus
  ) {
    route('postponed');
    if (canReplaceCategory(state.category, 'postponed')) state.category = 'postponed';
  } else if (
    !terminalLock
    && !unitInFocus
    && !state.extras?.shortTermAccepted
    && !(Number(state.period) >= 1)
    && Number(state.period) > 0
    && Number(state.period) < 1
    && !['short_term', 'sharing', 'ejari'].includes(state.activeScenario || '')
  ) {
    route('short_term');
    if (canReplaceCategory(state.category, 'short_term')) state.category = 'short_term';
  } else if (!state.activeScenario) {
    if (
      !unitInFocus
      && ['room', 'single_room', 'ensuite_room'].includes(String(state.apartmentType || ''))
    ) {
      route('sharing');
    } else if (
      state.extras?.days_to_checkin != null
      && Number(state.extras.days_to_checkin) <= 1
      && (!Array.isArray(allowedScenarios) || allowedScenarios.includes('urgent_move_in'))
    ) {
      route('urgent_move_in');
    }
  }

  if (
    (state.activeScenario === 'postponed' || state.category === 'postponed')
    && state.extras?.postponedNoticeSent
  ) {
    const stillFar = isPostponedMoveIn(
      state.routingMoveInDate || state.savedMoveInDate,
      postponedFrom,
    );
    if (!stillFar || state.extras?.postponedEarlierOk) {
      state.extras.postponedEarlierOk = true;
      if (stillFar) clearPostponedFarMoveIn(state);
      route(null);
      if (state.category === 'postponed') state.category = null;
    } else if (clientIntentFlag(state, 'affirmative')) {
      state.extras.postponedEarlierOk = true;
      clearPostponedFarMoveIn(state);
      route(null);
      if (state.category === 'postponed') state.category = null;
    } else if (clientIntentFlag(state, 'negative')) {
      state.extras.postponedKeepFar = true;
    }
  }

  if (
    (state.activeScenario === 'short_term' || state.category === 'short_term')
    && state.extras?.shortTermNoticeSent
    && clientIntentFlag(state, 'negative')
    && !state.extras?.shortTermAccepted
    && !state.extras?.shortTermAcceptThisTurn
  ) {
    route('non_target');
    if (canReplaceCategory(state.category, 'non_target')) state.category = 'non_target';
  }

  if (
    (state.activeScenario === 'short_term' || state.category === 'short_term')
    && Number(state.period) >= 1
  ) {
    state.extras.shortTermAccepted = true;
    state.extras.shortTermNoticeSent = true;
    if (state.apartmentType === 'room' && !state.extras?.housingBoth) {
      const activated = route('sharing');
      if (activated?.ok === false || state.activeScenario === 'short_term') {
        state.activeScenario = null;
      }
      state.category = 'sharing';
    } else {
      route(null);
      state.activeScenario = null;
      if (state.category === 'short_term') state.category = null;
    }
  }

  if (
    Number(state.budget) > 0
    && state.extras.days_to_checkin != null
    && !['short_term', 'ejari', 'non_target', 'postponed'].includes(state.activeScenario || '')
  ) {
    const classified = classifyBudgetTarget({
      price: Number(state.budget),
      types: coerceTypesForApartmentIntent(state, state.types),
      area: state.area,
      period: state.period,
      days_to_checkin: state.extras.days_to_checkin,
      ...catalogMoveInSearchArgs(state, state.savedMoveInDate || state.routingMoveInDate),
      guests: occupancyGuestCount(state) ?? undefined,
      occupancyCurrency: String(state.extras?.currency || ''),
    }, loadOfferApartments(portalId));
    if (classified.category && canReplaceCategory(state.category, classified.category, allowedScenarios)) {
      state.category = classified.category;
      if (classified.category === 'out_of_budget') {
        route('out_of_budget');
      } else if (
        classified.category === 'supertarget'
        && Number(state.extras.days_to_checkin) <= 1
        && !state.activeScenario
        && (!Array.isArray(allowedScenarios) || allowedScenarios.includes('urgent_move_in'))
      ) {
        route('urgent_move_in');
      }
    }
  }

  if (!state.activeScenario && state.category) {
    const mapped = scenarioForCategory(state.category, allowedScenarios);
    if (mapped) route(mapped);
  }

  const nextMoveIn = state.routingMoveInDate || state.savedMoveInDate || null;
  const paramsChanged =
    prevBudget !== state.budget
    || prevPeriod !== state.period
    || prevTypes !== JSON.stringify(state.types || [])
    || prevArea !== JSON.stringify(state.area || [])
    || prevMoveIn !== nextMoveIn;

  const offeredFlexPending = state.extras?.emptySearchOffered;
  if ((state.shownLinks || []).length && clientIntentFlag(state, 'offerReject')) {
    if (
      offeredFlexPending?.kind
      && (clientIntentFlag(state, 'flexReject') || clientIntentFlag(state, 'negative'))
    ) {
      state.extras.lastOfferRejected = false;
      state.extras.awaitingOfferFeedback = false;
      state.extras.offerFeedbackDone = false;
    } else {
      state.extras.lastOfferRejected = true;
      if (
        clientIntentFlag(state, 'offerRejectReason')
        || paramsChanged
        || state.extras?.awaitingOfferFeedback
      ) {
        state.extras.offerFeedbackDone = true;
        state.extras.awaitingOfferFeedback = false;
      } else {
        state.extras.awaitingOfferFeedback = true;
        state.extras.offerFeedbackDone = false;
      }
    }
  } else if (state.extras?.awaitingOfferFeedback && !state.extras?.offerFeedbackDone) {
    if (
      clientIntentFlag(state, 'offerRejectReason')
      || paramsChanged
      || String(text || '').trim().length >= 2
    ) {
      state.extras.offerFeedbackDone = true;
      state.extras.awaitingOfferFeedback = false;
    }
  }

  const offeredFlex = state.extras?.emptySearchOffered;
  let offeredFlexRefused = false;
  if (offeredFlex?.kind) {
    if (paramsChanged) {
      state.extras.emptySearchOffered = null;
      state.extras.emptySearchOfferedLinks = [];
    } else if (clientIntentFlag(state, 'flexReject') || clientIntentFlag(state, 'negative')) {
      const refused = Array.isArray(state.extras.emptySearchRefused)
        ? state.extras.emptySearchRefused
        : [];
      if (!refused.includes(offeredFlex.kind)) refused.push(offeredFlex.kind);
      state.extras.emptySearchRefused = refused;
      state.extras.emptySearchOffered = null;
      state.extras.lastSearchNotFound = true;
      state.extras.flexApplied = false;
      state.extras.searchedAfterFlex = false;
      state.extras.awaitingOfferFeedback = false;
      state.extras.lastOfferRejected = false;
      offeredFlexRefused = true;
      const offeredLinks = new Set(
        (Array.isArray(state.extras.emptySearchOfferedLinks) ? state.extras.emptySearchOfferedLinks : [])
          .map((link) => normalizeCatalogLink(link))
          .filter(Boolean),
      );
      if (offeredLinks.size) {
        state.shownLinks = (state.shownLinks || []).filter(
          (link) => !offeredLinks.has(normalizeCatalogLink(link)),
        );
      }
      state.extras.emptySearchOfferedLinks = [];
      if (state.extras.lastSearchArgs) {
        refreshEmptySearchProbe(state, loadOfferApartments(portalId), {
          searchArgs: state.extras.lastSearchArgs,
          dateMissKind: state.extras.lastSearchDateMiss,
          dropArea: Boolean(offeredFlex.dropArea),
        });
      }
    } else if (clientIntentFlag(state, 'flexAccept') || clientIntentFlag(state, 'affirmative')) {
      state.extras.emptySearchProbe = offeredFlex;
      applyEmptySearchProbe(state);
      state.extras.emptySearchOffered = null;
      state.extras.emptySearchOfferedLinks = [];
      state.extras.flexApplied = true;
    }
  }

  // After a miss: any param change from the client counts as the required flex.
  if (
    !offeredFlexRefused
    && state.extras?.lastSearchNotFound
    && !state.extras?.flexApplied
    && !emptySearchHandoffDue(state)
  ) {
    const probe = state.extras.emptySearchProbe;
    if (
      probe?.kind
      && (clientIntentFlag(state, 'negative') || clientIntentFlag(state, 'flexReject'))
      && !paramsChanged
    ) {
      const refused = Array.isArray(state.extras.emptySearchRefused)
        ? state.extras.emptySearchRefused
        : [];
      if (!refused.includes(probe.kind)) refused.push(probe.kind);
      state.extras.emptySearchRefused = refused;
      if (state.extras.lastSearchArgs) {
        refreshEmptySearchProbe(state, loadOfferApartments(portalId), {
          searchArgs: state.extras.lastSearchArgs,
          dateMissKind: state.extras.lastSearchDateMiss,
          dropArea: Boolean(probe.dropArea),
        });
      }
    } else {
      const flexed =
        paramsChanged
        || clientIntentFlag(state, 'flexAccept')
        || clientIntentFlag(state, 'affirmative');
      if (flexed) {
        if (probe?.kind && !paramsChanged) applyEmptySearchProbe(state);
        state.extras.flexApplied = true;
        state.extras.searchedAfterFlex = false;
      }
    }
  }

  if (
    state.extras?.oobSharingAsked
    && !state.extras?.oobSharingAccepted
    && !state.extras?.oobSharingDeclined
  ) {
    if (clientIntentFlag(state, 'sharingAccept') || clientIntentFlag(state, 'affirmative')) {
      state.extras.oobSharingAccepted = true;
      state.apartmentType = 'room';
      state.types = [10, 11];
      const activated = route('sharing');
      if (activated?.ok !== false) {
        state.category = 'sharing';
      }
      state.extras.lastSearchNotFound = true;
      state.extras.flexApplied = true;
      state.extras.searchedAfterFlex = false;
    } else if (clientIntentFlag(state, 'negative') || clientIntentFlag(state, 'offerReject')) {
      state.extras.oobSharingDeclined = true;
    }
  }
}

/**
 * Store the LLM-recognized client move-in when it is today or later. Routing runs in the following hydrate.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} moveInDate
 * @param {string|null|undefined} [moveInWindowEnd]
 * @returns {void}
 */
export function applyClientMoveInDate(state, moveInDate, moveInWindowEnd = undefined) {
  const normalized = upcomingClientMoveInDate(moveInDate);
  if (!state || !normalized) return;
  const previous = state.savedMoveInDate || state.routingMoveInDate || null;
  state.routingMoveInDate = normalized;
  state.savedMoveInDate = normalized;
  state.extras = state.extras || {};
  const days = daysToCheckinFromMoveInDate(normalized);
  state.extras.days_to_checkin = days;
  state.planningToMove = planningFromDays(days);
  if (moveInWindowEnd !== undefined) {
    const windowEnd = upcomingClientMoveInDate(moveInWindowEnd);
    if (windowEnd) state.extras.moveInWindowEnd = windowEnd;
    else delete state.extras.moveInWindowEnd;
  } else if (previous && previous !== normalized) {
    delete state.extras.moveInWindowEnd;
  }
}

/**
 * Restore short-term accept after restart from already saved notice and stay flags.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {void}
 */
function applyShortTermAcceptFromTranscript(state) {
  if (!state?.extras?.shortTermNoticeSent) return;
  if (!state.extras?.shortTermAccepted && !(Number(state.period) >= 1)) return;
  if (!(Number(state.period) >= 1)) state.period = 1;
  state.extras.shortTermAccepted = true;
  if (state.activeScenario === 'short_term' || state.category === 'short_term') {
    if (state.apartmentType === 'room' && !state.extras?.housingBoth) {
      state.activeScenario = 'sharing';
      state.category = 'sharing';
    } else {
      state.activeScenario = null;
      if (state.category === 'short_term') state.category = null;
    }
  }
}

/**
 * Keep postponed notice flags already restored from turn meta.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {void}
 */
function applyPostponedFromTranscript(state) {
  if (!state?.extras?.postponedNoticeSent) return;
  if (state.extras.postponedEarlierOk) {
    state.extras.postponedKeepFar = false;
    const stillFar = isPostponedMoveIn(
      state.routingMoveInDate || state.savedMoveInDate,
      state.extras?.postponedFromDate || computePostponedFromDate(),
    );
    if (stillFar) clearPostponedFarMoveIn(state);
  }
}

/**
 * After the client agrees to an earlier move-in, drop the far saved date.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {void}
 */
function clearPostponedFarMoveIn(state) {
  if (!state) return;
  state.routingMoveInDate = null;
  state.savedMoveInDate = null;
  state.planningToMove = null;
  state.extras = state.extras || {};
  state.extras.days_to_checkin = null;
  delete state.extras.moveInWindowEnd;
}

/**
 * Greeting copy without the trailing qualify question (when slots are already known).
 *
 * @param {string} greeting
 * @returns {string}
 */
export function greetingIntroOnly(greeting) {
  const t = String(greeting || '').trim();
  if (!t) return '';
  if (!/[?？]/.test(t)) return t;
  const markers = [
    'Когда вы',
    'Когда планируете',
    'When would',
    'When do',
    'When are',
    'What type',
    'How long',
    'Какой у вас',
    '請問',
    '你想',
    '你計劃',
  ];
  let cut = -1;
  const lower = t.toLowerCase();
  for (const marker of markers) {
    const i = lower.indexOf(marker.toLowerCase());
    if (i > 0 && (cut < 0 || i < cut)) cut = i;
  }
  if (cut > 0) return t.slice(0, cut).trim();
  return t.replace(/\s+\S[\s\S]*\?\s*$/u, '').trim() || t.replace(/\?\s*$/u, '').trim();
}

const GREETING_OPENER_RE =
  /^(?:hello|hi|hey|greetings|привет|здравствуй(?:те)?|добр(?:ый|ое|ого)\s+(?:день|дня|вечер|утро)|good\s+(?:morning|afternoon|evening)|你好|您好)(?:\s+there)?(?:\s*[!！.,…😊👋🙂]+)*\s*/iu;

const GREETING_THANKS_RE =
  /^(?:thank(?:s| you) for (?:contacting|reaching out(?: to)?)|спасибо,?\s+что обратились(?:\s+в)?|多謝聯絡)[^\n.!?？]*[.!?？😊]*\s*/iu;

const GREETING_WELCOME_RE =
  /^(?:welcome to|добро пожаловать(?:\s+в)?|歡迎(?:來到)?)[^\n.!?？]*[.!?？😊]*\s*/iu;

const GREETING_SELF_INTRO_RE =
  /^(?:i(?:['’]m| am) (?:your |the )?(?:colife\b[\w\s-]*)?(?:assistant|manager)|this is (?:the )?colife\b[\w\s-]*(?:manager|assistant)|это менеджер colife\b[^\n.!?]*|я (?:ваш(?:а)? )?(?:ассистент|менеджер)(?:\s+colife\b[^\n.!?]*)?|我係[^\n。！？]*助手)[^\n.!?？。！]*[.!?？。！😊]*\s*/iu;

/**
 * Drop a leading greeting or self-intro when the official greeting intro is already prepended.
 *
 * @param {string} text
 * @returns {string}
 */
export function stripLeadingGreetingOpener(text) {
  let t = String(text || '').trim();
  if (!t) return t;
  let prev = '';
  while (t && t !== prev) {
    prev = t;
    t = t.replace(GREETING_OPENER_RE, '').trim();
    t = t.replace(GREETING_THANKS_RE, '').trim();
    t = t.replace(GREETING_WELCOME_RE, '').trim();
    t = t.replace(GREETING_SELF_INTRO_RE, '').trim();
  }
  if (!t) return '';
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * Prepend greeting intro to the first client reply when not yet introduced.
 *
 * @param {string} intro
 * @param {string} body
 * @returns {string}
 */
export function mergeOpeningGreeting(intro, body) {
  const head = String(intro || '').trim();
  let text = String(body || '').trim();
  if (!head) return text;
  if (!text) return head;
  if (text.startsWith(head)) return text;
  const headStem = head.slice(0, Math.min(20, head.length));
  if (headStem && text.startsWith(headStem)) return text;
  text = stripLeadingGreetingOpener(text);
  if (!text) return head;
  if (text.startsWith(head)) return text;
  if (headStem && text.startsWith(headStem)) return text;
  return `${head}\n\n${text}`;
}

/**
 * First-turn opener that should get skill:client_notices#greeting.
 * Early short_term/postponed paths prepend intro themselves.
 *
 * @param {object} state
 * @param {string} text
 * @returns {boolean}
 */
export function needsOpeningGreeting(state, text) {
  if (state?.introduced) return false;
  if (state?.extras?.tenantIssue) return false;
  if (state?.activeScenario === 'short_term' || state?.activeScenario === 'postponed') {
    return false;
  }
  if (clientIntentFlag(state, 'greetingOnly')) return true;
  return Boolean(String(text || '').trim());
}

/**
 * Move-in or stay length already known — greeting should not re-ask.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {boolean}
 */
export function openingGreetingHasKnownSlots(state) {
  if (!state) return false;
  if (state.routingMoveInDate || state.savedMoveInDate) return true;
  if (state.extras?.days_to_checkin != null) return true;
  if (Number(state.period) > 0 || state.period === 0.5) return true;
  if (Number(state.budget) > 0) return true;
  if (state.unitNumber) return true;
  return false;
}

/**
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeRobotTemplate(text) {
  const t = String(text || '');
  return (
    /отправлено роботом|sent by a robot/i.test(t) ||
    /we have received your apartment request/i.test(t) ||
    /заявк[аи].*актуальн/i.test(t) ||
    /подтвердите актуальность/i.test(t) ||
    /please confirm us if we should keep your request/i.test(t) ||
    /Colife\s+[\w-]+(?:\s+[\w-]+)?\s+manager[\s\S]{0,200}(unit|request|заявк)/i.test(t)
  );
}

/**
 * @param {string} text
 * @returns {string|null}
 */
export function extractUnitNumber(text) {
  const t = String(text || '');
  const prefixed = t.match(/\b(?:unit|юнит)\s*[#:]?\s*(\d+(?:[./-]\d+[a-zA-Z]?)*)\b/i);
  if (prefixed) return prefixed[1];
  const bare = t.match(/\b(\d{2,4}\.\d)\b/);
  if (bare) {
    const after = t.slice((bare.index || 0) + bare[1].length);
    if (!/^\s*(?:months?|мес(?:яц|яца|яцев)?|days?|дн(?:я|ей)?|weeks?|недел)/i.test(after)) {
      return bare[1];
    }
  }
  const fromUrl = extractApartmentIdsFromUrl(t);
  if (fromUrl.length) return String(fromUrl[0]);
  return null;
}

/**
 * Unit or catalog uid the client actually named in this dialog.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {string|null}
 */
export function namedUnitFromDialog(state) {
  const lines = Array.isArray(state?.transcript) ? state.transcript : [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = String(lines[i] || '');
    if (!line.startsWith('User: ')) continue;
    const unit = extractUnitNumber(line.slice(6));
    if (unit) return unit;
  }
  return null;
}

/**
 * Client text already names a unit or a catalog listing.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function textHasListingHint(text) {
  const t = String(text || '');
  return Boolean(extractUnitNumber(t) || /colife\.(?:hk|ae)|\/tproduct\//i.test(t));
}

/**
 * Free client text after stripping robot-template boilerplate.
 *
 * @param {string} text
 * @returns {string}
 */
export function freeClientText(text) {
  return String(text || '')
    .replace(/\[B\]Отправлено роботом\[\/B\]/gi, '')
    .replace(/Отправлено роботом/gi, '')
    .replace(/Sent by a robot/gi, '')
    .replace(/\|?\s*\[(?:Yes|No(?:,\s*thanks)?|Да|Нет)\]\s*/gi, ' ')
    .replace(/Hello,[\s\S]*?continue processing it\.?/gi, ' ')
    .replace(/Здравствуйте![\s\S]*?статус\.?/gi, ' ')
    .replace(
      /(?:Hello,\s*)?(?:I am\s+)?Colife\s+[\w-]+(?:\s+[\w-]+)?\s+manager[\s\S]{0,500}?(?:keep your request|request|заявк)[\s\S]{0,80}?(?:\bunit\b\s*)?[\d./-]+[a-zA-Z]?\s*\.?/gi,
      ' ',
    )
    .replace(/please confirm us if we should keep your request[^.!?\n]*[.!?]?/gi, ' ')
    .replace(/we have received your apartment request[^.!?\n]*[.!?]?/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Robot template only (no separate free client reply in the same message).
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isRobotOnlyMessage(text) {
  if (!looksLikeRobotTemplate(text)) return false;
  const rest = freeClientText(text);
  if (!rest) return true;
  if (/^(yes|no|no[, ]?thanks|да|нет)$/i.test(rest)) return false;
  const unit = extractUnitNumber(rest);
  if (unit) {
    const withoutUnit = rest
      .replace(new RegExp(String(unit).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), ' ')
      .replace(/\b(?:unit|юнит)\s*[#:]?\s*/gi, ' ')
      .replace(/hello,?\s*i am\.?/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!withoutUnit || withoutUnit.length < 8) return true;
  }
  return rest.length < 8;
}

/**
 * Text used for reply-language detection (ignore robot RU wrappers).
 *
 * @param {string} text
 * @returns {string|null} null → keep previous language
 */
export function languageSourceText(text) {
  const source = looksLikeRobotTemplate(text) ? freeClientText(text) : String(text || '');
  if (!source) return null;
  if (isLanguageNeutralUtterance(source)) return null;
  return source;
}

/**
 * Detect model chain-of-thought leaked as client text.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeReasoningLeak(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  // Hard markers — any length.
  if (/^\[?\s*end of turn\s*\]?$/i.test(t)) return true;
  if (/dialog state json|tool_call|function call|unified decision cycle/i.test(t)) return true;
  if (/exact next step\s*:/i.test(t)) return true;
  if (looksLikeTechnicalClientText(t)) return true;
  // Soft heuristics only on long dumps (avoid eating short client replies).
  if (t.length < 120) return false;
  return (
    /according to the|following the `|robot_message`|step\s*[123]\s*:/i.test(t) ||
    /identify (?:boundaries|template)|extract unit number|verify unit|handle free text/i.test(t) ||
    /as per the (?:skill|protocol|algorithm)/i.test(t) ||
    /^the input is (?:a |recognized as )/i.test(t) ||
    /original (?:late )?move-in date\s*:/i.test(t) ||
    /^summary\s*:\s*-\s*original/i.test(t)
  );
}

/**
 * Internal keys, tool names and other non-client text must never be sent.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeTechnicalClientText(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  return (
    /skill:[a-z0-9_:-]+/i.test(t)
    || /(?:^|[^\p{L}\p{N}_])notices#[a-z0-9_]+/iu.test(t)
    || /\b(?:make_answer|qualify_lead|search_apartments|leave_chat|activate_scenario|set_wikibot_in_chat_status|set_move_in_date|classify_budget_target|get_apartment_by_unit_number|redirect_to_operator)\b/i.test(t)
    || /\b(?:agentInstruction|tool_call|function_call)\b/i.test(t)
    || /\bUF_CRM_[A-Z0-9_]+\b/.test(t)
    || /\bterminal\s*[AB]\b/i.test(t)
    || /previous response was blocked|occupancy logic requirement/i.test(t)
  );
}

/**
 * Notice key the model copied into make_answer, if the whole reply is that key.
 *
 * @param {string} text
 * @returns {string|null}
 */
export function clientNoticeKeyFromText(text) {
  const m = String(text || '').trim().match(/^(?:skill:client_notices#|notices#)([a-z0-9_]+)$/i);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Strip trailing punctuation commonly glued to URLs by the model.
 *
 * @param {string} url
 * @returns {string}
 */
function cleanHttpUrl(url) {
  return String(url || '').replace(/[.,;:!?）】\]]+$/g, '');
}

/**
 * Collapse nested/broken [url]…[/url] into one clean BBCode tag per href.
 *
 * @param {string} text
 * @returns {string}
 */
function normalizeUrlBbcode(text) {
  /** @type {string[]} */
  const kept = [];
  /**
   * @param {string} href
   * @param {string} [label]
   * @returns {string}
   */
  const keep = (href, label) => {
    const clean = cleanHttpUrl(href);
    let lab = String(label || '')
      .replace(/\[\/?url[^\]]*\]/gi, '')
      .trim();
    if (!lab || /^https?:\/\//i.test(lab)) lab = clean;
    const token = `\u0000BBURL${kept.length}\u0000`;
    kept.push(`[url=${clean}]${lab}[/url]`);
    return token;
  };

  let out = String(text || '');
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, href) => keep(href, label));
  out = out.replace(/\[url=(https?:\/\/[^\s\]]+)\]([\s\S]*?)\[\/url\]/gi, (full, href, label) => {
    if (/\[url=/i.test(label) || /\[\/url/i.test(label)) return full;
    return keep(href, label);
  });

  // Broken / nested leftovers: strip chrome, keep bare URLs, dedupe adjacent repeats.
  out = out.replace(/\[url=[^\]]*\]/gi, ' ');
  out = out.replace(/\[\/url\]/gi, ' ');
  out = out.replace(/\[\/?url[^\]]*\]/gi, ' ');
  out = out.replace(/(?:(?:https?:\/\/[^\s\]<>"']+)[^\S\n]*)+/g, (run) => {
    const urls = [...run.matchAll(/https?:\/\/[^\s\]<>"']+/g)].map((m) => cleanHttpUrl(m[0]));
    /** @type {string[]} */
    const unique = [];
    for (const u of urls) {
      if (u && !unique.includes(u)) unique.push(u);
    }
    return `${unique.map((u) => keep(u, u)).join(' ')} `;
  });

  out = out.replace(/[^\S\n]{2,}/g, ' ');
  kept.forEach((bb, i) => {
    out = out.split(`\u0000BBURL${i}\u0000`).join(bb);
  });
  return out;
}

/**
 * Strip model meta markers and normalize client-facing Bitrix message text.
 *
 * @param {string} text
 * @returns {string}
 */
export function sanitizeClientText(text) {
  let out = String(text || '')
    .replace(/\[?\s*End of Turn\s*\]?/gi, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/<br\s*\/?>/gi, '\n');

  out = out.replace(/[^\S\n]+/g, ' ');
  out = out.replace(/ *\n */g, '\n');
  out = normalizeUrlBbcode(out);
  out = out.replace(/([^\n])\s+(\d{1,2})\.\s+(?=\[url=|[A-Za-zА-Яа-яЁё«"0-9])/g, '$1\n$2. ');
  if (/\n\d+\.\s/.test(out)) {
    out = out.replace(
      /([.!?])\s+(?=(?:Рассматриваете|Хотите|Могу|Может|Would you|Do you|Are you|Shall I|Should I|Could you))/i,
      '$1\n\n',
    );
  }
  out = out.replace(/\n{3,}/g, '\n\n');
  return out.trim();
}

/**
 * Keep at most `maxQuestions` client-facing asks (qualify may pack remaining slots).
 * Drops numbered items from 3+; cuts after the Nth ? / ؟.
 *
 * @param {string} text
 * @param {number} [maxQuestions=2]
 * @returns {string}
 */
export function clampToMaxQuestions(text, maxQuestions = 2) {
  let t = String(text || '').trim();
  if (!t) return t;
  const max = Math.max(1, Math.min(3, Number(maxQuestions) || 2));

  const numbered = [...t.matchAll(/(?:^|\n)\s*(\d+)[\).:]\s*([^\n]+)/g)]
    .filter((row) => /[?？]/.test(String(row[2] || '')));
  const overflow = numbered.some((row) => Number(row[1]) > max);
  if (overflow || (max === 1 && numbered.some((row) => Number(row[1]) >= 2))) {
    const items = numbered
      .filter((row) => {
        const n = Number(row[1]);
        return n >= 1 && n <= max;
      })
      .map((row) => String(row[2] || '').trim())
      .filter(Boolean);
    if (items.length) {
      const headIdx = t.search(/(?:^|\n)\s*1[\).:]/m);
      const preamble = (headIdx >= 0 ? t.slice(0, headIdx) : '')
        .replace(/\s*(?:could you|please|tell me|let me know|подскажите|уточните)[:\s]*$/i, '')
        .trim();
      const body = items.map((line, i) => `${i + 1}. ${line}`).join('\n');
      t = preamble ? `${preamble}\n\n${body}` : body;
    }
  }

  const marks = [...t.matchAll(/[?？]/g)];
  if (marks.length > max && !/\/tproduct\//i.test(t)) {
    const cutAt = marks[max - 1].index + 1;
    const cut = t.slice(0, cutAt).trim();
    const rest = t.slice(cutAt);
    const orphanLink = rest.match(/https?:\/\/\S+/i);
    t = orphanLink && !/https?:\/\//i.test(cut) ? `${cut} ${orphanLink[0]}`.trim() : cut;
  }
  return t;
}

/**
 * @param {string} text
 * @returns {string}
 */
export function clampToOneQuestion(text) {
  return clampToMaxQuestions(text, 1);
}

/**
 * Format outbound text; drop reasoning leaks. Localize catalog type prefixes for RU.
 *
 * @param {string} text
 * @param {string|null|undefined} [lang]
 * @returns {string}
 */
export function prepareClientAnswer(text, lang = null) {
  let out = sanitizeClientText(text);
  if (!out || looksLikeReasoningLeak(out) || looksLikeTechnicalClientText(out)) return '';
  out = localizeReplyTypeLabels(out, lang);
  return clampToMaxQuestions(out, 2);
}
