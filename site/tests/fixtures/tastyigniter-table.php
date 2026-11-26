<?php

// CLI-only bridge for the isolated TastyIgniter release in test-restaurant-provider.mjs.
declare(strict_types=1);

use Carbon\Carbon;
use Igniter\Admin\Models\Status;
use Igniter\Local\Models\Location;
use Igniter\Reservation\Classes\BookingManager;
use Igniter\Reservation\Models\Reservation;
use Igniter\System\Models\Settings;
use Illuminate\Support\Facades\DB;

require '/fixture/vendor/autoload.php';
$app = require '/fixture/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

if (PHP_SAPI !== 'cli' || !app()->environment('local') || config('database.connections.mysql.host') !== 'restaurant-db'
    || config('mail.default') !== 'array' || config('app.timezone') !== 'UTC') {
    throw new RuntimeException('Disposable restaurant environment required.');
}
$input = json_decode(stream_get_contents(STDIN), true, flags: JSON_THROW_ON_ERROR);
$op = $input['op'] ?? '';
$venue = 'Oron Test Kitchen';
if ($op === 'seed') {
    // Seed the fixture's own policy. A merchant may instead leave new requests pending.
    $location = Location::findOrFail(1);
    $location->location_name = $venue;
    $location->save();
    $confirmed = Status::where('status_for', 'reservation')->where('status_name', 'Confirmed')->firstOrFail();
    Settings::set('default_reservation_status', $confirmed->getKey());
    echo json_encode(['seeded'=>true]);
    exit;
}
echo json_encode(DB::transaction(function () use ($input, $op, $venue) {
    $location = Location::where('location_name', $venue)->lockForUpdate()->sole();
    $base = ['provider'=>'tastyigniter-local-v1', 'venue'=>$location->location_name, 'zone'=>'UTC'];
    $key = $input['key'] ?? '';
    if (!in_array($op, ['quote','read','book'], true) || ($op !== 'quote' && !preg_match('/^dining:[a-f0-9]{64}$/D', $key))) {
        throw new InvalidArgumentException('Invalid request');
    }
    // The location lock serializes capacity allocation and lookup-by-correlation across retries.
    $read = function () use ($location, $base, $key) {
        $rows = Reservation::where('location_id', $location->getKey())->where('comment', $key)->limit(2)->get();
        if ($rows->count() !== 1) return $base + ['state'=>$rows->isEmpty()?'absent':'ambiguous'];
        $r = $rows->first();
        return $base + ['state'=>'record','key'=>$r->comment,'reference'=>'TI-'.$r->getKey(),
            'date'=>$r->getRawOriginal('reserve_date'),'slot'=>substr($r->getRawOriginal('reserve_time'),0,5),
            'party'=>(int)$r->guest_num,'guest'=>$r->first_name.' '.$r->last_name,'status'=>$r->status?->status_name,
            'tables'=>$r->tables->pluck('id')->map(fn($id)=>(int)$id)->values()->all()];
    };
    if ($op === 'read') return $read();
    if ($op === 'book' && ($existing = $read())['state'] !== 'absent') return $existing;

    $date = $input['date'] ?? '';
    $slot = $input['slot'] ?? '';
    $party = $input['party'] ?? 0;
    if (!is_int($party) || !preg_match('/^\d{4}-\d{2}-\d{2}$/D', $date) || !preg_match('/^([01]\d|2[0-3]):[0-5]\d$/D', $slot)) {
        throw new InvalidArgumentException('Invalid time or party');
    }
    $when = Carbon::createFromFormat('!Y-m-d H:i', $date.' '.$slot, 'UTC');
    $manager = resolve(BookingManager::class);
    $manager->useLocation($location);
    $available = $when->format('Y-m-d H:i') === $date.' '.$slot && $when->isFuture()
        && $party >= $location->getMinReservationGuestCount() && $party <= $location->getMaxReservationGuestCount()
        && $when->gte(now()->addDays($location->getMinReservationAdvanceTime())->startOfDay())
        && $when->lte(now()->addDays($location->getMaxReservationAdvanceTime())->endOfDay())
        && $manager->makeTimeSlots($when->copy()->startOfDay())->contains(fn($time)=>$time->format('H:i') === $slot)
        && $manager->getNextBookableTable($when, $party)->isNotEmpty();
    if ($op === 'quote' || !$available) return $base + ['state'=>$available?'available':'unavailable','date'=>$date,'slot'=>$slot,'party'=>$party];
    $row = $manager->saveReservation($manager->loadReservation(), ['sdateTime'=>$when->format('Y-m-d H:i'),
        'guest'=>$party,'first_name'=>'Oron','last_name'=>'Fixture','email'=>'guest@example.invalid','telephone'=>'','comment'=>$key]);
    if (!$row->tables()->exists() && !$row->autoAssignTable()) throw new RuntimeException('No available table');
    return $read();
}), JSON_THROW_ON_ERROR);
