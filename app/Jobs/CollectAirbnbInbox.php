<?php

namespace App\Jobs;

use App\Exceptions\AirbnbInvalidEmailException;
use App\Models\AirbnbCollectState;
use App\Services\AirbnbDealSync;
use App\Services\AirbnbEmailParser;
use App\Services\AirbnbInbox;
use App\Services\CollectFailureAlert;
use Carbon\Carbon;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Support\Facades\Log;
use RuntimeException;
use Throwable;

class CollectAirbnbInbox
{
    use Dispatchable;

    public function __construct(
        public readonly bool $dryRun = false,
        public readonly ?string $since = null,
    ) {}

    /**
     * Read Airbnb mailbox and create or update HK Sales deals.
     *
     * @return array{processed: int, created: int, commented: int, skipped: int, ignored: int}
     */
    public function handle(
        AirbnbInbox $inbox,
        AirbnbEmailParser $parser,
        AirbnbDealSync $dealSync,
        CollectFailureAlert $collectFailureAlert,
    ): array {
        $logger = Log::channel('airbnb');
        $username = trim((string) config('airbnb.imap_username'));
        $password = (string) config('airbnb.imap_password');
        if ($username === '' || $password === '') {
            $logger->warning('Airbnb collect skipped: IMAP credentials are not configured.');

            return [
                'processed' => 0,
                'created' => 0,
                'commented' => 0,
                'skipped' => 0,
                'ignored' => 0,
            ];
        }

        $timezone = (string) config('airbnb.timezone', 'Asia/Hong_Kong');
        $sinceDate = $this->resolveSinceDate($timezone);
        $since = Carbon::parse($sinceDate, $timezone)->startOfDay()->utc();
        $state = AirbnbCollectState::query()->orderBy('id')->first();
        $afterUid = $this->resolveAfterUid($state);
        $uidValidity = $state?->uidvalidity;

        $stats = [
            'processed' => 0,
            'created' => 0,
            'commented' => 0,
            'skipped' => 0,
            'ignored' => 0,
        ];

        try {
            $fetched = $inbox->fetch($since, $afterUid, $uidValidity);
            foreach ($fetched['emails'] as $email) {
                if (trim($email['message_id']) === '') {
                    $stats['skipped']++;
                    $logger->warning('AIRBNB_SKIP_INVALID', [
                        'uid' => $email['uid'],
                        'error' => 'Airbnb email has no Message-ID.',
                    ]);

                    continue;
                }

                try {
                    $parsed = $parser->parse(
                        $email['template'],
                        $email['subject'],
                        $email['text'],
                        $email['reply_to'],
                    );
                } catch (AirbnbInvalidEmailException $e) {
                    $stats['skipped']++;
                    $logger->warning('AIRBNB_SKIP_INVALID', [
                        'uid' => $email['uid'],
                        'message_id' => $email['message_id'],
                        'template' => $email['template'],
                        'error' => $e->getMessage(),
                    ]);

                    continue;
                }
                if ($parsed === null) {
                    $stats['ignored']++;
                    $logger->info('AIRBNB_SKIP_TEMPLATE', [
                        'uid' => $email['uid'],
                        'template' => $email['template'],
                        'subject' => $email['subject'],
                    ]);

                    continue;
                }

                $result = $dealSync->sync($parsed, $email['message_id'], $this->dryRun);
                $stats['processed']++;
                if ($result['status'] === 'created' || $result['status'] === 'dry_create') {
                    $stats['created']++;
                } elseif ($result['status'] === 'commented' || $result['status'] === 'dry_comment') {
                    $stats['commented']++;
                } else {
                    $stats['skipped']++;
                }

                $logger->info('AIRBNB_EMAIL_HANDLED', [
                    'uid' => $email['uid'],
                    'message_id' => $email['message_id'],
                    'status' => $result['status'],
                    'deal_id' => $result['deal_id'],
                    'guest_name' => $parsed['guest_name'],
                    'kind' => $parsed['kind'],
                    'dry_run' => $this->dryRun,
                ]);
            }

            $this->rememberCursor($timezone, $fetched['uidvalidity'], $fetched['last_uid']);
            $logger->info('AIRBNB_COLLECT_OK', $stats + [
                'since' => $sinceDate,
                'last_uid' => $fetched['last_uid'],
                'dry_run' => $this->dryRun,
            ]);

            return $stats;
        } catch (Throwable $e) {
            $logger->error('Airbnb collect failed', [
                'error' => $e->getMessage(),
            ]);
            $collectFailureAlert->notify(
                'airbnb_collect_failed',
                '🏠',
                'Airbnb collect упал',
                'HK',
                'проверь AIRBNB_IMAP_* и OAuth ГК',
                $e,
            );

            throw $e instanceof RuntimeException ? $e : new RuntimeException($e->getMessage(), 0, $e);
        }
    }

    /**
     * Resolve the mailbox start date from CLI override, last successful collect, or AIRBNB_SINCE.
     */
    private function resolveSinceDate(string $timezone): string
    {
        if ($this->since !== null && $this->since !== '') {
            return $this->since;
        }

        $floor = (string) config('airbnb.since');
        $stored = AirbnbCollectState::query()->orderBy('id')->value('last_collected_on');
        if ($stored === null) {
            return $floor;
        }

        $storedDate = Carbon::parse((string) $stored, $timezone)->toDateString();

        return $storedDate > $floor ? $storedDate : $floor;
    }

    /**
     * Use the stored IMAP UID unless the caller forced a date scan.
     */
    private function resolveAfterUid(?AirbnbCollectState $state): ?int
    {
        if ($this->since !== null && $this->since !== '') {
            return null;
        }

        $lastUid = (int) ($state?->last_uid ?? 0);

        return $lastUid > 0 ? $lastUid : null;
    }

    /**
     * Persist the successful collect date and IMAP UID cursor.
     */
    private function rememberCursor(string $timezone, int $uidValidity, int $lastUid): void
    {
        if ($this->dryRun) {
            return;
        }

        $payload = [
            'last_collected_on' => Carbon::now($timezone)->toDateString(),
            'uidvalidity' => $uidValidity,
            'last_uid' => $lastUid,
        ];
        $state = AirbnbCollectState::query()->orderBy('id')->first();
        if ($state === null) {
            AirbnbCollectState::query()->create($payload);

            return;
        }

        $state->fill($payload);
        $state->save();
    }
}
