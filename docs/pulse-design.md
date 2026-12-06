# Pulse: design note (v0)

## Idea
A rhythm instrument where the groove is **grown, not programmed**. Up to eight percussive
"bodies" orbit a shared centre like an orrery. Each one strikes its sound as it passes
the top (12 o'clock). Each body has its own natural speed — a ratio of the tempo
(1 = beat, 2 = eighths, 3/2, 4/3, 3/4 …) plus a slightly wrong, wandering detune.

## The physics (entrainment, after Kuramoto / Adler)
Every body is pulled toward its slot on a shared tempo clock Φ:

    dφᵢ/dt = rᵢ·f₀·(1 + drift·δᵢ) + pull·0.25·rᵢ·f₀ · sin 2π(rᵢΦ + offsetᵢ − φᵢ)

- **Pull** (coupling) high → bodies phase-lock to the grid: a tight polyrhythm with a little
  natural micro-timing (the residual detune shows up as a few ms of push/drag, i.e. feel).
- **Pull** low → each body drifts at its own speed: Steve Reich-style phasing, patterns
  that never repeat.
- In between there is a threshold where locking appears and disappears: the
  most interesting place to play.
- **Drift** scales how wrong each body's natural speed is.

## Latency strategy (measured: ~70 ms touch→sound on Pixel 7)
- The clock and every hit live **inside the audio thread**: hits are sample-accurate and
  never wait on the main thread. Touches only *steer* the system, so the 70 ms is not felt
  as late notes.
- Visuals are drawn at the time the sound is actually **heard** (`getOutputTimestamp`),
  plus a user "Sync" offset, so flashes land with sounds.
- Haptic tick on grab and on scratching a body across the top: the immediate response.
- One AudioContext per page, created once (Android may drop a page off its fast audio path
  after contexts are recreated).

## Gestures
| Gesture | Effect |
|---|---|
| Drag along a ring | Grab that body and scrub it; crossing the top strikes it. Let go and the pull draws it back into the groove. |
| Tap a ring | Mute / unmute that body |
| Pinch (two fingers) | Pinch in = more pull (tighter), spread = looser |
| Bottom strips | Pull and Drift, absolute |
| Drag the centre up/down | Tempo |
| Tune sheet | Pattern, number of circles (1–8), tempo, key/scale, volume, space, sync offset |

## Sounds (all synthesised, no samples)
Kick (pitch-swept sine), clap (noise bursts), hat and shaker (filtered noise),
tom and bells (modal resonator banks with real membrane / bar mode ratios), woodblock.
Tonal voices follow the key and scale.

## Later
Mutual coupling between bodies (true Kuramoto swarm), editing each ring's ratio/voice,
haptic beat, tap tempo, link with Drift through a shared session clock.
