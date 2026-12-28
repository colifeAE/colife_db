import { seedHandbooks } from '../lib/handbook.js';
import { extractSearchArgs, extractStayWindow } from '../lib/searchApartment.js';
import {
  applyClientQualifyExtract,
  namedStayPeriods,
  validateClientQualifyExtract,
} from '../lib/qualifyExtract.js';
import { setAskedQualifyFieldsTestHook } from '../lib/askedQualifyFields.js';
import { applyClientIntent } from '../lib/clientIntent.js';
import { clientIntentTestStandIn } from './clientIntentStandIn.js';
import {
  clientTextForHydrate,
  hydrateStateFromText,
  hydrateStateFromTranscript,
} from '../lib/scenarios.js';

const TEST_CRM = {
  category: {
    non_target: 'Non-target',
    out_of_budget: 'Out of budget',
    target: 'Target',
    postponed: 'Postponed',
    sharing: 'Sharing',
    short_term: 'Short-term',
    ejari: 'Ejari',
    no_information: 'No information',
  },
};

const TEST_AREAS = {
  aliases: {
    marina: 'Dubai Marina',
    'dubai marina': 'Dubai Marina',
    jbr: 'JBR',
    jvc: 'JVC',
  },
  names: ['JVC', 'Dubai Marina', 'JBR'],
};

/**
 * Seed in-memory handbooks for unit tests (no DB / no kb files).
 */
export function warmTestHandbooks() {
  seedHandbooks(0, { crm: TEST_CRM, areas: TEST_AREAS });
}

/**
 * Test stand-in for the live asked-field classifier.
 *
 * @param {string} text
 * @returns {Array<'move_in'|'period'|'type'|'budget'>}
 */
export function askedQualifyFieldsTestStandIn(text) {
  const t = String(text || '');
  /** @type {Array<'move_in'|'period'|'type'|'budget'>} */
  const asked = [];
  if (
    /when (?:would you|do you|are you|exactly).{0,40}(?:check in|move in|arrive)|when do you want to arrive|planned move-in|expected move-in|move-in date|which day|what day|specify.{0,48}(?:date|day)|exact date|когда.{0,40}(?:заезд|заехать|заселение|переезд)|на какую дату|дату заезда|планируете заезд|幾時入住|幾時搬|想幾時|幾時到/i.test(t)
  ) {
    asked.push('move_in');
  }
  if (
    /how long|how many months|for how long|stay duration|на какой срок|желаемый срок|срок аренд|租幾耐|租多久|計劃租/i.test(t)
  ) {
    asked.push('period');
  }
  if (
    /what (?:type|kind) of (?:apartment|flat|unit|housing|accommodation)|which (?:apartment )?type|type of (?:accommodation|housing)|housing type|preferred housing|room or apartment|какой\s+тип|тип жиль|студия или|сколько\s+комнат|邊種單位/i.test(t)
  ) {
    asked.push('type');
  }
  if (
    /what(?:'s| is) your (?:monthly )?budget|monthly budget|how much.{0,24}(?:pay|spend)|какой.{0,20}бюджет|срок и бюджет|дату.{0,40}бюджет|每月預算/i.test(t)
  ) {
    asked.push('budget');
  }
  if (/how many (?:people|persons|guests|residents)|сколько\s+человек/i.test(t)) asked.push('residents');
  if (/unit number|какой\s+(?:номер\s+)?(?:юнит|unit)|номер\s+юнит/i.test(t)) asked.push('unit');
  if (/(?:what|which)\s+(?:area|district)|какой\s+район|в каком районе/i.test(t)) asked.push('area');
  return asked;
}

/**
 * Test stand-in for live bot-reply acts.
 *
 * @param {string} text
 * @returns {object}
 */
export function botReplyActsTestStandIn(text) {
  const t = String(text || '');
  const wait = /one moment|please wait|подождите|секунд[уы]|минутк|одну\s+минуту|момент|hang on|one sec|сейчас (посмотрю|найду|проверю)/i.test(t);
  return {
    wait_only: wait && t.length < 120 && !/https?:\/\//i.test(t),
    self_book: /(?:would you like me to|shall i|can i|let me|i('?ll| will| can)|we can)\s+(?:proceed with (?:the )?book|book(?:ing)?|arrange (?:the )?(?:book|view)|handle (?:the )?book)|proceed with the booking for you|manager.{0,48}(?:viewing|which day)|which day.{0,48}viewing/i.test(t),
    goodbye: /хорошего дня|всего доброго|до свидания|спасибо за обращение|have a (great|nice|good) day|thank you for (reaching|contacting|your interest)|goodbye|多謝/i.test(t),
    area_ask: /(?:what|which)\s+(?:area|district)|preferred area|какой\s+район|в каком районе|which district/i.test(t),
    short_term_notice: /minimum\s+stay|минимальн\p{L}*\s+срок|30\s*days or longer|最短租期/iu.test(t),
    postponed_notice: /booking becomes available|can you move in before|бронирован\p{L}*\s+становится\s+доступн|можете ли заехать раньше/iu.test(t),
    empty_search_explain: /не\s+нашёл|не\s+нашел|нет\s+(?:подход|вариант)|no (?:matching |suitable |available |more )?options?|couldn'?t find|could not find|nothing (?:available|matched|found)|no apartments?\b|по\s+этим\s+(?:параметр|фильтр)|for (?:your |these )?filters|at (?:your )?budget|на\s+ваш\s+бюджет|сейчас нет|currently (?:no|not)/i.test(t),
    offer_caption: /(?:slightly )?above your budget|(?:немного )?выше бюджета/i.test(t)
      ? (/some of these|часть вариантов/i.test(t) ? 'budget_mixed' : 'budget')
      : (/different stay|другим сроком|другой срок|другим сроком проживания/i.test(t)
        ? 'period'
        : (/different move-in|другой датой|другой дат/i.test(t) ? 'move_in' : (/another type|другого типа/i.test(t) ? 'type' : null))),
    oob_sharing_ask: /coliving|co-living|sharing|коливинг|шеринг|комнат/i.test(t),
    false_fit: /(?:можете заехать|you can (?:check[\s-]?in|move-?in)|fits your (?:date|move)|available for your (?:requested )?date)/i.test(t)
      && !/не\s+подходит|not (?:available|fit)|cannot check in/i.test(t),
    false_period: /(?:срок|period|stay).{0,24}подходит|fits.{0,24}months?|available for (?:your )?(?:\d+\s*)?months?|you can rent for/i.test(t),
    handoff: /передаю вас|connect(?:ing)? you|специалист|оператор|перевед|specialist|operator/i.test(t)
      && !/manager will confirm|менеджер (?:уточн|подтверд)/i.test(t),
    occupancy_confirm: /manager will confirm|менеджер (?:уточн|подтверд)/i.test(t),
    room_push: /\bshared\s+apartment\b|\bsharing\b|\bsingle\s*room\b|\bensuite\b|room in a (?:shared|coliving)|комнат/i.test(t),
    unit_unavailable: /already booked|is (?:already )?booked|забронирован|unit .{0,40}(?:booked|unavailable)|couldn'?t find that specific property|could not find that specific property/i.test(t),
    offers_catalog: /\/tproduct\/|here are options|here(?:'s| is) (?:a |an |one )?option|found (?:a |an )?(?:studio|apartment|unit)/i.test(t),
    showed_catalog: /\/tproduct\/|here are options|based on what you already shared/i.test(t),
    flex_ask: /increase|raise|higher budget|adjust your budget|увелич|поднять бюджет/i.test(t)
      ? 'budget'
      : (/earlier|later|different move-in|another date|adjust your move-in|would that date work|closer options appear for move-in|раньше|позже|later move-in/i.test(t)
        ? 'move_in'
        : (/longer stay|different stay|another stay|would that stay work|12-month stay|другой срок/i.test(t)
          ? 'period'
          : (/different apartment type|another type|change the type|другой тип/i.test(t) ? 'type' : null))),
    kb_answered: [
      ...(/month|мес|個月|月|year|年|12|long|租期/i.test(t) ? ['long_stay'] : []),
      ...(/whats?app|this chat|here|manager|специалист|менеджер/i.test(t) ? ['whatsapp'] : []),
      ...(/20\s*%|discount|скидк|折扣|promo/i.test(t) ? ['discount'] : []),
    ],
    plural_options: /\b(several|a few|some|multiple|a couple of)\s+(options?|variants?|apartments?|rooms?|units?)\b/i.test(t)
      || /(^|[^\p{L}\p{N}])(несколько|пара|ряд)\s+(вариант\w*|опци\w*|квартир\w*|комнат\w*)/iu.test(t),
  };
}

/**
 * Install the asked-field test stand-in for unit tests.
 *
 * @returns {void}
 */
export function installAskedQualifyFieldsTestHook() {
  setAskedQualifyFieldsTestHook(({ text }) => ({
    asked_fields: askedQualifyFieldsTestStandIn(text),
    ...botReplyActsTestStandIn(text),
  }));
}

/**
 * Expected DD-MM-YYYY for a bare day+month (same rollover as daysUntilDate).
 *
 * @param {number} day
 * @param {number} month1to12
 * @returns {string}
 */
export function expectedMoveInDdMm(day, month1to12) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let y = now.getFullYear();
  const target = new Date(y, month1to12 - 1, day);
  if (target < today) y += 1;
  return `${String(day).padStart(2, '0')}-${String(month1to12).padStart(2, '0')}-${y}`;
}

/**
 * Days until bare day+month (same as product daysUntilDate).
 *
 * @param {number} day
 * @param {number} month1to12
 * @returns {number}
 */
export function expectedDaysUntil(day, month1to12) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let y = now.getFullYear();
  const target = new Date(y, month1to12 - 1, day);
  if (target < today) target.setFullYear(y + 1);
  return Math.round((target.getTime() - today.getTime()) / 86400000);
}

/**
 * @param {string} text
 * @returns {'rental'|'tenant'|'recruiting'|'corporate'|'non_target'}
 */
function testLeadIntent(text) {
  const t = String(text || '');
  if (
    /живу\s+(?:у\s+вас|в\s+вашей)|already\s+live|current\s+tenant|продл\p{L}*\s+(?:договор|аренд)|renew(?:ing)?\s+(?:my\s+)?lease/iu.test(t)
    || /поломк|теч[её]т|broken|leak/i.test(t) && /квартир|apartment|flat|у\s+вас/i.test(t)
  ) {
    return 'tenant';
  }
  if (/\b(vacanc(?:y|ies)|jobs?|hiring)\b/i.test(t) || /ваканси|open\s+vacations?/i.test(t)) {
    return 'recruiting';
  }
  if (/\b(cooperat|partners?hip)\b/i.test(t) || /сотрудничеств/i.test(t)) return 'non_target';
  if (/\bcorporate\s+(?:housing|accommodation)\b/i.test(t) || /корпоратив/i.test(t)) return 'corporate';
  return 'rental';
}

/**
 * @param {import('../lib/state.js').DialogState} state
 * @param {string} text
 * @returns {void}
 */
export function seedQualifyFromClientText(state, text) {
  const body = clientTextForHydrate(text);
  if (!body) return;
  const args = extractSearchArgs(
    body,
    Number(state?.extras?.botDbId) || null,
    Number(state?.extras?.portalId) || null,
  );
  let residents = null;
  if (args.family || args.hasChild) residents = 'family';
  else if (args.guests === 1) residents = 'alone';
  else if (args.guests === 2) residents = 'couple';
  else if (args.guests > 2) residents = 'friends';
  const types = args.types || [];
  const apartmentTypes = types.filter((code) => code >= 0 && code <= 3);
  const sharingTypes = types.filter((code) => code === 10 || code === 11);
  const housingBoth = apartmentTypes.length > 0 && sharingTypes.length > 0
    || /apartment and room too|apartment and room/i.test(body);
  const housingRoom = !housingBoth && (
    sharingTypes.length > 0
    || /(?:^|[^\p{L}\p{N}])(?:ensuite|single\s*rooms?|master[-\s]?rooms?|rooms?|комнат)/iu.test(body)
  );
  const wholeApartment = !housingBoth && !housingRoom && (
    apartmentTypes.length > 0
    || /(?:квартир|apartment|studio|[1-3]\s*-?\s*br)/iu.test(body)
  );
  const namedPeriods = namedStayPeriods(body);
  const stayWindow = extractStayWindow(body);
  const weekly = /\bweekly\b|на\s+неделю|住兩個星期|住两星期/i.test(body);
  const noticeSent = Boolean(state?.extras?.shortTermNoticeSent)
    || state?.activeScenario === 'short_term'
    || state?.category === 'short_term';
  const validated = validateClientQualifyExtract(
    body,
    {
      budget: args.price === 99999 ? null : (args.price ?? null),
      budget_currency: args.priceCurrency || null,
      unlimited_budget: args.price === 99999,
      period_months: args.period
        ?? (namedPeriods.length ? namedPeriods[0] : (stayWindow?.period ?? (weekly ? 0.25 : null))),
      types,
      housing_both: housingBoth,
      housing_room: housingRoom,
      whole_apartment: wholeApartment,
      area: args.area || [],
      residents,
      guests: args.guests ?? null,
      lead_intent: testLeadIntent(body),
      short_term_accept: noticeSent && (
        Boolean(clientIntentTestStandIn(body).affirmative)
        || Number(args.period) >= 1
        || /\b30\s*days?\b/i.test(body)
      ),
    },
    {
      botId: Number(state?.extras?.botDbId) || null,
      portalId: Number(state?.extras?.portalId) || null,
      shortTermNoticeSent: noticeSent,
    },
  );
  applyClientQualifyExtract(state, validated);
  applyClientIntent(state, clientIntentTestStandIn(body));
}

/**
 * Hydrate after seeding validated qualify slots from the client text.
 *
 * @param {import('../lib/state.js').DialogState} state
 * @param {string} text
 * @param {{ postponedFromDate?: string|null, allowedScenarios?: string[]|null }} [opts]
 * @returns {void}
 */
export function hydrateClientTurn(state, text, opts = {}) {
  seedQualifyFromClientText(state, text);
  hydrateStateFromText(state, text, opts);
}

/**
 * Replay transcript hydrate after seeding each user line.
 *
 * @param {import('../lib/state.js').DialogState} state
 * @returns {void}
 */
export function hydrateClientTranscript(state) {
  const lines = Array.isArray(state.transcript) ? state.transcript : [];
  for (const line of lines) {
    const raw = String(line || '');
    if (raw.startsWith('Bot: ')) {
      const acts = botReplyActsTestStandIn(raw.slice(5));
      state.extras = state.extras || {};
      if (acts.short_term_notice) state.extras.shortTermNoticeSent = true;
      if (acts.postponed_notice) state.extras.postponedNoticeSent = true;
      continue;
    }
    if (!raw.startsWith('User: ')) continue;
    const body = raw.slice(6);
    seedQualifyFromClientText(state, body);
    hydrateStateFromText(state, body);
  }
  hydrateStateFromTranscript(state);
}
