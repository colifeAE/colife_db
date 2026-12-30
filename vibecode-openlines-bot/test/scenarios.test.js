import test from 'node:test';
import assert from 'node:assert/strict';
import { createDialogState } from '../lib/state.js';
import {
  activateScenario,
  scenarioForCategory,
  clampToOneQuestion,
  clampToMaxQuestions,
  enrichStateForLeave,
  extractUnitNumber,
  textHasListingHint,
  applyClientMoveInDate,
  computePostponedFromDate,
  needsOpeningGreeting,
  greetingIntroOnly,
  mergeOpeningGreeting,
  isPostponedMoveIn,
  languageSourceText,
  looksLikeRobotTemplate,
  prepareClientAnswer,
  resolveApartmentType,
  stayDurationFromPeriod,
  stripLeadingGreetingOpener,
} from '../lib/scenarios.js';
import { setApartmentsCache } from '../lib/catalog.js';
import { buildUnitQuote, ensureUnitCatalogLookup, executeTool, handoffSearchGate, hasToolHandler } from '../lib/tools.js';
import { unitFitsMoveIn } from '../lib/searchApartment.js';
import { hydrateClientTranscript, hydrateClientTurn, installAskedQualifyFieldsTestHook, warmTestHandbooks } from './helpers.js';
import { applyClientIntent } from '../lib/clientIntent.js';
import { clientIntentTestStandIn } from './clientIntentStandIn.js';

warmTestHandbooks();
installAskedQualifyFieldsTestHook();

/**
 * @returns {string}
 */
function isoToday() {
  return new Date().toISOString().slice(0, 10);
}

test('tproduct link and adults+child hydrate unit focus and family', () => {
  assert.equal(
    extractUnitNumber(
      'https://colife.hk/tproduct/622255080413-single-room-sai-ying-pun 2 adults+ 1 child',
    ),
    '622255080413',
  );
  setApartmentsCache(
    [
      {
        uid: '622255080413',
        apartmentId: 622255080413,
        unitNumber: '50.3',
        sku: '50.3',
        title: 'Single Room, Sai Ying Pun',
        type: 'Single room',
        area: 'Sai Ying Pun',
        link: 'https://colife.hk/tproduct/622255080413-single-room-sai-ying-pun',
        availableFrom: 'December',
        price: 9520,
        priceVariants: [{ period: '1-2 months', price: '9520' }],
        text: '',
      },
    ],
    2,
  );
  const state = createDialogState();
  state.extras.botDbId = 2;
  state.extras.portalId = 2;
  state.unitNumber = extractUnitNumber(
    'https://colife.hk/tproduct/622255080413-single-room-sai-ying-pun 2 adults+ 1 child',
  );
  const hit = ensureUnitCatalogLookup(state);
  assert.ok(hit);
  assert.equal(state.unitLookupStatus, 'found');
  assert.equal(state.unitNumber, '50.3');
  hydrateClientTurn(state, 'https://colife.hk/tproduct/622255080413-single-room-sai-ying-pun 2 adults+ 1 child', {
    postponedFromDate: '2027-04-18',
  });
  assert.equal(state.residents, 'family');
  const missing = createDialogState();
  missing.extras.botDbId = 2;
  missing.extras.portalId = 2;
  missing.unitNumber = extractUnitNumber(
    'https://colife.hk/tproduct/964912417122-single-room-27-paterson-st-causeway-bay',
  );
  assert.equal(missing.unitNumber, '964912417122');
  assert.equal(ensureUnitCatalogLookup(missing), null);
  assert.equal(missing.unitLookupStatus, 'not_found');
});

test('specific unit with ensuite room stays off sharing route', () => {
  const state = createDialogState();
  hydrateClientTurn(state, 'Interested in ensuite room unit 42.2 in Causeway Bay');
  assert.equal(state.unitNumber, '42.2');
  assert.notEqual(state.activeScenario, 'sharing');
  assert.notEqual(state.apartmentType, 'room');

  const withUnit = createDialogState();
  withUnit.unitNumber = '42.2';
  withUnit.unitLookupStatus = 'found';
  hydrateClientTurn(withUnit, 'Yes, ensuite room please for 2 months');
  assert.notEqual(withUnit.activeScenario, 'sharing');
});

test('robot template matches Colife Hong Kong manager', () => {
  assert.equal(
    looksLikeRobotTemplate(
      'Hello, I am Colife Hong Kong manager. Please confirm unit 72.1 request.',
    ),
    true,
  );
});

test('scenarioForCategory maps an admin scenario key that is not in ROUTES', () => {
  assert.equal(scenarioForCategory('student_housing', ['sharing', 'student_housing']), 'student_housing');
  assert.equal(scenarioForCategory('student_housing', ['sharing']), null);
  assert.equal(scenarioForCategory('target', ['sharing', 'target']), 'target');
  assert.equal(scenarioForCategory('sharing', ['postponed']), null);
  assert.equal(scenarioForCategory('sharing', ['sharing']), 'sharing');
});

test('activate_scenario blocks sharing when unit is confirmed', async () => {
  const state = createDialogState();
  state.unitNumber = '42.2';
  state.unitLookupStatus = 'found';
  state.extras.allowedScenarios = ['sharing', 'private_apartment', 'postponed'];
  const result = await executeTool(state, 'activate_scenario', { scenario: 'sharing' }, {
    pendingAnswers: [],
    pendingHandoff: null,
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'unit_in_focus');
});

test('activate_scenario blocks postponed when unit number present but not found', async () => {
  const state = createDialogState();
  state.unitNumber = '66.3';
  state.unitLookupStatus = 'not_found';
  state.extras.allowedScenarios = ['sharing', 'private_apartment', 'postponed'];
  const result = await executeTool(state, 'activate_scenario', { scenario: 'postponed' }, {
    pendingAnswers: [],
    pendingHandoff: null,
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'unit_in_focus');
});

test('weekly stay maps to 1-14 days', () => {
  assert.equal(stayDurationFromPeriod(0.5), '1-14_days');
  assert.equal(stayDurationFromPeriod(0.75), '15-29_days');
});

test('hydrate overwrites move-in and type from latest utterance', () => {
  const state = createDialogState();
  applyClientMoveInDate(state, '2027-01-10');
  hydrateClientTurn(state, '1 bedroom next week');
  assert.deepEqual(state.types, [1]);
  assert.equal(state.apartmentType, '1_bedroom');
  assert.equal(state.routingMoveInDate, '10-01-2027');

  hydrateClientTurn(state, '2 bedroom for 3 months');
  assert.deepEqual(state.types, [2]);
  assert.equal(state.apartmentType, '2_bedroom');
  assert.equal(state.period, 3);
});

test('hydrate ignores dashed quote of previous bot message', () => {
  const state = createDialogState();
  hydrateClientTurn(
    state,
    [
      '------------------------------------------------------',
      'Unit 833.1 is available only from 22 December, so it won’t be available for a move-in next Monday.',
      '------------------------------------------------------',
      'No I cannot wait that longer will good if you can help me with other options 3-4 months I ll be here 1BH or studio my budget is 8500 to 9000AED',
    ].join('\n'),
  );
  assert.ok(Number(state.budget) >= 8500);
  assert.ok(Number(state.period) >= 3);
  assert.ok((state.types || []).length >= 1);
  assert.notEqual(state.activeScenario, 'postponed');
});

test('non_target scenario sets category for CRM leave snapshot', () => {
  const state = createDialogState();
  activateScenario(state, 'non_target');
  assert.equal(state.category, 'non_target');
  enrichStateForLeave(state);
  assert.equal(state.extras.leaveSnapshot.category, 'non_target');
});

test('language source ignores robot RU wrapper', () => {
  const robot =
    '[B]Отправлено роботом[/B] Hello, my name is Elizabeth, I am Colife Dubai manager! We have received your apartment request from Bayut for unit 7.1 Please confirm us if we should keep your request open and continue processing it. | [Yes] | [No, thanks]';
  assert.equal(languageSourceText(robot), null);
  assert.equal(languageSourceText(`${robot} Yes`), 'Yes');
  assert.equal(languageSourceText('english please'), 'english please');
  assert.equal(languageSourceText('15 May 2027'), null);
  assert.equal(languageSourceText('20 December'), null);
  assert.equal(languageSourceText('в мае'), null);
  assert.equal(languageSourceText('I need May'), 'I need May');
});

test('leave snapshot keeps room when sharing without types', () => {
  const state = createDialogState();
  hydrateClientTurn(state, 'master-room next week 4k');
  enrichStateForLeave(state);
  assert.equal(state.activeScenario, 'sharing');
  assert.equal(state.extras.leaveSnapshot.apartment_type, 'room');
});

test('stale types do not overwrite sharing room on leave', () => {
  const state = createDialogState();
  state.types = [1];
  state.apartmentType = 'room';
  state.activeScenario = 'sharing';
  state.category = 'sharing';
  enrichStateForLeave(state);
  assert.equal(state.extras.leaveSnapshot.apartment_type, 'room');
});

test('sharing lead searches Single/Ensuite pool not apartments', async () => {
  setApartmentsCache(
    [
      {
        apartmentId: 10,
        uid: 10,
        title: 'Single Room Test',
        type: 'Single room',
        area: 'Jordan',
        link: 'https://colife.hk/tproduct/10',
        availableFrom: 'December',
        rentType: 'R2R',
        category: 'A',
        price: 9000,
        priceVariants: [{ period: '1-2 months', price: '9000' }],
      },
      {
        apartmentId: 1,
        uid: 1,
        title: 'Studio Test',
        type: 'Studio',
        area: 'Central',
        link: 'https://colife.hk/tproduct/1',
        availableFrom: 'December',
        rentType: 'R2R',
        category: 'A',
        price: 20000,
        priceVariants: [{ period: '1-2 months', price: '20000' }],
      },
    ],
    1,
  );
  const state = createDialogState();
  state.extras.portalId = 1;
  activateScenario(state, 'sharing');
  state.apartmentType = 'room';
  state.budget = 15000;
  state.period = 1;
  state.routingMoveInDate = '28-12-2026';
  const runtime = { pendingAnswers: [] };
  const search = await executeTool(
    state,
    'search_apartments',
    { price: 15000, period: 1, types: [], move_in_date: '28-12-2026' },
    runtime,
  );
  assert.deepEqual(state.types, [10, 11]);
  assert.ok((search.apartments || []).length >= 1);
  assert.ok((search.apartments || []).every((row) => /single|ensuite/i.test(String(row.apartment?.type || ''))));
  const min = await executeTool(state, 'get_min_price', { types: [] }, runtime);
  assert.equal(min.error, undefined);
  assert.ok(Number(min.min_price) > 0);
});

test('postponed threshold and unit availability fit', () => {
  assert.equal(computePostponedFromDate(new Date(2026, 11, 17)), '2027-04-18');
  assert.equal(isPostponedMoveIn('15-05-2027', '2027-04-18'), true);
  assert.equal(isPostponedMoveIn('15-03-2027', '2027-04-18'), false);
  assert.equal(isPostponedMoveIn('18-04-2027', '2027-04-18'), false);
  assert.equal(isPostponedMoveIn('19-04-2027', '2027-04-18'), true);
  assert.equal(unitFitsMoveIn('2026-11-30', '23-11-2026').fits, false);
  assert.equal(unitFitsMoveIn('2026-11-20', '23-11-2026').fits, true);
  assert.equal(unitFitsMoveIn('', '23-11-2026').known, false);
});

test('unit in catalog blocks postponed auto-route on same turn', () => {
  setApartmentsCache(
    [
      {
        uid: '72',
        unitNumber: '72.1',
        title: 'Single Room 72.1',
        area: 'HKU',
        type: 'Single room',
        availableFrom: 'November',
        price: 9520,
        priceVariants: [{ period: '3-5 months', price: '10320' }],
        priceUnit: 'month',
        rentType: 'R2R',
        category: 'A',
        link: 'https://colife.hk/x',
      },
    ],
    2,
  );
  const state = createDialogState();
  state.extras.portalId = 2;
  state.extras.postponedFromDate = '2027-04-01';
  state.unitNumber = '72.1';
  ensureUnitCatalogLookup(state);
  applyClientMoveInDate(state, '2027-05-15');
  hydrateClientTurn(state, 'unit 72.1 from 15 May 2027 for 5 months', {
    postponedFromDate: '2027-04-01',
  });
  assert.equal(state.unitLookupStatus, 'found');
  assert.notEqual(state.activeScenario, 'postponed');
  state.period = 5;
  const quote = buildUnitQuote(state, ensureUnitCatalogLookup(state));
  assert.equal(quote.priceForPeriod, 10320);
});

test('unit number in text blocks postponed even when catalog miss', () => {
  setApartmentsCache([], 2);
  const state = createDialogState();
  state.extras.portalId = 2;
  state.extras.postponedFromDate = '2027-04-01';
  applyClientMoveInDate(state, '2027-05-15');
  hydrateClientTurn(state, 'I want unit 66.3 from 15 May 2027 for 5 months', {
    postponedFromDate: '2027-04-01',
  });
  assert.equal(state.unitNumber, '66.3');
  assert.notEqual(state.unitLookupStatus, 'found');
  assert.notEqual(state.activeScenario, 'postponed');
});

test('vacancies and cooperation route to non_target in hydrate', () => {
  const state = createDialogState();
  hydrateClientTurn(state, 'Hello, any job vacancies?');
  assert.equal(state.activeScenario, 'non_target');
  assert.equal(state.category, 'non_target');
  const job = createDialogState();
  hydrateClientTurn(job, 'hello please can you send me open vacations?');
  assert.equal(job.activeScenario, 'non_target');
  assert.equal(job.category, 'non_target');
});

test('short_term routes when allowed for HK', () => {
  const blocked = createDialogState();
  blocked.extras.allowedScenarios = ['postponed', 'sharing', 'non_target'];
  const blockedAct = activateScenario(blocked, 'short_term', blocked.extras.allowedScenarios);
  assert.equal(blockedAct.ok, false);

  const allowed = createDialogState();
  allowed.extras.allowedScenarios = ['postponed', 'sharing', 'short_term', 'non_target'];
  const ok = activateScenario(allowed, 'short_term', allowed.extras.allowedScenarios);
  assert.equal(ok.ok, true);
  assert.equal(allowed.activeScenario, 'short_term');
});

test('tenant breakage routes to non_target and leave is allowed', async () => {
  const state = createDialogState();
  hydrateClientTurn(state, 'Я уже живу в вашей квартире, поломка — течёт вода');
  assert.equal(state.activeScenario, 'non_target');
  assert.equal(state.category, 'non_target');
  assert.equal(state.extras.tenantIssue, true);
  assert.equal(state.extras.routedByCode, true);
  assert.equal(handoffSearchGate(state), null);
  const runtime = {
    pendingAnswers: ['Спасибо за обращение, хорошего дня!'],
    pendingHandoff: null,
  };
  const leave = await executeTool(state, 'leave_chat', { reason: 'tenant_cs' }, runtime);
  assert.equal(leave.left, true);
});

test('tenant intent from extract routes non_target', () => {
  const state = createDialogState();
  hydrateClientTurn(state, 'Я уже живу в вашей квартире, поломка — течёт вода');
  assert.equal(state.extras.leadIntent, 'tenant');
  assert.equal(state.activeScenario, 'non_target');
  assert.equal(state.extras.tenantIssue, true);
});

test('May move-in before sharing routes postponed', () => {
  const state = createDialogState();
  state.extras.postponedFromDate = '2027-04-01';
  applyClientMoveInDate(state, '2027-05-15');
  hydrateClientTurn(state, 'Need a master-room from 15 May 2027', {
    postponedFromDate: '2027-04-01',
  });
  assert.equal(state.activeScenario, 'postponed');
  assert.notEqual(state.activeScenario, 'sharing');
});

test('postponed step6: нет keeps far date, да exits to main', () => {
  const keep = createDialogState();
  keep.activeScenario = 'postponed';
  keep.category = 'postponed';
  keep.routingMoveInDate = '20-05-2027';
  keep.extras.postponedFromDate = '2027-04-19';
  keep.extras.postponedNoticeSent = true;
  hydrateClientTurn(keep, 'нет', { postponedFromDate: '2027-04-19' });
  assert.equal(keep.extras.postponedKeepFar, true);
  assert.equal(keep.activeScenario, 'postponed');

  const earlier = createDialogState();
  earlier.activeScenario = 'postponed';
  earlier.category = 'postponed';
  earlier.routingMoveInDate = '20-05-2027';
  earlier.extras.postponedFromDate = '2027-04-19';
  earlier.extras.postponedNoticeSent = true;
  hydrateClientTurn(earlier, 'да', { postponedFromDate: '2027-04-19' });
  assert.equal(earlier.extras.postponedEarlierOk, true);
  assert.equal(earlier.activeScenario, null);
  assert.equal(earlier.routingMoveInDate, null);
  assert.equal(earlier.savedMoveInDate, null);
});

test('unit parser ignores stay fractions and dotted dates', () => {
  assert.equal(extractUnitNumber('3.5 months budget 15000'), null);
  assert.equal(extractUnitNumber('Looking from 15.01 for a single room'), null);
  assert.equal(extractUnitNumber('i want 66.3 next week'), '66.3');
  assert.equal(extractUnitNumber('unit 17'), '17');
  assert.equal(extractUnitNumber('Interested in unit 42.2'), '42.2');
  assert.equal(extractUnitNumber('interested in the $8400 property'), null);
});

test('listing price is not looked up as a unit', async () => {
  const state = createDialogState();
  state.extras.portalId = 2;
  state.transcript = ['User: interested in the listing that i commented on the $8400 property'];
  const miss = await executeTool(state, 'get_apartment_by_unit_number', { unitNumber: '8400' }, { pendingAnswers: [] });
  assert.equal(miss.error, 'unit_not_named');
  assert.equal(state.unitNumber, null);
  assert.equal(state.unitLookupStatus, null);
});

test('listing hint reads unit number or catalog link', () => {
  assert.equal(textHasListingHint('Where is this?'), false);
  assert.equal(textHasListingHint('unit 17'), true);
  assert.equal(textHasListingHint('https://colife.hk/catalog'), true);
  assert.equal(textHasListingHint('https://colife.ae/tproduct/1-2'), true);
});

test('tenant breakage is not a new rental lead', () => {
  const state = createDialogState();
  hydrateClientTurn(state, 'I already live here and the aircon is broken');
  assert.equal(state.extras.leadIntent, 'tenant');
  assert.equal(state.extras.tenantIssue, true);
});

test('bare greeting and RU type titles in prepareClientAnswer', () => {
  const open = createDialogState();
  applyClientIntent(open, clientIntentTestStandIn('привет'));
  assert.equal(needsOpeningGreeting(open, 'привет'), true);
  applyClientIntent(open, { greeting_only: false });
  open.extras.leadIntent = 'rental';
  assert.equal(needsOpeningGreeting(open, 'ищу квартиру'), true);
  open.routingMoveInDate = '01-01-2027';
  assert.equal(needsOpeningGreeting(open, 'ищу квартиру'), true);
  assert.equal(
    greetingIntroOnly('Здравствуйте! Спасибо, что обратились в Colife! 😊 Когда вы планируете заехать?'),
    'Здравствуйте! Спасибо, что обратились в Colife! 😊',
  );
  assert.equal(
    greetingIntroOnly('你好！多謝聯絡 Colife Hong Kong！😊 請問你計劃幾時入住，租幾耐？'),
    '你好！多謝聯絡 Colife Hong Kong！😊',
  );
  assert.equal(
    mergeOpeningGreeting('Здравствуйте! Спасибо!', 'Минимальный срок — 30 дней. Подходит?'),
    'Здравствуйте! Спасибо!\n\nМинимальный срок — 30 дней. Подходит?',
  );
  assert.equal(
    mergeOpeningGreeting('Здравствуйте! Спасибо!', 'Здравствуйте! Спасибо!\n\nУже с intro'),
    'Здравствуйте! Спасибо!\n\nУже с intro',
  );
  assert.equal(
    mergeOpeningGreeting(
      'Hello! Thank you for contacting Colife Hong Kong! 😊',
      'Hello! To help you find the best accommodation, could you tell me your move-in date?',
    ),
    'Hello! Thank you for contacting Colife Hong Kong! 😊\n\nTo help you find the best accommodation, could you tell me your move-in date?',
  );
  assert.equal(stripLeadingGreetingOpener('Hello! To help you'), 'To help you');
  assert.equal(stripLeadingGreetingOpener('Hi there! When would you like to move in?'), 'When would you like to move in?');
  assert.equal(
    stripLeadingGreetingOpener('Hello! I\'m your Colife Hong Kong assistant. To help you find the right apartment, could you please tell me your planned move-in date?'),
    'To help you find the right apartment, could you please tell me your planned move-in date?',
  );
  assert.equal(
    mergeOpeningGreeting(
      'Hello! Thank you for contacting Colife Hong Kong! 😊',
      'Hello! I\'m your Colife Hong Kong assistant. To help you find the right apartment, could you please tell me your planned move-in date and how long you intend to stay?',
    ),
    'Hello! Thank you for contacting Colife Hong Kong! 😊\n\nTo help you find the right apartment, could you please tell me your planned move-in date and how long you intend to stay?',
  );
  assert.equal(
    mergeOpeningGreeting(
      'Hello! Thank you for contacting Colife Hong Kong! 😊',
      'Thank you for contacting Colife Hong Kong! When are you planning to move in?',
    ),
    'Hello! Thank you for contacting Colife Hong Kong! 😊\n\nWhen are you planning to move in?',
  );
  assert.equal(
    mergeOpeningGreeting(
      'Hello! Thank you for contacting Colife Hong Kong! 😊',
      'Welcome to Colife Hong Kong! When are you planning to move in?',
    ),
    'Hello! Thank you for contacting Colife Hong Kong! 😊\n\nWhen are you planning to move in?',
  );
  assert.equal(
    mergeOpeningGreeting(
      'Hello! Thank you for contacting Colife Hong Kong! 😊',
      'Hello! Thank you for contacting Colife Hong Kong! 😊 When are you planning to move in, and for how long?',
    ),
    'Hello! Thank you for contacting Colife Hong Kong! 😊 When are you planning to move in, and for how long?',
  );
  assert.equal(
    mergeOpeningGreeting(
      '你好！多謝聯絡 Colife Hong Kong！😊',
      '你好！我哋提供香港島嘅公寓同房。請問你打算幾時入住？',
    ),
    '你好！多謝聯絡 Colife Hong Kong！😊\n\n我哋提供香港島嘅公寓同房。請問你打算幾時入住？',
  );
  assert.equal(
    mergeOpeningGreeting(
      '你好！多謝聯絡 Colife Hong Kong！😊',
      '你好！我係 Colife 助手。請問你計劃幾時入住？',
    ),
    '你好！多謝聯絡 Colife Hong Kong！😊\n\n請問你計劃幾時入住？',
  );
  assert.equal(
    mergeOpeningGreeting('Здравствуйте! Спасибо!', 'Здравствуйте! Подскажите дату заезда?'),
    'Здравствуйте! Спасибо!\n\nПодскажите дату заезда?',
  );
  assert.equal(
    mergeOpeningGreeting(
      'Здравствуйте! Спасибо, что обратились в Colife Hong Kong! 😊',
      'Здравствуйте! Я ассистент Colife. Когда планируете заезд?',
    ),
    'Здравствуйте! Спасибо, что обратились в Colife Hong Kong! 😊\n\nКогда планируете заезд?',
  );
  assert.equal(
    mergeOpeningGreeting(
      'Hello! This is Colife Dubai manager.',
      'Hello! This is Colife Dubai manager. When are you planning to move in?',
    ),
    'Hello! This is Colife Dubai manager. When are you planning to move in?',
  );
  const out = prepareClientAnswer(
    'Single Room in Kennedy Town looks good. Ensuite Room too?',
    'ru',
  );
  assert.match(out, /личная комната/i);
  assert.match(out, /комната с санузлом/i);
  assert.doesNotMatch(out, /Single Room/i);
});

test('на 2 недели is short_term even with room request', () => {
  const state = createDialogState();
  hydrateClientTurn(state, 'ищу комнату на 2 недели, заезжаю послезавтра', {
    postponedFromDate: '2027-04-18',
  });
  assert.equal(state.activeScenario, 'short_term');
  assert.equal(state.apartmentType, 'room');
  assert.equal(state.period, 0.5);
  assert.equal(needsOpeningGreeting(state, 'ищу комнату на 2 недели, заезжаю послезавтра'), false);
});

test('short_term yes keeps room type and exits to sharing', () => {
  const state = createDialogState();
  hydrateClientTurn(state, 'ищу комнату на 2 недели, заезжаю послезавтра', {
    postponedFromDate: '2027-04-18',
  });
  assert.equal(state.activeScenario, 'short_term');
  assert.equal(state.apartmentType, 'room');
  state.activeScenario = 'short_term';
  state.category = 'short_term';
  hydrateClientTurn(state, 'да', { postponedFromDate: '2027-04-18' });
  assert.equal(state.period, 1);
  assert.equal(state.apartmentType, 'room');
  assert.equal(state.activeScenario, 'sharing');
  assert.equal(state.category, 'sharing');
  assert.equal(state.extras.shortTermAccepted, true);
  assert.equal(state.extras.shortTermNoticeSent, true);
  hydrateClientTurn(state, '17000', { postponedFromDate: '2027-04-18' });
  assert.notEqual(state.activeScenario, 'short_term');
  assert.equal(state.budget, 17000);
});

test('short_term accepts Yes I am and does not keep period 0.5', () => {
  const state = createDialogState();
  hydrateClientTurn(state, 'Well, for now I am looking for 2 weeks, but if is good deal I can do it for few months', {
    postponedFromDate: '2027-04-24',
  });
  assert.equal(state.activeScenario, 'short_term');
  assert.equal(state.period, 0.5);
  hydrateClientTurn(state, 'Yes I am', { postponedFromDate: '2027-04-24' });
  assert.equal(state.extras.shortTermAccepted, true);
  assert.equal(state.period, 1);
  assert.notEqual(state.activeScenario, 'short_term');
  hydrateClientTurn(state, 'Up to 10,000 HKD would be great', { postponedFromDate: '2027-04-24' });
  assert.equal(state.period, 1);
  assert.notEqual(state.activeScenario, 'short_term');
  hydrateClientTurn(state, 'Of course apartment will be better, but not sure if fits to my budget', {
    postponedFromDate: '2027-04-24',
  });
  assert.equal(state.extras.shortTermAccepted, true);
  assert.equal(state.period, 1);
  assert.notEqual(state.activeScenario, 'short_term');
});

test('short_term restore accepts Yes after notice even if 2 weeks turn was not persisted', async () => {
  const state = createDialogState();
  state.extras.botDbId = 2;
  state.extras.portalId = 2;
  state.extras.allowedScenarios = ['postponed', 'sharing', 'short_term', 'non_target'];
  state.category = 'supertarget';
  state.transcript = [
    'User: Yes I am',
    'Bot: What is your monthly budget and preferred housing type (entire apartment or a room)?',
    'User: Up to 10,000 HKD would be great',
    'Bot: The minimum stay at Colife Hong Kong is 30 days. Are you open to staying 30 days or longer?',
    'User: Give me some options and we go from there',
    'Bot: The minimum stay at Colife Hong Kong is 30 days. Are you open to staying 30 days or longer?',
    'User: Yes\nApartment and room too, give me both options',
  ];
  const { applyPersistedQualifyFilters } = await import('../lib/analytics.js');
  applyPersistedQualifyFilters(state, { filters: { shortTermNoticeSent: true, shortTermAccepted: true, period: 1 } });
  hydrateClientTranscript(state);
  assert.equal(state.extras.shortTermNoticeSent, true);
  assert.equal(state.extras.shortTermAccepted, true);
  assert.equal(state.period, 1);
  assert.notEqual(state.activeScenario, 'short_term');
});

test('short_term not re-routed after accept when transcript has weeks', () => {
  const state = createDialogState();
  hydrateClientTurn(state, 'ищу комнату на 2 недели, заезжаю послезавтра', {
    postponedFromDate: '2027-04-18',
  });
  hydrateClientTurn(state, 'да', { postponedFromDate: '2027-04-18' });
  hydrateClientTurn(state, 'на месяц', { postponedFromDate: '2027-04-18' });
  assert.equal(state.extras.shortTermAccepted, true);
  assert.notEqual(state.activeScenario, 'short_term');
  hydrateClientTurn(state, 'комнату', { postponedFromDate: '2027-04-18' });
  hydrateClientTurn(state, '17000', { postponedFromDate: '2027-04-18' });
  assert.notEqual(state.activeScenario, 'short_term');
  assert.equal(state.period, 1);
});

test('room type still set when short_term already active', () => {
  const state = createDialogState();
  state.activeScenario = 'short_term';
  state.category = 'short_term';
  hydrateClientTurn(state, 'ищу комнату на 2 недели, заезжаю послезавтра', {
    postponedFromDate: '2027-04-18',
  });
  assert.equal(state.apartmentType, 'room');
});

test('ищу квартиру sets whole-apartment type and skips room ask', () => {
  const state = createDialogState();
  hydrateClientTurn(state, 'привет! ищу квартиру');
  assert.equal(state.apartmentType, 'apartment');
  hydrateClientTurn(state, 'через 2 недели на 3 месяца', {
    postponedFromDate: '2027-04-01',
  });
  assert.equal(state.period, 3);
  assert.notEqual(state.activeScenario, 'postponed');
  hydrateClientTurn(state, 'квартиру');
  assert.equal(state.apartmentType, 'apartment');
});

test('generic apartment intent stays apartment when search pool is studio–3BR', () => {
  const state = createDialogState();
  state.apartmentType = 'apartment';
  state.types = [0, 1, 2, 3];
  enrichStateForLeave(state);
  assert.equal(state.apartmentType, 'apartment');
  assert.equal(resolveApartmentType(state), 'apartment');

  state.types = [0];
  state.activeScenario = 'out_of_budget';
  assert.equal(resolveApartmentType(state), 'studio');
});

test('HK single/ensuite/room routes to sharing catalog search', async () => {
  const state = createDialogState();
  state.extras.botDbId = 0;
  hydrateClientTurn(state, 'single room next week budget 12000', {
    postponedFromDate: '2027-04-18',
  });
  assert.equal(state.activeScenario, 'sharing');
  assert.equal(state.apartmentType, 'single_room');
  assert.deepEqual(state.types, [10]);
  const activated = await executeTool(state, 'activate_scenario', { scenario: 'sharing' }, {
    pendingAnswers: [],
    pendingHandoff: null,
  });
  assert.equal(activated.ok, true);
  assert.equal(activated.activeScenario, 'sharing');
});

test('clampToOneQuestion keeps a single ask', () => {
  const multi =
    'To help me find options, could you please tell me:\n1. When are you planning to move in?\n2. What type of apartment?\n3. What is your budget?';
  const clamped = clampToOneQuestion(multi);
  assert.equal((clamped.match(/[?？]/g) || []).length, 1);
  assert.equal(/\n\s*2[\).:]/.test(clamped), false);
});

test('prepareClientAnswer keeps three catalog options and the confirm question', () => {
  const raw = [
    'Here are options based on what you already shared:',
    '1. Single Room A, From 21 December, 10400 HKD',
    'https://colife.hk/tproduct/1-a',
    '2. Single Room B, From 29 December, 10400 HKD',
    'https://colife.hk/tproduct/2-b',
    '3. Single Room C, From 2 January, 9800 HKD',
    'https://colife.hk/tproduct/3-c',
    '',
    'Move-in: 31-12-2026. Price: 9800–10400 HKD',
    'Does this work for you?',
  ].join('\n');
  const prepared = prepareClientAnswer(raw, 'en');
  assert.match(prepared, /\n3\. Single Room C/);
  assert.match(prepared, /tproduct\/3-c/);
  assert.match(prepared, /Does this work for you\?/);
  const captioned = prepareClientAnswer([
    'I can offer an option above your budget. Below are the price and a short description. How does this option look to you?',
    'I can offer an option with a different move-in date — 08-01-2027. Below are the date, price and a short description. How does this option look to you?',
    '1. Unit 63, 3BR Apartment, Tai Koo, 34900 HKD',
    'https://colife.hk/tproduct/909047085613-3br-apartment-nan-fung-sun-chuen-tai-koo',
    'How does this option look to you?',
  ].join('\n'), 'en');
  assert.match(captioned, /Unit 63/);
  assert.match(captioned, /tproduct\/909047085613/);
});

test('prepareClientAnswer allows up to two qualify asks', () => {
  const multi =
    'To help me find options, could you please tell me:\n1. When are you planning to move in?\n2. What type of apartment?\n3. What is your budget?';
  const two = clampToMaxQuestions(multi, 2);
  assert.equal((two.match(/[?？]/g) || []).length, 2);
  assert.match(two, /1\.\s*When/);
  assert.match(two, /2\.\s*What type/);
  assert.doesNotMatch(two, /3\.\s*What is your budget/);
  const prepared = prepareClientAnswer(multi);
  assert.equal((prepared.match(/[?？]/g) || []).length, 2);
  const compound =
    'Когда планируете заехать и на какой срок? Какой тип жилья и бюджет в месяц?';
  assert.equal((prepareClientAnswer(compound).match(/[?？]/g) || []).length, 2);
});

test('change area and more-options after empty search clear sticky area', () => {
  const state = createDialogState();
  state.area = ['Central'];
  hydrateClientTurn(state, 'Change the area');
  assert.deepEqual(state.area, []);

  state.area = ['Central'];
  state.extras.lastSearchNotFound = true;
  hydrateClientTurn(state, 'Can you send me more options for under $10000');
  assert.deepEqual(state.area, []);
});

test('usd budget converts to HKD and tools keep the converted amount', async () => {
  const state = createDialogState();
  state.extras.sandbox = true;
  state.extras.currency = 'HKD';
  state.extras.portalId = 2;
  state.transcript = ['User: 1,000 usd it can be really small'];
  state.routingMoveInDate = '15-01-2027';
  state.savedMoveInDate = '15-01-2027';
  state.period = 6;
  state.apartmentType = 'room';
  hydrateClientTurn(state, '1,000 usd it can be really small');
  assert.equal(state.budget, 7800);
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  await executeTool(
    state,
    'qualify_lead',
    {
      category: 'out_of_budget',
      budget: 9200,
      reason: 'Client budget is 1000 USD (~7800 HKD)',
    },
    runtime,
  );
  assert.equal(state.budget, 7800);
  await executeTool(
    state,
    'search_apartments',
    { price: 1000, period: 6, types: [10, 11], move_in_date: '15-01-2027' },
    runtime,
  );
  assert.equal(state.budget, 7800);
});

test('sharing below catalog min routes to out_of_budget', () => {
  setApartmentsCache(
    [
      {
        uid: '31',
        apartmentId: 31,
        title: 'Single Room Sai Ying Pun',
        link: 'https://colife.hk/tproduct/31',
        area: 'Sai Ying Pun',
        type: 'Single room',
        rentType: 'R2R',
        category: 'A',
        price: 9920,
        priceVariants: [{ period: '1 month', price: '9920' }],
        availableFrom: 'December',
      },
    ],
    2,
  );
  const state = createDialogState();
  state.extras.portalId = 2;
  applyClientMoveInDate(state, '2027-01-01');
  hydrateClientTurn(state, 'I need a room beginning of January for 3 months under 5000 HKD');
  assert.equal(state.category, 'out_of_budget');
  assert.equal(state.activeScenario, 'out_of_budget');
});

test('sharing with no in-budget rooms on the move-in date routes to out_of_budget', () => {
  setApartmentsCache(
    [
      {
        uid: '32',
        apartmentId: 32,
        title: 'Single Room Sai Ying Pun',
        link: 'https://colife.hk/tproduct/32',
        area: 'Sai Ying Pun',
        type: 'Single room',
        rentType: 'R2R',
        category: 'A',
        price: 9920,
        priceVariants: [{ period: '1 month', price: '9920' }],
        availableFrom: 'December',
      },
    ],
    2,
  );
  const state = createDialogState();
  state.extras.portalId = 2;
  applyClientMoveInDate(state, '2027-01-20');
  hydrateClientTurn(state, 'I need a room from 20 January for 3 months under 10000 HKD');
  assert.equal(state.category, 'out_of_budget');
  assert.equal(state.activeScenario, 'out_of_budget');
});

test('short_term accepts Yes I can and I can do 30 days', () => {
  const state = createDialogState();
  hydrateClientTurn(state, 'looking for 2 weeks', { postponedFromDate: '2027-04-24' });
  assert.equal(state.activeScenario, 'short_term');
  hydrateClientTurn(state, 'Yes I can', { postponedFromDate: '2027-04-24' });
  assert.equal(state.extras.shortTermAccepted, true);
  assert.equal(state.period, 1);
  assert.notEqual(state.activeScenario, 'short_term');

  const days = createDialogState();
  hydrateClientTurn(days, 'looking for 2 weeks', { postponedFromDate: '2027-04-24' });
  hydrateClientTurn(days, 'I can do 30 days', { postponedFromDate: '2027-04-24' });
  assert.equal(days.extras.shortTermAccepted, true);
  assert.equal(days.period, 1);
});

test('apartment and room too does not collapse type to room', () => {
  const state = createDialogState();
  hydrateClientTurn(state, 'Of course apartment will be better, but not sure if fits to my budget');
  assert.equal(state.apartmentType, 'apartment');
  hydrateClientTurn(state, 'Yes\nApartment and room too, give me both options');
  assert.equal(state.extras.housingBoth, true);
  assert.equal(state.apartmentType, 'apartment');
  assert.notEqual(state.activeScenario, 'sharing');
});

test('saved move-in from turn meta survives an unparsed client phrase', async () => {
  const { applyPersistedQualifyFilters, qualifyFiltersFromState } = await import('../lib/analytics.js');
  const state = createDialogState();
  applyPersistedQualifyFilters(state, { filters: { routingMoveInDate: '31-12-2026' } });
  state.transcript = ['User: around the holidays sometime'];
  hydrateClientTranscript(state);
  assert.equal(state.routingMoveInDate, '31-12-2026');
  assert.equal(state.savedMoveInDate, '31-12-2026');
  assert.equal(qualifyFiltersFromState(state).routingMoveInDate, '31-12-2026');
});

test('saved marketing move-in flag survives turn restore', async () => {
  const { applyPersistedQualifyFilters, qualifyFiltersFromState } = await import('../lib/analytics.js');
  const state = createDialogState();
  state.extras.marketingScenario = 'christmas';
  state.extras.marketingMoveIn = true;
  const restored = createDialogState();
  applyPersistedQualifyFilters(restored, { filters: qualifyFiltersFromState(state) });
  assert.equal(restored.extras.marketingScenario, 'christmas');
  assert.equal(restored.extras.marketingMoveIn, true);
});

test('second bare reject after offer feedback asks the next pack', () => {
  const state = createDialogState();
  state.shownLinks = ['https://colife.hk/tproduct/1'];
  hydrateClientTurn(state, 'нет');
  assert.equal(state.extras.awaitingOfferFeedback, true);
  assert.equal(state.extras.offerFeedbackDone, false);
  hydrateClientTurn(state, 'нет');
  assert.equal(state.extras.offerFeedbackDone, true);
  assert.equal(state.extras.awaitingOfferFeedback, false);
});

test('OOB ladder flags survive turn restore', async () => {
  const { applyPersistedQualifyFilters, qualifyFiltersFromState } = await import('../lib/analytics.js');
  const state = createDialogState();
  state.extras.oobStayConsidered = true;
  state.extras.oobAreaDropped = true;
  state.extras.oobRoomsOffered = true;
  state.extras.oobTypeFloor = 1;
  state.extras.offerFeedbackDone = true;
  state.extras.lastOfferRejected = true;
  const restored = createDialogState();
  applyPersistedQualifyFilters(restored, { filters: qualifyFiltersFromState(state) });
  assert.equal(restored.extras.oobStayConsidered, true);
  assert.equal(restored.extras.oobAreaDropped, true);
  assert.equal(restored.extras.oobRoomsOffered, true);
  assert.equal(restored.extras.oobTypeFloor, 1);
  assert.equal(restored.extras.offerFeedbackDone, true);
  assert.equal(restored.extras.lastOfferRejected, true);
});

test('restore strips BBCode tails from shownLinks', async () => {
  const { applyPersistedQualifyFilters, qualifyFiltersFromState, bucketEscalateReason } = await import('../lib/analytics.js');
  const state = createDialogState();
  state.shownLinks = [
    'https://colife.hk/tproduct/152[/url]',
    'https://colife.hk/tproduct/152',
  ];
  const filters = qualifyFiltersFromState(state);
  assert.deepEqual(filters.shownLinks, ['https://colife.hk/tproduct/152']);
  const restored = createDialogState();
  applyPersistedQualifyFilters(restored, {
    filters: { shownLinks: ['https://colife.hk/tproduct/99[/url]'] },
  });
  assert.deepEqual(restored.shownLinks, ['https://colife.hk/tproduct/99']);
  assert.equal(bucketEscalateReason('staff_pickup'), 'staff');
  assert.equal(bucketEscalateReason('staff_message'), 'staff');
  assert.equal(bucketEscalateReason('empty_reply'), 'rule');
});

test('postponed restore lifts notice flag after category already changed', () => {
  const state = createDialogState();
  state.category = 'supertarget';
  state.activeScenario = null;
  state.routingMoveInDate = '20-05-2027';
  state.extras.postponedFromDate = '2027-04-19';
  state.transcript = [
    'User: Need a studio from 20 May 2027',
    'Bot: Booking becomes available 2–3 weeks before move-in. Can you move in before 19 April 2027?',
    'User: да',
  ];
  hydrateClientTranscript(state);
  assert.equal(state.extras.postponedNoticeSent, true);
  assert.equal(state.extras.postponedEarlierOk, true);
  assert.notEqual(state.activeScenario, 'postponed');
});

test('HK allowed scenarios skip urgent_move_in and route corporate', () => {
  const hk = ['postponed', 'sharing', 'short_term', 'private_apartment', 'corporate_accommodation', 'out_of_budget', 'non_target'];
  const urgent = createDialogState();
  urgent.extras.allowedScenarios = hk;
  applyClientMoveInDate(urgent, isoToday());
  hydrateClientTurn(urgent, 'Need to move in today', { allowedScenarios: hk });
  assert.notEqual(urgent.activeScenario, 'urgent_move_in');

  const corp = createDialogState();
  corp.extras.allowedScenarios = hk;
  hydrateClientTurn(corp, 'We need corporate accommodation for 4 employees', { allowedScenarios: hk });
  assert.equal(corp.activeScenario, 'corporate_accommodation');
  assert.equal(corp.category, 'corporate_accommodation');
});

test('accepting the out-of-budget sharing ask switches to room search', () => {
  const state = createDialogState();
  state.activeScenario = 'out_of_budget';
  state.category = 'out_of_budget';
  state.apartmentType = '3_bedroom';
  state.types = [3];
  state.budget = 8000;
  state.period = 3;
  state.routingMoveInDate = '15-01-2027';
  state.extras.oobSharingAsked = true;
  hydrateClientTurn(state, 'yes', {
    allowedScenarios: ['sharing', 'out_of_budget', 'private_apartment'],
  });
  assert.equal(state.extras.oobSharingAccepted, true);
  assert.equal(state.activeScenario, 'sharing');
  assert.equal(state.apartmentType, 'room');
  assert.deepEqual(state.types, [10, 11]);
  assert.equal(state.budget, 8000);
});

test('unknown admin tool without a handler is rejected', async () => {
  assert.equal(hasToolHandler('make_answer'), true);
  assert.equal(hasToolHandler('custom_lookup'), false);
  const result = await executeTool(createDialogState(), 'custom_lookup', {}, {
    pendingAnswers: [],
    pendingHandoff: null,
  });
  assert.equal(result.error, 'tool_handler_missing:custom_lookup');
});
