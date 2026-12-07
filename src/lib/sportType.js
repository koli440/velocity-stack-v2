// src/lib/sportType.js
//
// One source-independent sport model. Every import path (Strava, Intervals.icu, Wahoo, Garmin, .fit upload / bulk
// import) maps its own type names to a canonical sport key here, and the workload computation, the calendar and the
// activity feed all read the same keys.
//
// A canonical sport is stored as:
//   activities.activity_type  'ride' | 'run' | 'swim' | 'ski' | 'skate' | 'gym' | 'other'
//   activities.ride_type      the flavour: road (default, unset), mtb, gravel, ebike, indoor, virtual, track (rides)
//                             run, trail_run, treadmill_run (runs); pool_swim, open_water_swim (swims);
//                             nordic_ski, skate_ski, backcountry_ski, roller_ski (Nordic skiing); ice_skate (skating);
//                             other (every remaining sport; the source's own name is kept in activities.source_sport);
//                             null for gym sessions
// Every sport a provider reports is imported: what has no canonical key here becomes 'other'.

export const RIDE_SPORTS = Object.freeze(['road', 'mtb', 'gravel', 'ebike', 'indoor', 'virtual'])
export const RUN_SPORTS = Object.freeze(['run', 'trail_run', 'treadmill_run'])
export const SWIM_SPORTS = Object.freeze(['pool_swim', 'open_water_swim'])
export const SKI_SPORTS = Object.freeze(['nordic_ski', 'skate_ski', 'backcountry_ski', 'roller_ski'])
export const SKATE_SPORTS = Object.freeze(['ice_skate'])
/** Activity types that are neither rides nor gym: own flavour in ride_type, no track, gear or power load. */
export const NON_RIDE_TYPES = Object.freeze(['run', 'swim', 'ski', 'skate', 'other'])
export const isNonRideType = (t) => NON_RIDE_TYPES.includes(t)

/** key -> { activityType, rideType, label, icon, tone }. `rideType` is null where the DB default applies. */
export const SPORTS = Object.freeze({
  road: { activityType: 'ride', rideType: null, label: 'Ride', icon: 'bike', tone: 'emerald' },
  mtb: { activityType: 'ride', rideType: 'mtb', label: 'MTB', icon: 'mountain', tone: 'emerald' },
  gravel: { activityType: 'ride', rideType: 'gravel', label: 'Gravel', icon: 'gravel', tone: 'emerald' },
  ebike: { activityType: 'ride', rideType: 'ebike', label: 'E-bike', icon: 'ebike', tone: 'emerald' },
  indoor: { activityType: 'ride', rideType: 'indoor', label: 'Indoor ride', icon: 'trainer', tone: 'emerald' },
  virtual: { activityType: 'ride', rideType: 'virtual', label: 'Virtual ride', icon: 'trainer', tone: 'emerald' },
  run: { activityType: 'run', rideType: 'run', label: 'Run', icon: 'run', tone: 'sky' },
  trail_run: { activityType: 'run', rideType: 'trail_run', label: 'Trail run', icon: 'run', tone: 'sky' },
  treadmill_run: { activityType: 'run', rideType: 'treadmill_run', label: 'Treadmill run', icon: 'run', tone: 'sky' },
  pool_swim: { activityType: 'swim', rideType: 'pool_swim', label: 'Pool swim', icon: 'swim', tone: 'cyan' },
  open_water_swim: { activityType: 'swim', rideType: 'open_water_swim', label: 'Open water swim', icon: 'swim', tone: 'cyan' },
  nordic_ski: { activityType: 'ski', rideType: 'nordic_ski', label: 'Nordic ski', icon: 'ski', tone: 'indigo' },
  skate_ski: { activityType: 'ski', rideType: 'skate_ski', label: 'Skate ski', icon: 'ski', tone: 'indigo' },
  backcountry_ski: { activityType: 'ski', rideType: 'backcountry_ski', label: 'Backcountry ski', icon: 'ski', tone: 'indigo' },
  roller_ski: { activityType: 'ski', rideType: 'roller_ski', label: 'Roller ski', icon: 'ski', tone: 'indigo' },
  ice_skate: { activityType: 'skate', rideType: 'ice_skate', label: 'Ice skate', icon: 'skate', tone: 'teal' },
  gym: { activityType: 'gym', rideType: null, label: 'Gym', icon: 'flame', tone: 'violet' },
  other: { activityType: 'other', rideType: 'other', label: 'Other', icon: 'activity', tone: 'slate' },
})

export const RUN_RIDE_TYPES = Object.freeze(['run', 'trail_run', 'treadmill_run'])
export const isRunRideType = (v) => RUN_RIDE_TYPES.includes(v)
export const isSwimRideType = (v) => SWIM_SPORTS.includes(v)
export const isSkiRideType = (v) => SKI_SPORTS.includes(v)

export const sportInfo = (key) => (key && SPORTS[key]) || null

/**
 * Sports imported from the provider's summary when it has no streams (pool swims, manual entries...): swims, skiing,
 * skating and Other. Rides and runs keep needing streams.
 */
export const isSummarySport = (key) => ['swim', 'ski', 'skate', 'other'].includes(sportInfo(key)?.activityType)

// ---- Provider mappings ----

const STRAVA = {
  Ride: 'road', Handcycle: 'road', VirtualRide: 'virtual', EBikeRide: 'ebike', EMountainBikeRide: 'ebike',
  GravelRide: 'gravel', MountainBikeRide: 'mtb',
  Run: 'run', TrailRun: 'trail_run', VirtualRun: 'treadmill_run',
  Swim: 'pool_swim', OpenWaterSwim: 'open_water_swim',
  WeightTraining: 'gym', Workout: 'gym', Crossfit: 'gym', HighIntensityIntervalTraining: 'gym',
  NordicSki: 'nordic_ski', BackcountrySki: 'backcountry_ski', RollerSki: 'roller_ski', IceSkate: 'ice_skate',
}
/** Strava / Intervals.icu type -> canonical sport; any other non-empty type is 'other', a missing one null. */
export const sportFromStrava = (type) => {
  const t = String(type ?? '').trim()
  return t ? (STRAVA[t] ?? 'other') : null
}
// Intervals.icu uses the same activity type names as Strava.
export const sportFromIntervals = sportFromStrava

const WAHOO = {
  0: 'road', 11: 'gravel', 12: 'indoor', 13: 'mtb', 14: 'road', 15: 'road', 16: 'road', 49: 'indoor', 61: 'indoor',
  64: 'ebike', 68: 'virtual', 70: 'road',
  1: 'run', 3: 'run', 4: 'trail_run', 5: 'treadmill_run', 67: 'run', 71: 'treadmill_run',
  25: 'pool_swim', 26: 'open_water_swim',
  42: 'gym', 43: 'gym',
  30: 'nordic_ski', 31: 'ice_skate', 32: 'ice_skate',
}
// Not workouts: motorcycling, multisport transitions and the TICKR offline placeholder.
const WAHOO_NOT_ACTIVITIES = new Set([17, 63, 65])
/** Wahoo workout_type_id -> canonical sport; every other workout is 'other' (null: no id, or not an activity). */
export const sportFromWahoo = (typeId) => {
  if (typeId === null || typeId === undefined || typeId === '') return null
  const id = Number(typeId)
  if (!Number.isInteger(id) || WAHOO_NOT_ACTIVITIES.has(id)) return null
  return WAHOO[id] ?? 'other'
}

const GARMIN_RIDES = {
  CYCLING: 'road', ROAD_BIKING: 'road', TRACK_CYCLING: 'road', RECUMBENT_CYCLING: 'road', BMX: 'road',
  MOUNTAIN_BIKING: 'mtb', DOWNHILL_BIKING: 'mtb', ENDURO_MTB: 'mtb', E_ENDURO_MTB: 'ebike', E_BIKE_MOUNTAIN: 'ebike', E_BIKE_FITNESS: 'ebike',
  GRAVEL_CYCLING: 'gravel', CYCLOCROSS: 'gravel',
  INDOOR_CYCLING: 'indoor', VIRTUAL_RIDE: 'virtual', HANDCYCLING: 'road',
  RUNNING: 'run', STREET_RUNNING: 'run', TRACK_RUNNING: 'run', TRAIL_RUNNING: 'trail_run', ULTRA_RUN: 'trail_run',
  TREADMILL_RUNNING: 'treadmill_run', INDOOR_RUNNING: 'treadmill_run', VIRTUAL_RUN: 'treadmill_run',
  LAP_SWIMMING: 'pool_swim', SWIMMING: 'pool_swim', OPEN_WATER_SWIMMING: 'open_water_swim',
  STRENGTH_TRAINING: 'gym',
  CROSS_COUNTRY_SKIING: 'nordic_ski', CLASSIC_SKIING: 'nordic_ski', SKATE_SKIING: 'skate_ski',
  BACKCOUNTRY_SKIING: 'backcountry_ski', BACKCOUNTRY_SKIING_SNOWBOARDING: 'backcountry_ski', ROLLER_SKIING: 'roller_ski',
  SKATING: 'ice_skate', ICE_SKATING: 'ice_skate',
}
// Not sports: multisport transitions and motorsports.
const GARMIN_NOT_ACTIVITIES = new Set(['TRANSITION', 'MOTORCYCLING', 'ATV', 'MOTOCROSS'])
/** Garmin Activity API appendix A name -> canonical sport ('_V2' / '_WS' stripped); other sports are 'other'. */
export const sportFromGarminType = (type) => {
  const key = String(type ?? '').trim().toUpperCase().replace(/_(V2|WS)$/, '')
  if (!key || GARMIN_NOT_ACTIVITIES.has(key)) return null
  return GARMIN_RIDES[key] ?? 'other'
}

/**
 * FIT session sport / sub_sport (as printed by analyze.py) -> canonical sport. Other named sports are 'other';
 * null for no sport, 'generic' (callers decide, old head units write it for rides) and transitions.
 */
export function sportFromFit(summary) {
  if (summary?.activity_type === 'gym') return 'gym'
  const sport = String(summary?.sport ?? '').toLowerCase()
  const sub = String(summary?.sub_sport ?? '').toLowerCase()
  if (sport === 'cycling' || sport === 'e_biking') {
    if (sport === 'e_biking' || sub.startsWith('e_bike')) return 'ebike'
    if (sub === 'mountain' || sub === 'downhill') return 'mtb'
    if (sub === 'gravel_cycling' || sub === 'cyclocross') return 'gravel'
    if (sub === 'virtual_activity') return 'virtual'
    if (sub === 'indoor_cycling' || sub === 'spin' || sub === 'generic_indoor') return 'indoor'
    return 'road'
  }
  if (sport === 'running') {
    if (sub === 'trail') return 'trail_run'
    if (sub === 'treadmill' || sub === 'indoor_running' || sub === 'virtual_activity') return 'treadmill_run'
    return 'run'
  }
  if (sport === 'swimming') return sub === 'open_water' ? 'open_water_swim' : 'pool_swim'
  // Indoor trainers that write the fitness-equipment sport were always read as rides.
  if (sport === 'fitness_equipment' && ['indoor_cycling', 'spin', 'virtual_activity'].includes(sub)) return sub === 'virtual_activity' ? 'virtual' : 'indoor'
  if (sport === 'cross_country_skiing') return sub === 'skate_skiing' ? 'skate_ski' : 'nordic_ski'
  if (sport === 'alpine_skiing' && sub === 'backcountry') return 'backcountry_ski'
  if (sport === 'ice_skating') return 'ice_skate'
  if (!sport || sport === 'generic' || sport === 'all' || sport === 'transition' || sport === 'motorcycling' || /^\d+$/.test(sport)) return null
  return 'other'
}

/**
 * Ride type to store: runs always use their own flavour; for rides a detected non-road flavour wins over the
 * rider's chosen / default type, while plain road keeps the rider's choice (e.g. a track default).
 */
export function resolveRideType(sport, chosen) {
  const info = sportInfo(sport)
  if (!info) return chosen ?? null
  if (isNonRideType(info.activityType)) return info.rideType
  if (info.activityType === 'gym') return null
  return info.rideType || chosen || null
}

// ---- Presentation ----

/** What an activity row looks like in lists: { key, label, icon, tone }. Track sessions keep their own look. */
export function activitySport(a) {
  const type = a?.activity_type ?? a?.activityType
  if (type === 'gym') return { key: 'gym', ...pick(SPORTS.gym) }
  const rideType = a?.ride_type ?? a?.rideType
  if (type === 'swim') {
    const key = isSwimRideType(rideType) ? rideType : 'pool_swim'
    return { key, ...pick(SPORTS[key]) }
  }
  if (type === 'run') return { key: isRunRideType(rideType) ? rideType : 'run', ...pick(SPORTS[isRunRideType(rideType) ? rideType : 'run']) }
  if (type === 'ski') {
    const key = isSkiRideType(rideType) ? rideType : 'nordic_ski'
    return { key, ...pick(SPORTS[key]) }
  }
  if (type === 'skate') return { key: 'ice_skate', ...pick(SPORTS.ice_skate) }
  if (type === 'other') {
    const name = otherSportLabel(a?.source_sport ?? a?.sourceSport)
    return { key: 'other', ...pick(SPORTS.other), ...(name ? { label: name } : {}) }
  }
  if (a?.track_id || a?.trackId || a?.tracks?.name || rideType === 'track') return { key: 'track', label: 'Track', icon: 'velodrome', tone: 'amber' }
  const key = RIDE_SPORTS.includes(rideType) ? rideType : 'road'
  return { key, ...pick(SPORTS[key]) }
}

const pick = ({ label, icon, tone }) => ({ label, icon, tone })

// Wahoo only sends a numeric type: names for the ones that become Other.
const WAHOO_NAMES = {
  2: 'Fitness equipment', 6: 'Walk', 7: 'Speed walk', 8: 'Nordic walk', 9: 'Hike', 10: 'Mountaineering', 18: 'Fitness equipment',
  19: 'Treadmill', 20: 'Elliptical', 21: 'Exercise bike', 22: 'Rowing machine', 23: 'Climber', 27: 'Snowboard', 28: 'Ski',
  29: 'Alpine ski', 33: 'Inline skate', 34: 'Longboard', 35: 'Sailing', 36: 'Windsurf', 37: 'Canoe', 38: 'Kayak', 39: 'Rowing',
  40: 'Kiteboard', 41: 'Stand up paddle', 44: 'Stair climber', 45: 'Wheelchair', 46: 'Golf', 56: 'Treadmill walk',
  62: 'Multisport', 66: 'Yoga', 69: 'Mental strength',
}

/**
 * Readable name of an Other activity from the source's own type ("Walk", "InlineSkate", "STAND_UP_PADDLEBOARDING_V2",
 * FIT "rowing", Wahoo "66"): words split on case / underscores, provider suffixes dropped, sentence case. null when unusable.
 */
export function otherSportLabel(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return null
  if (/^\d+$/.test(s)) return WAHOO_NAMES[Number(s)] ?? null
  const words = s
    .replace(/_(V2|WS)$/i, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
  if (!words || ['other', 'unknown', 'generic', 'uncategorized'].includes(words)) return null
  return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 40)
}

export const isRunActivity = (a) => (a?.activity_type ?? a?.activityType) === 'run'
export const isSwimActivity = (a) => (a?.activity_type ?? a?.activityType) === 'swim'
export const isSkiActivity = (a) => (a?.activity_type ?? a?.activityType) === 'ski'
export const isSkateActivity = (a) => (a?.activity_type ?? a?.activityType) === 'skate'
export const isOtherActivity = (a) => (a?.activity_type ?? a?.activityType) === 'other'

/** A non-default sport worth a tag in lists: runs and non-road ride flavours (road rides, track and gym have their own). */
export const isSportFlavour = (a) => {
  const type = a?.activity_type ?? a?.activityType
  if (isNonRideType(type)) return true
  if (type === 'gym') return false
  const key = activitySport(a).key
  return key !== 'road' && key !== 'track'
}

export const SPORT_TAG_CLASS = Object.freeze({
  emerald: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  sky: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
  violet: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',
  amber: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  cyan: 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400',
  indigo: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400',
  teal: 'bg-teal-500/10 text-teal-600 dark:text-teal-400',
  slate: 'bg-slate-500/10 text-slate-600 dark:text-slate-300',
})
export const SPORT_TEXT_CLASS = Object.freeze({
  emerald: 'text-emerald-600 dark:text-emerald-400',
  sky: 'text-sky-600 dark:text-sky-400',
  violet: 'text-violet-600 dark:text-violet-400',
  amber: 'text-amber-600 dark:text-amber-400',
  cyan: 'text-cyan-600 dark:text-cyan-400',
  indigo: 'text-indigo-600 dark:text-indigo-400',
  teal: 'text-teal-600 dark:text-teal-400',
  slate: 'text-slate-600 dark:text-slate-300',
})
