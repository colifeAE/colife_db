<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('airbnb_threads')) {
            Schema::create('airbnb_threads', function (Blueprint $table) {
                $table->id();
                $table->string('thread_key')->unique();
                $table->unsignedBigInteger('deal_id');
                $table->unsignedBigInteger('contact_id');
                $table->string('guest_name');
                $table->string('listing_title')->nullable();
                $table->string('listing_id')->nullable();
                $table->timestamps();

                $table->index('deal_id');
            });
        }

        if (! Schema::hasTable('airbnb_messages')) {
            Schema::create('airbnb_messages', function (Blueprint $table) {
                $table->id();
                $table->string('message_id')->unique();
                $table->string('thread_key');
                $table->string('kind', 32);
                $table->unsignedBigInteger('deal_id');
                $table->timestamps();

                $table->index('thread_key');
            });
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('airbnb_messages');
        Schema::dropIfExists('airbnb_threads');
    }
};
