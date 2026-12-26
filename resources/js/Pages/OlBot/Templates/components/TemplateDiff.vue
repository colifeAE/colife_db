<script setup>
import { computed, ref } from 'vue';
import { useOlBotI18n } from '../../composables/useOlBotI18n';
import {
    annotateDiffRows,
    attachInlineParts,
    buildDiffGaps,
    buildDiffHunks,
    toSplitRows,
} from './buildTemplateDiff.js';

const props = defineProps({
    rows: { type: Array, default: () => [] },
    stats: { type: Object, default: () => ({ removed: 0, added: 0 }) },
    oldId: { type: [Number, String], default: null },
    newId: { type: [Number, String], default: null },
});

const { t } = useOlBotI18n();
const mode = ref('unified');
const expandedGaps = ref({});

const lines = computed(() => attachInlineParts(annotateDiffRows(props.rows)));
const hunks = computed(() => buildDiffHunks(lines.value));
const gaps = computed(() => buildDiffGaps(lines.value, hunks.value));
const hasChanges = computed(() => (props.stats.removed || 0) + (props.stats.added || 0) > 0);

const blocks = computed(() => {
    const items = [];
    const gapByStart = new Map(gaps.value.map((gap) => [gap.start, gap]));

    if (hunks.value.length === 0) {
        return items;
    }

    const leadingGap = gapByStart.get(0);
    if (leadingGap) {
        items.push({ kind: 'gap', ...leadingGap, splitRows: toSplitRows(leadingGap.lines) });
    }
    for (const hunk of hunks.value) {
        items.push({ kind: 'hunk', ...hunk, splitRows: toSplitRows(hunk.lines) });
        const gap = gapByStart.get(hunk.end + 1);
        if (gap) {
            items.push({ kind: 'gap', ...gap, splitRows: toSplitRows(gap.lines) });
        }
    }

    return items;
});

/**
 * @param {string} key
 * @returns {boolean}
 */
const isGapExpanded = (key) => expandedGaps.value[key] === true;

/**
 * @param {string} key
 * @returns {void}
 */
const expandGap = (key) => {
    expandedGaps.value = { ...expandedGaps.value, [key]: true };
};

/**
 * @param {number} count
 * @returns {string}
 */
const expandLabel = (count) => t('diffExpand').replace('{n}', String(count));

/**
 * @param {string} type
 * @returns {string}
 */
const lineClass = (type) => {
    if (type === 'del') {
        return 'bg-[#ffebe9] dark:bg-[#3d1214]';
    }
    if (type === 'add') {
        return 'bg-[#e6ffec] dark:bg-[#12261a]';
    }

    return 'bg-white dark:bg-[#0d1117]';
};

/**
 * @param {string} type
 * @returns {string}
 */
const numberClass = (type) => {
    if (type === 'del') {
        return 'bg-[#ffd7d5] text-[#82071e] dark:bg-[#5c1a1e] dark:text-[#ffa198]';
    }
    if (type === 'add') {
        return 'bg-[#ccffd8] text-[#116329] dark:bg-[#1b4330] dark:text-[#7ee787]';
    }

    return 'bg-[#f6f8fa] text-[#656d76] dark:bg-[#161b22] dark:text-[#8b949e]';
};

/**
 * @param {string} type
 * @returns {string}
 */
const partClass = (type) => {
    if (type === 'del') {
        return 'bg-[#ff818266] dark:bg-[#f8514966]';
    }
    if (type === 'add') {
        return 'bg-[#abf2bc] dark:bg-[#3fb95066]';
    }

    return '';
};

/**
 * @param {string} type
 * @returns {string}
 */
const signOf = (type) => {
    if (type === 'del') {
        return '−';
    }
    if (type === 'add') {
        return '+';
    }

    return ' ';
};

/**
 * @param {{ type: string, text: string, parts: Array<{ type: string, text: string }>|null }} line
 * @returns {Array<{ type: string, text: string }>}
 */
const lineParts = (line) => line.parts || [{ type: 'equal', text: line.text }];
</script>

<template>
    <div class="overflow-hidden rounded-xl border border-[#d0d7de] bg-white dark:border-[#30363d] dark:bg-[#0d1117]">
        <div class="flex flex-wrap items-center gap-3 border-b border-[#d0d7de] bg-[#f6f8fa] px-3 py-2 text-xs dark:border-[#30363d] dark:bg-[#161b22]">
            <span class="font-mono font-semibold text-ink">#{{ oldId }} → #{{ newId }}</span>
            <span class="font-mono text-[#cf222e] dark:text-[#ffa198]">−{{ stats.removed || 0 }}</span>
            <span class="font-mono text-[#1a7f37] dark:text-[#7ee787]">+{{ stats.added || 0 }}</span>
            <div class="ml-auto inline-flex overflow-hidden rounded-md border border-[#d0d7de] dark:border-[#30363d]">
                <button
                    type="button"
                    class="px-2.5 py-1 font-medium"
                    :class="mode === 'unified' ? 'bg-white text-ink dark:bg-[#0d1117]' : 'bg-transparent text-ink-muted'"
                    @click="mode = 'unified'"
                >
                    {{ t('diffUnified') }}
                </button>
                <button
                    type="button"
                    class="border-l border-[#d0d7de] px-2.5 py-1 font-medium dark:border-[#30363d]"
                    :class="mode === 'split' ? 'bg-white text-ink dark:bg-[#0d1117]' : 'bg-transparent text-ink-muted'"
                    @click="mode = 'split'"
                >
                    {{ t('diffSplit') }}
                </button>
            </div>
        </div>

        <p v-if="!hasChanges" class="px-3 py-4 text-sm text-ink-muted">
            {{ t('diffEmpty') }}
        </p>

        <div v-else class="overflow-x-auto font-mono text-[12px] leading-5">
            <template v-for="block in blocks" :key="block.key">
                <div v-if="block.kind === 'gap'">
                    <button
                        v-if="!isGapExpanded(block.key)"
                        type="button"
                        class="flex w-full items-center gap-2 border-y border-[#d0d7de] bg-[#ddf4ff] px-3 py-1 text-left text-[11px] text-[#0969da] dark:border-[#30363d] dark:bg-[#13283d] dark:text-[#79c0ff]"
                        @click="expandGap(block.key)"
                    >
                        <span aria-hidden="true">↕</span>
                        <span>{{ expandLabel(block.count) }}</span>
                    </button>
                    <template v-else-if="mode === 'unified'">
                        <div
                            v-for="(line, index) in block.lines"
                            :key="`${block.key}-u-${index}`"
                            class="grid grid-cols-[3.25rem_3.25rem_1.25rem_minmax(0,1fr)]"
                            :class="lineClass('equal')"
                        >
                            <span class="select-none border-r border-[#d0d7de] px-2 text-right dark:border-[#30363d]" :class="numberClass('equal')">{{ line.oldNo }}</span>
                            <span class="select-none border-r border-[#d0d7de] px-2 text-right dark:border-[#30363d]" :class="numberClass('equal')">{{ line.newNo }}</span>
                            <span class="select-none text-center text-ink-muted"> </span>
                            <span class="whitespace-pre-wrap break-words px-2 text-ink">{{ line.text }}</span>
                        </div>
                    </template>
                    <template v-else>
                        <div
                            v-for="row in block.splitRows"
                            :key="row.key"
                            class="grid grid-cols-2"
                        >
                            <div class="grid grid-cols-[3.25rem_1.25rem_minmax(0,1fr)] border-r border-[#d0d7de] dark:border-[#30363d]" :class="lineClass('equal')">
                                <span class="select-none border-r border-[#d0d7de] px-2 text-right dark:border-[#30363d]" :class="numberClass('equal')">{{ row.left?.oldNo }}</span>
                                <span class="select-none text-center text-ink-muted"> </span>
                                <span class="whitespace-pre-wrap break-words px-2 text-ink">{{ row.left?.text }}</span>
                            </div>
                            <div class="grid grid-cols-[3.25rem_1.25rem_minmax(0,1fr)]" :class="lineClass('equal')">
                                <span class="select-none border-r border-[#d0d7de] px-2 text-right dark:border-[#30363d]" :class="numberClass('equal')">{{ row.right?.newNo }}</span>
                                <span class="select-none text-center text-ink-muted"> </span>
                                <span class="whitespace-pre-wrap break-words px-2 text-ink">{{ row.right?.text }}</span>
                            </div>
                        </div>
                    </template>
                </div>

                <div v-else>
                    <div class="border-y border-[#d0d7de] bg-[#ddf4ff] px-3 py-1 text-[11px] text-[#0969da] dark:border-[#30363d] dark:bg-[#13283d] dark:text-[#79c0ff]">
                        {{ block.header }}
                    </div>

                    <template v-if="mode === 'unified'">
                        <div
                            v-for="(line, index) in block.lines"
                            :key="`${block.key}-u-${index}`"
                            class="grid grid-cols-[3.25rem_3.25rem_1.25rem_minmax(0,1fr)]"
                            :class="lineClass(line.type)"
                        >
                            <span class="select-none border-r border-[#d0d7de] px-2 text-right dark:border-[#30363d]" :class="numberClass(line.type === 'add' ? 'equal' : line.type)">{{ line.oldNo || '' }}</span>
                            <span class="select-none border-r border-[#d0d7de] px-2 text-right dark:border-[#30363d]" :class="numberClass(line.type === 'del' ? 'equal' : line.type)">{{ line.newNo || '' }}</span>
                            <span class="select-none text-center" :class="line.type === 'del' ? 'text-[#cf222e]' : line.type === 'add' ? 'text-[#1a7f37]' : 'text-ink-muted'">{{ signOf(line.type) }}</span>
                            <span class="whitespace-pre-wrap break-words px-2 text-ink">
                                <span
                                    v-for="(part, partIndex) in lineParts(line)"
                                    :key="`${block.key}-p-${index}-${partIndex}`"
                                    :class="partClass(part.type)"
                                >{{ part.text }}</span>
                            </span>
                        </div>
                    </template>

                    <template v-else>
                        <div
                            v-for="row in block.splitRows"
                            :key="row.key"
                            class="grid grid-cols-2"
                        >
                            <div
                                class="grid grid-cols-[3.25rem_1.25rem_minmax(0,1fr)] border-r border-[#d0d7de] dark:border-[#30363d]"
                                :class="row.left ? lineClass(row.left.type) : 'bg-[#f6f8fa] dark:bg-[#161b22]'"
                            >
                                <span
                                    class="select-none border-r border-[#d0d7de] px-2 text-right dark:border-[#30363d]"
                                    :class="row.left ? numberClass(row.left.type) : 'bg-[#f6f8fa] dark:bg-[#161b22]'"
                                >{{ row.left?.oldNo || '' }}</span>
                                <span class="select-none text-center" :class="row.left?.type === 'del' ? 'text-[#cf222e]' : 'text-ink-muted'">{{ row.left ? signOf(row.left.type) : '' }}</span>
                                <span class="whitespace-pre-wrap break-words px-2 text-ink">
                                    <template v-if="row.left">
                                        <span
                                            v-for="(part, partIndex) in lineParts(row.left)"
                                            :key="`${row.key}-l-${partIndex}`"
                                            :class="partClass(part.type)"
                                        >{{ part.text }}</span>
                                    </template>
                                </span>
                            </div>
                            <div
                                class="grid grid-cols-[3.25rem_1.25rem_minmax(0,1fr)]"
                                :class="row.right ? lineClass(row.right.type) : 'bg-[#f6f8fa] dark:bg-[#161b22]'"
                            >
                                <span
                                    class="select-none border-r border-[#d0d7de] px-2 text-right dark:border-[#30363d]"
                                    :class="row.right ? numberClass(row.right.type) : 'bg-[#f6f8fa] dark:bg-[#161b22]'"
                                >{{ row.right?.newNo || '' }}</span>
                                <span class="select-none text-center" :class="row.right?.type === 'add' ? 'text-[#1a7f37]' : 'text-ink-muted'">{{ row.right ? signOf(row.right.type) : '' }}</span>
                                <span class="whitespace-pre-wrap break-words px-2 text-ink">
                                    <template v-if="row.right">
                                        <span
                                            v-for="(part, partIndex) in lineParts(row.right)"
                                            :key="`${row.key}-r-${partIndex}`"
                                            :class="partClass(part.type)"
                                        >{{ part.text }}</span>
                                    </template>
                                </span>
                            </div>
                        </div>
                    </template>
                </div>
            </template>
        </div>
    </div>
</template>
