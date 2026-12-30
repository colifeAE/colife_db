const ALLOWED_LANGUAGE_SWITCH = new Set(['en', 'ru', 'yue']);
const ALLOWED_KB_QUESTIONS = new Set(['long_stay', 'whatsapp', 'discount']);

/**
 * @returns {{
 *   wantsOperator: boolean,
 *   wantsBooking: boolean,
 *   wantsEnd: boolean,
 *   offerReject: boolean,
 *   offerRejectReason: boolean,
 *   affirmative: boolean,
 *   negative: boolean,
 *   qualifyRefusal: boolean,
 *   moreOptions: boolean,
 *   allOptions: boolean,
 *   areaFlexible: boolean,
 *   imageMention: boolean,
 *   greetingOnly: boolean,
 *   languageSwitch: 'en'|'ru'|'yue'|null,
 *   kbQuestion: 'long_stay'|'whatsapp'|'discount'|null,
 *   flexAccept: boolean,
 *   flexReject: boolean,
 *   sharingAccept: boolean,
 * }}
 */
export function emptyClientIntent() {
  return {
    wantsOperator: false,
    wantsBooking: false,
    wantsEnd: false,
    offerReject: false,
    offerRejectReason: false,
    affirmative: false,
    negative: false,
    qualifyRefusal: false,
    moreOptions: false,
    allOptions: false,
    areaFlexible: false,
    imageMention: false,
    greetingOnly: false,
    languageSwitch: null,
    kbQuestion: null,
    flexAccept: false,
    flexReject: false,
    sharingAccept: false,
  };
}

/**
 * Amount named in a shown-catalog question about a housing type, or null.
 *
 * @param {string|null|undefined} text
 * @returns {number|null}
 */
export function shownTypePriceAskAmount(text) {
  const t = String(text || '');
  if (!/\?/.test(t)) return null;
  if (
    !/\b(?:studio|apartment|flat|room|1\s*br|2\s*br|3\s*br)\b/i.test(t)
    && !/студи|квартир|комнат/i.test(t)
    && !/開放式|單位|房間|房间/.test(t)
  ) {
    return null;
  }
  const hit = t.replace(/,/g, '').match(/(?:\$|hkd|hk\$)?\s*(\d{4,6})/i);
  if (!hit) return null;
  const amount = Number(hit[1]);
  return Number.isFinite(amount) && amount >= 1000 ? amount : null;
}

/**
 * Accept a model flag, including yes and a non-empty reason string.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function flagTrue(value) {
  if (value === true || value === 1) return true;
  if (value === false || value === 0 || value == null) return false;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (!normalized || normalized === 'false' || normalized === '0' || normalized === 'no') {
      return false;
    }
    return true;
  }
  return Boolean(value);
}

/**
 * Keep only known client-intent flags from the model payload.
 *
 * @param {object|null|undefined} raw
 * @returns {ReturnType<typeof emptyClientIntent>}
 */
export function normalizeClientIntent(raw) {
  const payload = raw && typeof raw === 'object' ? raw : {};
  const intent = emptyClientIntent();
  intent.wantsOperator = flagTrue(payload.wants_operator ?? payload.wantsOperator);
  intent.wantsBooking = flagTrue(payload.wants_booking ?? payload.wantsBooking);
  intent.wantsEnd = flagTrue(payload.wants_end ?? payload.wantsEnd) && !intent.wantsOperator;
  intent.offerReject = flagTrue(payload.offer_reject ?? payload.offerReject) && !intent.wantsOperator && !intent.wantsEnd;
  intent.offerRejectReason = flagTrue(payload.offer_reject_reason ?? payload.offerRejectReason);
  intent.affirmative = flagTrue(payload.affirmative);
  intent.negative = flagTrue(payload.negative) && !intent.affirmative;
  intent.qualifyRefusal = flagTrue(payload.qualify_refusal ?? payload.qualifyRefusal);
  intent.moreOptions = flagTrue(payload.more_options ?? payload.moreOptions);
  intent.allOptions = flagTrue(payload.all_options ?? payload.allOptions);
  intent.areaFlexible = flagTrue(payload.area_flexible ?? payload.areaFlexible);
  intent.imageMention = flagTrue(payload.image_mention ?? payload.imageMention);
  intent.greetingOnly = flagTrue(payload.greeting_only ?? payload.greetingOnly);
  const languageSwitch = String(payload.language_switch ?? payload.languageSwitch ?? '').toLowerCase();
  intent.languageSwitch = ALLOWED_LANGUAGE_SWITCH.has(languageSwitch) ? languageSwitch : null;
  const kbQuestion = String(payload.kb_question ?? payload.kbQuestion ?? '').toLowerCase();
  intent.kbQuestion = ALLOWED_KB_QUESTIONS.has(kbQuestion) ? kbQuestion : null;
  intent.flexAccept = flagTrue(payload.flex_accept ?? payload.flexAccept);
  intent.flexReject = flagTrue(payload.flex_reject ?? payload.flexReject);
  intent.sharingAccept = flagTrue(payload.sharing_accept ?? payload.sharingAccept);
  return intent;
}

/**
 * Save this turn's client intent and sticky catalog flags.
 *
 * @param {import('./state.js').DialogState} state
 * @param {ReturnType<typeof emptyClientIntent>|object|null|undefined} intent
 * @returns {void}
 */
export function applyClientIntent(state, intent) {
  if (!state) return;
  state.extras = state.extras || {};
  const next = normalizeClientIntent(intent);
  state.extras.clientIntent = next;
  if (next.areaFlexible) state.extras.areaFlexible = true;
  if (next.allOptions) state.extras.clientAskedAllOptions = true;
  if (next.moreOptions) state.extras.clientAskedMoreOptions = true;
}

/**
 * @param {import('./state.js').DialogState|null|undefined} state
 * @param {keyof ReturnType<typeof emptyClientIntent>} key
 * @returns {boolean}
 */
export function clientIntentFlag(state, key) {
  return Boolean(state?.extras?.clientIntent?.[key]);
}

/**
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {'en'|'ru'|'yue'|null}
 */
export function clientLanguageSwitch(state) {
  const value = state?.extras?.clientIntent?.languageSwitch;
  return ALLOWED_LANGUAGE_SWITCH.has(value) ? value : null;
}

/**
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {'long_stay'|'whatsapp'|'discount'|null}
 */
export function clientKbQuestion(state) {
  const value = state?.extras?.clientIntent?.kbQuestion;
  return ALLOWED_KB_QUESTIONS.has(value) ? value : null;
}
