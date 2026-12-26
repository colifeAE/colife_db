<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('airbnb_collect_state')) {
            return;
        }

        Schema::table('airbnb_collect_state', function (Blueprint $table) {
            if (! Schema::hasColumn('airbnb_collect_state', 'uidvalidity')) {
                $table->unsignedBigInteger('uidvalidity')->nullable()->after('last_collected_on');
            }
            if (! Schema::hasColumn('airbnb_collect_state', 'last_uid')) {
                $table->unsignedBigInteger('last_uid')->nullable()->after('uidvalidity');
            }
        });
    }

    public function down(): void
    {
        if (! Schema::hasTable('airbnb_collect_state')) {
            return;
        }

        Schema::table('airbnb_collect_state', function (Blueprint $table) {
            if (Schema::hasColumn('airbnb_collect_state', 'last_uid')) {
                $table->dropColumn('last_uid');
            }
            if (Schema::hasColumn('airbnb_collect_state', 'uidvalidity')) {
                $table->dropColumn('uidvalidity');
            }
        });
    }
};
