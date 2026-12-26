<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('airbnb_collect_state')) {
            return;
        }

        Schema::create('airbnb_collect_state', function (Blueprint $table) {
            $table->id();
            $table->date('last_collected_on');
            $table->unsignedBigInteger('uidvalidity')->nullable();
            $table->unsignedBigInteger('last_uid')->nullable();
            $table->timestamps();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('airbnb_collect_state');
    }
};
