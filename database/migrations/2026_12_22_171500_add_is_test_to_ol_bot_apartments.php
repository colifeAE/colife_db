<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * @var list<string>
     */
    private array $testListingUids = [
        '518952402443',
        '791862827053',
        '840803611863',
        '653301849363',
    ];

    /**
     * Run the migrations.
     */
    public function up(): void
    {
        if (! Schema::hasTable('ol_bot_apartments')) {
            return;
        }

        if (! Schema::hasColumn('ol_bot_apartments', 'is_test')) {
            Schema::table('ol_bot_apartments', function (Blueprint $table) {
                $table->boolean('is_test')->default(false)->after('text_body');
            });
        }

        DB::table('ol_bot_apartments')
            ->whereIn('uid', $this->testListingUids)
            ->update(['is_test' => true]);
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        if (! Schema::hasTable('ol_bot_apartments') || ! Schema::hasColumn('ol_bot_apartments', 'is_test')) {
            return;
        }

        Schema::table('ol_bot_apartments', function (Blueprint $table) {
            $table->dropColumn('is_test');
        });
    }
};
