// src/lib/emptyFeed.js
// Pure decision logic for the "no activities yet" welcome card on the My sessions feed.
import { isConnected } from './connections.js'
import { backfillProgressText } from './syncPlan.js'

/** Result of the Strava OAuth round trip (?strava=<flag>) as [message, isError]. */
export const STRAVA_FLAGS = {
  connected: ['Strava connected. Importing your rides…', false],
  denied: ['Strava authorization was cancelled.', true],
  missing_scope: ['Please allow access to your activities on Strava and try again.', true],
  invalid_state: ['The Strava connection request expired. Please try again.', true],
  not_configured: ['Strava is not configured on this deployment.', true],
  capacity: [
    'Strava has no free spots for new riders on Velocity Stack right now. Connect Garmin, Wahoo or Intervals.icu instead, and bring your Strava history in with the export ZIP (Import Strava history).',
    true,
  ],
  error: ['Could not connect Strava. Please try again.', true],
}

export function stravaFlagMessage(flag) {
  const [text, isError] = STRAVA_FLAGS[flag] || STRAVA_FLAGS.error
  return { text, isError }
}

/** Result of the Wahoo OAuth round trip (?wahoo=<flag>) as [message, isError]. */
export const WAHOO_FLAGS = {
  connected: ['Wahoo connected. Importing your rides…', false],
  denied: ['Wahoo authorization was cancelled.', true],
  invalid_state: ['The Wahoo connection request expired. Please try again.', true],
  not_configured: ['Wahoo is not configured on this deployment.', true],
  error: ['Could not connect Wahoo. Please try again.', true],
}

export function wahooFlagMessage(flag) {
  const [text, isError] = WAHOO_FLAGS[flag] || WAHOO_FLAGS.error
  return { text, isError }
}

/** Result of the Garmin OAuth round trip (?garmin=<flag>) as [message, isError]. */
export const GARMIN_FLAGS = {
  connected: ['Garmin connected. New activities will be imported automatically.', false],
  denied: ['Garmin authorization was cancelled.', true],
  invalid_state: ['The Garmin connection request expired. Please try again.', true],
  not_configured: ['Garmin is not configured on this deployment.', true],
  error: ['Could not connect Garmin. Please try again.', true],
}

export function garminFlagMessage(flag) {
  const [text, isError] = GARMIN_FLAGS[flag] || GARMIN_FLAGS.error
  return { text, isError }
}

/** Result of the WHOOP OAuth round trip (?whoop=<flag>) as [message, isError]. */
export const WHOOP_FLAGS = {
  connected: ['WHOOP connected. Reading your last 60 days into the morning check…', false],
  denied: ['WHOOP authorization was cancelled.', true],
  invalid_state: ['The WHOOP connection request expired. Please try again.', true],
  not_configured: ['WHOOP is not configured on this deployment.', true],
  error: ['Could not connect WHOOP. Please try again.', true],
}

export function whoopFlagMessage(flag) {
  const [text, isError] = WHOOP_FLAGS[flag] || WHOOP_FLAGS.error
  return { text, isError }
}

/** Result of the OAuth round trip (?intervals=<flag>). */
export const INTERVALS_FLAGS = {
  connected: ['Intervals.icu connected. Importing your rides…', false],
  denied: ['Intervals.icu authorization was cancelled.', true],
  invalid_state: ['The Intervals.icu connection request expired. Please try again.', true],
  not_configured: ['Intervals.icu OAuth is not configured on this deployment.', true],
  error: ['Could not connect Intervals.icu. Please try again.', true],
}

export function intervalsFlagMessage(flag) {
  const [text, isError] = INTERVALS_FLAGS[flag] || INTERVALS_FLAGS.error
  return { text, isError }
}

const FLAG_MESSAGES = { garmin: garminFlagMessage, wahoo: wahooFlagMessage, intervals: intervalsFlagMessage, strava: stravaFlagMessage }

/** First OAuth result flag in the URL as { provider, text, isError }, or null. Garmin and Wahoo come first. */
export function connectFlagNotice(searchParams) {
  for (const provider of Object.keys(FLAG_MESSAGES)) {
    const flag = searchParams.get(provider)
    if (flag) return { provider, ...FLAG_MESSAGES[provider](flag) }
  }
  return null
}

/**
 * Which welcome-card state to show.
 * - 'hidden': feed has activities, or connections are not loaded yet (avoids flashing the connect buttons)
 * - 'connect': nothing connected
 * - 'importing': connected and history is still being pulled in
 * - 'connected': connected, nothing importing, still empty
 * @param {{ activityCount: number, connections: Array|null, activitiesLoaded?: boolean }} input
 */
export function emptyFeedState({ activityCount, connections, activitiesLoaded = true }) {
  if (!activitiesLoaded || activityCount > 0 || !Array.isArray(connections)) return 'hidden'
  const connected = connections.filter(isConnected)
  if (connected.length === 0) return 'connect'
  if (connected.some((c) => backfillProgressText(c) || (c.status !== 'error' && !c.last_synced_at))) return 'importing'
  return 'connected'
}

/** The first-run path shown on the welcome card: connect or import, then see rides and fitness. */
export const FIRST_RUN_STEPS = [
  { id: 'source', title: 'Connect or import', text: 'Link Garmin, Wahoo, Intervals.icu or Strava, or import .fit files.' },
  { id: 'rides', title: 'Your rides arrive', text: 'Newest first; this page updates by itself.' },
  { id: 'fitness', title: 'See your fitness', text: 'Your power profile and Fitness, Fatigue and Form build from your rides.' },
]

/** Guides for riders coming from another service (public landing pages). */
export const IMPORT_GUIDE_LINKS = [
  { href: '/import/strava', label: 'Coming from Strava? Use your data export' },
  { href: '/import/garmin', label: 'Garmin guide' },
  { href: '/import/fit', label: '.fit import guide' },
]
