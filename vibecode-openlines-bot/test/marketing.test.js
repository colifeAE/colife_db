import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clientNamedOwnMoveIn,
  marketingKeywordHit,
  marketingMoveInWindow,
  marketingScenarioActiveOn,
  parseMarketingScenario,
} from '../lib/marketing.js';

const BODY = [
  'Keywords: Christmas, Xmas, Рождество',
  'Active from: 2026-12-01',
  'Active to: 2026-12-31',
  'Move-in: today..2026-12-31',
  '',
  '# christmas',
  '',
  'Offer 20% off the first month.',
].join('\n');

test('marketing scenario header is parsed from the admin body', () => {
  const parsed = parseMarketingScenario(BODY);
  assert.deepEqual(parsed?.keywords, ['Christmas', 'Xmas', 'Рождество']);
  assert.equal(parsed?.activeFrom, '2026-12-01');
  assert.equal(parsed?.activeTo, '2026-12-31');
  assert.equal(parsed?.moveInStart, 'today');
  assert.equal(parsed?.moveInEnd, '2026-12-31');
  assert.equal(parseMarketingScenario('# christmas\nOffer 20%'), null);
});

test('marketing keywords match the opening client text', () => {
  assert.equal(marketingKeywordHit('Christmas', ['Christmas', 'Xmas']), true);
  assert.equal(marketingKeywordHit('around Christmas please', ['Christmas']), true);
  assert.equal(marketingKeywordHit('Рождество', ['Рождество']), true);
  assert.equal(marketingKeywordHit('hello', ['Christmas']), false);
});

test('marketing move-in window comes from the scenario fields', () => {
  const parsed = parseMarketingScenario(BODY);
  const scenario = { name: 'christmas', body: BODY, ...parsed };
  assert.equal(marketingScenarioActiveOn(scenario, '2026-12-28'), true);
  assert.equal(marketingScenarioActiveOn(scenario, '2027-01-01'), false);
  const window = marketingMoveInWindow(scenario, 'Christmas', new Date(2026, 11, 28));
  assert.equal(window?.moveInDate, '28-12-2026');
  assert.equal(window?.moveInWindowEnd, '31-12-2026');
  assert.equal(marketingMoveInWindow(scenario, 'christmas\nmarch 2027', new Date(2026, 11, 28)), null);
  assert.equal(clientNamedOwnMoveIn('christmas\nmarch 2027'), true);
  assert.equal(clientNamedOwnMoveIn('Christmas'), false);
  assert.equal(clientNamedOwnMoveIn('around 7/1/2026'), false);
  assert.equal(clientNamedOwnMoveIn('20/12/2027'), true);
  assert.equal(marketingMoveInWindow(scenario, 'Christmas', new Date(2027, 0, 1)), null);
  assert.equal(marketingMoveInWindow(scenario, 'How much for room?', new Date(2026, 11, 30)), null);
  const rolled = marketingMoveInWindow(scenario, 'How much for room?', new Date(2026, 11, 30), true);
  assert.equal(rolled?.moveInDate, '30-12-2026');
  assert.equal(rolled?.moveInWindowEnd, '31-12-2026');
  assert.equal(
    marketingMoveInWindow(scenario, 'christmas\nmarch 2027', new Date(2026, 11, 30), true),
    null,
  );
});
