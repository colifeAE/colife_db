<?php

namespace App\Services;

use App\Models\AirbnbMessage;
use App\Models\AirbnbThread;
use Illuminate\Support\Facades\Log;
use RuntimeException;

class AirbnbDealSync
{
    public function __construct(
        private readonly BitrixRest $bitrixRest,
        private readonly BitrixOAuth $oauth,
    ) {}

    /**
     * Create or update a HK Sales deal from one parsed Airbnb email.
     *
     * @param  array<string, mixed>  $parsed
     * @return array{status: string, deal_id: int, contact_id: int}
     */
    public function sync(array $parsed, string $messageId, bool $dryRun = false): array
    {
        $logger = Log::channel('airbnb');
        $messageId = trim($messageId);
        if ($messageId === '') {
            throw new RuntimeException('Airbnb email has no Message-ID.');
        }

        $existingMessage = AirbnbMessage::query()->where('message_id', $messageId)->first();
        if ($existingMessage !== null) {
            $logger->info('AIRBNB_SKIP_DUP_MESSAGE', [
                'message_id' => $messageId,
                'deal_id' => $existingMessage->deal_id,
            ]);

            return [
                'status' => 'skip_dup',
                'deal_id' => (int) $existingMessage->deal_id,
                'contact_id' => 0,
            ];
        }

        $threadKey = (string) $parsed['thread_key'];
        $thread = $this->findThread($parsed);
        $domain = $this->oauth->normalizeDomain((string) config('airbnb.portal_domain'));

        if ($thread !== null) {
            if ($dryRun) {
                return [
                    'status' => 'dry_comment',
                    'deal_id' => (int) $thread->deal_id,
                    'contact_id' => (int) $thread->contact_id,
                ];
            }

            $this->rememberThreadKey($thread, $parsed);
            $this->addComment($domain, (int) $thread->deal_id, $parsed, false);
            AirbnbMessage::query()->create([
                'message_id' => $messageId,
                'thread_key' => $threadKey,
                'kind' => (string) $parsed['kind'],
                'deal_id' => (int) $thread->deal_id,
            ]);
            $logger->info('AIRBNB_COMMENT_ADDED', [
                'deal_id' => $thread->deal_id,
                'thread_key' => $threadKey,
                'kind' => $parsed['kind'],
            ]);

            return [
                'status' => 'commented',
                'deal_id' => (int) $thread->deal_id,
                'contact_id' => (int) $thread->contact_id,
            ];
        }

        $existingDealId = $this->findDealIdByOrigin($domain, $threadKey);
        if ($dryRun) {
            return [
                'status' => $existingDealId > 0 ? 'dry_link' : 'dry_create',
                'deal_id' => $existingDealId,
                'contact_id' => 0,
            ];
        }

        $contactId = $this->createContact($domain, $parsed, $threadKey);
        $dealId = $existingDealId > 0 ? $existingDealId : $this->createDeal($domain, $parsed, $threadKey, $contactId);

        AirbnbThread::query()->create([
            'thread_key' => $threadKey,
            'deal_id' => $dealId,
            'contact_id' => $contactId,
            'guest_name' => (string) $parsed['guest_name'],
            'listing_title' => (string) $parsed['listing_title'],
            'listing_id' => (string) $parsed['listing_id'],
        ]);
        AirbnbMessage::query()->create([
            'message_id' => $messageId,
            'thread_key' => $threadKey,
            'kind' => (string) $parsed['kind'],
            'deal_id' => $dealId,
        ]);
        $this->addComment($domain, $dealId, $parsed, true);
        $logger->info('AIRBNB_DEAL_CREATED', [
            'deal_id' => $dealId,
            'contact_id' => $contactId,
            'thread_key' => $threadKey,
            'kind' => $parsed['kind'],
            'guest_name' => $parsed['guest_name'],
        ]);

        return [
            'status' => 'created',
            'deal_id' => $dealId,
            'contact_id' => $contactId,
        ];
    }

    /**
     * @param  array<string, mixed>  $parsed
     */
    private function createContact(string $domain, array $parsed, string $threadKey): int
    {
        $response = $this->bitrixRest->postJson('crm.item.add', [
            'entityTypeId' => 3,
            'fields' => [
                'name' => (string) $parsed['guest_name'],
                'sourceId' => (string) config('airbnb.source_id'),
                'originatorId' => (string) config('airbnb.originator_id'),
                'originId' => $threadKey,
                'opened' => 'Y',
            ],
        ], $domain);

        $contactId = (int) data_get($response, 'result.item.id', 0);
        if ($contactId <= 0) {
            throw new RuntimeException('Bitrix did not return Airbnb contact id.');
        }

        return $contactId;
    }

    /**
     * @param  array<string, mixed>  $parsed
     */
    private function createDeal(string $domain, array $parsed, string $threadKey, int $contactId): int
    {
        $fields = [
            'title' => trim((string) $parsed['guest_name']).' Airbnb',
            'categoryId' => (int) config('airbnb.category_id'),
            'stageId' => (string) config('airbnb.stage_id'),
            'sourceId' => (string) config('airbnb.source_id'),
            'contactId' => $contactId,
            'contactIds' => [$contactId],
            'currencyId' => (string) config('airbnb.currency_id'),
            'opened' => 'Y',
            'originatorId' => (string) config('airbnb.originator_id'),
            'originId' => $threadKey,
            'comments' => $this->dealComments($parsed),
        ];
        if (! empty($parsed['check_in'])) {
            $fields['begindate'] = (string) $parsed['check_in'];
        }
        if (! empty($parsed['check_out'])) {
            $fields['closedate'] = (string) $parsed['check_out'];
        }

        $response = $this->bitrixRest->postJson('crm.item.add', [
            'entityTypeId' => 2,
            'fields' => $fields,
        ], $domain);

        $dealId = (int) data_get($response, 'result.item.id', 0);
        if ($dealId <= 0) {
            throw new RuntimeException('Bitrix did not return Airbnb deal id.');
        }

        return $dealId;
    }

    private function findDealIdByOrigin(string $domain, string $threadKey): int
    {
        $response = $this->bitrixRest->postJson('crm.item.list', [
            'entityTypeId' => 2,
            'select' => ['id', 'originatorId', 'originId'],
            'filter' => [
                'originatorId' => (string) config('airbnb.originator_id'),
                'originId' => $threadKey,
            ],
        ], $domain);

        $items = data_get($response, 'result.items', []);
        if (! is_array($items) || $items === []) {
            return 0;
        }

        return (int) ($items[0]['id'] ?? 0);
    }

    /**
     * Find a local thread by exact key, or by a unique reservation/thread pair.
     *
     * @param  array<string, mixed>  $parsed
     */
    private function findThread(array $parsed): ?AirbnbThread
    {
        $threadKey = (string) $parsed['thread_key'];
        $thread = AirbnbThread::query()->where('thread_key', $threadKey)->first();
        if ($thread !== null) {
            return $thread;
        }

        $listingId = trim((string) $parsed['listing_id']);
        $guestName = mb_strtolower(trim((string) $parsed['guest_name']));
        if ($listingId === '' || $guestName === '') {
            return null;
        }

        $incomingReservation = str_starts_with($threadKey, 'reservation:');
        $matches = AirbnbThread::query()
            ->where('listing_id', $listingId)
            ->get()
            ->filter(function (AirbnbThread $row) use ($guestName, $incomingReservation): bool {
                if (mb_strtolower($row->guest_name) !== $guestName) {
                    return false;
                }

                $rowReservation = str_starts_with($row->thread_key, 'reservation:');

                return $incomingReservation ? ! $rowReservation : $rowReservation;
            })
            ->unique('deal_id')
            ->values();

        if ($matches->count() !== 1) {
            if ($matches->count() > 1) {
                Log::channel('airbnb')->info('AIRBNB_LINK_AMBIGUOUS', [
                    'thread_key' => $threadKey,
                    'listing_id' => $listingId,
                    'guest_name' => $parsed['guest_name'],
                    'deal_ids' => $matches->pluck('deal_id')->all(),
                ]);
            }

            return null;
        }

        /** @var AirbnbThread $match */
        $match = $matches->first();
        Log::channel('airbnb')->info('AIRBNB_THREAD_LINKED', [
            'thread_key' => $threadKey,
            'deal_id' => $match->deal_id,
            'matched_key' => $match->thread_key,
        ]);

        return $match;
    }

    /**
     * Store an extra reservation/thread key for an already linked deal.
     *
     * @param  array<string, mixed>  $parsed
     */
    private function rememberThreadKey(AirbnbThread $thread, array $parsed): void
    {
        $threadKey = (string) $parsed['thread_key'];
        if ($thread->thread_key === $threadKey) {
            return;
        }

        if (AirbnbThread::query()->where('thread_key', $threadKey)->exists()) {
            return;
        }

        AirbnbThread::query()->create([
            'thread_key' => $threadKey,
            'deal_id' => (int) $thread->deal_id,
            'contact_id' => (int) $thread->contact_id,
            'guest_name' => (string) $parsed['guest_name'],
            'listing_title' => (string) $parsed['listing_title'],
            'listing_id' => (string) $parsed['listing_id'],
        ]);
    }

    /**
     * @param  array<string, mixed>  $parsed
     */
    private function addComment(string $domain, int $dealId, array $parsed, bool $created): void
    {
        $this->bitrixRest->postJson('crm.timeline.comment.add', [
            'fields' => [
                'ENTITY_ID' => $dealId,
                'ENTITY_TYPE' => 'deal',
                'COMMENT' => $this->timelineComment($parsed, $created),
            ],
        ], $domain);
    }

    /**
     * @param  array<string, mixed>  $parsed
     */
    private function dealComments(array $parsed): string
    {
        return $this->timelineComment($parsed, true);
    }

    /**
     * @param  array<string, mixed>  $parsed
     */
    private function timelineComment(array $parsed, bool $created): string
    {
        $lines = [
            $created ? 'Airbnb: новая заявка' : 'Airbnb: новое сообщение',
            'Тип: '.(string) $parsed['kind'],
            'Гость: '.(string) $parsed['guest_name'],
        ];
        if ((string) $parsed['listing_title'] !== '') {
            $lines[] = 'Объект: '.(string) $parsed['listing_title'];
        }
        if (! empty($parsed['check_in']) || ! empty($parsed['check_out'])) {
            $lines[] = 'Даты: '.trim((string) ($parsed['check_in'] ?? '').' → '.(string) ($parsed['check_out'] ?? ''));
        }
        if ((string) $parsed['guests'] !== '') {
            $lines[] = 'Гости: '.(string) $parsed['guests'];
        }
        if ((string) $parsed['earnings_total'] !== '') {
            $lines[] = 'Выплата: '.(string) $parsed['earnings_total'];
        }
        if ((string) $parsed['message_text'] !== '') {
            $lines[] = 'Сообщение: '.(string) $parsed['message_text'];
        }
        if ((string) $parsed['thread_url'] !== '') {
            $lines[] = 'Тред: '.(string) $parsed['thread_url'];
        }
        if ((string) $parsed['listing_url'] !== '') {
            $lines[] = 'Листинг: '.(string) $parsed['listing_url'];
        }

        return implode("\n", $lines);
    }
}
