/**
 * High-detail deterministic procedural CanvasTexture generators.
 *
 * - Zero external image downloads; every texture is synthesized locally.
 * - Deterministic PRNG seeded per body ID guarantees identical visuals.
 * - Horizontally periodic 2D FBM noise eliminates longitude UV seams.
 * - Produces albedo maps, bump maps (rocky craters & continents), roughness
 *   maps (glossy oceans vs. matte land), Earth cloud + city-night-light maps,
 *   Io/Europa moon maps, solar glow & anamorphic flare sprites, and radial
 *   ring alpha textures.
 */

import * as THREE from 'three';

const textureCache = new Map();
const imageLoader = new THREE.TextureLoader();

/**
 * Configures any texture for maximum zoom sharpness on integrated/discrete GPUs:
 * trilinear mipmapping + maximum hardware anisotropic filtering.
 */
function configureSharpTexture(tex, { srgb = true, repeatX = false, anisotropy = 8 } = {}) {
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = repeatX ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Loads an external/local real 2K image texture cleanly and invokes `onLoad`.
 * Returns the texture handle immediately so callers can attach/dispose cleanly.
 */
export function loadRealTexture(url, options = {}, onLoad) {
  const key = `url:${url}`;
  if (textureCache.has(key)) {
    const cached = textureCache.get(key);
    if (onLoad) onLoad(cached);
    return cached;
  }

  const tex = imageLoader.load(
    url,
    (loaded) => {
      if (url.includes('earth_satellite_4k') && loaded.image) {
        try {
          const img = loaded.image;
          const cw = img.width;
          const ch = img.height;
          const canvas = makeCanvas(cw, ch);
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0);
          // Fill empty polar Mercator strips cleanly (Arctic dark ocean top, Antarctic snow bottom)
          const topPad = Math.round(ch * 0.036);
          const botPad = Math.round(ch * 0.036);
          ctx.drawImage(canvas, 0, topPad + 2, cw, 2, 0, 0, cw, topPad + 2);
          ctx.fillStyle = 'rgba(10, 44, 68, 0.35)';
          ctx.fillRect(0, 0, cw, topPad);
          ctx.drawImage(canvas, 0, ch - botPad - 4, cw, 2, 0, ch - botPad - 2, cw, botPad + 2);
          const cleanTex = new THREE.CanvasTexture(canvas);
          configureSharpTexture(cleanTex, options);
          loaded.dispose();
          textureCache.set(key, cleanTex);
          if (onLoad) onLoad(cleanTex);
          return;
        } catch {
          // Fall through cleanly to raw texture if canvas read fails
        }
      }
      configureSharpTexture(loaded, options);
      if (onLoad) onLoad(loaded);
    },
    undefined,
    (err) => {
      console.warn(`[textures] Failed to load ${url}, keeping procedural fallback.`, err);
    },
  );
  configureSharpTexture(tex, options);
  textureCache.set(key, tex);
  return tex;
}

/**
 * Converts a specular mask (white=ocean, black=land) into a physical
 * MeshStandardMaterial roughnessMap (dark=glossy ocean, bright=matte land).
 */
export function loadRoughnessFromSpecular(url, anisotropy, onLoad) {
  const key = `spec-rough:${url}`;
  if (textureCache.has(key)) {
    const cached = textureCache.get(key);
    if (onLoad) onLoad(cached);
    return cached;
  }

  imageLoader.load(
    url,
    (loaded) => {
      const img = loaded.image;
      const canvas = makeCanvas(img.width, img.height);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const d = imgData.data;
      for (let i = 0; i < d.length; i += 4) {
        // Matte orbital photography finish: keep oceans subtly smoother than land
        // without creating harsh plastic/vinyl sunglint hotspots.
        const spec = d[i] / 255;
        const rough = Math.round((0.98 - spec * 0.12) * 255);
        d[i] = d[i + 1] = d[i + 2] = rough;
        d[i + 3] = 255;
      }
      ctx.putImageData(imgData, 0, 0);
      loaded.dispose();
      const roughTex = configureSharpTexture(new THREE.CanvasTexture(canvas), {
        srgb: false,
        repeatX: true,
        anisotropy,
      });
      textureCache.set(key, roughTex);
      if (onLoad) onLoad(roughTex);
    },
    undefined,
    (err) => {
      console.warn(`[textures] Failed to invert specular map ${url}.`, err);
    },
  );
  return null;
}

// ---------------------------------------------------------------------------
// Deterministic PRNG & Periodic Noise
// ---------------------------------------------------------------------------

function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createRng(seedStr) {
  let state = hashString(seedStr) || 1;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function quintic(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function hexToRgb(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mixRgb(a, b, t) {
  const k = clamp01(t);
  return [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k,
  ];
}

function writePixel(data, idx, rgb, alpha = 255) {
  data[idx] = rgb[0];
  data[idx + 1] = rgb[1];
  data[idx + 2] = rgb[2];
  data[idx + 3] = alpha;
}

function createPeriodicNoise(rng, size = 128) {
  const grid = new Float32Array(size * size);
  for (let i = 0; i < grid.length; i += 1) {
    grid[i] = rng();
  }

  const sampleGrid = (ix, iy, periodX) => {
    const px = ((ix % periodX) + periodX) % periodX;
    const gx = px % size;
    const gy = ((iy % size) + size) % size;
    return grid[gy * size + gx];
  };

  const noise = (x, y, periodX) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = quintic(x - ix);
    const fy = quintic(y - iy);

    const v00 = sampleGrid(ix, iy, periodX);
    const v10 = sampleGrid(ix + 1, iy, periodX);
    const v01 = sampleGrid(ix, iy + 1, periodX);
    const v11 = sampleGrid(ix + 1, iy + 1, periodX);

    const nx0 = v00 + (v10 - v00) * fx;
    const nx1 = v01 + (v11 - v01) * fx;
    return nx0 + (nx1 - nx0) * fy;
  };

  const fbm = (u, v, basePeriodX, basePeriodY, octaves = 4, persistence = 0.52) => {
    let total = 0;
    let amp = 1;
    let maxAmp = 0;
    let freq = 1;
    for (let o = 0; o < octaves; o += 1) {
      total += noise(u * basePeriodX * freq, v * basePeriodY * freq, basePeriodX * freq) * amp;
      maxAmp += amp;
      amp *= persistence;
      freq *= 2;
    }
    return total / maxAmp;
  };

  return { noise, fbm };
}

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function finalizeTexture(canvas, { srgb = true, repeatX = false, anisotropy = 4 } = {}) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = repeatX ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// Glow, Dust & Anamorphic Lens Flare Sprites
// ---------------------------------------------------------------------------

export function createSunGlowTexture(innerHex = '#ffd884', outerHex = '#ff5d14') {
  const key = `sun-glow:${innerHex}:${outerHex}`;
  if (textureCache.has(key)) return textureCache.get(key);

  const size = 256;
  const canvas = makeCanvas(size, size);
  const ctx = canvas.getContext('2d');
  const half = size / 2;

  const inner = hexToRgb(innerHex);
  const outer = hexToRgb(outerHex);

  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(255, 253, 240, 1.0)');
  grad.addColorStop(0.14, 'rgba(255, 242, 194, 0.85)');
  grad.addColorStop(0.32, `rgba(${inner[0]}, ${inner[1]}, ${inner[2]}, 0.45)`);
  grad.addColorStop(0.58, `rgba(${outer[0]}, ${outer[1]}, ${outer[2]}, 0.14)`);
  grad.addColorStop(0.84, `rgba(${outer[0]}, ${outer[1]}, ${outer[2]}, 0.03)`);
  grad.addColorStop(1.0, 'rgba(0, 0, 0, 0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = finalizeTexture(canvas, { srgb: true, anisotropy: 1 });
  textureCache.set(key, tex);
  return tex;
}

export function createAnamorphicFlareTexture() {
  const key = 'flare-anamorphic';
  if (textureCache.has(key)) return textureCache.get(key);

  const w = 512;
  const h = 64;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d');

  // Crisp horizontal cinematic flare streak (warm gold core tapering to icy cyan)
  const hGrad = ctx.createLinearGradient(0, 0, w, 0);
  hGrad.addColorStop(0.0, 'rgba(60, 150, 255, 0)');
  hGrad.addColorStop(0.22, 'rgba(86, 198, 255, 0.18)');
  hGrad.addColorStop(0.42, 'rgba(255, 210, 130, 0.52)');
  hGrad.addColorStop(0.5, 'rgba(255, 252, 232, 0.95)');
  hGrad.addColorStop(0.58, 'rgba(255, 210, 130, 0.52)');
  hGrad.addColorStop(0.78, 'rgba(86, 198, 255, 0.18)');
  hGrad.addColorStop(1.0, 'rgba(60, 150, 255, 0)');

  ctx.fillStyle = hGrad;
  ctx.fillRect(0, 0, w, h);

  // Soft vertical Gaussian falloff mask
  ctx.globalCompositeOperation = 'destination-in';
  const vGrad = ctx.createLinearGradient(0, 0, 0, h);
  vGrad.addColorStop(0.0, 'rgba(0,0,0,0)');
  vGrad.addColorStop(0.36, 'rgba(255,255,255,0.22)');
  vGrad.addColorStop(0.5, 'rgba(255,255,255,1)');
  vGrad.addColorStop(0.64, 'rgba(255,255,255,0.22)');
  vGrad.addColorStop(1.0, 'rgba(0,0,0,0)');
  ctx.fillStyle = vGrad;
  ctx.fillRect(0, 0, w, h);

  const tex = finalizeTexture(canvas, { srgb: true, anisotropy: 1 });
  textureCache.set(key, tex);
  return tex;
}

export function createSoftDotTexture() {
  const key = 'soft-dot';
  if (textureCache.has(key)) return textureCache.get(key);

  const size = 64;
  const canvas = makeCanvas(size, size);
  const ctx = canvas.getContext('2d');
  const half = size / 2;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(255,255,255,1.0)');
  grad.addColorStop(0.3, 'rgba(210,235,255,0.65)');
  grad.addColorStop(0.7, 'rgba(130,190,255,0.14)');
  grad.addColorStop(1.0, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = finalizeTexture(canvas, { srgb: true, anisotropy: 1 });
  textureCache.set(key, tex);
  return tex;
}

/**
 * Pre-baked seamless Milky Way & Nebula sky-dome CanvasTexture.
 * Renders in 1 texture lookup per pixel instead of heavy per-frame 3D noise
 * loops, giving integrated GPUs rich cosmic beauty at virtually zero cost.
 */
export function createNebulaSkyTexture(anisotropy = 2) {
  const key = 'nebula-sky';
  if (textureCache.has(key)) return textureCache.get(key);

  const w = 1024;
  const h = 512;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const data = img.data;

  const rng = createRng('milky-way-sky');
  const nA = createPeriodicNoise(createRng('nebula-a'), 128);
  const nB = createPeriodicNoise(createRng('nebula-b'), 128);

  const cSpace = [2, 4, 12];
  const cBlue = [16, 40, 88];
  const cViolet = [54, 20, 76];
  const cTeal = [10, 48, 66];
  const cGold = [104, 62, 34];

  for (let y = 0; y < h; y += 1) {
    const v = y / h;
    const phi = v * Math.PI;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);

    for (let x = 0; x < w; x += 1) {
      const u = x / w;
      const theta = u * Math.PI * 2;
      const dx = sinP * Math.cos(theta);
      const dy = cosP;
      const dz = sinP * Math.sin(theta);

      // Tilted Milky Way galactic plane
      const planeDist = Math.abs(dx * 0.3 + dy * 0.88 - dz * 0.36);
      const band = Math.exp(-planeDist * planeDist * 11.0);
      const wide = Math.exp(-planeDist * planeDist * 2.8);

      const f1 = nA.fbm(u, v, 6, 3, 4, 0.54);
      const f2 = nB.fbm(u, v, 10, 5, 4, 0.52);
      const dustRift = smoothstep(0.46, 0.74, f2) * Math.exp(-planeDist * planeDist * 40.0);

      let r = cSpace[0] + cBlue[0] * wide * (0.4 + 0.75 * f1);
      let g = cSpace[1] + cBlue[1] * wide * (0.4 + 0.75 * f1);
      let b = cSpace[2] + cBlue[2] * wide * (0.4 + 0.75 * f1);

      const violetMask = smoothstep(0.46, 0.8, f2) * (0.28 + 0.65 * band);
      r += cViolet[0] * violetMask;
      g += cViolet[1] * violetMask;
      b += cViolet[2] * violetMask;

      const tealMask = smoothstep(0.54, 0.84, nA.fbm(u + 0.35, v, 5, 3, 3)) * 0.55;
      r += cTeal[0] * tealMask;
      g += cTeal[1] * tealMask;
      b += cTeal[2] * tealMask;

      const goldMask = band * Math.pow(f1, 1.5) * 0.9;
      r += cGold[0] * goldMask;
      g += cGold[1] * goldMask;
      b += cGold[2] * goldMask;

      // Galactic core glow
      const coreDot = Math.max(0, dx * -0.56 + dy * 0.28 - dz * 0.78);
      const coreGlow = Math.pow(coreDot, 4.0) * 0.55;
      r += 110 * coreGlow;
      g += 68 * coreGlow;
      b += 42 * coreGlow;

      // Dark interstellar dust lanes
      const dustMul = 1 - dustRift * 0.6;
      r = Math.min(255, r * dustMul);
      g = Math.min(255, g * dustMul);
      b = Math.min(255, b * dustMul);

      writePixel(data, (y * w + x) * 4, [r, g, b]);
    }
  }

  ctx.putImageData(img, 0, 0);

  // Keep the sky dome silky smooth with nebula clouds only; crisp pinpoint stars
  // come from the 3D InstancedMesh starfield so zero magnified texture blocks appear.
  const tex = finalizeTexture(canvas, { srgb: true, repeatX: true, anisotropy });
  textureCache.set(key, tex);
  return tex;
}

// ---------------------------------------------------------------------------
// Cratered Rocky Worlds (Mercury, Moon, Ganymede, Callisto)
// ---------------------------------------------------------------------------

function stampCraters(data, bumpData, w, h, rng, count, floorRgb, rimRgb, strength = 0.72) {
  for (let i = 0; i < count; i += 1) {
    const cx = rng() * w;
    const cy = (0.06 + rng() * 0.88) * h;
    const lat = (cy / h - 0.5) * Math.PI;
    const lonStretch = 1 / Math.max(0.3, Math.cos(lat));
    const radius = 2 + Math.pow(rng(), 2.3) * (h * 0.12);
    const rx = radius * lonStretch;
    const outerRx = rx * 1.42;
    const outerRy = radius * 1.42;

    const minY = Math.max(0, Math.floor(cy - outerRy));
    const maxY = Math.min(h - 1, Math.ceil(cy + outerRy));
    const startDx = -Math.ceil(outerRx);
    const endDx = Math.ceil(outerRx);

    for (let y = minY; y <= maxY; y += 1) {
      const dy = (y - cy) / radius;
      const dy2 = dy * dy;
      for (let dxPx = startDx; dxPx <= endDx; dxPx += 1) {
        const dx = dxPx / rx;
        const d = Math.sqrt(dx * dx + dy2);
        if (d > 1.42) continue;

        const x = (((Math.floor(cx) + dxPx) % w) + w) % w;
        const idx = (y * w + x) * 4;

        if (d < 0.74) {
          const bowl = (1 - smoothstep(0.08, 0.74, d)) * strength;
          data[idx] += (floorRgb[0] - data[idx]) * bowl;
          data[idx + 1] += (floorRgb[1] - data[idx + 1]) * bowl;
          data[idx + 2] += (floorRgb[2] - data[idx + 2]) * bowl;
          if (bumpData) {
            const b = Math.max(0, bumpData[idx] - bowl * 140);
            bumpData[idx] = bumpData[idx + 1] = bumpData[idx + 2] = b;
          }
        } else {
          const rimPeak = d < 0.96
            ? smoothstep(0.74, 0.96, d)
            : 1 - smoothstep(0.96, 1.42, d);
          const rimMix = rimPeak * strength * 0.72;
          data[idx] += (rimRgb[0] - data[idx]) * rimMix;
          data[idx + 1] += (rimRgb[1] - data[idx + 1]) * rimMix;
          data[idx + 2] += (rimRgb[2] - data[idx + 2]) * rimMix;
          if (bumpData) {
            const b = Math.min(255, bumpData[idx] + rimMix * 120);
            bumpData[idx] = bumpData[idx + 1] = bumpData[idx + 2] = b;
          }
        }
      }
    }
  }
}

function buildCrateredTexture(body, anisotropy) {
  const w = body.textureWidth;
  const h = body.textureHeight;
  const aCanvas = makeCanvas(w, h);
  const bCanvas = makeCanvas(w, h);
  const aCtx = aCanvas.getContext('2d');
  const bCtx = bCanvas.getContext('2d');
  const aImg = aCtx.createImageData(w, h);
  const bImg = bCtx.createImageData(w, h);

  const rng = createRng(body.id);
  const { fbm } = createPeriodicNoise(rng, 128);
  const cBase = hexToRgb(body.palette.base);
  const cLight = hexToRgb(body.palette.light);
  const cDark = hexToRgb(body.palette.dark);
  const cFloor = hexToRgb(body.palette.craterFloor);
  const cRim = hexToRgb(body.palette.craterRim);

  for (let y = 0; y < h; y += 1) {
    const v = y / h;
    for (let x = 0; x < w; x += 1) {
      const u = x / w;
      const n = fbm(u, v, 6, 3, 4, 0.54);
      const detail = fbm(u, v, 20, 10, 3, 0.5);
      const hVal = clamp01(n * 0.68 + detail * 0.32);

      const rgb = hVal < 0.48
        ? mixRgb(cDark, cBase, hVal / 0.48)
        : mixRgb(cBase, cLight, (hVal - 0.48) / 0.52);

      const idx = (y * w + x) * 4;
      writePixel(aImg.data, idx, rgb);
      const bv = Math.round(90 + hVal * 110);
      writePixel(bImg.data, idx, [bv, bv, bv]);
    }
  }

  const craterCount = body.id === 'mercury' ? 95 : 58;
  stampCraters(aImg.data, bImg.data, w, h, rng, craterCount, cFloor, cRim, 0.72);
  aCtx.putImageData(aImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  return {
    map: finalizeTexture(aCanvas, { srgb: true, repeatX: true, anisotropy }),
    bumpMap: finalizeTexture(bCanvas, { srgb: false, repeatX: true, anisotropy }),
  };
}

// ---------------------------------------------------------------------------
// Mars (High-Contrast Plains, Valles Marineris, Polar Caps & Bump)
// ---------------------------------------------------------------------------

function buildMarsTexture(body, anisotropy) {
  const w = body.textureWidth;
  const h = body.textureHeight;
  const aCanvas = makeCanvas(w, h);
  const bCanvas = makeCanvas(w, h);
  const aCtx = aCanvas.getContext('2d');
  const bCtx = bCanvas.getContext('2d');
  const aImg = aCtx.createImageData(w, h);
  const bImg = bCtx.createImageData(w, h);

  const rng = createRng(body.id);
  const { fbm } = createPeriodicNoise(rng, 128);
  const cBase = hexToRgb(body.palette.base);
  const cLight = hexToRgb(body.palette.light);
  const cDark = hexToRgb(body.palette.dark);
  const cCanyon = hexToRgb(body.palette.canyon);
  const cIce = hexToRgb(body.palette.ice);

  for (let y = 0; y < h; y += 1) {
    const v = y / h;
    const lat = Math.abs(v * 2 - 1);
    for (let x = 0; x < w; x += 1) {
      const u = x / w;
      const warpX = (fbm(u + 0.21, v + 0.14, 4, 2, 2) - 0.5) * 0.06;
      const n = fbm(u + warpX, v, 5, 3, 5, 0.54);
      const fine = fbm(u, v, 20, 10, 3, 0.52);
      let elev = clamp01(n * 0.68 + fine * 0.32);

      // Dramatic Valles Marineris equatorial scar
      const canyonU = Math.abs(((u - 0.36 + 1.5) % 1) - 0.5);
      const canyonV = Math.abs(v - (0.53 + Math.sin(u * Math.PI * 6) * 0.014));
      const canyonMask =
        (1 - smoothstep(0.055, 0.15, canyonU)) *
        (1 - smoothstep(0.007, 0.026, canyonV));

      let rgb = elev < 0.44
        ? mixRgb(cDark, cBase, elev / 0.44)
        : mixRgb(cBase, cLight, (elev - 0.44) / 0.56);

      if (canyonMask > 0.01) {
        rgb = mixRgb(rgb, cCanyon, canyonMask * 0.85);
        elev = clamp01(elev - canyonMask * 0.42);
      }

      // Crisp polar ice caps
      const capNoise = (fbm(u, v, 10, 5, 2) - 0.5) * 0.1;
      const capMask = smoothstep(0.84, 0.93, lat + capNoise);
      if (capMask > 0) {
        rgb = mixRgb(rgb, cIce, capMask * 0.96);
      }

      const idx = (y * w + x) * 4;
      writePixel(aImg.data, idx, rgb);
      const bv = Math.round(elev * 255);
      writePixel(bImg.data, idx, [bv, bv, bv]);
    }
  }

  stampCraters(aImg.data, bImg.data, w, h, rng, 72, cDark, cLight, 0.42);
  aCtx.putImageData(aImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  return {
    map: finalizeTexture(aCanvas, { srgb: true, repeatX: true, anisotropy }),
    bumpMap: finalizeTexture(bCanvas, { srgb: false, repeatX: true, anisotropy }),
  };
}

// ---------------------------------------------------------------------------
// Earth (Albedo + Ocean Roughness + Bump + Separate Cloud Layer + Night Lights)
// ---------------------------------------------------------------------------

function buildEarthTexture(body, anisotropy) {
  const w = body.textureWidth;
  const h = body.textureHeight;
  const aCanvas = makeCanvas(w, h);
  const rCanvas = makeCanvas(w, h);
  const bCanvas = makeCanvas(w, h);
  const cCanvas = makeCanvas(w, h);
  const nCanvas = makeCanvas(w / 2, h / 2);

  const aCtx = aCanvas.getContext('2d');
  const rCtx = rCanvas.getContext('2d');
  const bCtx = bCanvas.getContext('2d');
  const cCtx = cCanvas.getContext('2d');
  const nCtx = nCanvas.getContext('2d');

  const aImg = aCtx.createImageData(w, h);
  const rImg = rCtx.createImageData(w, h);
  const bImg = bCtx.createImageData(w, h);
  const cImg = cCtx.createImageData(w, h);
  const nImg = nCtx.createImageData(nCanvas.width, nCanvas.height);

  const rng = createRng(body.id);
  const { fbm } = createPeriodicNoise(rng, 128);
  const cloudNoise = createPeriodicNoise(createRng(`${body.id}-clouds`), 128);
  const cityNoise = createPeriodicNoise(createRng(`${body.id}-cities`), 128);

  const p = body.palette;
  const cOceanDeep = hexToRgb(p.oceanDeep);
  const cOceanMid = hexToRgb(p.oceanMid);
  const cOceanShallow = hexToRgb(p.oceanShallow);
  const cCoast = hexToRgb(p.coast);
  const cForest = hexToRgb(p.forest);
  const cPlains = hexToRgb(p.plains);
  const cDesert = hexToRgb(p.desert);
  const cMountain = hexToRgb(p.mountain);
  const cIce = hexToRgb(p.ice);
  const cCloud = hexToRgb(p.cloud);

  for (let y = 0; y < h; y += 1) {
    const v = y / h;
    const lat = Math.abs(v * 2 - 1);
    for (let x = 0; x < w; x += 1) {
      const u = x / w;

      const warpX = (fbm(u + 0.13, v + 0.41, 4, 2, 2) - 0.5) * 0.085;
      const warpY = (fbm(u + 0.67, v + 0.22, 4, 2, 2) - 0.5) * 0.085;
      const elev = fbm(u + warpX, v + warpY, 5, 3, 5, 0.54);
      const micro = fbm(u, v, 32, 16, 2, 0.5);
      const elevCrisp = clamp01(elev + (micro - 0.5) * 0.07);
      const moisture = fbm(u + 0.5, v + 0.25, 4, 2, 3, 0.5);

      const seaLevel = 0.505;
      let rgb;
      let rough;
      let bump;

      if (elevCrisp < seaLevel) {
        const depth = clamp01(elevCrisp / seaLevel);
        if (depth < 0.7) {
          rgb = mixRgb(cOceanDeep, cOceanMid, depth / 0.7);
        } else {
          rgb = mixRgb(cOceanMid, cOceanShallow, (depth - 0.7) / 0.3);
        }
        rough = 62; // Crisp sunlit specular ocean glint
        bump = 24;
      } else {
        const land = clamp01((elevCrisp - seaLevel) / (1 - seaLevel));
        const aridZone = Math.exp(-Math.pow((lat - 0.3) / 0.17, 2));
        const desertMix = smoothstep(0.32, 0.62, aridZone * (1.2 - moisture));

        let biome = mixRgb(cForest, cPlains, clamp01(moisture * 1.15 - 0.1));
        biome = mixRgb(biome, cDesert, desertMix * 0.85);
        biome = mixRgb(biome, [biome[0] * 0.78, biome[1] * 0.84, biome[2] * 0.74], (micro - 0.5) * 0.55);

        if (land < 0.045) {
          rgb = mixRgb(cCoast, biome, land / 0.045);
        } else if (land < 0.56) {
          rgb = biome;
        } else if (land < 0.78) {
          rgb = mixRgb(biome, cMountain, (land - 0.56) / 0.22);
        } else {
          rgb = mixRgb(cMountain, cIce, (land - 0.78) / 0.22);
        }
        rough = 224;
        bump = Math.round(90 + land * 165);
      }

      const iceEdge = (fbm(u, v, 8, 4, 2) - 0.5) * 0.09;
      const polarMask = smoothstep(0.79, 0.89, lat + iceEdge);
      if (polarMask > 0) {
        rgb = mixRgb(rgb, cIce, polarMask * 0.96);
        rough = rough + (165 - rough) * polarMask;
      }

      const idx = (y * w + x) * 4;
      writePixel(aImg.data, idx, rgb);
      writePixel(rImg.data, idx, [rough, rough, rough]);
      writePixel(bImg.data, idx, [bump, bump, bump]);

      // Separate rotating cloud deck texture
      const cWarp = (cloudNoise.fbm(u, v, 5, 3, 2) - 0.5) * 0.11;
      const cRaw = cloudNoise.fbm(u + cWarp, v, 8, 4, 5, 0.55);
      const cAlpha = Math.round(smoothstep(0.51, 0.78, cRaw) * 235);
      writePixel(cImg.data, idx, cCloud, cAlpha);
    }
  }

  // Crisp pinpoint city-light constellations (NOT solid landmass blobs!)
  const nw = nCanvas.width;
  const nh = nCanvas.height;
  for (let y = 0; y < nh; y += 1) {
    const v = y / nh;
    const lat = Math.abs(v * 2 - 1);
    const temperate = 1 - smoothstep(0.42, 0.72, lat);
    for (let x = 0; x < nw; x += 1) {
      const u = x / nw;
      const warpX = (fbm(u + 0.13, v + 0.41, 4, 2, 2) - 0.5) * 0.085;
      const warpY = (fbm(u + 0.67, v + 0.22, 4, 2, 2) - 0.5) * 0.085;
      const elev = fbm(u + warpX, v + warpY, 5, 3, 5, 0.54);

      let glow = 0;
      if (elev >= 0.508 && elev < 0.69) {
        const coastBoost = 1 + (1 - smoothstep(0.508, 0.56, elev)) * 0.55;
        const region = cityNoise.fbm(u, v, 10, 5, 3, 0.52);
        const metroMask = smoothstep(0.54, 0.72, region * coastBoost) * temperate;
        if (metroMask > 0.04) {
          const speck = cityNoise.noise(u * 220, v * 110, 220);
          const hub = Math.pow(cityNoise.noise(u * 96 + 3.1, v * 48 + 1.7, 96), 5.0);
          const pinpoint = Math.pow(speck, 5.5) * 1.45 + hub * 0.9;
          glow = metroMask * pinpoint;
        }
      }

      const idx = (y * nw + x) * 4;
      const alpha = Math.round(clamp01(glow) * 255);
      writePixel(nImg.data, idx, [255, 212, 134], alpha);
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);
  cCtx.putImageData(cImg, 0, 0);
  nCtx.putImageData(nImg, 0, 0);

  return {
    map: finalizeTexture(aCanvas, { srgb: true, repeatX: true, anisotropy }),
    roughnessMap: finalizeTexture(rCanvas, { srgb: false, repeatX: true, anisotropy }),
    bumpMap: finalizeTexture(bCanvas, { srgb: false, repeatX: true, anisotropy }),
    cloudMap: finalizeTexture(cCanvas, { srgb: true, repeatX: true, anisotropy }),
    nightMap: finalizeTexture(nCanvas, { srgb: true, repeatX: true, anisotropy }),
  };
}

// ---------------------------------------------------------------------------
// Venus, Gas Giants, Ice Giants & Galilean Moons
// ---------------------------------------------------------------------------

function buildVenusTexture(body, anisotropy) {
  const w = body.textureWidth;
  const h = body.textureHeight;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const { fbm } = createPeriodicNoise(createRng(body.id), 128);
  const cBase = hexToRgb(body.palette.base);
  const cLight = hexToRgb(body.palette.light);
  const cMid = hexToRgb(body.palette.mid);
  const cDark = hexToRgb(body.palette.dark);

  for (let y = 0; y < h; y += 1) {
    const v = y / h;
    const eqDist = Math.abs(v * 2 - 1);
    for (let x = 0; x < w; x += 1) {
      const u = x / w;
      const shear = (1 - eqDist * eqDist) * 0.16;
      const band = Math.sin((v * 11 + fbm(u + shear, v, 4, 2, 3) * 1.6) * Math.PI) * 0.5 + 0.5;
      const swirl = fbm(u + shear * 1.6, v, 6, 3, 4, 0.52);
      const t = clamp01(band * 0.45 + swirl * 0.55);

      let rgb;
      if (t < 0.34) rgb = mixRgb(cDark, cMid, t / 0.34);
      else if (t < 0.7) rgb = mixRgb(cMid, cBase, (t - 0.34) / 0.36);
      else rgb = mixRgb(cBase, cLight, (t - 0.7) / 0.3);

      writePixel(img.data, (y * w + x) * 4, rgb);
    }
  }
  ctx.putImageData(img, 0, 0);
  return { map: finalizeTexture(canvas, { srgb: true, repeatX: true, anisotropy }) };
}

function buildJupiterTexture(body, anisotropy) {
  const w = body.textureWidth;
  const h = body.textureHeight;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const { fbm } = createPeriodicNoise(createRng(body.id), 128);
  const p = body.palette;
  const stops = [
    hexToRgb(p.slate),
    hexToRgb(p.tan),
    hexToRgb(p.cream),
    hexToRgb(p.sienna),
    hexToRgb(p.cream),
    hexToRgb(p.ochre),
    hexToRgb(p.cream),
    hexToRgb(p.sienna),
    hexToRgb(p.cream),
    hexToRgb(p.tan),
    hexToRgb(p.slate),
  ];
  const cSpot = hexToRgb(p.redSpot);
  const cSpotCore = hexToRgb(p.redSpotCore);
  const cCream = hexToRgb(p.cream);

  for (let y = 0; y < h; y += 1) {
    const v = y / h;
    for (let x = 0; x < w; x += 1) {
      const u = x / w;
      const turb = (fbm(u, v, 8, 4, 5, 0.56) - 0.5) * 0.075;
      const eddy = (fbm(u, v, 24, 12, 3, 0.52) - 0.5) * 0.028;
      const latSample = clamp01(v + turb + eddy);
      const scaled = latSample * (stops.length - 1);
      const i0 = Math.floor(scaled);
      const i1 = Math.min(stops.length - 1, i0 + 1);
      let rgb = mixRgb(stops[i0], stops[i1], scaled - i0);

      // High-contrast zonal streaks
      const streak = 0.88 + fbm(u, v * 2.5, 20, 4, 3) * 0.22;
      rgb = [
        Math.min(255, rgb[0] * streak),
        Math.min(255, rgb[1] * streak),
        Math.min(255, rgb[2] * streak),
      ];

      // Great Red Spot with turbulent collar
      const su = (((u - 0.56 + 1.5) % 1) - 0.5) / 0.088;
      const sv = (v - 0.62) / 0.05;
      const d = Math.sqrt(su * su + sv * sv);
      if (d < 1.25) {
        const ang = Math.atan2(sv, su);
        const swirl = Math.sin(d * 10 + ang * 2.5) * 0.5 + 0.5;
        const collar = smoothstep(0.95, 1.18, d) * (1 - smoothstep(1.18, 1.25, d));
        const spotCol = mixRgb(cSpot, cSpotCore, swirl * 0.72);
        const mask = 1 - smoothstep(0.68, 1.12, d);
        rgb = mixRgb(rgb, spotCol, mask * 0.94);
        rgb = mixRgb(rgb, cCream, collar * 0.45);
      }

      // Smaller white oval storm
      const ou = (((u - 0.22 + 1.5) % 1) - 0.5) / 0.04;
      const ov = (v - 0.72) / 0.024;
      const od = Math.sqrt(ou * ou + ov * ov);
      if (od < 1.0) {
        rgb = mixRgb(rgb, cCream, (1 - smoothstep(0.4, 1.0, od)) * 0.75);
      }

      writePixel(img.data, (y * w + x) * 4, rgb);
    }
  }
  ctx.putImageData(img, 0, 0);
  return { map: finalizeTexture(canvas, { srgb: true, repeatX: true, anisotropy }) };
}

function buildSaturnTexture(body, anisotropy) {
  const w = body.textureWidth;
  const h = body.textureHeight;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const { fbm } = createPeriodicNoise(createRng(body.id), 128);
  const p = body.palette;
  const stops = [
    hexToRgb(p.pole),
    hexToRgb(p.taupe),
    hexToRgb(p.gold),
    hexToRgb(p.cream),
    hexToRgb(p.ochre),
    hexToRgb(p.cream),
    hexToRgb(p.gold),
    hexToRgb(p.cream),
    hexToRgb(p.taupe),
    hexToRgb(p.pole),
  ];

  for (let y = 0; y < h; y += 1) {
    const v = y / h;
    for (let x = 0; x < w; x += 1) {
      const u = x / w;
      const turb = (fbm(u, v, 6, 3, 3, 0.45) - 0.5) * 0.028;
      const latSample = clamp01(v + turb);
      const scaled = latSample * (stops.length - 1);
      const i0 = Math.floor(scaled);
      const i1 = Math.min(stops.length - 1, i0 + 1);
      const rgb = mixRgb(stops[i0], stops[i1], scaled - i0);
      const shimmer = 0.94 + Math.sin(v * 95 + turb * 35) * 0.045;
      writePixel(img.data, (y * w + x) * 4, [
        Math.min(255, rgb[0] * shimmer),
        Math.min(255, rgb[1] * shimmer),
        Math.min(255, rgb[2] * shimmer),
      ]);
    }
  }
  ctx.putImageData(img, 0, 0);
  return { map: finalizeTexture(canvas, { srgb: true, repeatX: true, anisotropy }) };
}

function buildUranusTexture(body, anisotropy) {
  const w = body.textureWidth;
  const h = body.textureHeight;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const { fbm } = createPeriodicNoise(createRng(body.id), 128);
  const cBase = hexToRgb(body.palette.base);
  const cLight = hexToRgb(body.palette.light);
  const cMid = hexToRgb(body.palette.mid);
  const cPole = hexToRgb(body.palette.pole);

  for (let y = 0; y < h; y += 1) {
    const v = y / h;
    const lat = Math.abs(v * 2 - 1);
    for (let x = 0; x < w; x += 1) {
      const u = x / w;
      const n = fbm(u, v, 4, 2, 2, 0.42);
      const band = Math.sin(v * 16 + n * 1.1) * 0.5 + 0.5;
      let rgb = mixRgb(cMid, cBase, band * 0.78 + 0.22);
      rgb = mixRgb(rgb, cLight, n * 0.3);
      rgb = mixRgb(rgb, cPole, smoothstep(0.5, 0.94, lat) * 0.6);
      writePixel(img.data, (y * w + x) * 4, rgb);
    }
  }
  ctx.putImageData(img, 0, 0);
  return { map: finalizeTexture(canvas, { srgb: true, repeatX: true, anisotropy }) };
}

function buildNeptuneTexture(body, anisotropy) {
  const w = body.textureWidth;
  const h = body.textureHeight;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const { fbm } = createPeriodicNoise(createRng(body.id), 128);
  const p = body.palette;
  const cBase = hexToRgb(p.base);
  const cLight = hexToRgb(p.light);
  const cDark = hexToRgb(p.dark);
  const cStreak = hexToRgb(p.streak);
  const cSpot = hexToRgb(p.spot);

  for (let y = 0; y < h; y += 1) {
    const v = y / h;
    for (let x = 0; x < w; x += 1) {
      const u = x / w;
      const turb = (fbm(u, v, 6, 3, 3, 0.5) - 0.5) * 0.055;
      const band = Math.sin((v + turb) * 20) * 0.5 + 0.5;
      let rgb = mixRgb(cDark, cBase, band);
      rgb = mixRgb(rgb, cLight, fbm(u, v, 8, 4, 2) * 0.38);

      const cirrus = smoothstep(0.7, 0.86, fbm(u, v * 2.4, 14, 4, 3));
      rgb = mixRgb(rgb, cStreak, cirrus * 0.58);

      const su = (((u - 0.31 + 1.5) % 1) - 0.5) / 0.075;
      const sv = (v - 0.58) / 0.042;
      const d = Math.sqrt(su * su + sv * sv);
      if (d < 1.15) {
        rgb = mixRgb(rgb, cSpot, (1 - smoothstep(0.55, 1.15, d)) * 0.85);
      }

      writePixel(img.data, (y * w + x) * 4, rgb);
    }
  }
  ctx.putImageData(img, 0, 0);
  return { map: finalizeTexture(canvas, { srgb: true, repeatX: true, anisotropy }) };
}

function buildIoTexture(body, anisotropy) {
  const w = body.textureWidth;
  const h = body.textureHeight;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const { fbm } = createPeriodicNoise(createRng(body.id), 64);
  const cBase = hexToRgb(body.palette.base);
  const cDark = hexToRgb(body.palette.dark);
  const cLight = hexToRgb(body.palette.light);
  const cLava = hexToRgb(body.palette.lava);

  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const n = fbm(x / w, y / h, 6, 3, 4, 0.55);
      let rgb = n < 0.45 ? mixRgb(cDark, cBase, n / 0.45) : mixRgb(cBase, cLight, (n - 0.45) / 0.55);
      if (n < 0.24) rgb = mixRgb(cLava, rgb, n / 0.24);
      writePixel(img.data, (y * w + x) * 4, rgb);
    }
  }
  ctx.putImageData(img, 0, 0);
  return { map: finalizeTexture(canvas, { srgb: true, repeatX: true, anisotropy }) };
}

function buildEuropaTexture(body, anisotropy) {
  const w = body.textureWidth;
  const h = body.textureHeight;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const { fbm } = createPeriodicNoise(createRng(body.id), 64);
  const cBase = hexToRgb(body.palette.base);
  const cCrack = hexToRgb(body.palette.crack);
  const cLight = hexToRgb(body.palette.light);

  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const u = x / w;
      const v = y / h;
      const n = fbm(u, v, 5, 3, 3, 0.5);
      const ridge = Math.abs(Math.sin((u * 12 + v * 7 + n * 4) * Math.PI));
      const crack = 1 - smoothstep(0.0, 0.14, ridge);
      let rgb = mixRgb(cBase, cLight, n);
      rgb = mixRgb(rgb, cCrack, crack * 0.72);
      writePixel(img.data, (y * w + x) * 4, rgb);
    }
  }
  ctx.putImageData(img, 0, 0);
  return { map: finalizeTexture(canvas, { srgb: true, repeatX: true, anisotropy }) };
}

function buildTitanTexture(body, anisotropy) {
  const w = body.textureWidth;
  const h = body.textureHeight;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const { fbm } = createPeriodicNoise(createRng(body.id), 64);
  const cBase = hexToRgb(body.palette.base);
  const cLight = hexToRgb(body.palette.light);
  const cDark = hexToRgb(body.palette.dark);

  for (let y = 0; y < h; y += 1) {
    const v = y / h;
    for (let x = 0; x < w; x += 1) {
      const n = fbm(x / w, v, 5, 3, 3, 0.45);
      const haze = Math.sin(v * Math.PI * 6 + n * 1.4) * 0.5 + 0.5;
      const t = clamp01(haze * 0.55 + n * 0.45);
      const rgb = t < 0.48 ? mixRgb(cDark, cBase, t / 0.48) : mixRgb(cBase, cLight, (t - 0.48) / 0.52);
      writePixel(img.data, (y * w + x) * 4, rgb);
    }
  }
  ctx.putImageData(img, 0, 0);
  return { map: finalizeTexture(canvas, { srgb: true, repeatX: true, anisotropy }) };
}

// ---------------------------------------------------------------------------
// High-Res Radial Ring Alpha Textures
// ---------------------------------------------------------------------------

export function createRingTexture(body, anisotropy = 4) {
  const key = `ring:${body.id}`;
  if (textureCache.has(key)) return textureCache.get(key);

  const w = 1024;
  const h = 32;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const data = img.data;

  const rng = createRng(`${body.id}-ring`);
  const p = body.ring.palette;
  const cBright = hexToRgb(p.bright);
  const cMid = hexToRgb(p.mid);
  const cDust = hexToRgb(p.dust);

  const ringlets = new Float32Array(w);
  for (let x = 0; x < w; x += 1) {
    const t = x / (w - 1);
    const fine =
      Math.sin(t * 240) * 0.24 +
      Math.sin(t * 88 + 1.1) * 0.28 +
      Math.sin(t * 520) * 0.14 +
      (rng() - 0.5) * 0.18;
    ringlets[x] = clamp01(0.68 + fine * 0.34);
  }

  for (let x = 0; x < w; x += 1) {
    const t = x / (w - 1);
    let density = 0;
    let rgb = cMid;

    if (body.ring.style === 'saturn') {
      if (t >= 0.02 && t < 0.2) {
        density = smoothstep(0.02, 0.06, t) * (0.28 + ringlets[x] * 0.22);
        rgb = mixRgb(cDust, cMid, ringlets[x]);
      } else if (t >= 0.2 && t < 0.575) {
        density = (0.76 + ringlets[x] * 0.24) * smoothstep(0.18, 0.22, t);
        rgb = mixRgb(cMid, cBright, 0.45 + ringlets[x] * 0.55);
      } else if (t >= 0.575 && t < 0.65) {
        density = 0.03; // Cassini Division
        rgb = cDust;
      } else if (t >= 0.65 && t < 0.925) {
        const encke = t > 0.842 && t < 0.858 ? 0.09 : 1.0;
        density = (0.54 + ringlets[x] * 0.3) * encke;
        rgb = mixRgb(cDust, cBright, 0.35 + ringlets[x] * 0.55);
      } else if (t >= 0.95 && t <= 0.986) {
        const fPeak = 1 - Math.abs((t - 0.968) / 0.018);
        density = fPeak * 0.58;
        rgb = cBright;
      }
    } else {
      const bands = [
        [0.08, 0.14, 0.4],
        [0.24, 0.29, 0.46],
        [0.42, 0.49, 0.56],
        [0.64, 0.71, 0.44],
        [0.82, 0.94, 0.92],
      ];
      for (const [start, end, peak] of bands) {
        if (t >= start && t <= end) {
          const mid = (start + end) * 0.5;
          const half = (end - start) * 0.5;
          const profile = 1 - smoothstep(0.18, 1.0, Math.abs(t - mid) / half);
          density = Math.max(density, profile * peak * (0.76 + ringlets[x] * 0.24));
          rgb = mixRgb(cDust, cBright, profile * 0.8);
        }
      }
    }

    const alpha = Math.round(clamp01(density) * 255);
    for (let y = 0; y < h; y += 1) {
      writePixel(data, (y * w + x) * 4, rgb, alpha);
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = finalizeTexture(canvas, { srgb: true, repeatX: false, anisotropy });
  textureCache.set(key, tex);
  return tex;
}

// ---------------------------------------------------------------------------
// Dispatcher & Cleanup
// ---------------------------------------------------------------------------

export function getBodyTextures(body, anisotropy = 4) {
  const key = `body:${body.id}`;
  if (textureCache.has(key)) return textureCache.get(key);

  let result;
  switch (body.textureStyle) {
    case 'earth':
      result = buildEarthTexture(body, anisotropy);
      break;
    case 'mars':
      result = buildMarsTexture(body, anisotropy);
      break;
    case 'venus':
      result = buildVenusTexture(body, anisotropy);
      break;
    case 'jupiter':
      result = buildJupiterTexture(body, anisotropy);
      break;
    case 'saturn':
      result = buildSaturnTexture(body, anisotropy);
      break;
    case 'uranus':
      result = buildUranusTexture(body, anisotropy);
      break;
    case 'neptune':
      result = buildNeptuneTexture(body, anisotropy);
      break;
    case 'io':
      result = buildIoTexture(body, anisotropy);
      break;
    case 'europa':
      result = buildEuropaTexture(body, anisotropy);
      break;
    case 'titan':
      result = buildTitanTexture(body, anisotropy);
      break;
    case 'cratered':
    default:
      result = buildCrateredTexture(body, anisotropy);
      break;
  }

  textureCache.set(key, result);
  return result;
}

export function disposeTextureCache() {
  for (const value of textureCache.values()) {
    if (value?.isTexture) {
      value.dispose();
    } else if (value && typeof value === 'object') {
      value.map?.dispose();
      value.roughnessMap?.dispose();
      value.bumpMap?.dispose();
      value.cloudMap?.dispose();
      value.nightMap?.dispose();
    }
  }
  textureCache.clear();
}
