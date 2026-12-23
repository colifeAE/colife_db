<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use RuntimeException;

class OlBotChat extends Model
{
    protected $table = 'ol_bot_chats';

    protected $fillable = [
        'portal_id',
        'bot_id',
        'chat_id',
        'dialog_id',
        'deal_id',
        'started_at',
        'ended_at',
        'messages_count',
        'duration_sec',
        'first_response_sec',
        'avg_response_sec',
        'max_response_sec',
        'escalated',
        'escalate_reason',
        'escalate_bucket',
        'credits',
        'tags',
        'category',
        'line_id',
        'is_sandbox',
    ];

    /**
     * Bot that owns this chat.
     *
     * @return BelongsTo<OlBotBot, $this>
     */
    public function bot(): BelongsTo
    {
        return $this->belongsTo(OlBotBot::class, 'bot_id');
    }

    /**
     * Bitrix portal host for this chat's bot.
     */
    public function portalDomain(?string $portalDomain = null): string
    {
        $explicit = trim((string) $portalDomain);
        if ($explicit !== '') {
            return preg_replace('#^https?://#', '', $explicit) ?: $explicit;
        }
        $this->loadMissing('bot.portal');
        $domain = trim((string) ($this->bot?->portal?->domain ?? ''));
        $domain = preg_replace('#^https?://#', '', $domain) ?: '';
        if ($domain === '') {
            throw new RuntimeException('Portal domain missing for chat '.$this->chat_id);
        }

        return $domain;
    }

    /**
     * Absolute Bitrix deal URL if deal_id is set.
     */
    public function dealUrl(?string $portalDomain = null): ?string
    {
        $dealId = trim((string) $this->deal_id);
        if ($dealId === '') {
            return null;
        }

        return 'https://'.$this->portalDomain($portalDomain).'/crm/deal/details/'.$dealId.'/';
    }

    /**
     * Absolute Bitrix Open Lines / IM dialog URL if dialog_id is set.
     */
    public function openLineUrl(?string $portalDomain = null): ?string
    {
        $dialogId = trim((string) $this->dialog_id);
        if ($dialogId === '') {
            return null;
        }

        return 'https://'.$this->portalDomain($portalDomain).'/online/?IM_DIALOG='.rawurlencode($dialogId);
    }

    protected function casts(): array
    {
        return [
            'started_at' => 'datetime',
            'ended_at' => 'datetime',
            'escalated' => 'boolean',
            'is_sandbox' => 'boolean',
            'credits' => 'float',
        ];
    }

    /**
     * Chat messages.
     */
    public function messages(): HasMany
    {
        return $this->hasMany(OlBotMessage::class, 'chat_id', 'chat_id');
    }
}
