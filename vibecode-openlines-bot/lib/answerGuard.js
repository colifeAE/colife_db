import { isCatalogUnitConfirmed, namedUnitFromDialog } from './scenarios.js';
import { loadOfferApartments } from './catalog.js';
import {
  convertPriceVariants,
  emptySearchHandoffDue,
  extractApartmentIdsFromUrl,
  extractHttpUrls,
  mergeSearchExcludeIds,
  normalizeCatalogLink,
  upcomingClientMoveInDate,
} from './searchApartment.js';
import { apartmentTypeFromRooms, isSharingSearchIntent, roomsFromCatalogType } from './types.js';
import { clientIntentFlag, clientLanguageSwitch, shownTypePriceAskAmount } from './clientIntent.js';
import olBotConfig from '../config/ol-bot.js';
import {
  classifiedAskedKnownFields,
  classifiedAskedQualifyFields,
  classifiedBotReplyActs,
  classifyBotReplyForText,
  prepareAskedQualifyGuard,
  prepareLastAskedQualifyFields,
} from './askedQualifyFields.js';

/** Apartment type downgrade order for out_of_budget (rooms codes). */
export const OOB_TYPE_LADDER = [3, 2, 1, 0];

/**
 * Next lower apartment type for out_of_budget ladder (3→2→1→studio).
 *
 * @param {number[]|null|undefined} types
 * @returns {number|null}
 */
export function nextOobTypeDown(types) {
  const apt = (Array.isArray(types) ? types : [])
    .map(Number)
    .filter((n) => OOB_TYPE_LADDER.includes(n));
  if (!apt.length) {
    const cur = Array.isArray(types) && types.length ? Number(types[0]) : null;
    if (cur === 10 || cur === 11) return null;
    return 3;
  }
  const cur = Math.max(...apt);
  const idx = OOB_TYPE_LADDER.indexOf(cur);
  if (idx >= OOB_TYPE_LADDER.length - 1) return null;
  return OOB_TYPE_LADDER[idx + 1];
}

/**
 * @param {import('./state.js').DialogState} state
 * @returns {boolean}
 */
export function oobApartmentLadderExhausted(state) {
  const types = (state.types || []).map(Number);
  const apt = types.filter((n) => OOB_TYPE_LADDER.includes(n));
  if (!apt.length) return Boolean(state.extras?.oobStudioOffered);
  return (apt.length === 1 && apt[0] === 0) || Boolean(state.extras?.oobStudioOffered);
}

/**
 * True when an out-of-budget apartment ladder is done and sharing may be asked.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {boolean}
 */
export function oobSharingAskDue(state) {
  const oob = state?.activeScenario === 'out_of_budget' || state?.category === 'out_of_budget';
  if (!oob) return false;
  if (state.extras?.oobSharingAsked || state.extras?.oobSharingAccepted || state.extras?.oobSharingDeclined) {
    return false;
  }
  if (!oobApartmentLadderExhausted(state)) return false;
  if (state.extras?.oobRoomsOffered) return false;
  const roomIntent = (state.types || []).some((t) => Number(t) === 10 || Number(t) === 11)
    || isSharingSearchIntent(state);
  if (roomIntent) return false;
  const budget = Number(state.budget);
  const min = Number(state.extras?.catalogMinPrice);
  return budget > 0 && min > 0;
}

/**
 * Client-facing sharing / coliving question after the apartment ladder.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeOobSharingAsk(state, text) {
  return classifiedBotReplyActs(state, text).oobSharingAsk;
}

/**
 * Safety text that asks about a coliving room after apartments are exhausted.
 *
 * @param {string} lang
 * @returns {string}
 */
export function oobSharingAskSafetyText(lang) {
  if (lang === 'ru') {
    return 'Квартир и студий по этим параметрам нет. Рассмотрите комнату в коливинге?';
  }
  if (lang === 'yue') {
    return '依家呢啲條件冇公寓或者開放式單位。可唔可以考慮共居房間？';
  }
  return 'No apartments or studios fit these filters. Would you consider a room in a coliving apartment?';
}

/**
 * True when out-of-budget apartments are exhausted and the dialog should close.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {boolean}
 */
export function oobCloseDue(state) {
  const oob = state?.activeScenario === 'out_of_budget' || state?.category === 'out_of_budget';
  if (!oob || !state.extras?.lastSearchNotFound) return false;
  if (oobSharingAskDue(state)) return false;
  if (
    Boolean(state.extras?.oobSharingAsked)
    && !state.extras?.oobSharingAccepted
    && !state.extras?.oobSharingDeclined
  ) {
    return false;
  }
  if (state.extras?.oobSharingAccepted) return false;
  return oobApartmentLadderExhausted(state) || emptySearchHandoffDue(state);
}

/**
 * Answering-model leave reason asks to connect a human or stop the bot.
 *
 * @param {string|null|undefined} leaveReason
 * @returns {boolean}
 */
export function leaveReasonAsksHuman(leaveReason) {
  const reason = String(leaveReason || '').trim();
  if (!reason) return false;
  const asksHuman = /\b(human|person|manager|operator|specialist|live agent|real person)\b/i.test(reason)
    || /(человек|менеджер|оператор|специалист)/i.test(reason);
  const refusesAi = /\b(stop using ai|do(?:n't| not) want (?:the )?ai|not (?:a )?bot|dissatisfaction with the ai)\b/i.test(reason)
    || /(не хочу|хватит).{0,20}(бот|ai|ии)/i.test(reason);
  if (/\b(book|booking|viewing|view)\b/i.test(reason) && !asksHuman && !refusesAi) {
    return false;
  }
  return asksHuman || refusesAi;
}

/**
 * Offer-feedback question after a shown pack is not a qualify reask.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {boolean}
 */
function offerFeedbackAskDue(state) {
  return (state.shownLinks || []).length > 0
    && (
      clientIntentFlag(state, 'offerReject')
      || Boolean(state.extras?.awaitingOfferFeedback)
    )
    && !state.extras?.offerFeedbackDone;
}

/**
 * Block early leave while out_of_budget ladder is incomplete.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string|null|undefined} [leaveReason]
 * @returns {null|{ ok: false, blocked: true, error: string, agentInstruction: string }}
 */
export function oobLeaveGate(state, leaveReason = null) {
  const oob = state.activeScenario === 'out_of_budget' || state.category === 'out_of_budget';
  if (!oob) return null;
  if (
    clientIntentFlag(state, 'wantsOperator')
    || clientIntentFlag(state, 'wantsEnd')
    || leaveReasonAsksHuman(leaveReason)
  ) return null;
  if (!state.extras?.oobMinQuoted) {
    return {
      ok: false,
      blocked: true,
      error: 'oob_min_required',
      agentInstruction:
        'Out of budget: call get_min_price, then search_apartments and offer the closest catalog options. Do not leave_chat yet.',
    };
  }
  if (!state.extras?.oobBudgetFlexSearched) {
    return {
      ok: false,
      blocked: true,
      error: 'oob_budget_flex_required',
      agentInstruction:
        'Out of budget: search_apartments and offer the closest catalog options with links. Do not leave_chat or say there are no options yet.',
    };
  }
  if (!state.extras?.oobAreaDropped) {
    return {
      ok: false,
      blocked: true,
      error: 'oob_area_required',
      agentInstruction:
        'Out of budget: search other districts without asking the client about area. Do not leave_chat yet.',
    };
  }
  if (Number(state.period) > 0 && !state.extras?.oobStayConsidered) {
    return {
      ok: false,
      blocked: true,
      error: 'oob_stay_required',
      agentInstruction:
        'Out of budget: search an alternative stay length for the same type/budget/date, then offer options if found. Do not leave_chat yet.',
    };
  }
  const roomIntent = (state.types || []).some((t) => Number(t) === 10 || Number(t) === 11)
    || isSharingSearchIntent(state);
  if (!roomIntent && !oobApartmentLadderExhausted(state)) {
    const next = nextOobTypeDown(state.types);
    const label = next == null ? 'studio' : apartmentTypeFromRooms(next) || String(next);
    return {
      ok: false,
      blocked: true,
      error: 'oob_ladder',
      agentInstruction:
        `Out of budget ladder incomplete. Offer the next lower type (${label}) after budget/date flex refusals, then search_apartments. Do not leave_chat or say you are transferring until studio (or room) step is done or the client asks for a human.`,
    };
  }
  if (oobSharingAskDue(state)) {
    return {
      ok: false,
      blocked: true,
      error: 'oob_sharing_required',
      agentInstruction:
        'Apartment types are exhausted and budget is below the general catalog minimum. Say apartments/studios do not fit, then ask ONE question about a coliving room. Do not leave_chat yet.',
    };
  }
  if (
    Boolean(state.extras?.oobSharingAsked)
    && !state.extras?.oobSharingAccepted
    && !state.extras?.oobSharingDeclined
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'oob_sharing_wait',
      agentInstruction:
        'Wait for the client answer about a coliving room. Do not leave_chat yet.',
    };
  }
  return null;
}

/**
 * Sharing may leave only after residents known, client asked for a human,
 * or scripted sharing-specialist handoff reason.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string|null|undefined} [leaveReason]
 * @returns {null|{ ok: false, blocked: true, error: string, agentInstruction: string }}
 */
export function sharingLeaveGate(state, leaveReason = null) {
  if (!state?.extras?.sharingMultiResidentHandoff) return null;
  if (
    clientIntentFlag(state, 'wantsOperator')
    || clientIntentFlag(state, 'wantsBooking')
    || clientIntentFlag(state, 'wantsEnd')
    || leaveReasonAsksHuman(leaveReason)
  ) return null;
  return {
    ok: false,
    blocked: true,
    error: 'occupancy_choice_required',
    agentInstruction:
      'Show the catalog options and ask which one the client wants. Say that a manager will confirm whether the chosen options are available for this number of people. Do not leave_chat until the client asks for a viewing, booking, or a human.',
  };
}

/**
 * Block leave/show when catalog unit does not fit move-in window.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {null|{ ok: false, blocked: true, error: string, agentInstruction: string }}
 */
export function unitFitLeaveGate(state) {
  if (!isCatalogUnitConfirmed(state)) return null;
  const quote = state.extras?.unitQuote;
  const hasMoveIn = Boolean(state.routingMoveInDate || state.savedMoveInDate);
  if (!quote) {
    if (!hasMoveIn) return null;
    return {
      ok: false,
      blocked: true,
      error: 'unit_fit_unknown',
      agentInstruction:
        `Unit ${state.unitNumber} is in focus but unitQuote is missing. Call get_apartment / rebuild quote, tell fit vs move-in, then continue. Do not leave_chat for a viewing yet.`,
    };
  }
  if (quote.fitsMoveIn !== false) return null;
  if (
    clientIntentFlag(state, 'wantsOperator')
    || clientIntentFlag(state, 'wantsBooking')
    || clientIntentFlag(state, 'wantsEnd')
    || clientIntentFlag(state, 'moreOptions')
    || clientIntentFlag(state, 'offerReject')
  ) {
    return null;
  }
  return {
    ok: false,
    blocked: true,
    error: 'unit_fit_block',
    agentInstruction:
      `Unit ${state.unitNumber} does not fit the client move-in (availableFrom ${quote.availableFrom || '?'}`
      + `${quote.maxMoveIn ? `, max ${quote.maxMoveIn}` : ''}). Tell them it does not fit; offer to change the date inside the window or search other units. Do not leave_chat for a viewing yet.`,
  };
}

/**
 * False “fits move-in” claim in a sentence that is not negated in that same sentence.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function hasFalseFitClaim(state, text) {
  return classifiedBotReplyActs(state, text).falseFit;
}

/**
 * False “stay/period fits” claim when periodSupported=false.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function hasFalsePeriodClaim(state, text) {
  return classifiedBotReplyActs(state, text).falsePeriod;
}

/**
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeGoodbye(state, text) {
  return classifiedBotReplyActs(state, text).goodbye;
}

/**
 * After a non_target client reply the bot must leave even if the model skipped leave_chat.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string[]|null|undefined} sentAnswers
 * @returns {boolean}
 */
export function nonTargetTurnShouldLeave(state, sentAnswers) {
  const nt = state?.activeScenario === 'non_target' || state?.category === 'non_target';
  return Boolean(nt && Array.isArray(sentAnswers) && sentAnswers.some((a) => String(a || '').trim()));
}

/**
 * Non-target leave requires a goodbye already sent this turn or just before.
 *
 * @param {import('./state.js').DialogState} state
 * @param {{ pendingAnswers?: string[] }|null|undefined} runtime
 * @param {string} [candidateText]
 * @returns {Promise<null|{ ok: false, blocked: true, error: string, agentInstruction: string }>}
 */
export async function nonTargetGoodbyeGate(state, runtime = null, candidateText = '') {
  const nt = state.activeScenario === 'non_target' || state.category === 'non_target';
  if (!nt) return null;
  const pending = [candidateText, ...(runtime?.pendingAnswers || [])].map((item) => String(item || '').trim()).filter(Boolean);
  for (const item of pending) {
    await classifyBotReplyForText(state, item);
    if (looksLikeGoodbye(state, item)) return null;
  }
  const lines = Array.isArray(state.transcript) ? state.transcript : [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = String(lines[i] || '');
    if (line.startsWith('Bot: ')) {
      await classifyBotReplyForText(state, line.slice(5));
      if (looksLikeGoodbye(state, line.slice(5))) return null;
    }
    if (line.startsWith('User: ')) break;
  }
  const lang = state.language === 'ru'
    ? 'Russian'
    : state.language === 'yue'
      ? 'Cantonese'
      : 'English';
  return {
    ok: false,
    blocked: true,
    error: 'non_target_goodbye_required',
    agentInstruction:
      `non_target: call make_answer with a polite goodbye in ${lang} first (e.g. «Спасибо за обращение, хорошего дня!» / «Thank you for reaching out — have a great day!» / «多謝聯絡，祝你有美好嘅一日！»), then leave_chat.`,
  };
}

/**
 * Explicit client request to switch reply language.
 *
 * @param {string} text
 * @returns {'en'|'ru'|'yue'|null}
 */
export function explicitLanguageSwitch(state) {
  return clientLanguageSwitch(state);
}

/**
 * Client-facing reply that only asks to wait, with no options/action.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isWaitOnlyReply(state, text) {
  return classifiedBotReplyActs(state, text).waitOnly;
}

/**
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @returns {string|null}
 */
export async function detectKnownFieldReask(state, text) {
  await classifyBotReplyForText(state, text);
  const asked = classifiedAskedKnownFields(state, text);
  const known = {
    period: Number(state.period) > 0,
    budget: Number(state.budget) > 0,
    move_in: Boolean(state.routingMoveInDate || state.savedMoveInDate || state.extras?.days_to_checkin != null),
    type: Boolean(state.apartmentType) || (Array.isArray(state.types) && state.types.length > 0),
    residents: Boolean(state.residents),
    unit: Boolean(state.unitNumber),
    area: Array.isArray(state.area) && state.area.length > 0,
  };
  for (const field of asked) {
    if (known[field]) return field;
  }
  return null;
}

/**
 * Next client_notices key for qualification: never re-ask a field already in state.
 * Priority: move_in → period → type → budget → continue_known (area never asked).
 *
 * @param {import('./state.js').DialogState} state
 * @returns {'ask_move_in'|'ask_period'|'ask_type'|'ask_budget'|'continue_known'}
 */
export function nextMissingQualifyNoticeKey(state) {
  const hasMoveIn = Boolean(
    state.routingMoveInDate || state.savedMoveInDate || state.extras?.days_to_checkin != null,
  );
  if (!hasMoveIn) return 'ask_move_in';
  if (!(Number(state.period) >= 1)) return 'ask_period';
  const hasType = Boolean(state.apartmentType)
    || (Array.isArray(state.types) && state.types.length > 0)
    || isCatalogUnitConfirmed(state);
  if (!hasType) return 'ask_type';
  if (!(Number(state.budget) > 0)) return 'ask_budget';
  return 'continue_known';
}

/**
 * Core qualify slots still missing (move-in / period / budget).
 *
 * @param {import('./state.js').DialogState} state
 * @returns {number}
 */
export function countMissingCoreQualify(state) {
  let n = 0;
  if (!(state.routingMoveInDate || state.savedMoveInDate || state.extras?.days_to_checkin != null)) {
    n += 1;
  }
  if (!(Number(state.period) >= 1)) n += 1;
  if (!(Number(state.budget) > 0)) n += 1;
  return n;
}

/**
 * After the bot already asked, a reply that fills none of the missing qualify slots
 * should get catalog options instead of the same question again.
 *
 * @param {import('./state.js').DialogState} state
 * @param {number} userTurns
 * @param {{ budget?: boolean|number, period?: boolean|number, move_in?: boolean|string, type?: boolean|string, area?: string[], budgetValue?: number, periodValue?: number, moveInValue?: string, typeValue?: string, guests?: number }|null|undefined} slotsBefore
 * @param {{ budget?: boolean|number, period?: boolean|number, move_in?: boolean|string, type?: boolean|string, area?: string[], budgetValue?: number, periodValue?: number, moveInValue?: string, typeValue?: string, guests?: number }|null|undefined} slotsAfter
 * @returns {boolean}
 */
export async function unansweredQualifyFlexDue(state, userTurns, slotsBefore, slotsAfter, lastBotText = '') {
  const previousBotText = String(lastBotText || lastBotNotice(state) || '').trim();
  if (previousBotText) {
    try {
      await classifyBotReplyForText(state, previousBotText);
    } catch (err) {
      console.error('ol-bot unanswered qualify flex classify failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }
  if (Number(userTurns) < 2) return false;
  const scenario = String(state?.activeScenario || state?.category || '');
  if (['non_target', 'short_term', 'postponed', 'ejari', 'corporate_accommodation'].includes(scenario)) {
    return false;
  }
  if (state?.unitNumber || isCatalogUnitConfirmed(state)) return false;
  if (!upcomingClientMoveInDate(state?.routingMoveInDate || state?.savedMoveInDate)) return false;
  if (!(Number(state?.period) > 0)) return false;
  if (countMissingCoreQualify(state) <= 0 && (state?.apartmentType || (state?.types || []).length)) {
    return false;
  }
  if (state?.extras?.qualifyRefused) return false;
  if (lastBotAskedForUnit(state, previousBotText)) return false;
  const botAsked = Boolean(state?.extras?.qualifyAsked)
    || (Array.isArray(state?.transcript) && state.transcript.some((line) => String(line).startsWith('Bot: ')));
  if (!botAsked) return false;
  if (!qualifySlotsChanged(slotsBefore, slotsAfter)) return true;
  if (
    lastAskedMissingQualifyFields(state).length
    && qualifySearchFilterChanged(slotsBefore, slotsAfter)
  ) {
    return true;
  }
  return qualifySearchFilterChanged(slotsBefore, slotsAfter)
    && lastBotShowedCatalogOptions(state, previousBotText);
}

/**
 * Last bot message already showed catalog or flex options.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function lastBotShowedCatalogOptions(state, text) {
  if (/\/tproduct\//i.test(String(text || ''))) return true;
  return classifiedBotReplyActs(state, text).showedCatalog;
}

/**
 * Last bot question asked for a unit name, number, or catalog link.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function lastBotAskedForUnit(state, text) {
  return classifiedAskedKnownFields(state, text).includes('unit');
}

/**
 * Classified empty-search reply matches the catalog-proven probe.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @param {{ kind?: string }|null|undefined} probe
 * @returns {boolean}
 */
function emptySearchAnswerMatchesClassified(state, text, probe) {
  const acts = classifiedBotReplyActs(state, text);
  const body = String(text || '');
  if (!probe?.kind) return !acts.flexAsk;
  if (acts.offersCatalog || acts.showedCatalog) return true;
  if (acts.flexAsk && acts.flexAsk !== probe.kind) return false;
  if (acts.flexAsk === probe.kind) return true;
  if (probe.kind === 'move_in' && probe.moveIn && body.includes(String(probe.moveIn))) return true;
  if (probe.kind === 'period' && Number(probe.period) > 0) {
    return new RegExp(`(?:^|[^\\d])${Number(probe.period)}(?:[^\\d]|$)`).test(body);
  }
  if (probe.kind === 'budget') {
    const amount = Number(probe.budget || probe.minPrice);
    return amount > 0 && body.includes(String(amount));
  }
  return acts.roomPush || /\/tproduct\//i.test(body);
}

/**
 * Area or already saved budget changed while the other qualify slots stayed the same.
 *
 * @param {{ area?: string[], budgetValue?: number, moveInValue?: string, periodValue?: number, typeValue?: string, guests?: number }|null|undefined} slotsBefore
 * @param {{ area?: string[], budgetValue?: number, moveInValue?: string, periodValue?: number, typeValue?: string, guests?: number }|null|undefined} slotsAfter
 * @returns {boolean}
 */
function qualifySearchFilterChanged(slotsBefore, slotsAfter) {
  const before = slotsBefore || {};
  const after = slotsAfter || {};
  const sameCore = ['moveInValue', 'periodValue', 'typeValue', 'guests'].every(
    (key) => qualifySlotFingerprint(before[key]) === qualifySlotFingerprint(after[key]),
  );
  if (!sameCore) return false;
  const areaChanged = qualifySlotFingerprint(before.area) !== qualifySlotFingerprint(after.area);
  const budgetRefined = Number(before.budgetValue) > 0
    && qualifySlotFingerprint(before.budgetValue) !== qualifySlotFingerprint(after.budgetValue);
  return areaChanged || budgetRefined;
}

/**
 * Stable fingerprint for a qualify snapshot field.
 *
 * @param {unknown} value
 * @returns {string}
 */
function qualifySlotFingerprint(value) {
  if (Array.isArray(value)) return value.map(String).filter(Boolean).join('|');
  if (value === true) return '1';
  if (value === false || value == null || value === '' || value === 0) return '';
  return String(value);
}

/**
 * True when the latest client turn filled or changed a qualify slot.
 *
 * @param {{ budget?: boolean|number, period?: boolean|number, move_in?: boolean|string, type?: boolean|string, area?: string[], budgetValue?: number, periodValue?: number, moveInValue?: string, typeValue?: string, guests?: number }|null|undefined} slotsBefore
 * @param {{ budget?: boolean|number, period?: boolean|number, move_in?: boolean|string, type?: boolean|string, area?: string[], budgetValue?: number, periodValue?: number, moveInValue?: string, typeValue?: string, guests?: number }|null|undefined} slotsAfter
 * @returns {boolean}
 */
export function qualifySlotsChanged(slotsBefore, slotsAfter) {
  const before = slotsBefore || {};
  const after = slotsAfter || {};
  return [
    'move_in',
    'period',
    'budget',
    'type',
    'area',
    'moveInValue',
    'periodValue',
    'budgetValue',
    'typeValue',
    'guests',
  ].some((key) => qualifySlotFingerprint(before[key]) !== qualifySlotFingerprint(after[key]));
}

/**
 * Explicit refusal to name a still-missing qualify field.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeQualifyRefusal(state) {
  return clientIntentFlag(state, 'qualifyRefusal');
}

/**
 * After the bot asked, an explicit refusal must stop re-asks and budget-less flex search.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @returns {boolean}
 */
export function qualifyRefusalDue(state, text) {
  void text;
  if (!looksLikeQualifyRefusal(state)) return false;
  if (lastBotAskedForUnit(state, lastBotNotice(state))) return false;
  if ((state?.shownLinks || []).length) return false;
  const scenario = String(state?.activeScenario || state?.category || '');
  if (['non_target', 'short_term', 'postponed', 'ejari', 'corporate_accommodation'].includes(scenario)) {
    return false;
  }
  if (state?.unitNumber || isCatalogUnitConfirmed(state)) return false;
  const botAsked = Boolean(state?.extras?.qualifyAsked)
    || (Array.isArray(state?.transcript) && state.transcript.some((line) => String(line).startsWith('Bot: ')));
  if (!botAsked) return false;
  const missingType = !(state?.apartmentType || (state?.types || []).length);
  return countMissingCoreQualify(state) > 0 || missingType;
}

/**
 * Client mentions a photo/image the bot cannot see.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeImageMention(state) {
  return clientIntentFlag(state, 'imageMention');
}

/**
 * Non-catalog URLs only (Instagram / site dump) with little free text.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeNonCatalogLinkDump(text) {
  const t = String(text || '').trim();
  const urls = extractHttpUrls(t);
  if (!urls.length) return false;
  const allForeign = urls.every((u) => !/colife\.(?:hk|ae)|\/tproduct\//i.test(u));
  if (!allForeign) return false;
  const rest = t.replace(/https?:\/\/[^\s)\]\[]+/gi, ' ').replace(/\s+/g, ' ').trim();
  return rest.length < 48;
}

/**
 * Reply language mismatches locked dialog language.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @returns {boolean}
 */
export function isLanguageMismatch(state, text) {
  const lang = state.language || 'en';
  const t = String(text || '');
  const cyr = (t.match(/[А-Яа-яЁё]/g) || []).length;
  const lat = (t.match(/[A-Za-z]/g) || []).length;
  const cjk = (t.match(/[\u3400-\u9FFF\uF900-\uFAFF]/g) || []).length;
  if (lang === 'ru') return cyr < 3 && (lat >= 6 || cjk >= 4);
  if (lang === 'yue') {
    if (/[\uAC00-\uD7AF]/.test(t)) return true;
    if (/[为这们吗么还对发后经过说请从与无关开门问见长东车书铜湾]/.test(t)) return true;
    if (/您|什么|怎么|没有|这个|那个|我们|因为|所以|如果|现在|可以吗/.test(t)) return true;
    return cjk < 2 && (lat >= 8 || cyr >= 5);
  }
  if (lang === 'en') return lat < 3 && (cyr >= 5 || cjk >= 4);
  return false;
}

/**
 * Qualify fields the model classified in a bot reply.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @returns {Array<'move_in'|'period'|'type'|'budget'>}
 */
export function qualifyFieldsAskedInText(state, text) {
  return classifiedAskedQualifyFields(state, text);
}

/**
 * @param {string} text
 * @returns {string}
 */
function normalizeClientNotice(text) {
  return String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * @param {import('./state.js').DialogState} state
 * @returns {string}
 */
function lastBotNotice(state) {
  const lines = Array.isArray(state?.transcript) ? state.transcript : [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = String(lines[i] || '');
    if (line.startsWith('Bot: ')) return line.slice(5);
  }
  return '';
}

/**
 * Qualify field is still missing in dialog state.
 *
 * @param {import('./state.js').DialogState} state
 * @param {'move_in'|'period'|'type'|'budget'} field
 * @returns {boolean}
 */
function qualifyFieldMissing(state, field) {
  if (field === 'move_in') {
    return !(state?.routingMoveInDate || state?.savedMoveInDate || state?.extras?.days_to_checkin != null);
  }
  if (field === 'period') return !(Number(state?.period) >= 1);
  if (field === 'type') {
    return !(
      state?.apartmentType
      || (Array.isArray(state?.types) && state.types.length > 0)
      || isCatalogUnitConfirmed(state)
    );
  }
  if (field === 'budget') return !(Number(state?.budget) > 0);
  return false;
}

/**
 * Still-missing qualify fields asked in the previous bot message.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {Array<'move_in'|'period'|'type'|'budget'>}
 */
export function lastAskedMissingQualifyFields(state) {
  return qualifyFieldsAskedInText(state, lastBotNotice(state)).filter((field) => qualifyFieldMissing(state, field));
}

/**
 * Current reply repeats a still-missing qualify question from the previous bot message.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @returns {Array<'move_in'|'period'|'type'|'budget'>}
 */
export function repeatedUnansweredQualifyFields(state, text) {
  const t = String(text || '');
  const acts = classifiedBotReplyActs(state, t);
  if (
    /\/tproduct\//i.test(t)
    || acts.shortTermNotice
    || acts.postponedNotice
    || acts.goodbye
  ) {
    return [];
  }
  const lastAsked = new Set(lastAskedMissingQualifyFields(state));
  if (!lastAsked.size) return [];
  if (qualifyFieldMissing(state, 'move_in')) return [];
  if (
    qualifySlotsChanged(state.extras?.slotsBeforeQualifyFlex, state.extras?.slotsAfterHydrate)
    && !qualifySearchFilterChanged(
      state.extras?.slotsBeforeQualifyFlex,
      state.extras?.slotsAfterHydrate,
    )
  ) {
    return [];
  }
  return qualifyFieldsAskedInText(state, t).filter((field) => lastAsked.has(field));
}

/**
 * Next missing qualify notice that was not asked in the previous bot message.
 * If every remaining missing field was already asked, returns the first still-missing field.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {Promise<'ask_move_in'|'ask_period'|'ask_type'|'ask_budget'|'continue_known'>}
 */
export async function nextUnrepeatedQualifyNoticeKey(state) {
  await prepareLastAskedQualifyFields(state);
  const preferred = nextMissingQualifyNoticeKey(state);
  if (preferred === 'continue_known') return preferred;
  const lastAsked = new Set(lastAskedMissingQualifyFields(state));
  const order = [
    ['ask_move_in', 'move_in'],
    ['ask_period', 'period'],
    ['ask_type', 'type'],
    ['ask_budget', 'budget'],
  ];
  const preferredField = order.find((row) => row[0] === preferred)?.[1];
  if (preferredField && !lastAsked.has(preferredField)) return preferred;
  for (const [key, field] of order) {
    if (qualifyFieldMissing(state, field) && !lastAsked.has(field)) return key;
  }
  return preferred;
}

/**
 * True when every returned search option is priced above the saved client budget.
 *
 * @param {import('./state.js').DialogState} state
 * @param {{ lastSearchApartments?: object[] }|null|undefined} runtime
 * @returns {boolean}
 */
export function searchBatchAllAboveBudget(state, runtime) {
  const budget = Number(state?.budget);
  const rows = Array.isArray(runtime?.lastSearchApartments) ? runtime.lastSearchApartments : [];
  if (!(budget > 0) || !rows.length) return false;
  return rows.every((row) => {
    const price = Number(row?.apartment?.priceForPeriod ?? row?.apartment?.price);
    return Number.isFinite(price) && price > budget;
  });
}

/**
 * True when at least one returned search option is priced above the saved client budget.
 *
 * @param {import('./state.js').DialogState} state
 * @param {{ lastSearchApartments?: object[] }|null|undefined} runtime
 * @returns {boolean}
 */
export function searchBatchSomeAboveBudget(state, runtime) {
  const budget = Number(state?.budget);
  const rows = Array.isArray(runtime?.lastSearchApartments) ? runtime.lastSearchApartments : [];
  if (!(budget > 0) || !rows.length) return false;
  return rows.some((row) => {
    const price = Number(row?.apartment?.priceForPeriod ?? row?.apartment?.price);
    return Number.isFinite(price) && price > budget;
  });
}

/**
 * True when the shown batch includes an in-budget option of a type the client did not request.
 *
 * @param {import('./state.js').DialogState} state
 * @param {{ lastSearchApartments?: object[] }|null|undefined} runtime
 * @returns {boolean}
 */
export function searchBatchHasInRangeOtherType(state, runtime) {
  const budget = Number(state?.budget);
  const requested = new Set((state?.types || []).map(Number).filter((n) => Number.isFinite(n)));
  const rows = Array.isArray(runtime?.lastSearchApartments) ? runtime.lastSearchApartments : [];
  if (!(budget > 0) || !requested.size || !rows.length) return false;
  return rows.some((row) => {
    const price = Number(row?.apartment?.priceForPeriod ?? row?.apartment?.price);
    const code = roomsFromCatalogType(row?.apartment?.type);
    return Number.isFinite(price) && price <= budget && code != null && !requested.has(code);
  });
}

/**
 * True when the last search already returned a Single/Ensuite room.
 *
 * @param {{ lastSearchApartments?: object[] }|null|undefined} runtime
 * @returns {boolean}
 */
export function searchBatchShowsRooms(runtime) {
  const rows = Array.isArray(runtime?.lastSearchApartments) ? runtime.lastSearchApartments : [];
  return rows.some((row) => {
    const code = roomsFromCatalogType(row?.apartment?.type);
    return code === 10 || code === 11;
  });
}

/**
 * True when the last mixed search pack contains only Single/Ensuite rooms.
 *
 * @param {{ lastSearchApartments?: object[] }|null|undefined} runtime
 * @returns {boolean}
 */
function searchBatchRoomsOnly(runtime) {
  const rows = Array.isArray(runtime?.lastSearchApartments) ? runtime.lastSearchApartments : [];
  if (!rows.length) return false;
  return rows.every((row) => {
    const code = roomsFromCatalogType(row?.apartment?.type);
    return code === 10 || code === 11;
  });
}

/**
 * Client line with the apartment catalog floor when a mixed pack showed only rooms.
 *
 * @param {import('./state.js').DialogState} state
 * @param {number} min
 * @returns {string}
 */
function mixedPackApartmentFloorLead(state, min) {
  const lang = state?.language || 'en';
  if (lang === 'ru') return `Квартиры начинаются от ${min}.`;
  if (lang === 'yue') return `公寓由 ${min} 起。`;
  return `Apartments start from ${min}.`;
}

/**
 * True when the reply already names the apartment catalog floor.
 *
 * @param {string} text
 * @param {number} min
 * @returns {boolean}
 */
function replyHasCatalogAmount(text, min) {
  return String(text || '').replace(/[\s,\u00a0]/g, '').includes(String(min));
}

/**
 * True when every above-budget shown price is within the slight over-budget cap.
 *
 * @param {import('./state.js').DialogState} state
 * @param {{ lastSearchApartments?: object[] }|null|undefined} runtime
 * @returns {boolean}
 */
export function searchBatchSlightlyAboveBudget(state, runtime) {
  const budget = Number(state?.budget);
  const rows = Array.isArray(runtime?.lastSearchApartments) ? runtime.lastSearchApartments : [];
  if (!(budget > 0) || !rows.length) return false;
  const cap = budget * Number(olBotConfig.search.slightOverBudget);
  const above = rows
    .map((row) => Number(row?.apartment?.priceForPeriod ?? row?.apartment?.price))
    .filter((price) => Number.isFinite(price) && price > budget);
  return above.length > 0 && above.every((price) => price <= cap);
}

/**
 * True when the client reply already lists catalog units.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function replyShowsCatalog(text) {
  const body = String(text || '');
  return /\/tproduct\//i.test(body) || /colife\.(?:hk|ae)\//i.test(body);
}

/**
 * True when the reply names a headline or ladder price of an already shown unit.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @returns {boolean}
 */
function shownCatalogReplyHasPrice(state, text) {
  const compact = String(text || '').replace(/[\s,]/g, '');
  const shownIds = new Set(mergeSearchExcludeIds(state || {}));
  if (!shownIds.size) return false;
  const portalId = Number(state?.extras?.portalId) || 0;
  return loadOfferApartments(portalId).some((item) => {
    const id = Number(item?.apartmentId ?? item?.uid);
    if (!Number.isFinite(id) || !shownIds.has(id)) return false;
    const prices = [
      item.price,
      item.priceForPeriod,
      ...convertPriceVariants(item).map((row) => row.price),
    ];
    return prices.some((price) => {
      const n = Math.round(Number(price));
      return n > 0 && compact.includes(String(n));
    });
  });
}

/**
 * Client caption when the first batch is only options above the requested budget.
 *
 * @param {import('./state.js').DialogState} state
 * @param {number} count
 * @param {{ lastSearchApartments?: object[] }|null|undefined} [runtime]
 * @returns {string}
 */
export function overBudgetOfferCaption(state, count, runtime = null) {
  const many = Number(count) !== 1;
  const slight = searchBatchSlightlyAboveBudget(state, runtime);
  if (state?.language === 'ru') {
    if (slight) {
      return many
        ? 'Могу предложить варианты немного выше бюджета. Ниже цена и короткое описание. Как вам такие варианты?'
        : 'Могу предложить варианты немного выше бюджета. Ниже цена и короткое описание. Как вам такой вариант?';
    }
    return many
      ? 'Могу предложить варианты выше бюджета. Ниже цена и короткое описание. Как вам такие варианты?'
      : 'Могу предложить вариант выше бюджета. Ниже цена и короткое описание. Как вам такой вариант?';
  }
  if (state?.language === 'yue') {
    if (slight) {
      return many
        ? '可以提供稍高於預算的選擇。以下是價錢和簡短介紹。這些選擇可以嗎？'
        : '可以提供稍高於預算的選擇。以下是價錢和簡短介紹。這個選擇可以嗎？';
    }
    return many
      ? '可以提供高於預算的選擇。以下是價錢和簡短介紹。這些選擇可以嗎？'
      : '可以提供高於預算的選擇。以下是價錢和簡短介紹。這個選擇可以嗎？';
  }
  if (slight) {
    return many
      ? 'I can offer options slightly above your budget. Below are the price and a short description. How do these options look to you?'
      : 'I can offer an option slightly above your budget. Below are the price and a short description. How does this option look to you?';
  }
  return many
    ? 'I can offer options above your budget. Below are the price and a short description. How do these options look to you?'
    : 'I can offer an option above your budget. Below are the price and a short description. How does this option look to you?';
}

/**
 * Client caption when requested type is above budget and another type fits the range.
 *
 * @param {import('./state.js').DialogState} state
 * @param {number} count
 * @returns {string}
 */
export function budgetOrTypeOfferCaption(state, count) {
  const many = Number(count) !== 1;
  if (state?.language === 'ru') {
    return many
      ? 'Под ваш бюджет исходного типа нет. Могу предложить варианты дороже и другой тип в вашем диапазоне. Ниже цена и короткое описание. Как вам такие варианты?'
      : 'Под ваш бюджет исходного типа нет. Могу предложить вариант дороже или другой тип в вашем диапазоне. Ниже цена и короткое описание. Как вам такой вариант?';
  }
  if (state?.language === 'yue') {
    return many
      ? '你預算之內冇原本類型。可以提供較貴的選擇，同埋預算之內的其他類型。以下是價錢和簡短介紹。這些選擇可以嗎？'
      : '你預算之內冇原本類型。可以提供較貴的選擇，或者其他預算之內的類型。以下是價錢和簡短介紹。這個選擇可以嗎？';
  }
  return many
    ? 'Nothing of the requested type fits your budget. I can offer more expensive options and another type within your range. Below are the price and a short description. How do these options look to you?'
    : 'Nothing of the requested type fits your budget. I can offer a more expensive option or another type within your range. Below are the price and a short description. How does this option look to you?';
}

/**
 * Client caption when the shown batch mixes in-budget and above-budget options.
 *
 * @param {import('./state.js').DialogState} state
 * @param {number} count
 * @param {{ lastSearchApartments?: object[] }|null|undefined} [runtime]
 * @returns {string}
 */
export function mixedBudgetOfferCaption(state, count, runtime = null) {
  const many = Number(count) !== 1;
  const slight = searchBatchSlightlyAboveBudget(state, runtime);
  if (state?.language === 'ru') {
    if (slight) {
      return many
        ? 'Часть вариантов немного выше бюджета. Ниже цена и короткое описание. Как вам такие варианты?'
        : 'Этот вариант немного выше бюджета. Ниже цена и короткое описание. Как вам такой вариант?';
    }
    return many
      ? 'Часть вариантов выше бюджета. Ниже цена и короткое описание. Как вам такие варианты?'
      : 'Этот вариант выше бюджета. Ниже цена и короткое описание. Как вам такой вариант?';
  }
  if (state?.language === 'yue') {
    if (slight) {
      return many
        ? '部分選擇稍高於預算。以下是價錢和簡短介紹。這些選擇可以嗎？'
        : '這個選擇稍高於預算。以下是價錢和簡短介紹。這個選擇可以嗎？';
    }
    return many
      ? '部分選擇高於預算。以下是價錢和簡短介紹。這些選擇可以嗎？'
      : '這個選擇高於預算。以下是價錢和簡短介紹。這個選擇可以嗎？';
  }
  if (slight) {
    return many
      ? 'Some of these options are slightly above your budget. Below are the price and a short description. How do these options look to you?'
      : 'This option is slightly above your budget. Below are the price and a short description. How does this option look to you?';
  }
  return many
    ? 'Some of these options are above your budget. Below are the price and a short description. How do these options look to you?'
    : 'This option is above your budget. Below are the price and a short description. How does this option look to you?';
}

/**
 * Ensure the client reply opens with the over-budget offer caption.
 *
 * @param {string} text
 * @param {import('./state.js').DialogState} state
 * @param {{ lastSearchApartments?: object[], lastSearchCount?: number }|null|undefined} runtime
 * @returns {string}
 */
export function ensureOverBudgetOfferCaption(text, state, runtime) {
  return ensureCatalogOfferCaption(text, state, runtime);
}

/**
 * Caption kind for a shown closest-offer batch.
 *
 * @param {import('./state.js').DialogState} state
 * @param {{ lastSearchApartments?: object[] }|null|undefined} runtime
 * @returns {'period'|'move_in'|'type'|'budget'|'budget_mixed'|'budget_or_type'|null}
 */
export function catalogOfferCaptionKind(state, runtime) {
  const shown = Number(runtime?.lastSearchCount) || (runtime?.lastSearchApartments || []).length;
  if (!(shown > 0)) return null;
  const offered = String(state?.extras?.emptySearchOffered?.kind || '');
  if (offered === 'period' || offered === 'move_in' || offered === 'type' || offered === 'budget') {
    return offered;
  }
  if (searchBatchHasInRangeOtherType(state, runtime) && searchBatchSomeAboveBudget(state, runtime)) {
    return 'budget_or_type';
  }
  if (searchBatchHasInRangeOtherType(state, runtime)) return 'type';
  if (searchBatchAllAboveBudget(state, runtime)) return 'budget';
  if (searchBatchSomeAboveBudget(state, runtime)) return 'budget_mixed';
  return null;
}

/**
 * Client caption for closest stay/date/type/budget alternatives.
 *
 * @param {import('./state.js').DialogState} state
 * @param {'period'|'move_in'|'type'|'budget'|'budget_mixed'|'budget_or_type'} kind
 * @param {number} count
 * @param {{ lastSearchApartments?: object[] }|null|undefined} [runtime]
 * @returns {string}
 */
export function catalogOfferCaption(state, kind, count, runtime = null) {
  if (kind === 'budget') return overBudgetOfferCaption(state, count, runtime);
  if (kind === 'budget_mixed') return mixedBudgetOfferCaption(state, count, runtime);
  if (kind === 'budget_or_type') return budgetOrTypeOfferCaption(state, count);
  const many = Number(count) !== 1;
  const offered = state?.extras?.emptySearchOffered || {};
  const stayBitRu = kind === 'type' && Number(offered.period) > 0 ? ` и сроком ${offered.period} мес.` : '';
  const stayBitYue = kind === 'type' && Number(offered.period) > 0 ? `，租期${offered.period}個月` : '';
  const stayBitEn = kind === 'type' && Number(offered.period) > 0 ? ` for a ${offered.period}-month stay` : '';
  if (state?.language === 'ru') {
    if (kind === 'period') {
      return many
        ? `Могу предложить варианты с другим сроком проживания${offered.period ? ` — ${offered.period} мес.` : ''}. Ниже срок, цена и короткое описание. Как вам такие варианты?`
        : `Могу предложить вариант с другим сроком проживания${offered.period ? ` — ${offered.period} мес.` : ''}. Ниже срок, цена и короткое описание. Как вам такой вариант?`;
    }
    if (kind === 'move_in') {
      return many
        ? `Могу предложить варианты с другой датой заезда${offered.moveIn ? ` — ${offered.moveIn}` : ''}. Ниже дата, цена и короткое описание. Как вам такие варианты?`
        : `Могу предложить вариант с другой датой заезда${offered.moveIn ? ` — ${offered.moveIn}` : ''}. Ниже дата, цена и короткое описание. Как вам такой вариант?`;
    }
    return many
      ? `Могу предложить варианты другого типа${stayBitRu}. Ниже тип, цена и короткое описание. Как вам такие варианты?`
      : `Могу предложить вариант другого типа${stayBitRu}. Ниже тип, цена и короткое описание. Как вам такой вариант?`;
  }
  if (state?.language === 'yue') {
    if (kind === 'period') {
      return many
        ? `可以提供其他租期的選擇${offered.period ? `（${offered.period}個月）` : ''}。以下是租期、價錢和簡短介紹。這些選擇可以嗎？`
        : `可以提供其他租期的選擇${offered.period ? `（${offered.period}個月）` : ''}。以下是租期、價錢和簡短介紹。這個選擇可以嗎？`;
    }
    if (kind === 'move_in') {
      return many
        ? `可以提供其他入住日期的選擇${offered.moveIn ? `（${offered.moveIn}）` : ''}。以下是日期、價錢和簡短介紹。這些選擇可以嗎？`
        : `可以提供其他入住日期的選擇${offered.moveIn ? `（${offered.moveIn}）` : ''}。以下是日期、價錢和簡短介紹。這個選擇可以嗎？`;
    }
    return many
      ? `可以提供其他類型的選擇${stayBitYue}。以下是類型、價錢和簡短介紹。這些選擇可以嗎？`
      : `可以提供其他類型的選擇${stayBitYue}。以下是類型、價錢和簡短介紹。這個選擇可以嗎？`;
  }
  if (kind === 'period') {
    return many
      ? `I can offer options with a different stay length${offered.period ? ` — ${offered.period} months` : ''}. Below are the stay, price and a short description. How do these options look to you?`
      : `I can offer an option with a different stay length${offered.period ? ` — ${offered.period} months` : ''}. Below are the stay, price and a short description. How does this option look to you?`;
  }
  if (kind === 'move_in') {
    return many
      ? `I can offer options with a different move-in date${offered.moveIn ? ` — ${offered.moveIn}` : ''}. Below are the date, price and a short description. How do these options look to you?`
      : `I can offer an option with a different move-in date${offered.moveIn ? ` — ${offered.moveIn}` : ''}. Below are the date, price and a short description. How does this option look to you?`;
  }
  return many
    ? `I can offer options of another type${stayBitEn}. Below are the type, price and a short description. How do these options look to you?`
    : `I can offer an option of another type${stayBitEn}. Below are the type, price and a short description. How does this option look to you?`;
}

/**
 * Drop the caption closing question so the listing stays before one final ask.
 *
 * @param {string} caption
 * @returns {string}
 */
function catalogCaptionStatement(caption) {
  return String(caption || '')
    .replace(/\s*(?:Как вам так(?:ой|ие) вариант(?:ы)?\?|這些選擇可以嗎？|這個選擇可以嗎？|How do(?:es)? (?:these options|this option) look to you\?)\s*$/u, '')
    .trim();
}

/**
 * One closing question after a catalog listing.
 *
 * @param {import('./state.js').DialogState} state
 * @param {number} count
 * @returns {string}
 */
function catalogOfferClosingQuestion(state, count) {
  const many = Number(count) !== 1;
  if (state?.language === 'ru') {
    return many ? 'Как вам такие варианты?' : 'Как вам такой вариант?';
  }
  if (state?.language === 'yue') {
    return many ? '這些選擇可以嗎？' : '這個選擇可以嗎？';
  }
  return many ? 'How do these options look to you?' : 'How does this option look to you?';
}

/**
 * Client lead when search left the named districts.
 *
 * @param {string[]|null|undefined} areas
 * @param {string} lang
 * @returns {string}
 */
export function namedAreaDroppedLead(areas, lang) {
  const named = (Array.isArray(areas) ? areas : []).map(String).filter(Boolean).join(', ');
  if (!named) return '';
  if (lang === 'ru') return `В районе ${named} свободных вариантов нет. Могу предложить варианты в других районах.`;
  if (lang === 'yue') return `${named}而家冇空置選擇。可以提供其他地區的選擇。`;
  return `There are no free options in ${named}. I can offer options in other districts.`;
}

/**
 * Ensure the client reply opens with the closest-offer caption.
 *
 * @param {string} text
 * @param {import('./state.js').DialogState} state
 * @param {{ lastSearchApartments?: object[], lastSearchCount?: number }|null|undefined} runtime
 * @returns {string}
 */
export function ensureCatalogOfferCaption(text, state, runtime) {
  let body = String(text || '').trim()
    .replace(/^(?:I can offer[^\n]*|Могу предложить[^\n]*|可以提供[^\n]*)\n+/i, '')
    .replace(/\n(?:I can offer[^\n]*|Могу предложить[^\n]*|可以提供[^\n]*)(?=\n|$)/gi, '')
    .trim();
  const areaLead = Boolean(state?.extras?.oobAreaDropped)
    ? namedAreaDroppedLead(state.extras?.oobRequestedArea, state.language || 'en')
    : '';
  const kind = catalogOfferCaptionKind(state, runtime);
  const count = Number(runtime?.lastSearchCount) || (runtime?.lastSearchApartments || []).length;
  const leads = [];
  if (
    areaLead
    && !catalogCaptionPresent(body, areaLead)
    && !/no free options in|свободных вариантов нет|冇空置選擇/i.test(body)
  ) {
    leads.push(areaLead);
  }
  if (kind) {
    const required = catalogCaptionStatement(catalogOfferCaption(state, kind, count, runtime));
    if (!catalogCaptionPresent(body, required)) leads.push(required);
    if (
      kind !== 'budget'
      && kind !== 'budget_mixed'
      && kind !== 'budget_or_type'
      && searchBatchAllAboveBudget(state, runtime)
      && !catalogCaptionPresent(body, catalogCaptionStatement(overBudgetOfferCaption(state, count, runtime)))
    ) {
      leads.push(catalogCaptionStatement(overBudgetOfferCaption(state, count, runtime)));
    } else if (
      kind !== 'budget'
      && kind !== 'budget_mixed'
      && kind !== 'budget_or_type'
      && searchBatchSomeAboveBudget(state, runtime)
      && !catalogCaptionPresent(body, catalogCaptionStatement(mixedBudgetOfferCaption(state, count, runtime)))
      && !catalogCaptionPresent(body, catalogCaptionStatement(overBudgetOfferCaption(state, count, runtime)))
    ) {
      leads.push(catalogCaptionStatement(mixedBudgetOfferCaption(state, count, runtime)));
    }
  }
  let next = leads.length ? `${leads.join(' ')}\n${body}`.trim() : body;
  const apartmentFloor = Number(state?.extras?.lastApartmentMinPrice);
  if (
    state?.extras?.housingBoth
    && searchBatchRoomsOnly(runtime)
    && Number.isFinite(apartmentFloor)
    && apartmentFloor > 0
    && !replyHasCatalogAmount(next, apartmentFloor)
  ) {
    next = `${next}\n${mixedPackApartmentFloorLead(state, apartmentFloor)}`.trim();
  }
  if (kind && replyShowsCatalog(next) && !/[?？]/.test(next)) {
    next = `${next}\n${catalogOfferClosingQuestion(state, count)}`.trim();
  }
  return next;
}

/**
 * True when the reply already contains the required catalog caption.
 *
 * @param {string} body
 * @param {string} caption
 * @returns {boolean}
 */
function catalogCaptionPresent(body, caption) {
  const text = String(body || '');
  const required = String(caption || '').trim();
  if (!required) return true;
  if (text.includes(required)) return true;
  const head = required.split(/[.!?。]/)[0].trim();
  return Boolean(head) && text.includes(head);
}

/**
 * Harden client-facing make_answer.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @param {{ searchedThisTurn?: boolean, lastSearchCount?: number, lastSearchApartments?: object[], emptySearchLadderDone?: boolean, lastSearchResult?: { apartments?: object[] } }|null|undefined} runtime
 * @returns {Promise<{ ok: true, text: string }|{ ok: false, blocked: true, error: string, agentInstruction: string }>}
 */
export async function guardMakeAnswer(state, text, runtime = null) {
  let t = String(text || '').trim();
  if (!t) {
    return {
      ok: false,
      blocked: true,
      error: 'empty_answer',
      agentInstruction: 'make_answer text is empty. Send a concrete client reply.',
    };
  }

  if (/previous response was blocked|occupancy logic requirement/i.test(t)) {
    return {
      ok: false,
      blocked: true,
      error: 'internal_retry_leak',
      agentInstruction:
        'Do not mention blocked replies or internal rules. Send only the client-facing catalog options and the next question.',
    };
  }

  try {
    await prepareAskedQualifyGuard(state, t);
  } catch (err) {
    return {
      ok: false,
      blocked: true,
      error: 'asked_fields_classify_failed',
      agentInstruction:
        'Could not classify which qualify fields this reply asks. Call make_answer again with a concrete client reply.',
    };
  }

  if (isWaitOnlyReply(state, t)) {
    return {
      ok: false,
      blocked: true,
      error: 'wait_without_action',
      agentInstruction:
        'Do not tell the client to wait. Call search_apartments / get_apartment / the next script step and send a concrete reply with options or the next question.',
    };
  }

  if (classifiedBotReplyActs(state, t).selfBook) {
    if (
      clientIntentFlag(state, 'wantsBooking')
      || clientIntentFlag(state, 'wantsOperator')
    ) {
      return {
        ok: false,
        blocked: true,
        error: 'bot_self_book',
        agentInstruction:
          'Never offer to book/view yourself. Call leave_chat and send skill:client_notices#handoff (terminal A). Operator handles booking.',
      };
    }
    const missing = nextMissingQualifyNoticeKey(state);
    return {
      ok: false,
      blocked: true,
      error: 'bot_self_book',
      agentInstruction: missing !== 'continue_known'
        ? `Never offer to book or arrange viewings. Ask the next missing qualify field (${missing}).`
        : 'Never offer to book or arrange viewings. Show the catalog options if they are ready and ask which option the client wants.',
    };
  }

  const askedAmount = shownTypePriceAskAmount(state.extras?.lastClientText);
  if (
    (state.shownLinks || []).length
    && askedAmount
    && !String(t).replace(/[\s,]/g, '').includes(String(askedAmount))
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'shown_type_price_miss_required',
      agentInstruction:
        `The client asked about a type at ${askedAmount}. Answer that question and name ${askedAmount}. If no shown option has that price, say so directly. Do not change the saved budget or type. Do not search again.`,
    };
  }

  if (
    (state.shownLinks || []).length
    && /\b(?:shar(?:e|ed|ing)|private|ensuite|bathroom|washroom)\b/i.test(String(state.extras?.lastClientText || ''))
    && (
      /\?/.test(String(state.extras?.lastClientText || ''))
      || /\b(?:were|are|is|was|do|does|did)\b/i.test(String(state.extras?.lastClientText || ''))
    )
    && replyShowsCatalog(t)
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'shown_sharing_answer_required',
      agentInstruction:
        'The client asked whether the already shown options are shared or private. Answer that question in one or two sentences. Do not list catalog options again.',
    };
  }

  if (isLanguageMismatch(state, t)) {
    const need = state.language === 'ru'
      ? 'Russian'
      : state.language === 'yue'
        ? 'Cantonese (Traditional Chinese)'
        : 'English';
    return {
      ok: false,
      blocked: true,
      error: 'language_mismatch',
      agentInstruction: `Rewrite the entire client reply in ${need} only (Dialog state language=${state.language}). Keep links and unit codes as-is.`,
    };
  }

  if (replyShowsCatalog(t)) {
    t = ensureCatalogOfferCaption(t, state, runtime);
  }
  try {
    await prepareAskedQualifyGuard(state, t);
  } catch (err) {
    return {
      ok: false,
      blocked: true,
      error: 'asked_fields_classify_failed',
      agentInstruction:
        'Could not classify which qualify fields this reply asks. Call make_answer again with a concrete client reply.',
    };
  }

  if (
    classifiedBotReplyActs(state, t).unitUnavailable
    && (state.unitLookupStatus !== 'not_found' || !namedUnitFromDialog(state))
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'invented_unit_status',
      agentInstruction:
        'Do not say a property is booked unless the client named a unit or catalog link and lookup returned not_found. A listing price is not a unit. Ask for the unit number, listing name, or catalog link.',
    };
  }

  if (
    !namedUnitFromDialog(state)
    && !state.extras?.lastSearchNotFound
    && !(state.shownLinks || []).length
    && !(Array.isArray(runtime?.lastSearchResult?.apartments) && runtime.lastSearchResult.apartments.length)
    && !(Number(runtime?.lastSearchCount) > 0)
    && classifiedBotReplyActs(state, t).emptySearchExplain
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'invented_unit_status',
      agentInstruction:
        'The client did not name a unit or catalog link. Do not say the property was not found. Ask for the unit number, listing name, or catalog link, then the next missing qualify field.',
    };
  }

  if (
    classifiedBotReplyActs(state, t).shortTermNotice
    && !looksLikeGoodbye(state, t)
    && (
      state.extras?.shortTermNoticeSent
      || state.extras?.shortTermAccepted
      || Number(state.period) >= 1
    )
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'short_term_notice_repeat',
      agentInstruction:
        'short_term notice already sent or the client already accepted 30+ days. Do NOT repeat skill:client_notices#short_term. Continue qualify/search or, if they refused 30 days, use non_target.',
    };
  }

  if (
    state.extras?.postponedNoticeSent
    && (state.activeScenario === 'postponed' || state.category === 'postponed' || state.extras?.postponedKeepFar)
    && classifiedBotReplyActs(state, t).postponedNotice
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'postponed_notice_repeat',
      agentInstruction:
        'postponed notice already sent. Do NOT repeat skill:client_notices#postponed. Follow scenario step 6: if client refuses earlier move-in («нет») — skill:client_notices#postponed_goodbye + leave_chat / terminal A (handoff). If client accepts earlier date — exit to Main. If asks price only — say prices cannot be predicted yet (no goodbye). If client insists on early booking and also asks price — explain booking first, then price (no goodbye).',
    };
  }

  if (state.extras?.tenantIssue) {
    if (qualifyFieldsAskedInText(state, t).length) {
      return {
        ok: false,
        blocked: true,
        error: 'tenant_no_qualify',
        agentInstruction:
          'This is a current tenant / maintenance case (non_target). Do not ask for move-in, budget, or stay length. Send skill:client_notices#tenant and leave_chat.',
      };
    }
  }

  const quote = state.extras?.unitQuote;
  if (quote?.fitsMoveIn === false && hasFalseFitClaim(state, t)) {
    return {
      ok: false,
      blocked: true,
      error: 'unit_fit_false_claim',
      agentInstruction:
        `Do not say the unit fits. fitsMoveIn=false (availableFrom ${quote.availableFrom || '?'}`
        + `${quote.maxMoveIn ? `, maxMoveIn ${quote.maxMoveIn}` : ''}). State that the date does not fit and offer another date in the window or other units.`,
    };
  }

  if (quote?.periodSupported === false && (hasFalsePeriodClaim(state, t) || hasFalseFitClaim(state, t))) {
    const bands = Array.isArray(quote.priceVariants)
      ? quote.priceVariants.map((v) => v.period).filter(Boolean).join(', ')
      : '';
    return {
      ok: false,
      blocked: true,
      error: 'unit_period_false_claim',
      agentInstruction:
        `Do not say the stay fits. periodSupported=false for ${quote.periodMonths || state.period} months.`
        + ` Offer only listed bands${bands ? `: ${bands}` : ''} or another unit.`,
    };
  }

  if (classifiedBotReplyActs(state, t).areaAsk) {
    return {
      ok: false,
      blocked: true,
      error: 'area_ask_forbidden',
      agentInstruction:
        'Do not ask for area/district — it is optional. Search with budget+period (and known filters). Area only if the client names it.',
    };
  }

  if (
    !(Number(state.budget) > 0)
    && !isCatalogUnitConfirmed(state)
    && state.activeScenario !== 'sharing'
    && state.category !== 'sharing'
  ) {
    const offersCatalog =
      /\/tproduct\//i.test(t)
      || /colife\.(?:hk|ae)\//i.test(t)
      || classifiedBotReplyActs(state, t).offersCatalog;
    if (offersCatalog && !state.extras?.qualifyFlexOffer) {
      return {
        ok: false,
        blocked: true,
        error: 'budget_required_before_offer',
        agentInstruction:
          'Ask monthly budget (ask_budget) before offering catalog units or links. Do not invent listings. Order: move_in → period → type → budget → search_apartments.',
      };
    }
  }

  const oob = state.activeScenario === 'out_of_budget' || state.category === 'out_of_budget';
  const sharingFlex = isSharingSearchIntent(state);
  let oobGapMentioned = false;
  const probeOverridesOobGap = Boolean(state.extras?.lastSearchNotFound)
    && Boolean(state.extras?.emptySearchProbe)
    && state.extras.emptySearchProbe.kind !== 'budget';
  const offersClosest = Number(runtime?.lastSearchCount) > 0
    || (Array.isArray(state.shownLinks) && state.shownLinks.length > 0);
  if (
    oob
    && state.extras?.oobMinQuoted
    && !state.extras?.oobGapTold
    && !sharingFlex
    && !probeOverridesOobGap
    && !offersClosest
  ) {
    const min = Number(state.extras?.lastMinPrice);
    const budget = Number(state.budget);
    if (Number.isFinite(min) && Number.isFinite(budget) && budget > 0 && min > budget) {
      const gap = Math.round(min - budget);
      const compact = t.replace(/[\s,\u00a0]/g, '');
      oobGapMentioned = compact.includes(String(gap)) || compact.includes(String(min));
      if (!oobGapMentioned) {
        return {
          ok: false,
          blocked: true,
          error: 'oob_gap_required',
          agentInstruction:
            `Out of budget: search_apartments and list the closest catalog options with prices. Do not ask the client to raise the budget before they see options. Catalog minimum is ${min} (+${gap}).`,
        };
      }
    }
  }

  if (
    state.apartmentType === 'apartment'
    && !state.extras?.housingBoth
    && classifiedBotReplyActs(state, t).roomPush
    && !oobSharingAskDue(state)
    && !searchBatchShowsRooms(runtime)
    && !state.extras?.oobRoomsOffered
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'apartment_only_no_room',
      agentInstruction:
        'Client asked for a whole apartment (not a room). Do not suggest sharing/room unless the current search already returned in-budget rooms. If search returned more expensive apartments and in-budget rooms, list both with links.',
    };
  }

  const emptyExplained = classifiedBotReplyActs(state, t).emptySearchExplain || oobGapMentioned;
  if (
    state.extras?.lastSearchNotFound
    && normalizeClientNotice(t)
    && normalizeClientNotice(t) === normalizeClientNotice(lastBotNotice(state))
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'empty_search_repeat',
      agentInstruction: emptySearchHandoffDue(state)
        ? 'Do not repeat the same empty-search reply. Say once that nothing fits and hand off to a specialist.'
        : 'Do not repeat the previous empty-search reply. Search again or ask only the catalog-proven flex.',
    };
  }
  if (
    emptySearchHandoffDue(state)
    && !oobSharingAskDue(state)
    && classifiedBotReplyActs(state, t).flexAsk
    && !classifiedBotReplyActs(state, t).handoff
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'empty_search_handoff_required',
      agentInstruction:
        'The catalog search already failed twice. Say once that nothing fits and hand off. Do not ask another flex.',
    };
  }
  if (
    state.extras?.lastSearchNotFound
    && runtime?.searchedThisTurn
    && runtime.emptySearchLadderDone === false
    && !(runtime.lastSearchResult?.apartments || []).length
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'empty_search_ladder_required',
      agentInstruction:
        'Search returned no options and flexible catalog search is not finished. Call search_apartments again. Do not make_answer yet.',
    };
  }
  if (
    state.extras?.lastSearchNotFound
    && (runtime?.searchedThisTurn || state.extras?.lastSearchNotFound)
    && /[?？]/.test(t)
    && !emptyExplained
    && !(oobSharingAskDue(state) && looksLikeOobSharingAsk(state, t))
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'empty_search_reason_required',
      agentInstruction:
        'Search returned no options. First say clearly that nothing matched the current filters (budget/type/date), then ask ONE flex question. Do not jump to alternatives without stating why.',
    };
  }

  if (
    state.extras?.lastSearchNotFound
    && (runtime?.searchedThisTurn || state.extras?.lastSearchNotFound)
    && state.extras?.emptySearchProbe
    && !emptySearchAnswerMatchesClassified(state, t, state.extras.emptySearchProbe)
    && !(oobSharingAskDue(state) && looksLikeOobSharingAsk(state, t))
  ) {
    const probe = state.extras.emptySearchProbe;
    return {
      ok: false,
      blocked: true,
      error: 'empty_search_probe_required',
      agentInstruction: oobSharingAskDue(state)
        ? 'Apartment types are exhausted. Say apartments/studios do not fit, then ask ONE question about a coliving room. Do not hand off yet.'
        : (probe?.kind
          ? 'Ask only the catalog-proven flex from the last search_apartments result. Do not propose a change that search did not already confirm.'
          : 'No catalog change opens options. Say once that nothing fits and hand off. Do not ask another flex.'),
    };
  }

  const reask = await detectKnownFieldReask(state, t);
  if (reask) {
    const shortTermPeriodAsk = reask === 'period' && state.activeScenario === 'short_term';
    const flexAfterEmpty = Boolean(state.extras?.lastSearchNotFound)
      && ['budget', 'move_in', 'period', 'type'].includes(reask)
      && Boolean(classifiedBotReplyActs(state, t).flexAsk);
    const offeredKind = String(state.extras?.emptySearchOffered?.kind || '');
    const flexAfterOffer = Boolean(offeredKind)
      && (
        (reask === 'period' && offeredKind === 'period')
        || (reask === 'move_in' && offeredKind === 'move_in')
        || (reask === 'type' && offeredKind === 'type')
        || (reask === 'budget' && offeredKind === 'budget')
      );
    if (!shortTermPeriodAsk && !flexAfterEmpty && !flexAfterOffer && !offerFeedbackAskDue(state)) {
      return {
        ok: false,
        blocked: true,
        error: 'reask_known_field',
        agentInstruction:
          `Do not ask for ${reask} — it is already set in Dialog state. Keep answering the client's question. Proceed with search/quote or ask remaining missing fields, maximum two questions.`,
      };
    }
  }

  const repeatedAsk = repeatedUnansweredQualifyFields(state, t);
  if (repeatedAsk.length) {
    const nextKey = await nextUnrepeatedQualifyNoticeKey(state);
    return {
      ok: false,
      blocked: true,
      error: 'same_question_repeat',
      agentInstruction:
        `Do not ask ${repeatedAsk.join(', ')} again — the previous bot message already asked and the client did not answer. Ask only a still-missing qualify field that was not asked in the previous message${nextKey !== 'continue_known' ? ` (${nextKey})` : ''}. Maximum two questions.`,
    };
  }

  if (
    nextMissingQualifyNoticeKey(state) === 'ask_move_in'
    && !state.extras?.tenantIssue
    && state.category !== 'non_target'
    && state.activeScenario !== 'non_target'
    && state.activeScenario !== 'short_term'
    && !state.extras?.qualifyFlexOffer
    && !classifiedBotReplyActs(state, t).shortTermNotice
    && !classifiedBotReplyActs(state, t).postponedNotice
    && !classifiedBotReplyActs(state, t).goodbye
  ) {
    const asksMoveIn = qualifyFieldsAskedInText(state, t).includes('move_in');
    const handoffNotice = classifiedBotReplyActs(state, t).handoff;
    if (!asksMoveIn && !handoffNotice) {
      return {
        ok: false,
        blocked: true,
        error: 'move_in_required',
        agentInstruction:
          'Move-in is still missing. Keep any answer to the client knowledge-base question, then ask the exact move-in day before stay length, type, budget, or catalog. A vague month without a day is not a date.',
      };
    }
  }

  if (
    !(Number(state.period) >= 1)
    && !state.extras?.tenantIssue
    && state.category !== 'non_target'
    && state.activeScenario !== 'non_target'
    && state.activeScenario !== 'short_term'
    && !state.extras?.qualifyFlexOffer
    && !classifiedBotReplyActs(state, t).shortTermNotice
    && !classifiedBotReplyActs(state, t).postponedNotice
    && !classifiedBotReplyActs(state, t).goodbye
  ) {
    const askedNow = qualifyFieldsAskedInText(state, t);
    if (askedNow.includes('budget') && !askedNow.includes('period')) {
      return {
        ok: false,
        blocked: true,
        error: 'period_required',
        agentInstruction:
          'Stay length is still missing. Ask how long they plan to stay before budget or catalog. Do not list catalog options in this reply.',
      };
    }
  }

  if (
    nextMissingQualifyNoticeKey(state) === 'ask_period'
    && !state.extras?.tenantIssue
    && state.category !== 'non_target'
    && state.activeScenario !== 'non_target'
    && state.activeScenario !== 'short_term'
    && !state.extras?.qualifyFlexOffer
    && !classifiedBotReplyActs(state, t).shortTermNotice
    && !classifiedBotReplyActs(state, t).postponedNotice
    && !classifiedBotReplyActs(state, t).goodbye
  ) {
    const asksPeriod = qualifyFieldsAskedInText(state, t).includes('period');
    const handoffNotice = classifiedBotReplyActs(state, t).handoff;
    const alreadyAskedPeriod = lastAskedMissingQualifyFields(state).includes('period');
    const offersCatalog = replyShowsCatalog(t)
      || classifiedBotReplyActs(state, t).offersCatalog
      || classifiedBotReplyActs(state, t).showedCatalog;
    if ((!asksPeriod && !handoffNotice && !alreadyAskedPeriod) || offersCatalog) {
      return {
        ok: false,
        blocked: true,
        error: 'period_required',
        agentInstruction:
          'Stay length is still missing. Ask how long they plan to stay before type, budget, or catalog. Do not list catalog options in this reply.',
      };
    }
  }

  const hasType = Boolean(state.apartmentType)
    || (Array.isArray(state.types) && state.types.length > 0)
    || isCatalogUnitConfirmed(state);
  if (
    !hasType
    && nextMissingQualifyNoticeKey(state) !== 'ask_move_in'
    && !state.extras?.tenantIssue
    && state.category !== 'non_target'
    && state.activeScenario !== 'non_target'
    && state.activeScenario !== 'short_term'
    && !state.extras?.qualifyFlexOffer
    && !classifiedBotReplyActs(state, t).shortTermNotice
    && !classifiedBotReplyActs(state, t).postponedNotice
    && !classifiedBotReplyActs(state, t).goodbye
  ) {
    const askedNow = qualifyFieldsAskedInText(state, t);
    const asksType = askedNow.includes('type');
    const asksBudget = askedNow.includes('budget');
    if (asksBudget && !asksType) {
      return {
        ok: false,
        blocked: true,
        error: 'type_required',
        agentInstruction:
          'Housing type is still missing. Ask the type before budget or catalog.',
      };
    }
  }

  if (
    !state.extras?.qualifyFlexOffer
    && !/\/tproduct\//i.test(t)
    && !classifiedBotReplyActs(state, t).postponedNotice
    && !classifiedBotReplyActs(state, t).goodbye
    && qualifyFieldsAskedInText(state, t).length > 2
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'qualify_fields_packed',
      agentInstruction:
        'Ask the next missing qualify field and at most one other still-unknown field. Maximum two qualify fields in one message, even if there is only one question mark. Do not list move-in, stay, type and budget together.',
    };
  }

  const n = Number(runtime?.lastSearchCount);
  const lastSearchLinks = Array.isArray(runtime?.lastSearchLinks) ? runtime.lastSearchLinks : [];
  const searchJustRan = Boolean(runtime?.searchedThisTurn) || (Number.isFinite(n) && n > 0);

  const stayMissingForLinks = !(Number(state.period) > 0)
    && !state.extras?.qualifyFlexOffer
    && state.activeScenario !== 'short_term'
    && state.category !== 'short_term';
  const catalog = loadOfferApartments(state?.extras?.portalId);
  if (catalog.length) {
    const allowed = new Set(
      [
        ...(Array.isArray(runtime?.lastSearchLinks) ? runtime.lastSearchLinks : []),
        ...(Array.isArray(state?.shownLinks) ? state.shownLinks : []),
      ].map((link) => normalizeCatalogLink(link)).filter(Boolean),
    );
    const unknown = extractHttpUrls(t).filter((raw) => {
      const url = normalizeCatalogLink(raw);
      const ids = extractApartmentIdsFromUrl(raw);
      if (!ids.length) return false;
      if (allowed.has(url)) return false;
      return !ids.some((id) => catalog.some((item) => Number(item.uid || item.apartmentId) === Number(id)));
    });
    if (unknown.length) {
      return {
        ok: false,
        blocked: true,
        error: 'unknown_catalog_link',
        agentInstruction:
          `Use only links from the latest search_apartments or get_apartment_by_unit_number result. Unknown catalog links: ${unknown.join(' ')}`,
      };
    }
  }

  if (searchJustRan && Number(n) > 0 && lastSearchLinks.length && !stayMissingForLinks) {
    const answerIds = new Set();
    const urls = extractHttpUrls(t);
    for (const raw of urls) {
      for (const id of extractApartmentIdsFromUrl(raw)) answerIds.add(id);
    }
    const missing = lastSearchLinks.filter((link) => {
      const ids = extractApartmentIdsFromUrl(link);
      if (ids.length) return ids.some((id) => !answerIds.has(id));
      return !String(t).includes(link);
    });
    if (missing.length) {
      return {
        ok: false,
        blocked: true,
        error: 'links_required',
        agentInstruction:
          `List every returned option in make_answer. N=${n}. Missing links: ${missing.join(' ')}`,
      };
    }
  }

  const count = Number.isFinite(n)
    ? n
    : (lastSearchLinks.length === 1 && searchJustRan ? 1 : null);
  if (count === 1 && classifiedBotReplyActs(state, t).pluralOptions) {
    return {
      ok: false,
      blocked: true,
      error: 'plural_when_one',
      agentInstruction: 'Search returned one option. Describe it as one option, not several.',
    };
  }

  if (oobGapMentioned) {
    state.extras.oobGapTold = true;
  }

  if (
    (state.shownLinks || []).length
    && !searchJustRan
    && replyShowsCatalog(t)
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'catalog_repeat',
      agentInstruction:
        'Catalog options are already shown. Answer the client question about those options, including price, sharing, or availability. Do not list the same catalog links again unless a new search ran this turn.',
    };
  }

  if (
    state.extras?.shownCatalogPriceAskedThisTurn
    && (state.shownLinks || []).length
    && !shownCatalogReplyHasPrice(state, t)
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'shown_catalog_price_required',
      agentInstruction:
        'The client asked about a shown price or restated the saved budget. Answer with the prices of the already shown options and the saved budget. Do not search again and do not repeat the same catalog links.',
    };
  }

  return { ok: true, text: t };
}
