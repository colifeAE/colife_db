import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  editionPeriodLabel,
  isAvailabilityMark,
  normalizeCatalogProduct,
  resolveAvailableFrom,
  setApartmentsCache,
} from '../lib/catalog.js';
import { convertPriceVariants, getPriceToCheck, moveInDateFromDays } from '../lib/searchApartment.js';
import {
  buildUnitQuote,
  ensureUnitCatalogLookup,
  executeTool,
  findByUnitNumber,
  findCatalogByListedPrice,
  keepBudgetAgainstShownListingPrice,
  shownCatalogQuestionBlocksSearch,
  searchFiltersReady,
  shownCatalogAmountInText,
  shownCatalogHasAmount,
  shownCatalogSavedBudgetInText,
  shownCatalogRepeatedBudgetThisTurn,
  shownCatalogFactsLine,
} from '../lib/tools.js';
import { createDialogState } from '../lib/state.js';
import { shownTypePriceAskAmount } from '../lib/clientIntent.js';
import { coerceTypesForApartmentIntent } from '../lib/types.js';

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const hkSource = { name: 'catalog', rentType: 'R2R', category: 'A', priceUnit: 'month' };
const aeSource = { name: 'catalog', rentType: 'R2R', category: 'A', priceUnit: 'month' };

/**
 * @param {string} name
 * @returns {object}
 */
function loadFixture(name) {
  return JSON.parse(readFileSync(join(fixturesDir, name), 'utf8'));
}

test('HK Period label and AE Contract period both normalize', () => {
  assert.equal(editionPeriodLabel({ Period: '3-5 months' }, hkSource), '3-5 months');
  assert.equal(
    editionPeriodLabel({ 'Contract period': '6 months' }, aeSource),
    '6 months',
  );
  assert.equal(editionPeriodLabel({ price: '10000' }, hkSource), '');
});

test('editions without Period do not fake three identical 1 month rungs', () => {
  const product = {
    uid: 'broken-76',
    title: 'Broken ladder',
    sku: '76',
    url: 'https://colife.hk/x',
    price: '9520',
    mark: 'Now',
    characteristics: [{ title: 'Unit number', value: '76' }],
    editions: [
      { price: '9520', sku: '76' },
      { price: '10320', sku: '76' },
      { price: '8720', sku: '76' },
    ],
  };
  const item = normalizeCatalogProduct(product, hkSource);
  assert.deepEqual(item.priceVariants, [{ period: '1 month', price: '9520' }]);
  assert.equal(getPriceToCheck(convertPriceVariants(item), 1), 9520);
  assert.equal(getPriceToCheck(convertPriceVariants(item), 5), null);
});

test('duplicate Period bands keep the lower price', () => {
  const product = {
    uid: 'dup',
    title: 'Dup',
    sku: '1',
    url: 'https://colife.hk/x',
    price: '10000',
    characteristics: [{ title: 'Unit number', value: '1' }],
    editions: [
      { Period: '1-2 months', price: '12000' },
      { Period: '1-2 months', price: '10000' },
      { Period: '3-5 months', price: '11000' },
    ],
  };
  const item = normalizeCatalogProduct(product, hkSource);
  assert.deepEqual(
    item.priceVariants.map((v) => `${v.period}:${v.price}`),
    ['1-2 months:10000', '3-5 months:11000'],
  );
});

test('promo mark NEW is not availability; date mark wins over characteristics', () => {
  assert.equal(isAvailabilityMark('NEW'), false);
  assert.equal(isAvailabilityMark('From 7 January'), true);
  assert.equal(isAvailabilityMark('November'), true);
  assert.equal(
    resolveAvailableFrom('NEW', { 'Available from': 'Immediately' }),
    'Immediately',
  );
  assert.equal(
    resolveAvailableFrom('From 7 January', { 'Available from': '15 February' }),
    'From 7 January',
  );
});

test('fixture HK 72.1: Period ladder + November mark + 5mo band 10320', () => {
  const product = loadFixture('tilda-hk-72-1.json');
  const item = normalizeCatalogProduct(product, hkSource);
  assert.equal(item.unitNumber, '72.1');
  assert.equal(item.availableFrom, 'November');
  assert.deepEqual(
    item.priceVariants.map((v) => v.period),
    ['1-2 months', '3-5 months', '6-12 months'],
  );
  assert.equal(getPriceToCheck(convertPriceVariants(item), 5), 10320);
  assert.notEqual(getPriceToCheck(convertPriceVariants(item), 5), 8720);
});

test('fixture HK 42.2: mark From 7 January beats characteristics February', () => {
  const product = loadFixture('tilda-hk-42-2.json');
  const item = normalizeCatalogProduct(product, hkSource);
  assert.equal(item.unitNumber, '42.2');
  assert.equal(item.availableFrom, 'From 7 January');
  assert.equal(getPriceToCheck(convertPriceVariants(item), 1), 15400);
  assert.equal(getPriceToCheck(convertPriceVariants(item), 4), 16400);
  assert.equal(getPriceToCheck(convertPriceVariants(item), 8), 14400);
});

test('fixture AE studio: Contract period + NEW falls back to Available from', () => {
  const product = loadFixture('tilda-ae-studio.json');
  const item = normalizeCatalogProduct(product, aeSource);
  assert.equal(item.unitNumber, 'AE-1001');
  assert.equal(item.availableFrom, 'Immediately');
  assert.equal(item.priceVariants[0].period, '1 month');
  assert.equal(getPriceToCheck(convertPriceVariants(item), 6), 6199);
});

test('findByUnitNumber matches exact uid or unit, not uid substring', () => {
  const apartments = [
    { uid: '491004751743', unitNumber: '51.1', sku: '51.1', title: 'Single Room Sands Building', isTest: false },
    { uid: '100', unitNumber: '17.1', sku: '17.1', title: 'Single Room 17.1', isTest: false },
  ];
  assert.equal(findByUnitNumber('17', apartments), null);
  assert.equal(findByUnitNumber('17.1', apartments)?.unitNumber, '17.1');
  assert.equal(findByUnitNumber('51.1', apartments)?.uid, '491004751743');
});

test('ensureUnitCatalogLookup resolves unit before routing; searchFiltersReady', () => {
  const product = loadFixture('tilda-hk-72-1.json');
  const item = normalizeCatalogProduct(product, hkSource);
  setApartmentsCache([item], 2);
  const state = createDialogState();
  state.extras.portalId = 2;
  state.unitNumber = '72.1';
  const found = ensureUnitCatalogLookup(state);
  assert.ok(found);
  assert.equal(state.unitLookupStatus, 'found');
  state.period = 5;
  const quote = buildUnitQuote(state, found);
  assert.equal(quote.priceForPeriod, 10320);
  assert.equal(quote.availableFrom, 'November');

  const stayFlexState = createDialogState();
  stayFlexState.period = 8;
  stayFlexState.extras.emptySearchOffered = { kind: 'period', period: 6 };
  const stayFlexQuote = buildUnitQuote(stayFlexState, {
    unitNumber: '53.2',
    title: 'Single Room, Golden Jubilee House, Causeway Bay',
    link: 'https://colife.hk/tproduct/53-2',
    availableFrom: 'December',
    price: 13500,
    priceUnit: 'month',
    priceVariants: [
      { period: '1-3 months', price: '13500' },
      { period: '4-6 months', price: '14500' },
      { period: '7-12 months', price: '12500' },
    ],
  });
  assert.equal(stayFlexQuote.periodMonths, 6);
  assert.equal(stayFlexQuote.priceForPeriod, 14500);

  const searchState = createDialogState();
  searchState.budget = 12000;
  searchState.period = 3;
  searchState.routingMoveInDate = '15-01-2027';
  assert.equal(searchFiltersReady(searchState), false);
  searchState.types = [10];
  assert.equal(searchFiltersReady(searchState), true);
  searchState.unitLookupStatus = 'found';
  searchState.unitNumber = '72.1';
  assert.equal(searchFiltersReady(searchState), false);
  searchState.unitLookupStatus = null;
  searchState.unitNumber = null;
  searchState.types = [];
  searchState.apartmentType = 'room';
  searchState.activeScenario = 'sharing';
  searchState.category = 'sharing';
  searchState.routingMoveInDate = '15-01-2027';
  assert.equal(searchFiltersReady(searchState), true);
});

test('confirmed catalog unit blocks search_apartments', async () => {
  const product = loadFixture('tilda-hk-72-1.json');
  const item = normalizeCatalogProduct(product, hkSource);
  setApartmentsCache([item], 2);
  const state = createDialogState();
  state.extras.portalId = 2;
  state.unitNumber = '72.1';
  state.unitLookupStatus = 'found';
  state.budget = 12000;
  state.period = 5;
  state.savedMoveInDate = '15-05-2027';
  state.routingMoveInDate = '15-05-2027';
  state.apartmentType = 'room';
  state.types = [11];
  const hit = await executeTool(state, 'search_apartments', { price: 12000, period: 5 }, { pendingAnswers: [] });
  assert.equal(hit.error, 'unit_in_focus');
});

test('housingBoth searches apartment and room pools together', () => {
  const state = createDialogState();
  state.apartmentType = 'apartment';
  state.extras.housingBoth = true;
  assert.deepEqual(coerceTypesForApartmentIntent(state, []), [0, 1, 2, 3, 10, 11]);
});

test('two guests keep Single rooms in sharing and both-options search', () => {
  const coupleRoom = createDialogState();
  coupleRoom.apartmentType = 'room';
  coupleRoom.residents = 'couple';
  coupleRoom.extras.guests = 2;
  assert.deepEqual(coerceTypesForApartmentIntent(coupleRoom, []), [10, 11]);
  const both = createDialogState();
  both.apartmentType = 'apartment';
  both.extras.housingBoth = true;
  both.residents = 'couple';
  both.extras.guests = 2;
  assert.deepEqual(coerceTypesForApartmentIntent(both, []), [0, 1, 2, 3, 10, 11]);
});

test('listed price lookup uses catalog headline and ladder prices', () => {
  setApartmentsCache([
    {
      uid: '8900-miss',
      title: 'Single Room Test',
      type: 'Single room',
      price: 9520,
      priceVariants: [{ period: '1 month', price: '9520' }],
    },
    {
      uid: 'ladder-hit',
      title: 'Ensuite Test',
      type: 'Ensuite room',
      price: 15400,
      priceVariants: [{ period: '6-12 months', price: '14800' }],
    },
  ], 2);
  assert.equal(findCatalogByListedPrice(2, 8900).length, 0);
  assert.equal(findCatalogByListedPrice(2, 14800)[0]?.uid, 'ladder-hit');
});

test('shown catalog price question does not replace the saved client budget', () => {
  setApartmentsCache([
    {
      uid: '328909883953',
      apartmentId: 328909883953,
      title: 'Studio, 21 Mui Fong Street, Sai Ying Pun',
      link: 'https://colife.hk/tproduct/328909883953-studio-21-mui-fong-street-sai-ying-pun',
      type: 'Studio',
      price: 23900,
      priceVariants: [{ period: '6 months', price: '23900' }],
    },
  ], 2);
  const state = createDialogState();
  state.extras.portalId = 2;
  state.budget = 8000;
  state.shownLinks = ['https://colife.hk/tproduct/328909883953-studio-21-mui-fong-street-sai-ying-pun'];
  assert.equal(shownCatalogHasAmount(state, 23900), true);
  assert.equal(shownCatalogAmountInText(state, '$22000 per month?\n23900??'), 23900);
  const extracted = { budget: 23900, listingPrice: null };
  keepBudgetAgainstShownListingPrice(state, extracted, '$23900 per month?');
  assert.equal(extracted.budget, null);
  assert.equal(extracted.listingPrice, 23900);
  const mixedAsk = { budget: 22000, listingPrice: null };
  keepBudgetAgainstShownListingPrice(state, mixedAsk, '$22000 per month?\n23900??');
  assert.equal(mixedAsk.budget, null);
  assert.equal(mixedAsk.listingPrice, 23900);
  const raised = { budget: 23900, listingPrice: null };
  keepBudgetAgainstShownListingPrice(state, raised, 'my budget is 23900');
  assert.equal(raised.budget, 23900);
  assert.equal(shownCatalogSavedBudgetInText(state, '$8000 per month?'), true);
  assert.equal(shownCatalogSavedBudgetInText(state, '$22000 per month?\n23900??'), false);
  state.budget = 10000;
  assert.equal(shownCatalogSavedBudgetInText(state, 'There won\'t be any private options within 10k?'), true);
  state.extras.slotsBeforeQualifyFlex = { budgetValue: 12000 };
  assert.equal(shownCatalogRepeatedBudgetThisTurn(state, 'Too expensive Budget $10000 No Budget HKD10000'), false);
  state.extras.slotsBeforeQualifyFlex = { budgetValue: 10000 };
  assert.equal(shownCatalogRepeatedBudgetThisTurn(state, 'Too expensive Budget $10000 No Budget HKD10000'), true);
  const studioAsk = { budget: 10000, listingPrice: null, types: [0], housingRoom: false, wholeApartment: true, housingBoth: false };
  keepBudgetAgainstShownListingPrice(state, studioAsk, 'These are over my budget\nAny studio at $10000?');
  assert.equal(studioAsk.budget, null);
  assert.deepEqual(studioAsk.types, []);
  assert.equal(shownTypePriceAskAmount('These are over my budget\nAny studio at $10000?'), 10000);
  const roomAsk = {
    budget: 8000,
    listingPrice: null,
    types: [10, 11],
    housingRoom: true,
    wholeApartment: false,
    housingBoth: false,
  };
  keepBudgetAgainstShownListingPrice(
    state,
    roomAsk,
    'Also interested in renting a room too for up to 7.5-8k if that’s possible?',
  );
  assert.equal(roomAsk.budget, 8000);
  assert.deepEqual(roomAsk.types, [10, 11]);
  assert.equal(roomAsk.housingRoom, true);
  state.extras.lastClientText = 'were these shared?';
  assert.equal(shownCatalogQuestionBlocksSearch(state), true);
  state.extras.lastClientText = 'any studio at $10000?';
  state.extras.lastOfferRejected = true;
  assert.equal(shownCatalogQuestionBlocksSearch(state), true);
});

test('get_min_price quotes room and apartment floors when type is still open', async () => {
  const moveIn = moveInDateFromDays(7);
  setApartmentsCache([
    {
      uid: '501',
      apartmentId: 501,
      title: 'Single Room Sai Ying Pun',
      link: 'https://colife.hk/tproduct/501',
      area: 'Sai Ying Pun',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 9120,
      priceVariants: [{ period: '7-12 months', price: '9120' }],
      availableFrom: 'now',
    },
    {
      uid: '502',
      apartmentId: 502,
      title: '2BR Apartment HKU',
      link: 'https://colife.hk/tproduct/502',
      area: 'HKU',
      type: '2BR Apartment',
      rentType: 'R2R',
      category: 'A',
      price: 22400,
      priceVariants: [{ period: '7-12 months', price: '22400' }],
      availableFrom: 'now',
    },
  ], 2);
  const open = createDialogState();
  open.extras.portalId = 2;
  open.period = 12;
  open.routingMoveInDate = moveIn;
  open.savedMoveInDate = moveIn;
  const split = await executeTool(open, 'get_min_price', {}, { pendingAnswers: [] });
  assert.equal(split.min_price, 9120);
  assert.equal(split.room_min_price, 9120);
  assert.equal(split.apartment_min_price, 22400);
  const apartment = createDialogState();
  apartment.extras.portalId = 2;
  apartment.period = 12;
  apartment.apartmentType = 'apartment';
  apartment.routingMoveInDate = moveIn;
  apartment.savedMoveInDate = moveIn;
  const onlyApartment = await executeTool(apartment, 'get_min_price', {}, { pendingAnswers: [] });
  assert.equal(onlyApartment.min_price, 22400);
  assert.equal(onlyApartment.room_min_price, undefined);
  assert.equal(onlyApartment.apartment_min_price, undefined);
});

test('mixed over-budget pack tells the model the apartment floor', async () => {
  const moveIn = moveInDateFromDays(7);
  setApartmentsCache([
    {
      uid: '601',
      apartmentId: 601,
      title: 'Single Room Sai Ying Pun',
      link: 'https://colife.hk/tproduct/601000000001',
      area: 'Sai Ying Pun',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 9120,
      priceVariants: [{ period: '7-12 months', price: '9120' }],
      availableFrom: 'now',
    },
    {
      uid: '603',
      apartmentId: 603,
      title: 'Single Room Kennedy Town',
      link: 'https://colife.hk/tproduct/603000000003',
      area: 'Kennedy Town',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 10350,
      priceVariants: [{ period: '7-12 months', price: '10350' }],
      availableFrom: 'now',
    },
    {
      uid: '604',
      apartmentId: 604,
      title: 'Single Room Kennedy Town 2',
      link: 'https://colife.hk/tproduct/604000000004',
      area: 'Kennedy Town',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 10710,
      priceVariants: [{ period: '7-12 months', price: '10710' }],
      availableFrom: 'now',
    },
    {
      uid: '602',
      apartmentId: 602,
      title: '2BR Apartment HKU',
      link: 'https://colife.hk/tproduct/602000000002',
      area: 'HKU',
      type: '2BR Apartment',
      rentType: 'R2R',
      category: 'A',
      price: 22400,
      priceVariants: [{ period: '7-12 months', price: '22400' }],
      availableFrom: 'now',
    },
  ], 2);
  const state = createDialogState();
  state.extras.portalId = 2;
  state.extras.housingBoth = true;
  state.apartmentType = 'apartment';
  state.budget = 8000;
  state.period = 12;
  state.routingMoveInDate = moveIn;
  state.savedMoveInDate = moveIn;
  const hit = await executeTool(state, 'search_apartments', { exclude_ids: [] }, { pendingAnswers: [] });
  assert.ok((hit.apartments || []).length >= 1);
  assert.equal((hit.apartments || []).every((row) => /single room/i.test(String(row.apartment?.type || ''))), true);
  assert.match(String(hit.agentInstruction || ''), /Apartments start from 22400/);
  assert.match(String(hit.agentInstruction || ''), /Say that apartment floor/);
  assert.match(String(hit.agentInstruction || ''), /catalog type/);
});

test('shown catalog facts name the catalog type of each unit', () => {
  setApartmentsCache([
    {
      uid: '183664527113',
      apartmentId: 183664527113,
      unitNumber: '76.3',
      title: 'Single Room, Grand Fortune Mansion, Kennedy Town',
      link: 'https://colife.hk/tproduct/183664527113-single-room-grand-fortune-mansion-kenned',
      area: 'Kennedy Town',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 10350,
      priceVariants: [{ period: '7-12 months', price: '10350' }],
      availableFrom: 'now',
      text: 'Private room + living room, 1 shared bathroom and kitchen',
    },
  ], 2);
  const state = createDialogState();
  state.extras.portalId = 2;
  state.shownLinks = ['https://colife.hk/tproduct/183664527113-single-room-grand-fortune-mansion-kenned'];
  const line = shownCatalogFactsLine(state);
  assert.match(line, /unit 76\.3 Single room/);
  assert.match(line, /catalog type/);
});
