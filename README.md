# Solar System Explorer — 3D Orrery & Gravity Sandbox

Interactive 3D Solar System Explorer built with **Vite + Vanilla JS + Three.js**, engineered to stay locked at **60 FPS on low-end laptops with integrated graphics** (Intel UHD / Iris / AMD Vega).

## Features

- **Real 2K NASA-Based Planetary Maps** (`./assets/textures/`, sharper than 720p): Sun, Mercury, Venus, Earth (Blue Marble, Black Marble night lights, separate rotating clouds, normal & ocean specular roughness), Moon, Mars, Jupiter, Saturn (with real Cassini translucent ring alpha & analytical planet shadow), Uranus, Neptune, and Milky Way panorama.
- **SDO Solar Flare, Rays & Magnetic Prominence Loops** (`src/solarFx.js`): Animated multi-octave photosphere granulation, white-gold magnetic hotspots, deep burnt-orange limb darkening, seamless harmonic coronal rays, and 7 arching 3D `TubeGeometry` prominence loops.
- **Interstellar (Gargantua) Gravity Sandbox** (`src/blackHoleFx.js`): Pitch-black event horizon, razor-sharp Einstein photon ring, warped striated accretion disk with Keplerian shear & relativistic Doppler beaming, camera-oriented upper/lower lensed halo arches, **Solar Tidal Stream** pulling glowing plasma from the Sun into the black hole, click-and-drag 3D black hole placement/throw, BH mass slider, and **Supernova / Eject** shockwave trigger.
- **Orbital Mechanics & Bodies**: Shared `32x32` planet spheres (`16x16` moons), clickable major moons (**Luna, Io, Europa, Ganymede, Callisto, Titan**), `InstancedMesh` starfield, main asteroid belt, outer **Kuiper Belt**, **Comet Halley** with live solar-wind ion tail, shooting meteors, and zero-allocation pooled orbital trail ring buffers.
- **Camera Director, Photo Mode & Overlays** (`src/overlays.js`, `src/audio.js`): Spline flythrough tours (*Grand Tour*, *Inner Run*, *Gas Flyby*), Photo Mode (`H`) with filmic letterbox/vignette & PNG snapshot (`P`), toggleable Ecliptic Grid, AU Distance Rulers, 3× Orbital Inclination comparison, collapsible Info Card & Telemetry Drawer, and optional Web Audio ambient cosmic drone (off by default).

## Controls

| Action | Input |
| :--- | :--- |
| Orbit / Zoom / Pan | Left-drag / Scroll / Right-drag |
| Click-to-zoom body | Click Sun, any planet, moon, Comet, or Black Hole |
| Reset view / cancel tour | `R` or `Esc` (or `RESET` button) |
| Play / Pause | `Space` (or `SPEED` slider `0.0×–5.0×`) |
| Toggle orbit guides | `O` |
| Toggle Gravity Sandbox | `B` (or `BLACK HOLE` button) |
| Drag / Throw Black Hole | Drag Black Hole in Sandbox (or `Shift+Drag` anywhere) |
| Photo Mode / Save PNG | `H` / `P` |

## Quality Presets & iGPU Performance Notes

Switch between **Balanced iGPU** (default) and **Cinema** inside the top-right Telemetry Drawer:
- **Balanced iGPU**: caps pixel ratio at `Math.min(devicePixelRatio, 1.25)`, shows 4 bold hero solar prominence loops, lighter shader striation detail, and reduced `InstancedMesh` counts (`1,400` stars / `950` asteroid belt / `650` Kuiper belt).
- **Cinema**: caps pixel ratio at `Math.min(devicePixelRatio, 1.5)`, enables all 7 magnetic prominence loops, full shader/lensing detail, and full `InstancedMesh` counts (`2,000` stars / `1,200` asteroid belt / `900` Kuiper belt).
- Zero post-processing bloom chains, zero shadow maps, zero external 4K downloads, and pre-allocated scratch `Vector3`/ring-buffer arrays throughout the render loop.

## How to Launch

### Option 1 — Instant (No Node.js Required)
Double-click **`LAUNCH.bat`** in the project root (uses Python `http.server` + local `./vendor/three/` ES modules) and open **http://127.0.0.1:5173/**.

### Option 2 — Vite Dev / Production Build
```bash
npm install
npm run dev      # Dev server (strips local vendor importmap automatically)
npm run build    # Production bundle in ./dist (copies ./assets/textures/)
npm run preview  # Preview production build
```

## Backups

Run **`backup-repo.bat`** to save a clean timestamped snapshot outside Git tracking at `..\backups\solar-system-3d-YYYYMMDD-HHMM` (excludes `node_modules`, `dist`, `.git`, `backup`, and `backups`).

## Asset Attribution

Planetary maps in `./assets/textures/` are sourced from [Solar System Scope](https://www.solarsystemscope.com/textures/) (CC BY 4.0, NASA-based) and the [Three.js](https://github.com/mrdoob/three.js) examples repository (MIT).
