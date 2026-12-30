import { pickRelevantContext } from './kb.js';
import { loadOfferApartments, warmApartmentsCache } from './catalog.js';
import { warmBotHandbooks } from './handbook.js';
import { refreshCatalogKb } from './refresh.js';
import { DialogStore } from './state.js';
import { buildSystemInstruction, loadToolSchemas, loadTemplate, loadTurnSkillInstructions, requireSkillName } from './templates.js';
import { clientNamedOwnMoveIn, marketingMoveInWindow, resolveActiveMarketingScenario } from './marketing.js';
import {
  assertHandoffAllowed,
  buildUnitQuote,
  ensureUnitCatalogLookup,
  catalogGeneralMinPrice,
  executeTool,
  searchFiltersReady,
} from './tools.js';
import {
  countMissingCoreQualify,
  explicitLanguageSwitch,
  guardMakeAnswer,
  looksLikeGoodbye,
  looksLikeOobSharingAsk,
  oobCloseDue,
  oobSharingAskDue,
  oobSharingAskSafetyText,
  nonTargetTurnShouldLeave,
  looksLikeImageMention,
  looksLikeNonCatalogLinkDump,
  nextMissingQualifyNoticeKey,
  unansweredQualifyFlexDue,
  qualifySlotsChanged,
  qualifyRefusalDue,
  overBudgetOfferCaption,
  mixedBudgetOfferCaption,
  ensureCatalogOfferCaption,
  namedAreaDroppedLead,
} from './answerGuard.js';
import { coerceTypesForApartmentIntent, occupancyGuestCount, occupancySearchMinPrice, roomsFromCatalogType } from './types.js';
import {
  upsertChat,
  insertMessage,
  persistSandboxTurn,
  persistLiveTurn,
  bucketEscalateReason,
  restoreDialogFromDb,
  qualifyFiltersFromState,
  listOpenLiveChats,
} from './analytics.js';
import {
  detectLang,
  detectLangFromTranscript,
  isConnectorOlUser,
  authorFlagsConclusive,
  isStaffOlUser,
  staffPickedOpenlineSession,
  localizeCatalogType,
  parseModelReply,
  debouncePartsHaveFileOrVideo,
  eventHasFileOrVideo,
  messageFileIds,
  parseIgnoreMessages,
  isConnectorNonClientMessage,
  shouldHandleMessageEvent,
  shouldInspectMessageAuthor,
  stripIgnoreMessages,
} from './reply.js';
import { applyClientIntent, clientIntentFlag, emptyClientIntent, shownTypePriceAskAmount } from './clientIntent.js';
import { classifiedBotReplyActs, classifyBotReplyForText } from './askedQualifyFields.js';
import { parseClientNotices, renderClientNotice } from './clientNotices.js';
import {
  enrichStateForLeave,
  extractUnitNumber,
  namedUnitFromDialog,
  textHasListingHint,
  hydrateStateFromText,
  applyClientMoveInDate,
  clientTextForHydrate,
  freeClientText,
  hydrateStateFromTranscript,
  computePostponedFromDate,
  isPostponedMoveIn,
  isRobotOnlyMessage,
  languageSourceText,
  loadScenarioNames,
  needsOpeningGreeting,
  greetingIntroOnly,
  mergeOpeningGreeting,
  openingGreetingHasKnownSlots,
  looksLikeRobotTemplate,
  prepareClientAnswer,
  clientNoticeKeyFromText,
  looksLikeTechnicalClientText,
} from './scenarios.js';
import {
  rememberShownCatalogFromText,
  emptySearchProbeSafetyText,
  emptySearchHandoffDue,
  searchQualifyFlexOffers,
  catalogMoveInSearchArgs,
  catalogMoveInMissKind,
  refreshEmptySearchProbe,
  convertPriceVariants,
  getPriceToCheck,
  catalogAvailableFromLabel,
  upcomingClientMoveInDate,
} from './searchApartment.js';
import {
  applyCatalogUnitToState,
  findByUnitNumber,
  findCatalogByListedPrice,
  keepBudgetAgainstShownListingPrice,
  shownCatalogApartments,
  shownCatalogFactsLine,
  shownCatalogAmountInText,
  shownCatalogQuestionBlocksSearch,
  shownCatalogSavedBudgetInText,
  shownCatalogRepeatedBudgetThisTurn,
  shownCatalogHasAmount,
  clientAskedShownCatalogSharing,
} from './tools.js';
import { canReplaceCategory } from './categories.js';
import { notifyNewLiveChatIfNeeded } from './newChatNotify.js';
import { applyClientQualifyExtract, extractClientQualify } from './qualifyExtract.js';
import { clientAskedAsapMoveIn, resolveSlashMoveInDate } from './moveInExtract.js';
import { askedQualifyFieldsForText } from './askedQualifyFields.js';
import { getAiModel, getBotSetting, getBotSettingJson, setBotSetting } from './settings.js';
import { createMessageDebouncer, mergeDebouncedTexts } from './messageDebounce.js';
import {
  chatCompletions,
  getEvents,
  findOpenlineDealId,
  findOpenlineSessionsByChatIds,
  getPortalUser,
  handoffToOperator,
  listChatUsers,
  sendMessage,
  transferSessionToUser,
} from './vibe.js';
import {
  buildBitrixDealCardPreview,
  crmWritesAllowed,
  writeCategory,
  writeChatStatus,
  writeLeaveSnapshot,
  writeMoveInDate,
} from './crm.js';

/**
 * @param {object} result
 * @param {string|null|undefined} [lang]
 * @returns {object}
 */
function summarizeToolResult(result, lang = null) {
  if (!result || typeof result !== 'object') return { ok: false };
  const out = {};
  if (result.error) out.error = result.error;
  if (result.ok != null) out.ok = result.ok;
  if (result.category) out.category = result.category;
  if (result.categoryChange) out.categoryChange = result.categoryChange;
  if (result.activeScenario != null) out.activeScenario = result.activeScenario;
  if (result.skipped) out.skipped = true;
  if (result.min_price != null) out.min_price = result.min_price;
  if (result.room_min_price != null) out.room_min_price = result.room_min_price;
  if (result.apartment_min_price != null) out.apartment_min_price = result.apartment_min_price;
  if (result.agentInstruction) out.agentInstruction = String(result.agentInstruction);
  if (Array.isArray(result.apartments)) {
    out.count = result.apartments.length;
    out.apartments = result.apartments.slice(0, 5).map((row) => ({
      id: row.apartment?.apartmentId,
      link: row.apartment?.link,
      title: row.apartment?.title,
      price: row.apartment?.priceForPeriod ?? row.apartment?.price,
      period: row.apartment?.period,
      availableFrom: row.apartment?.availableFrom || '',
      area: row.apartment?.area,
      type: localizeCatalogType(row.apartment?.type, lang) || row.apartment?.type,
      typeRaw: row.apartment?.type,
    }));
  }
  if (result.apartment) {
    out.apartment = {
      id: result.apartment.apartmentId,
      link: result.apartment.link,
      title: result.apartment.title,
      availableFrom: result.apartment.availableFrom || '',
      price: result.apartment.price,
      priceVariants: result.apartment.priceVariants,
      fitsMoveIn: result.apartment.fitsMoveIn,
      availabilityKnown: result.apartment.availabilityKnown,
      periodSupported: result.apartment.periodSupported,
      type: localizeCatalogType(result.apartment.type, lang) || result.apartment.type,
      typeRaw: result.apartment.type,
    };
  }
  return out;
}

/**
 * @param {number} ms
 * @returns {number}
 */
function secFromMs(ms) {
  return Math.round(Math.max(0, Number(ms) || 0) / 10) / 100;
}

/**
 * Force search_apartments when filters are ready but the model skipped search
 * (e.g. qualify_lead + make_answer in the same tool loop).
 *
 * @param {object[]} attemptMessages
 * @param {object} runtime
 * @param {import('./state.js').DialogState} state
 * @param {number} step
 * @returns {Promise<boolean>} true if search was forced and the LLM loop should continue
 */
async function forceCatalogSearchIfNeeded(attemptMessages, runtime, state, step) {
  if (runtime.forcedSearch || runtime.searchedThisTurn) return false;
  if (step >= 8) return false;
  if (state.handedOff || runtime.pendingHandoff) return false;
  if (clientIntentFlag(state, 'wantsOperator') || clientIntentFlag(state, 'wantsEnd')) return false;
  if (!runtimeHasScopeTool(runtime, 'search_apartments')) return false;
  if (shownCatalogQuestionBlocksSearch(state)) return false;
  const areaFlexible = clientIntentFlag(state, 'areaFlexible') || Boolean(state.extras?.areaFlexible);
  const flexRetryNeeded = Boolean(state.extras?.lastSearchNotFound)
    && Number(state.budget) > 0
    && (
      Boolean(state.extras?.flexApplied && !state.extras?.searchedAfterFlex)
      || areaFlexible
      || clientIntentFlag(state, 'moreOptions')
      || clientIntentFlag(state, 'allOptions')
      || (Array.isArray(state.area) && state.area.length > 0 && Boolean(state.extras?.lastQualifyAreaNamed))
      || (Array.isArray(state.extras?.emptySearchRefused) && state.extras.emptySearchRefused.length > 0)
    );
  const moreNeedsNext = Number(state.budget) > 0
    && (state.shownLinks || []).length > 0
    && (clientIntentFlag(state, 'moreOptions') || clientIntentFlag(state, 'allOptions'));
  const slotsChangedNeedsSearch = (state.shownLinks || []).length > 0
    && searchFiltersReady(state)
    && qualifySlotsChanged(state.extras?.slotsBeforeQualifyFlex, slotsSnapshot(state));
  const areaRetryNeeded = Number(state.budget) > 0
    && (
      areaFlexible
      || (Array.isArray(state.area) && state.area.length > 0 && Boolean(state.extras?.lastQualifyAreaNamed))
    )
    && (Number(state.searchAttempts) > 0 || (state.shownLinks || []).length > 0);
  if (!searchFiltersReady(state) && !flexRetryNeeded && !moreNeedsNext && !areaRetryNeeded) {
    return false;
  }
  const rejectNeedsNext = Boolean(state.extras?.offerFeedbackDone)
    && (state.shownLinks || []).length > 0
    && !state.extras?.lastSearchNotFound;
  const firstSearchNeeded = !(Number(state.searchAttempts) > 0)
    && !(state.shownLinks || []).length;
  if (
    !firstSearchNeeded
    && !rejectNeedsNext
    && !flexRetryNeeded
    && !moreNeedsNext
    && !areaRetryNeeded
    && !slotsChangedNeedsSearch
  ) {
    return false;
  }
  if (
    state.unitLookupStatus === 'not_found'
    && isPostponedMoveIn(
      state.routingMoveInDate || state.savedMoveInDate,
      state.extras?.postponedFromDate,
    )
  ) {
    return false;
  }

  runtime.forcedSearch = true;
  runtime.pendingAnswers = [];
  const forcedId = `forced-search-${Date.now()}`;
  const forcedArgs = {
    price: state.budget,
    period: state.period,
    types: coerceTypesForApartmentIntent(state, state.types),
    area: state.area,
    ...catalogMoveInSearchArgs(state),
    exclude_ids: state.excludeIds,
  };
  pushAnalysis(runtime.analysis, 'function_call', 'Function call', 0, {
    name: 'search_apartments',
    args: forcedArgs,
    forced: true,
  });
  const toolStarted = Date.now();
  const result = await executeTool(state, 'search_apartments', forcedArgs, runtime);
  runtime.searchedThisTurn = true;
  const summarized = summarizeToolResult(result, state.language);
  runtime.toolTrace.push({ name: 'search_apartments', args: forcedArgs, result: summarized, forced: true });
  pushAnalysis(
    runtime.analysis,
    'function_call_result',
    'Function call result',
    secFromMs(Date.now() - toolStarted),
    summarized,
  );
  const n = Array.isArray(result?.apartments) ? result.apartments.length : 0;
  attemptMessages.push({
    role: 'assistant',
    content: null,
    tool_calls: [{
      id: forcedId,
      type: 'function',
      function: { name: 'search_apartments', arguments: JSON.stringify(forcedArgs) },
    }],
  });
  attemptMessages.push({
    role: 'tool',
    tool_call_id: forcedId,
    content: JSON.stringify(result),
  });
  const unitMiss = state.unitLookupStatus === 'not_found' && state.unitNumber
    ? ` Unit ${state.unitNumber} is unavailable — present these alternatives. Do not ask to raise budget or change type if those fields are already in Dialog state.`
    : '';
  attemptMessages.push({
    role: 'system',
    content: [
      'Code ran search_apartments because budget+period were ready and search was skipped.',
      n > 0
        ? `Result count N=${n}. Call make_answer now with these options.`
        : 'Result count N=0. Call search_apartments again so runtime can change the next catalog filter.',
      'make_answer MUST list every returned option and include each link. Do not write "several/a few options" if N=1.',
      'Do not say wait / searching without sending the options in this same turn.',
      unitMiss,
    ].filter(Boolean).join(' '),
  });
  return true;
}

/**
 * After an empty search, keep calling catalog with the next changed filter
 * until options appear or the same-turn ladder is finished.
 *
 * @param {object[]} attemptMessages
 * @param {object} runtime
 * @param {import('./state.js').DialogState} state
 * @param {number} step
 * @returns {Promise<boolean>}
 */
async function forceEmptySearchLadderIfNeeded(attemptMessages, runtime, state, step) {
  if (state.handedOff || runtime.pendingHandoff) return false;
  if (clientIntentFlag(state, 'wantsOperator') || clientIntentFlag(state, 'wantsEnd')) return false;
  if (!runtimeHasScopeTool(runtime, 'search_apartments')) return false;
  if (step >= 13) return false;
  if (!state.extras?.lastSearchNotFound) return false;
  if (runtime.emptySearchLadderDone) return false;
  if (Number(runtime.searchCallsThisTurn) >= 8) {
    runtime.emptySearchLadderDone = true;
    return false;
  }
  if (runtime.lastSearchResult?.apartments?.length) return false;
  if (runtime.lastSearchResult?.error !== 'not_found') return false;

  runtime.pendingAnswers = [];
  const forcedId = `forced-empty-ladder-${Date.now()}`;
  const forcedArgs = {
    price: state.budget,
    period: state.period,
    types: state.types,
    area: state.area,
    ...catalogMoveInSearchArgs(state),
    exclude_ids: state.excludeIds,
  };
  pushAnalysis(runtime.analysis, 'function_call', 'Function call', 0, {
    name: 'search_apartments',
    args: forcedArgs,
    forced: true,
  });
  const toolStarted = Date.now();
  const result = await executeTool(state, 'search_apartments', forcedArgs, runtime);
  runtime.searchedThisTurn = true;
  const summarized = summarizeToolResult(result, state.language);
  runtime.toolTrace.push({ name: 'search_apartments', args: forcedArgs, result: summarized, forced: true });
  pushAnalysis(
    runtime.analysis,
    'function_call_result',
    'Function call result',
    secFromMs(Date.now() - toolStarted),
    summarized,
  );
  const n = Array.isArray(result?.apartments) ? result.apartments.length : 0;
  attemptMessages.push({
    role: 'assistant',
    content: null,
    tool_calls: [{
      id: forcedId,
      type: 'function',
      function: { name: 'search_apartments', arguments: JSON.stringify(forcedArgs) },
    }],
  });
  attemptMessages.push({
    role: 'tool',
    tool_call_id: forcedId,
    content: JSON.stringify(result),
  });
  attemptMessages.push({
    role: 'system',
    content: n > 0
      ? `Flexible catalog search found N=${n} option(s) after changing filters. Call make_answer now with these options. Say how they differ from the original request.`
      : (runtime.emptySearchLadderDone
        ? 'Flexible catalog search finished with no options. Call make_answer with the empty-search result.'
        : 'Flexible catalog search is still empty. Call search_apartments again so runtime can change the next filter.'),
  });
  return true;
}

/**
 * Compact slot snapshot for turn meta / miss analysis.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {{ budget: boolean, period: boolean, move_in: boolean, type: boolean, area: string[], budgetValue: number, periodValue: number, moveInValue: string, typeValue: string, guests: number }}
 */
function slotsSnapshot(state) {
  const budget = Number(state.budget) > 0 ? Number(state.budget) : 0;
  const period = Number(state.period) > 0 ? Number(state.period) : 0;
  const moveIn = String(state.routingMoveInDate || state.savedMoveInDate || '');
  const type = String(
    state.apartmentType
    || (Array.isArray(state.types) && state.types.length ? state.types.join('|') : ''),
  );
  return {
    budget: budget > 0,
    period: period > 0,
    move_in: Boolean(moveIn || state.extras?.days_to_checkin != null),
    type: Boolean(type),
    area: Array.isArray(state.area) ? state.area.map(String) : [],
    budgetValue: budget,
    periodValue: period,
    moveInValue: moveIn,
    typeValue: type,
    guests: Number(state.extras?.guests) > 0 ? Number(state.extras.guests) : 0,
  };
}

/**
 * Last bot line already in the transcript.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {string}
 */
function lastBotUtterance(state) {
  const lines = Array.isArray(state?.transcript) ? state.transcript : [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = String(lines[i] || '');
    if (line.startsWith('Bot: ')) return line.slice(5);
  }
  return '';
}

/**
 * Last client line already in the transcript.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {string}
 */
function lastClientUtterance(state) {
  const lines = Array.isArray(state?.transcript) ? state.transcript : [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = String(lines[i] || '');
    if (line.startsWith('User: ')) return line.slice(6);
  }
  return '';
}

/**
 * Last client text asks about sharing, bathroom, or privacy.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {boolean}
 */
function lastClientAskedSharing(state) {
  return clientAskedShownCatalogSharing(state?.extras?.lastClientText);
}

/**
 * Shown pack does not contain the apartment type the client asked for.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {boolean}
 */
function shownPackMissesRequestedApartment(state) {
  const types = (state?.types || []).map(Number).filter((code) => Number.isFinite(code));
  const wantsApartment = state?.apartmentType === 'apartment'
    || types.some((code) => code >= 0 && code <= 3);
  if (!wantsApartment) return false;
  const rows = shownCatalogApartments(state);
  if (!rows.length) return false;
  return !rows.some((item) => {
    const code = roomsFromCatalogType(item.type);
    if (types.length) return types.includes(code);
    return code >= 0 && code <= 3;
  });
}

/**
 * Asked qualify fields for a reply that was already sent.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @returns {Promise<Array<'move_in'|'period'|'type'|'budget'>|null>}
 */
async function persistedAskedFields(state, text) {
  try {
    return await askedQualifyFieldsForText(state, text);
  } catch (err) {
    console.error('ol-bot asked qualify fields persist classify failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Move asked-field classify credits into the turn metrics.
 *
 * @param {import('./state.js').DialogState} state
 * @param {{ credits: number }} metrics
 * @returns {void}
 */
function takeAskedQualifyCredits(state, metrics) {
  const extra = Number(state.extras?.askedQualifyCredits) || 0;
  if (!extra) return;
  metrics.credits += extra;
  state.extras.askedQualifyCredits = 0;
}

/**
 * User-message meta for file ids and this turn's classified client intent.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {object}
 */
function turnUserMeta(state) {
  return {
    ...(state.extras?.turnHasFile
      ? { hasFile: true, fileIds: state.extras.turnFileIds || [] }
      : {}),
    clientIntent: state.extras?.clientIntent || emptyClientIntent(),
  };
}

/**
 * Client lead when unanswered qualify flex had to leave the named district.
 *
 * @param {string[]|null|undefined} areas
 * @param {string} lang
 * @returns {string}
 */
function qualifyFlexAreaDroppedLead(areas, lang) {
  return namedAreaDroppedLead(areas, lang);
}

/**
 * Client-facing catalog lines for an unanswered qualify flex offer.
 *
 * @param {Array<{ apartment?: object }>} rows
 * @param {string} currency
 * @returns {string}
 */
function formatQualifyFlexOptions(rows, currency) {
  return (rows || []).slice(0, 3).map((row, index) => {
    const apt = row?.apartment || {};
    const price = apt.priceForPeriod ?? apt.price;
    const availableFrom = catalogAvailableFromLabel(apt.availableFrom);
    const unit = String(apt.unitNumber || '').trim();
    const bits = [
      unit ? `Unit ${unit}` : '',
      apt.title || apt.area || '',
      availableFrom ? `from ${availableFrom}` : '',
      price != null && price !== '' ? `${price}${currency ? ` ${currency}` : ''}` : '',
    ].filter(Boolean);
    const link = String(apt.link || '').trim();
    return `${index + 1}. ${bits.join(', ')}${link ? `\n[url=${link}]${link}[/url]` : ''}`.trim();
  }).filter(Boolean).join('\n');
}

/**
 * Client-facing catalog pack for empty-reply safety.
 *
 * @param {import('./state.js').DialogState} state
 * @param {Array<{ apartment?: object }>} rows
 * @param {{ lastSearchApartments?: object[], lastSearchCount?: number }|null|undefined} runtime
 * @returns {string}
 */
function catalogOfferSafetyText(state, rows, runtime) {
  const options = formatQualifyFlexOptions(rows, String(state.extras?.currency || ''));
  if (!options) return '';
  return ensureCatalogOfferCaption(options, state, runtime);
}

/**
 * Short recap of already shown catalog prices when the model turn produced no safe text.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} lang
 * @returns {string}
 */
function shownCatalogPriceSafetyText(state, lang) {
  const currency = String(state.extras?.currency || '').trim();
  const lines = shownCatalogApartments(state).slice(0, 3).map((item) => {
    const unit = String(item.unitNumber || '').trim();
    const ladderPrice = Number(state.period) > 0
      ? getPriceToCheck(convertPriceVariants(item), state.period)
      : null;
    const price = ladderPrice ?? item.priceForPeriod ?? item.price;
    const bits = [
      unit ? `Unit ${unit}` : String(item.title || '').trim(),
      price != null && price !== '' ? `${price}${currency ? ` ${currency}` : ''}` : '',
    ].filter(Boolean);
    return bits.join(': ');
  }).filter(Boolean);
  if (!lines.length) return '';
  const budget = Number(state.budget);
  const budgetBit = budget > 0
    ? (lang === 'ru'
      ? ` Ваш бюджет ${budget}${currency ? ` ${currency}` : ''}.`
      : lang === 'yue'
        ? ` 你嘅預算係 ${budget}${currency ? ` ${currency}` : ''}。`
        : ` Your budget is ${budget}${currency ? ` ${currency}` : ''}.`)
    : '';
  if (lang === 'ru') {
    return `Уже показанный вариант: ${lines.join('; ')}.${budgetBit} Этот вариант подходит?`;
  }
  if (lang === 'yue') {
    return `已經顯示嘅選擇：${lines.join('； ')}。${budgetBit}呢個選擇得唔得？`;
  }
  return `The option already shown is ${lines.join('; ')}.${budgetBit} Does this option work?`;
}

/**
 * Clarify already shown catalog options without listing the same links again.
 *
 * @param {string} lang
 * @returns {string}
 */
function shownCatalogClarifySafetyText(lang) {
  if (lang === 'ru') return 'Это текущие показанные варианты. Что уточнить по ним?';
  if (lang === 'yue') return '呢啲係而家顯示緊嘅選擇。想再問邊樣？';
  return 'These are the options already shown. What would you like to know about them?';
}

/**
 * Occupancy follow-up for already shown options when the model turn produced no safe text.
 *
 * @param {string} lang
 * @returns {string}
 */
function shownCatalogOccupancySafetyText(lang) {
  if (lang === 'ru') {
    return 'Менеджер подтвердит, доступны ли эти варианты для такого числа жильцов. Какой вариант вам подходит?';
  }
  if (lang === 'yue') {
    return '經理會確認呢啲選擇係咪適合呢個人數。你想考慮邊個？';
  }
  return 'A manager will confirm whether these options are available for this number of people. Which option would you like to consider?';
}

/**
 * Direct answer when the client asked whether a shown type exists at a named amount.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} lang
 * @returns {string}
 */
function shownCatalogTypePriceSafetyText(state, lang) {
  const amount = shownTypePriceAskAmount(state.extras?.lastClientText);
  if (!amount) return '';
  const currency = String(state.extras?.currency || '').trim();
  const money = `${amount}${currency ? ` ${currency}` : ''}`;
  if (shownCatalogHasAmount(state, amount)) {
    return shownCatalogPriceSafetyText(state, lang);
  }
  if (lang === 'ru') {
    return `Нет, варианта за ${money} среди показанных нет. Можно смотреть уже показанные варианты или другой тип.`;
  }
  if (lang === 'yue') {
    return `冇，已經顯示嘅選擇冇 ${money}。可以睇已經顯示嘅選擇，或者轉其他類型。`;
  }
  return `No, there is no option at ${money} among the shown listings. We can look at the options already shown, or at another type.`;
}

/**
 * Sharing facts for already shown room options when the model turn produced no safe text.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} lang
 * @returns {string}
 */
function shownCatalogSharingSafetyText(state, lang) {
  const rows = shownCatalogApartments(state);
  const rooms = rows.filter((item) => {
    const code = roomsFromCatalogType(item.type);
    return code === 10 || code === 11;
  });
  if (!rooms.length) {
    if (!rows.length) return '';
    if (lang === 'ru') return 'Нет, это отдельные квартиры, не общие комнаты. Какой вариант вам подходит?';
    if (lang === 'yue') return '唔係，呢啲係獨立單位，唔係共用房間。你想考慮邊個？';
    return 'No, these are private apartments, not shared rooms. Which option would you like to consider?';
  }
  const hasEnsuite = rooms.some((item) => roomsFromCatalogType(item.type) === 11);
  const hasStudio = rows.some((item) => {
    const code = roomsFromCatalogType(item.type);
    return code === 0 || code === 1 || code === 2 || code === 3;
  });
  if (lang === 'ru') {
    const roomBit = hasEnsuite
      ? 'В ensuite своя ванная, общая зона обычно общая.'
      : 'В single room своя спальня, ванная и гостиная общие.';
    return hasStudio ? `${roomBit} Студия или квартира — отдельное жильё.` : roomBit;
  }
  if (lang === 'yue') {
    const roomBit = hasEnsuite
      ? 'Ensuite 有獨立浴室，客廳通常共用。'
      : 'Single room 有獨立睡房，浴室同客廳係共用。';
    return hasStudio ? `${roomBit}Studio 或者 apartment 係獨立單位。` : roomBit;
  }
  const roomBit = hasEnsuite
    ? 'The ensuite has a private bathroom; the living area is usually shared.'
    : 'The single room has a private bedroom; the bathroom and living area are shared.';
  return hasStudio ? `${roomBit} The studio or apartment is a private unit.` : roomBit;
}

/**
 * Confirm line built from the shown flex options.
 *
 * @param {import('./state.js').DialogState} state
 * @param {Array<{ apartment?: object }>} rows
 * @param {string} lang
 * @returns {string}
 */
function qualifyFlexTerms(state, rows, lang) {
  const dates = [...new Set((rows || []).map((row) => catalogAvailableFromLabel(row?.apartment?.availableFrom)).filter(Boolean))];
  const prices = (rows || [])
    .map((row) => Number(row?.apartment?.priceForPeriod ?? row?.apartment?.price))
    .filter((n) => Number.isFinite(n) && n > 0);
  const currency = String(state.extras?.currency || '').trim();
  const moveIn = state.routingMoveInDate || state.savedMoveInDate || dates[0] || '';
  const price = prices.length
    ? (Math.min(...prices) === Math.max(...prices)
      ? `${Math.min(...prices)}${currency ? ` ${currency}` : ''}`
      : `${Math.min(...prices)}–${Math.max(...prices)}${currency ? ` ${currency}` : ''}`)
    : '';
  const period = Number(state.period) >= 1 ? String(state.period) : '';
  const periodHasUnit = /month|мес|個月|月/i.test(period);
  if (lang === 'ru') {
    return [
      moveIn ? `Заезд: ${moveIn}` : '',
      price ? `Цена: ${price}` : '',
      period ? `Срок: ${period}${periodHasUnit ? '' : ' мес.'}` : '',
    ].filter(Boolean).join('. ');
  }
  if (lang === 'yue') {
    return [
      moveIn ? `入住：${moveIn}` : '',
      price ? `價錢：${price}` : '',
      period ? `租期：${period}${periodHasUnit ? '' : ' 個月'}` : '',
    ].filter(Boolean).join('。');
  }
  return [
    moveIn ? `Move-in: ${moveIn}` : '',
    price ? `Price: ${price}` : '',
    period ? `Stay: ${period}${periodHasUnit ? '' : ' month(s)'}` : '',
  ].filter(Boolean).join('. ');
}

/**
 * @param {Array<object>} analysis
 * @param {string} type
 * @param {string} title
 * @param {number} durationSec
 * @param {unknown} content
 */
function pushAnalysis(analysis, type, title, durationSec, content) {
  analysis.push({
    type,
    title,
    duration_sec: durationSec,
    content: content == null ? null : content,
  });
}

/**
 * Hide catalog search tools until stay length is saved.
 *
 * @param {object[]} tools
 * @param {import('./state.js').DialogState} state
 * @returns {object[]}
 */
function restrictCatalogToolsUntilStay(tools, state) {
  if (!Array.isArray(tools)) return tools;
  if (Number(state.period) > 0 || state.extras?.qualifyFlexOffer) return tools;
  return tools.filter((row) => {
    const name = row?.function?.name;
    return name !== 'search_apartments' && name !== 'get_min_price';
  });
}

/**
 * Hide catalog search tools when the client asked about already shown options.
 *
 * @param {object[]} tools
 * @param {import('./state.js').DialogState} state
 * @returns {object[]}
 */
function restrictCatalogToolsOnShownQuestion(tools, state) {
  if (!Array.isArray(tools)) return tools;
  if (!shownCatalogQuestionBlocksSearch(state)) return tools;
  return tools.filter((row) => {
    const name = row?.function?.name;
    return name !== 'search_apartments' && name !== 'get_min_price';
  });
}

/**
 * Hide unit lookup until the client named a unit or catalog link.
 *
 * @param {object[]} tools
 * @param {import('./state.js').DialogState} state
 * @returns {object[]}
 */
function restrictUnitLookupTool(tools, state) {
  if (!Array.isArray(tools)) return tools;
  if (namedUnitFromDialog(state) || textHasListingHint(state.extras?.lastClientText)) return tools;
  return tools.filter((row) => row?.function?.name !== 'get_apartment_by_unit_number');
}

/**
 * True when the current admin scope still exposes a catalog tool.
 *
 * @param {object} runtime
 * @param {string} name
 * @returns {boolean}
 */
function runtimeHasScopeTool(runtime, name) {
  return Array.isArray(runtime?.scopeToolNames) && runtime.scopeToolNames.includes(name);
}

/**
 * Load admin tools for a scope and apply the same runtime hides as a live turn.
 *
 * @param {string} scopeKey
 * @param {import('./state.js').DialogState} state
 * @param {import('./templates.js').TemplateLoadOpts} templateOpts
 * @returns {Promise<object[]>}
 */
async function loadRestrictedScopeTools(scopeKey, state, templateOpts) {
  return restrictUnitLookupTool(
    restrictCatalogToolsOnShownQuestion(
      restrictCatalogToolsUntilStay(
        restrictChatStatusTool(
          await loadToolSchemas(scopeKey, templateOpts),
          state,
        ),
        state,
      ),
      state,
    ),
    state,
  );
}

/**
 * Replace the current-turn tool list with the active admin scope.
 *
 * @param {object[]} tools
 * @param {object} runtime
 * @param {import('./state.js').DialogState} state
 * @param {boolean} robotTurn
 * @param {import('./templates.js').TemplateLoadOpts} templateOpts
 * @returns {Promise<void>}
 */
async function reloadTurnScopeTools(tools, runtime, state, robotTurn, templateOpts) {
  const scopeKey = robotTurn
    ? 'skill:robot_message'
    : (state.activeScenario ? `scenario:${state.activeScenario}` : 'main');
  const scoped = await loadRestrictedScopeTools(scopeKey, state, templateOpts);
  tools.splice(0, tools.length, ...scoped);
  runtime.scopeToolNames = scoped.map((row) => row?.function?.name).filter(Boolean);
}

/**
 * After first connect, LLM may only call disconnected (with leave).
 *
 * @param {object[]} tools
 * @param {import('./state.js').DialogState} state
 * @returns {object[]}
 */
function restrictChatStatusTool(tools, state) {
  if (!state.statusConnected || !Array.isArray(tools)) return tools;
  return tools.map((row) => {
    if (row?.function?.name !== 'set_wikibot_in_chat_status') return row;
    const parameters = structuredClone(row.function.parameters || { type: 'object', properties: {} });
    if (parameters.properties?.status) {
      parameters.properties.status = {
        ...parameters.properties.status,
        enum: ['disconnected'],
        description: 'Only disconnected — chat already connected.',
      };
    }
    return {
      ...row,
      function: {
        ...row.function,
        description:
          'Disconnect the bot from the chat. Call ONLY status=disconnected with leave_chat. Do NOT call connected — already connected.',
        parameters,
      },
    };
  });
}

/**
 * Save postponed category and move-in date before the first postponed notice.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {Promise<void>}
 */
async function persistPostponedCrm(state) {
  if (canReplaceCategory(state.category, 'postponed')) state.category = 'postponed';
  const categoryWrite = await writeCategory(state, 'postponed');
  if (!categoryWrite?.ok) {
    throw new Error(categoryWrite?.error || 'qualify_lead postponed failed');
  }
  state.extras.crmWrites = [
    ...(state.extras.crmWrites || []),
    { tool: 'qualify_lead', ...categoryWrite },
  ];
  const moveIn = String(state.routingMoveInDate || state.savedMoveInDate || '').trim();
  if (!moveIn) {
    throw new Error('postponed move-in date missing');
  }
  const dateWrite = await writeMoveInDate(state, moveIn);
  if (!dateWrite?.ok) {
    throw new Error(dateWrite?.error || 'set_move_in_date postponed failed');
  }
  state.extras.crmWrites = [
    ...(state.extras.crmWrites || []),
    { tool: 'set_move_in_date', ...dateWrite },
  ];
}

/**
 * CRM connected flag for turns that never call the tool (early notices / LLM miss).
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} dialogId
 * @param {string} text
 * @param {string} [source]
 * @returns {Promise<void>}
 */
async function ensureChatConnected(state, dialogId, text, source = 'ensure_connected') {
  if (state.statusConnected) return;
  state.statusConnected = true;
  state.extras.botChatStatus = 'connected';
  if (!crmWritesAllowed(state)) return;
  try {
    await writeChatStatus(state, 'connected');
    state.extras.crmWrites = [
      ...(state.extras.crmWrites || []),
      { tool: 'set_wikibot_in_chat_status', ok: true, source },
    ];
  } catch (err) {
    pushLog({
      question: text,
      answer: '',
      handedOff: false,
      error: `crm_status: ${err.message}`,
      dialogId,
    });
  }
}

/**
 * Sticky reply language for this turn (never invent EN from digits-only input).
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @returns {'en'|'ru'|'yue'}
 */
function resolveReplyLang(state, text) {
  return state.language
    || detectLang(text)
    || detectLangFromTranscript(state.transcript)
    || 'en';
}

/**
 * Client reply after an empty catalog search: proven flex question, or one close.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} lang
 * @param {(key: string, lang: string) => Promise<string>} noticeFor
 * @returns {Promise<{ notice: string, safetyTag: string, handoffReason: string|null }>}
 */
export async function emptySearchSafetyReply(state, lang, noticeFor) {
  if (oobSharingAskDue(state)) {
    state.extras.oobSharingAsked = true;
    return {
      notice: oobSharingAskSafetyText(lang),
      safetyTag: 'oob_sharing_ask_safety',
      handoffReason: null,
    };
  }
  const closeNow = emptySearchHandoffDue(state) || oobCloseDue(state);
  const probe = closeNow ? { kind: null } : state.extras?.emptySearchProbe;
  let notice = emptySearchProbeSafetyText(probe, lang, String(state.extras?.currency || ''));
  if (probe?.kind) {
    return { notice, safetyTag: 'empty_search_flex_safety', handoffReason: null };
  }
  const handoffReason = closeNow ? 'empty_search_twice' : 'empty_search_no_flex';
  const closeGate = await assertHandoffAllowed(state, handoffReason);
  if (closeGate) {
    return {
      notice,
      safetyTag: handoffReason === 'empty_search_twice' ? 'empty_search_twice_safety' : 'empty_search_no_flex_safety',
      handoffReason: null,
    };
  }
  notice = `${notice} ${await noticeFor('handoff', lang)}`.trim();
  return {
    notice,
    safetyTag: handoffReason === 'empty_search_twice' ? 'empty_search_twice_handoff' : 'empty_search_no_flex_handoff',
    handoffReason,
  };
}

/**
 * Early canned replies skip the LLM loop — still fill lastTurn for sandbox analysis.
 *
 * @param {import('./state.js').DialogState} state
 * @param {number} started
 * @param {string} reply
 * @param {string} tag
 * @returns {Promise<void>}
 */
async function markEarlyClientTurn(state, started, reply, tag) {
  const elapsed = Math.round((Date.now() - started) / 1000);
  /** @type {object[]} */
  const analysis = [];
  pushAnalysis(analysis, 'explanation', 'Explanation of the result', 0, tag);
  const text = String(reply || '');
  if (text) {
    pushAnalysis(analysis, 'dialog', 'Dialog', null, text.slice(0, 2000));
  }
  let bitrixCard = null;
  try {
    bitrixCard = await buildBitrixDealCardPreview(state);
    pushAnalysis(
      analysis,
      'explanation',
      'Bitrix deal card',
      0,
      bitrixCard,
    );
  } catch (err) {
    pushAnalysis(analysis, 'explanation', 'Bitrix deal card', 0, {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  state.extras = state.extras || {};
  state.extras.lastTurn = {
    reply: text,
    meta: {
      model: null,
      category: state.category,
      scenario: state.activeScenario,
      analysis,
      bitrix_deal_card: bitrixCard,
      safety_tag: tag,
      asked_fields: await persistedAskedFields(state, text),
      slots_after_hydrate: state.extras?.slotsAfterHydrate || null,
      slots_end: slotsSnapshot(state),
      tools: [],
      tools_called: [],
      filters: qualifyFiltersFromState(state),
    },
    response_sec: elapsed,
    handedOff: Boolean(state.handedOff),
  };
}

/**
 * @typedef {object} BotConfig
 * @property {string} apiKey
 * @property {number|string} botId
 * @property {string} [model]
 * @property {number} [pollMs]
 * @property {number} [catalogRefreshMs]
 */

/**
 * @param {BotConfig} config
 */
export function createBotWorker(config) {
  const apiKey = config.apiKey;
  const botId = config.botId;
  const botDbId = config.botDbId != null ? Number(config.botDbId) : null;
  const portalId = config.portalId != null ? Number(config.portalId) : null;
  const botSlug = String(config.botSlug || botId || 'bot');
  const botCrmEnabled = config.crmEnabled !== false;
  const catalogSource = String(config.catalogSource || '').trim();
  const crmWebhook = String(config.crmWebhook || '').trim();
  const currency = String(config.currency || '').trim();
  /** @type {string[]|null} */
  let allowedScenarios = Array.isArray(config.allowedScenarios) ? config.allowedScenarios.map(String) : null;
  const templateOpts = { botId: botDbId };
  const defaultModel = config.model || 'bitrix/bitrixgpt-5.5-thinking';
  let currentModel = defaultModel;
  const pollMs = config.pollMs || 3000;
  const catalogRefreshMs = config.catalogRefreshMs || 60 * 60 * 1000;
  let catalogRefreshBusy = false;
  const messageDebounceMs = config.messageDebounceMs != null
    ? Math.max(0, Number(config.messageDebounceMs) || 0)
    : Math.max(0, Number(process.env.MESSAGE_DEBOUNCE_MS || 30000) || 0);
  const lineId = config.openlineId != null && String(config.openlineId) !== ''
    ? String(config.openlineId)
    : null;
  /** @type {Set<string>} */
  const processingDialogs = new Set();

  /**
   * Live settings for no-code (re-read; settings cache TTL 5s).
   *
   * @returns {Promise<{ postponedFromDate: string, catalogUrl: string }>}
   */
  async function liveBotConfig() {
    const postponedFromDate = computePostponedFromDate();
    const catalogUrlDefault = catalogSource === 'colife_hk'
      ? 'https://colife.hk/catalog'
      : 'https://colife.ae/catalog';
    const catalogUrl = String(
      await getBotSetting(botDbId, 'catalog_url', config.catalogUrl || catalogUrlDefault),
    ).trim() || catalogUrlDefault;
    templateOpts.postponedFromDate = postponedFromDate;
    return { postponedFromDate, catalogUrl };
  }

  /**
   * @returns {Promise<Record<string, { ru?: string, en?: string }>>}
   */
  async function noticesMap() {
    await requireSkillName(botDbId, 'client_notices');
    const body = await loadTemplate('skill:client_notices', 'instruction', templateOpts);
    if (!String(body || '').trim()) {
      throw new Error(`client_notices template empty botId=${botDbId ?? 'null'}`);
    }
    return parseClientNotices(body);
  }

  /**
   * Client-facing copy from admin skill:client_notices (gate logic stays in code).
   *
   * @param {string} key
   * @param {string|null|undefined} lang
   * @param {Record<string, string|number|null|undefined>} [vars]
   * @returns {Promise<string>}
   */
  /**
   * Human-readable postponed threshold for client notices.
   *
   * @param {string} raw
   * @param {string|null|undefined} lang
   * @returns {string}
   */
  function formatPostponedDateLabel(raw, lang) {
    const s = String(raw || '').trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return s;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (!(y > 0 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return s;
    if (lang === 'ru') {
      const months = [
        'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
        'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
      ];
      return `${d} ${months[mo - 1]} ${y}`;
    }
    if (lang === 'yue') {
      return `${y}年${mo}月${d}日`;
    }
    const months = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December',
    ];
    return `${d} ${months[mo - 1]} ${y}`;
  }

  async function clientNotice(key, lang, vars = {}) {
    const live = await liveBotConfig();
    return renderClientNotice(await noticesMap(), key, lang, {
      catalogUrl: live.catalogUrl,
      postponedFromDate: formatPostponedDateLabel(live.postponedFromDate, lang),
      ...vars,
    });
  }

  /**
   * First client-facing reply in a dialog always starts with greeting intro.
   *
   * @param {import('./state.js').DialogState} state
   * @param {string} lang
   * @param {string} body
   * @returns {Promise<string>}
   */
  async function ensureClientOpening(state, lang, body) {
    if (state.introduced) return String(body || '').trim();
    const intro = greetingIntroOnly(await clientNotice('greeting', lang));
    return mergeOpeningGreeting(intro, body);
  }

  /**
   * Operator keyboard labels from skill:client_notices#btn_operator.
   *
   * @returns {Promise<object[]>}
   */
  async function operatorKeyboard() {
    const map = await noticesMap();
    const en = renderClientNotice(map, 'btn_operator', 'en');
    const ru = renderClientNotice(map, 'btn_operator', 'ru');
    return [
      {
        TEXT: en,
        ACTION: 'SEND',
        ACTION_VALUE: '/operator',
        BG_COLOR_TOKEN: 'primary',
      },
      {
        TEXT: ru,
        ACTION: 'SEND',
        ACTION_VALUE: '/operator',
      },
    ];
  }
  let offset;
  let inboxRestored = false;
  /** @type {Map<string, Array<{ text: string, event: object }>>} */
  const liveInbox = new Map();
  let stopped = false;
  let busy = false;
  let lastCatalogRefresh = null;
  const store = new DialogStore();
  /** @type {Set<string>} */
  const processedMessageIds = new Set();
  const log = [];
  /** @type {Map<string, {startedAt: number, responses: number[], credits: number, messages: number}>} */
  const chatMetrics = new Map();

  function pushLog(entry) {
    log.push({ ...entry, at: new Date().toISOString() });
    if (log.length > 200) log.shift();
  }

  function markProcessed(key) {
    if (!key) return false;
    if (processedMessageIds.has(key)) return true;
    processedMessageIds.add(key);
    if (processedMessageIds.size > 2000) {
      const first = processedMessageIds.values().next().value;
      processedMessageIds.delete(first);
    }
    return false;
  }

  /**
   * @param {string} dialogId
   * @param {{ text: string, event: object }} part
   */
  function inboxAdd(dialogId, part) {
    const id = String(dialogId || '');
    if (!id || id.startsWith('sandbox:')) return;
    const parts = liveInbox.get(id) || [];
    parts.push({ text: String(part?.text || ''), event: part.event });
    liveInbox.set(id, parts);
  }

  /**
   * Persist unanswered live debounce packets so a restart can restore them.
   *
   * @returns {Promise<void>}
   */
  async function persistLiveInbox() {
    if (!botDbId) return;
    /** @type {Record<string, Array<{ text: string, event: object }>>} */
    const dialogs = {};
    for (const [dialogId, parts] of liveInbox) {
      if (!parts.length) continue;
      dialogs[dialogId] = parts;
    }
    await setBotSetting(botDbId, 'event_inbox', JSON.stringify({ dialogs }));
  }

  /**
   * Restore unanswered live packets after process restart.
   *
   * @returns {Promise<void>}
   */
  async function restoreLiveInbox() {
    if (inboxRestored) return;
    if (!botDbId || messageDebounceMs <= 0) {
      inboxRestored = true;
      return;
    }
    const stored = await getBotSettingJson(botDbId, 'event_inbox', { dialogs: {} });
    const dialogs = stored && typeof stored === 'object' && stored.dialogs && typeof stored.dialogs === 'object'
      ? stored.dialogs
      : {};
    for (const [dialogId, parts] of Object.entries(dialogs)) {
      if (!dialogId || String(dialogId).startsWith('sandbox:') || !Array.isArray(parts)) continue;
      for (const part of parts) {
        const event = part?.event;
        if (!event || typeof event !== 'object') continue;
        if (shouldInspectMessageAuthor(event) && await isStaffMessageEvent(event)) {
          await handleStaffTakeover(event);
          break;
        }
        const packed = { text: String(part?.text || ''), event };
        inboxAdd(dialogId, packed);
        messageDebouncer.enqueue(String(dialogId), packed);
      }
    }
    const restoredDialogs = liveInbox.size;
    if (restoredDialogs) {
      console.log(`ol-bot restore inbox dialogs=${restoredDialogs}`);
    }
    inboxRestored = true;
  }

  /**
   * @param {import('./state.js').DialogState|null|undefined} state
   * @param {string} [dialogId]
   */
  function isSandbox(state, dialogId = '') {
    return Boolean(state?.extras?.sandbox) || String(dialogId || '').startsWith('sandbox:');
  }

  /**
   * Persist a live client turn and refresh the chat row.
   *
   * @param {import('./state.js').DialogState} state
   * @param {string} dialogId
   * @param {number|string|null} chatId
   * @param {string} userText
   * @param {string} assistantText
   * @param {string} tag
   * @param {number} started
   * @param {{ persistUser?: boolean }} [opts]
   * @returns {Promise<void>}
   */
  async function persistClientTurn(state, dialogId, chatId, userText, assistantText, tag, started, opts = {}) {
    const text = String(assistantText || '');
    if (String(state.extras?.lastTurn?.reply || '') !== text) {
      await markEarlyClientTurn(state, started, text, tag);
    }
    if (isSandbox(state, dialogId)) return;
    const m = metricsFor(dialogId, chatId);
    const elapsed = Math.round((Date.now() - started) / 1000);
    takeAskedQualifyCredits(state, m);
    const lastMeta = state.extras?.lastTurn?.meta && typeof state.extras.lastTurn.meta === 'object'
      ? state.extras.lastTurn.meta
      : {};
    await persistLiveTurn({
      chatId: m.chatId,
      dialogId: m.dialogId,
      userText,
      assistantText,
      responseSec: elapsed,
      credits: m.credits,
      meta: {
        ...lastMeta,
        safety_tag: tag,
        slots_end: lastMeta.slots_end || slotsSnapshot(state),
        filters: qualifyFiltersFromState(state),
      },
      userMeta: turnUserMeta(state),
      persistUser: opts.persistUser,
    });
    await upsertChat({
      portal_id: portalId || null,
      bot_id: botDbId || null,
      chat_id: m.chatId,
      dialog_id: m.dialogId,
      deal_id: state.dealId || null,
      started_at: new Date(m.startedAt).toISOString().slice(0, 19).replace('T', ' '),
      ended_at: null,
      messages_count: m.messages,
      duration_sec: Math.round((Date.now() - m.startedAt) / 1000),
      first_response_sec: m.responses[0] ?? null,
      avg_response_sec: m.responses.length
        ? Math.round(m.responses.reduce((a, b) => a + b, 0) / m.responses.length)
        : null,
      max_response_sec: m.responses.length ? Math.max(...m.responses) : null,
      escalated: state.handedOff ? 1 : 0,
      escalate_reason: state.handedOff ? (state.extras?.escalateReason || null) : null,
      escalate_bucket: state.handedOff ? bucketEscalateReason(state.extras?.escalateReason || '') : null,
      credits: m.credits,
      tags: state.activeScenario || state.category || null,
      category: state.category,
      line_id: lineId,
    });
  }

  /**
   * Run a catalog tool from empty-reply safety and keep the turn trace.
   *
   * @param {import('./state.js').DialogState} state
   * @param {object} runtime
   * @param {string} name
   * @param {object} args
   * @returns {Promise<object>}
   */
  async function runSafetyTool(state, runtime, name, args) {
    pushAnalysis(runtime.analysis, 'function_call', 'Function call', 0, { name, args, forced: true });
    const toolStarted = Date.now();
    const result = await executeTool(state, name, args, runtime);
    const summarized = summarizeToolResult(result, state.language);
    runtime.toolTrace.push({ name, args, result: summarized, forced: true });
    pushAnalysis(
      runtime.analysis,
      'function_call_result',
      'Function call result',
      secFromMs(Date.now() - toolStarted),
      summarized,
    );
    return result;
  }

  /**
   * Last-resort client reply when the model turn produced no safe text.
   *
   * @param {import('./state.js').DialogState} state
   * @param {string} lang
   * @param {object} runtime
   * @returns {Promise<{ notice: string, safetyTag: string, reaskKey: string|null, handoffReason: string|null }>}
   */
  async function emptyReplyRecover(state, lang, runtime) {
    const withLead = (text) => String(text || '').trim();
    const shownRows = Array.isArray(runtime.lastSearchApartments) ? runtime.lastSearchApartments : [];
    if (shownRows.length) {
      return {
        notice: withLead(catalogOfferSafetyText(state, shownRows, runtime)),
        safetyTag: 'catalog_empty_reply_safety',
        reaskKey: null,
        handoffReason: null,
      };
    }
    if (state.extras?.lastSearchNotFound) {
      const safety = await emptySearchSafetyReply(state, lang, clientNotice);
      return {
        notice: withLead(safety.notice),
        safetyTag: safety.safetyTag,
        reaskKey: null,
        handoffReason: safety.handoffReason,
      };
    }
    const missingKey = nextMissingQualifyNoticeKey(state);
    if (missingKey !== 'continue_known') {
      return {
        notice: withLead(await clientNotice(missingKey, lang)),
        safetyTag: 'qualify_empty_reply_safety',
        reaskKey: missingKey,
        handoffReason: null,
      };
    }
    if ((state.shownLinks || []).length) {
      const typePrice = shownCatalogTypePriceSafetyText(state, lang);
      if (typePrice) {
        return {
          notice: withLead(typePrice),
          safetyTag: 'shown_catalog_type_price_safety',
          reaskKey: null,
          handoffReason: null,
        };
      }
      if (
        state.extras?.shownCatalogPriceAskedThisTurn
        || shownCatalogRepeatedBudgetThisTurn(state, state.extras?.lastClientText)
      ) {
        const recap = shownCatalogPriceSafetyText(state, lang);
        if (recap) {
          return {
            notice: withLead(recap),
            safetyTag: 'shown_catalog_price_safety',
            reaskKey: null,
            handoffReason: null,
          };
        }
      }
      if (
        clientIntentFlag(state, 'offerReject')
        && !state.extras?.offerFeedbackDone
      ) {
        return {
          notice: withLead(await clientNotice('ask_offer_feedback', lang)),
          safetyTag: 'shown_links_empty_reply_safety',
          reaskKey: 'ask_offer_feedback',
          handoffReason: null,
        };
      }
      if (lastClientAskedSharing(state)) {
        const sharing = shownCatalogSharingSafetyText(state, lang);
        if (sharing) {
          return {
            notice: withLead(sharing),
            safetyTag: 'shown_catalog_sharing_safety',
            reaskKey: null,
            handoffReason: null,
          };
        }
      }
      if (
        shownPackMissesRequestedApartment(state)
        && runtimeHasScopeTool(runtime, 'search_apartments')
        && searchFiltersReady(state)
      ) {
        const result = await runSafetyTool(state, runtime, 'search_apartments', {
          price: state.budget,
          period: state.period,
          types: coerceTypesForApartmentIntent(state, state.types),
          area: state.area,
          ...catalogMoveInSearchArgs(state),
          exclude_ids: state.excludeIds,
        });
        const rows = Array.isArray(result?.apartments) ? result.apartments : [];
        if (rows.length) {
          return {
            notice: withLead(catalogOfferSafetyText(state, rows, runtime)),
            safetyTag: 'catalog_empty_reply_safety',
            reaskKey: null,
            handoffReason: null,
          };
        }
      }
      if (/^\?+$/.test(String(state.extras?.lastClientText || '').trim())) {
        const recap = shownCatalogPriceSafetyText(state, lang);
        if (recap) {
          return {
            notice: withLead(recap),
            safetyTag: 'shown_catalog_price_safety',
            reaskKey: null,
            handoffReason: null,
          };
        }
      }
      if (state.extras?.sharingMultiResidentHandoff) {
        return {
          notice: withLead(shownCatalogOccupancySafetyText(lang)),
          safetyTag: 'shown_catalog_occupancy_safety',
          reaskKey: null,
          handoffReason: null,
        };
      }
      if (!(Number(state.extras?.catalogMinPrice) > 0)) {
        const catalogMin = catalogGeneralMinPrice(
          portalId,
          state.period,
          occupancyGuestCount(state),
          state.extras?.currency,
        );
        if (catalogMin != null) state.extras.catalogMinPrice = catalogMin;
      }
      if (oobSharingAskDue(state)) {
        state.extras.oobSharingAsked = true;
        return {
          notice: withLead(oobSharingAskSafetyText(lang)),
          safetyTag: 'oob_sharing_ask_safety',
          reaskKey: null,
          handoffReason: null,
        };
      }
      const clarify = shownCatalogClarifySafetyText(lang);
      if (clarify) {
        return {
          notice: withLead(clarify),
          safetyTag: 'shown_catalog_clarify_safety',
          reaskKey: null,
          handoffReason: null,
        };
      }
      return {
        notice: withLead(await clientNotice('ask_offer_feedback', lang)),
        safetyTag: 'shown_links_empty_reply_safety',
        reaskKey: 'ask_offer_feedback',
        handoffReason: null,
      };
    }
    const leaveGate = await assertHandoffAllowed(state, 'empty_reply', runtime);
    if (leaveGate?.error === 'offer_feedback_required') {
      return {
        notice: withLead(await clientNotice('ask_offer_feedback', lang)),
        safetyTag: 'offer_feedback_empty_reply_safety',
        reaskKey: 'ask_offer_feedback',
        handoffReason: null,
      };
    }
    const oob = state.activeScenario === 'out_of_budget' || state.category === 'out_of_budget';
    if (oob && !state.extras?.oobMinQuoted && runtimeHasScopeTool(runtime, 'get_min_price')) {
      await runSafetyTool(state, runtime, 'get_min_price', {
        types: coerceTypesForApartmentIntent(state, state.types),
        period: state.period,
      });
    }
    if (
      runtimeHasScopeTool(runtime, 'search_apartments')
      && (searchFiltersReady(state) || (oob && Number(state.budget) > 0 && Number(state.period) > 0))
    ) {
      let result = null;
      for (let i = 0; i < 8; i += 1) {
        result = await runSafetyTool(state, runtime, 'search_apartments', {
          price: state.budget,
          period: state.period,
          types: coerceTypesForApartmentIntent(state, state.types),
          area: state.area,
          ...catalogMoveInSearchArgs(state),
          exclude_ids: state.excludeIds,
        });
        const rows = Array.isArray(result?.apartments) ? result.apartments : [];
        if (rows.length) {
          return {
            notice: withLead(catalogOfferSafetyText(state, rows, runtime)),
            safetyTag: 'catalog_empty_reply_safety',
            reaskKey: null,
            handoffReason: null,
          };
        }
        if (result?.error !== 'not_found' || runtime.emptySearchLadderDone) break;
      }
      if (state.extras?.lastSearchNotFound || result?.error === 'not_found') {
        const safety = await emptySearchSafetyReply(state, lang, clientNotice);
        return {
          notice: withLead(safety.notice),
          safetyTag: safety.safetyTag,
          reaskKey: null,
          handoffReason: safety.handoffReason,
        };
      }
    }
    if (leaveGate) {
      const safety = await emptySearchSafetyReply(state, lang, clientNotice);
      return {
        notice: withLead(safety.notice),
        safetyTag: `empty_reply_blocked:${leaveGate.error}`,
        reaskKey: null,
        handoffReason: safety.handoffReason,
      };
    }
    return {
      notice: withLead(await clientNotice('fallback', lang)),
      safetyTag: 'empty_reply_handoff',
      reaskKey: null,
      handoffReason: 'empty_reply',
    };
  }

  /**
   * Show the next qualify-flex catalog pack, a proven date/filter probe, or the next missing qualify question.
   *
   * @param {import('./state.js').DialogState} state
   * @param {string} dialogId
   * @param {string|number|null} chatId
   * @param {string} text
   * @param {string} lang
   * @param {number} started
   * @returns {Promise<void>}
   */
  async function offerQualifyFlexPack(state, dialogId, chatId, text, lang, started) {
    const m = metricsFor(dialogId, chatId);
    const types = coerceTypesForApartmentIntent(state, state.types || []);
    const found = searchQualifyFlexOffers(state, loadOfferApartments(portalId), types);
    const rows = found.apartments || [];
    if (rows.length) {
      state.extras.qualifyFlexOffer = true;
      state.extras.qualifyFlexOffered = true;
      const options = formatQualifyFlexOptions(rows, String(state.extras?.currency || ''));
      const terms = qualifyFlexTerms(state, rows, lang);
      const prices = rows
        .map((row) => Number(row?.apartment?.priceForPeriod ?? row?.apartment?.price))
        .filter((n) => Number.isFinite(n) && n > 0);
      const budget = Number(state.budget);
      const budgetLead = budget > 0 && prices.length && prices.every((price) => price > budget)
        ? overBudgetOfferCaption(state, rows.length, { lastSearchApartments: rows })
        : (budget > 0 && prices.some((price) => price > budget)
          ? mixedBudgetOfferCaption(state, rows.length, { lastSearchApartments: rows })
          : '');
      const notice = [budgetLead, await clientNotice('qualify_flex_offer', lang, { options, terms })]
        .filter(Boolean)
        .join('\n\n');
      const areaLead = found.areaDropped
        ? qualifyFlexAreaDroppedLead(found.requestedArea || state.area, lang)
        : '';
      const sentNotice = [areaLead, notice].filter(Boolean).join('\n\n');
      await deliver(dialogId, state, { message: sentNotice, keyboard: await operatorKeyboard() });
      const sent = prepareClientAnswer(sentNotice, lang) || sentNotice;
      state.transcript.push(`Bot: ${sent}`);
      state.introduced = true;
      m.responses.push(Math.round((Date.now() - started) / 1000));
      await ensureChatConnected(state, dialogId, text, 'qualify_flex_offer');
      await markEarlyClientTurn(state, started, sent, 'qualify_flex_offer');
      await persistClientTurn(state, dialogId, chatId, text, sent, 'qualify_flex_offer', started);
      return;
    }
    const catalog = loadOfferApartments(portalId);
    const searchArgs = {
      area: Array.isArray(state.area) ? state.area : [],
      types,
      price: Number(state.budget) > 0 ? Number(state.budget) : 0,
      period: Number(state.period) > 0 ? Number(state.period) : undefined,
      ...catalogMoveInSearchArgs(state),
    };
    const dateMissKind = searchArgs.move_in_date
      ? catalogMoveInMissKind(searchArgs, catalog, searchArgs.move_in_date)
      : null;
    const probe = refreshEmptySearchProbe(state, catalog, {
      searchArgs,
      dateMissKind,
      dropArea: false,
    });
    if (probe?.kind) {
      const notice = emptySearchProbeSafetyText(probe, lang, String(state.extras?.currency || ''));
      await deliver(dialogId, state, { message: notice, keyboard: await operatorKeyboard() });
      const sent = prepareClientAnswer(notice, lang) || notice;
      state.transcript.push(`Bot: ${sent}`);
      state.introduced = true;
      m.responses.push(Math.round((Date.now() - started) / 1000));
      await ensureChatConnected(state, dialogId, text, 'qualify_flex_empty_probe');
      await markEarlyClientTurn(state, started, sent, 'qualify_flex_empty_probe');
      await persistClientTurn(state, dialogId, chatId, text, sent, 'qualify_flex_empty_probe', started);
      return;
    }
    const missingKey = nextMissingQualifyNoticeKey(state);
    if (missingKey !== 'continue_known') {
      const notice = await clientNotice(missingKey, lang);
      await deliver(dialogId, state, { message: notice, keyboard: await operatorKeyboard() });
      const sent = prepareClientAnswer(notice, lang) || notice;
      state.transcript.push(`Bot: ${sent}`);
      state.introduced = true;
      m.responses.push(Math.round((Date.now() - started) / 1000));
      await ensureChatConnected(state, dialogId, text, 'qualify_flex_empty_ask');
      await markEarlyClientTurn(state, started, sent, 'qualify_flex_empty_ask');
      await persistClientTurn(state, dialogId, chatId, text, sent, 'qualify_flex_empty_ask', started);
      return;
    }
    const notify = await clientNotice('handoff', lang);
    await markEarlyClientTurn(state, started, notify, 'qualify_flex_empty');
    await persistClientTurn(state, dialogId, chatId, text, notify, 'qualify_flex_empty', started);
    await runTerminal(dialogId, chatId, state, 'A', 'qualify_flex_empty', notify);
  }

  /**
   * @param {import('./state.js').DialogState} state
   * @param {{ postponedFromDate?: string|null }} live
   * @returns {'unit_miss_far'|'postponed'|null}
   */
  function dateGateAfterMoveIn(state, live) {
    if (
      state.unitLookupStatus === 'not_found'
      && state.unitNumber
      && isPostponedMoveIn(
        state.routingMoveInDate || state.savedMoveInDate,
        live.postponedFromDate,
      )
      && !state.extras?.unitMissFarNoticeSent
    ) {
      return 'unit_miss_far';
    }
    if (
      state.activeScenario === 'postponed'
      && state.extras?.routedByCode
      && !state.extras?.postponedNoticeSent
      && !state.extras?.postponedKeepFar
      && !state.extras?.postponedEarlierOk
    ) {
      return 'postponed';
    }
    return null;
  }

  /**
   * @param {import('./state.js').DialogState} state
   * @returns {Promise<{ postponedFromDate: string, catalogUrl: string }>}
   */
  async function ensureBotExtras(state) {
    const live = await liveBotConfig();
    if (botDbId) {
      allowedScenarios = await loadScenarioNames(botDbId);
    }
    state.extras = state.extras || {};
    state.extras.crmEnabled = botCrmEnabled;
    state.extras.botDbId = botDbId;
    state.extras.portalId = portalId;
    state.extras.botSlug = botSlug;
    state.extras.aiApiKey = apiKey;
    state.extras.aiModel = currentModel;
    state.extras.postponedFromDate = live.postponedFromDate;
    state.extras.catalogUrl = live.catalogUrl;
    if (currency) state.extras.currency = currency;
    if (allowedScenarios) state.extras.allowedScenarios = allowedScenarios;
    if (crmWebhook) state.extras.crmWebhook = crmWebhook;
    return live;
  }

  /**
   * @param {string} dialogId
   * @param {import('./state.js').DialogState} state
   * @param {object} fields
   */
  async function deliver(dialogId, state, fields) {
    const original = String(fields?.message || '');
    const lang = state.language || 'en';
    const msg = original ? await clientSafeAnswer(original, lang) : '';
    if (original && !msg) {
      pushLog({
        question: original.slice(0, 200),
        answer: '',
        handedOff: Boolean(state.handedOff),
        error: `blocked technical client text: ${original.slice(0, 80)}`,
        dialogId,
      });
      return { success: false, blocked: true };
    }
    const next = { ...fields, message: msg };
    if (msg) rememberShownCatalogFromText(state, msg);
    if (isSandbox(state, dialogId)) {
      if (!Array.isArray(state.extras.sandboxOut)) state.extras.sandboxOut = [];
      if (msg) state.extras.sandboxOut.push(msg);
      return { success: true };
    }
    return sendMessage(apiKey, botId, dialogId, next);
  }

  /**
   * Turn a copied notice key into client text, then drop any remaining technical leak.
   *
   * @param {string} text
   * @param {string} lang
   * @returns {Promise<string>}
   */
  async function clientSafeAnswer(text, lang) {
    const key = clientNoticeKeyFromText(text);
    const raw = key ? await clientNotice(key, lang) : text;
    return prepareClientAnswer(raw, lang);
  }

  /**
   * @param {number|string} chatId
   * @param {import('./state.js').DialogState} state
   */
  async function deliverHandoff(chatId, state) {
    if (isSandbox(state)) return { success: true };
    return handoffToOperator(apiKey, botId, chatId);
  }

  /**
   * Give the open-line session to the employee who wrote in the chat.
   *
   * @param {string} dialogId
   * @param {number|string|null} chatId
   * @param {number|string|null|undefined} authorId
   * @param {import('./state.js').DialogState} state
   * @returns {Promise<void>}
   */
  async function transferDialogToStaffAuthor(dialogId, chatId, authorId, state) {
    if (isSandbox(state, dialogId)) return;
    const userId = Number(authorId);
    if (chatId == null || !Number.isFinite(userId) || userId <= 0) {
      throw new Error('staff_message_transfer_target_missing');
    }
    try {
      const sessions = await findOpenlineSessionsByChatIds(apiKey, [chatId]);
      const session = sessions.get(String(chatId));
      if (Number(session?.operatorId) === userId) return;
    } catch (err) {
      pushLog({
        question: '',
        answer: '',
        handedOff: false,
        error: `staff_message_lookup: ${err instanceof Error ? err.message : String(err)}`,
        dialogId,
      });
    }
    await transferSessionToUser(apiKey, botId, chatId, userId);
  }

  /**
   * @param {string} dialogId
   * @param {number|string|null} chatId
   */
  function metricsFor(dialogId, chatId) {
    const key = String(chatId || dialogId);
    if (!chatMetrics.has(key)) {
      chatMetrics.set(key, {
        startedAt: Date.now(),
        responses: [],
        credits: 0,
        messages: 0,
        dialogId: String(dialogId),
        chatId: chatId != null ? String(chatId) : String(dialogId),
      });
    }
    return chatMetrics.get(key);
  }

  /**
   * @param {import('./state.js').DialogState} state
   * @returns {Promise<string>}
   */
  async function buildOperatorSummary(state) {
    await requireSkillName(botDbId, 'operator_summary');
    const skill = await loadTemplate('skill:operator_summary', 'instruction', templateOpts);
    const facts = [
      `category=${state.category || ''}`,
      `move_in=${state.routingMoveInDate || state.savedMoveInDate || ''}`,
      `period=${state.period || ''}`,
      `budget=${state.budget || ''}`,
      `types=${(state.types || []).join(',')}`,
      `area=${(state.area || []).join(',')}`,
      `unit=${state.unitNumber || ''}`,
      `links=${state.shownLinks.slice(0, 5).join(' ')}`,
      `transcript=${state.transcript.slice(-8).join(' | ')}`,
    ].join('\n');
    try {
      const model = await getAiModel(botDbId, defaultModel);
      currentModel = model;
      const completion = await chatCompletions(apiKey, {
        model,
        temperature: 0.1,
        messages: [
          { role: 'system', content: skill || 'Summarize for operator in 3 short bullets.' },
          { role: 'user', content: facts },
        ],
      });
      return String(completion?.choices?.[0]?.message?.content || '').trim();
    } catch (err) {
      console.error('operator summary failed', { botSlug, error: err?.message || err });
      return [
        `Результат: category ${state.category || '—'}; budget ${state.budget || '—'}; move-in ${state.routingMoveInDate || '—'}`,
        state.shownLinks[0] ? `Ссылки: ${state.shownLinks[0]}` : null,
        'Следующее действие: продолжить диалог с клиентом',
      ]
        .filter(Boolean)
        .join('\n');
    }
  }

  /**
   * @param {string} dialogId
   * @param {number|string} chatId
   * @param {import('./state.js').DialogState} state
   * @param {'A'|'B'} mode
   * @param {string} reason
   * @param {string} [notifyText]
   * @param {{ handoff?: boolean }} [opts]
   */
  async function runTerminal(dialogId, chatId, state, mode, reason, notifyText = '', opts = {}) {
    const handoff = opts.handoff !== false;
    if (state.handedOff && !state.terminalAPendingLeave && mode !== 'B') return;
    hydrateStateFromTranscript(state);
    enrichStateForLeave(state);
    const summary = await buildOperatorSummary(state);
    state.extras.operatorSummary = summary;
    // Client sees only the short handoff notice — summary stays in extras for CRM/logs.
    if (mode === 'A' && notifyText) {
      try {
        await deliver(dialogId, state, { message: notifyText });
      } catch (err) {
        pushLog({
          question: reason,
          answer: '',
          handedOff: true,
          error: `notify: ${err instanceof Error ? err.message : String(err)}`,
          dialogId,
        });
      }
    }
    state.handedOff = true;
    state.terminalAPendingLeave = false;
    if (crmWritesAllowed(state)) {
      try {
        state.extras.botChatStatus = 'disconnected';
        await writeChatStatus(state, 'disconnected');
        if (!state.extras.leaveCrmWritten) {
          await writeLeaveSnapshot(state);
          state.extras.crmWrites = [
            ...(state.extras.crmWrites || []),
            { tool: 'leave_chat', ok: true, source: 'runTerminal' },
          ];
        }
        state.extras.crmWrites = [
          ...(state.extras.crmWrites || []),
          { tool: 'set_wikibot_in_chat_status', ok: true, source: 'runTerminal' },
        ];
      } catch (err) {
        pushLog({ question: reason, answer: '', handedOff: true, error: `crm_leave: ${err.message}`, dialogId });
      }
    }
    if (handoff && chatId != null) {
      try {
        await deliverHandoff(chatId, state);
      } catch (err) {
        pushLog({ question: reason, answer: '', handedOff: true, error: `handoff: ${err.message}`, dialogId });
      }
    }
    const m = metricsFor(dialogId, chatId);
    const now = Date.now();
    if (!isSandbox(state, dialogId)) await upsertChat({
      portal_id: portalId || null,
      bot_id: botDbId || null,
      chat_id: m.chatId,
      dialog_id: m.dialogId,
      deal_id: state.dealId || null,
      started_at: new Date(m.startedAt).toISOString().slice(0, 19).replace('T', ' '),
      ended_at: new Date(now).toISOString().slice(0, 19).replace('T', ' '),
      messages_count: m.messages,
      duration_sec: Math.round((now - m.startedAt) / 1000),
      first_response_sec: m.responses[0] ?? null,
      avg_response_sec: m.responses.length
        ? Math.round(m.responses.reduce((a, b) => a + b, 0) / m.responses.length)
        : null,
      max_response_sec: m.responses.length ? Math.max(...m.responses) : null,
      escalated: 1,
      escalate_reason: reason.slice(0, 255),
      escalate_bucket: bucketEscalateReason(reason),
      credits: m.credits,
      tags: state.activeScenario || state.category || null,
      category: state.category,
      line_id: lineId,
    });
  }

  const messageDebouncer = createMessageDebouncer({
    delayMs: messageDebounceMs,
    /**
     * @param {string} dialogId
     * @param {Array<{ text: string, event: object }>} parts
     */
    async onFlush(dialogId, parts) {
      for (const part of parts) {
        const partEvent = part?.event;
        if (shouldInspectMessageAuthor(partEvent) && await isStaffMessageEvent(partEvent)) {
          await handleStaffTakeover(partEvent);
          return;
        }
      }
      const mergedText = mergeDebouncedTexts(parts);
      const last = parts[parts.length - 1]?.event || {};
      const data = last.data || {};
      const message = { ...(data.message || {}), text: mergedText };
      const event = {
        ...last,
        data: {
          ...data,
          message,
          chat: data.chat || { dialogId },
        },
      };
      const state = store.get(dialogId);
      if (String(dialogId).startsWith('sandbox:')) {
        state.extras = state.extras || {};
        state.extras.sandbox = true;
        state.extras.sandboxOut = [];
        state.extras.lastTurn = null;
      }
      await processIncomingMessage(event, {
        debounceParts: parts.length,
        hasFile: debouncePartsHaveFileOrVideo(parts),
      });
      if (String(dialogId).startsWith('sandbox:')) {
        await finalizeSandboxFlush(dialogId, mergedText, parts.length);
      }
      const leftover = messageDebouncer.snapshot(dialogId);
      const previous = liveInbox.get(String(dialogId)) || [];
      if (leftover.length) liveInbox.set(String(dialogId), leftover);
      else liveInbox.delete(String(dialogId));
      try {
        await persistLiveInbox();
      } catch (err) {
        if (previous.length) liveInbox.set(String(dialogId), previous);
        else liveInbox.delete(String(dialogId));
        throw err;
      }
    },
  });

  /**
   * Persist sandbox flush and push into pull queue for the UI.
   *
   * @param {string} dialogId
   * @param {string} userText
   * @param {number} partsCount
   * @returns {Promise<object>}
   */
  async function finalizeSandboxFlush(dialogId, userText, partsCount) {
    const state = store.get(dialogId);
    const chatId = String(dialogId).replace(/^sandbox:([^:]+):/, 'sandbox-$1-') || `sandbox-${botSlug}-${Date.now()}`;
    const last = state.extras?.lastTurn || {};
    const out = Array.isArray(state.extras?.sandboxOut) ? state.extras.sandboxOut : [];
    const reply = String(last.reply || out.join('\n') || '').trim();
    const payload = {
      ok: true,
      bot: botSlug,
      reply,
      meta: last.meta || null,
      response_sec: last.response_sec ?? null,
      handedOff: Boolean(state.handedOff || last.handedOff),
      userText,
      parts: partsCount,
      state: {
        category: state.category,
        scenario: state.activeScenario,
        language: state.language,
        budget: state.budget,
        period: state.period,
        types: state.types,
        area: state.area,
        unitNumber: state.unitNumber,
      },
    };
    try {
      await persistSandboxTurn({
        botId: botDbId,
        portalId,
        chatId,
        dialogId,
        userText,
        reply,
        responseSec: last.response_sec ?? null,
        meta: last.meta || null,
        userMeta: turnUserMeta(state),
        category: state.category || null,
        tags: state.activeScenario || null,
        escalated: Boolean(state.handedOff || last.handedOff),
      });
    } catch (err) {
      console.error('persistSandboxTurn failed', { chatId, error: err?.message || err });
    }
    state.extras = state.extras || {};
    if (!Array.isArray(state.extras.sandboxPullQueue)) state.extras.sandboxPullQueue = [];
    state.extras.sandboxPullQueue.push(payload);
    return payload;
  }

  /**
   * Resolve the Bitrix user who wrote this open-line message.
   *
   * @param {object} event
   * @returns {Promise<object|null>}
   */
  async function resolveMessageAuthor(event) {
    const data = event?.data || {};
    const user = data.user;
    const dialogId = data.chat?.dialogId;
    const authorId = Number(data.message?.authorId ?? user?.id);
    if (String(dialogId || '').startsWith('sandbox:')) return user || null;
    if (
      authorFlagsConclusive(user)
      && Number(user.id ?? authorId) === authorId
      && (isStaffOlUser(user) || isConnectorOlUser(user))
    ) {
      return user;
    }
    if (dialogId) {
      try {
        const users = await listChatUsers(apiKey, dialogId);
        const hit = (Array.isArray(users) ? users : []).find((row) => Number(row?.id) === authorId);
        if (hit && authorFlagsConclusive(hit) && (isStaffOlUser(hit) || isConnectorOlUser(hit))) {
          return hit;
        }
      } catch (err) {
        pushLog({
          question: String(data.message?.text || ''),
          answer: '',
          handedOff: false,
          error: `staff_author_lookup: ${err instanceof Error ? err.message : String(err)}`,
          dialogId,
        });
      }
    }
    if (!Number.isFinite(authorId) || authorId <= 0) {
      throw new Error('staff_author_unresolved');
    }
    const portalUser = await getPortalUser(apiKey, authorId);
    if (portalUser) {
      return {
        id: authorId,
        bot: false,
        connector: false,
        intranetUser: true,
        type: 'user',
        extranet: false,
        userType: portalUser.userType || 'employee',
      };
    }
    return {
      id: authorId,
      connector: true,
      type: 'extranet',
      extranet: true,
      externalAuthId: 'imconnector',
    };
  }

  /**
   * Employee wrote in the open line (not the connector client).
   *
   * @param {object} event
   * @returns {Promise<boolean>}
   */
  async function isStaffMessageEvent(event) {
    const author = await resolveMessageAuthor(event);
    const staff = isStaffOlUser(author);
    const dialogId = event?.data?.chat?.dialogId;
    if (dialogId && !String(dialogId).startsWith('sandbox:')) {
      const authorId = event?.data?.message?.authorId ?? author?.id ?? '';
      console.log(
        `ol-bot author dialog=${dialogId} author=${authorId} staff=${staff ? 1 : 0}`
        + ` connector=${author?.connector ?? ''} intranet=${author?.intranetUser ?? ''}`
        + ` type=${author?.type ?? ''} userType=${author?.userType ?? ''}`,
      );
    }
    return staff;
  }

  /**
   * Staff takeover: drop pending client debounce, give the session to the employee, do not answer them.
   *
   * @param {object} event
   * @returns {Promise<void>}
   */
  async function handleStaffTakeover(event) {
    const dialogId = event?.data?.chat?.dialogId;
    if (!dialogId) return;
    const key = String(dialogId);
    while (processingDialogs.has(key)) {
      await new Promise((resolve) => {
        setTimeout(resolve, 40);
      });
    }
    processingDialogs.add(key);
    try {
      await handleStaffTakeoverLocked(event);
    } finally {
      processingDialogs.delete(key);
    }
  }

  /**
   * Staff takeover body. Caller holds the dialog processing lock.
   *
   * @param {object} event
   * @returns {Promise<void>}
   */
  async function handleStaffTakeoverLocked(event) {
    const data = event?.data || {};
    const message = data.message || {};
    const dialogId = data.chat?.dialogId;
    const chatId = data.chat?.id;
    const text = String(message.text || '').trim();
    if (!dialogId) return;

    const messageId = message.id ?? message.messageId ?? event.eventId;
    const dedupeKey = messageId != null
      ? `m:${messageId}`
      : `d:${dialogId}:${text}:${message.date || ''}`;
    if (markProcessed(dedupeKey)) return;

    messageDebouncer.clear(String(dialogId));
    liveInbox.delete(String(dialogId));
    await persistLiveInbox();

    const state = store.get(dialogId);
    await ensureBotExtras(state);
    if (String(dialogId).startsWith('sandbox:')) {
      state.extras.sandbox = true;
      if (!Array.isArray(state.extras.sandboxOut)) state.extras.sandboxOut = [];
    }
    if (!state.extras?.restoredFromDb) {
      const restored = await restoreDialogFromDb(dialogId, chatId, state, botDbId);
      if (restored) hydrateStateFromTranscript(state);
    }
    if (!isSandbox(state, dialogId) && chatId != null) {
      try {
        const openlineDealId = await findOpenlineDealId(apiKey, chatId);
        if (openlineDealId) state.dealId = openlineDealId;
      } catch (err) {
        pushLog({
          question: text,
          answer: '',
          handedOff: false,
          error: `crm_deal_lookup: ${err instanceof Error ? err.message : String(err)}`,
          dialogId,
        });
      }
    }
    if (state.handedOff) return;

    try {
      await transferDialogToStaffAuthor(dialogId, chatId, message.authorId, state);
    } catch (err) {
      pushLog({
        question: text,
        answer: '',
        handedOff: false,
        error: `staff_message_transfer: ${err instanceof Error ? err.message : String(err)}`,
        dialogId,
      });
    }
    await runTerminal(dialogId, chatId, state, 'A', 'staff_message', '', { handoff: false });
    console.log(`ol-bot staff_message leave dialog=${dialogId} author=${message.authorId ?? ''}`);
    pushLog({
      question: text,
      answer: '',
      handedOff: true,
      dialogId,
      category: state.category,
      scenario: state.activeScenario,
    });
  }

  /**
   * Employee picked the open-line dialog: leave without taking the session back.
   *
   * @param {string} dialogId
   * @param {string|number} chatId
   * @param {number|string} operatorId
   * @returns {Promise<void>}
   */
  async function handleStaffPickup(dialogId, chatId, operatorId) {
    const key = String(dialogId);
    while (processingDialogs.has(key)) {
      await new Promise((resolve) => {
        setTimeout(resolve, 40);
      });
    }
    processingDialogs.add(key);
    try {
      messageDebouncer.clear(key);
      liveInbox.delete(key);
      await persistLiveInbox();
      const state = store.get(dialogId);
      await ensureBotExtras(state);
      if (!state.extras?.restoredFromDb) {
        const restored = await restoreDialogFromDb(dialogId, chatId, state, botDbId);
        if (restored) hydrateStateFromTranscript(state);
      }
      if (!isSandbox(state, dialogId) && chatId != null) {
        try {
          const openlineDealId = await findOpenlineDealId(apiKey, chatId);
          if (openlineDealId) state.dealId = openlineDealId;
        } catch (err) {
          pushLog({
            question: '',
            answer: '',
            handedOff: false,
            error: `crm_deal_lookup: ${err instanceof Error ? err.message : String(err)}`,
            dialogId,
          });
        }
      }
      await leaveStaffPickedDialog(dialogId, chatId, state, operatorId);
    } finally {
      processingDialogs.delete(key);
    }
  }

  /**
   * Leave a live dialog after a portal employee became the session operator.
   *
   * @param {string} dialogId
   * @param {number|string|null} chatId
   * @param {import('./state.js').DialogState} state
   * @param {number|string|null|undefined} operatorId
   * @returns {Promise<void>}
   */
  async function leaveStaffPickedDialog(dialogId, chatId, state, operatorId) {
    if (state.handedOff) return;
    await runTerminal(dialogId, chatId, state, 'A', 'staff_pickup', '', { handoff: false });
    console.log(`ol-bot staff_pickup leave dialog=${dialogId} operator=${operatorId}`);
    pushLog({
      question: '',
      answer: '',
      handedOff: true,
      dialogId,
      category: state.category,
      scenario: state.activeScenario,
    });
  }

  /**
   * Session operator when a portal employee already took this live dialog.
   *
   * @param {number|string|null|undefined} chatId
   * @returns {Promise<{ operatorId: number }|null>}
   */
  async function liveStaffPickedSession(chatId) {
    if (chatId == null) return null;
    const sessions = await findOpenlineSessionsByChatIds(apiKey, [chatId]);
    const session = sessions.get(String(chatId));
    if (!staffPickedOpenlineSession(session, botId)) return null;
    return { operatorId: Number(session.operatorId) };
  }

  /**
   * Leave live dialogs whose session operator is already a portal employee.
   *
   * @returns {Promise<void>}
   */
  async function leaveIfStaffPickedDialogs() {
    if (!botDbId) return;
    const chats = await listOpenLiveChats(botDbId);
    if (!chats.length) return;
    let sessions;
    try {
      sessions = await findOpenlineSessionsByChatIds(
        apiKey,
        chats.map((row) => row.chat_id),
      );
    } catch (err) {
      pushLog({
        question: '',
        answer: '',
        handedOff: false,
        error: `staff_pickup_lookup: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }
    for (const row of chats) {
      const chatId = String(row.chat_id || '').trim();
      const dialogId = String(row.dialog_id || (chatId ? `chat${chatId}` : '')).trim();
      if (!chatId || !dialogId || String(dialogId).startsWith('sandbox:')) continue;
      const session = sessions.get(chatId);
      if (!staffPickedOpenlineSession(session, botId)) continue;
      try {
        await handleStaffPickup(dialogId, chatId, session.operatorId);
      } catch (err) {
        pushLog({
          question: '',
          answer: '',
          handedOff: false,
          error: `staff_pickup: ${err instanceof Error ? err.message : String(err)}`,
          dialogId,
        });
      }
    }
  }

  /**
   * Live Bitrix path: idle debounce (~30s), reset on each new message, then one reply.
   *
   * @param {object} event
   * @returns {Promise<void>}
   */
  async function handleMessage(event) {
    const data = event?.data || {};
    const message = data.message || {};
    const dialogId = data.chat?.dialogId;
    const text = String(message.text || '').trim();
    if (!dialogId) return;
    if (await isStaffMessageEvent(event)) {
      await handleStaffTakeover(event);
      return;
    }

    const messageId = message.id ?? message.messageId ?? event.eventId;
    const dedupeKey = messageId != null
      ? `m:${messageId}`
      : `d:${dialogId}:${text}:${message.date || ''}`;
    if (markProcessed(dedupeKey)) return;

    if (String(dialogId).startsWith('sandbox:') || messageDebounceMs <= 0) {
      return processIncomingMessage(event, { debounceParts: 1 });
    }
    const packed = { text, event };
    messageDebouncer.enqueue(String(dialogId), packed);
    inboxAdd(dialogId, packed);
    await persistLiveInbox();
  }

  /**
   * @param {object} event
   * @param {{ debounceParts?: number, hasFile?: boolean }} [opts]
   */
  async function processIncomingMessage(event, opts = {}) {
    const dialogId = event?.data?.chat?.dialogId;
    if (!dialogId) return;
    const key = String(dialogId);
    if (processingDialogs.has(key)) {
      throw new Error(`dialog already processing ${key}`);
    }
    processingDialogs.add(key);
    try {
      await processIncomingMessageLocked(event, opts);
    } finally {
      processingDialogs.delete(key);
    }
  }

  /**
   * @param {object} event
   * @param {{ debounceParts?: number, hasFile?: boolean }} [opts]
   */
  async function processIncomingMessageLocked(event, opts = {}) {
    const data = event.data || {};
    const message = data.message || {};
    const dialogId = data.chat?.dialogId;
    const chatId = data.chat?.id;
    if (!dialogId) return;
    if (shouldInspectMessageAuthor(event) && await isStaffMessageEvent(event)) {
      await handleStaffTakeoverLocked(event);
      return;
    }
    await requireSkillName(botDbId, 'ignore_messages');
    const ignoreBody = await loadTemplate('skill:ignore_messages', 'instruction', templateOpts);
    if (!String(ignoreBody || '').trim()) {
      throw new Error(`ignore_messages template empty botId=${botDbId ?? 'null'}`);
    }
    const rawClientText = String(message.text || '').trim();
    message.text = stripIgnoreMessages(message.text, parseIgnoreMessages(ignoreBody));
    const text = String(message.text || '').trim();
    const packetHasFile = Boolean(opts.hasFile || eventHasFileOrVideo(event));
    const ignoreOnlyPacket = Boolean(rawClientText) && !text && !packetHasFile;

    const state = store.get(dialogId);
    const live = await ensureBotExtras(state);
    if (String(dialogId).startsWith('sandbox:')) {
      state.extras.sandbox = true;
      if (!Array.isArray(state.extras.sandboxOut)) state.extras.sandboxOut = [];
    }
    if (!state.extras?.restoredFromDb) {
      const restored = await restoreDialogFromDb(dialogId, chatId, state, botDbId);
      if (restored) hydrateStateFromTranscript(state);
    }
    if (!isSandbox(state, dialogId) && chatId != null) {
      try {
        const openlineDealId = await findOpenlineDealId(apiKey, chatId);
        if (openlineDealId) state.dealId = openlineDealId;
      } catch (err) {
        pushLog({
          question: text,
          answer: '',
          handedOff: false,
          error: `crm_deal_lookup: ${err instanceof Error ? err.message : String(err)}`,
          dialogId,
        });
      }
    }
    if (state.handedOff) return;

    if (!isSandbox(state, dialogId)) {
      try {
        const picked = await liveStaffPickedSession(chatId);
        if (picked) {
          await leaveStaffPickedDialog(dialogId, chatId, state, picked.operatorId);
          return;
        }
      } catch (err) {
        pushLog({
          question: text,
          answer: '',
          handedOff: false,
          error: `staff_pickup_lookup: ${err instanceof Error ? err.message : String(err)}`,
          dialogId,
        });
        throw err;
      }
    }
    if (ignoreOnlyPacket) return;

    if (!isSandbox(state, dialogId)) {
      try {
        await notifyNewLiveChatIfNeeded(state, {
          dialogId,
          chatId,
          portalId,
          botDbId,
        });
      } catch (err) {
        pushLog({
          question: text,
          answer: '',
          handedOff: false,
          error: `new_chat_notify: ${err instanceof Error ? err.message : String(err)}`,
          dialogId,
        });
      }
    }

    const started = Date.now();
    const m = metricsFor(dialogId, chatId);
    const parts = Number(opts.debounceParts);
    m.messages += Number.isFinite(parts) && parts > 0 ? parts : 1;
    let userTurnPersisted = false;

    const hasFile = Boolean(opts.hasFile || eventHasFileOrVideo(event));
    state.extras = state.extras || {};
    state.extras.turnHasFile = hasFile;
    state.extras.turnFileIds = messageFileIds(event?.data?.message);
    state.extras.askedQualifyCredits = 0;
    applyClientIntent(state, emptyClientIntent());
    state.extras.slotsBeforeQualifyFlex = slotsSnapshot(state);
    let listingAmount = null;
    const prevMoveIn = {
      routingMoveInDate: state.routingMoveInDate || null,
      savedMoveInDate: state.savedMoveInDate || null,
      daysToCheckin: state.extras.days_to_checkin,
      planningToMove: state.planningToMove || null,
      moveInWindowEnd: state.extras.moveInWindowEnd,
    };
    const dateText = clientTextForHydrate(
      looksLikeRobotTemplate(text) ? (freeClientText(text) || '') : text,
    );
    if (dateText && !isRobotOnlyMessage(text)) {
      await resolveActiveMarketingScenario(state, dateText, templateOpts);
      try {
        const model = await getAiModel(botDbId, defaultModel);
        currentModel = model;
        state.extras.aiModel = model;
        const extracted = await extractClientQualify({
          apiKey,
          model,
          text: dateText,
          previousDate: state.savedMoveInDate || state.routingMoveInDate || null,
          previousBotText: lastBotUtterance(state),
          previousClientText: lastClientUtterance(state),
          shortTermNoticeSent: Boolean(state.extras?.shortTermNoticeSent),
          botId: botDbId,
          portalId,
        });
        if (extracted.credits) m.credits += extracted.credits;
        keepBudgetAgainstShownListingPrice(state, extracted, dateText);
        applyClientQualifyExtract(state, extracted);
        if (extracted.moveInDate) {
          applyClientMoveInDate(state, extracted.moveInDate, extracted.moveInWindowEnd ?? null);
          if (clientNamedOwnMoveIn(dateText) || clientAskedAsapMoveIn(dateText)) {
            state.extras.marketingMoveIn = false;
          }
        } else if (resolveSlashMoveInDate(dateText)?.ambiguous) {
          state.routingMoveInDate = null;
          state.savedMoveInDate = null;
          delete state.extras.days_to_checkin;
          delete state.extras.moveInWindowEnd;
          state.planningToMove = null;
          state.extras.marketingMoveIn = false;
        }
        listingAmount = extracted.listingPrice;
        if (listingAmount != null && Number(state.budget) > 0 && Number(listingAmount) === Number(state.budget)) {
          listingAmount = null;
        }
        if (listingAmount != null && (state.shownLinks || []).length) {
          listingAmount = null;
        }
        if (
          (state.shownLinks || []).length
          && /\?/.test(dateText)
          && !clientIntentFlag(state, 'wantsEnd')
          && (extracted.listingPrice != null || shownCatalogAmountInText(state, dateText) != null)
        ) {
          state.extras.clientIntent = {
            ...(state.extras.clientIntent || {}),
            offerReject: false,
            offerRejectReason: false,
          };
        }
        state.extras.lastQualifyAreaNamed = Array.isArray(extracted.area) && extracted.area.length > 0;
        state.extras.qualifyExtractDoneThisTurn = true;
      } catch (err) {
        console.error('ol-bot qualify extract failed', {
          botSlug,
          dialogId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      const savedUpcomingMoveIn = upcomingClientMoveInDate(
        state.routingMoveInDate || state.savedMoveInDate,
      );
      const reuseSavedMarketingMoveIn = Boolean(state.extras?.marketingMoveIn) && !savedUpcomingMoveIn;
      const marketingMoveIn = marketingMoveInWindow(
        await resolveActiveMarketingScenario(state, dateText, templateOpts),
        dateText,
        new Date(),
        reuseSavedMarketingMoveIn,
      );
      if (marketingMoveIn && !resolveSlashMoveInDate(dateText)?.ambiguous) {
        applyClientMoveInDate(state, marketingMoveIn.moveInDate, marketingMoveIn.moveInWindowEnd);
        state.extras.marketingMoveIn = true;
      }
    }
    state.extras.lastClientText = dateText;
    state.extras.shownCatalogPriceAskedThisTurn = shownCatalogAmountInText(state, dateText) != null
      || shownCatalogRepeatedBudgetThisTurn(state, dateText)
      || (
        (state.shownLinks || []).length > 0
        && /^\?+$/.test(String(dateText || '').trim())
      );
    const langText = languageSourceText(text);
    const switchTo = explicitLanguageSwitch(state);
    if (switchTo) {
      state.language = switchTo;
    } else {
      const detected = detectLang(langText || '');
      if (detected) state.language = detected;
      else if (!state.language) {
        state.language = detectLangFromTranscript(state.transcript) || 'en';
      }
    }
    const fileCaptionCanLeave = textHasListingHint(text)
      || clientIntentFlag(state, 'wantsOperator')
      || clientIntentFlag(state, 'wantsBooking');
    const alreadyAskedAttachment = (Number(state.attachmentAskCount) || 0) >= 1;
    const attachmentNeedsAskPath = (!text || (hasFile && !fileCaptionCanLeave))
      && !(alreadyAskedAttachment && Boolean(text));

    if (attachmentNeedsAskPath) {
      state.routingMoveInDate = prevMoveIn.routingMoveInDate;
      state.savedMoveInDate = prevMoveIn.savedMoveInDate;
      state.extras.days_to_checkin = prevMoveIn.daysToCheckin;
      state.planningToMove = prevMoveIn.planningToMove;
      if (prevMoveIn.moveInWindowEnd) state.extras.moveInWindowEnd = prevMoveIn.moveInWindowEnd;
      else delete state.extras.moveInWindowEnd;
      const lang = resolveReplyLang(state, text);
      if (text) {
        state.transcript.push(`User: ${text}`);
        if (state.transcript.length > 40) state.transcript.splice(0, state.transcript.length - 40);
      }
      if (!alreadyAskedAttachment) {
        state.attachmentAskCount += 1;
        const ask = await ensureClientOpening(state, lang, await clientNotice('attachment', lang));
        await deliver(dialogId, state, { message: ask, keyboard: await operatorKeyboard() });
        state.transcript.push(`Bot: ${ask}`);
        state.introduced = true;
        m.responses.push(Math.round((Date.now() - started) / 1000));
        await markEarlyClientTurn(state, started, ask, 'early_attachment_ask');
        await persistClientTurn(state, dialogId, chatId, text, ask, 'early_attachment_ask', started);
        return;
      }
      const notify = await ensureClientOpening(state, lang, await clientNotice('handoff', lang));
      state.introduced = true;
      m.responses.push(Math.round((Date.now() - started) / 1000));
      const tag = hasFile ? 'file_or_video' : 'early_attachment_unreadable';
      await persistClientTurn(state, dialogId, chatId, text, notify, tag, started);
      await runTerminal(
        dialogId,
        chatId,
        state,
        'A',
        hasFile ? 'file_or_video' : 'attachment_unreadable',
        notify,
      );
      return;
    }

    if (state.terminalAPendingLeave) {
      await runTerminal(dialogId, chatId, state, 'A', 'terminal_a_continuity');
      return;
    }

    if (isRobotOnlyMessage(text)) {
      state.transcript.push(`User: ${text}`);
      if (state.transcript.length > 40) state.transcript.splice(0, state.transcript.length - 40);
      const unit = extractUnitNumber(text);
      let lookup = null;
      if (unit) {
        state.unitNumber = unit;
        const found = applyCatalogUnitToState(
          state,
          findByUnitNumber(unit, loadOfferApartments(portalId)),
        );
        if (found) {
          lookup = {
            title: found.title,
            link: found.link,
            area: found.area,
            type: found.type,
            price: found.price,
            priceVariants: found.priceVariants || [],
            availableFrom: catalogAvailableFromLabel(found.availableFrom),
          };
        }
      }
      const elapsed = Math.round((Date.now() - started) / 1000);
      m.responses.push(elapsed);
      if (!isSandbox(state, dialogId)) {
        await insertMessage({
          chat_id: m.chatId,
          dialog_id: m.dialogId,
          role: 'user',
          body: text.slice(0, 5000),
          response_sec: null,
          credits: 0,
          meta_json: JSON.stringify({ kind: 'robot_template' }),
          created_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
        });
        await insertMessage({
          chat_id: m.chatId,
          dialog_id: m.dialogId,
          role: 'assistant',
          body: '',
          response_sec: elapsed,
          credits: 0,
          meta_json: JSON.stringify({
            kind: 'robot_silent',
            unitNumber: state.unitNumber,
            unitLookupStatus: state.unitLookupStatus,
            lookup,
          }),
          created_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
        });
      }
      pushLog({
        question: text.slice(0, 200),
        answer: '',
        handedOff: false,
        dialogId,
        scenario: 'robot_message',
        unitNumber: state.unitNumber,
      });
      return;
    }

    state.transcript.push(`User: ${text}`);
    if (state.transcript.length > 40) state.transcript.splice(0, state.transcript.length - 40);
    if (!isRobotOnlyMessage(text)) {
      const earlyUnit = extractUnitNumber(text);
      if (earlyUnit) state.unitNumber = earlyUnit;
      if (state.unitNumber) {
        const hit = ensureUnitCatalogLookup(state);
        if (hit) buildUnitQuote(state, hit);
      }
      const beforeHydrate = {
        category: state.category || null,
        scenario: state.activeScenario || null,
      };
      const slotsBefore = state.extras.slotsBeforeQualifyFlex || slotsSnapshot(state);
      state.extras.slotsBeforeQualifyFlex = slotsBefore;
      const missingBefore = countMissingCoreQualify(state);
      hydrateStateFromText(state, text, {
        postponedFromDate: live.postponedFromDate,
        allowedScenarios,
      });
      state.extras.slotsAfterHydrate = slotsSnapshot(state);
      const afterHydrate = {
        category: state.category || null,
        scenario: state.activeScenario || null,
      };
      if (
        beforeHydrate.category !== afterHydrate.category
        || beforeHydrate.scenario !== afterHydrate.scenario
      ) {
        state.extras.pendingAnalysisNotes = [
          ...(state.extras.pendingAnalysisNotes || []),
          {
            title: 'Category / scenario (hydrate)',
            content: {
              source: 'hydrateStateFromText',
              from: beforeHydrate,
              to: afterHydrate,
              move_in: state.routingMoveInDate || state.savedMoveInDate || null,
              days_to_checkin: state.extras?.days_to_checkin ?? null,
              period: state.period ?? null,
              budget: state.budget ?? null,
              budget_currency: state.extras?.currency || null,
              note: 'Code routing from saved qualify slots before LLM tools.',
            },
          },
        ];
      }
      if (state.unitNumber && state.unitLookupStatus === 'found') {
        const hit = ensureUnitCatalogLookup(state);
        if (hit) buildUnitQuote(state, hit);
      }
      if (!state.unitNumber && listingAmount) {
        const hits = findCatalogByListedPrice(portalId, listingAmount);
        state.extras.listingPriceAmount = listingAmount;
        state.extras.listingPriceHits = hits.length;
        if (hits.length === 1) {
          const found = applyCatalogUnitToState(state, hits[0]);
          if (found) buildUnitQuote(state, found);
        } else if (!state.extras.listingPriceNoticeSent) {
          const lang = resolveReplyLang(state, text);
          const currency = String(state.extras?.currency || '').trim();
          const priceLabel = currency ? `${listingAmount} ${currency}` : String(listingAmount);
          const factAsk = /\?/.test(dateText)
            || /\b(?:sq\.?\s*ft|square|washroom|bathroom|lease|shared)\b/i.test(dateText)
            || /面積|呎|廁|租約/.test(dateText);
          const factBit = factAsk
            ? (lang === 'ru'
              ? ' Без названия или ссылки я не могу подтвердить детали этого объекта.'
              : lang === 'yue'
                ? ' 未有名稱或者連結，我未能確認呢個單位嘅細節。'
                : ' I cannot confirm the details of that unit without the name, number, or link.')
            : '';
          const body = hits.length === 0
            ? (lang === 'ru'
              ? `В текущем каталоге нет объекта за ${priceLabel}. Пришлите название, номер или ссылку.${factBit}`
              : lang === 'yue'
                ? `而家目錄冇 ${priceLabel} 嘅單位。請傳單位名稱、編號或者連結。${factBit}`
                : `There is currently no unit at ${priceLabel} in the catalog. Please send the apartment name, number, or link.${factBit}`)
            : (lang === 'ru'
              ? `В каталоге несколько объектов за ${priceLabel}. Пришлите название, номер или ссылку.${factBit}`
              : lang === 'yue'
                ? `目錄有幾個 ${priceLabel} 嘅單位。請傳單位名稱、編號或者連結。${factBit}`
                : `Several catalog units are listed at ${priceLabel}. Please send the apartment name, number, or link.${factBit}`);
          const notice = await ensureClientOpening(state, lang, body);
          await deliver(dialogId, state, { message: notice, keyboard: await operatorKeyboard() });
          state.transcript.push(`Bot: ${notice}`);
          state.introduced = true;
          state.extras.listingPriceNoticeSent = true;
          m.responses.push(Math.round((Date.now() - started) / 1000));
          await ensureChatConnected(state, dialogId, text, 'listing_price_lookup');
          await markEarlyClientTurn(state, started, notice, 'listing_price_lookup');
          await persistClientTurn(state, dialogId, chatId, text, notice, 'listing_price_lookup', started);
          return;
        }
      }

      const slotsAfter = state.extras.slotsAfterHydrate || {};
      const advancedQualify = ['budget', 'period', 'move_in', 'type'].some(
        (k) => Boolean(slotsAfter[k]) && slotsAfter[k] !== slotsBefore[k],
      )
        || Boolean(earlyUnit);
      const usefulOption = textHasListingHint(text);
      const missingAfter = countMissingCoreQualify(state);
      const botHasSpoken = state.transcript.some((l) => String(l).startsWith('Bot: '));
      if (
        missingAfter >= 3
        && missingBefore >= 3
        && !advancedQualify
        && !usefulOption
        && (looksLikeNonCatalogLinkDump(text) || botHasSpoken)
      ) {
        state.extras.qualifyStallCount = (Number(state.extras.qualifyStallCount) || 0) + 1;
      } else if (advancedQualify || usefulOption || missingAfter < 3) {
        state.extras.qualifyStallCount = 0;
      }
    }

    if (
      !state.handedOff
      && Number(state.extras?.qualifyStallCount) >= 3
      && countMissingCoreQualify(state) >= 3
    ) {
      const lang = resolveReplyLang(state, text);
      const notify = await ensureClientOpening(state, lang, await clientNotice('handoff', lang));
      state.introduced = true;
      await persistClientTurn(state, dialogId, chatId, text, notify, 'qualify_stall', started);
      await runTerminal(dialogId, chatId, state, 'A', 'qualify_stall', notify);
      return;
    }

    if (clientIntentFlag(state, 'wantsOperator') || clientIntentFlag(state, 'wantsBooking')) {
      const lang = resolveReplyLang(state, text);
      const notify = await ensureClientOpening(state, lang, await clientNotice('handoff', lang));
      state.introduced = true;
      const reason = clientIntentFlag(state, 'wantsOperator') ? 'requested_by_user' : 'booking_confirmed';
      await persistClientTurn(state, dialogId, chatId, text, notify, reason, started);
      await runTerminal(dialogId, chatId, state, 'A', reason, notify);
      return;
    }

    if (clientIntentFlag(state, 'wantsEnd')) {
      const lang = resolveReplyLang(state, text);
      const bye = await ensureClientOpening(state, lang, await clientNotice('goodbye', lang));
      state.introduced = true;
      await persistClientTurn(state, dialogId, chatId, text, bye, 'client_goodbye', started);
      await runTerminal(dialogId, chatId, state, 'A', 'client_goodbye', bye, { handoff: false });
      return;
    }

    if (
      !state.handedOff
      && text
      && looksLikeImageMention(state)
      && !textHasListingHint(text)
    ) {
      const lang = resolveReplyLang(state, text);
      const notice = await ensureClientOpening(state, lang, await clientNotice('attachment', lang));
      await deliver(dialogId, state, { message: notice, keyboard: await operatorKeyboard() });
      state.transcript.push(`Bot: ${notice}`);
      state.introduced = true;
      m.responses.push(Math.round((Date.now() - started) / 1000));
      await ensureChatConnected(state, dialogId, text, 'image_mention');
      await markEarlyClientTurn(state, started, notice, 'image_cannot_analyze');
      await persistClientTurn(state, dialogId, chatId, text, notice, 'image_cannot_analyze', started);
      return;
    }

    if (state.extras?.tenantIssue) {
      const lang = resolveReplyLang(state, text);
      const notice = await ensureClientOpening(state, lang, await clientNotice('tenant', lang));
      await deliver(dialogId, state, { message: notice, keyboard: await operatorKeyboard() });
      state.transcript.push(`Bot: ${notice}`);
      state.introduced = true;
      await persistClientTurn(state, dialogId, chatId, text, notice, 'tenant_issue', started);
      await runTerminal(dialogId, chatId, state, 'A', 'tenant_issue', '', {
        handoff: botSlug !== 'colife-hong-kong',
      });
      return;
    }

    if (
      botSlug === 'colife-hong-kong'
      && (state.activeScenario === 'non_target' || state.category === 'non_target')
      && state.extras?.leadIntent === 'recruiting'
      && !state.extras?.tenantIssue
    ) {
      const lang = resolveReplyLang(state, text);
      const notice = await ensureClientOpening(state, lang, await clientNotice('recruiting', lang));
      const bye = await clientNotice('goodbye', lang);
      await deliver(dialogId, state, { message: notice, keyboard: await operatorKeyboard() });
      await deliver(dialogId, state, { message: bye, keyboard: await operatorKeyboard() });
      state.transcript.push(`Bot: ${notice}`);
      state.transcript.push(`Bot: ${bye}`);
      state.introduced = true;
      await persistClientTurn(state, dialogId, chatId, text, `${notice}\n${bye}`.trim(), 'recruiting', started);
      await runTerminal(dialogId, chatId, state, 'A', 'non_target');
      return;
    }

    if (
      state.activeScenario === 'short_term'
      && state.extras?.routedByCode
      && !state.extras?.shortTermNoticeSent
      && !state.extras?.shortTermAccepted
      && !(Number(state.period) >= 1)
    ) {
      const lang = resolveReplyLang(state, text);
      const notice = await ensureClientOpening(state, lang, await clientNotice('short_term', lang));
      await deliver(dialogId, state, { message: notice, keyboard: await operatorKeyboard() });
      state.transcript.push(`Bot: ${notice}`);
      state.extras.shortTermNoticeSent = true;
      state.introduced = true;
      m.responses.push(Math.round((Date.now() - started) / 1000));
      await ensureChatConnected(state, dialogId, text, 'early_short_term');
      await markEarlyClientTurn(state, started, notice, 'early_short_term_notice');
      await persistClientTurn(state, dialogId, chatId, text, notice, 'early_short_term_notice', started);
      return;
    }

    if (
      state.unitLookupStatus === 'not_found'
      && state.unitNumber
      && isPostponedMoveIn(
        state.routingMoveInDate || state.savedMoveInDate,
        live.postponedFromDate,
      )
      && !state.extras?.unitMissFarNoticeSent
    ) {
      const lang = resolveReplyLang(state, text);
      const postponed = await clientNotice('postponed', lang);
      const prefix = lang === 'ru'
        ? `Юнит ${state.unitNumber} сейчас недоступен. `
        : `Unit ${state.unitNumber} is currently unavailable. `;
      const notice = await ensureClientOpening(state, lang, `${prefix}${postponed}`);
      await deliver(dialogId, state, { message: notice, keyboard: await operatorKeyboard() });
      state.transcript.push(`Bot: ${notice}`);
      state.extras.unitMissFarNoticeSent = true;
      state.introduced = true;
      m.responses.push(Math.round((Date.now() - started) / 1000));
      await ensureChatConnected(state, dialogId, text, 'early_unit_miss_far');
      await markEarlyClientTurn(state, started, notice, 'early_unit_miss_far_notice');
      await persistClientTurn(state, dialogId, chatId, text, notice, 'early_unit_miss_far_notice', started);
      return;
    }

    if (
      state.activeScenario === 'postponed'
      && state.extras?.routedByCode
      && !state.extras?.postponedNoticeSent
      && !state.extras?.postponedKeepFar
      && !state.extras?.postponedEarlierOk
    ) {
      await persistPostponedCrm(state);
      const lang = resolveReplyLang(state, text);
      const notice = await ensureClientOpening(state, lang, await clientNotice('postponed', lang));
      await deliver(dialogId, state, { message: notice, keyboard: await operatorKeyboard() });
      state.transcript.push(`Bot: ${notice}`);
      state.extras.postponedNoticeSent = true;
      state.introduced = true;
      m.responses.push(Math.round((Date.now() - started) / 1000));
      await ensureChatConnected(state, dialogId, text, 'early_postponed');
      await markEarlyClientTurn(state, started, notice, 'early_postponed_notice');
      await persistClientTurn(state, dialogId, chatId, text, notice, 'early_postponed_notice', started);
      return;
    }

    if (
      (state.activeScenario === 'postponed' || state.category === 'postponed')
      && state.extras?.postponedNoticeSent
      && state.extras?.postponedKeepFar
      && !state.extras?.postponedClosed
    ) {
      const lang = resolveReplyLang(state, text);
      const bye = await clientNotice('postponed_goodbye', lang);
      await deliver(dialogId, state, { message: bye, keyboard: await operatorKeyboard() });
      state.transcript.push(`Bot: ${bye}`);
      state.extras.postponedClosed = true;
      state.introduced = true;
      m.responses.push(Math.round((Date.now() - started) / 1000));
      await ensureChatConnected(state, dialogId, text, 'early_postponed_keep_far');
      await markEarlyClientTurn(state, started, bye, 'early_postponed_keep_far_close');
      const handoff = await clientNotice('handoff', lang);
      await persistClientTurn(state, dialogId, chatId, text, `${bye}\n${handoff}`.trim(), 'early_postponed_keep_far_close', started);
      await runTerminal(dialogId, chatId, state, 'A', 'postponed_keep_far', handoff);
      return;
    }

    const userTurns = state.transcript.filter((line) => String(line).startsWith('User: ')).length;
    if (userTurns <= 1 && needsOpeningGreeting(state, text)) {
      const lang = resolveReplyLang(state, text);
      const greeting = await clientNotice('greeting', lang);
      const bareHi = clientIntentFlag(state, 'greetingOnly') && !openingGreetingHasKnownSlots(state);
      if (bareHi) {
        await deliver(dialogId, state, { message: greeting, keyboard: await operatorKeyboard() });
        state.transcript.push(`Bot: ${greeting}`);
        state.introduced = true;
        m.responses.push(Math.round((Date.now() - started) / 1000));
        await ensureChatConnected(state, dialogId, text, 'early_greeting');
        await markEarlyClientTurn(state, started, greeting, 'early_greeting_notice');
        await persistClientTurn(state, dialogId, chatId, text, greeting, 'early_greeting_notice', started);
        return;
      }
    }

    const slotsNow = slotsSnapshot(state);
    if (
      state.extras?.qualifyFlexOffered
      && qualifySlotsChanged(state.extras?.slotsBeforeQualifyFlex, slotsNow)
    ) {
      state.extras.qualifyFlexOffered = false;
      state.extras.qualifyFlexOffer = false;
    }
    if (!looksLikeRobotTemplate(text) && qualifyRefusalDue(state, text)) {
      const lang = resolveReplyLang(state, text);
      state.extras.qualifyRefused = true;
      const notify = await clientNotice('handoff', lang);
      await markEarlyClientTurn(state, started, notify, 'qualify_refusal');
      await persistClientTurn(state, dialogId, chatId, text, notify, 'qualify_refusal', started);
      await runTerminal(dialogId, chatId, state, 'A', 'qualify_refusal', notify);
      return;
    }
    if (lastBotUtterance(state)) {
      try {
        await classifyBotReplyForText(state, lastBotUtterance(state));
      } catch (err) {
        console.error('ol-bot last bot reply classify failed', {
          botSlug,
          dialogId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (
      !looksLikeRobotTemplate(text)
      && await unansweredQualifyFlexDue(
        state,
        userTurns,
        state.extras?.slotsBeforeQualifyFlex,
        slotsNow,
        lastBotUtterance(state),
      )
    ) {
      const lang = resolveReplyLang(state, text);
      if (state.extras?.qualifyFlexOffered && clientIntentFlag(state, 'affirmative')) {
        const notify = await clientNotice('handoff', lang);
        await markEarlyClientTurn(state, started, notify, 'qualify_flex_accepted');
        await persistClientTurn(state, dialogId, chatId, text, notify, 'qualify_flex_accepted', started);
        await runTerminal(dialogId, chatId, state, 'A', 'qualify_flex_accepted', notify);
        return;
      }
      if (
        state.extras?.qualifyFlexOffered
        && (clientIntentFlag(state, 'negative') || clientIntentFlag(state, 'offerReject'))
      ) {
        state.extras.awaitingOfferFeedback = true;
      } else if (
        state.extras?.qualifyFlexOffered
        && (clientIntentFlag(state, 'moreOptions') || clientIntentFlag(state, 'allOptions'))
      ) {
        state.extras.qualifyFlexOffered = false;
        state.extras.qualifyFlexOffer = false;
        if (!(Array.isArray(state.area) && state.area.length && Boolean(state.extras?.lastQualifyAreaNamed))) {
          state.area = [];
        }
        await offerQualifyFlexPack(state, dialogId, chatId, text, lang, started);
        return;
      } else if (state.extras?.qualifyFlexOffered) {
        state.extras.qualifyFlexOffered = false;
        state.extras.qualifyFlexOffer = false;
      } else {
        await offerQualifyFlexPack(state, dialogId, chatId, text, lang, started);
        return;
      }
    }

    const runtime = {
      pendingAnswers: [],
      pendingHandoff: null,
      toolTrace: [],
      thinking: [],
      analysis: [],
      searchedThisTurn: false,
      forcedSearch: false,
      searchCallsThisTurn: 0,
      emptySearchLadderDone: false,
      makeAnswerBlocks: 0,
      stopToolLoop: false,
    };
    for (const note of state.extras.pendingAnalysisNotes || []) {
      pushAnalysis(runtime.analysis, 'explanation', note.title || 'Category / scenario', 0, note.content);
    }
    state.extras.pendingAnalysisNotes = [];
    const robotTurn = looksLikeRobotTemplate(text);
    const tools = [];
    await loadScenarioNames(botDbId);
    await reloadTurnScopeTools(tools, runtime, state, robotTurn, templateOpts);

    if (!allowedScenarios && botDbId) {
      allowedScenarios = await loadScenarioNames(botDbId);
      state.extras.allowedScenarios = allowedScenarios;
    }
    const instructionParts = [await buildSystemInstruction(state.activeScenario, templateOpts)];
    const marketingScenario = await resolveActiveMarketingScenario(
      state,
      String(state.extras?.lastClientText || text || ''),
      templateOpts,
    );
    if (marketingScenario) {
      instructionParts.push(`# Active marketing scenario: ${marketingScenario.name}\n${marketingScenario.body}`);
    }
    instructionParts.push(...await loadTurnSkillInstructions(templateOpts, { robotTurn }));
    const kbStarted = Date.now();
    const knowledgeBase = await loadTemplate('memory', 'instruction', templateOpts);
    const kbSnippet = pickRelevantContext(knowledgeBase, text, 6000);
    instructionParts.push(kbSnippet);
    if (kbSnippet) {
      pushAnalysis(
        runtime.analysis,
        'kb_search',
        'Search in Knowledge base',
        secFromMs(Date.now() - kbStarted),
        {
          query: String(text || ''),
          text: String(kbSnippet),
        },
      );
    }
    const dialogStateJson = {
      category: state.category,
      activeScenario: state.activeScenario,
      marketingScenario: state.extras?.marketingScenario || null,
      statusConnected: state.statusConnected,
      handedOff: state.handedOff,
      introduced: state.introduced,
      routingMoveInDate: state.routingMoveInDate,
      savedMoveInDate: state.savedMoveInDate,
      moveInWindowEnd: state.extras?.moveInWindowEnd || null,
      apartmentType: state.apartmentType,
      budget: state.budget,
      period: state.period,
      types: state.types,
      area: state.area,
      excludeIds: state.excludeIds,
      unitNumber: state.unitNumber,
      unitLookupStatus: state.unitLookupStatus,
      days_to_checkin: state.extras?.days_to_checkin ?? null,
      planningToMove: state.planningToMove,
      dealId: state.dealId || '',
      contactId: state.contactId || '',
      shownLinks: state.shownLinks.slice(-5),
      language: state.language,
    };
    instructionParts.push(`Dialog state JSON: ${JSON.stringify(dialogStateJson)}`);
    pushAnalysis(runtime.analysis, 'parameters', 'Parameters', 0, dialogStateJson);
    if (state.unitNumber) {
      if (state.unitLookupStatus === 'not_found') {
        const known = [];
        if (Number(state.budget) > 0) known.push(`budget=${state.budget}`);
        if (Number(state.period) > 0) known.push(`period=${state.period}`);
        if (state.routingMoveInDate || state.savedMoveInDate) {
          known.push(`move_in=${state.routingMoveInDate || state.savedMoveInDate}`);
        }
        const farMoveIn = isPostponedMoveIn(
          state.routingMoveInDate || state.savedMoveInDate,
          state.extras?.postponedFromDate,
        );
        if (farMoveIn) {
          instructionParts.push(
            `Unit ${state.unitNumber} lookup=not_found and move-in is after postponed threshold. Do not activate postponed/sharing. Tell unit unavailable; booking opens only 2–3 weeks before move-in; ask if they can move earlier OR share catalogUrl. Do not ask budget/type flex.`,
          );
        } else {
          instructionParts.push(
            `Unit ${state.unitNumber} lookup=not_found (unavailable/booked). Do not activate postponed/sharing. Tell briefly it is unavailable;`
            + (known.length
              ? ` then search_apartments with known filters (${known.join(', ')}) and send alternative links. Do not re-ask known fields or abstract budget/type flex.`
              : ' ask only a missing qualify field, then search_apartments for alternatives.'),
          );
        }
      } else {
        instructionParts.push(
          `Pending unit from earlier robot/request: ${state.unitNumber} (lookup=${state.unitLookupStatus || 'unknown'}). If lookup is found — sell that unit (do not ask apartment type when type is already known). Only say booked when lookup/tool returns not_found. Call get_apartment_by_unit_number if you need a fresh tool payload; facts below already come from catalog.`,
        );
      }
    }
    const prior = state.transcript.slice(0, -1).slice(-16);
    if (prior.length) {
      instructionParts.push(`Dialog history (oldest→newest):\n${prior.join('\n')}`);
    }
    if (state.unitNumber && state.unitLookupStatus === 'found') {
      const quote = state.extras?.unitQuote || null;
      const from = catalogAvailableFromLabel(quote?.availableFrom || state.extras?.unitAvailableFrom || '');
      const currency = quote?.currency || state.extras?.currency || '';
      const band = quote?.priceForPeriod != null
        ? ` For ${quote.periodMonths} months quote ONLY ${quote.priceForPeriod}${currency ? ` ${currency}` : ''}`
          + `${quote.matchedPeriodLabel ? ` (${quote.matchedPeriodLabel})` : ''}.`
        : '';
      const ladder = Array.isArray(quote?.priceVariants) && quote.priceVariants.length
        ? ` Full ladder: ${quote.priceVariants.map((v) => `${v.period}: ${v.price}${currency ? ` ${currency}` : ''}`).join('; ')}.`
        : '';
      instructionParts.push(
        from
          ? `Unit ${state.unitNumber} catalog facts: availableFrom=${from}.${band}${ladder} Always state availableFrom; never invent prices.`
          : `Unit ${state.unitNumber}: availableFrom unknown — do not claim the unit is free now.${band}${ladder}`,
      );
    }
    if (searchFiltersReady(state) && !(Number(state.searchAttempts) > 0)) {
      instructionParts.push(
        'Search filters are ready in Dialog state (budget+period'
        + `${state.apartmentType || (state.types || []).length ? '+type' : '+unit alternatives'}`
        + '). Area is optional. You MUST call search_apartments this turn before saying there are no options or handing off.',
      );
    } else if (
      Number(state.budget) > 0
      && Number(state.period) > 0
      && !(state.apartmentType || (Array.isArray(state.types) && state.types.length))
      && !state.unitNumber
      && !(Number(state.searchAttempts) > 0)
    ) {
      instructionParts.push(
        'Budget+period are known but apartment type is missing. Ask type once (ask_type / private vs room / studio/1br/…); do not call search_apartments until type is set.',
      );
    }
    if (
      Number(state.period) > 0
      && (state.routingMoveInDate || state.savedMoveInDate)
    ) {
      instructionParts.push(
        'If the client asks how much rooms or apartments cost, call get_min_price and quote the returned room and apartment floors. Budget is not required for that quote. Do not list unit links before budget is known. Do not invent prices.',
      );
    }
    const shownFacts = shownCatalogFactsLine(state);
    if (shownFacts) instructionParts.push(shownFacts);
    const knownBits = [];
    if (Number(state.budget) > 0) knownBits.push(`budget=${state.budget}`);
    if (Number(state.period) > 0) knownBits.push(`period=${state.period}`);
    if (state.routingMoveInDate || state.savedMoveInDate) {
      const windowEnd = state.extras?.moveInWindowEnd;
      knownBits.push(
        windowEnd
          ? `move_in=${state.routingMoveInDate || state.savedMoveInDate}..${windowEnd}`
          : `move_in=${state.routingMoveInDate || state.savedMoveInDate}`,
      );
    }
    if (state.apartmentType || (Array.isArray(state.types) && state.types.length)) {
      knownBits.push(`type=${state.apartmentType || state.types.join(',')}`);
    }
    if (Array.isArray(state.area) && state.area.length) {
      knownBits.push(`area=${state.area.join(',')}`);
    }
    if (state.residents) knownBits.push(`residents=${state.residents}`);
    if (state.unitNumber) knownBits.push(`unit=${state.unitNumber}`);
    if (knownBits.length) {
      instructionParts.push(
        `HARD RULE — already known (NEVER re-ask, not even “confirm”): ${knownBits.join(', ')}. During qualification ask remaining missing fields, maximum two questions. After an offer, one closing question. Or search/quote/leave. Empty safety also uses nextMissingQualifyNoticeKey.`,
      );
    }
    instructionParts.push(
      'HARD RULE — noisy / typo / informal client text is not a missing field. Runtime already extracted move-in, budget, stay, type, area and residents before gates and saved only values that passed code checks. Use Dialog state. Do not invent or replace those slots through tools. Re-ask only when the saved field is empty. Never invent a date or number when fully unclear. set_move_in_date writes the saved calendar date to CRM and must not change it. Do not call set_move_in_date to invent or replace a move-in. Do not invent a move-in when Dialog state has none. during a month without a day is unclear. Around a named month without a day, such as around April next year, is not a date. Early is days 1–10, mid is 10–20, late is 20–30 or month end. Beginning, in, from, or a bare month is the 1st. Ambiguous slash dates stay empty. on my way is not a move-in date. A listing price the client asked about is not a budget; runtime already checked catalog availability for that price. Do not ask the same still-missing qualify question that the previous bot message already asked.',
    );
    if (state.statusConnected) {
      instructionParts.push(
        'HARD RULE — set_wikibot_in_chat_status(connected) already done. Never call connected again. Only disconnected together with leave_chat.',
      );
    } else {
      instructionParts.push(
        'HARD RULE — call set_wikibot_in_chat_status(connected) exactly once this turn (first client message). Do not call connected on later turns.',
      );
    }
    if (
      (state.activeScenario === 'out_of_budget' || state.category === 'out_of_budget')
      && Number(state.period) > 0
    ) {
      instructionParts.push(
        'Out of budget: get_min_price, then search_apartments and offer the closest catalog options even if they are above budget, a different stay, date, or type. If the shown options use a different stay, date, or type, open with that you can offer options with a different stay length / move-in date / type, then list price and short description, and ask how the option looks. If every shown option is also above the saved budget, also say that you can offer options above the budget; say slightly above only when every shown price is within 20% of the saved budget. If every shown option is above the saved budget and stay/date/type did not change, open with that you can offer options above the budget, then list price and short description, and ask how the option looks. Do not ask the client to raise the budget or change stay/date/type before they see options. If search_apartments returns no options, call it again in this same turn: runtime changes the next catalog filter. Repeat until options appear or the flexible search finishes. Ladder after a reject: other districts → date → type down to studio. Every search option needs a link. Do not leave_chat before studio step unless client asks for a human.',
      );
    }
    instructionParts.push([
      `Reply language for this turn: ${
        state.language === 'ru'
          ? 'Russian'
          : state.language === 'yue'
            ? 'Cantonese (written Traditional Chinese, Hong Kong)'
            : 'English'
      } only.`,
      'Routing is applied in code into Dialog state (activeScenario/category). Follow the active scenario template; do not re-route against state.',
      'When quoting a catalog unit, use availableFrom and priceForPeriod/matchedPeriodLabel from catalog facts or tool result. If period is known — quote that band only; otherwise list every priceVariants band. Never invent prices or pick the cheapest by default. Name each unit by its catalog type. Listing copy that says private room means a private bedroom in a shared flat.',
      'Sharing/room/Single/Ensuite: same flow as private_apartment but search_apartments only types [10,11]. Whole apartment/studio/1–3br → private_apartment/main pool [0–3].',
      'Do not re-introduce if Dialog history already has a Bot line. Never re-ask fields already set in Dialog state.',
      'Client text only via make_answer (or short plain final). No chain-of-thought.',
      'Do not call search_apartments before monthly budget is known (except catalog unit in focus). Qualification order: move_in → period → type → budget → search.',
      'qualify_lead(target) only when move-in + budget + stay (≥30 days) are all known. Move-in alone is not enough — use no_information or keep asking. Today/tomorrow + budget + stay: if stay < 30 days → short_term; else if budget below catalog min → out_of_budget; else supertarget.',
      'If budget+period known: search_apartments before “no options” / handoff (unless terminal A/B). Sharing uses types 10/11.',
      'After search: list every returned option with its link; if N=1 do not say several/a few.',
      'Client rejected an offered unit (нет / not suitable): first ask ONE question what does not fit (area, price, type, or something else); after the answer search_apartments with exclude_ids of ALL already shown apartments; never re-offer the same unit twice; keep offering until not_found; then if search already returned closest stay/date/type options, list them; leave_chat only if no catalog change opens options.',
      'Handoff gate: if search_apartments already returned closest stay/date/type options, list them and ask if they fit. Do not ask permission before listing. Do not rewrite saved stay/date/type/budget until the client accepts. If no change opens options, or the catalog search already failed twice, say so once and hand off. Do not repeat the same empty-search reply. Empty catalog may leave immediately.',
      'Do not leave_chat while category is empty/no_information and no options were sent — search or continue the active scenario first.',
      'Never offer to book/view yourself («I can proceed with booking», «shall I book for you»). Booking/viewing confirm («can I book», «book it», «берём», «забронировать») → skill:client_notices#handoff + leave_chat / terminal A immediately.',
      'Never send chain-of-thought / internal reasoning / tool plans to the client — only make_answer / notices.',
      'If client intent is genuinely unclear for rental qualify/search/unit (not a typo you can normalize), do not invent — notices#handoff + leave_chat / terminal A.',
      occupancySearchMinPrice(2, currency) > 0
        ? `Two or more residents keep catalog options priced at or above ${occupancySearchMinPrice(2, currency)} HKD, including Single rooms that fit that floor. After showing options, say a manager will confirm whether the chosen options are available for this number of people, and ask which option they want. Do not leave_chat until the client asks for a viewing, booking, or a human.`
        : 'Two or more residents: after showing options, say a manager will confirm whether the chosen options are available for this number of people, and ask which option they want. Do not leave_chat until the client asks for a viewing, booking, or a human.',
      'If the client asks a knowledge-base question such as a discount, promo, long stay, or WhatsApp/contact channel, answer that question first from memory, then ask the next missing qualify field. Do not replace that answer with only the missing-field question. A WhatsApp question is not non_target. A question about the minimum stay or the shortest stay is not a long-stay question: answer 30 days from memory. If an active marketing scenario is mixed into the instruction, offer its campaign conditions and keep the saved campaign move-in window unless the client named another date.',
      'Qualify fast: ask ALL still-missing of move_in / period / type / budget in ONE client message (compound OK). At most TWO question marks; never 1./2./3. three-item questionnaires. Skip fields already in Dialog state. Area is never asked. After search offers: at most one closing question.',
      'Hard limit: make_answer must not echo or judge the client utterance (no «понятно/завтра срочно/отлично» openers). If the client asked a knowledge-base question, answer it first, then go to the next missing question(s) or instructed action.',
      'Bare Yes/Да without unit context → short hello + move-in (and other missing qualify fields if useful) only.',
    ].join(' '));
    const system = instructionParts.filter(Boolean).join('\n\n');

    /** @type {object[]} */
    const messages = [
      { role: 'system', content: system },
      ...prior.map((line) => {
        if (line.startsWith('User: ')) return { role: 'user', content: line.slice(6) };
        if (line.startsWith('Bot: ')) return { role: 'assistant', content: line.slice(5) };
        return { role: 'user', content: line };
      }),
      { role: 'user', content: text },
    ];

    const model = await getAiModel(botDbId, defaultModel);
    currentModel = model;
    state.extras.aiModel = model;
    let finalText = '';
    /** @type {Error|null} */
    let aiError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        // Fresh tool loop each attempt (retry only on thrown API errors).
        const attemptMessages = messages.map((row) => ({ ...row }));
        for (let step = 0; step < 14; step += 1) {
          const llmStarted = Date.now();
          const completion = await chatCompletions(apiKey, {
            model,
            temperature: 0.2,
            tools,
            tool_choice: 'auto',
            messages: attemptMessages,
          });
          const llmSec = secFromMs(Date.now() - llmStarted);
          const usage = completion?.usage || {};
          const credits = Number(usage.total_tokens || usage.prompt_tokens || 0) / 1000;
          if (Number.isFinite(credits)) m.credits += credits;

          const choice = completion?.choices?.[0]?.message || {};
          const thinkingText = String(
            choice.reasoning || choice.thinking || choice.reasoning_content || '',
          ).trim();
          if (thinkingText) {
            runtime.thinking.push(thinkingText.slice(0, 4000));
            pushAnalysis(
              runtime.analysis,
              'explanation',
              'Explanation of the result',
              llmSec,
              thinkingText.slice(0, 4000),
            );
          } else if (llmSec > 0) {
            pushAnalysis(runtime.analysis, 'explanation', 'Explanation of the result', llmSec, choice.content || null);
          }
          const toolCalls = choice.tool_calls || [];
          if (toolCalls.length) {
            attemptMessages.push({
              role: 'assistant',
              content: choice.content || null,
              tool_calls: toolCalls,
            });
            for (const call of toolCalls) {
              const name = call.function?.name || call.name;
              let args = {};
              try {
                args = JSON.parse(call.function?.arguments || call.arguments || '{}');
              } catch {
                args = {};
              }
              if (name === 'search_apartments') runtime.searchedThisTurn = true;
              pushAnalysis(runtime.analysis, 'function_call', 'Function call', 0, { name, args });
              const toolStarted = Date.now();
              const allowedTools = new Set(
                tools.map((row) => row?.function?.name).filter(Boolean),
              );
              const result = allowedTools.has(name)
                ? await executeTool(state, name, args, runtime)
                : { ok: false, error: 'tool_not_in_scope', agentInstruction: 'This tool is not available in the current scope.' };
              if (name === 'make_answer' && result?.blocked) {
                runtime.makeAnswerBlocks = (Number(runtime.makeAnswerBlocks) || 0) + 1;
                if (runtime.makeAnswerBlocks >= 3) runtime.stopToolLoop = true;
              }
              const summarized = summarizeToolResult(result, state.language);
              runtime.toolTrace.push({ name, args, result: summarized });
              pushAnalysis(
                runtime.analysis,
                'function_call_result',
                'Function call result',
                secFromMs(Date.now() - toolStarted),
                summarized,
              );
              if (name === 'qualify_lead' && result?.categoryChange) {
                pushAnalysis(
                  runtime.analysis,
                  'explanation',
                  'Category change',
                  0,
                  result.categoryChange,
                );
              }
              if (name === 'activate_scenario' && result?.ok) {
                pushAnalysis(
                  runtime.analysis,
                  'explanation',
                  'Scenario change',
                  0,
                  {
                    activeScenario: result.activeScenario || null,
                    category: state.category || null,
                    note: 'activate_scenario tool',
                  },
                );
              }
              attemptMessages.push({
                role: 'tool',
                tool_call_id: call.id,
                content: JSON.stringify(result),
              });
              // Mid-turn scenario switch: inject scenario template so the model can
              // still produce the required first client reply (avoids empty_reply FALLBACK).
              if (
                name === 'set_move_in_date'
                && result?.ok
                && dateGateAfterMoveIn(state, live)
              ) {
                runtime.dateGateAfterMoveIn = dateGateAfterMoveIn(state, live);
                break;
              }
              if (name === 'activate_scenario' && result?.ok) {
                await reloadTurnScopeTools(tools, runtime, state, robotTurn, templateOpts);
                if (result.activeScenario) {
                  const scenBody = await loadTemplate(`scenario:${result.activeScenario}`, 'instruction', templateOpts);
                  if (scenBody) {
                    attemptMessages.push({
                      role: 'system',
                      content: [
                        `# Active scenario now: ${result.activeScenario}`,
                        'Follow this scenario for the rest of THIS turn.',
                        'You MUST call make_answer with the scenario first client reply before ending.',
                        'Do not end the turn without a client-facing message.',
                        '',
                        String(scenBody).slice(0, 14000),
                      ].join('\n'),
                    });
                  }
                }
              }
            }
            if (state.handedOff || runtime.pendingHandoff || runtime.dateGateAfterMoveIn || runtime.stopToolLoop) break;
            if (await forceEmptySearchLadderIfNeeded(attemptMessages, runtime, state, step)) {
              continue;
            }
            if (await forceCatalogSearchIfNeeded(attemptMessages, runtime, state, step)) {
              continue;
            }
            continue;
          }

          finalText = String(choice.content || '').trim();
          if (runtime.dateGateAfterMoveIn) break;
          if (await forceEmptySearchLadderIfNeeded(attemptMessages, runtime, state, step)) {
            finalText = '';
            continue;
          }
          if (await forceCatalogSearchIfNeeded(attemptMessages, runtime, state, step)) {
            finalText = '';
            continue;
          }
          break;
        }
        aiError = null;
        break;
      } catch (err) {
        aiError = err instanceof Error ? err : new Error(String(err));
        pushLog({
          question: text,
          answer: '',
          handedOff: false,
          error: `ai_error_attempt_${attempt + 1}: ${aiError.message}`,
          dialogId,
        });
      }
    }
    if (aiError) {
      finalText = await clientNotice('fallback', resolveReplyLang(state, text));
      runtime.pendingHandoff = { mode: 'A', reason: `ai_error:${aiError.message}` };
      pushAnalysis(runtime.analysis, 'explanation', 'Explanation of the result', 0, `ai_error: ${aiError.message}`);
      pushLog({ question: text, answer: finalText, handedOff: true, error: aiError.message, dialogId });
    }

    if (runtime.dateGateAfterMoveIn === 'unit_miss_far' || runtime.dateGateAfterMoveIn === 'postponed') {
      const lang = resolveReplyLang(state, text);
      let notice = await clientNotice('postponed', lang);
      let tag = 'early_postponed_notice';
      let connectedReason = 'early_postponed';
      if (runtime.dateGateAfterMoveIn === 'unit_miss_far') {
        const prefix = lang === 'ru'
          ? `Юнит ${state.unitNumber} сейчас недоступен. `
          : `Unit ${state.unitNumber} is currently unavailable. `;
        notice = `${prefix}${notice}`;
        tag = 'early_unit_miss_far_notice';
        connectedReason = 'early_unit_miss_far';
        state.extras.unitMissFarNoticeSent = true;
      } else {
        state.extras.postponedNoticeSent = true;
      }
      notice = await ensureClientOpening(state, lang, notice);
      await deliver(dialogId, state, { message: notice, keyboard: await operatorKeyboard() });
      state.transcript.push(`Bot: ${notice}`);
      state.introduced = true;
      m.responses.push(Math.round((Date.now() - started) / 1000));
      await ensureChatConnected(state, dialogId, text, connectedReason);
      await markEarlyClientTurn(state, started, notice, tag);
      await persistClientTurn(state, dialogId, chatId, text, notice, tag, started, {
        persistUser: !userTurnPersisted,
      });
      return;
    }

    if (
      !state.statusConnected
      && !state.extras?.leftChat
      && !state.handedOff
      && !runtime.pendingHandoff
    ) {
      await ensureChatConnected(state, dialogId, text, 'connect_fallback');
      if (state.statusConnected) {
        pushAnalysis(
          runtime.analysis,
          'function_call',
          'Function call',
          0,
          { name: 'set_wikibot_in_chat_status', args: { status: 'connected' }, source: 'connect_fallback' },
        );
      }
    }

    const replyLangEarly = resolveReplyLang(state, text);
    const safePending = [];
    for (const pending of runtime.pendingAnswers) {
      const safe = await clientSafeAnswer(pending, replyLangEarly);
      if (safe) safePending.push(safe);
    }
    runtime.pendingAnswers = safePending;
    const rawFinal = String(finalText || '').trim();

    /** @type {string[]} */
    const sentAnswers = [];
    const replyLang = resolveReplyLang(state, text);
    if (state.handedOff) {
      runtime.pendingAnswers = [];
    }
    for (let i = 0; i < runtime.pendingAnswers.length; i += 1) {
      let answer = runtime.pendingAnswers[i];
      if (i === 0 && !state.introduced) {
        answer = await ensureClientOpening(state, replyLang, answer);
      }
      answer = await clientSafeAnswer(answer, replyLang);
      if (!answer) continue;
      await deliver(dialogId, state, {
        message: answer,
        keyboard: await operatorKeyboard(),
      });
      state.transcript.push(`Bot: ${answer}`);
      state.introduced = true;
      sentAnswers.push(answer);
    }

    if (rawFinal && !sentAnswers.length) {
      const parsed = parseModelReply(rawFinal);
      if (parsed.handoff) {
        const handoffGate = await assertHandoffAllowed(state, 'model_handoff', runtime);
        if (!handoffGate) {
          runtime.pendingHandoff = runtime.pendingHandoff || {
            mode: 'A',
            reason: 'model_handoff',
          };
        }
      }
      if (parsed.scenario) state.activeScenario = parsed.scenario;
      let guarded = await guardMakeAnswer(state, parsed.answer || '', runtime);
      if (!guarded.ok && guarded.error === 'links_required') {
        const patched = `${String(parsed.answer || '').trim()}\n${(runtime.lastSearchLinks || []).join('\n')}`.trim();
        guarded = await guardMakeAnswer(state, patched, runtime);
      }
      let answer = guarded.ok
        ? await clientSafeAnswer(guarded.text, state.language)
        : '';
      if (answer) {
        if (!state.introduced) {
          answer = await ensureClientOpening(state, replyLang, answer);
        }
        answer = await clientSafeAnswer(answer, replyLang);
        if (answer) {
          await deliver(dialogId, state, {
            message: answer,
            keyboard: await operatorKeyboard(),
          });
          state.transcript.push(`Bot: ${answer}`);
          state.introduced = true;
          sentAnswers.push(answer);
          if (oobSharingAskDue(state) && looksLikeOobSharingAsk(state, answer)) {
            state.extras.oobSharingAsked = true;
          }
        }
      } else if (!guarded.ok && guarded.agentInstruction) {
        pushAnalysis(
          runtime.analysis,
          'explanation',
          'Explanation of the result',
          0,
          `raw_final_blocked:${guarded.error}`,
        );
        try {
          const retryMessages = messages.map((row) => ({ ...row }));
          retryMessages.push({ role: 'assistant', content: rawFinal });
          retryMessages.push({
            role: 'system',
            content: `The previous client reply was blocked (${guarded.error}). ${guarded.agentInstruction} Keep the useful answer to the client's question. Call make_answer with a valid client reply.`,
          });
          for (let step = 0; step < 4; step += 1) {
            const retryStarted = Date.now();
            const retryCompletion = await chatCompletions(apiKey, {
              model,
              temperature: 0.2,
              tools,
              tool_choice: 'auto',
              messages: retryMessages,
            });
            const retryUsage = retryCompletion?.usage || {};
            const retryCredits = Number(retryUsage.total_tokens || retryUsage.prompt_tokens || 0) / 1000;
            if (Number.isFinite(retryCredits)) m.credits += retryCredits;
            const retryChoice = retryCompletion?.choices?.[0]?.message || {};
            const retryCalls = retryChoice.tool_calls || [];
            if (retryCalls.length) {
              retryMessages.push({
                role: 'assistant',
                content: retryChoice.content || null,
                tool_calls: retryCalls,
              });
              for (const call of retryCalls) {
                const name = call.function?.name || call.name;
                let args = {};
                try {
                  args = JSON.parse(call.function?.arguments || call.arguments || '{}');
                } catch {
                  args = {};
                }
                if (name === 'search_apartments') runtime.searchedThisTurn = true;
                pushAnalysis(runtime.analysis, 'function_call', 'Function call', 0, { name, args });
                const allowedTools = new Set(
                  tools.map((row) => row?.function?.name).filter(Boolean),
                );
                const result = allowedTools.has(name)
                  ? await executeTool(state, name, args, runtime)
                  : { ok: false, error: 'tool_not_in_scope', agentInstruction: 'This tool is not available in the current scope.' };
                if (name === 'make_answer' && result?.blocked) {
                  runtime.makeAnswerBlocks = (Number(runtime.makeAnswerBlocks) || 0) + 1;
                  if (runtime.makeAnswerBlocks >= 3) runtime.stopToolLoop = true;
                }
                runtime.toolTrace.push({ name, args, result: summarizeToolResult(result, state.language) });
                retryMessages.push({
                  role: 'tool',
                  tool_call_id: call.id,
                  content: JSON.stringify(result),
                });
              }
              if (runtime.pendingAnswers.length || runtime.stopToolLoop) break;
              continue;
            }
            const retryRaw = String(retryChoice.content || '').trim();
            if (!retryRaw) break;
            const retryParsed = parseModelReply(retryRaw);
            let retryGuarded = await guardMakeAnswer(state, retryParsed.answer || retryRaw, runtime);
            if (!retryGuarded.ok && retryGuarded.error === 'links_required') {
              const patched = `${String(retryParsed.answer || retryRaw).trim()}\n${(runtime.lastSearchLinks || []).join('\n')}`.trim();
              retryGuarded = await guardMakeAnswer(state, patched, runtime);
            }
            if (retryGuarded.ok) {
              runtime.pendingAnswers = [retryGuarded.text];
            } else {
              pushAnalysis(
                runtime.analysis,
                'explanation',
                'Explanation of the result',
                secFromMs(Date.now() - retryStarted),
                `raw_final_retry_blocked:${retryGuarded.error}`,
              );
            }
            break;
          }
        } catch (err) {
          pushAnalysis(
            runtime.analysis,
            'explanation',
            'Explanation of the result',
            0,
            `raw_final_retry_error:${err instanceof Error ? err.message : String(err)}`,
          );
        }
        for (const pending of runtime.pendingAnswers) {
          let retryAnswer = await clientSafeAnswer(pending, replyLang);
          if (!retryAnswer) continue;
          if (!state.introduced) {
            retryAnswer = await ensureClientOpening(state, replyLang, retryAnswer);
          }
          retryAnswer = await clientSafeAnswer(retryAnswer, replyLang);
          if (!retryAnswer) continue;
          await deliver(dialogId, state, {
            message: retryAnswer,
            keyboard: await operatorKeyboard(),
          });
          state.transcript.push(`Bot: ${retryAnswer}`);
          state.introduced = true;
          sentAnswers.push(retryAnswer);
          if (oobSharingAskDue(state) && looksLikeOobSharingAsk(state, retryAnswer)) {
            state.extras.oobSharingAsked = true;
          }
        }
        runtime.pendingAnswers = [];
      }
    }

    // Empty client reply: prefer a concrete safety ask over premature handoff.
    if (
      !sentAnswers.length
      && !runtime.pendingHandoff
      && !state.handedOff
      && !state.terminalAPendingLeave
    ) {
      const lang = resolveReplyLang(state, text);
      let notice = '';
      let safetyTag = 'empty_reply_safety';
      let reaskKey = null;
      if (state.extras?.tenantIssue) {
        notice = await clientNotice('tenant', lang);
        runtime.pendingHandoff = {
          mode: 'A',
          reason: 'tenant_issue',
          handoff: botSlug !== 'colife-hong-kong',
        };
        safetyTag = 'tenant_empty_reply_safety';
      } else if (
        state.activeScenario === 'short_term'
        && !state.extras?.shortTermAccepted
        && !(Number(state.period) >= 1)
        && !state.extras?.shortTermNoticeSent
      ) {
        notice = await clientNotice('short_term', lang);
        state.extras.shortTermNoticeSent = true;
        safetyTag = 'short_term_empty_reply_safety';
      } else if (
        state.activeScenario === 'postponed'
        && isPostponedMoveIn(
          state.routingMoveInDate || state.savedMoveInDate,
          live.postponedFromDate,
        )
        && !state.extras?.postponedNoticeSent
        && !state.extras?.postponedKeepFar
      ) {
        notice = await clientNotice('postponed', lang);
        state.extras.postponedNoticeSent = true;
        safetyTag = 'postponed_empty_reply_safety';
      } else if (
        (state.activeScenario === 'postponed' || state.category === 'postponed')
        && state.extras?.postponedNoticeSent
        && (state.extras?.postponedKeepFar || clientIntentFlag(state, 'negative'))
      ) {
        notice = await clientNotice('postponed_goodbye', lang);
        state.extras.postponedKeepFar = true;
        state.extras.postponedClosed = true;
        runtime.pendingHandoff = { mode: 'A', reason: 'postponed_keep_far' };
        safetyTag = 'postponed_keep_far_empty_reply_safety';
      } else if (
        state.unitLookupStatus === 'found'
        && state.unitNumber
        && !clientIntentFlag(state, 'offerReject')
        && !clientIntentFlag(state, 'wantsEnd')
      ) {
        const quote = state.extras?.unitQuote;
        if (quote && quote.fitsMoveIn === false) {
          notice = await clientNotice('unit_fit', lang, {
            unit: state.unitNumber,
            availableFrom: catalogAvailableFromLabel(quote.availableFrom) || (lang === 'ru' ? 'указанной даты' : 'its date'),
            maxMoveInSuffix: quote.maxMoveIn
              ? (lang === 'ru' ? `, окно до ${quote.maxMoveIn}` : `, max window ${quote.maxMoveIn}`)
              : '',
          });
          safetyTag = 'unit_fit_empty_reply_safety';
        } else if (quote && quote.periodSupported === false && Number(state.period) > 0) {
          notice = await clientNotice('unit_period', lang, {
            unit: state.unitNumber,
            period: state.period,
          });
          safetyTag = 'unit_period_empty_reply_safety';
        } else if (!(Number(state.period) > 0) || !(state.routingMoveInDate || state.savedMoveInDate)) {
          if (!(state.routingMoveInDate || state.savedMoveInDate)) {
            reaskKey = 'ask_move_in';
            notice = await clientNotice('ask_move_in', lang);
          } else {
            reaskKey = 'ask_period';
            notice = await clientNotice('ask_period', lang);
          }
          safetyTag = 'unit_empty_reply_safety';
        } else if (quote?.priceForPeriod != null) {
          const cur = quote.currency || state.extras?.currency || '';
          const link = String(quote.link || '').trim();
          notice = await clientNotice('unit_quote', lang, {
            unit: state.unitNumber,
            availableFrom: catalogAvailableFromLabel(quote.availableFrom) || (lang === 'ru' ? 'уточняется' : 'TBC'),
            period: quote.periodMonths,
            price: quote.priceForPeriod,
            currencySuffix: cur ? ` ${cur}` : '',
            link,
            linkLine: link ? (lang === 'ru' ? ` Ссылка: ${link}` : ` Link: ${link}`) : '',
          });
          safetyTag = 'unit_quote_empty_reply_safety';
        } else {
          const link = String(quote?.link || state.shownLinks?.[0] || '').trim();
          notice = await clientNotice('unit_next', lang, {
            unit: state.unitNumber,
            link,
            linkLine: link ? (lang === 'ru' ? ` ${link}.` : ` ${link}.`) : '',
          });
          safetyTag = 'unit_empty_reply_safety';
        }
      } else if (state.unitLookupStatus === 'not_found' && state.unitNumber) {
        const recovered = await emptyReplyRecover(state, lang, runtime);
        const missLead = lang === 'ru'
          ? `Юнит ${state.unitNumber} сейчас недоступен.`
          : lang === 'yue'
            ? `單位 ${state.unitNumber} 而家未能提供。`
            : `Unit ${state.unitNumber} is currently unavailable.`;
        notice = `${missLead}\n\n${recovered.notice}`.trim();
        safetyTag = recovered.safetyTag === 'qualify_empty_reply_safety'
          ? 'unit_miss_empty_reply_safety'
          : recovered.safetyTag;
        reaskKey = recovered.reaskKey;
        if (recovered.handoffReason) {
          runtime.pendingHandoff = { mode: 'A', reason: recovered.handoffReason };
        }
      } else if (clientIntentFlag(state, 'wantsEnd')) {
        notice = await clientNotice('goodbye', lang);
        runtime.pendingHandoff = { mode: 'A', reason: 'client_goodbye', handoff: false };
        safetyTag = 'goodbye_empty_reply_safety';
      } else if (!state.introduced) {
        notice = await clientNotice('greeting', lang);
        safetyTag = 'greeting_empty_reply_safety';
      } else if (state.activeScenario === 'non_target' || state.category === 'non_target') {
        notice = await clientNotice('goodbye', lang);
        runtime.pendingHandoff = { mode: 'A', reason: 'non_target' };
        safetyTag = 'non_target_empty_reply_safety';
      } else {
        const recovered = await emptyReplyRecover(state, lang, runtime);
        notice = recovered.notice;
        safetyTag = recovered.safetyTag;
        reaskKey = recovered.reaskKey;
        if (recovered.handoffReason) {
          runtime.pendingHandoff = { mode: 'A', reason: recovered.handoffReason };
        }
      }
      runtime.reaskKey = reaskKey;
      runtime.safetyTag = safetyTag;
      if (!state.introduced && safetyTag !== 'greeting_empty_reply_safety') {
        notice = await ensureClientOpening(state, lang, notice);
      }
      notice = await clientSafeAnswer(notice, lang);
      if (notice) {
        await deliver(dialogId, state, {
          message: notice,
          keyboard: await operatorKeyboard(),
        });
        state.transcript.push(`Bot: ${notice}`);
        state.introduced = true;
        sentAnswers.push(notice);
        pushAnalysis(runtime.analysis, 'explanation', 'Explanation of the result', 0, safetyTag);
      }
    }

    if (
      nonTargetTurnShouldLeave(state, sentAnswers)
      && !runtime.pendingHandoff
      && !state.handedOff
    ) {
      let skipOperator = botSlug === 'colife-hong-kong' && Boolean(state.extras?.tenantIssue);
      if (botSlug === 'colife-hong-kong' && !skipOperator) {
        const tenantNotice = await clientNotice('tenant', resolveReplyLang(state, text));
        skipOperator = Boolean(tenantNotice)
          && sentAnswers.some((msg) => String(msg).includes(tenantNotice));
      }
      runtime.pendingHandoff = {
        mode: 'A',
        reason: 'non_target',
        handoff: !skipOperator,
      };
    }

    const elapsedMs = Date.now() - started;
    const elapsed = Math.round(elapsedMs / 1000);
    m.responses.push(elapsed);
    const clientAnswer = sentAnswers.join('\n');
    pushAnalysis(runtime.analysis, 'parameters', 'Parameters after turn', 0, {
      ...qualifyFiltersFromState(state),
      category: state.category || null,
      activeScenario: state.activeScenario || null,
      days_to_checkin: state.extras?.days_to_checkin ?? null,
      planningToMove: state.planningToMove || null,
      currency: state.extras?.currency || null,
    });
    if (clientAnswer) {
      // Dialog content only — total wall time is response_sec / Analysis header.
      pushAnalysis(runtime.analysis, 'dialog', 'Dialog', null, clientAnswer.slice(0, 2000));
    }
    let bitrixCard = null;
    try {
      bitrixCard = await buildBitrixDealCardPreview(state);
      pushAnalysis(
        runtime.analysis,
        'explanation',
        'Bitrix deal card',
        0,
        bitrixCard,
      );
    } catch (err) {
      bitrixCard = { error: err instanceof Error ? err.message : String(err) };
      pushAnalysis(runtime.analysis, 'explanation', 'Bitrix deal card', 0, bitrixCard);
    }
    const turnMeta = {
      model,
      category: state.category,
      scenario: state.activeScenario,
      tools: runtime.toolTrace.slice(-12),
      tools_called: runtime.toolTrace.map((row) => row?.name).filter(Boolean).slice(-12),
      thinking: runtime.thinking.slice(-3),
      analysis: runtime.analysis.slice(-40),
      bitrix_deal_card: bitrixCard,
      searchedThisTurn: runtime.searchedThisTurn,
      unitNumber: state.unitNumber,
      slots_after_hydrate: state.extras?.slotsAfterHydrate || null,
      slots_end: slotsSnapshot(state),
      safety_tag: runtime.safetyTag || null,
      reask_key: runtime.reaskKey || null,
      asked_fields: await persistedAskedFields(state, clientAnswer),
      filters: qualifyFiltersFromState(state),
    };
    takeAskedQualifyCredits(state, m);
    state.extras.lastTurn = {
      reply: clientAnswer,
      meta: turnMeta,
      response_sec: elapsed,
      handedOff: Boolean(state.handedOff || runtime.pendingHandoff),
    };
    if (!isSandbox(state, dialogId)) {
      await persistLiveTurn({
        chatId: m.chatId,
        dialogId: m.dialogId,
        userText: text,
        assistantText: clientAnswer,
        responseSec: elapsed,
        credits: m.credits,
        meta: turnMeta,
        userMeta: turnUserMeta(state),
        persistUser: !userTurnPersisted,
      });

      await upsertChat({
        portal_id: portalId || null,
        bot_id: botDbId || null,
        chat_id: m.chatId,
        dialog_id: m.dialogId,
        deal_id: state.dealId || null,
        started_at: new Date(m.startedAt).toISOString().slice(0, 19).replace('T', ' '),
        ended_at: null,
        messages_count: m.messages,
        duration_sec: Math.round((Date.now() - m.startedAt) / 1000),
        first_response_sec: m.responses[0] ?? null,
        avg_response_sec: Math.round(m.responses.reduce((a, b) => a + b, 0) / m.responses.length),
        max_response_sec: Math.max(...m.responses),
        escalated: 0,
        escalate_reason: null,
        escalate_bucket: null,
        credits: m.credits,
        tags: state.activeScenario || state.category || null,
        category: state.category,
        line_id: lineId,
      });
    }

    if (
      (emptySearchHandoffDue(state) || oobCloseDue(state))
      && !oobSharingAskDue(state)
      && !runtime.pendingHandoff
      && !state.handedOff
    ) {
      runtime.pendingHandoff = { mode: 'A', reason: 'empty_search_twice' };
    }

    if (runtime.pendingHandoff || state.handedOff || state.terminalAPendingLeave) {
      const mode = runtime.pendingHandoff?.mode || 'A';
      const reason = runtime.pendingHandoff?.reason || 'leave_chat';
      const isNonTarget = state.activeScenario === 'non_target' || state.category === 'non_target';
      for (const sent of [...sentAnswers, ...(runtime.pendingAnswers || [])]) {
        if (sent) await classifyBotReplyForText(state, sent);
      }
      const alreadyBye = sentAnswers.some((a) => looksLikeGoodbye(state, a))
        || runtime.pendingAnswers.some((a) => looksLikeGoodbye(state, a));
      if (isNonTarget && !alreadyBye) {
        const bye = await clientNotice('goodbye', state.language || 'en');
        await deliver(dialogId, state, { message: bye, keyboard: await operatorKeyboard() });
        state.transcript.push(`Bot: ${bye}`);
        sentAnswers.push(bye);
      }
      const alreadyHandoff = sentAnswers.some((a) => classifiedBotReplyActs(state, a).handoff);
      const needNotify = mode === 'A' && (
        reason === 'sharing_multi_resident'
        || reason === 'qualify_stall'
        || (reason === 'empty_search_twice' && !alreadyHandoff)
        || (!runtime.pendingAnswers.length && !sentAnswers.length)
      );
      const notify = needNotify
        ? await clientNotice('handoff', state.language || 'en')
        : '';
      await runTerminal(dialogId, chatId, state, mode, reason, notify, {
        handoff: runtime.pendingHandoff?.handoff !== false,
      });
    }

    pushLog({
      question: text,
      answer: runtime.pendingAnswers.join('\n') || finalText,
      handedOff: Boolean(state.handedOff),
      dialogId,
      category: state.category,
      scenario: state.activeScenario,
    });
  }

  async function pollOnce() {
    if (busy || stopped) return;
    busy = true;
    try {
      await restoreLiveInbox();
      let hasMore = true;
      while (hasMore) {
        const query = { limit: 50 };
        if (offset != null) query.offset = offset;
        let body;
        try {
          body = await getEvents(apiKey, botId, query);
        } catch (err) {
          if (err.code === 'BOT_EVENTS_BUSY' || err.status === 409) {
            await leaveIfStaffPickedDialogs();
            return;
          }
          throw err;
        }
        const events = body?.data?.events || body?.data || [];
        const list = Array.isArray(events) ? events : [];
        let eventFailed = false;
        for (const event of list) {
          try {
            const eventLine = event?.data?.chat?.lineId
              ?? event?.data?.chat?.configId
              ?? event?.data?.lineId
              ?? null;
            if (lineId && eventLine != null && String(eventLine) !== String(lineId)) continue;
            if (shouldInspectMessageAuthor(event) && await isStaffMessageEvent(event)) {
              await handleStaffTakeover(event);
              continue;
            }
            if (!shouldHandleMessageEvent(event)) continue;
            await handleMessage(event);
          } catch (err) {
            eventFailed = true;
            pushLog({ question: '', answer: '', handedOff: false, error: err.message });
          }
        }
        if (eventFailed) {
          hasMore = false;
          break;
        }
        const next = body?.data?.nextOffset ?? body?.meta?.nextOffset ?? body?.nextOffset;
        if (next != null && next !== offset && list.length) {
          offset = next;
          hasMore = list.length >= 50;
        } else {
          hasMore = false;
          if (next != null) offset = next;
        }
      }
      await leaveIfStaffPickedDialogs();
    } finally {
      busy = false;
    }
  }

  async function refreshCatalog() {
    if ((catalogSource !== 'colife_ae' && catalogSource !== 'colife_hk') || !botDbId) {
      return;
    }
    if (catalogRefreshBusy) return;
    catalogRefreshBusy = true;
    try {
      const result = await refreshCatalogKb(botDbId);
      lastCatalogRefresh = new Date().toISOString();
      pushLog({ question: '', answer: '', handedOff: false, error: result.ok ? null : result.error, catalog: result.count });
    } catch (err) {
      console.error('refreshCatalog failed', { botSlug, error: err?.message || err });
      pushLog({ question: '', answer: '', handedOff: false, error: `catalog: ${err.message}` });
    } finally {
      catalogRefreshBusy = false;
    }
  }

  function start() {
    stopped = false;
    Promise.resolve()
      .then(async () => {
        if (botDbId) {
          await warmBotHandbooks(botDbId);
        }
        if (portalId) {
          await warmApartmentsCache(portalId);
        }
      })
      .catch((err) => {
        console.error('bot warm failed', { botSlug, error: err?.message || err });
      });
    setTimeout(() => {
      refreshCatalog();
    }, 5000);
    const pollTimer = setInterval(() => {
      pollOnce().catch((err) => pushLog({ question: '', answer: '', handedOff: false, error: err.message }));
    }, pollMs);
    const catalogTimer = setInterval(() => {
      refreshCatalog();
    }, catalogRefreshMs);
    pollOnce().catch((err) => {
      console.error('initial poll failed', { botSlug, error: err?.message || err });
    });

    return {
      stop() {
        stopped = true;
        clearInterval(pollTimer);
        clearInterval(catalogTimer);
      },
      getStatus() {
        return {
          botId,
          botDbId,
          botSlug,
          model: currentModel,
          lineId,
          offset: offset ?? null,
          lastCatalogRefresh,
        };
      },
    };
  }

  /**
   * Safe sandbox turn: same AI pipeline, no Bitrix/CRM writes; transcript saved with is_sandbox.
   * With debounce=true waits quiet period like live Bitrix (returns queued; UI pulls reply).
   *
   * @param {string} sessionId
   * @param {string} text
   * @param {{ debounce?: boolean, fileId?: string|number|null }} [opts]
   * @returns {Promise<object>}
   */
  async function handleSandboxTurn(sessionId, text, opts = {}) {
    const sid = String(sessionId || '').trim() || 'default';
    const dialogId = `sandbox:${botSlug}:${sid}`;
    const chatId = `sandbox-${botSlug}-${sid}`;
    const state = store.get(dialogId);
    await ensureBotExtras(state);
    state.extras.sandbox = true;
    if (!Array.isArray(state.extras.sandboxPullQueue)) state.extras.sandboxPullQueue = [];
    const userText = String(text || '');
    const fileId = opts.fileId != null && String(opts.fileId).trim() !== ''
      ? [String(opts.fileId).trim()]
      : null;
    if (!fileId && isConnectorNonClientMessage(userText)) {
      return {
        ok: true,
        reply: '',
        skipped: true,
        sessionId: sid,
        queued: false,
        debounce_ms: 0,
      };
    }
    const event = {
      type: 'ONIMBOTV2MESSAGEADD',
      eventId: `sandbox-${botSlug}-${sid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      data: {
        bot: { id: botId },
        chat: { id: chatId, dialogId },
        message: {
          id: `sandbox-msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          text: userText,
          authorId: 1,
          date: new Date().toISOString(),
          params: fileId ? { fileId } : [],
        },
      },
    };

    const useDebounce = opts.debounce === true && messageDebounceMs > 0;
    if (!useDebounce) {
      state.extras.sandboxOut = [];
      state.extras.lastTurn = null;
      await processIncomingMessage(event, { debounceParts: 1 });
      const payload = await finalizeSandboxFlush(dialogId, userText, 1);
      return {
        ...payload,
        sessionId: sid,
        queued: false,
        debounce_ms: 0,
      };
    }

    messageDebouncer.enqueue(dialogId, { text: userText, event });
    const st = messageDebouncer.status(dialogId);
    return {
      ok: true,
      bot: botSlug,
      sessionId: sid,
      queued: true,
      pending: st.pending,
      flushing: st.flushing,
      debounce_ms: messageDebounceMs,
    };
  }

  /**
   * Pull completed sandbox turns after debounce flush.
   *
   * @param {string} sessionId
   * @returns {object}
   */
  function handleSandboxPull(sessionId) {
    const sid = String(sessionId || '').trim() || 'default';
    const dialogId = `sandbox:${botSlug}:${sid}`;
    const state = store.get(dialogId);
    state.extras = state.extras || {};
    if (!Array.isArray(state.extras.sandboxPullQueue)) state.extras.sandboxPullQueue = [];
    const turns = state.extras.sandboxPullQueue.splice(0);
    const st = messageDebouncer.status(dialogId);
    return {
      ok: true,
      bot: botSlug,
      sessionId: sid,
      turns,
      pending: st.pending,
      flushing: st.flushing,
      debounce_ms: messageDebounceMs,
    };
  }

  /**
   * Force flush sandbox debounce buffer now (UI «ответить сейчас»).
   *
   * @param {string} sessionId
   * @returns {Promise<object>}
   */
  async function handleSandboxFlush(sessionId) {
    const sid = String(sessionId || '').trim() || 'default';
    const dialogId = `sandbox:${botSlug}:${sid}`;
    const before = messageDebouncer.status(dialogId);
    if (before.pending <= 0 && !before.flushing) {
      return {
        ok: true,
        bot: botSlug,
        sessionId: sid,
        flushed: false,
        pending: 0,
        flushing: false,
        debounce_ms: messageDebounceMs,
      };
    }
    await messageDebouncer.flush(dialogId);
    const st = messageDebouncer.status(dialogId);
    return {
      ok: true,
      bot: botSlug,
      sessionId: sid,
      flushed: true,
      pending: st.pending,
      flushing: st.flushing,
      debounce_ms: messageDebounceMs,
    };
  }

  /**
   * Drop sandbox dialog state.
   *
   * @param {string} sessionId
   */
  function resetSandbox(sessionId) {
    const sid = String(sessionId || '').trim() || 'default';
    const dialogId = `sandbox:${botSlug}:${sid}`;
    messageDebouncer.clear(dialogId);
    store.clear(dialogId);
    return { ok: true, bot: botSlug, sessionId: sid };
  }

  return {
    start,
    pollOnce,
    handleMessage,
    processIncomingMessage,
    handleSandboxTurn,
    handleSandboxPull,
    handleSandboxFlush,
    resetSandbox,
    store,
    botSlug,
    botDbId,
    botId,
    messageDebounceMs,
  };
}

