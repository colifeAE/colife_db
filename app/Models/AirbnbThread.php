<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class AirbnbThread extends Model
{
    protected $fillable = [
        'thread_key',
        'deal_id',
        'contact_id',
        'guest_name',
        'listing_title',
        'listing_id',
    ];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'deal_id' => 'integer',
            'contact_id' => 'integer',
        ];
    }
}
