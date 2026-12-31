/**
 * Sun Visual FX Module — Reference-Matched SDO Golden-White Incandescent Sun,
 * Asymmetric Amber-Orange Corona Halo, Erupting Crimson-Red Prominence Curtain
 * & Rolling Fluid Plasma Waves
 *
 * Strictly ~60 FPS on integrated GPUs with zero external 4K downloads,
 * zero flat square flame cards, zero vertex displacement on the 64x64 sphere,
 * and zero per-frame heap allocations:
 * - Strict distance LOD (`uZoomMix`):
 *     uZoomMix = 1.0 - THREE.MathUtils.smoothstep(d, 3.0 * R, 12.0 * R)
 *   * Overview (d >= 74.4u, e.g. default hero camera at ~122u):
 *     uZoomMix = 0.0 -> crisp, still, golden-yellow solar disc with smooth
 *     continuous limb falloff (ZERO hard circumference ring, ZERO spikes,
 *     ZERO outer corona/prominence opacity).
 *   * Sun Focus (d ≈ 26u -> uZoomMix ≈ 0.94) & Close-Up (<= 18.6u -> 1.0):
 *     - Photosphere: smooth continuous limb profile (no Fresnel seam at
 *       ndotv = 0), real NASA/SDO map (lifted from sRGB->linear crush), fine
 *       supergranulation, 2-octave domain-warped FBM rolling waves, and
 *       blazing white-yellow flare cores.
 *     - Outer Corona Halo (`SunCoronaHalo`, BackSide 1.48 * R): smooth
 *       exponential radial glow `exp(-h * k)` feathered to 0.0 well inside
 *       the mesh boundary with animated 3D FBM noise (depthWrite: false).
 *     - Space Heat Wash (`SunHeatWash`, BackSide 2.15 * R): subtle warm
 *       rusty-amber glow fading exponentially into surrounding space.
 *     - Hero Erupting Crimson-Red Prominence Curtain (`SunHeroProminenceVeil`):
 *       sculpted 3D curved arched veil feathered smoothly to 0.0 alpha.
 */

import * as THREE from 'three';

const GLSL_NOISE_3D = /* glsl */ `
  float hash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
  }

  float noise3D(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);

    float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
    float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash31(i + vec3(1.0, 1.0, 1.0));

    float nx00 = mix(n000, n100, f.x);
    float nx10 = mix(n010, n110, f.x);
    float nx01 = mix(n001, n101, f.x);
    float nx11 = mix(n011, n111, f.x);
    float nxy0 = mix(nx00, nx10, f.y);
    float nxy1 = mix(nx01, nx11, f.y);
    return mix(nxy0, nxy1, f.z);
  }

  float fbm3D(vec3 p) {
    float v = 0.0;
    float a = 0.54;
    for (int i = 0; i < 3; i++) {
      v += a * noise3D(p);
      p = p * 2.08 + vec3(11.3, -7.1, 5.7);
      a *= 0.48;
    }
    return v;
  }
`;

const GLSL_NOISE_2D = /* glsl */ `
  float hash21(vec2 p) {
    p = fract(p * vec2(234.34, 435.345));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
  }

  float noise2D(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm2D(vec2 p) {
    float v = 0.0;
    float a = 0.54;
    for (int i = 0; i < 2; i++) {
      v += a * noise2D(p);
      p = p * 2.04 + vec2(13.7, 7.9);
      a *= 0.48;
    }
    return v;
  }
`;

const NASA_SDO_PRIMARY = './assets/textures/sun_nasa_sdo.jpg';
const PUBLIC_SUN_2K = './public/textures/sun_2k.jpg';
const CORONA_HALO_SCALE = 1.48;
const HEAT_WASH_SCALE = 2.15;

/**
 * Builds a custom sculpted 3D arched plasma curtain (BufferGeometry) that
 * starts as a tight bright jet at Foot A and fans out dramatically wider
 * into a sweeping translucent crimson-red erupting hood curling over toward
 * Foot B — zero flat square edges, zero smooth plastic pipe look.
 */
function createProminenceCurtainGeometry({
  curve,
  sunRadius,
  segsU = 36,
  segsV = 12,
  widthFootA = 0.045,
  widthApex = 0.24,
  widthFootB = 0.14,
  billow = 0.045,
}) {
  const cols = segsU + 1;
  const rows = segsV + 1;
  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const indices = new Uint16Array(segsU * segsV * 6);

  const pt = new THREE.Vector3();
  const tang = new THREE.Vector3();
  const radial = new THREE.Vector3();
  const side = new THREE.Vector3();
  const pos = new THREE.Vector3();

  for (let iu = 0; iu <= segsU; iu += 1) {
    const u = iu / segsU;
    curve.getPointAt(u, pt);
    curve.getTangentAt(u, tang).normalize();
    radial.copy(pt).normalize();
    // Width axis spans radially outward/inward in the arch plane (true curtain hood!)
    side.crossVectors(tang, radial).normalize();
    // Blend 75% radial thickness + 25% lateral billow so the hood reads from ANY angle
    const halfW = sunRadius * (
      u < 0.55
        ? THREE.MathUtils.lerp(widthFootA, widthApex, Math.pow(u / 0.55, 0.72))
        : THREE.MathUtils.lerp(widthApex, widthFootB, Math.pow((u - 0.55) / 0.45, 0.9))
    );

    for (let iv = 0; iv <= segsV; iv += 1) {
      const v = iv / segsV; // 0 inner edge -> 1 outer crest edge
      const vCentered = v - 0.5;
      const archBell = Math.sin(u * Math.PI);
      const idx = iu * rows + iv;

      pos.copy(pt)
        .addScaledVector(radial, vCentered * halfW * 1.15)
        .addScaledVector(side, Math.sin(v * Math.PI) * sunRadius * billow * archBell);

      positions[idx * 3] = pos.x;
      positions[idx * 3 + 1] = pos.y;
      positions[idx * 3 + 2] = pos.z;

      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;
    }
  }

  let k = 0;
  for (let iu = 0; iu < segsU; iu += 1) {
    for (let iv = 0; iv < segsV; iv += 1) {
      const a = iu * rows + iv;
      const b = (iu + 1) * rows + iv;
      const c = (iu + 1) * rows + (iv + 1);
      const d = iu * rows + (iv + 1);
      indices[k++] = a;
      indices[k++] = b;
      indices[k++] = d;
      indices[k++] = b;
      indices[k++] = c;
      indices[k++] = d;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds the iconic dark-crimson erupting prominence hood (10:30 o'clock on Sun
 * focus) with a bright white-orange erupting jet root, plus a smaller lower-right
 * crimson spur (5:30 o'clock) and companion magnetic loops on opposite limbs.
 */
function buildHeroProminenceSystem(sunRadius) {
  const group = new THREE.Group();
  group.name = 'SunProminenceLoops';
  const items = [];

  const createCurtainShader = ({ seed, intensity, isHero, isSpur }) =>
    new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uZoomMix: { value: 0.0 },
        uSeed: { value: seed },
        uIntensity: { value: intensity },
        uIsHero: { value: isHero ? 1.0 : 0.0 },
        uIsSpur: { value: isSpur ? 1.0 : 0.0 },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uSeed;
        uniform float uIsSpur;
        varying vec2 vUv;
        void main() {
          vUv = uv;
          vec3 p = position;
          // Open outward-waving flames sway gently at their free tips while staying rooted at u=0
          if (uIsSpur > 0.5) {
            float tipWeight = uv.x * uv.x;
            float wave = sin(uTime * 1.45 + uv.x * 5.2 + uSeed) * 0.24 * tipWeight;
            float flutter = cos(uTime * 2.15 - uv.x * 3.8 + uSeed * 0.7) * 0.14 * tipWeight;
            vec3 radial = normalize(position);
            vec3 side = normalize(cross(radial, vec3(0.17, 0.96, 0.22)));
            vec3 ortho = normalize(cross(radial, side));
            p += side * wave + ortho * flutter;
          }
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uZoomMix;
        uniform float uSeed;
        uniform float uIntensity;
        uniform float uIsHero;
        uniform float uIsSpur;

        varying vec2 vUv;

        ${GLSL_NOISE_2D}

        void main() {
          if (uZoomMix <= 0.005) discard;

          float u = vUv.x; // 0 bright erupting jet foot -> 1 curling return foot
          float v = vUv.y; // 0 inner curve edge -> 1 outer erupting hood edge

          // Surging plasma flowing from jet foot up through the sweeping crimson hood
          float t = uTime * (uIsHero > 0.5 ? 0.42 : 0.55);
          vec2 p = vec2(u * (uIsHero > 0.5 ? 5.8 : 4.2) - t, v * 4.5 + uSeed);
          float w = (fbm2D(p * 0.7 + vec2(0.0, t * 0.6)) - 0.5) * 0.42;
          float f1 = fbm2D(vec2(p.x + w, p.y));
          float f2 = noise2D(vec2(p.x * 2.4 - t * 0.8, p.y * 2.2 + w * 2.0));
          float wisps = clamp(f1 * 0.68 + f2 * 0.34, 0.0, 1.0);

          // Asymmetric lengthwise fade: tight bright foot at u=0, ragged dissolving hood at u=1
          float startFade = smoothstep(0.0, 0.12, u);
          float endFade = uIsSpur > 0.5
            ? smoothstep(0.96, 0.15, u)
            : smoothstep(0.98, 0.62, u);

          // Ragged wispy feathering strictly to 0.0 well inside mesh boundaries
          float edgeDist = abs(v - 0.5) * 2.0; // 0 centerline -> 1 edge
          float ragged = smoothstep(0.94, 0.14, edgeDist + (1.0 - wisps) * 0.50);

          // Internal hollow veil carving (slightly denser plasma curtain)
          float hollow = uIsHero > 0.5
            ? (1.0 - 0.34 * smoothstep(0.28, 0.72, sin(u * 3.14159265)) * (1.0 - wisps) * smoothstep(0.15, 0.45, edgeDist))
            : 1.0;

          // Bright thin inner plasma filaments threading the crimson curtain
          float veins = smoothstep(0.46, 0.88, wisps) * (0.72 + 0.38 * sin(u * 14.0 - uTime * 2.0 + v * 6.0));
          float density = smoothstep(0.10, 0.72, wisps + 0.24 * (1.0 - edgeDist));

          float alpha = min(1.0, startFade * endFade * ragged * hollow * density * uIntensity * uZoomMix);
          if (alpha < 0.005) discard;

          // Exact reference palette: blazing white-orange erupting jet -> rich dark-crimson hood!
          float jetHot = uIsHero > 0.5 ? smoothstep(0.36, 0.02, u) : smoothstep(0.42, 0.0, u) * 0.75;
          vec3 cDarkCrimson = vec3(0.58, 0.045, 0.006);
          vec3 cCrimson     = vec3(0.96, 0.14, 0.008);
          vec3 cFieryOrange = vec3(1.28, 0.42, 0.02);
          vec3 cJetCore     = vec3(1.56, 1.18, 0.44);

          vec3 col = mix(cDarkCrimson, cCrimson, smoothstep(0.15, 0.65, wisps));
          col = mix(col, cFieryOrange, veins * 0.55 + jetHot * 0.85);
          col = mix(col, cJetCore, jetHot * jetHot * (0.65 + 0.35 * wisps));

          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      toneMapped: false,
    });

  // Compute exact 10:30 o'clock upper-left limb frame matching selectBody('sun')
  // Exact normalized basis from _selOffset (-0.981, +0.113, -0.285)
  const camRight = new THREE.Vector3(-0.278, 0.0, 0.961).normalize();
  const camUp = new THREE.Vector3(0.105, 0.994, 0.031).normalize();
  const camBack = new THREE.Vector3(-0.955, 0.110, -0.277).normalize();

  const buildArchOnScreenBasis = (footA2D, footB2D, c1_2D, c2_2D, zBias = 0.0) => {
    const mk = ([rx, uy], rMul, zOff = zBias) =>
      new THREE.Vector3()
        .addScaledVector(camRight, rx)
        .addScaledVector(camUp, uy)
        .addScaledVector(camBack, zOff)
        .normalize()
        .multiplyScalar(sunRadius * rMul);

    return new THREE.CubicBezierCurve3(
      mk(footA2D.p, footA2D.r),
      mk(c1_2D.p, c1_2D.r),
      mk(c2_2D.p, c2_2D.r),
      mk(footB2D.p, footB2D.r),
    );
  };

  // --- 1. HERO Erupting Crimson-Red Prominence Curtain (~10:00 to 11:20 o'clock!) ---
  const heroCurveA = buildArchOnScreenBasis(
    { p: [-0.88, 0.44], r: 0.96 }, // Tight blazing jet foot at ~10 o'clock
    { p: [-0.52, 0.86], r: 0.97 }, // Curls back down into limb at ~11:15 o'clock
    { p: [-1.22, 0.72], r: 1.33 }, // Sweeps boldly out up-left
    { p: [-0.94, 1.06], r: 1.34 }, // Broad overarching crimson hood crest
    0.04,
  );
  const heroCurveB = buildArchOnScreenBasis(
    { p: [-0.86, 0.42], r: 0.96 },
    { p: [-0.54, 0.84], r: 0.97 },
    { p: [-1.18, 0.68], r: 1.29 },
    { p: [-0.88, 1.02], r: 1.30 },
    -0.06,
  );

  // Two layered sculpted veils give true volumetric depth to the hero crimson hood
  const heroSpecs = [
    { name: 'SunHeroProminenceOuter', curve: heroCurveA, widthFootA: 0.055, widthApex: 0.25, widthFootB: 0.16, billow: 0.05, intensity: 1.24, seed: 11.4 },
    { name: 'SunHeroProminenceInner', curve: heroCurveB, widthFootA: 0.038, widthApex: 0.16, widthFootB: 0.10, billow: -0.04, intensity: 1.02, seed: 47.9 },
  ];
  for (const hs of heroSpecs) {
    const geo = createProminenceCurtainGeometry({
      curve: hs.curve,
      sunRadius,
      segsU: 38,
      segsV: 12,
      widthFootA: hs.widthFootA,
      widthApex: hs.widthApex,
      widthFootB: hs.widthFootB,
      billow: hs.billow,
    });
    const mat = createCurtainShader({ seed: hs.seed, intensity: hs.intensity, isHero: true, isSpur: false });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = hs.name;
    mesh.renderOrder = 3;
    mesh.raycast = () => {};
    group.add(mesh);
    items.push({ mesh, geo, mat, baseIntensity: hs.intensity });
  }

  // Helper to place arches far apart at arbitrary 3D spherical lat/lon + random roll angle
  const buildSphericalArch = ({ lon, lat, span, apex, tilt, skew, isSpur = false }) => {
    const baseDir = new THREE.Vector3(
      Math.cos(lat) * Math.cos(lon),
      Math.sin(lat),
      Math.cos(lat) * Math.sin(lon),
    ).normalize();
    const refUp = new THREE.Vector3(0, 1, 0);
    const east = new THREE.Vector3().crossVectors(refUp, baseDir);
    if (east.lengthSq() < 0.001) east.set(1, 0, 0);
    east.normalize();
    const north = new THREE.Vector3().crossVectors(baseDir, east).normalize();
    const tangent = new THREE.Vector3()
      .addScaledVector(east, Math.cos(tilt))
      .addScaledVector(north, Math.sin(tilt))
      .normalize();
    const sideways = new THREE.Vector3().crossVectors(baseDir, tangent).normalize();

    const footR = sunRadius * 0.96;
    const apexR = sunRadius * apex;

    if (isSpur) {
      const pA = baseDir.clone().multiplyScalar(footR);
      const pTip = baseDir.clone().addScaledVector(tangent, span).addScaledVector(sideways, skew * 0.5).normalize().multiplyScalar(apexR);
      const c1 = baseDir.clone().addScaledVector(tangent, span * 0.42).normalize().multiplyScalar(sunRadius * (0.98 + (apex - 1.0) * 0.55));
      const c2 = baseDir.clone().addScaledVector(tangent, span * 0.78).addScaledVector(sideways, skew * 0.35).normalize().multiplyScalar(apexR * 0.98);
      return new THREE.CubicBezierCurve3(pA, c1, c2, pTip);
    }

    const pA = baseDir.clone().addScaledVector(tangent, -span).normalize().multiplyScalar(footR);
    const pB = baseDir.clone().addScaledVector(tangent, span * 0.92).normalize().multiplyScalar(footR);
    const c1 = baseDir.clone().addScaledVector(tangent, -span * (0.62 - skew * 0.3)).addScaledVector(sideways, skew * 0.22).normalize().multiplyScalar(apexR * 1.04);
    const c2 = baseDir.clone().addScaledVector(tangent, span * (0.60 + skew * 0.4)).addScaledVector(sideways, -skew * 0.18).normalize().multiplyScalar(apexR * 0.97);
    return new THREE.CubicBezierCurve3(pA, c1, c2, pB);
  };

  // --- 2. Widely Scattered 3D Prominences (far apart across the entire sphere, varied angles & sizes) ---
  const extraArches = [
    {
      // Tiny sharp crimson spur — far south-front-right hemisphere
      name: 'SunLowerRightSpur',
      sph: { lon: 5.58, lat: -0.62, span: 0.20, apex: 1.15, tilt: -0.95, skew: 0.24, isSpur: true },
      segsU: 16,
      segsV: 6,
      widthFootA: 0.062,
      widthApex: 0.044,
      widthFootB: 0.016,
      billow: 0.014,
      intensity: 0.94,
      seed: 73.2,
      isHero: false,
      isSpur: true,
    },
    {
      // Medium low broad bridge — far lower-east hemisphere
      name: 'SunProminenceEastLow',
      sph: { lon: 0.72, lat: -0.78, span: 0.28, apex: 1.18, tilt: -0.82, skew: 0.18 },
      segsU: 28,
      segsV: 9,
      widthFootA: 0.042,
      widthApex: 0.145,
      widthFootB: 0.092,
      billow: 0.032,
      intensity: 1.02,
      seed: 105.4,
      isHero: false,
      isSpur: false,
    },
    {
      // Small waving outburst — far upper-back-west near north pole (waves out, does not loop back)
      name: 'SunProminenceTopCompact',
      sph: { lon: 4.62, lat: 0.96, span: 0.34, apex: 1.20, tilt: 0.94, skew: -0.26, isSpur: true },
      segsU: 24,
      segsV: 8,
      widthFootA: 0.056,
      widthApex: 0.072,
      widthFootB: 0.018,
      billow: -0.024,
      intensity: 1.04,
      seed: 132.1,
      isHero: false,
      isSpur: true,
    },
    {
      // Large opposite-side waving flare streamer — deep rear-right-lower quadrant (open plume)
      name: 'SunProminenceRearLarge',
      sph: { lon: 2.65, lat: -0.38, span: 0.56, apex: 1.38, tilt: 1.18, skew: 0.38, isSpur: true },
      segsU: 34,
      segsV: 11,
      widthFootA: 0.088,
      widthApex: 0.145,
      widthFootB: 0.024,
      billow: 0.052,
      intensity: 1.22,
      seed: 159.8,
      isHero: true,
      isSpur: true,
    },
  ];

  for (const spec of extraArches) {
    const curve = buildSphericalArch(spec.sph);
    const geo = createProminenceCurtainGeometry({
      curve,
      sunRadius,
      segsU: spec.segsU,
      segsV: spec.segsV,
      widthFootA: spec.widthFootA,
      widthApex: spec.widthApex,
      widthFootB: spec.widthFootB,
      billow: spec.billow,
    });
    const mat = createCurtainShader({
      seed: spec.seed,
      intensity: spec.intensity,
      isHero: spec.isHero,
      isSpur: spec.isSpur,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = spec.name;
    mesh.renderOrder = 3;
    mesh.raycast = () => {};
    group.add(mesh);
    items.push({ mesh, geo, mat, baseIntensity: spec.intensity });
  }

  return { group, items };
}

/**
 * Builds the exact reference-matched Sun on a razor-smooth 64x64 sphere:
 * - Luminous golden-amber disc, blinding white-yellow flare cores, inverted
 *   bright incandescent yellow-white limb ring (NO dark muddy limb!)
 * - Asymmetric fiery orange-amber corona halo + soft rusty-amber space wash
 * - Sculpted erupting crimson-red hero prominence curtain at ~10:30 o'clock
 * - Rolling 2-octave domain-warped boiling plasma waves when zoomed in
 */
export function buildEnhancedSun(sunData, sunSphereGeo, { loadRealTexture, anisotropy }) {
  const group = new THREE.Group();
  group.name = 'SunSystem';
  group.userData.bodyId = sunData.id;

  const worldPos = new THREE.Vector3(0, 0, 0);

  // -------------------------------------------------------------------------
  // 1. Photosphere — Exact Reference Color Temp, Flare Cores & Bright Rim
  // -------------------------------------------------------------------------
  const surfaceMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uDriftTime: { value: 0 },
      uZoomMix: { value: 0.0 },
      uWaveStrength: { value: 0.0 },
      uUvDrift: { value: 0.0 },
      uDetail: { value: 0.78 },
      uMap: { value: null },
      uHasMap: { value: 0.0 },
      // Exact reference palette: denser tangerine valleys -> molten amber -> gold -> blinding cream-white flares
      uColValley: { value: new THREE.Vector3(0.86, 0.21, 0.008) },
      uColMid: { value: new THREE.Vector3(1.12, 0.52, 0.032) },
      uColBright: { value: new THREE.Vector3(1.26, 0.84, 0.12) },
      uColFlare: { value: new THREE.Vector3(1.56, 1.48, 0.94) },
      uLimbWarm: { value: new THREE.Vector3(1.32, 0.68, 0.07) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      varying vec3 vLocalDir;

      void main() {
        // ZERO vertex displacement: razor-smooth circular silhouette
        vUv = uv;
        vLocalDir = normalize(position);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uDriftTime;
      uniform float uZoomMix;
      uniform float uWaveStrength;
      uniform float uUvDrift;
      uniform float uDetail;
      uniform sampler2D uMap;
      uniform float uHasMap;

      uniform vec3 uColValley;
      uniform vec3 uColMid;
      uniform vec3 uColBright;
      uniform vec3 uColFlare;
      uniform vec3 uLimbWarm;

      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      varying vec3 vLocalDir;

      ${GLSL_NOISE_3D}

      vec3 liftSrgb(vec3 lin) {
        return pow(max(lin, vec3(0.0001)), vec3(0.4545));
      }

      // Seamless 3-axis triplanar sample: eliminates 100% of North/South pole pinching & seams!
      vec3 sampleTriplanar(sampler2D tex, vec3 dir, float scale, vec2 drift) {
        vec3 n = abs(normalize(dir));
        vec3 w = pow(n, vec3(4.0));
        w /= max(w.x + w.y + w.z, 0.0001);

        vec2 uvX = fract(dir.zy * scale + drift + vec2(0.17, 0.31));
        vec2 uvY = fract(dir.xz * scale + drift * 0.85 + vec2(0.43, 0.23));
        vec2 uvZ = fract(dir.xy * scale + drift * 1.1 + vec2(0.67, 0.59));

        // Clamp strictly away from wrap seams slightly on Y while repeating smoothly
        vec3 cx = liftSrgb(texture2D(tex, uvX).rgb);
        vec3 cy = liftSrgb(texture2D(tex, uvY).rgb);
        vec3 cz = liftSrgb(texture2D(tex, uvZ).rgb);
        return cx * w.x + cy * w.y + cz * w.z;
      }

      void main() {
        vec3 nV = normalize(vNormalView);
        vec3 vD = normalize(vViewDir);
        vec3 d3 = normalize(vLocalDir);
        float ndv = clamp(dot(nV, vD), 0.0, 1.0);

        float wAmp = uWaveStrength;
        float tFlow = uDriftTime;

        // Pure 3D domain-warped FBM fluid plasma advection (ZERO polar spokes or seam!)
        vec3 p3 = d3 * 4.2;
        vec3 q3 = vec3(
          fbm3D(p3 + vec3(tFlow * 0.14, -tFlow * 0.09, 0.0)),
          fbm3D(p3 + vec3(5.2 - tFlow * 0.11, 1.3 + tFlow * 0.13, 2.7)),
          fbm3D(p3 + vec3(-3.1, 4.4 - tFlow * 0.10, tFlow * 0.12))
        );
        vec3 r3 = vec3(
          fbm3D(p3 + 1.8 * q3 + vec3(1.7 + tFlow * 0.16, 0.0, -tFlow * 0.12)),
          fbm3D(p3 + 1.8 * q3 + vec3(-2.4, 3.1 - tFlow * 0.14, tFlow * 0.15)),
          fbm3D(p3 + 1.8 * q3 + vec3(0.9 - tFlow * 0.13, -1.8, 2.2 + tFlow * 0.14))
        );

        vec3 swirl3 = (r3 - 0.5) * 0.18 * wAmp;
        vec3 warpedDirA = normalize(d3 + swirl3);
        vec3 warpedDirB = normalize(d3 - swirl3 * 1.15);

        vec2 driftA = vec2(tFlow * 0.015, tFlow * 0.004) * uUvDrift;
        vec2 driftB = vec2(-tFlow * 0.020, -tFlow * 0.006) * uUvDrift;

        // Uniform 3D sizzling supergranulation across equator AND both poles
        float microGran = fbm3D(warpedDirA * 17.0 + vec3(tFlow * 0.08, -tFlow * 0.06, tFlow * 0.05));
        float waveRipple = smoothstep(0.28, 0.80, (r3.x + r3.y + r3.z) * 0.333) * 0.16 * wAmp;

        float lum;
        vec3 baseRef = vec3(1.0);
        if (uHasMap > 0.5) {
          vec3 texA = sampleTriplanar(uMap, warpedDirA, 0.56, driftA);
          vec3 texB = sampleTriplanar(uMap, warpedDirB, 1.12, driftB);
          // Subtle unsharp contrast boost without polar artifacts
          float lumA = dot(texA, vec3(0.36, 0.50, 0.14));
          float lumB = dot(texB, vec3(0.36, 0.50, 0.14));
          baseRef = mix(texA, texB, 0.25 + 0.15 * wAmp);

          float combined = mix(lumA, lumA * 0.64 + lumB * 0.36, 0.32 + 0.68 * wAmp);
          combined += (microGran - 0.5) * 0.26 + waveRipple;
          lum = clamp(pow(max(smoothstep(0.10, 0.90, combined), 0.0001), 0.78), 0.0, 1.0);
        } else {
          float g = fbm3D(warpedDirA * 6.5);
          lum = clamp(g * 0.68 + microGran * 0.38, 0.0, 1.0);
        }

        // Vivid fiery tangerine valleys -> molten amber -> golden yellow -> blinding white-yellow flares
        vec3 col = mix(uColValley, uColMid, smoothstep(0.02, 0.38, lum));
        col = mix(col, uColBright, smoothstep(0.36, 0.72, lum));
        col = mix(col, uColFlare, smoothstep(0.72, 0.97, lum));

        // Soft bloom on active flare knots (matches reference bright central/right flare patches!)
        float flareKnot = pow(max(smoothstep(0.62, 0.94, lum), 0.0001), 1.5);
        col += vec3(0.45, 0.42, 0.22) * flareKnot;

        // Stronger authentic lifted SDO texture presence for a denser, less transparent surface
        col = mix(col, baseRef * vec3(1.20, 0.98, 0.50), 0.26);

        // Seamless warm limb profile merging straight into the corona (zero dark outline!)
        float limbProfile = mix(0.96, 1.08, pow(max(ndv, 0.0001), 0.36));
        col *= limbProfile;

        // Soft exponential limb warmth (strictly monotonic, no Fresnel band spike)
        float softLimbWarmth = exp(-ndv * 2.8) * (0.08 + 0.14 * uZoomMix);
        col = mix(col, uLimbWarm, softLimbWarmth);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
    transparent: false,
    depthWrite: true,
    toneMapped: false,
  });

  let primaryLoaded = false;
  const applyPrimary = (loaded) => {
    if (primaryLoaded) return;
    primaryLoaded = true;
    surfaceMat.uniforms.uMap.value = loaded;
    surfaceMat.uniforms.uHasMap.value = 1.0;
  };
  loadRealTexture(NASA_SDO_PRIMARY, { srgb: true, repeatX: true, anisotropy }, applyPrimary);
  loadRealTexture(PUBLIC_SUN_2K, { srgb: true, repeatX: true, anisotropy }, (loaded) => {
    if (surfaceMat.uniforms.uHasMap.value < 0.5) {
      surfaceMat.uniforms.uMap.value = loaded;
      surfaceMat.uniforms.uHasMap.value = 1.0;
    }
  });
  if (sunData.textureUrl) {
    loadRealTexture(sunData.textureUrl, { srgb: true, repeatX: true, anisotropy }, (loaded) => {
      if (surfaceMat.uniforms.uHasMap.value < 0.5) {
        surfaceMat.uniforms.uMap.value = loaded;
        surfaceMat.uniforms.uHasMap.value = 1.0;
      }
    });
  }

  const mesh = new THREE.Mesh(sunSphereGeo, surfaceMat);
  mesh.name = 'Sun';
  mesh.scale.setScalar(sunData.radius);
  mesh.rotation.z = THREE.MathUtils.degToRad(sunData.axialTiltDeg);
  mesh.userData.bodyId = sunData.id;
  group.add(mesh);

  // -------------------------------------------------------------------------
  // 2. Asymmetric Outer Corona Halo (BackSide, 1.42 * R)
  //    Warm golden-orange hugging the rim + fiery active-region limb knots!
  // -------------------------------------------------------------------------
  const coronaRadius = sunData.radius * CORONA_HALO_SCALE;
  const coronaMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uZoomMix: { value: 0.0 },
      uOpacity: { value: 0.78 },
      uSunWorldPos: { value: worldPos.clone() },
      uSunRadius: { value: sunData.radius },
      uHaloRadius: { value: coronaRadius },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vLocalDir;

      void main() {
        vLocalDir = normalize(position);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uZoomMix;
      uniform float uOpacity;
      uniform vec3 uSunWorldPos;
      uniform float uSunRadius;
      uniform float uHaloRadius;

      varying vec3 vWorldPos;
      varying vec3 vLocalDir;

      ${GLSL_NOISE_3D}

      void main() {
        if (uZoomMix <= 0.005) discard;

        vec3 rayDir = normalize(vWorldPos - cameraPosition);
        vec3 oc = uSunWorldPos - cameraPosition;
        float b = length(cross(oc, rayDir));

        float h = (b - uSunRadius) / max(0.001, (uHaloRadius - uSunRadius));
        if (h < -0.05 || h > 0.98) discard;

        // Strictly monotonic exponential glow PEAKED right at h = 0.0 (NO black ring gap!)
        float hc = max(h, 0.0);
        float outerFeather = smoothstep(0.95, 0.28, hc);
        float radialExp = exp(-hc * 4.2);

        // Animated 3D FBM coronal plumes softly feather to 0.0 well inside shell boundary
        vec3 dir = normalize(vLocalDir);
        float t = uTime * 0.25;
        float n1 = fbm3D(dir * 4.8 + vec3(0.0, t, -t * 0.6));
        float n2 = fbm3D(dir * 10.5 - vec3(t * 0.7, -t * 0.4, 2.3));
        float knots = smoothstep(0.28, 0.86, n1 * 0.7 + n2 * 0.45);
        float flareExt = exp(-hc * mix(4.0, 2.1, knots)) * knots * 0.44;

        float alpha = (radialExp * 0.92 + flareExt) * outerFeather * uOpacity * uZoomMix;
        if (alpha < 0.004) discard;

        // Pure golden-orange -> fiery tangerine -> deep ember-red (ZERO greenish-yellow tint!)
        vec3 cRim   = vec3(1.36, 0.68, 0.06);
        vec3 cMid   = vec3(1.22, 0.40, 0.02);
        vec3 cOuter = vec3(0.82, 0.15, 0.008);
        vec3 col = mix(cRim, cMid, smoothstep(0.0, 0.34, hc));
        col = mix(col, cOuter, smoothstep(0.32, 0.86, hc));

        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
    side: THREE.BackSide,
    toneMapped: false,
  });

  const coronaHaloMesh = new THREE.Mesh(sunSphereGeo, coronaMat);
  coronaHaloMesh.name = 'SunCoronaHalo';
  coronaHaloMesh.scale.setScalar(coronaRadius);
  coronaHaloMesh.rotation.z = THREE.MathUtils.degToRad(sunData.axialTiltDeg);
  coronaHaloMesh.renderOrder = 2;
  coronaHaloMesh.visible = false;
  coronaHaloMesh.raycast = () => {};
  group.add(coronaHaloMesh);

  // -------------------------------------------------------------------------
  // 3. Subtle Warm Rusty-Amber Space Wash (BackSide, 2.15 * R)
  // -------------------------------------------------------------------------
  const washRadius = sunData.radius * HEAT_WASH_SCALE;
  const heatWashMat = new THREE.ShaderMaterial({
    uniforms: {
      uZoomMix: { value: 0.0 },
      uMaxAlpha: { value: 0.14 },
      uSunWorldPos: { value: worldPos.clone() },
      uSunRadius: { value: sunData.radius },
      uWashRadius: { value: washRadius },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uZoomMix;
      uniform float uMaxAlpha;
      uniform vec3 uSunWorldPos;
      uniform float uSunRadius;
      uniform float uWashRadius;

      varying vec3 vWorldPos;

      void main() {
        if (uZoomMix <= 0.005) discard;

        vec3 rayDir = normalize(vWorldPos - cameraPosition);
        vec3 oc = uSunWorldPos - cameraPosition;
        float b = length(cross(oc, rayDir));

        float h = (b - uSunRadius) / max(0.001, (uWashRadius - uSunRadius));
        if (h < -0.05 || h > 0.98) discard;

        float hc = max(h, 0.0);
        float softDecay = exp(-hc * 3.4) * smoothstep(0.95, 0.20, hc);
        float alpha = softDecay * uMaxAlpha * uZoomMix;
        if (alpha < 0.003) discard;

        vec3 col = mix(vec3(1.22, 0.48, 0.04), vec3(0.76, 0.18, 0.01), smoothstep(0.0, 0.72, hc));
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
    side: THREE.BackSide,
    toneMapped: false,
  });

  const heatWashMesh = new THREE.Mesh(sunSphereGeo, heatWashMat);
  heatWashMesh.name = 'SunHeatWash';
  heatWashMesh.scale.setScalar(washRadius);
  heatWashMesh.renderOrder = 1;
  heatWashMesh.visible = false;
  heatWashMesh.raycast = () => {};
  group.add(heatWashMesh);

  // -------------------------------------------------------------------------
  // 4. Hero Erupting Crimson-Red Prominence Curtain & Companion Loops
  // -------------------------------------------------------------------------
  const flameGroup = new THREE.Group();
  flameGroup.name = 'SunFlameGroup';
  flameGroup.visible = false;
  const prominenceSystem = buildHeroProminenceSystem(sunData.radius);
  flameGroup.add(prominenceSystem.group);
  group.add(flameGroup);

  // Warm solar cream sunlight (decay = 0 keeps outer planets crisp & naturally lit)
  const sunLight = new THREE.PointLight(0xfff0cc, 2.95, 0, 0);
  sunLight.name = 'SunPointLight';
  group.add(sunLight);

  // uZoomMix = 1.0 close up (<= 18.6u), ~0.94 when clicking Sun (26u), 0.0 at overview (>= 74.4u)
  const lodNear = sunData.radius * 3.0;
  const lodFar = sunData.radius * 12.0;
  let lastShaderTime = 0;
  let driftTime = 0;
  let lastZoomMix = 0;

  return {
    data: sunData,
    group,
    mesh,
    surfaceMat,
    coronaHaloMesh,
    coronaMat,
    heatWashMesh,
    heatWashMat,
    flameGroup,
    prominenceSystem,
    light: sunLight,
    worldPos,
    velocity: new THREE.Vector3(),
    simMass: sunData.simMass,
    getZoomFactor: () => lastZoomMix,
    setQuality(isCinema) {
      surfaceMat.uniforms.uDetail.value = isCinema ? 1.0 : 0.72;
      coronaMat.uniforms.uOpacity.value = isCinema ? 0.86 : 0.74;
      heatWashMat.uniforms.uMaxAlpha.value = isCinema ? 0.15 : 0.12;
      for (let i = 0; i < prominenceSystem.items.length; i += 1) {
        const it = prominenceSystem.items[i];
        it.mat.uniforms.uIntensity.value = it.baseIntensity * (isCinema ? 1.06 : 0.95);
      }
    },
    updateFx(shaderTime, _cameraQuat, cameraPos) {
      const dt = lastShaderTime > 0 ? Math.min(0.05, Math.max(0.0, shaderTime - lastShaderTime)) : 0;
      lastShaderTime = shaderTime;

      let zoomMix = 0.0;
      if (cameraPos) {
        const dist = cameraPos.distanceTo(worldPos);
        zoomMix = 1.0 - THREE.MathUtils.smoothstep(dist, lodNear, lodFar);
      }
      lastZoomMix = zoomMix;

      const isZoomed = zoomMix > 0.02;
      const activeFactor = isZoomed ? zoomMix : 0.0;

      if (isZoomed) {
        driftTime += dt * activeFactor;
      }

      surfaceMat.uniforms.uTime.value = shaderTime;
      surfaceMat.uniforms.uDriftTime.value = driftTime;
      surfaceMat.uniforms.uZoomMix.value = activeFactor;
      surfaceMat.uniforms.uWaveStrength.value = activeFactor;
      surfaceMat.uniforms.uUvDrift.value = activeFactor;

      coronaHaloMesh.visible = isZoomed;
      heatWashMesh.visible = isZoomed;
      flameGroup.visible = isZoomed;

      if (isZoomed) {
        coronaMat.uniforms.uTime.value = shaderTime;
        coronaMat.uniforms.uZoomMix.value = activeFactor;
        coronaMat.uniforms.uSunWorldPos.value.copy(worldPos);
        coronaHaloMesh.rotation.y = mesh.rotation.y * 0.25;

        heatWashMat.uniforms.uZoomMix.value = activeFactor;
        heatWashMat.uniforms.uSunWorldPos.value.copy(worldPos);

        // Keep hero erupting curtain anchored faithfully near the 10:30 o'clock limb
        for (let i = 0; i < prominenceSystem.items.length; i += 1) {
          const it = prominenceSystem.items[i];
          it.mat.uniforms.uTime.value = shaderTime;
          it.mat.uniforms.uZoomMix.value = activeFactor;
        }
      } else {
        coronaMat.uniforms.uZoomMix.value = 0.0;
        heatWashMat.uniforms.uZoomMix.value = 0.0;
        for (let i = 0; i < prominenceSystem.items.length; i += 1) {
          prominenceSystem.items[i].mat.uniforms.uZoomMix.value = 0.0;
        }
      }
    },
    dispose() {
      surfaceMat.dispose();
      coronaMat.dispose();
      heatWashMat.dispose();
      for (let i = 0; i < prominenceSystem.items.length; i += 1) {
        prominenceSystem.items[i].geo.dispose();
        prominenceSystem.items[i].mat.dispose();
      }
    },
  };
}
