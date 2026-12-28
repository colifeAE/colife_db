const HANDOFF_RE =
  /(^|[^\p{L}\p{N}_])(оператор|менеджер|человек|живой|сотрудник|operator|human|agent|manager|specialist)(?=[^\p{L}\p{N}_]|$)/iu;
const HANDOFF_CMD_RE = /^\s*\/+operator\s*$/i;
const HANDOFF_INTENT_RE =
  /(позов|нужен|хочу|want|call|need|speak|talk|connect|свяж|перевед|please|пожалуйста|направи)/i;
const HANDOFF_PUSH_RE =
  /скоро\s+направи|направите\s*\??\s*$|переведите\s+(на|к)|connect me|transfer me|send me to (a )?(human|manager|specialist|agent)|when will you (connect|transfer|send)/i;

const ROBOT_TEMPLATE_RE =
  /отправлено роботом|sent by a robot|we have received your apartment request|заявк[аи].*актуальн|подтвердите актуальность|please confirm us if we should keep your request|Colife\s+[\w-]+(?:\s+[\w-]+)?\s+manager[\s\S]{0,200}(unit|request|заявк)/i;

/**
 * Strip robot-template wrapper so «manager»+«please» in the template is not a handoff ask.
 *
 * @param {string} text
 * @returns {string}
 */
function freeTextForOperatorAsk(text) {
  const raw = String(text || '');
  if (!ROBOT_TEMPLATE_RE.test(raw)) return raw.trim();
  return raw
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
 * Client asks for a human. Robot-template boilerplate is ignored.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function wantsOperator(text) {
  const t = freeTextForOperatorAsk(text);
  if (!t) return false;
  if (HANDOFF_CMD_RE.test(t)) return true;
  if (HANDOFF_PUSH_RE.test(t)) return true;
  if (/^\s*(?:operator|manager|human|agent|специалист|оператор|менеджер)\s*\??\s*$/i.test(t)) return true;
  return HANDOFF_RE.test(t) && HANDOFF_INTENT_RE.test(t);
}

/**
 * Client confirmed viewing/booking for the unit in focus (handoff allowed).
 *
 * @param {string} text
 * @returns {boolean}
 */
export function wantsBookingHandoff(text) {
  const t = freeTextForOperatorAsk(text);
  if (!t) return false;
  return (
    /(?:^|[^\p{L}\p{N}])(?:хочу\s+)?(?:забронировать|записаться\s+на\s+просмотр|просмотр)(?=[^\p{L}\p{N}]|$)/iu.test(t)
    || /\b((?:can|could|may)\s+i\s+book(?:\s+(this|it|the\s+(unit|room|apartment|one)))?|book\s+(this|it|the\s+(unit|room|apartment|one))|i('?d| would) like to (book|view)|schedule\s+(a\s+)?(?:viewing|visit)|(?:can|could|may)\s+we\s+visit|ready to (book|view)|proceed with (the )?book)\b/i.test(t)
    || /(?:^|[^\p{L}\p{N}])(?:да[,!]?\s+)?(?:бронь|бронируем|берём|берем)(?=[^\p{L}\p{N}]|$)/iu.test(t)
  );
}

/**
 * Client rejected the last offered apartment(s) and wants other options.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeOfferReject(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (wantsOperator(t)) return false;
  if (/^(нет|не+т|no|nope|nah)([.!?,]|$)(\s|$)/i.test(t)) return true;
  if (
    /не\s+подход|не\s+нрав|не\s+интерес|другой\s+вариант|ещё\s+вариант|еще\s+вариант|следующие?\s+вариант|next\s+option|another\s+(one|option|apartment|unit)|other\s+option|not\s+(for\s+me|suitable|interested)|too\s+(expensive|small|far|big)/i.test(t)
  ) {
    return true;
  }
  if (/^(не\s+хочу|не\s+буду|отказ)([.!?,]|$)/i.test(t)) return true;
  return false;
}

/**
 * Reject message already names what does not fit (price / area / type / …).
 *
 * @param {string} text
 * @returns {boolean}
 */
export function hasOfferRejectReason(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (
    /цена|бюджет|дорог|дешев|район|локац|располож|площад|метраж|этаж|вид|шум|тип|студи|спальн|комнат|single|ensuite|price|budget|expensive|cheap|area|district|location|far|near|size|small|big|floor|view|noise|type|studio|bedroom|layout|другой\s+район|another\s+area/i.test(t)
  ) {
    return true;
  }
  if (
    /покажи\s+друг|show\s+(me\s+)?(other|more|next)|любой\s+друг|всё\s+равно|все\s+равно|doesn'?t\s+matter|whatever\s+else/i.test(t)
  ) {
    return true;
  }
  if (looksLikeOfferReject(t) && t.length >= 18) return true;
  return false;
}

const CONNECTOR_NON_CLIENT_RE =
  /^={2,}\s*(?:Исходящее сообщение|SYSTEM WZ\b)/iu;

/**
 * Wazzup posts operator/device echoes and connector system notices as inbound text.
 * Author id is the OL client, so the bot cannot tell them apart by author.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isConnectorNonClientMessage(text) {
  return CONNECTOR_NON_CLIENT_RE.test(String(text || '').trim());
}

/**
 * @param {string} value
 * @returns {string}
 */
function normalizeIgnoreMessage(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\.+$/, '')
    .toLowerCase();
}

/**
 * Parse skill:ignore_messages: one inbound connector stub per line.
 *
 * @param {string} body
 * @returns {string[]}
 */
export function parseIgnoreMessages(body) {
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  for (const line of String(body || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const key = normalizeIgnoreMessage(trimmed);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/**
 * @param {string} text
 * @param {string[]} phrases
 * @returns {boolean}
 */
export function isIgnoreMessage(text, phrases) {
  const key = normalizeIgnoreMessage(text);
  if (!key) return false;
  return (phrases || []).some((phrase) => ignorePhraseMatches(key, normalizeIgnoreMessage(phrase)));
}

/**
 * Exact stub match, or a * wildcard for connector lines with a changing phone.
 *
 * @param {string} textKey
 * @param {string} phraseKey
 * @returns {boolean}
 */
function ignorePhraseMatches(textKey, phraseKey) {
  if (!phraseKey) return false;
  if (!phraseKey.includes('*')) return textKey === phraseKey;
  const pattern = phraseKey
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.+');
  return new RegExp(`^${pattern}$`).test(textKey);
}

/**
 * Drop handbook ignore-message lines from a client packet.
 *
 * @param {string} text
 * @param {string[]} phrases
 * @returns {string}
 */
export function stripIgnoreMessages(text, phrases) {
  return String(text || '')
    .split(/\n/)
    .map((line) => line.trim())
    .filter((line) => line && !isIgnoreMessage(line, phrases))
    .join('\n')
    .trim();
}

/**
 * Bitrix webhook booleans may arrive as 1/0 or "1"/"0".
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function flagTrue(value) {
  return value === true || value === 1 || value === '1' || value === 'Y' || value === 'true';
}

/**
 * Event user has enough identity fields to tell a connector client from a portal employee.
 *
 * @param {object|null|undefined} user
 * @returns {boolean}
 */
export function userHasAuthorFlags(user) {
  if (!user || typeof user !== 'object') return false;
  return user.connector != null
    || user.intranetUser != null
    || user.bot != null
    || user.type != null
    || user.externalAuthId != null
    || user.userType != null;
}

/**
 * Author object can classify staff vs connector client without a second lookup.
 *
 * @param {object|null|undefined} user
 * @returns {boolean}
 */
export function authorFlagsConclusive(user) {
  if (!user || typeof user !== 'object') return false;
  return user.connector != null
    || user.intranetUser != null
    || user.externalAuthId != null
    || flagTrue(user.bot);
}

/**
 * True when the open-line session operator is no longer this bot.
 *
 * @param {{ operatorId?: number|string|null }|null|undefined} session
 * @param {number|string|null|undefined} botId
 * @returns {boolean}
 */
export function staffPickedOpenlineSession(session, botId) {
  const operatorId = Number(session?.operatorId);
  const bot = Number(botId);
  if (!Number.isFinite(operatorId) || operatorId <= 0) return false;
  if (!Number.isFinite(bot) || bot <= 0) return false;
  return operatorId !== bot;
}

/**
 * Portal employee in an open-line chat (not the OL client and not a bot).
 *
 * @param {object|null|undefined} user
 * @returns {boolean}
 */
export function isStaffOlUser(user) {
  if (!user || typeof user !== 'object') return false;
  if (flagTrue(user.bot)) return false;
  if (flagTrue(user.connector)) return false;
  if (String(user.externalAuthId || '').toLowerCase() === 'imconnector') return false;
  if (String(user.type || '').toLowerCase() === 'bot') return false;
  if (flagTrue(user.intranetUser)) return true;
  if (String(user.userType || '').toLowerCase() === 'employee') return true;
  const type = String(user.type || '').toLowerCase();
  if (type === 'employee') return true;
  return type === 'user' && !flagTrue(user.extranet);
}

/**
 * Open-line client from a messenger connector, not a portal employee.
 *
 * @param {object|null|undefined} user
 * @returns {boolean}
 */
export function isConnectorOlUser(user) {
  if (!user || typeof user !== 'object') return false;
  if (flagTrue(user.bot)) return false;
  if (flagTrue(user.connector)) return true;
  return String(user.externalAuthId || '').toLowerCase() === 'imconnector';
}

/**
 * File or video ids from an event message.
 *
 * @param {object|null|undefined} message
 * @returns {string[]}
 */
export function messageFileIds(message) {
  const params = message?.params;
  if (!params || Array.isArray(params) || typeof params !== 'object') return [];
  const raw = [...(Array.isArray(params.FILE_ID) ? params.FILE_ID : [params.FILE_ID]),
    ...(Array.isArray(params.fileId) ? params.fileId : [params.fileId])];
  return [...new Set(raw.map((id) => String(id ?? '').trim()).filter(Boolean))];
}

/**
 * Event message contains a file or video attachment.
 *
 * @param {object|null|undefined} message
 * @returns {boolean}
 */
export function messageHasFileOrVideo(message) {
  return messageFileIds(message).length > 0;
}

/**
 * @param {object|null|undefined} event
 * @returns {boolean}
 */
export function eventHasFileOrVideo(event) {
  return messageHasFileOrVideo(event?.data?.message);
}

/**
 * @param {Array<{ event?: object }>|null|undefined} parts
 * @returns {boolean}
 */
export function debouncePartsHaveFileOrVideo(parts) {
  return (Array.isArray(parts) ? parts : []).some((part) => eventHasFileOrVideo(part?.event));
}

/**
 * Incoming bot message with a real author id, excluding the bot itself.
 *
 * @param {object} event
 * @returns {boolean}
 */
export function shouldInspectMessageAuthor(event) {
  if (!event || event.type !== 'ONIMBOTV2MESSAGEADD') return false;
  const data = event.data || {};
  const message = data.message || {};
  const botId = data.bot?.id;
  if (botId != null && Number(message.authorId) === Number(botId)) return false;
  const authorId = Number(message.authorId ?? data.user?.id);
  return Number.isFinite(authorId) && authorId > 0;
}

/**
 * @param {object} event
 * @returns {boolean}
 */
export function shouldHandleMessageEvent(event) {
  if (!event || event.type !== 'ONIMBOTV2MESSAGEADD') return false;
  const data = event.data || {};
  const message = data.message || {};
  const botId = data.bot?.id;
  if (message.isSystem) return false;
  if (botId != null && Number(message.authorId) === Number(botId)) return false;
  if (isConnectorNonClientMessage(message.text)) return false;
  return true;
}

/**
 * @param {string} content
 * @returns {{ answer: string, handoff: boolean, scenario: string|null }}
 */
export function parseModelReply(content) {
  const raw = String(content || '').trim();
  if (!raw) return { answer: '', handoff: true, scenario: null };
  try {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      const parsed = JSON.parse(raw.slice(start, end + 1));
      const answer = String(parsed.answer || parsed.message || '').trim();
      const handoff = Boolean(parsed.handoff ?? parsed.escalate ?? parsed.needOperator);
      const scenario = parsed.scenario != null ? String(parsed.scenario) : null;
      if (answer || handoff || scenario) return { answer, handoff, scenario };
    }
  } catch {
    // plain text
  }
  if (/^HANDOFF\b/i.test(raw) || raw === 'HANDOFF') {
    return { answer: '', handoff: true, scenario: null };
  }
  return { answer: raw, handoff: false, scenario: null };
}

/**
 * @param {string} text
 * @returns {'en'|'ru'|'yue'|null} null when text has no language letters (digits/punctuation only)
 */
export function detectLang(text) {
  const t = String(text || '');
  if (/[\u3400-\u9FFF\uF900-\uFAFF]/.test(t)) return 'yue';
  if (/[а-яё]/i.test(t)) return 'ru';
  if (/[a-z]/i.test(t)) return 'en';
  return null;
}

/**
 * Date / month / number-only client text must not switch reply language.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isLanguageNeutralUtterance(text) {
  let t = String(text || '').trim().toLowerCase();
  if (!t) return true;
  t = t.replace(
    /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/gi,
    ' ',
  );
  t = t.replace(
    /(?:январ[ьяе]?|феврал[ьяе]?|март(?:а|е)?|апрел[ьяе]?|ма[йяе]|июн[ьяе]?|июл[ьяе]?|август(?:а|е)?|сентябр[ьяе]?|октябр[ьяе]?|ноябр[ьяе]?|декабр[ьяе]?)/gi,
    ' ',
  );
  t = t.replace(
    /\b(?:early|mid|middle|late|beginning|end|of|the|in|on|from|by|next|this)\b/gi,
    ' ',
  );
  t = t.replace(/(?:начало|середина|конец|середин[аеу]|начал[аеу]|конц[аеу])/gi, ' ');
  t = t.replace(/(?:^|\s)(?:в|во|с|со|до|по|на|к)(?=\s|$)/gi, ' ');
  t = t.replace(/[0-9０-９]+(?:st|nd|rd|th)?/gi, ' ');
  t = t.replace(/[./,\-–—:年月日号號]/g, ' ');
  t = t.replace(/[一二三四五六七八九十〇零]+/g, ' ');
  t = t.replace(/[^\p{L}]+/gu, ' ').trim();
  return t === '';
}

/**
 * Infer sticky reply language from prior user transcript lines.
 *
 * @param {string[]|null|undefined} transcript
 * @returns {'en'|'ru'|'yue'|null}
 */
export function detectLangFromTranscript(transcript) {
  if (!Array.isArray(transcript)) return null;
  for (let i = transcript.length - 1; i >= 0; i -= 1) {
    const line = String(transcript[i] || '');
    if (!line.startsWith('User: ')) continue;
    const body = line.slice(6);
    if (isLanguageNeutralUtterance(body)) continue;
    const hit = detectLang(body);
    if (hit) return hit;
  }
  return null;
}

const CATALOG_TYPE_RU = [
  [/ensuite\s*room/i, 'комната с санузлом'],
  [/single\s*room/i, 'личная комната'],
  [/master[-\s]?room/i, 'мастер-комната'],
  [/\bstudio\b/i, 'студия'],
  [/\b1\s*br\b|1[-\s]?bedroom|1\s*bedroom/i, '1-спальная'],
  [/\b2\s*br\b|2[-\s]?bedroom|2\s*bedroom/i, '2-спальная'],
  [/\b3\s*br\b|3[-\s]?bedroom|3\s*bedroom/i, '3-спальная'],
  [/private\s*apartment/i, 'отдельная квартира'],
];

/**
 * Localize catalog type label for client-facing replies (building names stay as-is).
 *
 * @param {string|null|undefined} type
 * @param {string|null|undefined} lang
 * @returns {string}
 */
export function localizeCatalogType(type, lang) {
  const raw = String(type || '').trim();
  if (!raw || lang !== 'ru') return raw;
  for (const [re, label] of CATALOG_TYPE_RU) {
    if (re.test(raw)) return label;
  }
  return raw;
}

/**
 * Replace English catalog type phrases inside a full client reply (RU). Skip URL path tokens.
 *
 * @param {string} text
 * @param {string|null|undefined} lang
 * @returns {string}
 */
export function localizeReplyTypeLabels(text, lang) {
  let out = String(text || '');
  if (lang !== 'ru' || !out) return out;
  for (const [re, label] of CATALOG_TYPE_RU) {
    out = out.replace(re, (match, ...args) => {
      const offset = args[args.length - 2];
      const before = offset > 0 ? out[offset - 1] : '';
      if (before === '/' || before === '-' || /[a-z0-9]/i.test(before)) return match;
      if (/studio/i.test(match) && match !== 'Studio' && match !== 'studio') return match;
      return label;
    });
  }
  return out;
}
