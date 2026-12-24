import test from 'node:test';
import assert from 'node:assert/strict';
import { createDialogState } from '../lib/state.js';
import { hydrateStateFromText } from '../lib/scenarios.js';
import {
  applyClientQualifyExtract,
  clientPeriodMatchesText,
  clientTextHasAmount,
  extractClientQualify,
  parseQualifyExtractPayload,
  setQualifyExtractTestHook,
  validateClientQualifyExtract,
} from '../lib/qualifyExtract.js';
import { warmTestHandbooks } from './helpers.js';

warmTestHandbooks();

test('parseQualifyExtractPayload reads the last JSON object', () => {
  const parsed = parseQualifyExtractPayload(
    'note {"budget":1000}\n{"move_in_date":null,"budget":12000,"types":[1],"area":["JVC"]}',
  );
  assert.equal(parsed.budget, 12000);
  assert.deepEqual(parsed.types, [1]);
});

test('validate drops a budget the client did not write', () => {
  const invented = validateClientQualifyExtract('looking for a studio', {
    budget: 15000,
    budget_currency: 'HKD',
  });
  assert.equal(invented.budget, null);
  const year = validateClientQualifyExtract('I leave in 2027', { budget: 2027 });
  assert.equal(year.budget, null);
  const stated = validateClientQualifyExtract('budget 12000 HKD', {
    budget: 12000,
    budget_currency: 'AED',
  });
  assert.equal(stated.budget, 12000);
  assert.equal(stated.budgetCurrency, 'HKD');
});

test('validate keeps 15k and 1,000 usd amounts that appear in the text', () => {
  assert.equal(clientTextHasAmount('year 15k 1br', 15000), true);
  assert.equal(clientTextHasAmount('1,000 usd it can be really small', 1000), true);
  const k = validateClientQualifyExtract('year 15k 1br', { budget: 15000 });
  assert.equal(k.budget, 15000);
  const usd = validateClientQualifyExtract('1,000 usd it can be really small', {
    budget: 1000,
    budget_currency: 'HKD',
  });
  assert.equal(usd.budget, 1000);
  assert.equal(usd.budgetCurrency, 'USD');
});

test('validate drops a listing price and a deposit length', () => {
  const listing = validateClientQualifyExtract(
    'interested in the listing that i commented on the $8400 property 1 month deposit',
    { budget: 8400, budget_currency: 'HKD', period_months: 1 },
  );
  assert.equal(listing.budget, null);
  assert.equal(listing.periodMonths, null);
  assert.equal(clientPeriodMatchesText('1 month deposit', 1), false);
  assert.equal(clientPeriodMatchesText('for 1 month, 1 month deposit', 1), true);
  const stated = validateClientQualifyExtract('budget 8400 HKD', {
    budget: 8400,
    budget_currency: 'HKD',
  });
  assert.equal(stated.budget, 8400);
});

test('validate drops a stay delay and keeps a named stay length', () => {
  assert.equal(clientPeriodMatchesText('in 2 months', 2), false);
  assert.equal(clientPeriodMatchesText('for 3 months', 3), true);
  const delay = validateClientQualifyExtract('in 2 months', { period_months: 2 });
  assert.equal(delay.periodMonths, null);
  const stay = validateClientQualifyExtract('for 3 months', { period_months: 3 });
  assert.equal(stay.periodMonths, 3);
  const invented = validateClientQualifyExtract('for 3 months', { period_months: 6 });
  assert.equal(invented.periodMonths, null);
});

test('validate keeps only named catalog types and handbook areas', () => {
  const types = validateClientQualifyExtract('1 bedroom in JVC', {
    types: [1, 2],
    area: ['JVC', 'Dubai Marina'],
  }, { botId: 0, portalId: null });
  assert.deepEqual(types.types, [1]);
  assert.deepEqual(types.area, ['JVC']);
  const room = validateClientQualifyExtract('ensuite room', { types: [0, 11] });
  assert.deepEqual(room.types, [11]);
});

test('validate keeps residents only when the text names them', () => {
  const family = validateClientQualifyExtract('2 adults+ 1 child', {
    residents: 'family',
    guests: 3,
  });
  assert.equal(family.residents, 'family');
  assert.equal(family.guests, 3);
  const invented = validateClientQualifyExtract('budget 12000', {
    residents: 'couple',
    guests: 2,
  });
  assert.equal(invented.residents, null);
  assert.equal(invented.guests, null);
});

test('null extract does not clear a saved budget or period', () => {
  const state = createDialogState();
  state.budget = 12000;
  state.period = 3;
  applyClientQualifyExtract(state, validateClientQualifyExtract('still looking', {
    budget: null,
    period_months: null,
  }));
  assert.equal(state.budget, 12000);
  assert.equal(state.period, 3);
});

test('hydrate does not fill budget period type or area from regex', () => {
  const state = createDialogState();
  hydrateStateFromText(state, '1 bedroom for 3 months budget 12000 HKD in JVC');
  assert.equal(state.budget, null);
  assert.equal(state.period, null);
  assert.deepEqual(state.types, []);
  assert.deepEqual(state.area, []);
});

test('usd budget converts after a validated extract', () => {
  const state = createDialogState();
  state.extras.currency = 'HKD';
  applyClientQualifyExtract(
    state,
    validateClientQualifyExtract('1,000 usd it can be really small', {
      budget: 1000,
      budget_currency: 'USD',
    }),
  );
  assert.equal(state.budget, 7800);
});

test('qualify hook still finalizes the move-in date', async () => {
  setQualifyExtractTestHook(() => ({
    move_in_date: '2027-01-25',
    budget: 999999,
    period_months: 9,
    types: [3],
    area: ['Nowhere'],
  }));
  const hit = await extractClientQualify({
    apiKey: 'test',
    model: 'test',
    text: 'around Christmas',
  });
  assert.equal(hit.moveInDate, '25-01-2027');
  assert.equal(hit.budget, null);
  assert.equal(hit.periodMonths, null);
  assert.deepEqual(hit.types, []);
  assert.deepEqual(hit.area, []);
  setQualifyExtractTestHook(null);
});
