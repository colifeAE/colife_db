import test from 'node:test';
import assert from 'node:assert/strict';
import { createDialogState } from '../lib/state.js';
import { applyClientMoveInDate, hydrateStateFromText } from '../lib/scenarios.js';
import { executeTool } from '../lib/tools.js';
import {
  calendarMoveInDate,
  resolveClientMoveInDate,
  upcomingClientMoveInDate,
} from '../lib/searchApartment.js';
import {
  extractClientMoveInDate,
  finalizeClientMoveInExtract,
  nearestUpcomingMoveInDate,
  parseMoveInExtractPayload,
  resolveMonthPartMoveInWindow,
  resolveSlashMoveInDate,
  setMoveInExtractTestHook,
} from '../lib/moveInExtract.js';
import { searchMoveInDate } from '../lib/searchApartment.js';
import { warmTestHandbooks } from './helpers.js';

warmTestHandbooks();

test('calendarMoveInDate accepts only calendar days', () => {
  assert.equal(calendarMoveInDate('2027-01-15'), '15-01-2027');
  assert.equal(calendarMoveInDate('15-01-2027'), '15-01-2027');
  assert.equal(calendarMoveInDate('By end of Dec'), null);
  assert.equal(calendarMoveInDate('next week'), null);
});

test('calendarMoveInDate keeps a past day instead of next year', () => {
  const now = new Date();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const iso = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
  const dd = `${String(yesterday.getDate()).padStart(2, '0')}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${yesterday.getFullYear()}`;
  assert.equal(calendarMoveInDate(iso), dd);
  assert.equal(upcomingClientMoveInDate(iso), null);
});

test('applyClientMoveInDate ignores a past calendar day', () => {
  const now = new Date();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const iso = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
  const state = createDialogState();
  applyClientMoveInDate(state, iso);
  assert.equal(state.routingMoveInDate, null);
  assert.equal(state.savedMoveInDate, null);
});

test('parseMoveInExtractPayload reads calendar date or null', () => {
  assert.equal(parseMoveInExtractPayload('{"move_in_date":"2027-01-15"}'), '15-01-2027');
  assert.equal(parseMoveInExtractPayload('note {"move_in_date":null}'), null);
  assert.equal(parseMoveInExtractPayload('{"move_in_date":"soon"}'), null);
  assert.equal(parseMoveInExtractPayload('```json\n{"move_in_date":"2027-01-15"}\n```'), '15-01-2027');
  assert.equal(
    parseMoveInExtractPayload('{"move_in_date":"2026-12-20"}\nCorrected:\n{"move_in_date":"2027-12-20"}'),
    '20-12-2027',
  );
});

test('hydrate does not invent a move-in from client wording', () => {
  const state = createDialogState();
  hydrateStateFromText(state, 'By end of Dec');
  assert.equal(state.routingMoveInDate, null);
  hydrateStateFromText(state, 'Till the end of December? 20% discount');
  assert.equal(state.savedMoveInDate, null);
});

test('hydrate clears a past saved move-in', () => {
  const now = new Date();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const dd = `${String(yesterday.getDate()).padStart(2, '0')}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${yesterday.getFullYear()}`;
  const state = createDialogState();
  state.routingMoveInDate = dd;
  state.savedMoveInDate = dd;
  hydrateStateFromText(state, 'still looking');
  assert.equal(state.routingMoveInDate, null);
  assert.equal(state.savedMoveInDate, null);
});

test('saved move-in wins over last user wording and relative tool date', () => {
  const state = createDialogState();
  applyClientMoveInDate(state, '2027-01-20');
  assert.equal(
    resolveClientMoveInDate(state, 'Till the end of December?', 'next week'),
    '20-01-2027',
  );
});

test('tool date does not fill a missed extract', () => {
  const state = createDialogState();
  assert.equal(resolveClientMoveInDate(state, 'soon', '2027-01-20'), null);
});

test('set_move_in_date writes the saved date and does not invent or replace it', async () => {
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const missed = createDialogState();
  missed.extras.sandbox = true;
  const fill = await executeTool(missed, 'set_move_in_date', { move_in_date: '2027-01-20' }, runtime);
  assert.equal(fill.ok, false);
  assert.equal(missed.routingMoveInDate, null);

  const saved = createDialogState();
  saved.extras.sandbox = true;
  applyClientMoveInDate(saved, '2027-01-20');
  const kept = await executeTool(saved, 'set_move_in_date', { move_in_date: '2027-02-01' }, runtime);
  assert.equal(kept.ok, true);
  assert.equal(saved.routingMoveInDate, '20-01-2027');
  assert.equal(saved.savedMoveInDate, '20-01-2027');
});

test('nearestUpcomingMoveInDate rolls a yearless past day forward', () => {
  const now = new Date();
  const past = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 3);
  const dd = String(past.getDate()).padStart(2, '0');
  const mm = String(past.getMonth() + 1).padStart(2, '0');
  const rolled = nearestUpcomingMoveInDate(`${dd}-${mm}-${past.getFullYear()}`, `${past.getDate()} ${past.toLocaleString('en', { month: 'long' })}`);
  assert.equal(rolled, `${dd}-${mm}-${past.getFullYear() + 1}`);
  assert.equal(
    nearestUpcomingMoveInDate(`${dd}-${mm}-${past.getFullYear()}`, `${past.getFullYear()}-${mm}-${dd}`),
    null,
  );
  assert.equal(
    nearestUpcomingMoveInDate(`${dd}-${mm}-${past.getFullYear()}`, `${past.getDate()} ${past.toLocaleString('en', { month: 'short' })} ${String(past.getFullYear()).slice(-2)}`),
    null,
  );
  assert.equal(
    nearestUpcomingMoveInDate(`${dd}-${mm}-${past.getFullYear()}`, 'this Monday'),
    `${dd}-${mm}-${past.getFullYear()}`,
  );
  assert.equal(
    nearestUpcomingMoveInDate(`${dd}-${mm}-${past.getFullYear()}`, '十二月二十日'),
    `${dd}-${mm}-${past.getFullYear() + 1}`,
  );
});

test('early mid late month windows use 1-10, 10-20 and 20-month end', () => {
  const now = new Date();
  const year = now.getMonth() > 1 || (now.getMonth() === 1 && now.getDate() > 28) ? now.getFullYear() + 1 : now.getFullYear();
  const early = resolveMonthPartMoveInWindow('early February');
  const mid = resolveMonthPartMoveInWindow('mid February');
  const late = resolveMonthPartMoveInWindow('late February');
  assert.deepEqual(early, { start: `01-02-${year}`, end: `10-02-${year}` });
  assert.deepEqual(mid, { start: `10-02-${year}`, end: `20-02-${year}` });
  const febLast = new Date(year, 2, 0).getDate();
  assert.deepEqual(late, { start: `20-02-${year}`, end: `${String(Math.min(30, febLast)).padStart(2, '0')}-02-${year}` });
  assert.equal(resolveMonthPartMoveInWindow('during December'), null);
  const state = createDialogState();
  applyClientMoveInDate(state, early.start, early.end);
  assert.equal(state.savedMoveInDate, early.start);
  assert.equal(searchMoveInDate(state), early.end);
});

test('ambiguous slash dates stay empty and unambiguous slash dates keep the real day', () => {
  assert.equal(resolveSlashMoveInDate('01/10/2027')?.ambiguous, true);
  assert.equal(finalizeClientMoveInExtract('01/10/2027', '01-10-2027').moveInDate, null);
  assert.equal(resolveSlashMoveInDate('20/12/2027')?.date, '20-12-2027');
  assert.equal(resolveSlashMoveInDate('12/20/2027')?.date, '20-12-2027');
});

test('on my way does not become today', () => {
  assert.equal(finalizeClientMoveInExtract('on my way to Hong Kong', '23-12-2026').moveInDate, null);
});

test('bare month and in February stay the 1st', () => {
  const now = new Date();
  const febYear = now.getMonth() > 1 || (now.getMonth() === 1 && now.getDate() > 1)
    ? now.getFullYear() + 1
    : now.getFullYear();
  const janYear = now.getMonth() === 0 && now.getDate() === 1 ? now.getFullYear() : now.getFullYear() + (now.getMonth() === 0 ? 0 : 1);
  assert.equal(finalizeClientMoveInExtract('in February', null).moveInDate, `01-02-${febYear}`);
  assert.equal(finalizeClientMoveInExtract('beginning of January', null).moveInDate, `01-01-${janYear}`);
  assert.equal(finalizeClientMoveInExtract('Till the end of December? 20% discount', null).moveInDate, null);
});

test('extract hook returns calendar date before gates', async () => {
  setMoveInExtractTestHook(({ text }) => (text.includes('Christmas') ? '2027-01-25' : null));
  const hit = await extractClientMoveInDate({
    apiKey: 'test',
    model: 'test',
    text: 'around Christmas',
  });
  assert.equal(hit.moveInDate, '25-01-2027');
  const miss = await extractClientMoveInDate({
    apiKey: 'test',
    model: 'test',
    text: 'Till the end of December discount?',
  });
  assert.equal(miss.moveInDate, null);
  setMoveInExtractTestHook(null);
});
