// src/lib/activityType.js
//
// Activity type (issue #326): 'ride' (default, every existing activity), 'run' or 'gym' (strength / workout
// sessions). Pure helpers shared by the importers, the upload paths and the UI.

export const ACTIVITY_TYPES = Object.freeze(['ride', 'run', 'swim', 'ski', 'skate', 'gym', 'other'])
export const DEFAULT_ACTIVITY_TYPE = 'ride'
export const ACTIVITY_TYPE_LABELS = Object.freeze({ ride: 'Ride', run: 'Run', swim: 'Swim', ski: 'Nordic ski', skate: 'Ice skate', gym: 'Gym', other: 'Other' })

/** Unknown / missing values are rides (existing rows have no type in older payloads). */
export function normalizeActivityType(value) {
  return ACTIVITY_TYPES.includes(value) ? value : DEFAULT_ACTIVITY_TYPE
}

export const isGymActivity = (a) => normalizeActivityType(a?.activity_type ?? a?.activityType) === 'gym'

/**
 * Track (velodrome) session: a non-gym activity recorded at a velodrome. Purely visual: track sessions are
 * counted and analysed exactly like rides (activity_type stays 'ride'). Same rule as the calendar discipline.
 */
export const isRunActivity = (a) => normalizeActivityType(a?.activity_type ?? a?.activityType) === 'run'

export const isSwimActivity = (a) => normalizeActivityType(a?.activity_type ?? a?.activityType) === 'swim'

export const isSkiActivity = (a) => normalizeActivityType(a?.activity_type ?? a?.activityType) === 'ski'
export const isSkateActivity = (a) => normalizeActivityType(a?.activity_type ?? a?.activityType) === 'skate'
export const isOtherActivity = (a) => normalizeActivityType(a?.activity_type ?? a?.activityType) === 'other'
/** Run, swim, Nordic ski, ice skate or Other: own flavour in ride_type, never a track, gear or cycling power load. */
export const NON_RIDE_ACTIVITY_TYPES = Object.freeze(['run', 'swim', 'ski', 'skate', 'other'])
export const isNonRideActivity = (a) => NON_RIDE_ACTIVITY_TYPES.includes(normalizeActivityType(a?.activity_type ?? a?.activityType))

export const isTrackActivity = (a) => !isGymActivity(a) && !isNonRideActivity(a) && Boolean(a?.track_id ?? a?.trackId ?? a?.tracks?.name)

/** Strava `sport_type` / Intervals.icu `type` values that are gym sessions. */
export const GYM_SPORT_TYPES = Object.freeze(['WeightTraining', 'Workout', 'Crossfit', 'HighIntensityIntervalTraining'])
export const isGymSportType = (type) => GYM_SPORT_TYPES.includes(type)

