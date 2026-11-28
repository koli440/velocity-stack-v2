'use client'

import { useEffect, useRef, useState } from 'react'
import Icon from './Icon'
import {
  webBluetoothAvailable, parseHeartRateMeasurement, summarizeMeasurement, measurementPhase, MEASURE_REASONS,
  SETTLE_S, MEASURE_S, NO_RR_AFTER_S,
} from '../lib/hrvMeasure'

// Optional live measurement with a Bluetooth chest strap (Web Bluetooth: Chrome on Android / desktop).
// Standard Heart Rate Service 0x180D / Heart Rate Measurement 0x2A37. Guided: 60 s settle, 120 s measurement.
// Calls onResult({ restingHr, rmssd, measuredAt }) when done; manual entry stays available at all times.
export default function MorningCheckLive({ onResult }) {
  const [supported, setSupported] = useState(null)
  const [state, setState] = useState('idle') // idle | connecting | running | done | error
  const [elapsed, setElapsed] = useState(0)
  const [hr, setHr] = useState(null)
  const [message, setMessage] = useState(null)
  const [noRr, setNoRr] = useState(false)
  const rec = useRef({ rr: [], hr: [], start: 0, device: null, ch: null, handler: null, timer: null, sawRr: false })

  useEffect(() => setSupported(webBluetoothAvailable()), [])
  useEffect(() => () => stop(), []) // eslint-disable-line react-hooks/exhaustive-deps

  const stop = () => {
    const r = rec.current
    if (r.timer) clearInterval(r.timer)
    r.timer = null
    try { r.handler && r.ch?.removeEventListener('characteristicvaluechanged', r.handler) } catch {}
    try { r.device?.gatt?.connected && r.device.gatt.disconnect() } catch {}
  }

  function onValue(e) {
    const r = rec.current
    const m = parseHeartRateMeasurement(e.target.value)
    if (m.hr) setHr(m.hr)
    const { phase } = measurementPhase((Date.now() - r.start) / 1000)
    if (m.rr.length) r.sawRr = true
    if (phase !== 'measure') return
    if (m.hr) r.hr.push(m.hr)
    r.rr.push(...m.rr)
  }

  const finish = () => {
    stop()
    const s = summarizeMeasurement({ rr: rec.current.rr, hr: rec.current.hr })
    setState('done')
    setMessage(s.ok ? `Done: ${s.beats} clean beats${s.dropped ? `, ${s.dropped} artifacts removed` : ''}.` : MEASURE_REASONS[s.reason])
    if (s.restingHr || s.rmssd) onResult({ restingHr: s.restingHr, rmssd: s.rmssd, measuredAt: new Date().toISOString() })
  }

  const start = async () => {
    setMessage(null)
    setNoRr(false)
    setHr(null)
    setState('connecting')
    try {
      const device = await navigator.bluetooth.requestDevice({ filters: [{ services: ['heart_rate'] }] })
      const server = await device.gatt.connect()
      const service = await server.getPrimaryService('heart_rate')
      const ch = await service.getCharacteristic('heart_rate_measurement')
      const r = rec.current
      Object.assign(r, { rr: [], hr: [], start: Date.now(), device, ch, sawRr: false, handler: onValue })
      ch.addEventListener('characteristicvaluechanged', onValue)
      await ch.startNotifications()
      device.addEventListener('gattserverdisconnected', () => {
        if (rec.current.timer) {
          stop()
          setState('error')
          setMessage('The strap disconnected. Try again or enter the values manually.')
        }
      })
      setElapsed(0)
      setState('running')
      r.timer = setInterval(() => {
        const t = (Date.now() - r.start) / 1000
        setElapsed(t)
        const p = measurementPhase(t)
        if (p.phase === 'measure' && p.inMeasureS > NO_RR_AFTER_S && !r.sawRr) setNoRr(true)
        if (p.phase === 'done') finish()
      }, 500)
    } catch (e) {
      stop()
      setState(e?.name === 'NotFoundError' ? 'idle' : 'error')
      if (e?.name !== 'NotFoundError') setMessage('Could not connect to the strap. Wet the electrodes, wake it up and try again, or enter the values manually.')
    }
  }

  const cancel = () => {
    stop()
    setState('idle')
    setMessage(null)
  }

  if (supported === null) return null
  if (!supported) {
    return (
      <p className="text-xs text-slate-500 dark:text-slate-400" data-testid="morning-ble-unsupported">
        <Icon name="heart" /> Live measurement needs Web Bluetooth (Chrome on Android or desktop). It is not available in this browser (e.g. Safari on iPhone):
        measure with an app such as HRV4Training or Elite HRV and enter the values below.
      </p>
    )
  }

  const p = measurementPhase(elapsed)
  const pct = Math.min(100, Math.round((elapsed / (SETTLE_S + MEASURE_S)) * 100))
  const btn = 'px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-200 dark:border-slate-700 hover:border-emerald-500 transition'
  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2" data-testid="morning-ble">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-bold text-slate-700 dark:text-slate-200"><Icon name="heart" /> Measure with a chest strap</span>
        {state === 'running' ? (
          <button type="button" className={btn} onClick={cancel}>Cancel</button>
        ) : (
          <button type="button" className={`${btn} min-h-[44px] sm:min-h-0`} onClick={start} disabled={state === 'connecting'}>
            {state === 'connecting' ? 'Connecting…' : state === 'done' || state === 'error' ? 'Measure again' : 'Connect and start'}
          </button>
        )}
      </div>
      {state === 'idle' && (
        <p className="text-[11px] text-slate-500 dark:text-slate-400">Lie on your back, strap on. 1 min settle + 2 min measurement; stay still and breathe normally.</p>
      )}
      {state === 'running' && (
        <div className="space-y-1" aria-live="polite">
          <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden" role="progressbar" aria-label="Measurement progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <div className="h-full bg-emerald-500 transition-all" style={{ width: `${pct}%` }} />
          </div>
          <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
            {p.phase === 'settle' ? `Settle… ${p.remainingS} s` : `Measuring… ${p.remainingS} s`}
            {hr ? <span className="font-normal text-slate-500 dark:text-slate-400"> · {hr} bpm</span> : null}
          </p>
          {noRr && <p className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">{MEASURE_REASONS.no_rr}</p>}
        </div>
      )}
      {message && <p className={`text-[11px] ${state === 'error' ? 'text-rose-500' : 'text-slate-600 dark:text-slate-300'}`}>{message}</p>}
    </div>
  )
}
