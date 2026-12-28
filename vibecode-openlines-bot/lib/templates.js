import { query, getPool } from './db.js';
import { computePostponedFromDate, loadScenarioNames } from './scenarios.js';
import { getBotSettingJson } from './settings.js';
import { hasToolHandler } from './tools.js';

/**
 * @typedef {object} TemplateLoadOpts
 * @property {number|null|undefined} botId
 * @property {string} [postponedFromDate]
 */

const BUILTIN_SKILLS = new Set([
  'robot_message',
  'operator_summary',
  'client_notices',
  'ignore_messages',
  'runtime_gates',
]);

/**
 * @param {string} key
 * @param {string} kind
 * @param {TemplateLoadOpts} [opts]
 * @returns {Promise<string>}
 */
export async function loadTemplate(key, kind = 'instruction', opts = {}) {
  const botId = opts.botId != null ? Number(opts.botId) : null;
  const db = getPool();
  if (!db || !botId) {
    return '';
  }
  try {
    const rows = await query(
      `SELECT body FROM ol_bot_template_versions
       WHERE bot_id = :bot_id AND template_key = :key AND kind = :kind AND is_active = 1
       ORDER BY id DESC LIMIT 1`,
      { bot_id: botId, key, kind },
    );
    if (rows?.[0]?.body) return String(rows[0].body);
    return '';
  } catch (err) {
    console.error('loadTemplate DB failed', { botId, key, kind, error: err?.message || err });
    throw err;
  }
}

/**
 * Catalog keys from ol_bot_settings for a bot.
 *
 * @param {number|null|undefined} botId
 * @param {string} settingKey
 * @returns {Promise<string[]>}
 */
async function loadCatalogKeys(botId, settingKey) {
  const id = botId != null ? Number(botId) : 0;
  const fromSettings = await getBotSettingJson(id || null, settingKey, null);
  if (Array.isArray(fromSettings) && fromSettings.length) {
    return [...new Set(fromSettings.map(String).filter((name) => /^[a-z][a-z0-9_]*$/.test(name)))];
  }
  if (id > 0) {
    throw new Error(`${settingKey} missing for bot_id=${id}`);
  }
  return [];
}

/**
 * Allowed skill keys for a bot from ol_bot_settings.skill_keys.
 *
 * @param {number|null|undefined} botId
 * @returns {Promise<string[]>}
 */
export async function loadSkillNames(botId = null) {
  return loadCatalogKeys(botId, 'skill_keys');
}

/**
 * Allowed tool keys for a bot from ol_bot_settings.tool_keys.
 *
 * @param {number|null|undefined} botId
 * @returns {Promise<string[]>}
 */
export async function loadCatalogToolNames(botId = null) {
  return loadCatalogKeys(botId, 'tool_keys');
}

/**
 * Require that a built-in skill is enabled in admin skill_keys.
 *
 * @param {number|null|undefined} botId
 * @param {string} name
 * @returns {Promise<void>}
 */
export async function requireSkillName(botId, name) {
  const skills = await loadSkillNames(botId);
  if (!skills.includes(name)) {
    throw new Error(`skill_keys missing ${name} bot_id=${botId ?? 'null'}`);
  }
}

/**
 * Extra admin skills that should be appended to the LLM instruction.
 *
 * @param {TemplateLoadOpts} [opts]
 * @param {{ robotTurn?: boolean }} [flags]
 * @returns {Promise<string[]>}
 */
export async function loadTurnSkillInstructions(opts = {}, flags = {}) {
  const skills = await loadSkillNames(opts.botId);
  const parts = [];
  if (flags.robotTurn) {
    await requireSkillName(opts.botId, 'robot_message');
    const robot = await loadTemplate('skill:robot_message', 'instruction', opts);
    if (!String(robot || '').trim()) {
      throw new Error(`robot_message template empty botId=${opts.botId ?? 'null'}`);
    }
    parts.push(`# Active skill: robot_message\n${robot}`);
  }
  for (const name of skills) {
    if (BUILTIN_SKILLS.has(name)) continue;
    const body = await loadTemplate(`skill:${name}`, 'instruction', opts);
    if (!String(body || '').trim()) {
      throw new Error(`skill template empty name=${name} botId=${opts.botId ?? 'null'}`);
    }
    parts.push(`# Skill: ${name}\n${body}`);
  }
  return parts;
}

/**
 * Resolve tool names for a Wikibot-like scope.
 *
 * @param {string|null|undefined} scopeKey main | scenario:x | skill:x
 * @param {TemplateLoadOpts} [opts]
 * @returns {Promise<string[]>}
 */
export async function loadScopeToolNames(scopeKey = 'main', opts = {}) {
  const key = String(scopeKey || 'main');
  const botId = opts.botId != null ? Number(opts.botId) : null;
  const db = getPool();
  if (!db || !botId) {
    return [];
  }
  try {
    const catalog = await loadCatalogToolNames(botId);
    const rows = await query(
      `SELECT tool_key FROM ol_bot_scope_tools
       WHERE bot_id = :bot_id AND scope_key = :scope
       ORDER BY sort_order ASC, id ASC`,
      { bot_id: botId, scope: key },
    );
    const names = (rows || []).map((row) => String(row.tool_key)).filter(Boolean);
    for (const name of names) {
      if (!catalog.includes(name)) {
        throw new Error(`scope tool ${name} is not in tool_keys botId=${botId} scope=${key}`);
      }
    }
    return names;
  } catch (err) {
    console.error('loadScopeToolNames DB failed', { botId, scope: key, error: err?.message || err });
    throw err;
  }
}

/**
 * Overlay admin-driven enums onto a loaded tool schema.
 *
 * @param {object} schema
 * @param {string[]} scenarioNames
 * @returns {object}
 */
function overlayToolSchema(schema, scenarioNames) {
  const next = structuredClone(schema);
  if (next.name === 'activate_scenario') {
    if (!next.parameters || typeof next.parameters !== 'object') {
      next.parameters = { type: 'object', properties: {} };
    }
    if (!next.parameters.properties || typeof next.parameters.properties !== 'object') {
      next.parameters.properties = {};
    }
    next.parameters.properties.scenario = {
      ...(next.parameters.properties.scenario || {}),
      type: 'string',
      description: [...scenarioNames, 'main'].join('|'),
    };
  }
  if (next.name === 'qualify_lead') {
    const current = next.parameters?.properties?.category;
    const existing = Array.isArray(current?.enum) ? current.enum.map(String) : [];
    const merged = [...new Set([...existing, ...scenarioNames])];
    if (!next.parameters || typeof next.parameters !== 'object') {
      next.parameters = { type: 'object', properties: {} };
    }
    if (!next.parameters.properties || typeof next.parameters.properties !== 'object') {
      next.parameters.properties = {};
    }
    next.parameters.properties.category = {
      ...(current || {}),
      type: 'string',
      enum: merged,
    };
  }
  return next;
}

/**
 * @param {string|null|undefined} scopeKey
 * @param {TemplateLoadOpts} [opts]
 * @returns {Promise<object[]>}
 */
export async function loadToolSchemas(scopeKey = 'main', opts = {}) {
  const names = await loadScopeToolNames(scopeKey, opts);
  const scenarioNames = names.includes('activate_scenario') || names.includes('qualify_lead')
    ? await loadScenarioNames(opts.botId)
    : [];
  const tools = [];
  for (const name of names) {
    if (!hasToolHandler(name)) {
      throw new Error(`tool_handler_missing name=${name} botId=${opts.botId ?? 'null'}`);
    }
    const raw = await loadTemplate(name, 'tool', opts);
    if (!raw) {
      throw new Error(`tool schema body missing name=${name} botId=${opts.botId ?? 'null'}`);
    }
    let schema;
    try {
      schema = JSON.parse(raw);
    } catch (err) {
      throw new Error(`tool schema parse failed name=${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
    const overlaid = overlayToolSchema(schema, scenarioNames);
    tools.push({
      type: 'function',
      function: {
        name: overlaid.name,
        description: overlaid.description,
        parameters: overlaid.parameters,
      },
    });
  }
  return tools;
}

/**
 * @param {string|null} activeScenario
 * @param {TemplateLoadOpts} [opts]
 * @returns {Promise<string>}
 */
export async function buildSystemInstruction(activeScenario = null, opts = {}) {
  const postponedFrom = opts.postponedFromDate || computePostponedFromDate();
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const parts = [
    await loadTemplate('shared_preamble', 'instruction', opts),
    `TODAY=${today}`,
    `POSTPONED_FROM_DATE=${postponedFrom}`,
    await loadTemplate('main', 'instruction', opts),
  ];
  if (activeScenario) {
    const body = await loadTemplate(`scenario:${activeScenario}`, 'instruction', opts);
    if (body) {
      parts.push(`\n# Active scenario: ${activeScenario}\n${body}`);
    }
  }
  return parts.filter(Boolean).join('\n\n');
}
