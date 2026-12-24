<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class AirbnbMessage extends Model
{
    protected $fillable = [
        'message_id',
        'thread_key',
        'kind',
        'deal_id',
    ];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'deal_id' => 'integer',
        ];
    }
}
