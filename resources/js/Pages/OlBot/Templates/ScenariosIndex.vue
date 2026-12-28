<script setup>
import { Link, usePage } from '@inertiajs/vue3';
import OlBotLayout from '../OlBotLayout.vue';
import { useOlBotI18n } from '../composables/useOlBotI18n';
import BotSwitcher from '../components/BotSwitcher.vue';
import CreateCatalogItem from './components/CreateCatalogItem.vue';
import TemplatesSubnav from './components/TemplatesSubnav.vue';

const props = defineProps({
    scenarios: { type: Array, default: () => [] },
    catalogKind: { type: String, default: 'scenario' },
    currentBot: { type: Object, default: null },
    bots: { type: Array, default: () => [] },
});

const page = usePage();
const { t, scenarioLabel } = useOlBotI18n();
const isMarketing = props.catalogKind === 'marketing';
const listPath = isMarketing ? '/ol-bot/templates/marketing' : '/ol-bot/templates/scenarios';
</script>

<template>
    <OlBotLayout
        :title="t('templatesTitle')"
        :subtitle="t('templatesSubtitle')"
        active-key="ol-bot-templates"
    >
        <div v-if="page.props.flash?.status" class="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900/40 dark:bg-emerald-950/30 dark:text-emerald-200">
            {{ page.props.flash.status }}
        </div>

        <div class="mb-3"><BotSwitcher :bots="bots" :current-bot="currentBot" :redirect="listPath" /></div>
        <TemplatesSubnav :section="isMarketing ? 'marketing' : 'scenarios'" />

        <div>
            <h2 class="text-base font-semibold text-ink">{{ t(isMarketing ? 'marketingTitle' : 'scenariosTitle') }}</h2>
            <p class="ui-muted mt-1 text-sm">{{ t(isMarketing ? 'marketingHint' : 'scenariosHint') }}</p>
        </div>

        <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <Link
                v-for="item in scenarios"
                :key="item.scope_key"
                :href="`${listPath}/${item.name}`"
                class="ui-panel block px-4 py-3 transition hover:border-brand/40"
            >
                <div class="text-sm font-semibold text-ink">{{ scenarioLabel(item.name) }}</div>
                <div v-if="!isMarketing" class="ui-muted mt-1 text-xs">{{ t('functionsCount') }} {{ item.functions_count }}</div>
            </Link>
        </div>

        <CreateCatalogItem :type="isMarketing ? 'marketing' : 'scenario'" />
    </OlBotLayout>
</template>
