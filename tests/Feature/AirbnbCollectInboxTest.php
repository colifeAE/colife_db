<?php

namespace Tests\Feature;

use App\Jobs\CollectAirbnbInbox;
use App\Models\AirbnbCollectState;
use App\Services\AirbnbDealSync;
use App\Services\AirbnbEmailParser;
use App\Services\AirbnbInbox;
use App\Services\CollectFailureAlert;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class AirbnbCollectInboxTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        config([
            'airbnb.imap_username' => 'hkcolife.listings@gmail.com',
            'airbnb.imap_password' => 'secret',
            'airbnb.since' => '2026-12-24',
            'airbnb.timezone' => 'Asia/Hong_Kong',
        ]);
        Carbon::setTestNow(Carbon::parse('2026-12-26 15:00:00', 'Asia/Hong_Kong'));
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    public function test_first_collect_starts_from_airbnb_since_and_stores_cursor(): void
    {
        $captured = [];
        $this->bindInbox($captured, 1, 89);

        CollectAirbnbInbox::dispatchSync();

        $this->assertSame('2026-12-24', $captured['since']?->timezone('Asia/Hong_Kong')->toDateString());
        $this->assertNull($captured['after_uid']);
        $state = AirbnbCollectState::query()->orderBy('id')->first();
        $this->assertSame('2026-12-26', $state?->last_collected_on?->toDateString());
        $this->assertSame(1, $state?->uidvalidity);
        $this->assertSame(89, $state?->last_uid);
    }

    public function test_next_collect_uses_stored_uid_cursor(): void
    {
        AirbnbCollectState::query()->create([
            'last_collected_on' => '2026-12-25',
            'uidvalidity' => 1,
            'last_uid' => 89,
        ]);
        $captured = [];
        $this->bindInbox($captured, 1, 91);

        CollectAirbnbInbox::dispatchSync();

        $this->assertSame(89, $captured['after_uid']);
        $this->assertSame(1, $captured['uidvalidity']);
        $this->assertSame(91, AirbnbCollectState::query()->orderBy('id')->first()?->last_uid);
    }

    public function test_dry_run_does_not_move_cursor(): void
    {
        AirbnbCollectState::query()->create([
            'last_collected_on' => '2026-12-25',
            'uidvalidity' => 1,
            'last_uid' => 89,
        ]);
        $captured = [];
        $this->bindInbox($captured, 1, 91);

        CollectAirbnbInbox::dispatchSync(true);

        $this->assertSame(89, $captured['after_uid']);
        $state = AirbnbCollectState::query()->orderBy('id')->first();
        $this->assertSame('2026-12-25', $state?->last_collected_on?->toDateString());
        $this->assertSame(89, $state?->last_uid);
    }

    public function test_invalid_email_does_not_block_cursor(): void
    {
        AirbnbCollectState::query()->create([
            'last_collected_on' => '2026-12-25',
            'uidvalidity' => 1,
            'last_uid' => 89,
        ]);
        $captured = [];
        $this->bindInbox($captured, 1, 90, [[
            'uid' => 90,
            'message_id' => 'bad-inquiry',
            'subject' => 'Mei sent an inquiry for Jan 15 – May 15, 2027',
            'template' => 'BOOKING_INITIAL_INQUIRY',
            'text' => 'RESPOND TO MEI’S INQUIRY',
            'reply_to' => '',
            'from' => 'noreply@airbnb.com',
            'date' => Carbon::parse('2026-12-26 01:00:00', 'UTC'),
        ]]);
        $dealSync = $this->createMock(AirbnbDealSync::class);
        $dealSync->expects($this->never())->method('sync');
        $this->app->instance(AirbnbDealSync::class, $dealSync);

        CollectAirbnbInbox::dispatchSync();

        $this->assertSame(90, AirbnbCollectState::query()->orderBy('id')->first()?->last_uid);
    }

    public function test_bitrix_failure_does_not_move_cursor(): void
    {
        AirbnbCollectState::query()->create([
            'last_collected_on' => '2026-12-25',
            'uidvalidity' => 1,
            'last_uid' => 89,
        ]);
        $captured = [];
        $this->bindInbox($captured, 1, 90, [[
            'uid' => 90,
            'message_id' => 'ok-inquiry',
            'subject' => 'Mei sent an inquiry for Jan 15 – May 15, 2027',
            'template' => 'BOOKING_INITIAL_INQUIRY',
            'text' => "RESPOND TO MEI’S INQUIRY\nhttps://www.airbnb.com/hosting/thread/2770298022",
            'reply_to' => '',
            'from' => 'noreply@airbnb.com',
            'date' => Carbon::parse('2026-12-26 01:00:00', 'UTC'),
        ]]);
        $dealSync = $this->createMock(AirbnbDealSync::class);
        $dealSync->expects($this->once())
            ->method('sync')
            ->willThrowException(new \RuntimeException('Bitrix did not return Airbnb contact id.'));
        $this->app->instance(AirbnbDealSync::class, $dealSync);

        try {
            CollectAirbnbInbox::dispatchSync();
            $this->fail('Bitrix failure must stop collect.');
        } catch (\RuntimeException $e) {
            $this->assertSame('Bitrix did not return Airbnb contact id.', $e->getMessage());
        }

        $this->assertSame(89, AirbnbCollectState::query()->orderBy('id')->first()?->last_uid);
    }

    public function test_since_option_rescans_by_date(): void
    {
        AirbnbCollectState::query()->create([
            'last_collected_on' => '2026-12-25',
            'uidvalidity' => 1,
            'last_uid' => 89,
        ]);
        $captured = [];
        $this->bindInbox($captured, 1, 91);

        CollectAirbnbInbox::dispatchSync(false, '2026-12-24');

        $this->assertSame('2026-12-24', $captured['since']?->timezone('Asia/Hong_Kong')->toDateString());
        $this->assertNull($captured['after_uid']);
    }

    /**
     * @param  array<string, mixed>  $captured
     * @param  list<array<string, mixed>>  $emails
     */
    private function bindInbox(array &$captured, int $uidValidity, int $lastUid, array $emails = []): void
    {
        $inbox = $this->createMock(AirbnbInbox::class);
        $inbox->expects($this->once())
            ->method('fetch')
            ->willReturnCallback(function (?Carbon $since, ?int $afterUid, ?int $expectedValidity) use (&$captured, $uidValidity, $lastUid, $emails): array {
                $captured = [
                    'since' => $since?->copy(),
                    'after_uid' => $afterUid,
                    'uidvalidity' => $expectedValidity,
                ];

                return [
                    'uidvalidity' => $uidValidity,
                    'last_uid' => $lastUid,
                    'emails' => $emails,
                ];
            });

        $this->app->instance(AirbnbInbox::class, $inbox);
        $this->app->instance(AirbnbEmailParser::class, new AirbnbEmailParser);
        $this->app->instance(AirbnbDealSync::class, $this->createMock(AirbnbDealSync::class));
        $this->app->instance(CollectFailureAlert::class, $this->createMock(CollectFailureAlert::class));
    }
}
