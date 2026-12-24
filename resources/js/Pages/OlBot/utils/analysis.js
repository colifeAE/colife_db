/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function asText(value) {
    if (value == null) return '';
    if (typeof value === 'string') return value;
    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
}

/**
 * @param {unknown} left
 * @param {unknown} right
 * @returns {boolean}
 */
function sameJson(left, right) {
    return asText(left) === asText(right);
}

/**
 * @param {Array<{ type: string, title: string, duration_sec: number|null, content: unknown }>} steps
 * @returns {number[]}
 */
function collectBudgets(steps) {
    /** @type {number[]} */
    const values = [];
    const push = (value) => {
        const n = Number(value);
        if (Number.isFinite(n) && n > 0) values.push(n);
    };
    steps.forEach((step) => {
        const content = step?.content;
        if (!isPlainObject(content)) return;
        push(content.budget);
        if (isPlainObject(content.args)) push(content.args.budget ?? content.args.price);
        if (isPlainObject(content.categoryChange)) push(content.categoryChange.budget);
        const reason = String(content.reason || content.categoryChange?.reason || '');
        const reasonBudget = reason.match(/~?\s*(\d+(?:[.,]\d+)?)\s*HKD/i);
        if (reasonBudget) push(String(reasonBudget[1]).replace(',', '.'));
        const instruction = String(content.agentInstruction || '');
        const clientBudget = instruction.match(/Client budget\s+(\d+(?:[.,]\d+)?)/i);
        if (clientBudget) push(clientBudget[1]);
    });
    return [...new Set(values)];
}

/**
 * Build Wikibot-like analysis steps from assistant message meta.
 *
 * @param {object|null|undefined} meta
 * @param {string|null|undefined} body
 * @param {number|null|undefined} responseSec
 * @returns {Array<{ type: string, title: string, duration_sec: number|null, content: unknown }>}
 */
export function buildAnalysisSteps(meta, body, responseSec) {
    if (Array.isArray(meta?.analysis) && meta.analysis.length) {
        return meta.analysis.map((step) => ({
            type: String(step?.type || 'step'),
            title: String(step?.title || step?.type || 'Step'),
            duration_sec: step?.duration_sec == null ? null : Number(step.duration_sec),
            content: step?.content ?? null,
        }));
    }

    /** @type {Array<{ type: string, title: string, duration_sec: number|null, content: unknown }>} */
    const steps = [];
    const thinking = Array.isArray(meta?.thinking)
        ? meta.thinking
        : meta?.thinking
            ? [meta.thinking]
            : [];

    thinking.forEach((text) => {
        if (!text) return;
        steps.push({
            type: 'explanation',
            title: 'Explanation of the result',
            duration_sec: null,
            content: text,
        });
    });

    if (meta?.filters && Object.keys(meta.filters).length) {
        steps.push({
            type: 'parameters',
            title: 'Parameters',
            duration_sec: null,
            content: meta.filters,
        });
    }

    const tools = Array.isArray(meta?.tools) ? meta.tools : [];
    tools.forEach((tool) => {
        steps.push({
            type: 'function_call',
            title: 'Function call',
            duration_sec: null,
            content: { name: tool?.name, args: tool?.args ?? {}, forced: Boolean(tool?.forced) },
        });
        steps.push({
            type: 'function_call_result',
            title: 'Function call result',
            duration_sec: null,
            content: tool?.result ?? null,
        });
    });

    if (body) {
        steps.push({
            type: 'dialog',
            title: 'Dialog',
            duration_sec: responseSec == null ? null : Number(responseSec),
            content: body,
        });
    }

    return steps;
}

/**
 * @param {object|null|undefined} meta
 * @param {string|null|undefined} body
 * @param {number|null|undefined} responseSec
 * @param {{ clientText?: string|null, credits?: number|string|null, model?: string|null }} [extra]
 * @returns {{
 *   summary: {
 *     clientText: string,
 *     reply: string,
 *     category: string,
 *     scenario: string,
 *     model: string,
 *     credits: number|null,
 *     responseSec: number|null,
 *     slotsBefore: object|null,
 *     slotsAfter: object|null,
 *     warnings: string[],
 *   },
 *   steps: Array<{ type: string, title: string, duration_sec: number|null, content: unknown, status?: string|null, toolName?: string|null, forced?: boolean }>,
 * }}
 */
export function buildAnalysisView(meta, body, responseSec, extra = {}) {
    const raw = buildAnalysisSteps(meta, body, responseSec);
    /** @type {Array<{ type: string, title: string, duration_sec: number|null, content: unknown, status?: string|null, toolName?: string|null, forced?: boolean }>} */
    const steps = [];
    let slotsBefore = null;
    let slotsAfter = meta?.filters && typeof meta.filters === 'object' ? meta.filters : null;

    for (let i = 0; i < raw.length; i += 1) {
        const step = raw[i];
        if (step.type === 'kb_found' && steps[steps.length - 1]?.type === 'kb_search') {
            continue;
        }
        if (step.type === 'function_call') {
            const next = raw[i + 1];
            const call = isPlainObject(step.content) ? step.content : {};
            const result = next?.type === 'function_call_result' ? next.content : null;
            const failed = isPlainObject(result) && result.ok === false;
            steps.push({
                type: 'tool',
                title: String(call.name || step.title || 'Tool'),
                duration_sec: next?.type === 'function_call_result' ? next.duration_sec : step.duration_sec,
                content: {
                    name: call.name || null,
                    args: call.args ?? {},
                    forced: Boolean(call.forced),
                    result,
                },
                status: failed ? 'error' : (result == null ? null : 'ok'),
                toolName: call.name ? String(call.name) : null,
                forced: Boolean(call.forced),
            });
            if (next?.type === 'function_call_result') i += 1;
            continue;
        }
        if (step.type === 'function_call_result') {
            const result = step.content;
            const failed = isPlainObject(result) && result.ok === false;
            steps.push({
                ...step,
                type: 'tool',
                title: 'Tool result',
                status: failed ? 'error' : 'ok',
                content: { name: null, args: {}, result },
            });
            continue;
        }
        if (
            step.title === 'Category change'
            && steps.some((prev) => prev.type === 'tool' && prev.toolName === 'qualify_lead' && sameJson(prev.content?.result?.categoryChange, step.content))
        ) {
            continue;
        }
        if (step.type === 'parameters' && /after turn/i.test(step.title)) {
            slotsAfter = isPlainObject(step.content) ? step.content : slotsAfter;
        } else if (step.type === 'parameters' && slotsBefore == null) {
            slotsBefore = isPlainObject(step.content) ? step.content : null;
        }
        if (step.title === 'Bitrix deal card' && meta?.bitrix_deal_card) {
            steps.push({
                ...step,
                type: 'deal_card',
                content: meta.bitrix_deal_card,
            });
            continue;
        }
        if (step.title === 'Bitrix deal card') {
            steps.push({
                ...step,
                type: 'deal_card',
            });
            continue;
        }
        steps.push(step);
    }

    const budgets = collectBudgets(raw);
    /** @type {string[]} */
    const warnings = [];
    if (budgets.length > 1) {
        warnings.push(`budget_mismatch:${budgets.join(',')}`);
    }
    if (steps.some((step) => step.type === 'tool' && step.status === 'error')) {
        warnings.push('tool_rejected');
    }

    return {
        summary: {
            clientText: String(extra.clientText || ''),
            reply: String(body || ''),
            category: String(meta?.category || slotsAfter?.category || ''),
            scenario: String(meta?.scenario || slotsAfter?.activeScenario || ''),
            model: String(extra.model || meta?.model || ''),
            credits: extra.credits == null || extra.credits === '' ? null : Number(extra.credits),
            responseSec: responseSec == null ? null : Number(responseSec),
            slotsBefore,
            slotsAfter,
            warnings,
        },
        steps,
    };
}

/**
 * Previous client text for an assistant message in a transcript.
 *
 * @param {Array<{ id?: unknown, role?: string, body?: string|null }>} messages
 * @param {{ id?: unknown }} message
 * @returns {string}
 */
export function previousClientText(messages, message) {
    const list = Array.isArray(messages) ? messages : [];
    const idx = list.findIndex((row) => row?.id === message?.id);
    const end = idx >= 0 ? idx : list.length;
    for (let i = end - 1; i >= 0; i -= 1) {
        const role = String(list[i]?.role || '').toLowerCase();
        if (role === 'user' || role === 'client') {
            return String(list[i]?.body || '');
        }
    }
    return '';
}

/**
 * @param {object|null|undefined} meta
 * @returns {boolean}
 */
export function hasAnalysis(meta) {
    if (!meta) return false;
    if (Array.isArray(meta.analysis) && meta.analysis.length) return true;
    if (Array.isArray(meta.thinking) && meta.thinking.length) return true;
    if (meta.thinking) return true;
    if (Array.isArray(meta.tools) && meta.tools.length) return true;
    if (meta.filters && Object.keys(meta.filters).length) return true;
    if (meta.bitrix_deal_card) return true;
    return false;
}
