import test from 'node:test';
import assert from 'node:assert/strict';
import { createDialogState } from '../lib/state.js';
import { hydrateStateFromText } from '../lib/scenarios.js';
import {
  applyClientQualifyExtract,
  clientPeriodAllowed,
  clientTextHasAmount,
  extractClientQualify,
  parseQualifyExtractPayload,
  setKbQuestionConfirmTestHook,
  setQualifyExtractTestHook,
  validateClientQualifyExtract,
  confirmClientKbQuestion,
  confirmClientAllOptions,
  setAllOptionsConfirmTestHook,
} from '../lib/qualifyExtract.js';
import { warmTestHandbooks } from './helpers.js';
import {
  classifyAskedQualifyFields,
  normalizeAskedQualifyFields,
  setAskedQualifyFieldsTestHook,
} from '../lib/askedQualifyFields.js';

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

test('validate keeps listing_price from extract and does not write it as budget', () => {
  const listing = validateClientQualifyExtract(
    'interested in the listing that i commented on the $8400 property 1 month deposit',
    { budget: 8400, listing_price: 8400, budget_currency: 'HKD', period_months: 1 },
  );
  assert.equal(listing.budget, null);
  assert.equal(listing.listingPrice, 8400);
  assert.equal(listing.periodMonths, null);
  const availability = validateClientQualifyExtract(
    'hi 請問你地呢個8900hkd仲有無得租？',
    { budget: null, listing_price: 8900, budget_currency: 'HKD' },
  );
  assert.equal(availability.budget, null);
  assert.equal(availability.listingPrice, 8900);
  const invented = validateClientQualifyExtract(
    'hi 請問你地呢個8900hkd仲有無得租？',
    { listing_price: 9900 },
  );
  assert.equal(invented.listingPrice, null);
  assert.equal(clientPeriodAllowed('1 month deposit', 1), false);
  assert.equal(clientPeriodAllowed('for 1 month, 1 month deposit', 1), true);
  assert.equal(clientPeriodAllowed('如果ok的話我地應該會租一年以上', 12), true);
  assert.equal(clientPeriodAllowed('around April next year', 12), false);
  const stated = validateClientQualifyExtract('budget 8400 HKD', {
    budget: 8400,
    listing_price: null,
    budget_currency: 'HKD',
  });
  assert.equal(stated.budget, 8400);
  assert.equal(stated.listingPrice, null);
});

test('validate drops a stay delay and keeps a model stay length', () => {
  assert.equal(clientPeriodAllowed('in 2 months', 2), false);
  assert.equal(clientPeriodAllowed('for 3 months', 3), true);
  const delay = validateClientQualifyExtract('in 2 months', { period_months: 2 });
  assert.equal(delay.periodMonths, null);
  const stay = validateClientQualifyExtract('for 3 months', { period_months: 3 });
  assert.equal(stay.periodMonths, 3);
  const invented = validateClientQualifyExtract('for 3 months', { period_months: 6 });
  assert.equal(invented.periodMonths, null);
  const yearCn = validateClientQualifyExtract('如果ok的話我地應該會租一年以上', { period_months: 12 });
  assert.equal(yearCn.periodMonths, 12);
  const longTerm = validateClientQualifyExtract(
    'I am looking for a long-term apartment located in Central.',
    { period_months: 12 },
  );
  assert.equal(longTerm.periodMonths, 12);
  const monthsCn = validateClientQualifyExtract('租3個月', { period_months: 3 });
  assert.equal(monthsCn.periodMonths, 3);
  const dateAndStay = validateClientQualifyExtract('1月15日入住，租3個月', { period_months: 3 });
  assert.equal(dateAndStay.periodMonths, 3);
  const dateOnly = validateClientQualifyExtract('1月15日入住', { period_months: 1 });
  assert.equal(dateOnly.periodMonths, 1);
});

test('validate keeps model catalog types and handbook areas named in the text', () => {
  const types = validateClientQualifyExtract('1 bedroom in JVC', {
    types: [1],
    area: ['JVC', 'Dubai Marina'],
  }, { botId: 0, portalId: null });
  assert.deepEqual(types.types, [1]);
  assert.deepEqual(types.area, ['JVC']);
  const room = validateClientQualifyExtract('想租套房', { types: [11] });
  assert.deepEqual(room.types, [11]);
  const both = validateClientQualifyExtract('Apartment and room too', {
    types: [1, 11],
    housing_both: true,
  });
  assert.equal(both.housingBoth, true);
  assert.deepEqual(both.types, []);
});

test('validate keeps short_term_accept from extract', () => {
  const accept = validateClientQualifyExtract(
    'Yes I am',
    { short_term_accept: true },
    { shortTermNoticeSent: true },
  );
  assert.equal(accept.shortTermAccept, true);
  const early = validateClientQualifyExtract('Yes I am', { short_term_accept: true });
  assert.equal(early.shortTermAccept, false);
  const invent = validateClientQualifyExtract(
    'I can increase my budget',
    { short_term_accept: false },
    { shortTermNoticeSent: true },
  );
  assert.equal(invent.shortTermAccept, false);
});

test('validate keeps a stay-range period even when the model leaves it empty', () => {
  const range = validateClientQualifyExtract(
    'We are planning to be in HK from 26th of Dec to Jan 4th',
    { period_months: null },
  );
  assert.ok(Number(range.periodMonths) > 0 && Number(range.periodMonths) < 1);
});

test('validate keeps model residents and guests', () => {
  const family = validateClientQualifyExtract('2 adults+ 1 child', {
    residents: 'family',
    guests: 3,
  });
  assert.equal(family.residents, 'family');
  assert.equal(family.guests, 3);
  const couple = validateClientQualifyExtract('我地兩個人', {
    residents: 'couple',
    guests: 2,
  });
  assert.equal(couple.residents, 'couple');
  assert.equal(couple.guests, 2);
  const inventedGuests = validateClientQualifyExtract('budget 12000', {
    guests: 21,
  });
  assert.equal(inventedGuests.guests, null);
});

test('rental dialog does not switch to non_target from a later extract', () => {
  const state = createDialogState();
  state.routingMoveInDate = '15-01-2027';
  state.period = 6;
  state.budget = 7800;
  state.extras.leadIntent = 'rental';
  applyClientQualifyExtract(state, validateClientQualifyExtract('Are you on Whatsapp?', {
    lead_intent: 'non_target',
  }));
  assert.equal(state.extras.leadIntent, 'rental');
});

test('whole apartment after shown rooms declines a second sharing offer', () => {
  const state = createDialogState();
  state.apartmentType = 'apartment';
  state.extras.oobRoomsOffered = true;
  applyClientQualifyExtract(state, validateClientQualifyExtract('I only want an apartment, not a room', {
    whole_apartment: true,
    housing_room: false,
    housing_both: false,
  }));
  assert.equal(state.apartmentType, 'apartment');
  assert.equal(state.extras.oobSharingDeclined, true);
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
  assert.equal(hit.listingPrice, null);
  assert.equal(hit.periodMonths, 9);
  assert.deepEqual(hit.types, [3]);
  assert.deepEqual(hit.area, []);
  setQualifyExtractTestHook(null);
});

test('asked qualify fields keep only known names from the model', async () => {
  assert.deepEqual(
    normalizeAskedQualifyFields(['move_in', 'area', 'period', 'move_in', 'budget']),
    ['move_in', 'area', 'period', 'budget'],
  );
  setAskedQualifyFieldsTestHook(() => ({ asked_fields: ['move_in', 'stay', 'type'] }));
  const classified = await classifyAskedQualifyFields({
    apiKey: 'test',
    model: 'test',
    text: 'When do you want to arrive?',
  });
  assert.deepEqual(classified.fields, ['move_in', 'type']);
  setAskedQualifyFieldsTestHook(null);
});

test('kb question confirm keeps only a matching knowledge question', async () => {
  setKbQuestionConfirmTestHook(() => ({ kb_question: null, states_own_stay: false }));
  const bathroom = await confirmClientKbQuestion({
    apiKey: 'test',
    model: 'test',
    text: 'May I check if the bathroom is private or shared?',
  });
  assert.equal(bathroom.kbQuestion, null);
  setKbQuestionConfirmTestHook(() => ({ kb_question: 'long_stay', states_own_stay: false }));
  const stay = await confirmClientKbQuestion({
    apiKey: 'test',
    model: 'test',
    text: '可以長租嗎',
  });
  assert.equal(stay.kbQuestion, 'long_stay');
  assert.equal(stay.statesOwnStay, false);
  setKbQuestionConfirmTestHook(null);
});

test('all options confirm keeps only a request to see every listing', async () => {
  setAllOptionsConfirmTestHook(() => ({ all_options: false }));
  const review = await confirmClientAllOptions({
    apiKey: 'test',
    model: 'test',
    text: 'Will check all',
  });
  assert.equal(review.allOptions, false);
  setAllOptionsConfirmTestHook(() => ({ all_options: true }));
  const ask = await confirmClientAllOptions({
    apiKey: 'test',
    model: 'test',
    text: 'Show me all available options',
  });
  assert.equal(ask.allOptions, true);
  setAllOptionsConfirmTestHook(null);
});
