'use client'

import Icon from './Icon'

/** Toggle for the zone bands / threshold lines on the curve charts. */
export default function ZonesToggle({ on, onToggle, estimated = false }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      title={estimated ? 'Power zones estimated from FTP (no LT1/LT2 power for this date)' : 'Zones and thresholds valid on this ride’s date'}
      className={`px-2.5 py-1.5 rounded-xl text-[10px] font-bold border transition ${
        on
          ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950 border-transparent'
          : 'bg-transparent text-slate-400 border-slate-200 dark:border-slate-800'
      }`}
    >
      {on ? <><Icon name="check" /> Zones{estimated ? ' (est.)' : ''}</> : '+ Show zones'}
    </button>
  )
}
