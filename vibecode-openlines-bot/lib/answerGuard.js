import { wantsBookingHandoff, wantsOperator } from './reply.js';
import { isCatalogUnitConfirmed, looksLikeShortTermNotice, namedUnitFromDialog } from './scenarios.js';
import { emptySearchAnswerMatchesProbe, emptySearchHandoffDue, extractApartmentIdsFromUrl, upcomingClientMoveInDate } from './searchApartment.js';
import { apartmentTypeFromRooms, isSharingSearchIntent } from './types.js';

const BOT_SELF_BOOK_RE =
  /(?:would you like me to|shall i|can i|let me|i('?ll| will| can)|we can)\s+(?:proceed with (?:the )?book|book(?:ing)?(?:\s+(?:it|this|for you))?|arrange (?:the )?(?:book|view)|handle (?:the )?book)|proceed with the booking for you|я\s+(?:могу\s+)?(?:оформ|провед|заброн)|оформить\s+бронь\s+за\s+вас|провести\s+бронирован/i;

const PLURAL_OPTIONS_RE =
  /\b(several|a few|some|multiple|a couple of)\s+(options?|variants?|apartments?|rooms?|units?)\b/i;
const PLURAL_OPTIONS_RU_RE =
  /(^|[^\p{L}\p{N}])(несколько|пара|ряд)\s+(вариант\w*|опци\w*|квартир\w*|комнат\w*)/iu;

const WAIT_PHRASE_RE =
  /one moment|please wait|подождите|секунд[уы](?:\s+пожалуйста)?|минутк[ау]|одну\s+минуту|момент|hang on|one sec|сейчас (посмотрю|найду|проверю)|i('?ll| will) look|checking.{0,40}(moment|you)|wait a (moment|sec)/i;

const FALSE_FIT_RE =
  /(?:да[, ]+)?(?:вы\s+)?можете заехать|you can (?:check[\s-]?in|move-?in)|подходит(?:\s+ли)?(?:\s+вам)?(?:\s+эт\w*)?(?:\s+дата|\s+заезд)?|fits your (?:date|move)|available for your (?:requested )?date|да,\s*вы можете/i;

const FALSE_FIT_NEG_RE =
  /не\s+подходит|не\s+доступ|not (?:available|fit)|cannot check in|won'?t fit|outside the|beyond the|только с|only (?:from|after)/i;

const FALSE_PERIOD_CLAIM_RE =
  /(?:срок|period|stay).{0,24}подходит|подходит.{0,24}(?:срок|месяц|period)|fits.{0,24}(?:\d+\s*)?months?|(?:can|може[тм]).{0,36}(?:\d+\s*)?(?:months?|мес)|available for (?:your )?(?:\d+\s*)?months?|этот срок (?:вам )?подходит|срок аренды подходит/i;

const AREA_ASK_RE =
  /(?:what|which)\s+(?:area|district|neighbourhood|neighborhood)|preferred area|какой\s+район|в каком районе|какой район (?:вас )?интересу|where (?:do you|would you).{0,20}(?:live|stay|prefer)|which district/i;

const GOODBYE_RE =
  /хорошего дня|всего доброго|до свидания|спасибо за обращение|спасибо за интерес|have a (great|nice|good) day|thank you for (reaching|contacting|your interest)|goodbye|all the best|приятного дня|多謝你的興趣/i;

const POSTPONED_NOTICE_RE =
  /бронирован\p{L}*\s+становится\s+доступн|booking becomes available|можете ли заехать раньше|can you move in before|максимум за\s*3-4\s*месяц|2–3\s*недел/iu;

const EMPTY_SEARCH_EXPLAIN_RE =
  /не\s+нашёл|не\s+нашел|не\s+нашл|нет\s+(?:подход|свободн|вариант)|(?:don'?t|do not)\s+have\s+(?:any\s+)?(?:apartments?|options?|units?)|no (?:matching |suitable |available |more )?options?|couldn'?t find|could not find|nothing (?:available|matched|found)|no apartments?\b|по\s+этим\s+(?:параметр|фильтр)|for (?:your |these )?filters|at (?:your )?budget|на\s+ваш\s+бюджет|сейчас нет|currently (?:no|not)|unavailable for|minimum (?:price|in (?:our |the )?catalog)|каталог\w*\s+минимум|минимум\s+в\s+каталог|already (?:sent|shared|offered)|уже (?:отправ|показ)/i;

const ROOM_PUSH_RE =
  /\bshared\s+apartment\b|\bsharing\b|\bsingle\s*room\b|\bensuite(?:\s+room)?\b|look(?:ing)? for a room|room in a (?:shared|coliving)|комнат[ауы]\s+в\s+(?:шеринг|sharing)|совместн\w*\s+квартир|подселен/i;

const OVER_BUDGET_CAPTION_RE =
  /i can offer .{0,48}above|могу предложить.{0,48}выше бюджет|可以提供稍高於預算/i;
const OFFER_CAPTION_RE = {
  budget: OVER_BUDGET_CAPTION_RE,
  period: /i can offer .{0,64}(?:stay|month)|могу предложить.{0,64}срок|可以提供.{0,32}租期/i,
  move_in: /i can offer .{0,64}(?:date|move-in)|могу предложить.{0,64}дат|可以提供.{0,32}入住/i,
  type: /i can offer .{0,64}type|могу предложить.{0,64}тип|可以提供.{0,32}類型/i,
};

const REASK_PATTERNS = [
  {
    field: 'period',
    has: (s) => Number(s.period) > 0,
    re: /how long|how many months|на какой срок|на сколько\s+(?:месяц|мес)|срок аренд|how long (are you|do you).*(stay|rent)|duration of (your )?stay|confirm.{0,20}(?:period|stay|срок)|подтверд\w*.{0,20}срок/i,
  },
  {
    field: 'budget',
    has: (s) => Number(s.budget) > 0,
    re: /what('?s| is) your (monthly )?budget|какой\s+у\s+вас\s+бюджет|бюджет в месяц|how much.*(pay|spend)|confirm.{0,20}budget|подтверд\w*.{0,20}бюджет/i,
  },
  {
    field: 'move_in',
    has: (s) => Boolean(s.routingMoveInDate || s.savedMoveInDate || s.extras?.days_to_checkin != null),
    re: /when (would you|do you|are you).*(check in|move in)|когда.*(заезд|заехать|переезд)|(?<!different |another |later |earlier |other |new |смен\w* |друг\w* )move-?in date|(?<!друг\w* |смен\w* )дата заезда|confirm.{0,24}(?:move-?in|check-?in|date)|подтверд\w*.{0,24}(?:заезд|дат)|exact date|which day|what day|specify.{0,48}(?:date|day)|точн\w*\s+дат|какой день/i,
  },
  {
    field: 'type',
    has: (s) => Boolean(s.apartmentType) || (Array.isArray(s.types) && s.types.length > 0),
    re: /what (?:type|kind) of (?:apartment|flat|unit|housing)|which (?:apartment )?type|studio or|1\s*br or|какой\s+тип|какой\s+вариант\s+жиль|студия или|сколько\s+комнат|1\s*или\s*2\s*спальн|confirm.{0,20}type|подтверд\w*.{0,20}тип/i,
  },
  {
    field: 'residents',
    has: (s) => Boolean(s.residents),
    re: /how many (?:people|persons|guests|residents)|who will (?:stay|live)|сколько\s+человек|кто\s+будет\s+прожив|на\s+сколько\s+человек|confirm.{0,20}residents|подтверд\w*.{0,20}(?:жильц|человек)/i,
  },
  {
    field: 'unit',
    has: (s) => Boolean(s.unitNumber),
    re: / wh(?:at|ich) unit|unit number|какой\s+(?:номер\s+)?(?:юнит|unit|объект)|номер\s+юнит|which apartment (?:number|code)|confirm.{0,20}unit|подтверд\w*.{0,20}(?:юнит|объект)/i,
  },
  {
    field: 'area',
    has: (s) => Array.isArray(s.area) && s.area.length > 0,
    re: /(?:what|which)\s+(?:area|district)|preferred area|какой\s+район|в каком районе|confirm.{0,20}(?:area|district|район)|подтверд\w*.{0,20}район/i,
  },
];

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
  const roomIntent = (state.types || []).some((t) => Number(t) === 10 || Number(t) === 11)
    || isSharingSearchIntent(state);
  if (roomIntent) return false;
  const budget = Number(state.budget);
  const min = Number(state.extras?.catalogMinPrice);
  return budget > 0 && min > 0 && budget < min;
}

/**
 * Client-facing sharing / coliving question after the apartment ladder.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeOobSharingAsk(text) {
  return /coliving|co-living|sharing|shared apartment|room in a|single room|ensuite|коливинг|шеринг|комнат/i.test(
    String(text || ''),
  );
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
 * Block early leave while out_of_budget ladder is incomplete.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {null|{ ok: false, blocked: true, error: string, agentInstruction: string }}
 */
export function oobLeaveGate(state) {
  const oob = state.activeScenario === 'out_of_budget' || state.category === 'out_of_budget';
  if (!oob) return null;
  const lines = Array.isArray(state.transcript) ? state.transcript : [];
  let lastUser = '';
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (String(lines[i]).startsWith('User: ')) {
      lastUser = String(lines[i]).slice(6);
      break;
    }
  }
  if (wantsOperator(lastUser)) return null;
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
  void leaveReason;
  const sharing = state.activeScenario === 'sharing' || state.category === 'sharing';
  if (!sharing) return null;
  // Same leave rules as private_apartment: handoffSearchGate / operator intent — not early specialist.
  return null;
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
  const lines = Array.isArray(state.transcript) ? state.transcript : [];
  let lastUser = '';
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (String(lines[i]).startsWith('User: ')) {
      lastUser = String(lines[i]).slice(6);
      break;
    }
  }
  if (wantsOperator(lastUser) || wantsBookingHandoff(lastUser)) return null;
  if (
    /\b(other|another)\s+(unit|option|apartment|room|variant)|друг(ой|ие|ую)\s+вариант|альтернатив|другие вариант|else\s+(please|options?)/i
      .test(lastUser)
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
export function hasFalseFitClaim(text) {
  const parts = String(text || '').split(/(?<=[.!?…])(?:\s+|$)/).filter(Boolean);
  const chunks = parts.length ? parts : [String(text || '')];
  return chunks.some((s) => FALSE_FIT_RE.test(s) && !FALSE_FIT_NEG_RE.test(s));
}

/**
 * False “stay/period fits” claim when periodSupported=false.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function hasFalsePeriodClaim(text) {
  const parts = String(text || '').split(/(?<=[.!?…])(?:\s+|$)/).filter(Boolean);
  const chunks = parts.length ? parts : [String(text || '')];
  return chunks.some((s) => FALSE_PERIOD_CLAIM_RE.test(s) && !FALSE_FIT_NEG_RE.test(s));
}

/**
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeGoodbye(text) {
  return GOODBYE_RE.test(String(text || ''));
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

export { looksLikeOfferReject, hasOfferRejectReason } from './reply.js';

/**
 * Non-target leave requires a goodbye already sent this turn or just before.
 *
 * @param {import('./state.js').DialogState} state
 * @param {{ pendingAnswers?: string[] }|null|undefined} runtime
 * @returns {null|{ ok: false, blocked: true, error: string, agentInstruction: string }}
 */
export function nonTargetGoodbyeGate(state, runtime = null) {
  const nt = state.activeScenario === 'non_target' || state.category === 'non_target';
  if (!nt) return null;
  const pending = (runtime?.pendingAnswers || []).join('\n');
  if (looksLikeGoodbye(pending)) return null;
  const lines = Array.isArray(state.transcript) ? state.transcript : [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = String(lines[i] || '');
    if (line.startsWith('Bot: ') && looksLikeGoodbye(line.slice(5))) return null;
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
export function explicitLanguageSwitch(text) {
  const t = String(text || '');
  if (/(?:english\s+please|in\s+english|speak\s+english|switch to english|на английск)/i.test(t)) {
    return 'en';
  }
  if (/(?:на\s+русском|по[- ]?русски|russian\s+please|speak\s+russian|switch to russian)/i.test(t)) {
    return 'ru';
  }
  if (
    /(?:cantonese|in\s+cantonese|speak\s+cantonese|switch to cantonese|广东话|廣東話|粤语|粵語|用中文|繁體中文|中文\s*please)/i.test(
      t,
    )
  ) {
    return 'yue';
  }
  return null;
}

/**
 * Client-facing reply that only asks to wait, with no options/action.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isWaitOnlyReply(text) {
  const t = String(text || '').trim();
  if (!t || /https?:\/\//i.test(t) || t.length >= 120) return false;
  if (!WAIT_PHRASE_RE.test(t)) return false;
  const stripped = t.replace(WAIT_PHRASE_RE, '').replace(/[.!,…?\s]+/g, '').trim();
  return stripped.length < 8;
}

/**
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @returns {string|null}
 */
export function detectKnownFieldReask(state, text) {
  const t = String(text || '');
  if (!t.includes('?') && !/[?？]/.test(t)) return null;
  for (const row of REASK_PATTERNS) {
    if (row.has(state) && row.re.test(t)) return row.field;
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
 * @param {{ budget?: boolean, period?: boolean, move_in?: boolean, type?: boolean }|null|undefined} slotsBefore
 * @param {{ budget?: boolean, period?: boolean, move_in?: boolean, type?: boolean }|null|undefined} slotsAfter
 * @returns {boolean}
 */
export function unansweredQualifyFlexDue(state, userTurns, slotsBefore, slotsAfter) {
  if (Number(userTurns) < 2) return false;
  const scenario = String(state?.activeScenario || state?.category || '');
  if (['non_target', 'short_term', 'postponed', 'ejari', 'corporate_accommodation'].includes(scenario)) {
    return false;
  }
  if (state?.unitNumber || isCatalogUnitConfirmed(state)) return false;
  if (!upcomingClientMoveInDate(state?.routingMoveInDate || state?.savedMoveInDate)) return false;
  if (countMissingCoreQualify(state) <= 0 && (state?.apartmentType || (state?.types || []).length)) {
    return false;
  }
  if (state?.extras?.qualifyRefused) return false;
  const botAsked = Boolean(state?.extras?.qualifyAsked)
    || (Array.isArray(state?.transcript) && state.transcript.some((line) => String(line).startsWith('Bot: ')));
  if (!botAsked) return false;
  const before = slotsBefore || {};
  const after = slotsAfter || {};
  const filled = ['move_in', 'period', 'budget', 'type'].some((key) => !before[key] && after[key]);
  return !filled;
}

/**
 * Explicit refusal to name a still-missing qualify field.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeQualifyRefusal(text) {
  const t = String(text || '').trim().replace(/[.!?…,;:]+$/u, '').trim();
  if (!t) return false;
  return (
    /^(?:i\s+)?(?:don['’]?t|do not)\s+know$/iu.test(t)
    || /^(?:i\s+)?(?:won['’]?t|will not|prefer not to|rather not)\s+(?:say|tell|share)$/iu.test(t)
    || /^(?:not sure|no idea|skip(?:\s+this)?)$/iu.test(t)
    || /^(?:не\s+знаю|не\s+скажу|не\s+буду\s+(?:говорить|называть)|без\s+понятия)$/iu.test(t)
    || /^(?:不知道|唔知|唔想講)$/u.test(t)
  );
}

/**
 * After the bot asked, an explicit refusal must stop re-asks and budget-less flex search.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @returns {boolean}
 */
export function qualifyRefusalDue(state, text) {
  if (!looksLikeQualifyRefusal(text)) return false;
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
export function looksLikeImageMention(text) {
  const t = String(text || '');
  if (/\b(?:send|show|share)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+)?(?:photo|picture|image|pic)/i.test(t)) {
    return false;
  }
  return (
    /\b(?:i\s+)?(?:sent|send|attached|uploaded)\b.{0,24}\b(photo|photos|picture|pictures|image|images|screenshot|pic|pics)\b/i.test(t)
    || /(?:^|[^\p{L}\p{N}])(?:отправил\p{L}*|прикрепил\p{L}*|скинул\p{L}*).{0,24}(?:фото|картинк\p{L}*|изображен\p{L}*|скрин\p{L}*)/iu.test(t)
    || /\[\s*image\s*\]|attached (?:a |an )?(?:photo|image|picture)/i.test(t)
    || /^(?:photo|picture|image|screenshot|фото)[\s!.]*$/i.test(t)
  );
}

/**
 * Non-catalog URLs only (Instagram / site dump) with little free text.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeNonCatalogLinkDump(text) {
  const t = String(text || '').trim();
  const urls = t.match(/https?:\/\/[^\s)\]]+/gi) || [];
  if (!urls.length) return false;
  const allForeign = urls.every((u) => !/colife\.(?:hk|ae)|\/tproduct\//i.test(u));
  if (!allForeign) return false;
  const rest = t.replace(/https?:\/\/[^\s)\]]+/gi, ' ').replace(/\s+/g, ' ').trim();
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
  if (lang === 'yue') return cjk < 2 && (lat >= 8 || cyr >= 5);
  if (lang === 'en') return lat < 3 && (cyr >= 5 || cjk >= 4);
  return false;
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
 * Client caption when the first batch is only options above the requested budget.
 *
 * @param {import('./state.js').DialogState} state
 * @param {number} count
 * @returns {string}
 */
export function overBudgetOfferCaption(state, count) {
  const many = Number(count) !== 1;
  if (state?.language === 'ru') {
    return many
      ? 'Могу предложить варианты немного выше бюджета. Ниже цена и короткое описание. Как вам такие варианты?'
      : 'Могу предложить варианты немного выше бюджета. Ниже цена и короткое описание. Как вам такой вариант?';
  }
  if (state?.language === 'yue') {
    return many
      ? '可以提供稍高於預算的選擇。以下是價錢和簡短介紹。這些選擇可以嗎？'
      : '可以提供稍高於預算的選擇。以下是價錢和簡短介紹。這個選擇可以嗎？';
  }
  return many
    ? 'I can offer options slightly above your budget. Below are the price and a short description. How do these options look to you?'
    : 'I can offer an option slightly above your budget. Below are the price and a short description. How does this option look to you?';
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
 * @returns {'period'|'move_in'|'type'|'budget'|null}
 */
export function catalogOfferCaptionKind(state, runtime) {
  const shown = Number(runtime?.lastSearchCount) || (runtime?.lastSearchApartments || []).length;
  if (!(shown > 0)) return null;
  const offered = String(state?.extras?.emptySearchOffered?.kind || '');
  if (offered === 'period' || offered === 'move_in' || offered === 'type' || offered === 'budget') {
    return offered;
  }
  if (searchBatchAllAboveBudget(state, runtime)) return 'budget';
  return null;
}

/**
 * Client caption for closest stay/date/type/budget alternatives.
 *
 * @param {import('./state.js').DialogState} state
 * @param {'period'|'move_in'|'type'|'budget'} kind
 * @param {number} count
 * @returns {string}
 */
export function catalogOfferCaption(state, kind, count) {
  if (kind === 'budget') return overBudgetOfferCaption(state, count);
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
 * Ensure the client reply opens with the closest-offer caption.
 *
 * @param {string} text
 * @param {import('./state.js').DialogState} state
 * @param {{ lastSearchApartments?: object[], lastSearchCount?: number }|null|undefined} runtime
 * @returns {string}
 */
export function ensureCatalogOfferCaption(text, state, runtime) {
  const body = String(text || '').trim();
  const kind = catalogOfferCaptionKind(state, runtime);
  if (!kind) return body;
  if (OFFER_CAPTION_RE[kind]?.test(body)) return body;
  const count = Number(runtime?.lastSearchCount) || (runtime?.lastSearchApartments || []).length;
  return `${catalogOfferCaption(state, kind, count)}\n${body}`.trim();
}

/**
 * Harden client-facing make_answer.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @param {{ searchedThisTurn?: boolean, lastSearchCount?: number, lastSearchApartments?: object[], emptySearchLadderDone?: boolean, lastSearchResult?: { apartments?: object[] } }|null|undefined} runtime
 * @returns {{ ok: true, text: string }|{ ok: false, blocked: true, error: string, agentInstruction: string }}
 */
export function guardMakeAnswer(state, text, runtime = null) {
  let t = String(text || '').trim();
  if (!t) {
    return {
      ok: false,
      blocked: true,
      error: 'empty_answer',
      agentInstruction: 'make_answer text is empty. Send a concrete client reply.',
    };
  }

  if (isWaitOnlyReply(t)) {
    return {
      ok: false,
      blocked: true,
      error: 'wait_without_action',
      agentInstruction:
        'Do not tell the client to wait. Call search_apartments / get_apartment / the next script step and send a concrete reply with options or the next question.',
    };
  }

  if (BOT_SELF_BOOK_RE.test(t)) {
    return {
      ok: false,
      blocked: true,
      error: 'bot_self_book',
      agentInstruction:
        'Never offer to book/view yourself. Call leave_chat and send skill:client_notices#handoff (terminal A). Operator handles booking.',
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

  t = ensureCatalogOfferCaption(t, state, runtime);

  if (
    /already booked|is (?:already )?booked|unit .{0,40}(?:booked|unavailable)|забронирован|юнит .{0,40}недоступ/i.test(t)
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
    looksLikeShortTermNotice(t)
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
    && POSTPONED_NOTICE_RE.test(t)
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'postponed_notice_repeat',
      agentInstruction:
        'postponed notice already sent. Do NOT repeat skill:client_notices#postponed. Follow scenario step 6: if client refuses earlier move-in («нет») — skill:client_notices#postponed_goodbye + leave_chat / terminal A (handoff). If client accepts earlier date — exit to Main. If asks price only — say prices cannot be predicted yet (no goodbye). If client insists on early booking and also asks price — explain booking first, then price (no goodbye).',
    };
  }

  if (state.extras?.tenantIssue || state.extras?.housingBreakageHint) {
    if (
      /(?:заезд|заехать|дата заезда|move-?in|check-?in|бюджет|budget|на какой срок|how long|how many months|продолжим подбор|подбер)/i.test(t)
    ) {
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
  if (quote?.fitsMoveIn === false && hasFalseFitClaim(t)) {
    return {
      ok: false,
      blocked: true,
      error: 'unit_fit_false_claim',
      agentInstruction:
        `Do not say the unit fits. fitsMoveIn=false (availableFrom ${quote.availableFrom || '?'}`
        + `${quote.maxMoveIn ? `, maxMoveIn ${quote.maxMoveIn}` : ''}). State that the date does not fit and offer another date in the window or other units.`,
    };
  }

  if (quote?.periodSupported === false && (hasFalsePeriodClaim(t) || hasFalseFitClaim(t))) {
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

  if (AREA_ASK_RE.test(t) && (/[?？]/.test(t) || /уточните|подскажите|please tell|could you/i.test(t))) {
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
      || /подходящ\p{L}*\s+вариант|вот\s+(?:подходящ\p{L}*\s+)?вариант|here(?:'s| is) (?:a |an |one )?option|found (?:a |an )?(?:studio|apartment|unit)|рекомендую\s+(?:студи|квартир|вариант)/iu.test(
        t,
      );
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
    && ROOM_PUSH_RE.test(t)
    && !oobSharingAskDue(state)
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'apartment_only_no_room',
      agentInstruction:
        'Client asked for a whole apartment (not a room). Do not suggest sharing/room. After empty search: if catalog already returned closest apartment options, list them and say how stay/date/type/price differs. Keep apartment, not room.',
    };
  }

  const emptyExplained = EMPTY_SEARCH_EXPLAIN_RE.test(t) || oobGapMentioned;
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
    && /[?？]/.test(t)
    && /(budget|бюджет|type|тип|move-?in|заезд|stay|срок|area|район|raise|увелич|change|смен)/i.test(t)
    && !/(specialist|operator|manager|специалист|оператор|менеджер|connect)/i.test(t)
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
    && !(oobSharingAskDue(state) && looksLikeOobSharingAsk(t))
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
    && !emptySearchAnswerMatchesProbe(t, state.extras.emptySearchProbe)
    && !(oobSharingAskDue(state) && looksLikeOobSharingAsk(t))
  ) {
    const probe = state.extras.emptySearchProbe;
    return {
      ok: false,
      blocked: true,
      error: 'empty_search_probe_required',
      agentInstruction: oobSharingAskDue(state)
        ? 'Apartment types are exhausted and budget is below the general catalog minimum. Say apartments/studios do not fit, then ask ONE question about a coliving room. Do not hand off yet.'
        : (probe?.kind
          ? 'Ask only the catalog-proven flex from the last search_apartments result. Do not propose a change that search did not already confirm.'
          : 'No catalog change opens options. Say once that nothing fits and hand off. Do not ask another flex.'),
    };
  }

  const reask = detectKnownFieldReask(state, t);
  if (reask) {
    const shortTermPeriodAsk = reask === 'period' && state.activeScenario === 'short_term';
    const flexAfterEmpty = Boolean(state.extras?.lastSearchNotFound)
      && ['budget', 'move_in', 'period', 'type'].includes(reask)
      && /increase|raise|higher|adjust|увелич|поднят|выше|гибк|flex|different|another|later|earlier|other|change|смен|измен|друг(ой|ая|ое|ие)|позднее|раньше|move in by|заехать к|заезд до|that (?:date|stay|type)|такой срок|эта дата|этот тип/i.test(
        t,
      );
    const offeredKind = String(state.extras?.emptySearchOffered?.kind || '');
    const flexAfterOffer = Boolean(offeredKind)
      && (
        (reask === 'period' && offeredKind === 'period')
        || (reask === 'move_in' && offeredKind === 'move_in')
        || (reask === 'type' && offeredKind === 'type')
        || (reask === 'budget' && offeredKind === 'budget')
      );
    if (!shortTermPeriodAsk && !flexAfterEmpty && !flexAfterOffer) {
      return {
        ok: false,
        blocked: true,
        error: 'reask_known_field',
        agentInstruction:
          `Do not ask for ${reask} — it is already set in Dialog state. Keep answering the client's question. Proceed with search/quote or ask remaining missing fields, maximum two questions.`,
      };
    }
  }

  if (
    nextMissingQualifyNoticeKey(state) === 'ask_move_in'
    && !state.extras?.tenantIssue
    && !state.extras?.housingBreakageHint
    && state.category !== 'non_target'
    && state.activeScenario !== 'non_target'
    && state.activeScenario !== 'short_term'
    && !state.extras?.qualifyFlexOffer
    && !looksLikeShortTermNotice(t)
    && !POSTPONED_NOTICE_RE.test(t)
    && !GOODBYE_RE.test(t)
  ) {
    const moveInAskRe = REASK_PATTERNS.find((row) => row.field === 'move_in')?.re;
    const asksMoveIn = Boolean(moveInAskRe?.test(t))
      || /when exactly|когда именно|planned move-in|планируем\w*\s+заезд/i.test(t);
    const handoffNotice = /передаю вас|connect(?:ing)? you (?:to|with)|специалист|менеджер|operator|specialist|manager/i.test(t);
    if (!asksMoveIn && !handoffNotice) {
      return {
        ok: false,
        blocked: true,
        error: 'move_in_required',
        agentInstruction:
          'Move-in is still missing. Ask the exact move-in day before stay length, type, budget, or catalog. A vague month without a day is not a date.',
      };
    }
  }

  if (
    nextMissingQualifyNoticeKey(state) === 'ask_period'
    && !state.extras?.tenantIssue
    && !state.extras?.housingBreakageHint
    && state.category !== 'non_target'
    && state.activeScenario !== 'non_target'
    && state.activeScenario !== 'short_term'
    && !state.extras?.qualifyFlexOffer
    && !looksLikeShortTermNotice(t)
    && !POSTPONED_NOTICE_RE.test(t)
    && !GOODBYE_RE.test(t)
  ) {
    const periodAskRe = REASK_PATTERNS.find((row) => row.field === 'period')?.re;
    const asksPeriod = Boolean(periodAskRe?.test(t))
      || /for how long|how long|на какой срок|срок аренд/i.test(t);
    const handoffNotice = /передаю вас|connect(?:ing)? you (?:to|with)|специалист|менеджер|operator|specialist|manager/i.test(t);
    if (!asksPeriod && !handoffNotice) {
      return {
        ok: false,
        blocked: true,
        error: 'period_required',
        agentInstruction:
          'Stay length is still missing. Ask how long they plan to stay before type, budget, or catalog.',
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
    && !state.extras?.housingBreakageHint
    && state.category !== 'non_target'
    && state.activeScenario !== 'non_target'
    && state.activeScenario !== 'short_term'
    && !state.extras?.qualifyFlexOffer
    && !looksLikeShortTermNotice(t)
    && !POSTPONED_NOTICE_RE.test(t)
    && !GOODBYE_RE.test(t)
  ) {
    const typeAskRe = REASK_PATTERNS.find((row) => row.field === 'type')?.re;
    const budgetAskRe = REASK_PATTERNS.find((row) => row.field === 'budget')?.re;
    const asksType = Boolean(typeAskRe?.test(t))
      || /type of (?:accommodation|housing)|housing type|тип жиль/i.test(t);
    const asksBudget = Boolean(budgetAskRe?.test(t))
      || /monthly budget|what is your budget|какой.{0,20}бюджет/i.test(t);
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

  const n = Number(runtime?.lastSearchCount);
  const lastSearchLinks = Array.isArray(runtime?.lastSearchLinks) ? runtime.lastSearchLinks : [];
  const searchJustRan = Boolean(runtime?.searchedThisTurn) || (Number.isFinite(n) && n > 0);

  if (searchJustRan && Number(n) > 0 && lastSearchLinks.length) {
    const answerIds = new Set();
    const urls = String(t).match(/https?:\/\/[^\s)\]]+/g) || [];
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
  if (count === 1 && (PLURAL_OPTIONS_RE.test(t) || PLURAL_OPTIONS_RU_RE.test(t))) {
    t = t
      .replace(PLURAL_OPTIONS_RE, 'an option')
      .replace(PLURAL_OPTIONS_RU_RE, '$1один вариант');
  }

  if (oobGapMentioned) {
    state.extras.oobGapTold = true;
  }

  return { ok: true, text: t };
}
