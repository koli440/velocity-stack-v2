'use client'

// Editor for the exercises and sets of a gym session (issue #335). The rider and the active coach save through
// the audited save_gym_session RPC. Weights are stored in kg; the display unit (kg / lb) is a per-device choice.

import { useEffect, useRef, useState } from 'react'
import { requestGymLoad } from '../lib/gymLoadClient'
import { fieldsFor, isJump, isUnilateral } from '../lib/exerciseCatalogue'
import ExercisePickerModal from './ExercisePickerModal'
import {
  blankSet, buildSavePayload, copySet, estimate1RM, fetchExerciseNameHistory, fetchLastSessionSets, kgToUnit,
  setLoadKg, bodyweightShare, fetchActivityBodyKg, defaultBodyweightPct, BODYWEIGHT_PCT_MIN, BODYWEIGHT_PCT_MAX,
  LOAD_MODE_LABELS, LOAD_MODES, saveGymSession, SET_KIND_LABELS, SET_KINDS, SIDES, suggestExerciseNames, toEditable,
  unitToKg, VELOCITY_FIELDS, parseDecimal, MAX_EXERCISES,
} from '../lib/gymDetail'

const UNIT_KEY = 'vs.gymWeightUnit'

export function useWeightUnit() {
  const [unit, setUnitState] = useState('kg')
  useEffect(() => {
    try {
      if (localStorage.getItem(UNIT_KEY) === 'lb') setUnitState('lb')
    } catch {}
  }, [])
  const setUnit = (u) => {
    setUnitState(u)
    try {
      localStorage.setItem(UNIT_KEY, u)
    } catch {}
  }
  return [unit, setUnit]
}

const input = 'w-full min-w-[3.5rem] bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1.5 text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-violet-500'
const small = 'min-h-[44px] lg:min-h-0 px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40'

/** Uncontrolled decimal input: keeps the raw text while typing ("0." / "0,19"), commits a parsed number. */
function DecimalInput({ onValue, min, max, className, ...rest }) {
  const [err, setErr] = useState(null)
  return (
    <>
      <input
        {...rest}
        className={`${className}${err ? ' !border-red-500' : ''}`}
        inputMode="decimal"
        aria-invalid={err ? true : undefined}
        title={err || undefined}
        onChange={(e) => {
          const r = parseDecimal(e.target.value, { min, max })
          setErr(r.error)
          onValue(r.value)
        }}
      />
      {err && <span role="alert" className="block text-[10px] text-red-500">{err}</span>}
    </>
  )
}

export default function GymSessionEditor({ client, activityId, ownerId, detail, unit, onUnit, onCancel, onSaved, canSuggest = true }) {
  // Body weight for the e1RM column of bodyweight sets (loaded with the detail when the session already had some).
  const [bodyKg, setBodyKg] = useState(detail?.bodyKg ?? null)
  useEffect(() => {
    let cancelled = false
    if (!detail?.bodyKg && activityId) fetchActivityBodyKg(client, activityId).then((kg) => !cancelled && setBodyKg(kg)).catch(() => {})
    return () => {
      cancelled = true
    }
  }, [client, activityId, detail?.bodyKg])
  const [rows, setRows] = useState(() => {
    const r = toEditable(detail)
    return r.length ? r : [{ name: '', category: null, subtype: null, notes: null, catalogue_id: null, catalogue: null, sets: [blankSet()] }]
  })
  const undoStack = useRef([])
  const [rev, setRev] = useState(0)
  const [more, setMore] = useState(false)
  const [velocity, setVelocity] = useState(() => rows.some((ex) => ex.sets.some((s) => VELOCITY_FIELDS.some((f) => s.metrics?.[f.key] != null))))
  const [history, setHistory] = useState([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [picker, setPicker] = useState(null) // null | { mode: 'add' } | { mode: 'change', index }

  useEffect(() => {
    let cancelled = false
    if (ownerId) fetchExerciseNameHistory(client, ownerId).then((h) => !cancelled && setHistory(h))
    return () => {
      cancelled = true
    }
  }, [client, ownerId])

  // Every structural change goes through here so it can be undone.
  const change = (fn) => {
    undoStack.current.push(JSON.stringify(rows))
    if (undoStack.current.length > 50) undoStack.current.shift()
    setRows((prev) => fn(structuredClone(prev)))
    setError('')
  }
  const undo = () => {
    const last = undoStack.current.pop()
    if (last) {
      setRows(JSON.parse(last))
      setRev((n) => n + 1)
    }
  }

  const setField = (i, j, key, value) => change((r) => { r[i].sets[j][key] = value; return r })
  const setWeight = (i, j, text) =>
    setField(i, j, 'weight_kg', unitToKg(parseDecimal(text, { min: 0 }).value, unit))
  const setMetric = (i, j, key, value) => change((r) => {
    const m = r[i].sets[j].metrics || {}
    if (value == null) delete m[key]
    else m[key] = value
    r[i].sets[j].metrics = m
    return r
  })
  const addSet = (i) => change((r) => {
    const prev = r[i].sets[r[i].sets.length - 1]
    r[i].sets.push(prev ? copySet(prev) : blankSet())
    return r
  })
  const removeSet = (i, j) => change((r) => { r[i].sets.splice(j, 1); return r })
  const fromCatalogue = (c) => ({ name: c.name, category: c.category ?? null, subtype: null, notes: null, catalogue_id: c.id, catalogue: c, sets: [blankSet()] })
  const addPicked = (list) => {
    change((r) => {
      for (const c of list.slice(0, MAX_EXERCISES - r.length)) r.push(fromCatalogue(c))
      return r
    })
    setPicker(null)
  }
  const changePicked = (i, c) => {
    change((r) => { Object.assign(r[i], { name: c.name, category: c.category ?? r[i].category, catalogue_id: c.id, catalogue: c }); return r })
    setPicker(null)
  }
  const addFreeText = () => change((r) => { r.push({ name: '', category: null, subtype: null, notes: null, catalogue_id: null, catalogue: null, sets: [blankSet()] }); return r })
  const removeExercise = (i) => change((r) => { r.splice(i, 1); return r })
  const move = (i, d) => change((r) => {
    const k = i + d
    if (k < 0 || k >= r.length) return r
    ;[r[i], r[k]] = [r[k], r[i]]
    return r
  })
  const repeatLast = async (i) => {
    const sets = await fetchLastSessionSets(client, ownerId, rows[i].name, activityId)
    if (!sets.length) {
      setError(`No earlier session with "${rows[i].name.trim() || 'this exercise'}" found`)
      return
    }
    change((r) => { r[i].sets = sets; return r })
    setRev((n) => n + 1)
  }

  const save = async () => {
    const check = buildSavePayload(rows)
    if (check.error) return setError(check.error)
    setSaving(true)
    const { error: err } = await saveGymSession(client, activityId, rows)
    setSaving(false)
    if (err) return setError(err.message)
    await requestGymLoad(activityId)
    onSaved?.()
  }

  const names = (q) => suggestExerciseNames(history, q)
  const colsOf = (ex) => {
    const f = ex.catalogue_id || ex.catalogue ? fieldsFor(ex) : ['reps', 'weight']
    return { weight: f.includes('weight'), height: f.includes('height'), duration: f.includes('duration'), jump: isJump(ex) }
  }

  return (
    <section className="bg-white dark:bg-surface-darkCard p-4 sm:p-6 rounded-3xl border border-violet-300 dark:border-violet-500/40 shadow-xs space-y-4" data-testid="gym-editor">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 dark:text-white">Edit exercises &amp; sets</h3>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={small} onClick={() => onUnit(unit === 'kg' ? 'lb' : 'kg')} data-testid="gym-unit">Unit: {unit}</button>
          <button type="button" className={small} onClick={() => setMore((v) => !v)} aria-pressed={more}>{more ? 'Fewer fields' : 'More fields'}</button>
          <button type="button" className={small} onClick={() => setVelocity((v) => !v)} aria-pressed={velocity}>Velocity fields</button>
          <button type="button" className={small} onClick={undo} disabled={!undoStack.current.length} data-testid="gym-undo">Undo</button>
        </div>
      </div>

      <datalist id="gym-exercise-names">
        {names('').map((n) => <option key={n} value={n} />)}
      </datalist>

      {rows.map((ex, i) => (
        <div key={i} className="rounded-2xl border border-slate-200 dark:border-slate-800 p-3 space-y-2" data-testid="gym-edit-exercise">
          <div className="flex flex-wrap items-center gap-2">
            {ex.catalogue_id ? (
              <div className="flex-1 min-w-[10rem] text-sm font-black text-slate-900 dark:text-white" data-testid="gym-exercise-name">
                {ex.name}
                {ex.catalogue?.owner_id && <span className="ml-2 text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-orange-500/15 text-orange-500">Private</span>}
              </div>
            ) : (
              <input
                className={`${input} flex-1 min-w-[10rem] text-sm font-black`}
                list="gym-exercise-names"
                value={ex.name}
                maxLength={120}
                placeholder="Exercise name (free text)"
                aria-label={`Exercise ${i + 1} name`}
                onChange={(e) => change((r) => { r[i].name = e.target.value; return r })}
              />
            )}
            <button type="button" className={small} onClick={() => setPicker({ mode: 'change', index: i })}>{ex.catalogue_id ? 'Change' : 'Pick from list'}</button>
            <button type="button" className={small} onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move exercise up">↑</button>
            <button type="button" className={small} onClick={() => move(i, 1)} disabled={i === rows.length - 1} aria-label="Move exercise down">↓</button>
            <button type="button" className={small} onClick={() => repeatLast(i)} disabled={!ex.name.trim()}>Repeat last session</button>
            <button type="button" className={`${small} text-red-600`} onClick={() => removeExercise(i)}>Remove</button>
          </div>
          {!ex.catalogue_id && ex.name.trim() && (
            <p className="text-xs text-slate-600 dark:text-slate-300">Not matched to the exercise list yet. Names that match a known exercise or its other names are linked when you save; otherwise pick one from the list for better load estimates.</p>
          )}
          {isUnilateral(ex) && <p className="text-xs text-slate-600 dark:text-slate-300">One side at a time: record the total reps for both sides.</p>}
          {more && (
            <input className={input} value={ex.notes || ''} maxLength={1000} placeholder="Exercise notes" aria-label="Exercise notes"
              onChange={(e) => change((r) => { r[i].notes = e.target.value; return r })} />
          )}
          {ex.sets.some((s) => s.load_mode === 'bodyweight' || s.load_mode === 'assisted') && (
            <label className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300" data-testid="gym-bw-share">
              Body weight moved (%)
              <span className="w-20">
                <DecimalInput className={input} defaultValue={ex.bodyweight_pct ?? ''} key={`bw-${i}-${rev}`} aria-label="Share of body weight (%)"
                  placeholder={String(defaultBodyweightPct(ex.catalogue?.name, ex.name) ?? 100)} min={BODYWEIGHT_PCT_MIN} max={BODYWEIGHT_PCT_MAX}
                  onValue={(v) => change((r) => { r[i].bodyweight_pct = v; return r })} />
              </span>
              <span className="text-[11px] text-slate-500">Bodyweight sets count this share of your weight plus added weight (assisted: minus); e.g. push-up ~65.</span>
            </label>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  <th className="px-1 py-1">#</th><th className="px-1">Type</th>{colsOf(ex).duration && !more && <th className="px-1">Time (s)</th>}<th className="px-1">Reps</th>{colsOf(ex).height && <th className="px-1">Height (cm)</th>}{colsOf(ex).weight && <th className="px-1">{colsOf(ex).jump ? `Added (${unit})` : `Weight (${unit})`}</th>}
                  <th className="px-1">RPE</th><th className="px-1">Rest (s)</th>
                  {more && <><th className="px-1">RIR</th><th className="px-1">Tempo</th><th className="px-1">Side</th><th className="px-1">Load</th><th className="px-1">Time (s)</th><th className="px-1">Notes</th></>}
                  {velocity && VELOCITY_FIELDS.map((f) => <th key={f.key} className="px-1">{f.label}</th>)}
                  <th className="px-1">e1RM</th><th />
                </tr>
              </thead>
              <tbody>
                {ex.sets.map((s, j) => (
                  <tr key={j} className="align-top" data-testid="gym-edit-set">
                    <td className="px-1 py-1 font-bold text-slate-500">{j + 1}</td>
                    <td className="px-1 py-1">
                      <select className={input} value={s.kind} aria-label="Set type" onChange={(e) => setField(i, j, 'kind', e.target.value)}>
                        {SET_KINDS.map((k) => <option key={k} value={k}>{SET_KIND_LABELS[k]}</option>)}
                      </select>
                    </td>
                    {colsOf(ex).duration && !more && <td className="px-1 py-1"><input className={input} inputMode="numeric" value={s.duration_s ?? ''} aria-label="Duration seconds" onChange={(e) => setField(i, j, 'duration_s', e.target.value === '' ? null : Number(e.target.value))} /></td>}
                    <td className="px-1 py-1"><input className={input} inputMode="numeric" value={s.reps ?? ''} aria-label="Reps" onChange={(e) => setField(i, j, 'reps', e.target.value === '' ? null : Number(e.target.value))} /></td>
                    {colsOf(ex).height && <td className="px-1 py-1"><DecimalInput className={input} defaultValue={s.metrics?.height_cm ?? ''} key={`h-${j}-${ex.sets.length}-${rev}`} aria-label="Jump height (cm)" placeholder="cm" min={1} max={400} onValue={(v) => setMetric(i, j, 'height_cm', v)} /></td>}
                    {colsOf(ex).weight && <td className="px-1 py-1"><DecimalInput className={input} defaultValue={kgToUnit(s.weight_kg, unit) ?? ''} key={`${unit}-${j}-${ex.sets.length}-${rev}`} aria-label={colsOf(ex).jump ? 'Added weight' : 'Weight'} min={0} onValue={(v) => setWeight(i, j, v == null ? '' : String(v))} /></td>}
                    <td className="px-1 py-1"><DecimalInput className={input} defaultValue={s.rpe ?? ''} key={`rpe-${j}-${ex.sets.length}-${rev}`} aria-label="RPE" placeholder="1-10" min={1} max={10} onValue={(v) => setField(i, j, 'rpe', v)} /></td>
                    <td className="px-1 py-1"><input className={input} inputMode="numeric" value={s.rest_s ?? ''} aria-label="Rest seconds" onChange={(e) => setField(i, j, 'rest_s', e.target.value === '' ? null : Number(e.target.value))} /></td>
                    {more && (
                      <>
                        <td className="px-1 py-1"><DecimalInput className={input} defaultValue={s.rir ?? ''} key={`rir-${j}-${ex.sets.length}-${rev}`} aria-label="RIR" min={0} max={10} onValue={(v) => setField(i, j, 'rir', v)} /></td>
                        <td className="px-1 py-1"><input className={input} value={s.tempo || ''} aria-label="Tempo" placeholder="3-1-1-0" onChange={(e) => setField(i, j, 'tempo', e.target.value)} /></td>
                        <td className="px-1 py-1">
                          <select className={input} value={s.side || ''} aria-label="Side" onChange={(e) => setField(i, j, 'side', e.target.value || null)}>
                            <option value="">Both</option>
                            {SIDES.map((x) => <option key={x} value={x}>{x === 'left' ? 'Left' : 'Right'}</option>)}
                          </select>
                        </td>
                        <td className="px-1 py-1">
                          <select className={input} value={s.load_mode} aria-label="Load type" onChange={(e) => setField(i, j, 'load_mode', e.target.value)}>
                            {LOAD_MODES.map((m) => <option key={m} value={m}>{LOAD_MODE_LABELS[m]}</option>)}
                          </select>
                        </td>
                        <td className="px-1 py-1"><input className={input} inputMode="numeric" value={s.duration_s ?? ''} aria-label="Duration seconds" onChange={(e) => setField(i, j, 'duration_s', e.target.value === '' ? null : Number(e.target.value))} /></td>
                        <td className="px-1 py-1"><input className={input} value={s.notes || ''} maxLength={500} aria-label="Set notes" onChange={(e) => setField(i, j, 'notes', e.target.value)} /></td>
                      </>
                    )}
                    {velocity && VELOCITY_FIELDS.map((f) => (
                      <td key={f.key} className="px-1 py-1"><DecimalInput className={input} defaultValue={s.metrics?.[f.key] ?? ''} key={`${f.key}-${j}-${ex.sets.length}-${rev}`} aria-label={f.label} min={f.min} max={f.max} onValue={(v) => setMetric(i, j, f.key, v)} /></td>
                    ))}
                    <td className="px-1 py-1 text-slate-400 whitespace-nowrap" title="Estimated 1RM (Epley)">
                      {(() => {
                        if (s.kind === 'warmup' || (s.load_mode !== 'weighted' && !bodyKg)) return '–'
                        const e = estimate1RM(setLoadKg(s, { bodyKg, share: bodyweightShare(ex) }), s.reps)
                        return e != null ? `≈${kgToUnit(e, unit)}` : '–'
                      })()}
                    </td>
                    <td className="px-1 py-1"><button type="button" className={small} onClick={() => removeSet(i, j)} aria-label={`Remove set ${j + 1}`}>✕</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button type="button" className={small} onClick={() => addSet(i)} data-testid="gym-add-set">+ Set (copies previous)</button>
        </div>
      ))}

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={small} onClick={() => setPicker({ mode: 'add' })} disabled={rows.length >= MAX_EXERCISES} data-testid="gym-add-exercise">+ Exercise</button>
        <button type="button" className={small} onClick={addFreeText} disabled={rows.length >= MAX_EXERCISES}>+ Free-text exercise</button>
        <div className="flex-1" />
        {error && <span className="text-[11px] font-bold text-red-600" role="alert" data-testid="gym-edit-error">{error}</span>}
        <button type="button" className={small} onClick={onCancel} disabled={saving}>Cancel</button>
        <button type="button" onClick={save} disabled={saving} data-testid="gym-save"
          className="min-h-[44px] lg:min-h-0 px-4 py-1.5 rounded-lg bg-violet-600 text-white text-xs font-black uppercase disabled:opacity-50">
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
      {picker && (
        <ExercisePickerModal
          client={client}
          ownerId={ownerId}
          canSuggest={canSuggest}
          single={picker.mode === 'change'}
          onClose={() => setPicker(null)}
          onConfirm={(list) => (picker.mode === 'change' ? changePicked(picker.index, list[0]) : addPicked(list))}
        />
      )}
      <p className="text-xs text-slate-600 dark:text-slate-300">Weights are stored in kg; jump heights in cm. RPE 1-10 in steps of 0.5; RIR is optional. Estimated 1RM (Epley) is an estimate and ignores warm-ups; for bodyweight sets it uses your body weight plus the added weight.</p>
    </section>
  )
}
