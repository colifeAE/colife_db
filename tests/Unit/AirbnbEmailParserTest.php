<?php

namespace Tests\Unit;

use App\Services\AirbnbEmailParser;
use Tests\TestCase;

class AirbnbEmailParserTest extends TestCase
{
    public function test_parses_initial_inquiry(): void
    {
        $parser = new AirbnbEmailParser;
        $parsed = $parser->parse(
            'BOOKING_INITIAL_INQUIRY',
            'Mei sent an inquiry for Jan 15 – May 15, 2027',
            <<<'TXT'
RESPOND TO MEI’S INQUIRY

MEI https://www.airbnb.com/hosting/thread/2770298022?thread_type=home_booking

Identity verified · 7 reviews

“How many people are staying in this suite?”

https://www.airbnb.com/rooms/1836213694749130758?src_section=HOST_INITIAL_INQUIRY_EMAIL_HERO_IMAGE

FULLY FURNISHED BRIGHT ROOM NEAR HKU https://www.airbnb.com/users/profile/1

Room hosted by Colife

Check-in            Checkout
Fri, Jan 15, 2027   Sat, May 15, 2027
After 3:00 PM       By 11:00 AM

GUESTS

1 adult

TOTAL (HKD)   $29,101.79 HKD
TXT
        );

        $this->assertNotNull($parsed);
        $this->assertSame('inquiry', $parsed['kind']);
        $this->assertSame('thread:2770298022', $parsed['thread_key']);
        $this->assertSame('Mei', $parsed['guest_name']);
        $this->assertSame('FULLY FURNISHED BRIGHT ROOM NEAR HKU', $parsed['listing_title']);
        $this->assertSame('1836213694749130758', $parsed['listing_id']);
        $this->assertSame('2027-01-15', $parsed['check_in']);
        $this->assertSame('2027-05-15', $parsed['check_out']);
        $this->assertSame('1 adult', $parsed['guests']);
        $this->assertSame('How many people are staying in this suite?', $parsed['message_text']);
        $this->assertSame('$29,101.79 HKD', $parsed['earnings_total']);
    }

    public function test_parses_guest_message(): void
    {
        $parser = new AirbnbEmailParser;
        $parsed = $parser->parse(
            'MESSAGING_NEW_MESSAGE_EMAIL_DIGEST',
            'RE: Inquiry for Fully Furnished Bright Room near HKU , Jan 4 – Feb 3',
            <<<'TXT'
INQUIRY FOR FULLY FURNISHED BRIGHT ROOM NEAR HKU , JAN 4 – FEB 3

   ALEXANDRA

   Booker

   yes
   would you mind send me info about the person who is living
   there ?

Review inquiry
https://www.airbnb.com/hosting/thread/2762190646?thread_type=home_booking

Reply
https://www.airbnb.com/hosting/thread/2762190646?thread_type=home_booking

https://www.airbnb.com/rooms/1836213694749130758

FULLY FURNISHED BRIGHT ROOM NEAR HKU

Rental unit - Private room hosted by Colife

Check-in          Checkout
MONDAY            WEDNESDAY
January 4, 2027   February 3, 2027
3:00 PM           11:00 AM

GUESTS

1 adult
TXT,
            'reply@reply.airbnb.com'
        );

        $this->assertNotNull($parsed);
        $this->assertSame('message', $parsed['kind']);
        $this->assertSame('thread:2762190646', $parsed['thread_key']);
        $this->assertSame('ALEXANDRA', $parsed['guest_name']);
        $this->assertSame("yes\nwould you mind send me info about the person who is living\nthere ?", $parsed['message_text']);
        $this->assertSame('2027-01-04', $parsed['check_in']);
        $this->assertSame('2027-02-03', $parsed['check_out']);
        $this->assertSame('reply@reply.airbnb.com', $parsed['reply_to']);
    }

    public function test_parses_reservation_request(): void
    {
        $parser = new AirbnbEmailParser;
        $parsed = $parser->parse(
            'BOOKING_RTB_TO_HOST',
            'Pending: Reservation Request at Fully Furnished Bright Room near HKU for Dec 26, 2026 – Jan 25, 2027',
            <<<'TXT'
RESPOND TO ALEXANDRA’S REQUEST

Accept/Decline
https://www.airbnb.com/hosting/reservations/details/HMPDCATXEY?isPending=true

Alexandra

https://www.airbnb.com/rooms/1836213694749130758

FULLY FURNISHED BRIGHT ROOM NEAR HKU

Room

Check-in            Checkout
Sat, Dec 26, 2026   Mon, Jan 25, 2027
3:00 PM             11:00 AM

GUESTS

1 adult

potential payout for this
reservation is $7,275 HKD
TXT
        );

        $this->assertNotNull($parsed);
        $this->assertSame('reservation', $parsed['kind']);
        $this->assertSame('reservation:HMPDCATXEY', $parsed['thread_key']);
        $this->assertSame('ALEXANDRA', $parsed['guest_name']);
        $this->assertSame('2026-12-26', $parsed['check_in']);
        $this->assertSame('2027-01-25', $parsed['check_out']);
        $this->assertSame('$7,275 HKD', $parsed['earnings_total']);
    }

    public function test_invalid_inquiry_without_thread_id(): void
    {
        $parser = new AirbnbEmailParser;

        $this->expectException(\App\Exceptions\AirbnbInvalidEmailException::class);
        $parser->parse(
            'BOOKING_INITIAL_INQUIRY',
            'Mei sent an inquiry for Jan 15 – May 15, 2027',
            'RESPOND TO MEI’S INQUIRY',
        );
    }

    public function test_ignores_reminder_template(): void
    {
        $parser = new AirbnbEmailParser;
        $parsed = $parser->parse(
            'RESERVATION_INQUIRIES_REMINDER_SCHEDULER',
            'Reminder: Inquiry for Cozy Private Renovated Room',
            'RESPOND TO JONATHAN’S INQUIRY',
        );

        $this->assertNull($parsed);
    }

    public function test_decodes_mime_subject(): void
    {
        $parser = new AirbnbEmailParser;

        $this->assertSame(
            'Mei sent an inquiry for Jan 15 – May 15, 2027',
            str_replace(["\u{2009}", '–', '—'], [' ', '–', '–'], $parser->decodeSubject('Mei sent an inquiry for Jan =?UTF-8?B?MTXigInigJPigIlNYXk=?= 15, 2027'))
        );
        $this->assertStringContainsString(
            'May 15, 2027',
            $parser->decodeSubject('Mei sent an inquiry for Jan =?UTF-8?B?MTXigInigJPigIlNYXk=?= 15, 2027')
        );
    }
}
