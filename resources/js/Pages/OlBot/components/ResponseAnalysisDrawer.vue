<script setup>
import { computed, ref, watch } from 'vue';
import { useOlBotI18n } from '../composables/useOlBotI18n';

const props = defineProps({
    open: { type: Boolean, default: false },
    title: { type: String, default: 'Analysis' },
    steps: { type: Array, default: () => [] },
    summary: { type: Object, default: null },
    totalSec: { type: [Number, null], default: null },
    dealUrl: { type: String, default: null },
    dealId: { type: [String, Number], default: null },
});

const emit = defineEmits(['close']);
const { t } = useOlBotI18n();

/** @type {import('vue').Ref<Set<number>>} */
const openIdx = ref(new Set());

watch(
    () => [props.open, props.steps],
    () => {
        const next = new Set();
        props.steps.forEach((step, idx) => {
            if (
                step?.type === 'tool'
                || step?.type === 'parameters'
                || step?.type === 'deal_card'
                || step?.type === 'dialog'
                || step?.type === 'kb_search'
                || /category|scenario|hydrate/i.test(String(step?.title || ''))
            ) {
                next.add(idx);
            }
        });
        if (next.size === 0 && props.steps.length) next.add(0);
        openIdx.value = next;
    },
    { immediate: true },
);

const totalLabel = computed(() => {
    if (props.totalSec == null) return null;
    return formatSec(props.totalSec);
});

const dealHref = computed(() => {
    const url = String(props.dealUrl || '').trim();
    return url || null;
});

const dealLabel = computed(() => {
    const id = String(props.dealId || props.summary?.slotsAfter?.dealId || props.summary?.slotsBefore?.dealId || '').trim();
    return id ? `${t('analysisDealLink')} ${id}` : t('analysisDealLink');
});

const warningLabels = computed(() => {
    const warnings = Array.isArray(props.summary?.warnings) ? props.summary.warnings : [];
    return warnings.map((code) => {
        if (String(code).startsWith('budget_mismatch:')) {
            return `${t('analysisBudgetMismatch')}: ${String(code).slice('budget_mismatch:'.length)}`;
        }
        if (code === 'tool_rejected') return t('analysisToolRejected');
        return String(code);
    });
});

/**
 * @param {number|null|undefined} value
 * @returns {string}
 */
function formatSec(value) {
    if (value == null || Number.isNaN(Number(value))) return '';
    const n = Number(value);
    return Number.isInteger(n) ? `${n} sec` : `${n.toFixed(2)} sec`;
}

/**
 * @param {unknown} content
 * @returns {string}
 */
function formatContent(content, emptyLabel = '—') {
    if (content == null || content === '') return emptyLabel;
    if (typeof content === 'string') return content;
    try {
        return JSON.stringify(content, null, 2);
    } catch {
        return String(content);
    }
}

/**
 * @param {unknown} content
 * @returns {boolean}
 */
function isObject(content) {
    return Boolean(content) && typeof content === 'object' && !Array.isArray(content);
}

/**
 * @param {object|null|undefined} slots
 * @returns {Array<{ key: string, value: string }>}
 */
function slotRows(slots) {
    if (!slots || typeof slots !== 'object') return [];
    const keys = [
        'category',
        'activeScenario',
        'routingMoveInDate',
        'days_to_checkin',
        'period',
        'apartmentType',
        'types',
        'budget',
        'currency',
        'planningToMove',
        'area',
        'dealId',
    ];
    return keys
        .filter((key) => slots[key] != null && slots[key] !== '' && !(Array.isArray(slots[key]) && !slots[key].length))
        .map((key) => ({
            key,
            value: Array.isArray(slots[key]) ? slots[key].join(', ') : String(slots[key]),
        }));
}

/**
 * @param {object} step
 * @returns {string}
 */
function stepTitle(step) {
    if (step?.type === 'tool') {
        const name = step.toolName || step.title || 'tool';
        return step.forced ? `${name} · forced` : String(name);
    }
    return String(step?.title || step?.type || 'Step');
}

/**
 * @param {object} step
 * @returns {string}
 */
function kbQuery(step) {
    return isObject(step?.content) ? String(step.content.query || '') : '';
}

/**
 * @param {object} step
 * @returns {string}
 */
function kbBody(step) {
    if (typeof step?.content === 'string') return step.content;
    if (isObject(step?.content)) return String(step.content.text || '');
    return formatContent(step?.content);
}

/**
 * @param {object} step
 * @returns {Array<{ title: string, internal: string, value: string, enumId: string }>}
 */
function dealRows(step) {
    const content = step?.content;
    if (isObject(content) && Array.isArray(content.fields)) {
        return content.fields.map((field) => ({
            title: String(field.title || field.key || ''),
            internal: field.internal == null ? '' : String(field.internal),
            value: field.bitrix_value == null ? '' : String(field.bitrix_value),
            enumId: field.enum_id == null ? '' : String(field.enum_id),
        }));
    }
    const display = typeof content === 'string'
        ? content
        : (isObject(content) ? String(content.display || '') : '');
    return display
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
            const idx = line.indexOf(':');
            return {
                title: idx >= 0 ? line.slice(0, idx).trim() : line,
                internal: '',
                value: idx >= 0 ? line.slice(idx + 1).trim() : '',
                enumId: '',
            };
        });
}

/**
 * @param {object} step
 * @returns {string}
 */
function dealNote(step) {
    const content = step?.content;
    if (!isObject(content)) return t('analysisDealPreview');
    if (content.sandbox) return t('analysisDealSandbox');
    if (content.would_write_to_bitrix) return t('analysisDealWouldWrite');
    return t('analysisDealPreview');
}

/**
 * @param {number} idx
 */
function toggle(idx) {
    const next = new Set(openIdx.value);
    if (next.has(idx)) next.delete(idx);
    else next.add(idx);
    openIdx.value = next;
}
</script>

<template>
    <Teleport to="body">
        <Transition
            enter-active-class="transition-opacity duration-200 ease-out"
            enter-from-class="opacity-0"
            enter-to-class="opacity-100"
            leave-active-class="transition-opacity duration-150 ease-in"
            leave-from-class="opacity-100"
            leave-to-class="opacity-0"
        >
            <div
                v-if="open"
                class="ui-overlay z-[80]"
                aria-hidden="true"
                @click.self="emit('close')"
            />
        </Transition>
        <Transition
            enter-active-class="transition-transform duration-300 ease-out"
            enter-from-class="translate-x-full"
            enter-to-class="translate-x-0"
            leave-active-class="transition-transform duration-250 ease-in"
            leave-from-class="translate-x-0"
            leave-to-class="translate-x-full"
        >
            <aside
                v-if="open"
                class="fixed right-0 top-0 z-[90] flex h-full w-[min(96vw,44rem)] flex-col border-l border-line bg-surface shadow-[-12px_0_40px_rgba(28,25,23,0.12)] dark:shadow-[-12px_0_40px_rgba(0,0,0,0.45)]"
                role="dialog"
                aria-modal="true"
                :aria-label="title"
            >
                <div class="flex shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-3.5">
                    <div class="min-w-0">
                        <h2 class="truncate text-lg font-bold tracking-tight text-ink">{{ title }}</h2>
                        <p v-if="totalLabel" class="text-xs text-ink-muted">Total {{ totalLabel }}</p>
                    </div>
                    <button type="button" class="ui-btn ui-btn-secondary shrink-0" @click="emit('close')">
                        Close
                    </button>
                </div>

                <div class="ui-scroll flex-1 overflow-y-auto px-3 py-3">
                    <div v-if="summary" class="mb-3 space-y-3">
                        <div class="rounded-lg border border-line bg-surface-muted/60 p-3">
                            <div class="text-[11px] uppercase tracking-wide text-ink-muted">{{ t('analysisTurn') }}</div>
                            <div v-if="summary.clientText" class="mt-2">
                                <div class="text-[11px] text-ink-muted">{{ t('analysisClient') }}</div>
                                <pre class="mt-1 whitespace-pre-wrap font-sans text-sm text-ink">{{ summary.clientText }}</pre>
                            </div>
                            <div v-if="summary.reply" class="mt-2">
                                <div class="text-[11px] text-ink-muted">{{ t('analysisReply') }}</div>
                                <pre class="mt-1 whitespace-pre-wrap font-sans text-sm text-ink">{{ summary.reply }}</pre>
                            </div>
                            <div class="mt-2 flex flex-wrap gap-2 text-[11px] text-ink-muted">
                                <span v-if="summary.category">{{ summary.category }}</span>
                                <span v-if="summary.scenario">{{ summary.scenario }}</span>
                                <span v-if="summary.model">{{ summary.model }}</span>
                                <span v-if="summary.responseSec != null">{{ summary.responseSec }}s</span>
                                <span v-if="summary.credits != null">{{ summary.credits }} credits</span>
                            </div>
                        </div>

                        <div
                            v-if="warningLabels.length"
                            class="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200"
                        >
                            <div v-for="label in warningLabels" :key="label">{{ label }}</div>
                        </div>

                        <div
                            v-if="slotRows(summary.slotsBefore).length || slotRows(summary.slotsAfter).length"
                            class="grid gap-3 sm:grid-cols-2"
                        >
                            <div v-if="slotRows(summary.slotsBefore).length" class="rounded-lg border border-line p-3">
                                <div class="mb-2 text-[11px] uppercase tracking-wide text-ink-muted">{{ t('analysisSlotsBefore') }}</div>
                                <div
                                    v-for="row in slotRows(summary.slotsBefore)"
                                    :key="`before-${row.key}`"
                                    class="flex justify-between gap-3 border-b border-line py-1 text-xs last:border-b-0"
                                >
                                    <span class="text-ink-muted">{{ row.key }}</span>
                                    <a
                                        v-if="row.key === 'dealId' && dealHref"
                                        :href="dealHref"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        class="ui-link text-right"
                                    >{{ row.value }}</a>
                                    <span v-else class="text-right text-ink">{{ row.value }}</span>
                                </div>
                            </div>
                            <div v-if="slotRows(summary.slotsAfter).length" class="rounded-lg border border-line p-3">
                                <div class="mb-2 text-[11px] uppercase tracking-wide text-ink-muted">{{ t('analysisSlotsAfter') }}</div>
                                <div
                                    v-for="row in slotRows(summary.slotsAfter)"
                                    :key="`after-${row.key}`"
                                    class="flex justify-between gap-3 border-b border-line py-1 text-xs last:border-b-0"
                                >
                                    <span class="text-ink-muted">{{ row.key }}</span>
                                    <a
                                        v-if="row.key === 'dealId' && dealHref"
                                        :href="dealHref"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        class="ui-link text-right"
                                    >{{ row.value }}</a>
                                    <span v-else class="text-right text-ink">{{ row.value }}</span>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div v-if="!steps.length" class="ui-empty text-sm">No analysis for this response</div>
                    <div
                        v-for="(step, idx) in steps"
                        :key="idx"
                        class="border-b border-line last:border-b-0"
                    >
                        <div class="flex w-full items-center justify-between gap-3 px-1 py-3">
                            <button
                                type="button"
                                class="min-w-0 flex-1 text-left text-sm font-medium text-ink"
                                @click="toggle(idx)"
                            >
                                <span class="mr-1 text-ink-muted">{{ openIdx.has(idx) ? '▾' : '▸' }}</span>
                                {{ stepTitle(step) }}
                                <span
                                    v-if="step.status === 'error'"
                                    class="ml-2 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-rose-700 dark:bg-rose-950 dark:text-rose-200"
                                >error</span>
                                <span
                                    v-else-if="step.status === 'ok'"
                                    class="ml-2 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-emerald-700 dark:bg-emerald-950 dark:text-emerald-200"
                                >ok</span>
                            </button>
                            <a
                                v-if="step.type === 'deal_card' && dealHref"
                                :href="dealHref"
                                target="_blank"
                                rel="noopener noreferrer"
                                class="ui-link shrink-0 text-xs"
                            >{{ dealLabel }}</a>
                            <span v-if="step.duration_sec != null" class="shrink-0 text-xs text-ink-muted">
                                {{ formatSec(step.duration_sec) }}
                            </span>
                        </div>
                        <div
                            v-if="openIdx.has(idx)"
                            class="mb-3 rounded-lg border p-3"
                            :class="step.status === 'error' ? 'border-rose-200 bg-rose-50/70 dark:border-rose-900 dark:bg-rose-950/30' : 'border-line bg-surface-muted/60'"
                        >
                            <div v-if="step.type === 'tool'" class="space-y-2">
                                <div>
                                    <div class="text-[11px] uppercase tracking-wide text-ink-muted">args</div>
                                    <pre class="ui-scroll mt-1 max-h-[16rem] overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-4 text-ink">{{ formatContent(step.content?.args || {}) }}</pre>
                                </div>
                                <div>
                                    <div class="text-[11px] uppercase tracking-wide text-ink-muted">result</div>
                                    <pre class="ui-scroll mt-1 max-h-[16rem] overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-4 text-ink">{{ formatContent(step.content?.result) }}</pre>
                                </div>
                            </div>
                            <div v-else-if="step.type === 'kb_search'" class="space-y-2">
                                <div v-if="kbQuery(step)">
                                    <div class="text-[11px] uppercase tracking-wide text-ink-muted">{{ t('analysisKbQuery') }}</div>
                                    <pre class="mt-1 whitespace-pre-wrap font-sans text-sm text-ink">{{ kbQuery(step) }}</pre>
                                </div>
                                <pre class="ui-scroll max-h-[28rem] overflow-auto whitespace-pre-wrap break-words font-sans text-[12px] leading-5 text-ink">{{ kbBody(step) }}</pre>
                            </div>
                            <div v-else-if="step.type === 'parameters' && isObject(step.content)" class="space-y-1">
                                <div
                                    v-for="row in slotRows(step.content)"
                                    :key="row.key"
                                    class="flex justify-between gap-3 border-b border-line py-1 text-xs last:border-b-0"
                                >
                                    <span class="text-ink-muted">{{ row.key }}</span>
                                    <a
                                        v-if="row.key === 'dealId' && dealHref"
                                        :href="dealHref"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        class="ui-link text-right"
                                    >{{ row.value }}</a>
                                    <span v-else class="text-right text-ink">{{ row.value }}</span>
                                </div>
                            </div>
                            <div v-else-if="step.type === 'deal_card'" class="space-y-2">
                                <div class="flex flex-wrap items-center justify-between gap-2">
                                    <div class="text-[11px] text-ink-muted">{{ dealNote(step) }}</div>
                                    <a
                                        v-if="dealHref"
                                        :href="dealHref"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        class="ui-link text-xs"
                                    >{{ dealLabel }}</a>
                                </div>
                                <div
                                    v-for="row in dealRows(step)"
                                    :key="`${row.title}-${row.value}`"
                                    class="border-b border-line py-1 text-xs last:border-b-0"
                                >
                                    <div class="font-medium text-ink">{{ row.title }}</div>
                                    <div class="text-ink">{{ row.value }}</div>
                                    <div v-if="row.internal || row.enumId" class="text-[11px] text-ink-muted">
                                        <span v-if="row.internal">{{ row.internal }}</span>
                                        <span v-if="row.enumId"> · enum {{ row.enumId }}</span>
                                    </div>
                                </div>
                            </div>
                            <pre
                                v-else
                                class="ui-scroll max-h-[28rem] overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-4 text-ink"
                            >{{ formatContent(step.content, step.type === 'explanation' ? t('analysisNoReasoning') : '—') }}</pre>
                        </div>
                    </div>
                </div>

                <div class="shrink-0 border-t border-line px-4 py-2.5 text-[11px] text-ink-muted">
                    {{ t('analysisFooter') }}
                </div>
            </aside>
        </Transition>
    </Teleport>
</template>
