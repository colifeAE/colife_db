import test from 'node:test';
import assert from 'node:assert/strict';
import { createDialogState } from '../lib/state.js';
import { handoffSearchGate, executeTool, searchFiltersReady } from '../lib/tools.js';
import { hydrateStateFromText } from '../lib/scenarios.js';
import { setApartmentsCache } from '../lib/catalog.js';
import { warmTestHandbooks } from './helpers.js';

warmTestHandbooks();

const sample = [
  {
    uid: '1',
    apartmentId: 1,
    title: 'Studio, Test, JVC',
    link: 'https://colife.ae/catalog/tproduct/1',
    area: 'JVC',
    type: 'Studio',
    rentType: 'R2R',
    category: 'A',
    priceUnit: 'month',
    price: 6599,
    priceVariants: [{ period: '1 month', price: '6599' }],
    availableFrom: 'now',
    text: 'Studio in JVC',
  },
];

test('gate blocks leave before any search', () => {
  const state = createDialogState();
  state.budget = 7000;
  state.period = 1;
  const gated = handoffSearchGate(state);
  assert.equal(gated?.error, 'search_required');
});

test('gate allows terminal scenarios without search', () => {
  const state = createDialogState();
  state.activeScenario = 'postponed';
  state.extras.routedByCode = true;
  assert.equal(handoffSearchGate(state), null);
  const modelOnly = createDialogState();
  modelOnly.activeScenario = 'postponed';
  assert.equal(handoffSearchGate(modelOnly)?.error, 'terminal_not_code_routed');
});

test('gate blocks after first not_found until flex + retry', async () => {
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.routingMoveInDate = '28-12-2026';
  state.apartmentType = 'studio';
  state.types = [0];
  const runtime = { pendingAnswers: [], pendingHandoff: null };

  const miss = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 1000, period: 1 },
    runtime,
  );
  assert.equal(miss.error, 'not_found');
  assert.equal(state.searchAttempts, 1);
  assert.equal(state.extras.lastSearchNotFound, true);

  assert.equal(handoffSearchGate(state)?.error, 'flex_required');

  const leaveBlocked = await executeTool(state, 'leave_chat', { reason: 'early' }, runtime);
  assert.equal(leaveBlocked.blocked, true);

  const notifyBlocked = await executeTool(
    state,
    'make_answer',
    { text: 'Connecting you to a specialist now.' },
    runtime,
  );
  assert.equal(notifyBlocked.blocked, true);
  assert.deepEqual(runtime.pendingAnswers, []);

  hydrateStateFromText(state, 'ok I can do 7000');
  assert.equal(state.extras.flexApplied, true);
  assert.equal(handoffSearchGate(state)?.error, 'search_retry_required');

  const retry = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 7000, period: 1 },
    runtime,
  );
  assert.ok(retry.apartments?.length || retry.error === 'not_found');
  assert.equal(state.searchAttempts, 2);
  assert.equal(handoffSearchGate(state), null);
});

test('gate allows leave when offers were already shown', () => {
  const state = createDialogState();
  state.searchAttempts = 1;
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.transcript = ['User: ок, спасибо'];
  assert.equal(handoffSearchGate(state), null);
});

test('gate asks offer feedback on bare reject before next search', () => {
  const state = createDialogState();
  state.searchAttempts = 1;
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.excludeIds = [1];
  state.transcript = ['User: нет'];
  assert.equal(handoffSearchGate(state)?.error, 'offer_feedback_required');
});

test('gate requires next search after reject feedback', () => {
  const state = createDialogState();
  state.searchAttempts = 1;
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.excludeIds = [1];
  state.extras.offerFeedbackDone = true;
  state.transcript = ['User: дорого'];
  assert.equal(handoffSearchGate(state)?.error, 'next_options_required');
});

test('gate requires flex after reject exhausts catalog', () => {
  const state = createDialogState();
  state.searchAttempts = 2;
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.extras.lastSearchNotFound = true;
  state.extras.emptySearchProbe = { kind: 'budget', budget: 7000, count: 1, minPrice: 6599 };
  state.transcript = ['User: нет'];
  assert.equal(handoffSearchGate(state)?.error, 'flex_required');
});

test('gate allows leave after flex retry still empty', () => {
  const state = createDialogState();
  state.searchAttempts = 3;
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.extras.lastSearchNotFound = true;
  state.extras.flexApplied = true;
  state.extras.searchedAfterFlex = true;
  state.transcript = ['User: нет'];
  assert.equal(handoffSearchGate(state), null);
});

test('search_apartments requires budget before first offer', async () => {
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const blocked = await executeTool(
    state,
    'search_apartments',
    { types: [0], period: 3 },
    runtime,
  );
  assert.equal(blocked.error, 'budget_required');
  assert.equal(state.searchAttempts || 0, 0);
});

test('not_found for move-in auto-searches +1 month and offers close dates', async () => {
  const ddMmYyyy = (d) => `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
  const today = new Date();
  const moveIn = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 2);
  const studioOpen = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 20);
  const plusMonth = new Date(moveIn.getFullYear(), moveIn.getMonth() + 1, moveIn.getDate());
  const moveInDd = ddMmYyyy(moveIn);
  const plusMonthDd = ddMmYyyy(plusMonth);
  const catalog = [
    {
      apartmentId: 1,
      uid: 1,
      title: '3BR later',
      type: '3BR Apartment',
      area: 'Kennedy Town',
      link: 'https://colife.hk/tproduct/1',
      availableFrom: `From ${studioOpen.getDate()} ${studioOpen.toLocaleString('en-US', { month: 'long' })}`,
      rentType: 'R2R',
      category: 'A',
      price: 27840,
      priceVariants: [{ period: '1-2 months', price: '27840' }],
    },
    {
      apartmentId: 2,
      uid: 2,
      title: 'Studio January',
      type: 'Studio',
      area: 'Sai Ying Pun',
      link: 'https://colife.hk/tproduct/2',
      availableFrom: `From ${studioOpen.getDate()} ${studioOpen.toLocaleString('en-US', { month: 'long' })}`,
      rentType: 'R2R',
      category: 'A',
      price: 22900,
      priceVariants: [{ period: '1-2 months', price: '22900' }],
    },
  ];
  setApartmentsCache(catalog, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 25000;
  state.period = 1;
  state.apartmentType = 'apartment';
  state.types = [0, 1, 2, 3];
  state.routingMoveInDate = moveInDd;
  state.excludeIds = [1];
  state.shownLinks = ['https://colife.hk/tproduct/1'];
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    {
      price: 25000,
      period: 1,
      types: [0, 1, 2, 3],
      move_in_date: moveInDd,
      exclude_ids: [1],
    },
    runtime,
  );
  assert.equal(hit.dateFlexPlusMonth, true);
  assert.equal(hit.flexMoveIn, plusMonthDd);
  assert.ok((hit.apartments || []).some((row) => /studio/i.test(String(row.apartment?.type || ''))));
  assert.match(hit.agentInstruction || '', /close to their move-in|\+1 month/i);
  assert.equal(state.extras.flexApplied, true);
});

test('apartment intent searches studio–3BR pool; specific 3br stays [3]', async () => {
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 20000;
  state.period = 1;
  state.apartmentType = 'apartment';
  state.types = [];
  state.routingMoveInDate = '28-12-2026';
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  await executeTool(
    state,
    'search_apartments',
    { price: 20000, period: 1, types: [0], move_in_date: '28-12-2026' },
    runtime,
  );
  assert.deepEqual(state.types, [0, 1, 2, 3]);

  const three = createDialogState();
  three.extras.portalId = 1;
  three.budget = 40000;
  three.period = 1;
  three.apartmentType = '3_bedroom';
  three.types = [3];
  three.routingMoveInDate = '28-12-2026';
  await executeTool(
    three,
    'search_apartments',
    { price: 40000, period: 1, types: [0, 1, 2, 3], move_in_date: '28-12-2026' },
    runtime,
  );
  assert.deepEqual(three.types, [3]);

  const oob = createDialogState();
  oob.extras.portalId = 1;
  oob.budget = 20000;
  oob.period = 1;
  oob.apartmentType = 'apartment';
  oob.category = 'out_of_budget';
  oob.activeScenario = 'out_of_budget';
  oob.types = [2];
  oob.routingMoveInDate = '28-12-2026';
  await executeTool(
    oob,
    'search_apartments',
    { price: 20000, period: 1, types: [2], move_in_date: '28-12-2026' },
    runtime,
  );
  assert.deepEqual(oob.types, [2]);

  const offer = await import('../lib/answerGuard.js').then((m) => m.guardMakeAnswer(
    state,
    'Here are some options:\n- Single Room, Jordan - 9520\nDo any work?',
    { searchedThisTurn: true, lastSearchCount: 3 },
  ));
  assert.equal(offer.ok, false);
  assert.equal(offer.error, 'apartment_only_no_room');
});

test('search_apartments keeps Matches only from min on apartment not_found', async () => {
  setApartmentsCache([{ ...sample[0], availableFrom: 'December' }], 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 1000;
  state.period = 1;
  state.types = [0];
  state.apartmentType = 'apartment';
  state.routingMoveInDate = '28-12-2026';
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const miss = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 1000, period: 1 },
    runtime,
  );
  assert.equal(miss.error, 'not_found');
  assert.equal(state.extras.emptySearchProbe?.kind, 'budget');
  assert.match(
    miss.agentInstruction || '',
    /raise the budget to 6599|budget is 6599/i,
  );
  assert.match(miss.agentInstruction || '', /whole apartment|do NOT suggest room/i);
});

test('search_apartments keeps shown units excluded even if model clears exclude_ids', async () => {
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 7000;
  state.period = 1;
  state.types = [0];
  state.excludeIds = [1];
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 7000, period: 1, exclude_ids: [] },
    runtime,
  );
  assert.ok((hit.apartments || []).every((row) => Number(row.apartment?.apartmentId) !== 1));
  assert.ok((state.shownLinks || []).includes('https://colife.ae/catalog/tproduct/1'));
});

test('unit in focus blocks leave even when unit link was shown', () => {
  const state = createDialogState();
  state.unitNumber = '72.1';
  state.unitLookupStatus = 'found';
  state.shownLinks = ['https://colife.hk/x'];
  state.transcript = ['User: 5 month'];
  const gated = handoffSearchGate(state);
  assert.equal(gated?.error, 'unit_in_focus');
  state.transcript = ['User: please connect me to an operator'];
  assert.equal(handoffSearchGate(state), null);
});

test('unit in focus allows leave on booking confirmation', () => {
  const state = createDialogState();
  state.unitNumber = '72.1';
  state.unitLookupStatus = 'found';
  state.shownLinks = ['https://colife.hk/x'];
  state.transcript = ['User: хочу забронировать'];
  assert.equal(handoffSearchGate(state), null);
});

test('corporate does not force catalog search filters', () => {
  const state = createDialogState();
  state.activeScenario = 'corporate_accommodation';
  state.category = 'corporate_accommodation';
  state.budget = 20000;
  state.period = 6;
  state.types = [0];
  assert.equal(searchFiltersReady(state), false);
});

test('searchFiltersReady requires type even after unit miss', () => {
  const state = createDialogState();
  state.budget = 15000;
  state.period = 3;
  state.routingMoveInDate = '28-12-2026';
  assert.equal(searchFiltersReady(state), false);
  state.types = [0];
  assert.equal(searchFiltersReady(state), true);
  state.routingMoveInDate = null;
  assert.equal(searchFiltersReady(state), false);
  const withUnit = createDialogState();
  withUnit.budget = 15000;
  withUnit.period = 3;
  withUnit.unitNumber = '66.3';
  withUnit.unitLookupStatus = 'not_found';
  withUnit.routingMoveInDate = '28-12-2026';
  assert.equal(searchFiltersReady(withUnit), false);
  withUnit.types = [10];
  assert.equal(searchFiltersReady(withUnit), true);
});

test('two empty searches hand off even without client flex', async () => {
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.routingMoveInDate = '28-12-2026';
  state.apartmentType = 'studio';
  state.types = [0];
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  await executeTool(state, 'search_apartments', { area: ['JVC'], types: [0], price: 1000, period: 1 }, runtime);
  assert.equal(state.extras.emptySearchMisses, 1);
  assert.equal(handoffSearchGate(state)?.error, 'flex_required');
  await executeTool(state, 'search_apartments', { area: ['JVC'], types: [0], price: 1000, period: 1 }, runtime);
  assert.equal(state.searchAttempts, 2);
  assert.equal(state.extras.emptySearchMisses, 2);
  assert.equal(state.extras.emptySearchProbe?.kind, null);
  assert.equal(handoffSearchGate(state), null);
});

test('corporate leave does not require catalog search', async () => {
  const state = createDialogState();
  state.activeScenario = 'corporate_accommodation';
  state.category = 'corporate_accommodation';
  state.transcript = ['User: company housing for 10 people'];
  assert.equal(handoffSearchGate(state)?.error, 'corporate_handoff_reason_required');
  assert.equal(
    handoffSearchGate(state, 'передаю специалисту по корпоративному размещению'),
    null,
  );
  const runtime = { pendingAnswers: ['Подключаю специалиста Colife.'], pendingHandoff: null };
  const leave = await executeTool(
    state,
    'leave_chat',
    { reason: 'передаю специалисту по корпоративному размещению' },
    runtime,
  );
  assert.equal(leave.left, true);
});

test('sharing empty search uses the same flex leave gate as apartments', async () => {
  const state = createDialogState();
  state.extras.portalId = 1;
  state.activeScenario = 'sharing';
  state.category = 'sharing';
  state.apartmentType = 'room';
  state.budget = 10000;
  state.period = 12;
  state.types = [10, 11];
  state.routingMoveInDate = '28-02-2027';
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  setApartmentsCache([
    {
      apartmentId: 152,
      uid: 152,
      title: 'Single room Mong Kok',
      type: 'Single room',
      area: 'Mong Kok',
      link: 'https://colife.hk/tproduct/152',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 9200,
      priceVariants: [{ period: '7-12 months', price: '8400' }],
    },
  ], 1);
  const miss = await executeTool(
    state,
    'search_apartments',
    { types: [10, 11], price: 10000, period: 12, move_in_date: '28-02-2027' },
    runtime,
  );
  assert.equal(miss.error, 'not_found');
  assert.equal(state.extras.emptySearchProbe?.kind, 'move_in');
  assert.equal(handoffSearchGate(state)?.error, 'flex_required');
  const leaveBlocked = await executeTool(state, 'leave_chat', { reason: 'empty_reply' }, runtime);
  assert.equal(leaveBlocked.blocked, true);
  assert.equal(leaveBlocked.error, 'flex_required');
});

test('late move-in after 14-day window asks earlier and skips +1 month', async () => {
  const catalog = [
    {
      apartmentId: 152,
      uid: 152,
      title: 'Single room Mong Kok',
      type: 'Single room',
      area: 'Mong Kok',
      link: 'https://colife.hk/tproduct/152',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 9200,
      priceVariants: [{ period: '7-12 months', price: '8400' }],
    },
  ];
  setApartmentsCache(catalog, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.activeScenario = 'sharing';
  state.category = 'sharing';
  state.apartmentType = 'room';
  state.budget = 10000;
  state.period = 12;
  state.types = [10, 11];
  const late = new Date();
  late.setDate(late.getDate() + 60);
  const lateDd = `${String(late.getDate()).padStart(2, '0')}-${String(late.getMonth() + 1).padStart(2, '0')}-${late.getFullYear()}`;
  state.routingMoveInDate = lateDd;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const miss = await executeTool(
    state,
    'search_apartments',
    { types: [10, 11], price: 10000, period: 12, move_in_date: lateDd },
    runtime,
  );
  assert.equal(miss.error, 'not_found');
  assert.equal(state.extras.lastSearchDateMiss, 'after_max_window');
  assert.equal(state.extras.emptySearchProbe?.kind, 'move_in');
  assert.match(miss.agentInstruction || '', /move in by/i);
  assert.match(miss.agentInstruction || '', /Do not ask area/i);
  assert.doesNotMatch(miss.agentInstruction || '', /Auto-searched move-in \+1 month/i);
  assert.equal(handoffSearchGate(state)?.error, 'flex_required');
});

test('agreeing to the proven empty-search flex returns catalog options', async () => {
  const catalog = [
    {
      apartmentId: 152,
      uid: 152,
      title: 'Single room Mong Kok',
      type: 'Single room',
      area: 'Mong Kok',
      link: 'https://colife.hk/tproduct/152',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 9200,
      priceVariants: [{ period: '7-12 months', price: '8400' }],
    },
  ];
  setApartmentsCache(catalog, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.activeScenario = 'sharing';
  state.category = 'sharing';
  state.apartmentType = 'room';
  state.budget = 10000;
  state.period = 12;
  state.types = [10, 11];
  const late = new Date();
  late.setDate(late.getDate() + 60);
  const lateDd = `${String(late.getDate()).padStart(2, '0')}-${String(late.getMonth() + 1).padStart(2, '0')}-${late.getFullYear()}`;
  state.routingMoveInDate = lateDd;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const miss = await executeTool(
    state,
    'search_apartments',
    { types: [10, 11], price: 10000, period: 12, move_in_date: lateDd },
    runtime,
  );
  assert.equal(miss.error, 'not_found');
  assert.equal(state.extras.emptySearchProbe?.kind, 'move_in');
  hydrateStateFromText(state, 'yes');
  assert.equal(state.extras.flexApplied, true);
  assert.equal(state.routingMoveInDate, state.extras.emptySearchProbe.moveIn);
  const retry = await executeTool(
    state,
    'search_apartments',
    { types: [10, 11], price: 10000, period: 12, move_in_date: state.routingMoveInDate },
    runtime,
  );
  assert.ok((retry.apartments || []).length >= 1);
});

test('search stays capped at 3 and does not exclude unsent hits', async () => {
  const rooms = [1, 2, 3, 4, 5, 6].map((id) => ({
    uid: String(id),
    apartmentId: id,
    title: `Studio ${id}`,
    link: `https://colife.ae/catalog/tproduct/${id}`,
    area: 'JVC',
    type: 'Studio',
    rentType: 'R2R',
    category: 'A',
    priceUnit: 'month',
    price: 6000 + id,
    priceVariants: [{ period: '1 month', price: String(6000 + id) }],
    availableFrom: 'now',
  }));
  setApartmentsCache(rooms, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 7000;
  state.period = 1;
  state.types = [0];
  state.routingMoveInDate = '28-12-2026';
  state.transcript = ['User: I want listings in JVC under 7000'];
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 7000, period: 1 },
    runtime,
  );
  assert.equal((hit.apartments || []).length, 3);
  assert.equal((runtime.lastSearchLinks || []).length, 3);
  assert.deepEqual(state.excludeIds, []);
  assert.deepEqual(state.shownLinks, []);
});

test('search returns up to 5 when client asks for all listings', async () => {
  const rooms = [1, 2, 3, 4, 5, 6].map((id) => ({
    uid: String(id),
    apartmentId: id,
    title: `Studio ${id}`,
    link: `https://colife.ae/catalog/tproduct/${id}`,
    area: 'JVC',
    type: 'Studio',
    rentType: 'R2R',
    category: 'A',
    priceUnit: 'month',
    price: 6000 + id,
    priceVariants: [{ period: '1 month', price: String(6000 + id) }],
    availableFrom: 'now',
  }));
  setApartmentsCache(rooms, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 7000;
  state.period = 1;
  state.types = [0];
  state.routingMoveInDate = '28-12-2026';
  state.transcript = ['User: I want all the listings in JVC under 7000'];
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 7000, period: 1 },
    runtime,
  );
  assert.equal((hit.apartments || []).length, 5);
  assert.equal((runtime.lastSearchLinks || []).length, 5);
});

test('model exclude_ids of unshown hits do not hide the next batch', async () => {
  const rooms = [1, 2, 3, 4].map((id) => ({
    uid: String(id),
    apartmentId: id,
    title: `Studio ${id}`,
    link: `https://colife.ae/catalog/tproduct/${id}`,
    area: 'JVC',
    type: 'Studio',
    rentType: 'R2R',
    category: 'A',
    priceUnit: 'month',
    price: 6000 + id,
    priceVariants: [{ period: '1 month', price: String(6000 + id) }],
    availableFrom: 'now',
  }));
  setApartmentsCache(rooms, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 7000;
  state.period = 1;
  state.types = [0];
  state.routingMoveInDate = '28-12-2026';
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 7000, period: 1, exclude_ids: [1, 2, 3, 4] },
    runtime,
  );
  const ids = (hit.apartments || []).map((row) => Number(row.apartment?.apartmentId));
  assert.ok(ids.includes(2));
  assert.ok(!ids.includes(1));
});

test('make_answer appends missing search links', async () => {
  const state = createDialogState();
  state.budget = 10000;
  state.period = 1;
  state.routingMoveInDate = '28-12-2026';
  const runtime = {
    pendingAnswers: [],
    pendingHandoff: null,
    searchedThisTurn: true,
    lastSearchCount: 2,
    lastSearchLinks: [
      'https://colife.hk/tproduct/11',
      'https://colife.hk/tproduct/12',
    ],
    lastSearchApartments: [
      { apartment: { title: 'Room 11', link: 'https://colife.hk/tproduct/11', price: 9000 } },
      { apartment: { title: 'Room 12', link: 'https://colife.hk/tproduct/12', price: 9100 } },
    ],
  };
  const ok = await executeTool(
    state,
    'make_answer',
    { text: 'Here is one option: https://colife.hk/tproduct/11' },
    runtime,
  );
  assert.equal(ok.ok, true);
  assert.match(runtime.pendingAnswers[0], /tproduct\/12/);
});

test('named Central miss offers remaining rooms from other districts', async () => {
  const move = new Date();
  move.setDate(move.getDate() + 5);
  const moveDd = `${String(move.getDate()).padStart(2, '0')}-${String(move.getMonth() + 1).padStart(2, '0')}-${move.getFullYear()}`;
  setApartmentsCache([
    {
      apartmentId: 1,
      uid: 1,
      title: 'Studio Central',
      type: 'Studio',
      area: 'Central',
      link: 'https://colife.hk/tproduct/1',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 23500,
      priceVariants: [{ period: '1 month', price: '23500' }],
    },
    {
      apartmentId: 2,
      uid: 2,
      title: 'Single Room Sai Ying Pun',
      type: 'Single room',
      area: 'Sai Ying Pun',
      link: 'https://colife.hk/tproduct/2',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 9920,
      priceVariants: [{ period: '1 month', price: '9920' }],
    },
    {
      apartmentId: 3,
      uid: 3,
      title: 'Single Room Kennedy Town',
      type: 'Single room',
      area: 'Kennedy Town',
      link: 'https://colife.hk/tproduct/3',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 11400,
      priceVariants: [{ period: '1 month', price: '11400' }],
    },
  ], 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 10000;
  state.period = 1;
  state.apartmentType = 'room';
  state.types = [10, 11];
  state.routingMoveInDate = moveDd;
  state.savedMoveInDate = moveDd;
  state.shownLinks = ['https://colife.hk/tproduct/2'];
  state.transcript = ['User: Any options near central ?'];
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    { area: ['Central'], price: 10000, period: 1, move_in_date: moveDd },
    runtime,
  );
  const ids = (hit.apartments || []).map((row) => Number(row.apartment?.apartmentId));
  assert.ok(ids.includes(3));
  assert.equal(hit.areaRelaxed, true);
  assert.match(hit.agentInstruction || '', /Central|other districts/i);
});

test('model room types are ignored until the client names a type', async () => {
  setApartmentsCache([
    {
      apartmentId: 8,
      uid: 8,
      title: 'Single Room Wan Chai',
      type: 'Single room',
      area: 'Wan Chai',
      link: 'https://colife.hk/tproduct/8',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 10400,
      priceVariants: [{ period: '1 month', price: '10400' }],
    },
    {
      apartmentId: 9,
      uid: 9,
      title: '2BR HKU',
      type: '2BR Apartment',
      area: 'HKU',
      link: 'https://colife.hk/tproduct/9',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 22400,
      priceVariants: [{ period: '1 month', price: '22400' }],
    },
  ], 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 10000;
  state.period = 1;
  state.savedMoveInDate = '01-01-2027';
  state.routingMoveInDate = '01-01-2027';
  state.shownLinks = ['https://colife.hk/tproduct/8'];
  state.transcript = ['User: Can you send me more options for under $10000'];
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    { price: 10000, period: 1, types: [10, 11], move_in_date: '2027-01-01' },
    runtime,
  );
  assert.equal(hit.error, 'type_required');
  assert.deepEqual(state.types, []);
});

test('model February search does not overwrite the client January move-in', async () => {
  setApartmentsCache([
    {
      apartmentId: 4,
      uid: 4,
      title: 'Single Room Wan Chai',
      type: 'Single room',
      area: 'Wan Chai',
      link: 'https://colife.hk/tproduct/4',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 10400,
      priceVariants: [{ period: '1 month', price: '10400' }],
    },
  ], 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 11000;
  state.period = 1;
  state.savedMoveInDate = '01-01-2027';
  state.routingMoveInDate = '01-01-2027';
  state.transcript = ['User: Maybe under $11000'];
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  await executeTool(
    state,
    'search_apartments',
    { price: 11000, period: 1, move_in_date: '2027-02-01' },
    runtime,
  );
  assert.equal(state.savedMoveInDate, '01-01-2027');
  assert.equal(state.routingMoveInDate, '01-01-2027');
});
