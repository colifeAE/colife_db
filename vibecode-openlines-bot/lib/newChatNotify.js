import { query, getPool } from './db.js';

const NOTIFY_USER_ID = 106926;

/**
 * @param {string} webhook
 * @returns {boolean}
 */
export function isNotifyUserWebhook(webhook) {
  return /^https:\/\/[a-z0-9.-]+\.bitrix24\.[a-z.]+\/rest\/106926\//i.test(String(webhook || ''));
}

/**
 * Live Bitrix open-line chats only: sandbox and synthetic test ids stay out.
 *
 * @param {{ dialogId?: string|null, chatId?: string|number|null, sandbox?: boolean }} payload
 * @returns {boolean}
 */
export function isLiveOlChat(payload) {
  if (payload?.sandbox) return false;
  const dialogId = String(payload?.dialogId || '');
  const chatId = String(payload?.chatId || '');
  if (!dialogId || dialogId.startsWith('sandbox:')) return false;
  if (!chatId || chatId.startsWith('sandbox-')) return false;
  return true;
}

/**
 * @param {string} domain
 * @param {string} dialogId
 * @returns {string}
 */
export function openLineHistoryUrl(domain, dialogId) {
  const host = String(domain || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return `https://${host}/online/?IM_DIALOG=${encodeURIComponent(String(dialogId || ''))}`;
}

/**
 * @param {string} domain
 * @param {string} dealId
 * @returns {string}
 */
export function dealDetailsUrl(domain, dealId) {
  const host = String(domain || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return `https://${host}/crm/deal/details/${encodeURIComponent(String(dealId || ''))}/`;
}

/**
 * @param {string} label
 * @param {string} url
 * @returns {string}
 */
function bitrixUrl(label, url) {
  return `[URL=${url}]${label}[/URL]`;
}

/**
 * @param {{ historyUrl: string, dealId?: string|null, dealUrl?: string|null, botName?: string|null }} payload
 * @returns {string}
 */
export function buildNewChatNotifyMessage(payload) {
  const lines = [
    'Открыт новый чат OL Bot',
    `История: ${bitrixUrl('открыть чат', payload.historyUrl)}`,
  ];
  const dealId = String(payload.dealId || '').trim();
  const dealUrl = String(payload.dealUrl || '').trim();
  if (dealId && dealUrl) {
    lines.push(`Сделка: ${bitrixUrl(dealId, dealUrl)}`);
  }
  const botName = String(payload.botName || '').trim();
  if (botName) lines.push(`Бот: ${botName}`);
  return lines.join('\n');
}

/**
 * @param {number|null|undefined} portalId
 * @returns {Promise<string>}
 */
async function portalDomain(portalId) {
  const id = Number(portalId);
  if (!getPool() || !Number.isFinite(id) || id <= 0) {
    throw new Error('portal domain unavailable');
  }
  const rows = await query(
    'SELECT domain FROM portals WHERE id = :id LIMIT 1',
    { id },
  );
  const domain = String(rows?.[0]?.domain || '').trim();
  if (!domain) throw new Error(`portal domain missing for portal_id=${id}`);
  return domain;
}

/**
 * @param {number|null|undefined} botDbId
 * @returns {Promise<string>}
 */
async function botName(botDbId) {
  const id = Number(botDbId);
  if (!getPool() || !Number.isFinite(id) || id <= 0) return '';
  const rows = await query(
    'SELECT name FROM ol_bot_bots WHERE id = :id LIMIT 1',
    { id },
  );
  return String(rows?.[0]?.name || '').trim();
}

/**
 * @param {string|number|null|undefined} chatId
 * @param {string} dialogId
 * @returns {Promise<boolean>}
 */
async function liveChatAlreadyRecorded(chatId, dialogId) {
  if (!getPool()) return false;
  const chatKey = chatId != null && chatId !== '' ? String(chatId) : '';
  const dialogKey = String(dialogId || '');
  const chats = await query(
    `SELECT id FROM ol_bot_chats
     WHERE is_sandbox = 0 AND (chat_id = :chat_id OR dialog_id = :dialog_id)
     LIMIT 1`,
    { chat_id: chatKey, dialog_id: dialogKey },
  );
  if (Array.isArray(chats) && chats.length) return true;
  const messages = await query(
    `SELECT id FROM ol_bot_messages
     WHERE chat_id = :chat_id OR dialog_id = :dialog_id
     LIMIT 1`,
    { chat_id: chatKey, dialog_id: dialogKey },
  );
  return Array.isArray(messages) && messages.length > 0;
}

/**
 * @param {string} webhook
 * @param {string} method
 * @param {Record<string, string>} payload
 * @returns {Promise<Record<string, unknown>>}
 */
async function callWebhook(webhook, method, payload) {
  const url = `${String(webhook).replace(/\/+$/, '')}/${method}`;
  const body = new URLSearchParams(payload);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(15000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json?.error) {
    const err = new Error(json?.error_description || json?.error || `HTTP ${res.status}`);
    err.code = json?.error;
    throw err;
  }
  return json;
}

/**
 * @param {import('./state.js').DialogState} state
 * @param {{ dialogId: string, chatId?: string|number|null, portalId?: number|null, botDbId?: number|null }} ctx
 * @returns {Promise<boolean>}
 */
export async function notifyNewLiveChatIfNeeded(state, ctx) {
  if (!isLiveOlChat({
    dialogId: ctx.dialogId,
    chatId: ctx.chatId,
    sandbox: Boolean(state?.extras?.sandbox),
  })) {
    return false;
  }
  if (state.extras?.chatOpenNotified) return false;
  if (await liveChatAlreadyRecorded(ctx.chatId, ctx.dialogId)) {
    state.extras.chatOpenNotified = true;
    return false;
  }

  const webhook = String(process.env.OL_BOT_NEW_CHAT_NOTIFY_WEBHOOK || '').trim();
  const dialogNotifyId = String(process.env.OL_BOT_NEW_CHAT_NOTIFY_DIALOG_ID || '').trim();
  if (!webhook || !dialogNotifyId) {
    return false;
  }
  if (!isNotifyUserWebhook(webhook)) {
    throw new Error(`new chat notify webhook must belong to user ${NOTIFY_USER_ID}`);
  }

  const domain = await portalDomain(ctx.portalId);
  const dealId = String(state.dealId || '').trim();
  const message = buildNewChatNotifyMessage({
    historyUrl: openLineHistoryUrl(domain, ctx.dialogId),
    dealId: dealId || null,
    dealUrl: dealId ? dealDetailsUrl(domain, dealId) : null,
    botName: await botName(ctx.botDbId),
  });
  await callWebhook(webhook, 'im.message.add', {
    DIALOG_ID: dialogNotifyId,
    MESSAGE: message,
  });
  state.extras.chatOpenNotified = true;
  return true;
}
