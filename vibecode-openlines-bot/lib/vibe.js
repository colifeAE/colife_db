const BASE = process.env.VIBE_API_BASE || 'https://vibecode.bitrix24.com/v1';

/**
 * @param {string} apiKey
 * @param {string} path
 * @param {object} [options]
 * @returns {Promise<any>}
 */
export async function vibeFetch(apiKey, path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      'X-Api-Key': apiKey,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success === false) {
    const err = new Error(body?.error?.message || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = body?.error?.code;
    err.body = body;
    throw err;
  }
  return body;
}

/**
 * @param {string} apiKey
 * @param {number|string} botId
 * @param {object} [query]
 */
export async function getEvents(apiKey, botId, query = {}) {
  const qs = new URLSearchParams();
  if (query.offset != null) qs.set('offset', String(query.offset));
  if (query.limit != null) qs.set('limit', String(query.limit));
  const suffix = qs.toString() ? `?${qs}` : '';
  return vibeFetch(apiKey, `/bots/${botId}/events${suffix}`);
}

/** @type {{ sendMessage?: Function, handoffToOperator?: Function, transferSessionToUser?: Function, findOpenlineDealId?: Function, findOpenlineSessionsByChatIds?: Function, listChatUsers?: Function, getPortalUser?: Function }|null} */
let testHooks = null;

/**
 * @param {{ sendMessage?: Function, handoffToOperator?: Function, transferSessionToUser?: Function, findOpenlineDealId?: Function, findOpenlineSessionsByChatIds?: Function, listChatUsers?: Function, getPortalUser?: Function }|null} hooks
 */
export function setVibeTestHooks(hooks) {
  testHooks = hooks;
}

/**
 * Open-line chat members, including connector clients and portal employees.
 *
 * @param {string} apiKey
 * @param {string} dialogId
 * @returns {Promise<object[]>}
 */
export async function listChatUsers(apiKey, dialogId) {
  if (testHooks?.listChatUsers) {
    return testHooks.listChatUsers(apiKey, dialogId);
  }
  const id = String(dialogId || '').trim();
  if (!id) return [];
  const body = await vibeFetch(apiKey, `/chats/${encodeURIComponent(id)}/users`);
  if (Array.isArray(body?.data)) return body.data;
  if (Array.isArray(body?.data?.users)) return body.data.users;
  return [];
}

/**
 * Portal employee by id. Connector OL clients are not in this directory (404).
 *
 * @param {string} apiKey
 * @param {number|string} userId
 * @returns {Promise<object|null>}
 */
export async function getPortalUser(apiKey, userId) {
  if (testHooks?.getPortalUser) {
    return testHooks.getPortalUser(apiKey, userId);
  }
  const id = Number(userId);
  if (!Number.isFinite(id) || id <= 0) return null;
  try {
    const body = await vibeFetch(apiKey, `/users/${id}`);
    return body?.data && typeof body.data === 'object' ? body.data : null;
  } catch (err) {
    if (err?.status === 404 || err?.code === 'ENTITY_NOT_FOUND') return null;
    throw err;
  }
}

/**
 * Deal created by Bitrix for this open-line chat.
 *
 * @param {string} apiKey
 * @param {number|string} chatId
 * @returns {Promise<string|null>}
 */
export async function findOpenlineDealId(apiKey, chatId) {
  if (testHooks?.findOpenlineDealId) {
    return testHooks.findOpenlineDealId(apiKey, chatId);
  }
  const id = Number(chatId);
  if (!Number.isFinite(id) || id <= 0) return null;
  const dialog = await vibeFetch(apiKey, '/openlines/dialogs/lookup', {
    method: 'POST',
    body: JSON.stringify({ chatId: id }),
  });
  const lineId = Number(dialog?.data?.lineId);
  const limit = 100;
  let offset = 0;
  for (let page = 0; page < 50; page += 1) {
    const searchBody = { limit, offset };
    if (Number.isFinite(lineId) && lineId > 0) searchBody.configId = lineId;
    const search = await vibeFetch(apiKey, '/openlines/sessions/search', {
      method: 'POST',
      body: JSON.stringify(searchBody),
    });
    const sessions = Array.isArray(search?.data?.sessions) ? search.data.sessions : [];
    const hit = sessions.find((row) => Number(row?.chatId) === id);
    if (hit) {
      if (String(hit.crmEntityType || '').toLowerCase() !== 'deal') return null;
      const dealId = String(hit.crmEntityId || '').trim();
      return dealId || null;
    }
    if (!search?.data?.hasNextPage || sessions.length === 0) return null;
    offset += limit;
  }
  return null;
}

/**
 * Latest open-line sessions for the given chat ids.
 *
 * @param {string} apiKey
 * @param {Array<string|number>} chatIds
 * @returns {Promise<Map<string, object>>}
 */
export async function findOpenlineSessionsByChatIds(apiKey, chatIds) {
  if (testHooks?.findOpenlineSessionsByChatIds) {
    return testHooks.findOpenlineSessionsByChatIds(apiKey, chatIds);
  }
  const wanted = new Set(
    (Array.isArray(chatIds) ? chatIds : [])
      .map((id) => String(id || '').trim())
      .filter(Boolean),
  );
  /** @type {Map<string, object>} */
  const found = new Map();
  if (!wanted.size) return found;
  const limit = 100;
  let offset = 0;
  for (let page = 0; page < 20 && found.size < wanted.size; page += 1) {
    const search = await vibeFetch(apiKey, '/openlines/sessions/search', {
      method: 'POST',
      body: JSON.stringify({ limit, offset }),
    });
    const sessions = Array.isArray(search?.data?.sessions) ? search.data.sessions : [];
    for (const row of sessions) {
      const chatId = String(row?.chatId || '').trim();
      if (!chatId || !wanted.has(chatId) || found.has(chatId)) continue;
      found.set(chatId, row);
    }
    if (!search?.data?.hasNextPage || sessions.length === 0) break;
    offset += limit;
  }
  return found;
}

/**
 * @param {string} apiKey
 * @param {number|string} botId
 * @param {string} dialogId
 * @param {object} fields
 */
export async function sendMessage(apiKey, botId, dialogId, fields) {
  if (testHooks?.sendMessage) {
    return testHooks.sendMessage(apiKey, botId, dialogId, fields);
  }
  return vibeFetch(apiKey, `/bots/${botId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ dialogId, fields }),
  });
}

/**
 * @param {string} apiKey
 * @param {number|string} botId
 * @param {number|string} chatId
 */
export async function handoffToOperator(apiKey, botId, chatId) {
  if (testHooks?.handoffToOperator) {
    return testHooks.handoffToOperator(apiKey, botId, chatId);
  }
  return vibeFetch(apiKey, `/bots/${botId}/openlines/session/operator`, {
    method: 'POST',
    body: JSON.stringify({ chatId }),
  });
}

/**
 * Transfer the open-line session from the bot to a portal employee.
 *
 * @param {string} apiKey
 * @param {number|string} botId
 * @param {number|string} chatId
 * @param {number|string} userId
 */
export async function transferSessionToUser(apiKey, botId, chatId, userId) {
  if (testHooks?.transferSessionToUser) {
    return testHooks.transferSessionToUser(apiKey, botId, chatId, userId);
  }
  return vibeFetch(apiKey, `/bots/${botId}/openlines/session/transfer`, {
    method: 'POST',
    body: JSON.stringify({ chatId, userId, leave: true }),
  });
}

/**
 * @param {string} apiKey
 * @param {object} payload
 */
export async function chatCompletions(apiKey, payload) {
  const timeoutMs = Math.max(60_000, Number(process.env.AI_HTTP_TIMEOUT_MS || 540_000));
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      'X-Api-Key': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const raw = await res.text();
  let body = {};
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch {
    body = {};
  }
  if (!res.ok || body.error) {
    const msg = String(body?.error?.message || '').trim();
    const safe =
      msg && !/^\s*</.test(msg) && !/gateway timeout|nginx/i.test(msg)
        ? msg
        : `AI HTTP ${res.status}`;
    const err = new Error(safe);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}
