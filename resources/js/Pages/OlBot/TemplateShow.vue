<script setup>
import { computed, ref } from 'vue';
import { Link, router } from '@inertiajs/vue3';
import OlBotLayout from './OlBotLayout.vue';
import { useOlBotI18n } from './composables/useOlBotI18n';
import TemplateDiff from './Templates/components/TemplateDiff.vue';

const props = defineProps({
    version: { type: Object, required: true },
    compare: { type: Object, default: null },
    siblings: { type: Array, default: () => [] },
    diff: { type: Array, default: () => [] },
    diffStats: { type: Object, default: () => ({ removed: 0, added: 0 }) },
    backUrl: { type: String, default: '/ol-bot/templates/main' },
});

const { t, formatDateTime } = useOlBotI18n();
const showFull = ref(false);

const compareOptions = computed(() =>
    props.siblings.filter((item) => Number(item.id) !== Number(props.version.id)),
);

/**
 * @param {Event} event
 * @returns {void}
 */
const changeCompare = (event) => {
    const compareId = String(event.target?.value || '');
    const query = compareId ? `?compare=${encodeURIComponent(compareId)}` : '';
    router.get(`/ol-bot/templates/versions/${props.version.id}${query}`);
};
</script>

<template>
    <OlBotLayout
        :title="`${version.template_key} #${version.id}`"
        :subtitle="`${version.kind === 'tool' ? t('kindTool') : t('kindInstruction')} · ${version.is_active ? t('versionActive') : t('versionArchived')} · ${version.note || t('noNote')}`"
        active-key="ol-bot-templates"
    >
        <div class="flex flex-wrap items-center justify-between gap-3">
            <div v-if="compare" class="flex flex-wrap items-center gap-2 text-sm text-ink">
                <span>{{ t('compareWith') }}</span>
                <select
                    class="rounded-lg border border-line bg-surface px-2 py-1 text-sm"
                    :value="String(compare.id)"
                    @change="changeCompare"
                >
                    <option v-for="item in compareOptions" :key="item.id" :value="String(item.id)">
                        #{{ item.id }} · {{ item.note || t('noNote') }} · {{ formatDateTime(item.created_at) }}
                    </option>
                </select>
            </div>
            <div class="ml-auto flex flex-wrap items-center gap-2">
                <button
                    v-if="compare"
                    type="button"
                    class="ui-btn ui-btn-secondary"
                    @click="showFull = !showFull"
                >
                    {{ showFull ? t('showDiff') : t('showFullVersion') }}
                </button>
                <Link :href="backUrl" class="ui-btn ui-btn-secondary">{{ t('back') }}</Link>
            </div>
        </div>

        <TemplateDiff
            v-if="compare && !showFull"
            :rows="diff"
            :stats="diffStats"
            :old-id="compare.id"
            :new-id="version.id"
        />
        <pre v-else class="ui-panel ui-scroll overflow-auto p-4 font-mono text-xs leading-5 text-ink">{{ version.body }}</pre>
    </OlBotLayout>
</template>
