/**
 * Zero-dependency Web Audio API cosmic ambient drone (OFF by default).
 *
 * Lazily creates its AudioContext on first user toggle so autoplay policies
 * are always respected. Modulates a warm detuned harmonic pad with a breathing
 * low-pass filter that subtly reacts to simulation speed and proximity to the
 * Sun or Rogue Black Hole.
 */

export function createAmbientAudio() {
  let ctx = null;
  let masterGain = null;
  let filter = null;
  let lfo = null;
  let oscs = [];
  let enabled = false;

  function buildGraph() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;

    ctx = new AudioCtx();
    masterGain = ctx.createGain();
    masterGain.gain.value = 0.0;

    filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 260;
    filter.Q.value = 1.4;

    // Warm deep-space fifth + sub-octave harmonic chord
    const freqs = [55.0, 82.41, 110.2, 164.81];
    const types = ['sine', 'triangle', 'sine', 'sine'];
    const gains = [0.24, 0.1, 0.09, 0.04];

    oscs = freqs.map((freq, idx) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = types[idx];
      osc.frequency.value = freq;
      osc.detune.value = (idx - 1.5) * 4.5;
      g.gain.value = gains[idx];
      osc.connect(g);
      g.connect(filter);
      osc.start();
      return { osc, gain: g, baseFreq: freq };
    });

    // Slow breathing filter modulation
    lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.type = 'sine';
    lfo.frequency.value = 0.09;
    lfoGain.gain.value = 95;
    lfo.connect(lfoGain);
    lfoGain.connect(filter.frequency);
    lfo.start();

    filter.connect(masterGain);
    masterGain.connect(ctx.destination);
    return true;
  }

  return {
    isEnabled() {
      return enabled;
    },
    setEnabled(next) {
      if (next && !ctx) {
        if (!buildGraph()) return false;
      }
      if (!ctx || !masterGain) return false;

      enabled = Boolean(next);
      if (enabled && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      const now = ctx.currentTime;
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setTargetAtTime(enabled ? 0.24 : 0.0, now, enabled ? 0.55 : 0.35);
      return enabled;
    },
    toggle() {
      return this.setEnabled(!enabled);
    },
    /**
     * Smoothly reacts to simulation speed, sandbox chaos, and camera distance.
     */
    update({ timeScale = 1, sandboxActive = false, dangerProximity = 0 } = {}) {
      if (!enabled || !ctx || !filter || !masterGain) return;
      const now = ctx.currentTime;
      const clampedProx = Math.max(0, Math.min(1, dangerProximity));
      const targetCutoff = 220 + timeScale * 38 + (sandboxActive ? 140 : 0) + clampedProx * 380;
      filter.frequency.setTargetAtTime(targetCutoff, now, 0.25);

      const pitchBend = sandboxActive ? 1.0 - clampedProx * 0.14 : 1.0 + Math.min(timeScale, 5) * 0.012;
      for (const item of oscs) {
        item.osc.frequency.setTargetAtTime(item.baseFreq * pitchBend, now, 0.35);
      }
    },
    dispose() {
      enabled = false;
      if (!ctx) return;
      for (const item of oscs) {
        try {
          item.osc.stop();
        } catch {
          // ignore already-stopped oscillators
        }
      }
      try {
        lfo?.stop();
      } catch {
        // ignore
      }
      ctx.close().catch(() => {});
      ctx = null;
      masterGain = null;
      filter = null;
      lfo = null;
      oscs = [];
    },
  };
}
