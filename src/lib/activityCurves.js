// src/lib/activityCurves.js
//
// One way to write an activity's durational curves into activity_curves (one row per metric), shared by every
// ingestion path: provider sync (importActivity), Strava repair, ZIP import, FIT upload and the save API.
// Empty / null curves are skipped: a row without points adds nothing to any chart or baseline.

/** activity_curves rows for one activity; empty metrics are left out. */
export function curveRowsFor(activityId, curves) {
  return Object.entries(curves || {})
    .filter(([, data]) => data && Object.keys(data).length > 0)
    .map(([curveType, data]) => ({ activity_id: activityId, curve_type: curveType, data }))
}

/** Inserts the rows; returns the insert error, if any (null when there was nothing to write). */
export async function insertCurves(supabase, activityId, curves) {
  const rows = curveRowsFor(activityId, curves)
  if (rows.length === 0) return null
  const { error } = await supabase.from('activity_curves').insert(rows)
  return error || null
}
