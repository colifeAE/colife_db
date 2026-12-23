import { timingSafeEqual } from 'node:crypto';
import express from 'express';
import { createBotWorker } from './lib/bot.js';
import { findBotBySlug, loadBots } from './lib/bots.js';
import { warmApartmentsCache } from './lib/catalog.js';
import { warmBotHandbooks } from './lib/handbook.js';
import { computePostponedFromDate, loadScenarioNames } from './lib/scenarios.js';
import { getAiModel, getBotSetting, getBotSettingJson } from './lib/settings.js';

const port = Number(process.env.PORT || 3000);
const host = String(process.env.HOST || '127.0.0.1').trim() || '127.0.0.1';
const apiKey = process.env.VIBE_API_KEY || '';
const sandboxToken = String(process.env.SANDBOX_TOKEN || process.env.OL_BOT_SANDBOX_TOKEN || '').trim();

if (!apiKey) {
  console.error('VIBE_API_KEY is required');
  process.exit(1);
}

/** @type {Map<string, ReturnType<typeof createBotWorker> & { runtime?: any, row?: any }>} */
const workers = new Map();
/** @type {Map<string, { stop: Function, getStatus: Function }>} */
const runtimes = new Map();

/**
 * @param {import('./lib/bots.js').OlBotRow} row
 */
async function startWorkerForBot(row) {
  const key = row.slug;
  if (workers.has(key)) return workers.get(key);
  const model = await getAiModel(row.id || null, 'bitrix/bitrixgpt-5.5-thinking');
  const catalogSource = await getBotSetting(row.id || null, 'catalog_source', '');
  const catalogUrlDefault = catalogSource === 'colife_hk'
    ? 'https://colife.hk/catalog'
    : 'https://colife.ae/catalog';
  const catalogUrl = await getBotSetting(row.id || null, 'catalog_url', catalogUrlDefault);
  const postponedFromDate = computePostponedFromDate();
  const fieldMapping = await getBotSettingJson(row.id || null, 'field_mapping', null);
  const currency = fieldMapping && typeof fieldMapping === 'object'
    ? String(fieldMapping.currency || '').trim()
    : '';
  const crmWebhook = await getBotSetting(row.id || null, 'crm_webhook', '');
  const allowedScenarios = await loadScenarioNames(row.id || null);
  await warmBotHandbooks(row.id || null);
  await warmApartmentsCache(row.portal_id || null);
  const worker = createBotWorker({
    apiKey,
    botId: row.bitrix_bot_id,
    botDbId: row.id || null,
    portalId: row.portal_id || null,
    botSlug: row.slug,
    openlineId: row.openline_id,
    crmEnabled: row.crm_enabled,
    catalogSource,
    catalogUrl,
    crmWebhook,
    postponedFromDate,
    currency,
    allowedScenarios,
    pollMs: Number(process.env.POLL_MS || 3000),
    catalogRefreshMs: Number(process.env.CATALOG_REFRESH_MS || 60 * 60 * 1000),
    messageDebounceMs: Number(process.env.MESSAGE_DEBOUNCE_MS || 30000),
    model,
  });
  worker.row = row;
  if (row.enabled) {
    const runtime = worker.start();
    runtimes.set(key, runtime);
    worker.runtime = runtime;
  }
  workers.set(key, worker);
  worker.identity = workerIdentity(row);
  console.log(`bot worker ready slug=${row.slug} bitrix=${row.bitrix_bot_id} enabled=${row.enabled}`);
  return worker;
}

/**
 * @param {import('./lib/bots.js').OlBotRow} row
 * @returns {string}
 */
function workerIdentity(row) {
  return [
    row.bitrix_bot_id,
    row.openline_id || '',
    row.portal_id || '',
    row.crm_enabled ? '1' : '0',
  ].join('|');
}

/**
 * Sync workers with ol_bot_bots.
 */
async function syncWorkers() {
  const bots = await loadBots({ enabledOnly: false });
  const seen = new Set();
  for (const row of bots) {
    if (!row.slug || !row.bitrix_bot_id) continue;
    seen.add(row.slug);
    const existing = workers.get(row.slug);
    if (!existing) {
      await startWorkerForBot(row);
      continue;
    }
    if (existing.identity !== workerIdentity(row)) {
      const runtime = runtimes.get(row.slug);
      if (runtime) runtime.stop();
      runtimes.delete(row.slug);
      workers.delete(row.slug);
      await startWorkerForBot(row);
      continue;
    }
    existing.row = row;
    const runtime = runtimes.get(row.slug);
    if (row.enabled && !runtime) {
      const started = existing.start();
      runtimes.set(row.slug, started);
      existing.runtime = started;
    }
    if (!row.enabled && runtime) {
      runtime.stop();
      runtimes.delete(row.slug);
      existing.runtime = null;
    }
  }
  for (const [slug, runtime] of [...runtimes.entries()]) {
    if (seen.has(slug)) continue;
    runtime.stop();
    runtimes.delete(slug);
    workers.delete(slug);
  }
  if (!workers.size) {
    console.error('No OL bots configured (ol_bot_bots)');
  }
}

await syncWorkers();
setInterval(() => {
  syncWorkers().catch((err) => console.error('syncWorkers', err.message));
}, 30_000);

const app = express();
app.use(express.json({ limit: '1mb' }));

/** @type {Map<string, number[]>} */
const sandboxTurnHits = new Map();

/**
 * @param {string} sessionId
 * @returns {boolean}
 */
function sandboxTurnAllowed(sessionId) {
  const now = Date.now();
  const key = String(sessionId || '');
  const recent = (sandboxTurnHits.get(key) || []).filter((at) => now - at < 60_000);
  if (recent.length >= 30) {
    sandboxTurnHits.set(key, recent);
    return false;
  }
  recent.push(now);
  sandboxTurnHits.set(key, recent);
  return true;
}

/**
 * @param {import('express').Request} req
 * @returns {boolean}
 */
function sandboxAuthorized(req) {
  if (!sandboxToken) return false;
  const header = String(req.header('X-Sandbox-Token') || '');
  const left = Buffer.from(header);
  const right = Buffer.from(sandboxToken);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

app.get('/', (_req, res) => {
  res.json({ ok: true });
});

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

app.post('/sandbox/turn', async (req, res) => {
  if (!sandboxAuthorized(req)) {
    res.status(401).json({ ok: false, error: 'unauthorized' });
    return;
  }
  const botSlug = String(req.body?.bot || '').trim();
  const sessionId = String(req.body?.sessionId || '').trim();
  const text = String(req.body?.text || '').trim();
  const fileId = req.body?.fileId;
  if (text.length > 5000) {
    res.status(422).json({ ok: false, error: 'text_too_long' });
    return;
  }
  if (!botSlug || !sessionId || (!text && (fileId == null || String(fileId).trim() === ''))) {
    res.status(422).json({ ok: false, error: 'bot_session_text_or_file_required' });
    return;
  }
  if (!sandboxTurnAllowed(`${botSlug}:${sessionId}`)) {
    res.status(429).json({ ok: false, error: 'rate_limited' });
    return;
  }
  let worker = workers.get(botSlug);
  if (!worker) {
    const row = await findBotBySlug(botSlug);
    if (!row) {
      res.status(404).json({ ok: false, error: 'bot_not_found' });
      return;
    }
    worker = await startWorkerForBot(row);
  }
  try {
    const debounce = req.body?.debounce === true || req.body?.debounce === 1 || req.body?.debounce === '1';
    const result = await worker.handleSandboxTurn(sessionId, text, { debounce, fileId });
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/sandbox/pull', async (req, res) => {
  if (!sandboxAuthorized(req)) {
    res.status(401).json({ ok: false, error: 'unauthorized' });
    return;
  }
  const botSlug = String(req.body?.bot || '').trim();
  const sessionId = String(req.body?.sessionId || '').trim();
  if (!botSlug || !sessionId) {
    res.status(422).json({ ok: false, error: 'bot_session_required' });
    return;
  }
  const worker = workers.get(botSlug);
  if (!worker) {
    res.status(404).json({ ok: false, error: 'bot_not_found' });
    return;
  }
  res.json(worker.handleSandboxPull(sessionId));
});

app.post('/sandbox/flush', async (req, res) => {
  if (!sandboxAuthorized(req)) {
    res.status(401).json({ ok: false, error: 'unauthorized' });
    return;
  }
  const botSlug = String(req.body?.bot || '').trim();
  const sessionId = String(req.body?.sessionId || '').trim();
  if (!botSlug || !sessionId) {
    res.status(422).json({ ok: false, error: 'bot_session_required' });
    return;
  }
  const worker = workers.get(botSlug);
  if (!worker) {
    res.status(404).json({ ok: false, error: 'bot_not_found' });
    return;
  }
  try {
    const result = await worker.handleSandboxFlush(sessionId);
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/sandbox/reset', async (req, res) => {
  if (!sandboxAuthorized(req)) {
    res.status(401).json({ ok: false, error: 'unauthorized' });
    return;
  }
  const botSlug = String(req.body?.bot || '').trim();
  const sessionId = String(req.body?.sessionId || '').trim();
  if (!botSlug || !sessionId) {
    res.status(422).json({ ok: false, error: 'bot_session_required' });
    return;
  }
  const worker = workers.get(botSlug);
  if (!worker) {
    res.status(404).json({ ok: false, error: 'bot_not_found' });
    return;
  }
  res.json(worker.resetSandbox(sessionId));
});

app.listen(port, host, () => {
  console.log(`listening on ${host}:${port}, bots=${[...workers.keys()].join(',') || 'none'}`);
});
