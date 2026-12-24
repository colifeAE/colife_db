import { seedHandbooks } from '../lib/handbook.js';
import { extractSearchArgs } from '../lib/searchApartment.js';
import {
  applyClientQualifyExtract,
  validateClientQualifyExtract,
} from '../lib/qualifyExtract.js';
import {
  clientTextForHydrate,
  hydrateStateFromText,
  hydrateStateFromTranscript,
  looksLikeBothApartmentAndRoom,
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
 * Expected DD-MM-YYYY for a bare day+month (same rollover as daysUntilDate).
 *
 * @param {number} day
 * @param {number} month1to12
 * @returns {string}
 */
export function expectedMoveInDdMm(day, month1to12) {
  const now = new Date();
  let y = now.getFullYear();
  const target = new Date(y, month1to12 - 1, day);
  if (target < now) y += 1;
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
  let y = now.getFullYear();
  const target = new Date(y, month1to12 - 1, day);
  if (target < now) target.setFullYear(y + 1);
  return Math.ceil((target.getTime() - now.getTime()) / 86400000);
}

/**
 * Test stand-in for the live qualify extract: regex proposes, code validates.
 *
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
  const validated = validateClientQualifyExtract(
    body,
    {
      budget: args.price === 99999 ? null : (args.price ?? null),
      budget_currency: args.priceCurrency || null,
      unlimited_budget: args.price === 99999,
      period_months: args.period ?? null,
      types: args.types || [],
      housing_both: looksLikeBothApartmentAndRoom(body),
      area: args.area || [],
      residents,
      guests: args.guests ?? null,
    },
    {
      botId: Number(state?.extras?.botDbId) || null,
      portalId: Number(state?.extras?.portalId) || null,
    },
  );
  applyClientQualifyExtract(state, validated);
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
    if (!String(line).startsWith('User: ')) continue;
    seedQualifyFromClientText(state, String(line).slice(6));
  }
  hydrateStateFromTranscript(state);
}
