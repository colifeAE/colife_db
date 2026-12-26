<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class AirbnbCollectState extends Model
{
    protected $table = 'airbnb_collect_state';

    protected $fillable = [
        'last_collected_on',
        'uidvalidity',
        'last_uid',
    ];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'last_collected_on' => 'date',
            'uidvalidity' => 'integer',
            'last_uid' => 'integer',
        ];
    }
}
