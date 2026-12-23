<script setup>
import { computed } from 'vue';
import { useOlBotI18n } from '../composables/useOlBotI18n';
import { creditsCost, formatUsdAmount } from '../utils/credits';

const props = defineProps({
    credits: { type: [Number, String], default: null },
    model: { type: String, default: null },
    free: { default: null },
    chats: { type: Number, default: null },
    showCredits: { type: Boolean, default: true },
});

const { t } = useOlBotI18n();

const cost = computed(() => creditsCost(props.credits, {
    model: props.model,
    free: props.free,
}));

const perChatShown = computed(() => {
    if (!cost.value || props.chats == null || props.chats <= 0) {
        return null;
    }
    return formatUsdAmount(cost.value.paidUsd / props.chats);
});
</script>

<template>
    <div v-if="!cost" class="text-ink-muted">—</div>
    <div v-else class="leading-tight">
        <div class="font-medium text-ink">
            <template v-if="cost.free">$0 · {{ t('costFree') }}</template>
            <template v-else>≈ ${{ cost.paidShown }} · {{ t('costPaidEstimate') }}</template>
        </div>
        <div v-if="showCredits" class="text-[11px] text-ink-muted">
            {{ cost.creditsShown }} {{ t('creditsUnit') }}
        </div>
        <div v-if="cost.free" class="text-[11px] text-ink-muted">
            {{ t('costIfPaid') }} ≈ ${{ cost.paidShown }}
        </div>
        <div v-if="perChatShown" class="text-[11px] text-ink-muted">
            {{ t('costPerChat') }} ≈ ${{ perChatShown }}
        </div>
    </div>
</template>
