import { useCallback, useEffect, useRef, useState } from 'react'
import '../App.css'
import { AudioEngine } from '../lib/audio/engine'
import { DEFAULT_CONFIG, TOASTS_ENABLED, type GlassConfig } from '../lib/config'
import {
  loadGalleryImage,
  snapshotImage,
  galleryImageFromDataURL,
  isBuiltinImageId,
  padDefaultImage,
  type GalleryImage,
} from '../lib/gallery'
import {
  PAD_COUNT,
  PAD_LABELS,
  loadPresets,
  savePresets,
  loadActivePad,
  saveActivePad,
  type PresetSlots,
} from '../lib/presets'
import { VisualizerCanvas } from '../components/VisualizerCanvas'
import { PresetPads } from '../components/PresetPads'
import { ControlPanel, type AudioState } from '../components/ControlPanel'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet'
import { SlidersHorizontal } from 'lucide-react'

/** auto-cycle interval (s) persists; the mode itself always starts off */
const AUTO_SEC_KEY = 'sgv-autocycle-sec'
function loadAutoSec(): number {
  try {
    const n = parseInt(localStorage.getItem(AUTO_SEC_KEY) ?? '', 10)
    return n >= 1 && n <= 10 ? n : 3
  } catch {
    return 3
  }
}

/** beat mode: advance every N detected beats; the divider persists */
const BEAT_DIV_KEY = 'sgv-beat-divider'
const BEAT_DIVS = [2, 4, 8, 16, 32] as const
function loadBeatDiv(): number {
  try {
    const n = parseInt(localStorage.getItem(BEAT_DIV_KEY) ?? '', 10)
    return (BEAT_DIVS as readonly number[]).includes(n) ? n : 8
  } catch {
    return 8
  }
}

type AutoMode = 'off' | 'timed' | 'beat'

export default function Home() {
  const engineRef = useRef<AudioEngine | null>(null)
  if (!engineRef.current) engineRef.current = new AudioEngine()
  const engine = engineRef.current

  const [config, setConfig] = useState<GlassConfig>(DEFAULT_CONFIG)
  const [images, setImages] = useState<GalleryImage[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const [audio, setAudio] = useState<AudioState>({
    fileName: null,
    playing: false,
    currentTime: 0,
    duration: 0,
    volume: 0.9,
    demoActive: false,
    listenMode: null,
  })
  const [listenError, setListenError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const [panelOpen, setPanelOpen] = useState(false)
  const [desktopPanelOpen, setDesktopPanelOpen] = useState(true)
  // performance pads A–D: user-saved looks, persisted in this browser.
  // Exactly one pad is targeted at all times — pad 1 on a fresh install.
  const [presets, setPresets] = useState<PresetSlots>(loadPresets)
  const [activePad, setActivePad] = useState<number>(loadActivePad)
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null)
  // auto-cycle: advance through all four pads, either every N seconds
  // (timed) or every N detected beats (beat). Interval and divider persist;
  // the mode always starts off.
  const [autoMode, setAutoMode] = useState<AutoMode>('off')
  const [autoPaused, setAutoPaused] = useState(false)
  const [autoSec, setAutoSecState] = useState(loadAutoSec)
  const [beatDiv, setBeatDivState] = useState(loadBeatDiv)
  const nextSwitchRef = useRef(0)
  const autoSecRef = useRef(autoSec)
  autoSecRef.current = autoSec
  const beatDivRef = useRef(beatDiv)
  beatDivRef.current = beatDiv
  const autoModeRef = useRef(autoMode)
  autoModeRef.current = autoMode
  // beat mode baseline: engine.onsets value at the last advance/manual press
  const lastCountedRef = useRef(0)
  // toasts are feature-flagged (TOASTS_ENABLED): when off, feedback comes
  // from visible state — pad chips, targeting, the gallery slot
  const showToast = useCallback((text: string) => {
    if (TOASTS_ENABLED) setToast({ id: Date.now(), text })
  }, [])

  // loading a pad loads its FULL state — the reference image is an attribute
  // like any slider. A pad with no image of its own means the slot shows that
  // pad's built-in default image: the strip shows the + box, never a stale
  // inactive thumbnail.
  const ejectWorkingImage = useCallback((padIdx: number) => {
    setImages((prev) => {
      prev.forEach((x) => {
        if (!isBuiltinImageId(x.id) && !x.url.startsWith('data:')) URL.revokeObjectURL(x.url)
      })
      return [padDefaultImage(padIdx)]
    })
    setActiveIndex(0)
  }, [])

  // apply a pad's look (config + image). Empty pads and pads saved without an
  // image fall back to the default look on that pad's own built-in image.
  const applyPadLook = useCallback(
    (i: number, silent = false) => {
      const L = PAD_LABELS[i]
      const p = presets[i]
      if (!p) {
        setConfig({ ...DEFAULT_CONFIG })
        ejectWorkingImage(i)
        if (!silent) showToast(`${L} empty · default look loaded`)
        return
      }
      // merge over defaults so presets saved by older versions stay valid
      setConfig({ ...DEFAULT_CONFIG, ...p.config })
      if (!p.imageId) {
        ejectWorkingImage(i) // pad saved on a built-in: load this pad's default
        if (!silent) showToast(`Loaded ${L} · default image`)
        return
      }
      const idx = images.findIndex((im) => im.id === p.imageId)
      if (idx >= 0) {
        setActiveIndex(idx)
        if (!silent) showToast(`Loaded ${L} · ${images[idx].name}`)
        return
      }
      if (p.imageData) {
        // the pad owns a copy of its image: materialize it back into the
        // single-slot gallery under the same id (replacing any current image)
        const { imageId, imageData } = p
        const name = p.imageName ?? 'pad image'
        void galleryImageFromDataURL(imageId, name, imageData).then((gi) => {
          if (!gi) {
            if (!silent) showToast(`Loaded ${L} · stored image unreadable`)
            return
          }
          setImages((prev) => {
            const existing = prev.findIndex((x) => x.id === gi.id)
            if (existing >= 0) {
              setActiveIndex(existing)
              return prev
            }
            prev.forEach((x) => {
              if (!isBuiltinImageId(x.id) && !x.url.startsWith('data:')) URL.revokeObjectURL(x.url)
            })
            setActiveIndex(1)
            return [padDefaultImage(i), gi]
          })
          if (!silent) showToast(`Loaded ${L} · ${name}`)
        })
        return
      }
      // legacy pad saved before pads owned image copies
      ejectWorkingImage(i)
      if (!silent)
        showToast(`Loaded ${L} · ${p.imageName ?? 'saved image'} gone, showing default image`)
    },
    [presets, images, showToast, ejectWorkingImage],
  )

  // the targeted pad's built-in default on first mount; its look applies
  useEffect(() => {
    setImages([padDefaultImage(loadActivePad())])
    engine.audio.volume = 0.9
    applyPadLook(loadActivePad(), true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine])

  // Esc closes the desktop panel (dropdowns and sheets handle their own Esc first)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDesktopPanelOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // persist pads whenever they change
  useEffect(() => {
    if (!savePresets(presets)) showToast('Storage full — pads saved without their image copies')
  }, [presets, showToast])

  // persist the targeted pad
  useEffect(() => {
    saveActivePad(activePad)
  }, [activePad])

  // transport state polling
  useEffect(() => {
    const id = window.setInterval(() => {
      setAudio((a) => ({
        ...a,
        playing: engine.playing,
        currentTime: engine.audio.currentTime,
        duration: engine.audio.duration || 0,
        demoActive: engine.demoActive,
        listenMode: engine.listenMode,
      }))
    }, 250)
    return () => clearInterval(id)
  }, [engine])

  // header fade: the title/credit overlay gets out of the way while audio is
  // live. Mic/system capture hides it immediately and restores it the moment
  // capture is severed; file/demo playback hides it while playing and restores
  // it 3s after playback stops (transport state, not loudness). engine.playing
  // is also true while listening, so the playback leg excludes listenMode.
  const playbackLive = audio.playing && audio.listenMode === null
  const [playbackHold, setPlaybackHold] = useState(false)
  const holdTimer = useRef<number | undefined>(undefined)
  const wasLive = useRef(false)
  useEffect(() => {
    if (playbackLive) {
      wasLive.current = true
      window.clearTimeout(holdTimer.current)
      setPlaybackHold(true)
    } else if (wasLive.current) {
      wasLive.current = false
      holdTimer.current = window.setTimeout(() => setPlaybackHold(false), 3000)
    }
  }, [playbackLive])
  useEffect(() => () => window.clearTimeout(holdTimer.current), [])
  const headerHidden = audio.listenMode !== null || playbackHold

  const patchConfig = useCallback((patch: Partial<GlassConfig>) => {
    // editing while auto-cycling pauses the cycle — otherwise the next
    // switch would silently discard the unsaved edits
    if (autoModeRef.current !== 'off') setAutoPaused(true)
    setConfig((c) => ({ ...c, ...patch }))
  }, [])

  // ---- performance pads ---------------------------------------------------
  // Set is one click: the current SETTINGS are saved onto the targeted pad.
  // Images are a separate channel — each pad row owns its image binding
  // (upload / remove), and Set preserves whatever image the pad already has.
  const savePad = useCallback(
    (i: number) => {
      setPresets((prev) => {
        const next = [...prev]
        next[i] = {
          config,
          imageId: prev[i]?.imageId ?? null,
          imageName: prev[i]?.imageName,
          imageData: prev[i]?.imageData ?? null,
        }
        return next
      })
      setActivePad(i)
      // a deliberate save settles the edit session: resume auto-cycling
      if (autoModeRef.current !== 'off') setAutoPaused(false)
      showToast(`Saved ${PAD_LABELS[i]} · settings`)
    },
    [config, showToast],
  )

  // per-pad image binding: an upload on a pad row saves ONLY the image onto
  // that pad — never the live settings. When the pad is targeted the canvas
  // follows immediately; otherwise the image simply waits on the pad.
  const savePadImage = useCallback(
    (i: number, f: File) => {
      if (!f.type.startsWith('image/')) return
      void loadGalleryImage(f).then((gi) => {
        if (!gi) {
          showToast(`Couldn't read ${f.name} — try a PNG or JPEG`)
          return
        }
        const imageData = snapshotImage(gi)
        setPresets((prev) => {
          const next = [...prev]
          next[i] = {
            config: prev[i]?.config ?? { ...DEFAULT_CONFIG },
            imageId: gi.id,
            imageName: gi.name,
            imageData,
          }
          return next
        })
        if (i === activePad) {
          setImages((prev) => {
            prev.forEach((x) => {
              if (!isBuiltinImageId(x.id) && !x.url.startsWith('data:')) URL.revokeObjectURL(x.url)
            })
            return [padDefaultImage(i), gi]
          })
          setActiveIndex(1)
        } else if (!gi.url.startsWith('data:')) {
          URL.revokeObjectURL(gi.url) // not on screen — the pad's copy suffices
        }
        showToast(
          imageData
            ? `Image saved to ${PAD_LABELS[i]} · ${gi.name}`
            : `Image saved to ${PAD_LABELS[i]} · ${gi.name} (copy failed — gone on reload)`,
        )
      })
    },
    [activePad, showToast],
  )

  // the corner X on a pad thumbnail: removes just the image, settings stay.
  // The pad falls back to its built-in default image.
  const removePadImage = useCallback(
    (i: number) => {
      setPresets((prev) => {
        const p = prev[i]
        if (!p) return prev
        const next = [...prev]
        next[i] = { ...p, imageId: null, imageName: undefined, imageData: null }
        return next
      })
      if (i === activePad) ejectWorkingImage(i)
      showToast(`Image removed from ${PAD_LABELS[i]} · default image`)
    },
    [activePad, ejectWorkingImage, showToast],
  )

  const triggerPad = useCallback(
    (i: number) => {
      if (i === activePad) {
        // already targeted: its look is already on screen. Reloading it would
        // discard unsaved work — on an empty pad it would wipe the working
        // image off the canvas. Acknowledge and do nothing.
        showToast(`${PAD_LABELS[i]} already loaded`)
        return
      }
      setActivePad(i)
      applyPadLook(i)
      // a manual press during auto-cycle dwells the full interval from here —
      // timed: re-arm the clock; beat: restart the beat count
      nextSwitchRef.current = Date.now() + autoSecRef.current * 1000
      lastCountedRef.current = engine.onsets
    },
    [activePad, applyPadLook, showToast, engine],
  )

  // ---- auto-cycle ---------------------------------------------------------
  // Advances through all four pads in order, via the exact same code path as
  // a pad press. Empty pads are valid stops — each owns a distinct built-in
  // default image, so cycling a fresh install is already a light show.
  // Two drivers: a plain interval (timed) or the music itself (beat).
  const advanceRef = useRef<() => void>(() => {})
  advanceRef.current = () => triggerPad((activePad + 1) % PAD_COUNT)

  useEffect(() => {
    if (autoMode !== 'timed' || autoPaused) return
    nextSwitchRef.current = Date.now() + autoSec * 1000
    const id = window.setInterval(() => {
      if (Date.now() < nextSwitchRef.current) return
      nextSwitchRef.current = Date.now() + autoSec * 1000
      advanceRef.current()
    }, 250)
    return () => window.clearInterval(id)
  }, [autoMode, autoPaused, autoSec])

  // beat mode: poll the engine's onset counter (kick-region flux events,
  // refractory-limited inside the engine); every Nth onset advances a pad.
  // Silence produces no onsets, so the visual simply holds — no fallback.
  useEffect(() => {
    if (autoMode !== 'beat' || autoPaused) return
    lastCountedRef.current = engine.onsets
    const id = window.setInterval(() => {
      const n = engine.onsets
      if (n - lastCountedRef.current >= beatDivRef.current) {
        lastCountedRef.current = n
        advanceRef.current()
      }
    }, 50)
    return () => window.clearInterval(id)
  }, [autoMode, autoPaused, engine])

  const setAutoSec = useCallback((n: number) => {
    const v = Math.min(10, Math.max(1, Math.round(n)))
    setAutoSecState(v)
    try {
      localStorage.setItem(AUTO_SEC_KEY, String(v))
    } catch {
      // ignore
    }
  }, [])

  const setBeatDiv = useCallback((n: number) => {
    const v = (BEAT_DIVS as readonly number[]).includes(n) ? n : 8
    setBeatDivState(v)
    try {
      localStorage.setItem(BEAT_DIV_KEY, String(v))
    } catch {
      // ignore
    }
  }, [])

  // three mode buttons select the cycle directly (one is always active).
  // Switching modes starts the new mode fresh; re-pressing the ACTIVE mode
  // while paused (edit session) just resumes it.
  const selectAutoMode = useCallback(
    (m: AutoMode) => {
      if (m === autoMode) {
        if (autoPaused) setAutoPaused(false)
        return
      }
      setAutoMode(m)
      setAutoPaused(false)
    },
    [autoMode, autoPaused],
  )

  const clearPad = useCallback(
    (i: number) => {
      setPresets((prev) => {
        const next = [...prev]
        next[i] = null
        return next
      })
      if (i === activePad) {
        // the targeted pad is now empty: an empty pad IS the default look,
        // so the panel and visuals must show that, not the stale edits
        setConfig({ ...DEFAULT_CONFIG })
        ejectWorkingImage(i)
        showToast(`Cleared ${PAD_LABELS[i]} · default look loaded`)
      } else {
        showToast(`Cleared ${PAD_LABELS[i]}`)
      }
    },
    [activePad, ejectWorkingImage, showToast],
  )

  // desktop: keys 1–4 trigger pads (never while typing in a field)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable))
        return
      const n = parseInt(e.key, 10)
      if (n >= 1 && n <= presets.length) triggerPad(n - 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [presets.length, triggerPad])

  const loadAudioFile = useCallback(
    (f: File) => {
      engine.loadFile(f)
      setAudio((a) => ({ ...a, fileName: f.name }))
      void engine.play().catch(() => {})
    },
    [engine],
  )

  // Device audio capture (screen/tab share). Picker defaults to Entire
  // Screen with system audio — one grant per session covers every source:
  // Spotify app, YouTube tab, Apple Music, anything the OS plays.
  const startDeviceListen = useCallback(async () => {
    setListenError(null)
    engine.ensureRunning()
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 1 },
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          systemAudio: 'include',
        },
        displaySurface: 'monitor',
        surfaceSwitching: 'include',
        selfBrowserSurface: 'exclude',
      } as DisplayMediaStreamOptions)
      if (stream.getAudioTracks().length === 0) {
        stream.getTracks().forEach((t) => t.stop())
        setListenError(
          'No audio came through. Please try again — in the picker, choose "Entire Screen" and tick "Also share system audio" (or pick a browser tab and tick "Also share tab audio").',
        )
        return
      }
      // video is mandatory for the API but we only need the sound
      stream.getVideoTracks().forEach((t) => t.stop())
      engine.listen(stream, 'device')
    } catch (err) {
      // user dismissed the picker — not an error worth shouting about
      if ((err as DOMException)?.name === 'NotAllowedError') return
      setListenError('Screen/audio capture is not available in this browser. Try Chrome or Edge on desktop, or use the microphone instead.')
    }
  }, [engine])

  const startMicListen = useCallback(async () => {
    setListenError(null)
    engine.ensureRunning()
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      })
      engine.listen(stream, 'mic')
    } catch (err) {
      if ((err as DOMException)?.name === 'NotAllowedError') {
        setListenError('Microphone permission was denied. Allow mic access in your browser settings and try again.')
      } else {
        setListenError('No microphone is available on this device.')
      }
    }
  }, [engine])

  const stopListen = useCallback(() => {
    engine.stopListen()
    setListenError(null)
  }, [engine])

  // drag & drop: an image dropped anywhere binds to the TARGETED pad —
  // same channel as that pad's row upload (image only, settings untouched)
  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      dragDepth.current = 0
      setDragging(false)
      const files = Array.from(e.dataTransfer.files ?? [])
      const audioFile = files.find((f) => f.type.startsWith('audio/'))
      if (audioFile) loadAudioFile(audioFile)
      const imageFiles = files.filter((f) => f.type.startsWith('image/'))
      if (imageFiles.length > 1) showToast('One image at a time — using the first')
      if (imageFiles.length) savePadImage(activePad, imageFiles[0])
    },
    [loadAudioFile, savePadImage, activePad, showToast],
  )

  const panel = (onClose?: () => void) => (
    <ControlPanel
      onClose={onClose}
      config={config}
      onConfig={patchConfig}
      audio={audio}
      onAudioFile={loadAudioFile}
      onTogglePlay={() => {
        if (audio.playing && !audio.demoActive) engine.pause()
        else void engine.play().catch(() => {})
      }}
      onSeek={(t) => {
        engine.audio.currentTime = t
      }}
      onVolume={(v) => {
        engine.audio.volume = v
        setAudio((a) => ({ ...a, volume: v }))
      }}
      onToggleDemo={() => {
        engine.toggleDemo()
      }}
      presets={presets}
      activePad={activePad}
      onTriggerPad={triggerPad}
      onSetPad={savePad}
      onClearPad={clearPad}
      onPadImageFile={savePadImage}
      onRemovePadImage={removePadImage}
      autoMode={autoMode}
      autoPaused={autoPaused}
      autoSec={autoSec}
      beatDiv={beatDiv}
      onAutoMode={selectAutoMode}
      onAutoSec={setAutoSec}
      onBeatDiv={setBeatDiv}
      onListenDevice={startDeviceListen}
      onListenMic={startMicListen}
      onStopListen={stopListen}
      canDeviceCapture={typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia}
      listenError={listenError}
    />
  )

  return (
    <div
      className="relative h-[100dvh] w-full overflow-hidden bg-void"
      onDragOver={(e) => e.preventDefault()}
      onDragEnter={(e) => {
        e.preventDefault()
        dragDepth.current++
        setDragging(true)
      }}
      onDragLeave={() => {
        dragDepth.current--
        if (dragDepth.current <= 0) setDragging(false)
      }}
      onDrop={onDrop}
    >
      <VisualizerCanvas engine={engine} config={config} images={images} activeIndex={activeIndex} presets={presets} />

      {/* performance pads A–D */}
      <PresetPads pads={presets} activePad={activePad} onTrigger={triggerPad} />

      {/* event toast: every save/load/upload acknowledges itself. Always at
          the top — the sheet, the pads row and the desktop panel all live at
          the bottom or side, so the top is the only spot that can never be
          covered, in any orientation. */}
      {TOASTS_ENABLED && toast && (
        <p
          key={toast.id}
          className="animate-toast pointer-events-none fixed left-1/2 top-16 z-[110] -translate-x-1/2 whitespace-nowrap rounded-md border border-widget bg-panel px-3 py-1.5 font-mono text-[11px] text-ink shadow-lg shadow-black/50"
        >
          {toast.text}
        </p>
      )}

      {/* header — fades out over 2s while audio is live, fades back in over 1s */}
      <header
        aria-hidden={headerHidden}
        className={`pointer-events-none absolute left-0 right-0 top-0 z-10 flex items-start justify-between p-4 ${
          headerHidden
            ? 'opacity-0 [transition:opacity_2000ms_ease-out]'
            : 'opacity-100 [transition:opacity_1000ms_ease-out]'
        }`}
      >
        <div>
          <h1 className="font-mono text-sm tracking-[0.3em] text-ink">STAINED GLASS</h1>
          <p className="mt-0.5 font-mono text-[11px] text-dim">
            audio-reactive rose engine · drop audio + images
          </p>
        </div>
        <div className="text-right">
          <p className="font-mono text-[11px] text-dim">Made by Aldrich Fung &amp; Kimi ❤️</p>
          <a
            href="https://github.com/aldrichfung/stained-glass-visualizer"
            target="_blank"
            rel="noreferrer"
            tabIndex={headerHidden ? -1 : 0}
            className={`${headerHidden ? '' : 'pointer-events-auto'} font-mono text-[11px] text-accent underline-offset-4 hover:underline`}
          >
            github
          </a>
        </div>
      </header>

      {/* desktop panel — slides away when closed */}
      <aside
        aria-hidden={!desktopPanelOpen}
        inert={!desktopPanelOpen}
        className={`absolute bottom-0 right-0 top-0 z-20 hidden w-[300px] border-l border-widget/60 bg-panel/90 backdrop-blur transition-[transform,visibility] duration-200 ease-out md:block ${
          desktopPanelOpen ? 'visible translate-x-0' : 'invisible translate-x-full'
        }`}
      >
        {panel(() => setDesktopPanelOpen(false))}
      </aside>

      {/* desktop reopen button */}
      {!desktopPanelOpen && (
        <div className="absolute bottom-4 left-4 z-20 hidden md:block">
          <Button
            size="icon"
            aria-label="Open controls"
            onClick={() => setDesktopPanelOpen(true)}
            className="h-12 w-12 rounded-full bg-panel text-accent shadow-lg shadow-black/60 hover:bg-widget"
          >
            <SlidersHorizontal className="h-5 w-5" />
          </Button>
        </div>
      )}

      {/* mobile panel trigger */}
      <div className="absolute bottom-4 left-4 z-20 md:hidden">
        <Sheet open={panelOpen} onOpenChange={setPanelOpen}>
          <SheetTrigger asChild>
            <Button
              size="icon"
              aria-label="Open controls"
              className="h-12 w-12 rounded-full bg-panel text-accent shadow-lg shadow-black/60 hover:bg-widget"
            >
              <SlidersHorizontal className="h-5 w-5" />
            </Button>
          </SheetTrigger>
          <SheetContent
            side="bottom"
            className="h-[78dvh] border-widget bg-panel p-0 text-ink"
          >
            {panel()}
          </SheetContent>
        </Sheet>
      </div>

      {/* drag overlay */}
      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center border-2 border-dashed border-accent/70 bg-void/70">
          <p className="font-mono text-sm tracking-widest text-accent">DROP AUDIO OR IMAGES</p>
        </div>
      )}
    </div>
  )
}
