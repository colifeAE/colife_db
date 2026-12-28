import { chatCompletions } from './vibe.js';
import { parseQualifyExtractPayload } from './qualifyExtract.js';

const ALLOWED_ASKED_FIELDS = ['move_in', 'period', 'type', 'budget', 'residents', 'unit', 'area'];
const CORE_ASKED_FIELDS = ['move_in', 'period', 'type', 'budget'];
const ALLOWED_OFFER_CAPTIONS = new Set(['budget', 'budget_mixed', 'period', 'move_in', 'type']);
const ALLOWED_FLEX_ASKS = new Set(['period', 'move_in', 'budget', 'type']);
const ALLOWED_KB_ANSWERS = new Set(['long_stay', 'whatsapp', 'discount']);

/** @type {((input: { text: string }) => Promise<unknown>|unknown)|null} */
let askedQualifyFieldsHook = null;

/**
 * @param {((input: { text: string }) => Promise<unknown>|unknown)|null} hook
 * @returns {void}
 */
export function setAskedQualifyFieldsTestHook(hook) {
  askedQualifyFieldsHook = hook;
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
 * @param {unknown} value
 * @returns {boolean}
 */
function flagTrue(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

/**
 * @returns {{
 *   waitOnly: boolean,
 *   selfBook: boolean,
 *   goodbye: boolean,
 *   areaAsk: boolean,
 *   shortTermNotice: boolean,
 *   postponedNotice: boolean,
 *   emptySearchExplain: boolean,
 *   offerCaption: string|null,
 *   oobSharingAsk: boolean,
 *   falseFit: boolean,
 *   falsePeriod: boolean,
 *   handoff: boolean,
 *   occupancyConfirm: boolean,
 *   roomPush: boolean,
 *   unitUnavailable: boolean,
 *   offersCatalog: boolean,
 *   showedCatalog: boolean,
 *   flexAsk: string|null,
 *   kbAnswered: string[],
 *   pluralOptions: boolean,
 * }}
 */
export function emptyBotReplyActs() {
  return {
    waitOnly: false,
    selfBook: false,
    goodbye: false,
    areaAsk: false,
    shortTermNotice: false,
    postponedNotice: false,
    emptySearchExplain: false,
    offerCaption: null,
    oobSharingAsk: false,
    falseFit: false,
    falsePeriod: false,
    handoff: false,
    occupancyConfirm: false,
    roomPush: false,
    unitUnavailable: false,
    offersCatalog: false,
    showedCatalog: false,
    flexAsk: null,
    kbAnswered: [],
    pluralOptions: false,
  };
}

/**
 * Keep only known bot-reply acts from the model payload.
 *
 * @param {unknown} raw
 * @returns {ReturnType<typeof emptyBotReplyActs>}
 */
export function normalizeBotReplyActs(raw) {
  const payload = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const acts = emptyBotReplyActs();
  acts.waitOnly = flagTrue(payload.wait_only ?? payload.waitOnly);
  acts.selfBook = flagTrue(payload.self_book ?? payload.selfBook);
  acts.goodbye = flagTrue(payload.goodbye);
  acts.areaAsk = flagTrue(payload.area_ask ?? payload.areaAsk);
  acts.shortTermNotice = flagTrue(payload.short_term_notice ?? payload.shortTermNotice);
  acts.postponedNotice = flagTrue(payload.postponed_notice ?? payload.postponedNotice);
  acts.emptySearchExplain = flagTrue(payload.empty_search_explain ?? payload.emptySearchExplain);
  const offerCaption = String(payload.offer_caption ?? payload.offerCaption ?? '').toLowerCase();
  acts.offerCaption = ALLOWED_OFFER_CAPTIONS.has(offerCaption) ? offerCaption : null;
  acts.oobSharingAsk = flagTrue(payload.oob_sharing_ask ?? payload.oobSharingAsk);
  acts.falseFit = flagTrue(payload.false_fit ?? payload.falseFit);
  acts.falsePeriod = flagTrue(payload.false_period ?? payload.falsePeriod);
  acts.handoff = flagTrue(payload.handoff);
  acts.occupancyConfirm = flagTrue(payload.occupancy_confirm ?? payload.occupancyConfirm);
  acts.roomPush = flagTrue(payload.room_push ?? payload.roomPush);
  acts.unitUnavailable = flagTrue(payload.unit_unavailable ?? payload.unitUnavailable);
  acts.offersCatalog = flagTrue(payload.offers_catalog ?? payload.offersCatalog);
  acts.showedCatalog = flagTrue(payload.showed_catalog ?? payload.showedCatalog);
  const flexAsk = String(payload.flex_ask ?? payload.flexAsk ?? '').toLowerCase();
  acts.flexAsk = ALLOWED_FLEX_ASKS.has(flexAsk) ? flexAsk : null;
  const kbRaw = Array.isArray(payload.kb_answered)
    ? payload.kb_answered
    : (Array.isArray(payload.kbAnswered) ? payload.kbAnswered : []);
  for (const item of kbRaw) {
    const key = String(item || '').trim();
    if (ALLOWED_KB_ANSWERS.has(key) && !acts.kbAnswered.includes(key)) acts.kbAnswered.push(key);
  }
  acts.pluralOptions = flagTrue(payload.plural_options ?? payload.pluralOptions);
  return acts;
}

/**
 * Asked fields from a classify payload. A missing or non-array asked_fields means none.
 *
 * @param {unknown} raw
 * @returns {unknown[]}
 */
export function askedFieldsFromClassifyPayload(raw) {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  const value = raw.asked_fields ?? raw.askedFields;
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return [];
}

/**
 * Keep only known qualify field names from the model payload.
 *
 * @param {unknown} raw
 * @returns {Array<'move_in'|'period'|'type'|'budget'|'residents'|'unit'|'area'>}
 */
export function normalizeAskedQualifyFields(raw) {
  const list = askedFieldsFromClassifyPayload(raw);
  /** @type {Array<'move_in'|'period'|'type'|'budget'|'residents'|'unit'|'area'>} */
  const fields = [];
  for (const item of list) {
    const field = String(item || '').trim();
    if (ALLOWED_ASKED_FIELDS.includes(field) && !fields.includes(field)) {
      fields.push(field);
    }
  }
  return fields;
}

/**
 * Last bot line already in the transcript.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {string}
 */
export function lastBotAskedText(state) {
  const lines = Array.isArray(state?.transcript) ? state.transcript : [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = String(lines[i] || '');
    if (line.startsWith('Bot: ')) return line.slice(5);
  }
  return '';
}

/**
 * Classify asked qualify fields and reply acts of a bot message.
 *
 * @param {{
 *   apiKey?: string|null,
 *   model?: string|null,
 *   text: string,
 *   botId?: number|null,
 *   portalId?: number|null,
 * }} input
 * @returns {Promise<{ fields: Array<'move_in'|'period'|'type'|'budget'|'residents'|'unit'|'area'>, acts: ReturnType<typeof emptyBotReplyActs>, credits: number }>}
 */
export async function classifyAskedQualifyFields(input) {
  const text = String(input?.text || '').trim();
  if (!text) return { fields: [], acts: emptyBotReplyActs(), credits: 0 };
  if (askedQualifyFieldsHook) {
    const hooked = await askedQualifyFieldsHook({ text });
    return {
      fields: normalizeAskedQualifyFields(hooked),
      acts: normalizeBotReplyActs(hooked),
      credits: 0,
    };
  }
  const apiKey = String(input?.apiKey || '').trim();
  const model = String(input?.model || '').trim();
  if (!apiKey || !model) {
    throw new Error('asked_qualify_fields_config_missing');
  }
  const completion = await chatCompletions(apiKey, {
    model,
    temperature: 0,
    messages: [
      {
        role: 'system',
        content: [
          'Classify what this bot message asks and does.',
          'Return JSON only with keys asked_fields, wait_only, self_book, goodbye, area_ask, short_term_notice, postponed_notice, empty_search_explain, offer_caption, oob_sharing_ask, false_fit, false_period, handoff, occupancy_confirm, room_push, unit_unavailable, offers_catalog, showed_catalog, flex_ask, kb_answered, plural_options.',
          'asked_fields is always an array, never false or a string. Use [] when the message asks none of the qualify fields. asked_fields may contain only move_in, period, type, budget, residents, unit, area.',
          'Include a field when the message asks, invites, or tells the client to provide that information, in any language or phrasing.',
          'move_in is the check-in or arrival day. period is how long they will stay. type is room, studio, apartment, or bedroom count. budget is the monthly amount they can pay. residents is who will stay. unit is a unit number or catalog link. area is a district.',
          'A request to write, share, tell, or let you know the date, stay, type, or budget counts even without a question mark, and even if it says later or if they decide. Include every such field when one sentence asks for several of them. A 30-day minimum stay sentence does not remove those asked fields.',
          'Do not include a field when the message only mentions a known date, stay, type, or price, shows catalog options, confirms whether a shown option fits, greets, hands off, or says goodbye.',
          'wait_only is true only if the message asks the client to wait and does not give options or the next question. self_book is true if the bot offers to book, schedule, or arrange a viewing itself, including asking when to schedule viewings or asking the client to tell a manager which day works for viewings. goodbye is a polite closing. area_ask asks the client for a district. short_term_notice states the 30-day minimum stay. postponed_notice says booking is not open yet or asks if the client can move in earlier. empty_search_explain says nothing matched the current filters. offer_caption is budget, budget_mixed, period, move_in, or type when the message offers options above budget or with another stay, date, or type. oob_sharing_ask asks whether the client would consider a coliving room. false_fit says the unit fits the requested date. false_period says the requested stay fits. handoff says the bot is connecting the client to a person, not only that a manager will later confirm availability. occupancy_confirm is true when the message says a manager will later confirm whether the shown options are available for the number of residents, and the bot is not connecting the client now. room_push suggests a shared room or a room in a shared apartment. unit_unavailable says a named unit is booked, unavailable, or not found. Saying a named district has no free options, or asking for a unit number, listing name, or catalog link, is not unit_unavailable. offers_catalog is true only when the message lists or offers specific listings. Asking whether the client wants to see current options, without listing them, is not offers_catalog. showed_catalog already showed listings. flex_ask is period, move_in, budget, or type when the message asks to change that filter. kb_answered includes long_stay when the message states the allowed stay length, such as stays can be 1 to 12 months, even if it also asks a qualify field. Asking how long the client will stay is not a long_stay answer. kb_answered includes whatsapp when the message answers a WhatsApp or phone-contact question. kb_answered includes discount when the message answers a discount or promo question. plural_options calls one result several options.',
          'Do not invent fields the message does not ask.',
        ].join(' '),
      },
      {
        role: 'user',
        content: 'When do you want to arrive?',
      },
      {
        role: 'assistant',
        content: '{"asked_fields":["move_in"]}',
      },
      {
        role: 'user',
        content: 'напишите мне дату заезда, желаемый срок и бюджет',
      },
      {
        role: 'assistant',
        content: '{"asked_fields":["move_in","period","budget"]}',
      },
      {
        role: 'user',
        content: 'Room or apartment?',
      },
      {
        role: 'assistant',
        content: '{"asked_fields":["type"]}',
      },
      {
        role: 'user',
        content: '你想幾時到香港？',
      },
      {
        role: 'assistant',
        content: '{"asked_fields":["move_in"]}',
      },
      {
        role: 'user',
        content: 'Here are options from 15 January. Does this date work for you?',
      },
      {
        role: 'assistant',
        content: '{"asked_fields":[],"showed_catalog":true,"offers_catalog":true}',
      },
      {
        role: 'user',
        content: 'If you decide to look later, feel free to let me know your move-in date, stay duration, and preferred apartment type.',
      },
      {
        role: 'assistant',
        content: '{"asked_fields":["move_in","period","type"]}',
      },
      {
        role: 'user',
        content: 'Yes, stays can be from 1 to 12 months. When would you like to check in?',
      },
      {
        role: 'assistant',
        content: '{"asked_fields":["move_in"],"kb_answered":["long_stay"]}',
      },
      {
        role: 'user',
        content: '可以，租期一般係 1 至 12 個月。你想幾時入住？',
      },
      {
        role: 'assistant',
        content: '{"asked_fields":["move_in"],"kb_answered":["long_stay"]}',
      },
      {
        role: 'user',
        content: 'You can message us on WhatsApp in this chat. When would you like to check in?',
      },
      {
        role: 'assistant',
        content: '{"asked_fields":["move_in"],"kb_answered":["whatsapp"]}',
      },
      {
        role: 'user',
        content: 'There is a 20% discount on the first month if you check in in December. When would you like to check in?',
      },
      {
        role: 'assistant',
        content: '{"asked_fields":["move_in"],"kb_answered":["discount"]}',
      },
      {
        role: 'user',
        content: 'Please let our manager know which day and time works best for you, and they will arrange the viewings.',
      },
      {
        role: 'assistant',
        content: '{"asked_fields":[],"self_book":true}',
      },
      {
        role: 'user',
        content: 'A manager will confirm whether these options are available for two people. Which one would you like to consider?',
      },
      {
        role: 'assistant',
        content: '{"asked_fields":[],"handoff":false,"occupancy_confirm":true}',
      },
      {
        role: 'user',
        content: 'Connecting a Colife specialist.',
      },
      {
        role: 'assistant',
        content: '{"asked_fields":[],"handoff":true,"occupancy_confirm":false}',
      },
      {
        role: 'user',
        content: 'There are no free options in the named districts. I can offer these alternatives in other districts.',
      },
      {
        role: 'assistant',
        content: '{"asked_fields":[],"unit_unavailable":false,"empty_search_explain":true,"offers_catalog":true}',
      },
      {
        role: 'user',
        content: 'At this stage we cannot predict exact prices for that period. Would you like to check our current available options?',
      },
      {
        role: 'assistant',
        content: '{"asked_fields":[],"offers_catalog":false,"postponed_notice":false}',
      },
      { role: 'user', content: text },
    ],
  });
  const usage = completion?.usage || {};
  const credits = Number(usage.total_tokens || usage.prompt_tokens || 0) / 1000;
  const content = completionText(completion?.choices?.[0]?.message?.content);
  const parsed = parseQualifyExtractPayload(content);
  if (!parsed) {
    console.error('ol-bot asked qualify fields invalid payload', {
      preview: String(content || '').slice(0, 180),
    });
    throw new Error('asked_qualify_fields_invalid_payload');
  }
  return {
    fields: normalizeAskedQualifyFields(parsed),
    acts: normalizeBotReplyActs(parsed),
    credits: Number.isFinite(credits) ? credits : 0,
  };
}

/**
 * @param {unknown} cached
 * @returns {{ fields: string[], acts: ReturnType<typeof emptyBotReplyActs> }|null}
 */
function cachedClassification(cached) {
  if (Array.isArray(cached)) {
    return { fields: cached, acts: emptyBotReplyActs() };
  }
  if (cached && typeof cached === 'object' && Array.isArray(cached.fields)) {
    return { fields: cached.fields, acts: normalizeBotReplyActs(cached.acts || cached) };
  }
  return null;
}

/**
 * Classify one bot text and reuse the result for this dialog.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @param {{ apiKey?: string|null, model?: string|null }} [opts]
 * @returns {Promise<Array<'move_in'|'period'|'type'|'budget'|'residents'|'unit'|'area'>>}
 */
export async function askedQualifyFieldsForText(state, text, opts = {}) {
  const classified = await classifyBotReplyForText(state, text, opts);
  return classified.fields;
}

/**
 * Classify one bot text, including reply acts, and reuse the result.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @param {{ apiKey?: string|null, model?: string|null }} [opts]
 * @returns {Promise<{ fields: Array<'move_in'|'period'|'type'|'budget'|'residents'|'unit'|'area'>, acts: ReturnType<typeof emptyBotReplyActs> }>}
 */
export async function classifyBotReplyForText(state, text, opts = {}) {
  const body = String(text || '').trim();
  state.extras = state.extras || {};
  if (!body) return { fields: [], acts: emptyBotReplyActs() };
  const cache = state.extras.askedQualifyFieldsCache && typeof state.extras.askedQualifyFieldsCache === 'object'
    ? state.extras.askedQualifyFieldsCache
    : {};
  const hit = cachedClassification(cache[body]);
  if (hit) return hit;
  try {
    const classified = await classifyAskedQualifyFields({
      apiKey: opts.apiKey || state.extras.aiApiKey || null,
      model: opts.model || state.extras.aiModel || null,
      text: body,
      botId: state.extras.botDbId ?? null,
      portalId: state.extras.portalId ?? null,
    });
    cache[body] = { fields: classified.fields, acts: classified.acts };
    state.extras.askedQualifyFieldsCache = cache;
    if (classified.credits) {
      state.extras.askedQualifyCredits = (Number(state.extras.askedQualifyCredits) || 0) + classified.credits;
    }
    return { fields: classified.fields, acts: classified.acts };
  } catch (err) {
    console.error('ol-bot asked qualify fields classify failed', {
      botId: state.extras.botDbId ?? null,
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

/**
 * Classify the previous bot message so consecutive-question gates can read it.
 *
 * @param {import('./state.js').DialogState} state
 * @param {{ apiKey?: string|null, model?: string|null }} [opts]
 * @returns {Promise<Array<'move_in'|'period'|'type'|'budget'|'residents'|'unit'|'area'>>}
 */
export async function prepareLastAskedQualifyFields(state, opts = {}) {
  state.extras = state.extras || {};
  const last = lastBotAskedText(state);
  const classified = last
    ? await classifyBotReplyForText(state, last, opts)
    : { fields: [], acts: emptyBotReplyActs() };
  state.extras.lastAskedQualifyFields = classified.fields;
  state.extras.lastAskedQualifyText = last;
  state.extras.lastBotReplyActs = classified.acts;
  return classified.fields;
}

/**
 * Classify the current bot reply and the previous bot message before answer guard.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @param {{ apiKey?: string|null, model?: string|null }} [opts]
 * @returns {Promise<Array<'move_in'|'period'|'type'|'budget'|'residents'|'unit'|'area'>>}
 */
export async function prepareAskedQualifyGuard(state, text, opts = {}) {
  state.extras = state.extras || {};
  const current = String(text || '').trim();
  const classified = current
    ? await classifyBotReplyForText(state, current, opts)
    : { fields: [], acts: emptyBotReplyActs() };
  state.extras.currentAskedQualifyFields = classified.fields;
  state.extras.currentAskedQualifyText = current;
  state.extras.currentBotReplyActs = classified.acts;
  await prepareLastAskedQualifyFields(state, opts);
  return classified.fields;
}

/**
 * Asked qualify fields already classified for this exact bot text.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @returns {Array<'move_in'|'period'|'type'|'budget'>}
 */
export function classifiedAskedQualifyFields(state, text) {
  const body = String(text || '').trim();
  if (!body) return [];
  /** @type {string[]} */
  let fields = [];
  if (state?.extras?.currentAskedQualifyText === body && Array.isArray(state.extras.currentAskedQualifyFields)) {
    fields = state.extras.currentAskedQualifyFields;
  } else if (state?.extras?.lastAskedQualifyText === body && Array.isArray(state.extras.lastAskedQualifyFields)) {
    fields = state.extras.lastAskedQualifyFields;
  } else {
    const cached = cachedClassification(state?.extras?.askedQualifyFieldsCache?.[body]);
    fields = cached ? cached.fields : [];
  }
  return fields.filter((field) => CORE_ASKED_FIELDS.includes(field));
}

/**
 * All classified asked fields, including residents, unit, and area.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @returns {Array<'move_in'|'period'|'type'|'budget'|'residents'|'unit'|'area'>}
 */
export function classifiedAskedKnownFields(state, text) {
  const body = String(text || '').trim();
  if (!body) return [];
  if (state?.extras?.currentAskedQualifyText === body && Array.isArray(state.extras.currentAskedQualifyFields)) {
    return state.extras.currentAskedQualifyFields;
  }
  if (state?.extras?.lastAskedQualifyText === body && Array.isArray(state.extras.lastAskedQualifyFields)) {
    return state.extras.lastAskedQualifyFields;
  }
  const cached = cachedClassification(state?.extras?.askedQualifyFieldsCache?.[body]);
  return cached ? cached.fields : [];
}

/**
 * Reply acts already classified for this exact bot text.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @returns {ReturnType<typeof emptyBotReplyActs>}
 */
export function classifiedBotReplyActs(state, text) {
  const body = String(text || '').trim();
  if (!body) return emptyBotReplyActs();
  if (state?.extras?.currentAskedQualifyText === body && state.extras.currentBotReplyActs) {
    return normalizeBotReplyActs(state.extras.currentBotReplyActs);
  }
  if (state?.extras?.lastAskedQualifyText === body && state.extras.lastBotReplyActs) {
    return normalizeBotReplyActs(state.extras.lastBotReplyActs);
  }
  const cached = cachedClassification(state?.extras?.askedQualifyFieldsCache?.[body]);
  return cached ? cached.acts : emptyBotReplyActs();
}
