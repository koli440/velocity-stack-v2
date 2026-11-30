// Browser side of the Zwift export: save .zwo files (one, or several in a zip) and remember the export mode.
import { normalizeZwiftMode, DEFAULT_ZWIFT_EXPORT_MODE } from './zwiftWorkout.js'

const MODE_KEY = 'vs:zwift-export-mode'

export const ZWIFT_MODE_LABELS = Object.freeze({
  pct_ftp: '% of FTP (uses the FTP set in Zwift)',
  watts: 'Watts from Velocity Stack thresholds',
})

export function readZwiftMode() {
  try {
    return normalizeZwiftMode(window.localStorage.getItem(MODE_KEY))
  } catch {
    return DEFAULT_ZWIFT_EXPORT_MODE
  }
}

export function saveZwiftMode(mode) {
  try {
    window.localStorage.setItem(MODE_KEY, normalizeZwiftMode(mode))
  } catch {
    // Private mode / blocked storage: the choice just is not remembered.
  }
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export const downloadZwo = (xml, name) => saveBlob(new Blob([xml], { type: 'application/xml' }), name)

export async function downloadZwiftZip(files, name) {
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  for (const f of files) zip.file(f.name, f.xml)
  saveBlob(await zip.generateAsync({ type: 'blob' }), name)
}

export const ZWIFT_IMPORT_HINT = 'In Zwift on a computer, put the file in Documents/Zwift/Workouts/<your Zwift ID>; it then shows under Custom Workouts. FulGaz can import the same file.'
