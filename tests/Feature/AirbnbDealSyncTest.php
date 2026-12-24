<?php

namespace Tests\Feature;

use App\Models\AirbnbThread;
use App\Services\AirbnbDealSync;
use App\Services\BitrixOAuth;
use App\Services\BitrixRest;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class AirbnbDealSyncTest extends TestCase
{
    use RefreshDatabase;

    public function test_reservation_attaches_to_unique_inquiry_deal(): void
    {
        AirbnbThread::query()->create([
            'thread_key' => 'thread:2764534920',
            'deal_id' => 5001,
            'contact_id' => 6001,
            'guest_name' => 'Jean-Luc',
            'listing_title' => 'Beautiful Room',
            'listing_id' => '1841906413081670618',
        ]);

        $sync = $this->syncWithoutBitrixWrites();
        $result = $sync->sync($this->reservationParsed(), 'msg-rtb-1');

        $this->assertSame('commented', $result['status']);
        $this->assertSame(5001, $result['deal_id']);
        $this->assertTrue(AirbnbThread::query()->where('thread_key', 'reservation:HM9DYPFBHP')->where('deal_id', 5001)->exists());
    }

    public function test_guest_message_attaches_to_unique_reservation_deal(): void
    {
        AirbnbThread::query()->create([
            'thread_key' => 'reservation:HM9DYPFBHP',
            'deal_id' => 5002,
            'contact_id' => 6002,
            'guest_name' => 'JEAN-LUC',
            'listing_title' => 'Beautiful Room',
            'listing_id' => '1841906413081670618',
        ]);

        $sync = $this->syncWithoutBitrixWrites();
        $result = $sync->sync($this->messageParsed(), 'msg-thread-1');

        $this->assertSame('commented', $result['status']);
        $this->assertSame(5002, $result['deal_id']);
        $this->assertTrue(AirbnbThread::query()->where('thread_key', 'thread:2764534920')->where('deal_id', 5002)->exists());
    }

    public function test_reservation_does_not_guess_when_two_inquiry_deals_match(): void
    {
        AirbnbThread::query()->create([
            'thread_key' => 'thread:2762092072',
            'deal_id' => 5003,
            'contact_id' => 6003,
            'guest_name' => 'Alexandra',
            'listing_title' => 'HKU',
            'listing_id' => '1836213694749130758',
        ]);
        AirbnbThread::query()->create([
            'thread_key' => 'thread:2762190646',
            'deal_id' => 5004,
            'contact_id' => 6004,
            'guest_name' => 'Alexandra',
            'listing_title' => 'HKU',
            'listing_id' => '1836213694749130758',
        ]);

        $bitrix = $this->createMock(BitrixRest::class);
        $bitrix->method('postJson')->willReturnCallback(function (string $method, array $payload): array {
            if ($method === 'crm.item.list') {
                return ['result' => ['items' => []]];
            }
            if ($method === 'crm.item.add' && (int) ($payload['entityTypeId'] ?? 0) === 3) {
                return ['result' => ['item' => ['id' => 7001]]];
            }
            if ($method === 'crm.item.add' && (int) ($payload['entityTypeId'] ?? 0) === 2) {
                return ['result' => ['item' => ['id' => 8001]]];
            }

            return ['result' => 1];
        });

        $oauth = $this->createMock(BitrixOAuth::class);
        $oauth->method('normalizeDomain')->willReturn('colifepacific.bitrix24.com');

        $sync = new AirbnbDealSync($bitrix, $oauth);
        $result = $sync->sync($this->alexandraReservationParsed(), 'msg-rtb-amb');

        $this->assertSame('created', $result['status']);
        $this->assertSame(8001, $result['deal_id']);
        $this->assertTrue(AirbnbThread::query()->where('thread_key', 'reservation:HMPDCATXEY')->where('deal_id', 8001)->exists());
    }

    /**
     * @return array<string, mixed>
     */
    private function reservationParsed(): array
    {
        return [
            'kind' => 'reservation',
            'thread_key' => 'reservation:HM9DYPFBHP',
            'guest_name' => 'JEAN-LUC',
            'listing_title' => 'Beautiful Room',
            'listing_id' => '1841906413081670618',
            'listing_url' => 'https://www.airbnb.com/rooms/1841906413081670618',
            'thread_url' => 'https://www.airbnb.com/hosting/reservations/details/HM9DYPFBHP',
            'check_in' => '2027-01-06',
            'check_out' => '2027-02-05',
            'guests' => '1 adult',
            'message_text' => 'Reservation request HM9DYPFBHP',
            'reply_to' => '',
            'earnings_total' => '',
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function messageParsed(): array
    {
        return [
            'kind' => 'message',
            'thread_key' => 'thread:2764534920',
            'guest_name' => 'JEAN-LUC',
            'listing_title' => 'Beautiful Room',
            'listing_id' => '1841906413081670618',
            'listing_url' => 'https://www.airbnb.com/rooms/1841906413081670618',
            'thread_url' => 'https://www.airbnb.com/hosting/thread/2764534920',
            'check_in' => '2027-01-06',
            'check_out' => '2027-02-05',
            'guests' => '1 adult',
            'message_text' => 'Hello',
            'reply_to' => '',
            'earnings_total' => '',
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function alexandraReservationParsed(): array
    {
        return [
            'kind' => 'reservation',
            'thread_key' => 'reservation:HMPDCATXEY',
            'guest_name' => 'ALEXANDRA',
            'listing_title' => 'HKU',
            'listing_id' => '1836213694749130758',
            'listing_url' => 'https://www.airbnb.com/rooms/1836213694749130758',
            'thread_url' => 'https://www.airbnb.com/hosting/reservations/details/HMPDCATXEY',
            'check_in' => '2026-12-26',
            'check_out' => '2027-01-25',
            'guests' => '1 adult',
            'message_text' => 'Reservation request HMPDCATXEY',
            'reply_to' => '',
            'earnings_total' => '',
        ];
    }

    private function syncWithoutBitrixWrites(): AirbnbDealSync
    {
        $bitrix = $this->createMock(BitrixRest::class);
        $bitrix->expects($this->once())
            ->method('postJson')
            ->with('crm.timeline.comment.add')
            ->willReturn(['result' => 1]);

        $oauth = $this->createMock(BitrixOAuth::class);
        $oauth->method('normalizeDomain')->willReturn('colifepacific.bitrix24.com');

        return new AirbnbDealSync($bitrix, $oauth);
    }
}
