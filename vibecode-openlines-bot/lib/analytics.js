import { getPool, query } from './db.js';
import { detectLangFromTranscript } from './reply.js';
import { applyClientIntent } from './clientIntent.js';
import { normalizeCatalogLink, rememberShownCatalogFromText, upcomingClientMoveInDate } from './searchApartment.js';

/**
 * Qualify filters snapshot for turn meta / restore.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {object}
 */
export function qualifyFiltersFromState(state) {
  return {
    budget: state?.budget ?? null,
    period: state?.period ?? null,
    types: Array.isArray(state?.types) ? state.types : [],
    area: Array.isArray(state?.area) ? state.area : [],
    routingMoveInDate: upcomingClientMoveInDate(state?.routingMoveInDate || state?.savedMoveInDate) || null,
    moveInWindowEnd: upcomingClientMoveInDate(state?.extras?.moveInWindowEnd) || null,
    marketingScenario: state?.extras?.marketingScenario || null,
    marketingMoveIn: Boolean(state?.extras?.marketingMoveIn),
    apartmentType: state?.apartmentType || null,
    residents: state?.residents || null,
    guests: Number(state?.extras?.guests) > 0 ? Number(state.extras.guests) : null,
    housingBoth: Boolean(state?.extras?.housingBoth),
    leadIntent: state?.extras?.leadIntent || null,
    tenantIssue: Boolean(state?.extras?.tenantIssue),
    housingBreakageHint: Boolean(state?.extras?.housingBreakageHint),
    tenantResidentHint: Boolean(state?.extras?.tenantResidentHint),
    shortTermAccepted: Boolean(state?.extras?.shortTermAccepted),
    shortTermNoticeSent: Boolean(state?.extras?.shortTermNoticeSent),
    sharingMultiResidentHandoff: Boolean(state?.extras?.sharingMultiResidentHandoff),
    postponedNoticeSent: Boolean(state?.extras?.postponedNoticeSent),
    postponedEarlierOk: Boolean(state?.extras?.postponedEarlierOk),
    postponedKeepFar: Boolean(state?.extras?.postponedKeepFar),
    postponedClosed: Boolean(state?.extras?.postponedClosed),
    areaFlexible: Boolean(state?.extras?.areaFlexible),
    clientAskedAllOptions: Boolean(state?.extras?.clientAskedAllOptions),
    clientAskedMoreOptions: Boolean(state?.extras?.clientAskedMoreOptions),
    oobSharingAsked: Boolean(state?.extras?.oobSharingAsked),
    oobSharingAccepted: Boolean(state?.extras?.oobSharingAccepted),
    oobSharingDeclined: Boolean(state?.extras?.oobSharingDeclined),
    oobAreaDropped: Boolean(state?.extras?.oobAreaDropped),
    oobRequestedArea: Array.isArray(state?.extras?.oobRequestedArea)
      ? state.extras.oobRequestedArea.map(String).filter(Boolean)
      : [],
    oobStayConsidered: Boolean(state?.extras?.oobStayConsidered),
    oobRoomsOffered: Boolean(state?.extras?.oobRoomsOffered),
    oobStudioOffered: Boolean(state?.extras?.oobStudioOffered),
    oobBudgetFlexSearched: Boolean(state?.extras?.oobBudgetFlexSearched),
    oobMinQuoted: Boolean(state?.extras?.oobMinQuoted),
    catalogMinPrice: Number(state?.extras?.catalogMinPrice) > 0
      ? Number(state.extras.catalogMinPrice)
      : null,
    lastApartmentMinPrice: Number(state?.extras?.lastApartmentMinPrice) > 0
      ? Number(state.extras.lastApartmentMinPrice)
      : null,
    oobTypeFloor: Number.isFinite(Number(state?.extras?.oobTypeFloor))
      ? Number(state.extras.oobTypeFloor)
      : null,
    offerFeedbackDone: Boolean(state?.extras?.offerFeedbackDone),
    lastOfferRejected: Boolean(state?.extras?.lastOfferRejected),
    lastSearchNotFound: Boolean(state?.extras?.lastSearchNotFound),
    unitNumber: state?.unitNumber || null,
    unitLookupStatus: state?.unitLookupStatus || null,
    searchAttempts: Number(state?.searchAttempts) || 0,
    emptySearchMisses: Number(state?.extras?.emptySearchMisses) || 0,
    shownLinks: normalizeShownLinks(state?.shownLinks),
  };
}

/**
 * Catalog URLs without BBCode tails, duplicates, or empty values.
 *
 * @param {unknown} links
 * @returns {string[]}
 */
export function normalizeShownLinks(links) {
  if (!Array.isArray(links)) return [];
  /** @type {string[]} */
  const out = [];
  for (const raw of links) {
    const url = normalizeCatalogLink(raw);
    if (!url || out.includes(url)) continue;
    out.push(url);
  }
  return out;
}

/**
 * Restore qualify filters saved on a previous turn.
 *
 * @param {import('./state.js').DialogState} state
 * @param {object|null|undefined} meta
 * @returns {void}
 */
export function applyPersistedQualifyFilters(state, meta) {
  const filters = meta?.filters;
  if (!state || !filters || typeof filters !== 'object') return;
  const moveIn = upcomingClientMoveInDate(filters.routingMoveInDate);
  if (moveIn) {
    state.routingMoveInDate = moveIn;
    state.savedMoveInDate = moveIn;
    const windowEnd = upcomingClientMoveInDate(filters.moveInWindowEnd);
    state.extras = state.extras || {};
    if (windowEnd) state.extras.moveInWindowEnd = windowEnd;
    else delete state.extras.moveInWindowEnd;
  }
  if (Number(filters.budget) > 0) state.budget = Number(filters.budget);
  if (Number(filters.period) > 0) state.period = Number(filters.period);
  if (Array.isArray(filters.types) && filters.types.length) {
    state.types = filters.types.map(Number).filter((n) => Number.isFinite(n));
  }
  if (Array.isArray(filters.area) && filters.area.length) {
    state.area = filters.area.map(String);
  }
  if (filters.apartmentType) state.apartmentType = String(filters.apartmentType);
  if (filters.residents) state.residents = String(filters.residents);
  state.extras = state.extras || {};
  if (Number(filters.guests) > 0) state.extras.guests = Number(filters.guests);
  if (filters.housingBoth) state.extras.housingBoth = true;
  if (filters.leadIntent) state.extras.leadIntent = String(filters.leadIntent);
  if (filters.tenantIssue) state.extras.tenantIssue = true;
  if (filters.housingBreakageHint) state.extras.housingBreakageHint = true;
  if (filters.tenantResidentHint) state.extras.tenantResidentHint = true;
  if (filters.shortTermAccepted) state.extras.shortTermAccepted = true;
  if (filters.shortTermNoticeSent) state.extras.shortTermNoticeSent = true;
  if (filters.sharingMultiResidentHandoff) state.extras.sharingMultiResidentHandoff = true;
  if (filters.postponedNoticeSent) state.extras.postponedNoticeSent = true;
  if (filters.postponedEarlierOk) state.extras.postponedEarlierOk = true;
  if (filters.postponedKeepFar) state.extras.postponedKeepFar = true;
  if (filters.postponedClosed) state.extras.postponedClosed = true;
  if (filters.marketingScenario) state.extras.marketingScenario = String(filters.marketingScenario);
  if (filters.marketingMoveIn) state.extras.marketingMoveIn = true;
  if (filters.areaFlexible) state.extras.areaFlexible = true;
  if (filters.clientAskedAllOptions) state.extras.clientAskedAllOptions = true;
  if (filters.clientAskedMoreOptions) state.extras.clientAskedMoreOptions = true;
  if (filters.oobSharingAsked) state.extras.oobSharingAsked = true;
  if (filters.oobSharingAccepted) state.extras.oobSharingAccepted = true;
  if (filters.oobSharingDeclined) state.extras.oobSharingDeclined = true;
  if (filters.oobAreaDropped) state.extras.oobAreaDropped = true;
  if (Array.isArray(filters.oobRequestedArea) && filters.oobRequestedArea.length) {
    state.extras.oobRequestedArea = filters.oobRequestedArea.map(String).filter(Boolean);
  }
  if (filters.oobStayConsidered) state.extras.oobStayConsidered = true;
  if (filters.oobRoomsOffered) state.extras.oobRoomsOffered = true;
  if (filters.oobStudioOffered) state.extras.oobStudioOffered = true;
  if (filters.oobBudgetFlexSearched) state.extras.oobBudgetFlexSearched = true;
  if (filters.oobMinQuoted) state.extras.oobMinQuoted = true;
  if (Number(filters.catalogMinPrice) > 0) {
    state.extras.catalogMinPrice = Number(filters.catalogMinPrice);
  }
  if (Number(filters.lastApartmentMinPrice) > 0) {
    state.extras.lastApartmentMinPrice = Number(filters.lastApartmentMinPrice);
  }
  if (Number.isFinite(Number(filters.oobTypeFloor))) {
    state.extras.oobTypeFloor = Number(filters.oobTypeFloor);
  }
  if (filters.offerFeedbackDone) state.extras.offerFeedbackDone = true;
  if (filters.lastOfferRejected) state.extras.lastOfferRejected = true;
  if (filters.lastSearchNotFound) state.extras.lastSearchNotFound = true;
  if (filters.unitNumber) state.unitNumber = String(filters.unitNumber);
  if (filters.unitLookupStatus) state.unitLookupStatus = String(filters.unitLookupStatus);
  if (Number(filters.searchAttempts) > 0) state.searchAttempts = Number(filters.searchAttempts);
  if (Number(filters.emptySearchMisses) > 0) {
    state.extras = state.extras || {};
    state.extras.emptySearchMisses = Number(filters.emptySearchMisses);
  }
  if (Array.isArray(filters.shownLinks) && filters.shownLinks.length) {
    state.shownLinks = normalizeShownLinks(filters.shownLinks);
  }
}

/**
 * Live chats of this bot that have not been handed off yet.
 *
 * @param {number|null|undefined} botDbId
 * @returns {Promise<Array<{ chat_id: string, dialog_id: string|null }>>}
 */
export async function listOpenLiveChats(botDbId) {
  if (!getPool()) return [];
  const botId = Number(botDbId);
  if (!Number.isFinite(botId) || botId <= 0) return [];
  const rows = await query(
    `SELECT chat_id, dialog_id
     FROM ol_bot_chats
     WHERE bot_id = :bot_id
       AND is_sandbox = 0
       AND escalated = 0
       AND chat_id NOT LIKE 'sandbox-%'`,
    { bot_id: botId },
  );
  return Array.isArray(rows) ? rows : [];
}

/**
 * @param {object} row
 * @returns {Promise<void>}
 */
export async function upsertChat(row) {
  if (!getPool()) return;
  await query(
    `INSERT INTO ol_bot_chats
      (portal_id, bot_id, chat_id, dialog_id, deal_id, started_at, ended_at, messages_count, duration_sec,
       first_response_sec, avg_response_sec, max_response_sec, escalated, escalate_reason,
       escalate_bucket, credits, tags, category, line_id, is_sandbox)
     VALUES
      (:portal_id, :bot_id, :chat_id, :dialog_id, :deal_id, :started_at, :ended_at, :messages_count, :duration_sec,
       :first_response_sec, :avg_response_sec, :max_response_sec, :escalated, :escalate_reason,
       :escalate_bucket, :credits, :tags, :category, :line_id, :is_sandbox)
     ON DUPLICATE KEY UPDATE
       portal_id=COALESCE(VALUES(portal_id), portal_id),
       bot_id=COALESCE(VALUES(bot_id), bot_id),
       dialog_id=COALESCE(VALUES(dialog_id), dialog_id),
       deal_id=COALESCE(VALUES(deal_id), deal_id),
       ended_at=VALUES(ended_at),
       messages_count=VALUES(messages_count),
       duration_sec=VALUES(duration_sec),
       first_response_sec=VALUES(first_response_sec),
       avg_response_sec=VALUES(avg_response_sec),
       max_response_sec=VALUES(max_response_sec),
       escalated=VALUES(escalated),
       escalate_reason=VALUES(escalate_reason),
       escalate_bucket=VALUES(escalate_bucket),
       credits=VALUES(credits),
       tags=VALUES(tags),
       category=VALUES(category),
       is_sandbox=VALUES(is_sandbox)`,
    {
      ...row,
      portal_id: row.portal_id != null && row.portal_id !== '' ? Number(row.portal_id) : null,
      bot_id: row.bot_id != null && row.bot_id !== '' ? Number(row.bot_id) : null,
      deal_id: row.deal_id != null && row.deal_id !== '' ? String(row.deal_id) : null,
      is_sandbox: row.is_sandbox ? 1 : 0,
    },
  );
}

/**
 * Persist one sandbox turn (user + assistant) without OL/CRM side effects.
 *
 * @param {object} payload
 * @returns {Promise<void>}
 */
export async function persistSandboxTurn(payload) {
  if (!getPool()) return;
  const chatId = String(payload.chatId || '');
  const dialogId = String(payload.dialogId || '');
  if (!chatId) return;

  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const existing = await query(
    `SELECT started_at, first_response_sec, messages_count
     FROM ol_bot_chats
     WHERE chat_id = :chat_id
     LIMIT 1`,
    { chat_id: chatId },
  );
  const prev = Array.isArray(existing) ? existing[0] : null;
  const prevCount = Number(prev?.messages_count || 0);
  const responseSec = payload.responseSec == null ? null : Number(payload.responseSec);
  const firstResponse =
    prev?.first_response_sec != null
      ? Number(prev.first_response_sec)
      : responseSec;

  await upsertChat({
    portal_id: payload.portalId,
    bot_id: payload.botId,
    chat_id: chatId,
    dialog_id: dialogId,
    deal_id: null,
    started_at: prev?.started_at || now,
    ended_at: now,
    messages_count: prevCount + 2,
    duration_sec: null,
    first_response_sec: firstResponse,
    avg_response_sec: responseSec,
    max_response_sec: responseSec,
    escalated: Boolean(payload.escalated),
    escalate_reason: payload.escalateReason || null,
    escalate_bucket: null,
    credits: 0,
    tags: payload.tags || null,
    category: payload.category || null,
    line_id: null,
    is_sandbox: true,
  });

  await insertMessage({
    chat_id: chatId,
    dialog_id: dialogId,
    role: 'user',
    body: String(payload.userText || '').slice(0, 5000),
    response_sec: null,
    credits: 0,
    meta_json: payload.userMeta ? JSON.stringify(payload.userMeta) : null,
    created_at: now,
  });

  await insertMessage({
    chat_id: chatId,
    dialog_id: dialogId,
    role: 'assistant',
    body: String(payload.reply || '').slice(0, 5000),
    response_sec: responseSec,
    credits: 0,
    meta_json: payload.meta ? JSON.stringify(payload.meta) : null,
    created_at: now,
  });
}

/**
 * Persist one live user/assistant turn into ol_bot_messages.
 *
 * @param {{
 *   chatId: string,
 *   dialogId: string,
 *   userText?: string,
 *   assistantText?: string,
 *   responseSec?: number|null,
 *   credits?: number,
 *   meta?: object|null,
 *   userMeta?: object|null,
 *   persistUser?: boolean,
 * }} payload
 * @returns {Promise<void>}
 */
export async function persistLiveTurn(payload) {
  if (!getPool()) return;
  const chatId = String(payload.chatId || '');
  const dialogId = String(payload.dialogId || '');
  if (!chatId) return;
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  if (payload.persistUser !== false) {
    await insertMessage({
      chat_id: chatId,
      dialog_id: dialogId,
      role: 'user',
      body: String(payload.userText || '').slice(0, 5000),
      response_sec: null,
      credits: 0,
      meta_json: payload.userMeta ? JSON.stringify(payload.userMeta) : null,
      created_at: now,
    });
  }
  if (payload.assistantText != null) {
    await insertMessage({
      chat_id: chatId,
      dialog_id: dialogId,
      role: 'assistant',
      body: String(payload.assistantText || '').slice(0, 5000),
      response_sec: payload.responseSec == null ? null : Number(payload.responseSec),
      credits: Number(payload.credits) || 0,
      meta_json: payload.meta ? JSON.stringify(payload.meta) : null,
      created_at: now,
    });
  }
}

/**
 * @param {object} row
 * @returns {Promise<void>}
 */
export async function insertMessage(row) {
  if (!getPool()) return;
  await query(
    `INSERT INTO ol_bot_messages
      (chat_id, dialog_id, role, body, response_sec, credits, meta_json, created_at)
     VALUES
      (:chat_id, :dialog_id, :role, :body, :response_sec, :credits, :meta_json, :created_at)`,
    row,
  );
}

/**
 * Reload in-memory dialog state from ol_bot_* after process restart.
 *
 * @param {string} dialogId
 * @param {string|number|null|undefined} chatId
 * @param {import('./state.js').DialogState} state
 * @returns {Promise<boolean>}
 */
export async function restoreDialogFromDb(dialogId, chatId, state, botDbId = null) {
  if (!getPool() || !state || state.extras?.restoredFromDb) return false;
  state.extras = state.extras || {};

  const dialogKey = String(dialogId || '');
  const chatKey = chatId != null && chatId !== ''
    ? String(chatId)
    : dialogKey.replace(/^chat/i, '');
  if (!dialogKey && !chatKey) return false;
  const botId = Number(botDbId);
  const botFilter = Number.isFinite(botId) && botId > 0 ? botId : null;

  try {
    const chats = await query(
      `SELECT chat_id, dialog_id, deal_id, category, escalated, tags, credits
       FROM ol_bot_chats
       WHERE (chat_id = :chat_id OR dialog_id = :dialog_id)
         AND (:bot_id IS NULL OR bot_id = :bot_id)
       ORDER BY id DESC
       LIMIT 1`,
      { chat_id: chatKey, dialog_id: dialogKey, bot_id: botFilter },
    );
    const chat = Array.isArray(chats) ? chats[0] : null;
    if (chat?.deal_id) state.dealId = String(chat.deal_id);
    if (chat?.category) state.category = String(chat.category);
    const tag = String(chat?.tags || '').trim();
    if (
      tag
      && !state.activeScenario
      && !['target', 'supertarget', 'no_information', 'out_of_budget'].includes(tag)
    ) {
      state.activeScenario = tag;
    }
    if (Number(chat?.escalated) === 1) state.handedOff = true;

    const messageChatKey = chat?.chat_id ? String(chat.chat_id) : chatKey;
    const messageDialogKey = chat?.dialog_id ? String(chat.dialog_id) : dialogKey;
    const rowsDesc = await query(
      `SELECT role, body, meta_json
       FROM ol_bot_messages
       WHERE chat_id = :chat_id AND dialog_id = :dialog_id
       ORDER BY id DESC
       LIMIT 60`,
      { chat_id: messageChatKey, dialog_id: messageDialogKey },
    );
    const rows = Array.isArray(rowsDesc) ? [...rowsDesc].reverse() : [];
    if (!rows.length) {
      state.extras.restoredFromDb = true;
      return Boolean(chat);
    }

    if (!state.transcript.length) {
      for (const row of rows) {
        const body = String(row.body || '').trim();
        if (!body) continue;
        const role = /^(assistant|bot)$/i.test(String(row.role || '')) ? 'Bot' : 'User';
        state.transcript.push(`${role}: ${body}`);
      }
      if (state.transcript.length > 40) {
        state.transcript.splice(0, state.transcript.length - 40);
      }
    }

    let attachmentAsks = 0;
    for (const row of rows) {
      let meta = row.meta_json;
      if (typeof meta === 'string' && meta) {
        meta = JSON.parse(meta);
      }
      applyPersistedQualifyFilters(state, meta);
      if (meta?.clientIntent) applyClientIntent(state, meta.clientIntent);
      const tag = String(meta?.safety_tag || '');
      if (tag === 'early_attachment_ask' || tag === 'image_cannot_analyze') {
        attachmentAsks += 1;
      }
      if (
        tag === 'early_short_term_notice'
        || tag === 'short_term_empty_reply_safety'
        || tag === 'short_term_notice'
      ) {
        state.extras.shortTermNoticeSent = true;
      }
      if (
        tag === 'early_postponed_notice'
        || tag === 'postponed_empty_reply_safety'
        || tag === 'postponed_notice'
      ) {
        state.extras.postponedNoticeSent = true;
      }
    }
    if (attachmentAsks > 0) {
      state.attachmentAskCount = Math.max(Number(state.attachmentAskCount) || 0, attachmentAsks);
    }

    for (const line of state.transcript) {
      rememberShownCatalogFromText(state, line);
    }

    if (!state.language) {
      state.language = detectLangFromTranscript(state.transcript);
    }
    const qualifyFlexOffered = rows.some((row) => {
      let meta = row.meta_json;
      if (typeof meta === 'string' && meta) {
        meta = JSON.parse(meta);
      }
      return String(meta?.safety_tag || '') === 'qualify_flex_offer';
    });
    if (qualifyFlexOffered) {
      state.extras.qualifyFlexOffered = true;
      state.extras.qualifyFlexOffer = true;
    }

    state.introduced = true;
    state.statusConnected = true;
    state.extras.restoredFromDb = true;
    return true;
  } catch (err) {
    console.error('restoreDialogFromDb failed', {
      dialogId: dialogKey,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * @param {string} reason
 * @returns {'unknown'|'user_requested'|'staff'|'rule'|null}
 */
export function bucketEscalateReason(reason) {
  const t = String(reason || '').toLowerCase();
  if (!t) return null;
  if (t.includes('requested_by_user') || t.includes('booking_confirmed') || t.includes('user_requested')) {
    return 'user_requested';
  }
  if (t.includes('staff_pickup') || t.includes('staff_message')) {
    return 'staff';
  }
  if (t.includes('qualify_stall') || t.includes('unknown') || t.includes('unclear')) {
    return 'unknown';
  }
  return 'rule';
}
