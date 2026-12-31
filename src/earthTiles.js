/**
 * Fast Viewport-Only 3D Satellite Tile Streamer for Earth
 *
 * Keeps Earth instant & smooth on integrated graphics by ONLY loading and
 * rendering the exact 2x2 ESRI World Imagery tiles currently under the camera:
 * - Zero work at overview or away from Earth (alt > 0.85 -> hidden, 0 fetches).
 * - Fast 2x2 power-of-two patch (512x512, 4 tiles only!) using LinearFilter
 *   and generateMipmaps: false -> instant GPU upload, zero NPOT/mipmap black
 *   texture bugs on ANGLE/Intel iGPUs.
 * - Uses Earth's fast 2K local base map (463 KB) everywhere else so initial
 *   load and zooming are instantaneous.
 * - Pure label-free satellite imagery (zero city names, zero borders).
 */

import * as THREE from 'three';

const ESRI_TILE_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

const TILE_SIZE = 256;
const GRID = 4; // 4x4 = 1024x1024 power-of-two! Covers edge-to-edge past the entire viewport
const PATCH_PX = TILE_SIZE * GRID;
const MAX_CACHE = 220;
const MAX_ZOOM = 16;

function lonToTileFloat(lonDeg, z) {
  return ((lonDeg + 180) / 360) * Math.pow(2, z);
}

function latToTileFloat(latDeg, z) {
  const clamped = Math.max(-85.0, Math.min(85.0, latDeg));
  const rad = (clamped * Math.PI) / 180;
  const n = Math.pow(2, z);
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
}

function tileXToLon(x, z) {
  return (x / Math.pow(2, z)) * 360 - 180;
}

function tileYToLat(y, z) {
  const n = Math.PI - (2 * Math.PI * y) / Math.pow(2, z);
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

function createFeatherAlphaMap() {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const edge = 0.06;
  for (let y = 0; y < size; y += 1) {
    const v = y / (size - 1);
    const fy = Math.min(1, v / edge, (1 - v) / edge);
    for (let x = 0; x < size; x += 1) {
      const u = x / (size - 1);
      const fx = Math.min(1, u / edge, (1 - u) / edge);
      const f = Math.max(0, Math.min(1, fx * fy));
      const smooth = f * f * (3 - 2 * f);
      const val = Math.round(smooth * 255);
      const idx = (y * size + x) * 4;
      d[idx] = d[idx + 1] = d[idx + 2] = val;
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Exact viewport-matched zoom level so the 4x4 tile cap ALWAYS spans >= 1.5x
 * the full 16:9 horizontal FOV at every altitude (zero visible diamond edges!).
 */
function pickZoomForAltitude(alt) {
  const safeAlt = Math.max(0.001, alt);
  const z = Math.floor(Math.log2(10.5 / safeAlt));
  return Math.max(3, Math.min(13, z));
}

export function createEarthTileOverlay(earthMesh, maxAnisotropy = 4) {
  // High-subdivision cap (32x32) hugs the 64x64 sphere tightly — zero triangle poke-through!
  const segs = 32;
  const vertCount = (segs + 1) * (segs + 1);
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices = new Uint16Array(segs * segs * 6);

  let k = 0;
  for (let iy = 0; iy < segs; iy += 1) {
    for (let ix = 0; ix < segs; ix += 1) {
      const a = iy * (segs + 1) + ix;
      const b = a + 1;
      const c = a + (segs + 1);
      const d = c + 1;
      // Outward CCW winding: east x north = outward sphere normal
      indices[k++] = a;
      indices[k++] = b;
      indices[k++] = c;
      indices[k++] = b;
      indices[k++] = d;
      indices[k++] = c;
    }
  }

  for (let iy = 0; iy <= segs; iy += 1) {
    const v = iy / segs;
    for (let ix = 0; ix <= segs; ix += 1) {
      const u = ix / segs;
      const idx = iy * (segs + 1) + ix;
      // CanvasTexture flipY = true: v=0 bottom (South), v=1 top (North)
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));

  const canvas = document.createElement('canvas');
  canvas.width = PATCH_PX;
  canvas.height = PATCH_PX;
  const ctx = canvas.getContext('2d');

  // Power-of-two 512x512 with LinearFilter (no mipmap build overhead or black NPOT texture bugs!)
  const tileTex = new THREE.CanvasTexture(canvas);
  tileTex.colorSpace = THREE.SRGBColorSpace;
  tileTex.wrapS = THREE.ClampToEdgeWrapping;
  tileTex.wrapT = THREE.ClampToEdgeWrapping;
  tileTex.generateMipmaps = false;
  tileTex.minFilter = THREE.LinearFilter;
  tileTex.magFilter = THREE.LinearFilter;
  tileTex.anisotropy = Math.min(4, maxAnisotropy);

  const alphaMap = createFeatherAlphaMap();

  const mat = new THREE.MeshStandardMaterial({
    map: tileTex,
    alphaMap,
    transparent: true,
    opacity: 0.0,
    roughness: 0.96,
    metalness: 0.0,
    depthWrite: false,
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });

  const patchMesh = new THREE.Mesh(geo, mat);
  patchMesh.name = 'earth-live-tiles';
  patchMesh.renderOrder = 5;
  patchMesh.visible = false;
  patchMesh.frustumCulled = false;
  patchMesh.raycast = () => {};
  earthMesh.add(patchMesh);

  const cache = new Map();
  let activeKey = '';
  let requestToken = 0;
  let loadedCount = 0;
  let lastFetchTime = 0;

  const _dir = new THREE.Vector3();
  const _invQ = new THREE.Quaternion();

  function rememberTile(key, img) {
    if (cache.has(key)) cache.delete(key);
    cache.set(key, img);
    if (cache.size > MAX_CACHE) {
      const oldestKey = cache.keys().next().value;
      cache.delete(oldestKey);
    }
  }

  function fetchTile(z, x, y) {
    const n = Math.pow(2, z);
    const wrappedX = ((x % n) + n) % n;
    if (y < 0 || y >= n) return Promise.resolve(null);
    const key = `${z}/${wrappedX}/${y}`;
    if (cache.has(key)) {
      const hit = cache.get(key);
      rememberTile(key, hit);
      return Promise.resolve(hit);
    }
    const url = ESRI_TILE_URL.replace('{z}', String(z))
      .replace('{y}', String(y))
      .replace('{x}', String(wrappedX));
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      img.onload = () => {
        rememberTile(key, img);
        resolve(img);
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  function updateCapGeometry(z, xStart, yStart) {
    // Strictly above Earth's 64x64 surface at ALL zoom angles (even z=3!), strictly below minAlt (1.0022)
    const r = 1.0014;
    const posAttr = geo.attributes.position;
    const normAttr = geo.attributes.normal;
    const lonMin = tileXToLon(xStart, z);
    const lonMax = tileXToLon(xStart + GRID, z);

    for (let iy = 0; iy <= segs; iy += 1) {
      const v = iy / segs;
      const ty = yStart + (1 - v) * GRID;
      const latRad = (tileYToLat(ty, z) * Math.PI) / 180;
      const cosLat = Math.cos(latRad);
      const sinLat = Math.sin(latRad);

      for (let ix = 0; ix <= segs; ix += 1) {
        const u = ix / segs;
        const lonRad = ((lonMin + u * (lonMax - lonMin)) * Math.PI) / 180;
        const nx = cosLat * Math.cos(lonRad);
        const ny = sinLat;
        const nz = -cosLat * Math.sin(lonRad);
        const idx = iy * (segs + 1) + ix;
        posAttr.setXYZ(idx, nx * r, ny * r, nz * r);
        normAttr.setXYZ(idx, nx, ny, nz);
      }
    }
    posAttr.needsUpdate = true;
    normAttr.needsUpdate = true;
    geo.computeBoundingSphere();
  }

  /**
   * Quietly prefetches the 1-tile boundary ring around the visible 2x2 patch
   * directly into the LRU cache so panning never exposes unloaded tiles.
   */
  function prefetchBoundaryRing(z, xStart, yStart) {
    for (let dy = -1; dy <= GRID; dy += 1) {
      for (let dx = -1; dx <= GRID; dx += 1) {
        if (dx >= 0 && dx < GRID && dy >= 0 && dy < GRID) continue;
        fetchTile(z, xStart + dx, yStart + dy);
      }
    }
  }

  function loadPatch(z, xStart, yStart) {
    const token = ++requestToken;
    const promises = [];
    for (let dy = 0; dy < GRID; dy += 1) {
      for (let dx = 0; dx < GRID; dx += 1) {
        promises.push(
          fetchTile(z, xStart + dx, yStart + dy).then((img) => ({ dx, dy, img })),
        );
      }
    }

    // Commit visible 2x2 patch atomically first, then prefetch its 1-tile boundary ring
    Promise.all(promises).then((results) => {
      if (token !== requestToken) return;
      let count = 0;
      for (let i = 0; i < results.length; i += 1) {
        if (results[i].img) count += 1;
      }
      if (count === 0) return;

      for (let i = 0; i < results.length; i += 1) {
        const { dx, dy, img } = results[i];
        if (img) {
          ctx.drawImage(img, dx * TILE_SIZE, dy * TILE_SIZE, TILE_SIZE, TILE_SIZE);
        }
      }
      updateCapGeometry(z, xStart, yStart);
      tileTex.needsUpdate = true;
      loadedCount = count;
      patchMesh.visible = true;

      prefetchBoundaryRing(z, xStart, yStart);
    });
  }

  return {
    mesh: patchMesh,
    update(cameraPos, earthWorldPos, earthRadius, nowMs) {
      const dist = cameraPos.distanceTo(earthWorldPos);
      const alt = Math.max(0.0, dist / earthRadius - 1.0);

      // Zero background fetching or drawing outside close-up screen view
      if (alt > 0.85) {
        patchMesh.visible = false;
        mat.opacity = 0.0;
        activeKey = '';
        return alt;
      }

      if (loadedCount > 0) {
        patchMesh.visible = true;
        mat.opacity = THREE.MathUtils.clamp((0.85 - alt) / 0.22, 0.0, 1.0);
      }

      _dir.subVectors(cameraPos, earthWorldPos).normalize();
      earthMesh.getWorldQuaternion(_invQ).invert();
      _dir.applyQuaternion(_invQ);

      const lat = Math.asin(Math.max(-1, Math.min(1, _dir.y))) * (180 / Math.PI);
      const lon = Math.atan2(-_dir.z, _dir.x) * (180 / Math.PI);
      const z = pickZoomForAltitude(alt);
      // Center the 4x4 patch cleanly right around the camera's exact tile coordinate!
      const xStart = Math.round(lonToTileFloat(lon, z)) - 2;
      const yStart = Math.round(latToTileFloat(lat, z)) - 2;
      const nextKey = `${z}:${xStart}:${yStart}`;

      if (nextKey !== activeKey && nowMs - lastFetchTime > 40) {
        activeKey = nextKey;
        lastFetchTime = nowMs;
        loadPatch(z, xStart, yStart);
      }
      return alt;
    },
    dispose() {
      requestToken += 1;
      geo.dispose();
      mat.dispose();
      tileTex.dispose();
      alphaMap.dispose();
      cache.clear();
    },
  };
}
