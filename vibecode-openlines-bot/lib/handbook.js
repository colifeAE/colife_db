import { isTestListing, loadApartments } from './catalog.js';
import { getBotSettingJson } from './settings.js';

/** @type {Map<string, object>} */
const crmCache = new Map();
/** @type {Map<string, { aliases: Record<string, string>, names: string[] }>} */
const areasCache = new Map();

/**
 * @param {Record<string, string|string[]>|undefined} raw
 * @returns {Record<string, string>}
 */
function normalizeAliases(raw) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [key, val] of Object.entries(raw || {})) {
    if (Array.isArray(val)) {
      const canonical = String(val[0] || key).trim();
      if (!canonical) continue;
      out[String(key).toLowerCase()] = canonical;
      for (const item of val) {
        const label = String(item || '').trim();
        if (label) out[label.toLowerCase()] = canonical;
      }
      continue;
    }
    const label = String(val || '').trim();
    if (label) out[String(key).toLowerCase()] = label;
  }
  return out;
}

/**
 * @param {object} raw
 * @returns {{ aliases: Record<string, string>, names: string[] }}
 */
function normalizeAreasBook(raw) {
  return {
    aliases: normalizeAliases(raw?.aliases),
    names: Array.isArray(raw?.names) ? raw.names.map(String) : [],
  };
}

/**
 * Warm CRM/areas handbooks for a bot from ol_bot_settings.
 *
 * @param {number|null|undefined} botId
 * @returns {Promise<void>}
 */
export async function warmBotHandbooks(botId = null) {
  const id = Number(botId) || 0;

  const crm = await getBotSettingJson(id || null, 'handbook_crm', null);
  if (!crm || typeof crm !== 'object') {
    throw new Error(`CRM handbook missing in settings for bot_id=${id}`);
  }
  crmCache.set(String(id), crm);

  const areasRaw = await getBotSettingJson(id || null, 'handbook_areas', null);
  if (!areasRaw || typeof areasRaw !== 'object') {
    throw new Error(`Areas handbook missing in settings for bot_id=${id}`);
  }
  areasCache.set(String(id), normalizeAreasBook(areasRaw));
}

/**
 * @param {number|null|undefined} botId
 * @returns {object}
 */
export function loadCrmHandbook(botId = null) {
  const id = Number(botId) || 0;
  const hit = crmCache.get(String(id)) || crmCache.get('0');
  if (!hit) {
    throw new Error(`CRM handbook not warmed for bot_id=${id}`);
  }
  return hit;
}

/**
 * @param {number|null|undefined} botId
 * @returns {{ aliases: Record<string, string>, names: string[] }}
 */
export function loadAreasHandbook(botId = null) {
  const id = Number(botId) || 0;
  const hit = areasCache.get(String(id)) || areasCache.get('0');
  if (!hit) {
    throw new Error(`Areas handbook not warmed for bot_id=${id}`);
  }
  return hit;
}

/**
 * @param {number|null|undefined} botId handbook scope
 * @param {number|null|undefined} [portalId] catalog scope
 * @returns {{ names: string[], aliases: Record<string, string> }}
 */
export function areaDirectory(botId = null, portalId = null) {
  const areasBook = loadAreasHandbook(botId);
  const aliases = { ...(areasBook.aliases || {}) };
  /** @type {Set<string>} */
  const names = new Set((areasBook.names || []).map(String));
  for (const item of loadApartments(portalId)) {
    if (isTestListing(item)) continue;
    const area = String(item.area || '').trim();
    if (area) names.add(area);
  }
  for (const key of Object.keys(aliases)) names.add(key);
  for (const val of Object.values(aliases)) names.add(val);
  return { names: [...names], aliases };
}

/**
 * @param {string} text
 * @param {number|null|undefined} [botId] handbook scope
 * @param {number|null|undefined} [portalId] catalog scope
 * @returns {string[]}
 */
export function matchAreasInText(text, botId = null, portalId = null) {
  const lower = String(text || '').toLowerCase();
  const { names, aliases } = areaDirectory(botId, portalId);
  /** @type {Array<{ needle: string, out: string }>} */
  const needles = [];
  for (const name of names) {
    const key = String(name).toLowerCase();
    needles.push({ needle: key, out: aliases[key] || name });
  }
  needles.sort((a, b) => b.needle.length - a.needle.length);

  /** @type {string[]} */
  const area = [];
  for (const { needle, out } of needles) {
    if (!needle) continue;
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, 'iu');
    if (!re.test(lower)) continue;
    if (!area.some((row) => row.toLowerCase() === String(out).toLowerCase())) {
      area.push(out);
    }
  }
  return area;
}

/**
 * @param {string} value
 * @returns {string}
 */
function compactAreaLabel(value) {
  return String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * @param {string} left
 * @param {string} right
 * @returns {number}
 */
function areaEditDistance(left, right) {
  const a = compactAreaLabel(left);
  const b = compactAreaLabel(right);
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  /** @type {number[]} */
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    /** @type {number[]} */
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      next[j] = Math.min(next[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    prev = next;
  }
  return prev[b.length];
}

/**
 * @param {string} label
 * @returns {number}
 */
function areaTypoLimit(label) {
  const size = compactAreaLabel(label).length;
  if (size <= 4) return 0;
  if (size <= 8) return 1;
  return 2;
}

/**
 * @param {number|null|undefined} botId
 * @param {number|null|undefined} [portalId]
 * @returns {Array<{ label: string, canonical: string }>}
 */
function areaLabelIndex(botId = null, portalId = null) {
  const { names, aliases } = areaDirectory(botId, portalId);
  /** @type {Map<string, string>} */
  const index = new Map();
  for (const name of names) {
    const label = String(name || '').trim();
    if (!label) continue;
    const canonical = String(aliases[label.toLowerCase()] || label).trim();
    if (canonical) index.set(label.toLowerCase(), canonical);
  }
  for (const [alias, canonical] of Object.entries(aliases)) {
    const label = String(alias || '').trim();
    const name = String(canonical || '').trim();
    if (label && name) index.set(label.toLowerCase(), name);
  }
  return [...index.entries()].map(([label, canonical]) => ({ label, canonical }));
}

/**
 * Map a model or client district label to the handbook name, including a close typo.
 *
 * @param {string|null|undefined} label
 * @param {number|null|undefined} [botId]
 * @param {number|null|undefined} [portalId]
 * @returns {string|null}
 */
export function resolveHandbookArea(label, botId = null, portalId = null) {
  const raw = String(label || '').trim();
  if (!raw) return null;
  const index = areaLabelIndex(botId, portalId);
  const exact = index.find((row) => row.label === raw.toLowerCase());
  if (exact) return exact.canonical;
  const limit = areaTypoLimit(raw);
  if (limit <= 0) return null;
  /** @type {Map<string, number>} */
  const best = new Map();
  for (const row of index) {
    const rowLimit = Math.min(limit, areaTypoLimit(row.label));
    if (rowLimit <= 0) continue;
    const distance = areaEditDistance(raw, row.label);
    if (distance <= 0 || distance > rowLimit) continue;
    const prev = best.get(row.canonical);
    if (prev == null || distance < prev) best.set(row.canonical, distance);
  }
  if (!best.size) return null;
  const ranked = [...best.entries()].sort((a, b) => a[1] - b[1]);
  if (ranked.length > 1 && ranked[0][1] === ranked[1][1]) return null;
  return ranked[0][0];
}

/**
 * True when the client text names this handbook district, including a close typo.
 *
 * @param {string} text
 * @param {string} canonical
 * @param {number|null|undefined} [botId]
 * @param {number|null|undefined} [portalId]
 * @returns {boolean}
 */
export function areaMentionSupported(text, canonical, botId = null, portalId = null) {
  const name = String(canonical || '').trim();
  if (!name) return false;
  if (matchAreasInText(text, botId, portalId).some((row) => row.toLowerCase() === name.toLowerCase())) {
    return true;
  }
  const labels = areaLabelIndex(botId, portalId)
    .filter((row) => row.canonical.toLowerCase() === name.toLowerCase())
    .map((row) => row.label);
  const words = String(text || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  for (const label of labels) {
    const width = Math.max(1, String(label).trim().split(/\s+/).length);
    const limit = areaTypoLimit(label);
    if (limit <= 0) continue;
    for (let size = Math.max(1, width - 1); size <= width + 1; size += 1) {
      for (let i = 0; i + size <= words.length; i += 1) {
        const window = words.slice(i, i + size).join(' ');
        const distance = areaEditDistance(window, label);
        const windowLimit = areaTypoLimit(window);
        if (distance > 0 && windowLimit > 0 && distance <= Math.min(limit, windowLimit)) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Seed handbook caches (tests / explicit warm without DB).
 *
 * @param {number|null|undefined} botId
 * @param {{ crm?: object, areas?: object }} books
 */
export function seedHandbooks(botId, books = {}) {
  const id = String(Number(botId) || 0);
  if (books.crm && typeof books.crm === 'object') {
    crmCache.set(id, books.crm);
  }
  if (books.areas && typeof books.areas === 'object') {
    areasCache.set(id, normalizeAreasBook(books.areas));
  }
}

/**
 * Clear in-memory handbook caches.
 */
export function clearHandbookCache() {
  crmCache.clear();
  areasCache.clear();
}
