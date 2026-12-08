# Soundfield tools

Browser touch instruments, Android-first. Plain ES modules, no build step.

```
packages/core-audio   AudioContext setup, worklet loading, reverb IR, wake lock, scales
packages/gesture      Pointer Events → per-finger features (position, velocity, contact size, pressure)
apps/session          Several instruments at once: one engine, one clock, one key, one transport for all eight instruments (open only the ones you use; their own windows follow it too)
apps/drift            Ambient instrument: scanned synthesis (mass-spring loop read as a wavetable), with 11 sounds
apps/coral            Chemical score: Gray-Scott reaction-diffusion read by a scan line as a tone bank
apps/choir            Kuramoto choir: 96 coupled voices that phase-lock into just intonation
apps/tines            Lo-fi electric piano: chord pads in the key, strings to strum, progressions on the bar, tape and dust
apps/world            Fractal World: a turning wireframe terrarium of fractal mountains; a central cloud rains falling-sand grains, each landing plays a crystal-drop arpeggio note
apps/reels            Loop mangler: varispeed tape rings, stutter, scratch, wear, feedback spiral
apps/undertow         Bass: step grooves on strings; plucked, bowed and analogue voices with drive and growl
packages/ui           Shared page shell and helpers for the newer instruments
apps/lab              Latency lab: device info, touch capabilities, tap-to-sound + loopback latency, DSP headroom
```

## Run locally

    python3 serve.py 8000      # serves with cross-origin isolation headers
    open http://localhost:8000/

The microphone tests in the lab need HTTPS on a phone (e.g. GitHub Pages, or `localhost` via `adb reverse tcp:8000 tcp:8000`).

## Standalone builds

`./stage.sh drift OUT` / `./stage.sh lab OUT` produce a single-entry folder for hosts that
can't navigate between pages (such as the claude.ai artifact viewer).
