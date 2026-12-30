import { query, getPool } from './db.js';
import { getBotSettingJson } from './settings.js';
import { loadTemplate } from './templates.js';
import {
  resolveEndOfMonthMoveInDate,
  resolveMonthPartMoveInWindow,
  resolveNamedMonthMoveInWindow,
  resolveNamedWeekMoveInWindow,
  resolveSlashMoveInDate,
} from './moveInExtract.js';

/**
 * @typedef {object} MarketingScenario
 * @property {string} name
 * @property {string} body
 * @property {string[]} keywords
 * @property {string} activeFrom
 * @property {string} activeTo
 * @property {string|null} moveInStart
 * @property {string|null} moveInEnd
 */

/**
 * @param {number|null|undefined} botId
 * @returns {Promise<string[]>}
 */
export async function loadMarketingNames(botId = null) {
  const id = botId != null ? Number(botId) : 0;
  const fromSettings = await getBotSettingJson(id || null, 'marketing_keys', null);
  if (Array.isArray(fromSettings)) {
    return [...new Set(fromSettings.map(String).filter((name) => /^[a-z][a-z0-9_]*$/.test(name)))];
  }
  if (id > 0) {
    const db = getPool();
    if (!db) return [];
    const rows = await query(
      `SELECT template_key FROM ol_bot_template_versions
       WHERE bot_id = :bot_id AND kind = 'instruction' AND is_active = 1
         AND template_key LIKE 'marketing:%'`,
      { bot_id: id },
    );
    return [...new Set((rows || [])
      .map((row) => String(row.template_key || '').replace(/^marketing:/, ''))
      .filter((name) => /^[a-z][a-z0-9_]*$/.test(name)))];
  }
  return [];
}

/**
 * @param {string} body
 * @returns {{ keywords: string[], activeFrom: string, activeTo: string, moveInStart: string|null, moveInEnd: string|null }|null}
 */
export function parseMarketingScenario(body) {
  const text = String(body || '');
  const keywordsLine = text.match(/^Keywords:\s*(.+)$/im);
  const fromLine = text.match(/^Active from:\s*(\d{4}-\d{2}-\d{2})\s*$/im);
  const toLine = text.match(/^Active to:\s*(\d{4}-\d{2}-\d{2})\s*$/im);
  if (!keywordsLine || !fromLine || !toLine) return null;
  const keywords = keywordsLine[1].split(',').map((item) => item.trim()).filter(Boolean);
  if (!keywords.length) return null;
  const moveLine = text.match(/^Move-in:\s*(.+)$/im);
  let moveInStart = null;
  let moveInEnd = null;
  if (moveLine) {
    const raw = moveLine[1].trim();
    const range = raw.match(/^(today|\d{4}-\d{2}-\d{2})\.\.(today|\d{4}-\d{2}-\d{2})$/i);
    if (range) {
      moveInStart = range[1].toLowerCase();
      moveInEnd = range[2].toLowerCase();
    } else if (/^(today|\d{4}-\d{2}-\d{2})$/i.test(raw)) {
      moveInStart = raw.toLowerCase();
      moveInEnd = raw.toLowerCase();
    }
  }
  return {
    keywords,
    activeFrom: fromLine[1],
    activeTo: toLine[1],
    moveInStart,
    moveInEnd,
  };
}

/**
 * @param {Date} [now]
 * @returns {string}
 */
export function marketingTodayIso(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/**
 * @param {string} iso
 * @returns {string}
 */
function ddMmYyyyFromIso(iso) {
  const [year, month, day] = String(iso || '').split('-');
  return `${day}-${month}-${year}`;
}

/**
 * @param {string} token
 * @param {string} todayIso
 * @returns {string|null}
 */
function resolveMarketingMoveInToken(token, todayIso) {
  if (token === 'today') return todayIso;
  if (/^\d{4}-\d{2}-\d{2}$/.test(token)) return token;
  return null;
}

/**
 * @param {string} text
 * @param {string[]} keywords
 * @returns {boolean}
 */
export function marketingKeywordHit(text, keywords) {
  const raw = String(text || '');
  if (!raw.trim()) return false;
  return keywords.some((keyword) => {
    const key = String(keyword || '').trim();
    if (!key) return false;
    if (/^[a-z0-9][a-z0-9\s'-]*$/i.test(key)) {
      const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`\\b${escaped}\\b`, 'i').test(raw);
    }
    return raw.toLowerCase().includes(key.toLowerCase());
  });
}

/**
 * @param {string} text
 * @returns {boolean}
 */
export function clientNamedOwnMoveIn(text) {
  const raw = String(text || '');
  if (!raw.trim()) return false;
  const slash = resolveSlashMoveInDate(raw);
  if (slash?.date) return true;
  if (slash?.ambiguous) return false;
  if (resolveMonthPartMoveInWindow(raw)) return true;
  if (resolveNamedWeekMoveInWindow(raw)) return true;
  if (resolveEndOfMonthMoveInDate(raw)) return true;
  if (resolveNamedMonthMoveInWindow(raw)) return true;
  if (/\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i.test(raw)) {
    return true;
  }
  if (/\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?\b/i.test(raw)) {
    return true;
  }
  return false;
}

/**
 * @param {MarketingScenario} scenario
 * @param {string} todayIso
 * @returns {boolean}
 */
export function marketingScenarioActiveOn(scenario, todayIso) {
  return todayIso >= scenario.activeFrom && todayIso <= scenario.activeTo;
}

/**
 * @param {{ botId?: number|null }} opts
 * @returns {Promise<MarketingScenario[]>}
 */
export async function loadMarketingScenarios(opts = {}) {
  const names = await loadMarketingNames(opts.botId);
  const items = [];
  for (const name of names) {
    const body = await loadTemplate(`marketing:${name}`, 'instruction', opts);
    if (!String(body || '').trim()) {
      throw new Error(`marketing template empty name=${name} botId=${opts.botId ?? 'null'}`);
    }
    const parsed = parseMarketingScenario(body);
    if (!parsed) {
      throw new Error(`marketing template header invalid name=${name} botId=${opts.botId ?? 'null'}`);
    }
    items.push({ name, body, ...parsed });
  }
  return items;
}

/**
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @param {{ botId?: number|null }} opts
 * @param {Date} [now]
 * @returns {Promise<MarketingScenario|null>}
 */
export async function resolveActiveMarketingScenario(state, text, opts = {}, now = new Date()) {
  const todayIso = marketingTodayIso(now);
  const scenarios = await loadMarketingScenarios(opts);
  const saved = String(state?.extras?.marketingScenario || '');
  if (saved) {
    const hit = scenarios.find((item) => item.name === saved);
    if (hit && marketingScenarioActiveOn(hit, todayIso)) return hit;
    if (state?.extras) delete state.extras.marketingScenario;
  }
  const startedQualify = Boolean(
    state?.routingMoveInDate
    || state?.savedMoveInDate
    || Number(state?.budget) > 0
    || Number(state?.period) > 0
    || (Array.isArray(state?.types) && state.types.length),
  );
  const opening = !(state?.transcript || []).some((line) => String(line).startsWith('User: '));
  if (!opening && startedQualify) return null;
  for (const scenario of scenarios) {
    if (!marketingScenarioActiveOn(scenario, todayIso)) continue;
    if (!marketingKeywordHit(text, scenario.keywords)) continue;
    state.extras = state.extras || {};
    state.extras.marketingScenario = scenario.name;
    return scenario;
  }
  return null;
}

/**
 * @param {MarketingScenario|null} scenario
 * @param {string} text
 * @param {Date} [now]
 * @param {boolean} [reuseSaved]
 * @returns {{ moveInDate: string, moveInWindowEnd: string|null }|null}
 */
export function marketingMoveInWindow(scenario, text, now = new Date(), reuseSaved = false) {
  if (!scenario?.moveInStart || !scenario?.moveInEnd) return null;
  if (!reuseSaved && !marketingKeywordHit(text, scenario.keywords)) return null;
  if (clientNamedOwnMoveIn(text)) return null;
  const todayIso = marketingTodayIso(now);
  if (!marketingScenarioActiveOn(scenario, todayIso)) return null;
  const startIso = resolveMarketingMoveInToken(scenario.moveInStart, todayIso);
  const endIso = resolveMarketingMoveInToken(scenario.moveInEnd, todayIso);
  if (!startIso || !endIso) return null;
  if (endIso < startIso) return null;
  return {
    moveInDate: ddMmYyyyFromIso(startIso),
    moveInWindowEnd: endIso !== startIso ? ddMmYyyyFromIso(endIso) : null,
  };
}
