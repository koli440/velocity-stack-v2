process.env.TZ = 'Europe/Prague'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  sportFromStrava, sportFromWahoo, sportFromGarminType, sportFromFit, activitySport, otherSportLabel, isSportFlavour, SPORTS, sportInfo,
} from '../sportType.js'
import { ACTIVITY_TYPES, isNonRideActivity, isTrackActivity, normalizeActivityType } from '../activityType.js'
import { prepareAnalysis } from '../gymAnalysis.js'
import { buildActivityInsert } from '../activityRecord.js'
import { activityLoad, FITNESS_ENDURANCE_TYPES } from '../fitnessForm.js'
import { activityToEvent, activityChipLabel } from '../calendar.js'
import { activityDiscipline, pickAutoLinkCandidate, linkableActivities } from '../plannedWorkouts.js'
import { checkRaceLink, linkableRaceActivities } from '../calendarRaces.js'
import { generateActivityName, isGenericActivityName, TITLE_POOLS } from '../activityNaming.js'
import { garminSportFromSummary } from '../garmin.js'
import { isImportableWorkout } from '../wahoo.js'
import { rideTypeLabel } from '../rideType.js'
import { ICON_SET } from '../iconSet.js'

test('Nordic skiing and ice skating map from every provider', () => {
  assert.equal(sportFromStrava('NordicSki'), 'nordic_ski')
  assert.equal(sportFromStrava('BackcountrySki'), 'backcountry_ski')
  assert.equal(sportFromStrava('RollerSki'), 'roller_ski')
  assert.equal(sportFromStrava('IceSkate'), 'ice_skate')
  assert.equal(sportFromWahoo(30), 'nordic_ski')
  assert.equal(sportFromWahoo(32), 'ice_skate')
  assert.equal(sportFromGarminType('CROSS_COUNTRY_SKIING_WS'), 'nordic_ski')
  assert.equal(sportFromGarminType('SKATE_SKIING_WS'), 'skate_ski')
  assert.equal(sportFromGarminType('BACKCOUNTRY_SKIING_SNOWBOARDING_WS'), 'backcountry_ski')
  assert.equal(sportFromGarminType('SKATING_WS'), 'ice_skate')
  assert.equal(sportFromFit({ sport: 'cross_country_skiing' }), 'nordic_ski')
  assert.equal(sportFromFit({ sport: 'cross_country_skiing', sub_sport: 'skate_skiing' }), 'skate_ski')
  assert.equal(sportFromFit({ sport: 'alpine_skiing', sub_sport: 'backcountry' }), 'backcountry_ski')
  assert.equal(sportFromFit({ sport: 'ice_skating' }), 'ice_skate')
})

test('every other sport is Other; untyped items, transitions and motorsports are not activities', () => {
  for (const t of ['Walk', 'Hike', 'Rowing', 'Yoga', 'AlpineSki', 'Snowboard', 'InlineSkate', 'Golf', 'SomethingNew']) assert.equal(sportFromStrava(t), 'other', t)
  assert.equal(sportFromStrava(undefined), null)
  assert.equal(sportFromStrava(''), null)
  for (const id of [6, 9, 29, 33, 47, 66, 255]) assert.equal(sportFromWahoo(id), 'other', String(id))
  for (const id of [17, 63, 65, null, undefined, '']) assert.equal(sportFromWahoo(id), null, String(id))
  assert.equal(sportFromGarminType('WALKING'), 'other')
  assert.equal(sportFromGarminType('INLINE_SKATING'), 'other')
  assert.equal(sportFromGarminType('RESORT_SKIING_SNOWBOARDING_WS'), 'other')
  assert.equal(sportFromGarminType('TRANSITION_V2'), null)
  assert.equal(sportFromGarminType(''), null)
  assert.equal(sportFromFit({ sport: 'rowing' }), 'other')
  assert.equal(sportFromFit({ sport: 'inline_skating' }), 'other')
  assert.equal(sportFromFit({ sport: 'alpine_skiing' }), 'other')
  // Unchanged: no sport / generic stay undecided (callers treat them as rides), transitions are skipped.
  assert.equal(sportFromFit({}), null)
  assert.equal(sportFromFit({ sport: 'generic' }), null)
  assert.equal(sportFromFit({ sport: 'transition' }), null)
  assert.equal(sportFromFit({ sport: 'fitness_equipment', sub_sport: 'indoor_cycling' }), 'indoor')
  assert.equal(garminSportFromSummary({ sport: 'generic' }), 'other')
  assert.equal(garminSportFromSummary({}), 'road')
  assert.equal(garminSportFromSummary({ sport: 'transition' }), null)
})

test('Wahoo imports any recorded workout with a file', () => {
  assert.ok(isImportableWorkout({ workout_type_id: 30, workout_summary: { file: { url: 'u' } } }))
  assert.ok(isImportableWorkout({ workout_type_id: 66, workout_summary: { file: { url: 'u' } } }))
  assert.ok(!isImportableWorkout({ workout_type_id: 30, workout_summary: { file: { url: 'u' }, manual: true } }))
  assert.ok(!isImportableWorkout({ workout_type_id: 30, workout_summary: {} }))
  assert.ok(!isImportableWorkout({ workout_type_id: 17, workout_summary: { file: { url: 'u' } } }))
})

test('Other activities are labelled with the source name', () => {
  assert.equal(otherSportLabel('Walk'), 'Walk')
  assert.equal(otherSportLabel('InlineSkate'), 'Inline skate')
  assert.equal(otherSportLabel('STAND_UP_PADDLEBOARDING_V2'), 'Stand up paddleboarding')
  assert.equal(otherSportLabel('RESORT_SKIING_SNOWBOARDING_WS'), 'Resort skiing snowboarding')
  assert.equal(otherSportLabel('rowing'), 'Rowing')
  assert.equal(otherSportLabel('66'), 'Yoga')
  assert.equal(otherSportLabel('255'), null)
  assert.equal(otherSportLabel('OTHER'), null)
  assert.equal(otherSportLabel(null), null)
  assert.deepEqual(activitySport({ activity_type: 'other', source_sport: 'Hike' }), { key: 'other', label: 'Hike', icon: 'activity', tone: 'slate' })
  assert.equal(activitySport({ activity_type: 'other' }).label, 'Other')
  assert.equal(activitySport({ activity_type: 'ski', ride_type: 'skate_ski' }).label, 'Skate ski')
  assert.equal(activitySport({ activity_type: 'ski' }).key, 'nordic_ski')
  assert.equal(activitySport({ activity_type: 'skate', ride_type: 'ice_skate' }).label, 'Ice skate')
  assert.ok(isSportFlavour({ activity_type: 'ski', ride_type: 'nordic_ski' }))
  assert.equal(rideTypeLabel('roller_ski'), 'Roller ski')
  for (const s of Object.values(SPORTS)) assert.ok(ICON_SET[s.icon], s.icon)
})

test('activity types: new ones are known non-ride types, never track sessions', () => {
  for (const t of ['ski', 'skate', 'other']) {
    assert.ok(ACTIVITY_TYPES.includes(t))
    assert.equal(normalizeActivityType(t), t)
    assert.ok(isNonRideActivity({ activity_type: t }))
    assert.ok(!isTrackActivity({ activity_type: t, track_id: 'x' }))
    assert.ok(FITNESS_ENDURANCE_TYPES.includes(t))
  }
  assert.ok(!isNonRideActivity({ activity_type: 'ride' }))
})

test('prepareAnalysis keeps the full analysis for skiing, skating and Other under their own type', () => {
  const ski = prepareAnalysis({ summary: { sport: 'cross_country_skiing', sub_sport: 'skate_skiing', avg_hr: 150 }, curves: { HeartRate: {} } })
  assert.equal(ski.activityType, 'ski')
  assert.equal(ski.sport, 'skate_ski')
  assert.equal(ski.rideType, 'skate_ski')
  assert.deepEqual(ski.curves, { HeartRate: {} })
  const hinted = prepareAnalysis({ summary: {} }, null, 'ice_skate')
  assert.equal(hinted.activityType, 'skate')
  assert.equal(hinted.rideType, 'ice_skate')
  const walk = prepareAnalysis({ summary: { sport: 'walking' } })
  assert.equal(walk.activityType, 'other')
  assert.equal(walk.rideType, 'other')
  assert.equal(walk.sourceSport, 'walking')
  const provider = prepareAnalysis({ summary: {}, sourceSport: 'Yoga' }, 'other', 'other')
  assert.equal(provider.sourceSport, 'Yoga')
  // Rides are untouched.
  assert.equal(prepareAnalysis({ summary: { sport: 'cycling' } }).activityType, 'ride')
  assert.equal(prepareAnalysis({ summary: {} }).activityType, 'ride')
})

test('stored rows: no track, gear or cycling power load; Other keeps its source name', () => {
  const summary = { start_time: '2027-01-01T10:00:00Z', normalized_power_w: 200, elapsed_time_s: 3600, avg_hr: 150 }
  const ski = buildActivityInsert(summary, { userId: 'u', ftpWatts: 250, chainring: 48, cog: 15, trackId: 't', rideType: 'nordic_ski', activityType: 'ski' })
  assert.equal(ski.activity_type, 'ski')
  assert.equal(ski.ride_type, 'nordic_ski')
  assert.equal(ski.training_load, null)
  assert.equal(ski.track_id, null)
  assert.equal(ski.chainring, null)
  assert.ok(!('source_sport' in ski))
  const other = buildActivityInsert(summary, { userId: 'u', rideType: 'other', activityType: 'other', sourceSport: 'Walk' })
  assert.equal(other.activity_type, 'other')
  assert.equal(other.source_sport, 'Walk')
  assert.equal(other.title, 'Activity')
  const ride = buildActivityInsert(summary, { userId: 'u', sourceSport: 'Walk' })
  assert.ok(!('source_sport' in ride))
  assert.ok(!('activity_type' in ride))
})

test('skiing, skating and Other count toward fitness from heart rate', () => {
  for (const t of ['ski', 'skate', 'other']) {
    const r = activityLoad({ activity_type: t, moving_time_s: 3600, avg_hr: 150, lt2_hr_at_activity: 170 })
    assert.equal(r.load, Math.round((150 / 170) ** 2 * 1000) / 10, t)
    assert.equal(r.estimated, true)
    assert.equal(activityLoad({ activity_type: t, moving_time_s: 3600 }), null, `${t} without HR`)
  }
})

test('calendar: own discipline, label and chip; never linked to planned workouts or races', () => {
  const ev = activityToEvent({ id: 'a', activity_date: '2027-01-02T09:00:00Z', activity_type: 'ski', ride_type: 'roller_ski', moving_time_s: 3600 })
  assert.equal(ev.discipline, 'ski')
  assert.equal(ev.sportLabel, 'Roller ski')
  assert.equal(ev.sportIcon, 'ski')
  const other = activityToEvent({ id: 'b', activity_date: '2027-01-02T09:00:00Z', activity_type: 'other', ride_type: 'other', source_sport: 'Hike' })
  assert.equal(other.discipline, 'other')
  assert.equal(activityChipLabel(other), 'Hike')
  assert.equal(activityChipLabel({ discipline: 'skate' }), 'Ice skate')
  assert.equal(activityDiscipline({ activity_type: 'skate' }), 'skate')
  const workout = { id: 'w', workout_date: '2027-01-02', discipline: 'ride', status: 'planned' }
  assert.equal(pickAutoLinkCandidate([workout], { activity_type: 'ski' }, '2027-01-02'), null)
  assert.equal(pickAutoLinkCandidate([{ ...workout, discipline: 'other' }], { activity_type: 'other' }, '2027-01-02'), null)
  const day = new Date(2027, 0, 2, 10)
  assert.deepEqual(linkableActivities(workout, [workout], [{ id: 'x', kind: 'activity', date: day, discipline: 'ski' }]), [])
  assert.deepEqual(linkableRaceActivities({ id: 'r', race_date: '2027-01-02' }, [], [{ id: 'x', kind: 'activity', date: day, discipline: 'other' }]), [])
  assert.match(checkRaceLink({ day: '2027-01-02', activityId: 'x', activities: [{ id: 'x', date: day, discipline: 'skate' }] }), /skating/)
})

test('names: own pools for skiing, skating and Other; generic source names are replaced', () => {
  for (const g of ['Morning Nordic Ski', 'Nordic Ski', 'Evening Walk', 'Ice Skate', 'Cross Country Skiing', 'Afternoon Hike']) assert.ok(isGenericActivityName(g), g)
  const ski = generateActivityName({ seed: 's', activityType: 'ski', sport: 'nordic_ski' })
  assert.ok(TITLE_POOLS.ski_generic.some((t) => ski.endsWith(t)), ski)
  const roller = generateActivityName({ seed: 's', activityType: 'ski', sport: 'roller_ski' })
  assert.ok(TITLE_POOLS.ski_roller.some((t) => roller.endsWith(t)), roller)
  const skate = generateActivityName({ seed: 's', activityType: 'skate', sport: 'ice_skate' })
  assert.ok(TITLE_POOLS.skate_generic.some((t) => skate.endsWith(t)), skate)
  const other = generateActivityName({ seed: 's', activityType: 'other', sport: 'other' })
  assert.ok(TITLE_POOLS.other_generic.some((t) => other.endsWith(t)), other)
  assert.equal(sportInfo('other').activityType, 'other')
})
