import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SCORE,
  SCORING_V2_START,
  applyMovedWorkoutGrace,
  computeState,
  isRecoveryPlan,
  normalizeExercises,
  normalizeRow,
  parseDuration,
  parseSheetDate,
  publicWorkoutTitle,
  rpeMultiplier,
  scoreWorkout,
  sheetFormat,
  v2Rate,
  validateScoringHeaders,
  workoutStatus,
} from '../sync/sync.mjs';

const iso = (date) => date.toISOString().slice(0, 10);
const LEGACY = new Date(Date.UTC(2026, 10, 16)); // Mon 16 Nov, before the v2 cut-over
const V2 = new Date(Date.UTC(2026, 10, 24)); // Tue 24 Nov, after the v2 cut-over
const legacy = (args) => scoreWorkout({ ...args, date: LEGACY });
const v2 = (args) => scoreWorkout({ status: 'completed', ...args, date: V2 });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 0.1, `${actual} != ${expected}`);

test('scoring constants match the agreed simplified model', () => {
  assert.deepEqual(SCORE, {
    workout: 50,
    perKm: 7,
    rpeRef: 7,
    rpeStep: 0.05,
    v2Base: 20,
    v2RateK: 0.3,
    v2RateRef: 5,
    v2StrengthWeight: 0.6,
    v2CapMin: 120,
    v2DefaultRpe: 5,
  });
  assert.equal(iso(SCORING_V2_START), '2026-11-23');
});

test('scoreWorkout gives 50 points for a non-running workout at RPE 7', () => {
  assert.equal(legacy({ status: 'completed', km: 0, rpe: 7 }), 50);
});

test('scoreWorkout adds 7 points per KM before applying the RPE multiplier', () => {
  assert.equal(legacy({ status: 'completed', km: 8, rpe: 7 }), 106);
  assert.equal(legacy({ status: 'completed', km: 15, rpe: 8 }), 162.8);
  assert.equal(legacy({ status: 'completed', km: 5, rpe: 6 }), 80.8);
});

test('RPE multiplier changes by five percent around RPE 7', () => {
  assert.equal(rpeMultiplier(5), 0.9);
  assert.equal(rpeMultiplier(7), 1);
  assert.equal(rpeMultiplier(10), 1.15);
  assert.equal(rpeMultiplier(''), 1);
  assert.equal(rpeMultiplier(11), 1);
});

test('only completed workouts score and negative KM is ignored', () => {
  assert.equal(legacy({ status: 'rest', km: 10, rpe: 10 }), 0);
  assert.equal(legacy({ status: 'skipped', km: 10, rpe: 10 }), 0);
  assert.equal(legacy({ status: 'pending', km: 10, rpe: 10 }), 0);
  assert.equal(legacy({ status: 'completed', km: -10, rpe: 7 }), 50);
});

test('planned rest always resolves to REST and earns zero points', () => {
  const status = workoutStatus({ isRest: true, logged: true, skipped: false });
  assert.equal(status, 'rest');
  assert.equal(legacy({ status, km: 10, rpe: 10 }), 0);
});

test('v2 scores the reference sessions by time x effort', () => {
  near(v2({ workoutMin: 23, cardioMin: 23, rpe: 9 }), 96.4); // 5k time trial
  near(v2({ workoutMin: 45, cardioMin: 45, rpe: 8 }), 130.7); // threshold 3x2 km
  near(v2({ workoutMin: 60, cardioMin: 60, rpe: 4.5 }), 71.6); // treadmill zone 2
  near(v2({ workoutMin: 32, cardioMin: 32, rpe: 4 }), 43.7); // easy bike
  near(v2({ workoutMin: 47, cardioMin: 0, rpe: 6 }), 58.1); // strength (legs)
  near(v2({ workoutMin: 48, cardioMin: 6.5, rpe: 6 }), 62.4); // strength + ski/row
  near(v2({ workoutMin: 64, cardioMin: 10, rpe: 6 }), 77.2); // strength + 10 min run
  near(v2({ workoutMin: 100, cardioMin: 100, rpe: 5 }), 120); // long run
});

test('v2 ignores KM and caps counted minutes at 120', () => {
  assert.equal(v2({ workoutMin: 150, cardioMin: 150, rpe: 5 }), 140);
  assert.equal(v2({ workoutMin: 30, cardioMin: 30, rpe: 5, km: 20 }), 50);
});

test('v2 rate follows the RPE table and defaults to RPE 5', () => {
  const table = { 4: 0.74, 5: 1, 6: 1.35, 7: 1.82, 8: 2.46, 9: 3.32, 10: 4.48 };
  for (const [rpe, rate] of Object.entries(table)) near(v2Rate(Number(rpe)), rate);
  assert.equal(v2Rate(null), 1);
  assert.equal(v2Rate(''), 1);
  assert.equal(v2Rate(11), 1);
  assert.equal(v2({ workoutMin: 40, cardioMin: 40, rpe: null }), 60);
});

test('v2 handles missing minute columns', () => {
  // no Cardio min: everything counts as strength
  assert.equal(v2({ workoutMin: 50, rpe: 5 }), 50);
  // no Workout time: cardio minutes only
  assert.equal(v2({ cardioMin: 30, rpe: 5 }), 50);
  // neither: base only
  assert.equal(v2({ rpe: 9 }), 20);
});

test('v2 still gives 0 for sessions that were not completed', () => {
  for (const status of ['rest', 'skipped', 'pending']) {
    assert.equal(v2({ status, workoutMin: 60, cardioMin: 60, rpe: 9 }), 0);
  }
});

test('the cut-over date picks the formula by scored date', () => {
  const session = { status: 'completed', km: 8, rpe: 7, workoutMin: 45, cardioMin: 45 };
  assert.equal(scoreWorkout({ ...session, date: new Date(Date.UTC(2026, 10, 22)) }), 106); // Sun 22 Nov: legacy
  assert.equal(scoreWorkout({ ...session, date: SCORING_V2_START }), 102); // Mon 23 Nov: v2
});

test('non-rest rows resolve from Done and the skip grace period', () => {
  assert.equal(workoutStatus({ isRest: false, logged: true, skipped: false }), 'completed');
  assert.equal(workoutStatus({ isRest: false, logged: false, skipped: true }), 'skipped');
  assert.equal(workoutStatus({ isRest: false, logged: false, skipped: false }), 'pending');
});

test('required scoring columns accept KM and the legacy Run KM spelling', () => {
  assert.doesNotThrow(() => validateScoringHeaders(['Date', 'Session', 'Done', 'KM', 'RPE']));
  assert.doesNotThrow(() => validateScoringHeaders(['Done', 'Date', 'Session', 'Run KM', 'RPE']));
  assert.throws(
    () => validateScoringHeaders(['Date', 'Session', 'Done', 'RPE']),
    /missing required scoring columns: KM/,
  );
  assert.throws(
    () => validateScoringHeaders(['Date', 'Session', 'KM']),
    /missing required scoring columns: DONE, RPE/,
  );
});

test('parseSheetDate handles plan dates and rejects invalid dates', () => {
  assert.equal(iso(parseSheetDate('Mon 22 Jun')), '2026-06-22');
  assert.equal(iso(parseSheetDate('Sat 27 Jun')), '2026-06-27'); // Budapest pre-season rows must not land after RACE_START
  assert.equal(iso(parseSheetDate('Mon 9 Nov')), '2026-11-09');
  assert.equal(iso(parseSheetDate('Jan 11')), '2027-01-11');
  assert.equal(iso(parseSheetDate('Sat 10 Apr')), '2027-04-10');
  assert.equal(iso(parseSheetDate('July 6')), '2026-07-06');
  assert.equal(iso(parseSheetDate('2026-07-08')), '2026-07-08');
  assert.equal(parseSheetDate('2026-02-30'), null);
  assert.equal(parseSheetDate('31 Jun'), null);
});

test('normalizeRow reads explicit scoring values from Andrea coach-log rows', () => {
  const format = {
    name: 'coach',
    headers: [
      'Date', 'Day', 'Wk', 'Session (coach fills detailed each week)',
      'My result (weights / reps / time)', 'RPE', 'Notes', 'Weight AM', 'Done', 'KM',
    ],
  };
  const row = ['Mon 6 Jul', 'Mon', '3', 'KEY RUN', '6km done', '8.5', '', '', 'TRUE', '6.03'];
  const normalized = normalizeRow(row, format, new Date('2026-07-09T10:00:00Z'));

  assert.equal(iso(normalized.date), '2026-07-06');
  assert.equal(normalized.planned, 'KEY RUN');
  assert.equal(normalized.sessionTitle, 'KEY RUN');
  assert.equal(normalized.result, '6km done');
  assert.equal(normalized.rpeRaw, '8.5');
  assert.equal(normalized.km, 6.03);
  assert.equal(normalized.cardioMin, 0);
  assert.equal(normalized.workoutMin, 0);
  assert.equal(normalized.logged, true);
  assert.equal(normalized.skipped, false);
});

test('normalizeRow reads Workout time and Cardio min in both layouts', () => {
  const today = new Date('2026-11-25T10:00:00Z');
  const coach = normalizeRow(
    ['Tue 24 Nov', 'STRENGTH + RUN', 'TRUE', '2', '6', '64', '10'],
    { name: 'coach', headers: ['Date', 'Session', 'Done', 'KM', 'RPE', 'Workout time', 'Cardio min'] },
    today,
  );
  assert.equal(coach.workoutMin, 64);
  assert.equal(coach.cardioMin, 10);

  const checkbox = normalizeRow(
    ['TRUE', '3', 'Build', '1', 'Tue 24 Nov', 'Strength', 'Gym', 'Legs', '', '', '6', '0', '', '6,5', '48'],
    {
      name: 'checkbox',
      headers: [
        'Done', 'Week', 'Phase', '#', 'Date', 'Session', 'Location', 'What to do',
        'Coaching cue', 'Actually done', 'RPE', 'KM', 'Actual Date', 'Cardio min', 'Workout time',
      ],
    },
    today,
  );
  assert.equal(checkbox.workoutMin, 48);
  assert.equal(checkbox.cardioMin, 6.5);
});

const LOG_HEADERS = [
  'Done', 'Date', 'Session', 'Type', 'RPE', 'Workout min', 'Cardio min', 'Run km',
  'Ski km', 'Row km', 'Bike km', 'Swim km', 'Details', 'Avg HR', 'Max HR',
];

test('sheetFormat recognises the shared race log and both older layouts', () => {
  assert.equal(sheetFormat(LOG_HEADERS), 'log');
  assert.equal(sheetFormat(['Date', 'Session', 'Done', 'KM', 'RPE', 'My result (weights, reps, time)']), 'coach');
  assert.equal(sheetFormat(['Done', 'Week', 'Date', 'Session', 'What to do', 'RPE', 'KM']), 'checkbox');
  assert.doesNotThrow(() => validateScoringHeaders(LOG_HEADERS));
});

test('normalizeRow reads the shared race log, data-only columns included', () => {
  const today = new Date('2026-11-28T10:00:00Z');
  const format = { name: 'log', headers: LOG_HEADERS };
  const n = normalizeRow(
    ['TRUE', '2026-11-24', 'Lower body + ski + bike', 'Strength', '6', '78', '26', '0', '3', '', '5', '', 'Trap bar 75x6', '109', '142'],
    format,
    today,
  );
  assert.equal(iso(n.date), '2026-11-24');
  assert.equal(iso(n.idDate), '2026-11-24');
  assert.equal(n.sessionTitle, 'Lower body + ski + bike');
  assert.equal(n.rpeRaw, '6');
  assert.equal(n.workoutMin, 78);
  assert.equal(n.cardioMin, 26);
  assert.equal(n.km, 0);
  assert.deepEqual([n.skiKm, n.rowKm, n.bikeKm, n.swimKm], [3, 0, 5, 0]);
  assert.deepEqual([n.avgHr, n.maxHr], [109, 142]);
  assert.equal(n.result, 'Trap bar 75x6');
  assert.equal(n.details, 'Trap bar 75x6'); // shown on hover in the public log
  assert.equal(n.notes, '');
  assert.equal(n.logged, true);
  near(scoreWorkout({ status: 'completed', km: n.km, rpe: n.rpeRaw, cardioMin: n.cardioMin, workoutMin: n.workoutMin, date: n.date }), 97.2);

  // short rows (no HR) and empty template rows
  const noHr = normalizeRow(['TRUE', '2026-11-15', 'Strength', 'Strength', '5', '60', '0', '0'], format, today);
  assert.deepEqual([noHr.avgHr, noHr.maxHr, noHr.skiKm], [null, null, 0]);
  assert.equal(normalizeRow(['FALSE'], format, today), null);
});

test('Andrea free text no longer marks a workout complete without Done', () => {
  const format = {
    name: 'coach',
    headers: ['Date', 'Day', 'Wk', 'Session', 'My result', 'RPE', 'Notes', 'Done', 'KM'],
  };
  const row = ['Wed 8 Jul', 'Wed', '3', 'STRENGTH A', 'Completed everything', '9', '', 'FALSE', '4'];
  const normalized = normalizeRow(row, format, new Date('2026-07-11T10:00:00Z'));

  assert.equal(normalized.logged, false);
  assert.equal(normalized.skipped, true);
  assert.equal(normalized.result, '');
  assert.equal(normalized.km, 4);
});

test('normalizeRow reads Paw checkbox values and preserves actual workout date', () => {
  const format = {
    name: 'checkbox',
    headers: [
      'Done', 'Week', 'Phase', '#', 'Date', 'Session', 'Location', 'What to do',
      'Coaching cue', 'Actually done', 'RPE', 'KM', 'Actual Date',
    ],
  };
  const row = [
    'TRUE', '1', 'Foundation', '2', 'Tue 7 Jul', 'Run - Intervals', 'Park',
    '5 x 800m hard', 'Even splits', 'Total distance: 6.03km', '7.5', '6.03', 'July 8',
  ];
  const normalized = normalizeRow(row, format, new Date('2026-07-09T10:00:00Z'));

  assert.equal(iso(normalized.idDate), '2026-07-07');
  assert.equal(iso(normalized.date), '2026-07-08');
  assert.equal(normalized.rpeRaw, '7.5');
  assert.equal(normalized.km, 6.03);
  assert.equal(normalized.logged, true);
  assert.equal(normalized.planned, 'Run - Intervals — 5 x 800m hard');
  assert.equal(normalized.sessionTitle, 'Run - Intervals');
});

test('negative spreadsheet KM is clamped to zero', () => {
  const format = {
    name: 'coach',
    headers: ['Date', 'Session', 'Done', 'KM', 'RPE'],
  };
  const normalized = normalizeRow(
    ['July 8', 'Strength', 'TRUE', '-5', '7'],
    format,
    new Date('2026-07-09T10:00:00Z'),
  );

  assert.equal(normalized.km, 0);
});

test('moved workouts do not create a skipped row on the same actual date', () => {
  const rows = applyMovedWorkoutGrace([
    {
      date: parseSheetDate('July 6'),
      idDate: parseSheetDate('July 6'),
      planned: 'Strength',
      logged: false,
      skipped: true,
    },
    {
      date: parseSheetDate('July 6'),
      idDate: parseSheetDate('July 11'),
      planned: 'Long Run',
      logged: true,
      skipped: false,
    },
  ]);

  assert.equal(rows[0].skipped, false);
  assert.equal(rows[1].skipped, false);
});

test('computeState totals the simplified workout metrics', () => {
  const state = computeState([
    { date: '2026-07-06', status: 'completed', points: 106, km: 8 },
    { date: '2026-07-07', status: 'completed', points: 50, km: 0 },
    { date: '2026-07-08', status: 'rest', points: 0, km: 0 },
  ], new Date('2026-07-08T10:00:00Z'));

  assert.equal(state.total_points, 156);
  assert.equal(state.week_points, 156);
  assert.equal(state.total_km, 8);
  assert.equal(state.total_kg, 0);
  assert.equal(state.sessions_completed, 2);
  assert.equal(state.sessions_skipped, 0);
});

test('recovery detection works and public titles use the Session column verbatim', () => {
  assert.equal(isRecoveryPlan('Rest — mobility only'), true);
  assert.equal(isRecoveryPlan('Travel day. Intervals were moved. Rest or easy shakeout.'), true);
  assert.equal(isRecoveryPlan('Intervals 5x800m with 90s jog recovery'), false);
  assert.equal(publicWorkoutTitle('  Football / Soccer  '), 'Football / Soccer');
  assert.equal(publicWorkoutTitle('Run - Intervals'), 'Run - Intervals');
  assert.equal(publicWorkoutTitle(''), 'Workout');
});

test('normalizeExercises keeps HYROX stations and burpees from the Exercises tab', () => {
  const athletes = [{ id: 'paul', name: 'Paw' }, { id: 'andrea', name: 'Andrea' }];
  const rows = [
    ['Date', 'Athlete', 'Exercise', 'Sets', 'Reps', 'Distance m', 'Weight kg', 'Time', 'Context', 'Notes'],
    ['2026-11-10', 'Paw', 'Trap bar deadlift', '4', '8', '', '60', '', 'Fresh'],
    ['2026-11-13', 'Paw', 'SkiErg', '1', '', '1000', '', '4:40', 'Fresh', 'private note'],
    ['2026-11-20', 'Paw', 'SkiErg', '1', '', '1000', '', '4:37', 'Circuit'],
    ['2026-11-20', 'Paw', 'Walking lunges', '1', '50', '', '20', '2:12', 'Circuit'],
    ['2026-11-21', 'Andrea', 'Burpees', '', '30', '', '', '', ''],
    ['2026-11-02', 'Paw', 'Wall balls', '1', '50', '', '6', '1:50', 'Fresh'], // before day 1
    ['2026-11-22', 'Someone', 'Row', '1', '', '500', '', '1:50', 'Fresh'], // unknown athlete
  ];
  const out = normalizeExercises(rows, athletes);
  assert.deepEqual(out.map((x) => [x.athlete_id, x.station, x.time_sec, x.context]), [
    ['paul', 'SkiErg', 280, 'fresh'],
    ['paul', 'SkiErg', 277, 'circuit'],
    ['paul', 'Sandbag lunges', 132, 'circuit'],
    ['andrea', 'Burpees', null, null],
  ]);
  assert.equal(out[3].sets, 1); // blank sets count once
  assert.equal(out[0].distance_m, 1000);
  assert.equal(new Set(out.map((x) => x.id)).size, out.length);
  assert.ok(!('notes' in out[0]));
  assert.throws(() => normalizeExercises([['Date', 'Session']], athletes), /header/);
});

test('parseDuration reads m:ss and h:mm:ss', () => {
  assert.equal(parseDuration('4:40'), 280);
  assert.equal(parseDuration('1:02:03'), 3723);
  assert.equal(parseDuration('0:00'), null);
  assert.equal(parseDuration('fast'), null);
});
