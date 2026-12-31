/**
 * 3D Solar System Explorer — High-Graphics Performance-First Engine
 *
 * Designed to look breathtaking while staying smooth on integrated GPUs:
 * - Renderer DPR capped at Math.min(window.devicePixelRatio, 1.5).
 * - Zero post-processing passes & zero shadow maps.
 * - Procedural GLSL Milky Way nebula sky dome (1 draw call).
 * - Animated 3D-noise solar photosphere, prominence corona shell, radial halos,
 *   and anamorphic lens flare streak.
 * - 1024x512 hero planetary textures, bump maps, Earth specular oceans,
 *   separate rotating cloud deck, and night-side golden city lights.
 * - Saturn & Uranus radial rings with analytical ray-sphere planet shadow +
 *   subtle solar forward-scatter glow.
 * - Twinkling 3,000-star InstancedMesh, 1,600-rock InstancedMesh asteroid belt,
 *   750 drifting stardust motes, Halley-style Comet with live solar-wind ion
 *   tail, and occasional shooting meteors.
 * - Smooth click-to-zoom follow camera, trailing glow orbit arcs, quick-jump
 *   planet dock, speed slider, and info HUD — with clean Day 2 hooks.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  SKY_TEXTURE_URL,
  SUN_DATA,
  PLANETS_DATA,
  COMET_DATA,
  ASTEROID_BELT_CONFIG,
  KUIPER_BELT_CONFIG,
  STARFIELD_CONFIG,
  DUST_CONFIG,
  CAMERA_CONFIG,
} from './data/bodies.js';
import {
  getBodyTextures,
  createRingTexture,
  createSoftDotTexture,
  createNebulaSkyTexture,
  loadRealTexture,
  loadRoughnessFromSpecular,
  disposeTextureCache,
} from './textures.js';
import { createAmbientAudio } from './audio.js';
import {
  buildEclipticGrid,
  buildAuRulers,
  buildSupernovaShockwave,
  disposeObjectTree,
} from './overlays.js';
import { buildEnhancedSun } from './solarFx.js';
import {
  BLACK_HOLE_DATA,
  buildGargantuaBlackHole,
  buildSolarTidalStream,
} from './blackHoleFx.js';
import { buildDualTailComet } from './cometFx.js';
import {
  buildSpiralGalaxy,
  buildDistantComets,
  buildShootingStars,
} from './deepSpaceFx.js';
import { createEarthTileOverlay } from './earthTiles.js';

// ---------------------------------------------------------------------------
// Deterministic Helpers
// ---------------------------------------------------------------------------

function createSeededRng(seed = 0x51a7b317) {
  let s = seed >>> 0;
  return () => {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function getCappedPixelRatio(maxCap = 1.5) {
  return Math.min(window.devicePixelRatio || 1, maxCap);
}

// Reusable 3D hash + value noise GLSL snippet shared by Nebula & Sun shaders
const GLSL_NOISE_3D = /* glsl */ `
  float hash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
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
      p = p * 2.08 + vec3(17.1, 31.7, 11.3);
      a *= 0.48;
    }
    return v;
  }
`;

// ---------------------------------------------------------------------------
// Zoom-Adaptive Micro-Detail Shader (Vector-Sharp Close-Ups)
// ---------------------------------------------------------------------------

/**
 * Injects scale-independent procedural micro-detail harmonics into a standard
 * PBR material. Fades in smoothly only when the camera zooms close to a body,
 * keeping close-up surfaces crisp without softening distant views or causing
 * pixelated texel blocks.
 */
function attachSharpDetailShader(material, strength = 0.08) {
  if (!strength || strength <= 0) return;
  material.customProgramCacheKey = () => `sharp-detail-${strength.toFixed(3)}`;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uDetailStrength = { value: strength };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vDetailDir;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         vDetailDir = normalize(position);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         uniform float uDetailStrength;
         varying vec3 vDetailDir;`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
         float _camDist = length(vViewPosition);
         float _closeBoost = smoothstep(7.5, 1.05, _camDist);
         if (_closeBoost > 0.002) {
           // Multi-scale 3D micro-terrain harmonics + directional slope relief (crisp at extreme zoom)
           vec3 _p = vDetailDir;
           float _f1 = sin(_p.x * 131.0 + _p.z * 79.0) * sin(_p.y * 149.0 - _p.x * 61.0);
           float _f2 = sin(_p.x * 317.0 + _p.z * 263.0) * cos(_p.y * 293.0 - _p.x * 227.0);
           float _f3 = sin(_p.y * 673.0 + _p.x * 587.0) * cos(_p.z * 619.0 + _p.y * 491.0);
           float _f4 = sin(_p.x * 1361.0 - _p.y * 1187.0) * cos(_p.z * 1277.0 + _p.x * 1093.0);
           float _ridge = abs(_f2) * 0.42 + abs(_f3) * 0.34 + _f4 * 0.24;
           float _microH = (_f1 * 0.28 + _f2 * 0.28 + _f3 * 0.24 + _f4 * 0.20);
           float _grain = (_microH * 0.72 + (_ridge - 0.35) * 0.52) * uDetailStrength * _closeBoost;
           // Fake subtle 3D sunlit facet relief using screen-space height derivative
           float _slope = clamp((dFdx(_microH) + dFdy(_microH)) * 2.4, -0.35, 0.35) * uDetailStrength * _closeBoost * 2.2;
           diffuseColor.rgb *= (1.0 + _grain + _slope);
         }`,
      );
  };
}

// ---------------------------------------------------------------------------
// Real 2K Milky Way Panorama Sky Dome (with Instant Procedural Fallback)
// ---------------------------------------------------------------------------

function buildNebulaSkyDome(anisotropy) {
  const geo = new THREE.SphereGeometry(920, 48, 28);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: createNebulaSkyTexture(Math.min(anisotropy, 4)) },
      uHasRealMap: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vDir;
      void main() {
        vUv = uv;
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform float uHasRealMap;
      varying vec2 vUv;
      varying vec3 vDir;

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
        return mix(
          mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
          mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
          f.z
        );
      }

      float fbm3D(vec3 p) {
        float v = 0.0;
        float a = 0.54;
        for (int i = 0; i < 4; i++) {
          v += a * noise3D(p);
          p = p * 2.05 + vec3(7.3, -4.1, 3.7);
          a *= 0.48;
        }
        return v;
      }

      void main() {
        // Ultra-smooth 3D unit-direction FBM nebula (ZERO JPEG macroblocks or UV seams!)
        vec3 d = normalize(vDir);
        float plane = abs(d.x * 0.28 + d.y * 0.89 - d.z * 0.36);
        float band = exp(-plane * plane * 11.5);
        float wide = exp(-plane * plane * 3.0);

        float f1 = fbm3D(d * 3.4);
        float f2 = fbm3D(d * 6.8 + vec3(2.4, -1.7, 5.1));
        float dust = 1.0 - smoothstep(0.46, 0.78, f2) * exp(-plane * plane * 34.0) * 0.55;

        vec3 col = vec3(0.006, 0.011, 0.026);
        col += vec3(0.018, 0.044, 0.098) * wide * (0.35 + 0.75 * f1);
        col += vec3(0.045, 0.022, 0.072) * band * smoothstep(0.36, 0.82, f2) * 0.55;
        col += vec3(0.068, 0.042, 0.024) * exp(-plane * plane * 24.0) * smoothstep(0.42, 0.88, f1) * 0.42;
        col *= dust;

        if (uHasRealMap > 0.5) {
          vec3 realTex = texture2D(uMap, vUv).rgb;
          // Lift gently and suppress near-black JPEG compression macroblocks
          vec3 cleanTex = smoothstep(vec3(0.025), vec3(0.95), realTex) * vec3(0.76, 0.86, 1.08);
          col = col * 0.68 + cleanTex * 0.78;
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });

  if (SKY_TEXTURE_URL) {
    loadRealTexture(SKY_TEXTURE_URL, { srgb: true, repeatX: true, anisotropy }, (loaded) => {
      mat.uniforms.uMap.value = loaded;
      mat.uniforms.uHasRealMap.value = 1.0;
    });
  }

  const dome = new THREE.Mesh(geo, mat);
  dome.name = 'NebulaSkyDome';
  dome.frustumCulled = false;
  dome.renderOrder = -10;
  return dome;
}

// (Sun shader, coronal rays, and 3D prominence loops live in ./solarFx.js)

// ---------------------------------------------------------------------------
// Atmosphere, Night Lights, Ring Shadow & Trailing Orbit Shaders
// ---------------------------------------------------------------------------

function createRadialRingGeometry(innerRadius, outerRadius, thetaSegments) {
  const geo = new THREE.RingGeometry(innerRadius, outerRadius, thetaSegments, 1);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const span = outerRadius - innerRadius;

  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const r = Math.sqrt(x * x + y * y);
    uv.setXY(i, (r - innerRadius) / span, 0.5);
  }

  geo.rotateX(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

function createAtmosphereMaterial(config, sunPosRef) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(config.color) },
      uSunPos: { value: sunPosRef },
      uIntensity: { value: config.intensity },
      uPower: { value: config.power },
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vec4 mvPosition = viewMatrix * worldPos;
        vWorldPos = worldPos.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vNormalView = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPosition.xyz);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec3 uSunPos;
      uniform float uIntensity;
      uniform float uPower;

      varying vec3 vNormalView;
      varying vec3 vViewDir;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        // Sharp FrontSide grazing-angle Fresnel rim strictly hugging the sunlit limb
        float ndv = max(dot(normalize(vNormalView), normalize(vViewDir)), 0.0);
        float rim = pow(1.0 - ndv, uPower);
        vec3 sunDir = normalize(uSunPos - vWorldPos);
        float sunDot = dot(normalize(vWorldNormal), sunDir);
        float dayFactor = smoothstep(0.05, 0.55, sunDot);
        float alpha = min(0.25, rim * uIntensity * dayFactor);
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(uColor, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side: THREE.FrontSide,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  });
}

function createEarthNightLightsMaterial(nightMap, sunPosRef) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: nightMap },
      uCloudMap: { value: null },
      uHasClouds: { value: 0.0 },
      uSunPos: { value: sunPosRef },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform sampler2D uCloudMap;
      uniform float uHasClouds;
      uniform vec3 uSunPos;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vec3 n = normalize(vWorldNormal);
        vec3 sunDir = normalize(uSunPos - vWorldPos);
        float ndl = dot(n, sunDir);

        // Subtle warm-to-indigo twilight glow right along the dynamic solar terminator
        float twilight = exp(-pow((ndl + 0.02) / 0.11, 2.0));
        vec3 twilightCol = mix(vec3(0.08, 0.14, 0.34), vec3(0.62, 0.28, 0.10), smoothstep(-0.12, 0.08, ndl)) * twilight * 0.24;

        vec4 lights = texture2D(uMap, vUv);
        float mask = max(max(lights.r, lights.g), lights.b);

        // Smooth terminator mask: strictly off on dayside (ndl >= 0.06), natural rise into night
        float nightMask = smoothstep(0.06, -0.26, ndl);

        // Attenuate city glow gently beneath dense cloud decks when cloud texture is loaded
        float cloudAtten = 1.0;
        if (uHasClouds > 0.5) {
          float cloudVal = texture2D(uCloudMap, vUv).r;
          cloudAtten = 1.0 - smoothstep(0.28, 0.88, cloudVal) * 0.52;
        }

        float intensity = pow(max(mask, 0.0), 0.9) * nightMask * cloudAtten * 1.48;
        vec3 cityCol = mix(lights.rgb, vec3(1.0, 0.82, 0.46), 0.32) * intensity;

        vec3 finalCol = cityCol + twilightCol;
        float finalAlpha = clamp(intensity + twilight * 0.22, 0.0, 1.0);
        if (finalAlpha < 0.012) discard;

        gl_FragColor = vec4(finalCol, finalAlpha);
      }
    `,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
}

function createRingMaterial(ringMap, planetPosRef, sunPosRef, planetRadius, opacity) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: ringMap },
      uPlanetPos: { value: planetPosRef },
      uSunPos: { value: sunPosRef },
      uPlanetRadius: { value: planetRadius },
      uOpacity: { value: opacity },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform vec3 uPlanetPos;
      uniform vec3 uSunPos;
      uniform float uPlanetRadius;
      uniform float uOpacity;

      varying vec2 vUv;
      varying vec3 vWorldPos;

      void main() {
        vec4 texel = texture2D(uMap, vUv);
        if (texel.a < 0.015) discard;

        vec3 toSun = normalize(uSunPos - vWorldPos);
        vec3 toPlanet = uPlanetPos - vWorldPos;
        float proj = dot(toPlanet, toSun);

        float shadow = 1.0;
        if (proj > 0.0) {
          vec3 closest = vWorldPos + toSun * proj;
          float distToAxis = length(closest - uPlanetPos);
          shadow = smoothstep(uPlanetRadius * 0.94, uPlanetRadius * 1.05, distToAxis);
        }

        // Subtle forward-scatter glow when ring sits between camera and Sun
        vec3 toCam = normalize(cameraPosition - vWorldPos);
        float scatter = pow(max(dot(-toSun, toCam), 0.0), 3.0) * 0.35;
        float lightFactor = mix(0.14, 1.15 + scatter, shadow);

        gl_FragColor = vec4(texel.rgb * lightFactor, texel.a * uOpacity);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
  });
}

/**
 * Orbit guide ring with a bright trailing wake right behind the planet.
 */
function createGlowingOrbitLine(radius, colorHex, initialAngle, segments = 160) {
  const positions = new Float32Array(segments * 3);
  const angles = new Float32Array(segments);

  for (let i = 0; i < segments; i += 1) {
    const theta = (i / segments) * Math.PI * 2;
    positions[i * 3] = Math.cos(theta) * radius;
    positions[i * 3 + 1] = 0;
    positions[i * 3 + 2] = Math.sin(theta) * radius;
    angles[i] = theta;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aAngle', new THREE.BufferAttribute(angles, 1));

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uPlanetAngle: { value: initialAngle },
      uHighlight: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      attribute float aAngle;
      uniform float uPlanetAngle;
      varying float vAlpha;

      void main() {
        float diff = mod(uPlanetAngle - aAngle + 62.831853, 6.2831853);
        // Smoothly fade right at planet center so orbit line never pierces rings/globes
        float planetFade = smoothstep(0.04, 0.22, diff) * smoothstep(0.02, 0.14, 6.2831853 - diff);
        float trail = exp(-diff * 2.15) * step(diff, 3.8);
        vAlpha = (0.09 + trail * 0.34) * planetFade;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uHighlight;
      varying float vAlpha;

      void main() {
        gl_FragColor = vec4(uColor * (0.85 + vAlpha * 0.25), min(0.82, vAlpha * uHighlight));
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const line = new THREE.LineLoop(geometry, material);
  return line;
}

// ---------------------------------------------------------------------------
// Instanced Twinkling Starfield, Drifting Dust & Asteroid Belt
// ---------------------------------------------------------------------------

function buildStarfield(config) {
  const rng = createSeededRng(0x12345678);
  const count = config.count;

  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const phases = new Float32Array(count);

  const color = new THREE.Color();
  const palette = config.spectralColors.map((hex) => new THREE.Color(hex));

  for (let i = 0; i < count; i += 1) {
    const u = rng();
    const v = rng();
    const theta = u * Math.PI * 2;
    const phi = Math.acos(2 * v - 1);
    const radius = config.minRadius + rng() * (config.maxRadius - config.minRadius);
    const sinPhi = Math.sin(phi);

    positions[i * 3] = radius * sinPhi * Math.cos(theta);
    positions[i * 3 + 1] = radius * Math.cos(phi);
    positions[i * 3 + 2] = radius * sinPhi * Math.sin(theta);

    const baseCol = palette[Math.floor(rng() * palette.length)];
    const bright = 0.55 + Math.pow(rng(), 0.72) * 0.65;
    color.copy(baseCol).multiplyScalar(bright);
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;

    const sizeWeight = Math.pow(rng(), 3.2);
    sizes[i] = 1.4 + sizeWeight * 4.0;
    phases[i] = rng() * Math.PI * 2;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));

  // Softly feathered circular stars (ZERO square/cube pixel artifacts at overview!)
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) },
    },
    vertexShader: /* glsl */ `
      attribute float aSize;
      attribute float aPhase;
      attribute vec3 color;
      uniform float uTime;
      uniform float uPixelRatio;
      varying vec3 vColor;
      varying float vTwinkle;

      void main() {
        vColor = color;
        vTwinkle = 0.72 + 0.28 * sin(uTime * (1.2 + fract(aPhase) * 2.4) + aPhase * 5.0);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        float dist = max(-mvPos.z, 1.0);
        // Clamp gl_PointSize so distant stars remain crisp circular pinpoints
        float rawSize = aSize * uPixelRatio * (380.0 / dist);
        gl_PointSize = clamp(rawSize, 1.2 * uPixelRatio, 5.8 * uPixelRatio);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying float vTwinkle;

      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float r = length(c) * 2.0;
        if (r > 1.0) discard;
        // Soft circular radial pinpoint core + gentle halo
        float core = exp(-r * r * 7.8);
        float halo = exp(-r * r * 2.5) * 0.42;
        float alpha = clamp(core + halo, 0.0, 1.0) * vTwinkle;
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(vColor * (1.05 + core * 0.45), alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });

  const stars = new THREE.Points(geometry, material);
  stars.name = 'Starfield';
  stars.frustumCulled = false;
  return stars;
}

function buildEclipticDust(config) {
  const rng = createSeededRng(0xabc12345);
  const positions = new Float32Array(config.count * 3);
  const colors = new Float32Array(config.count * 3);
  const cCool = new THREE.Color('#7fc8ff');
  const cWarm = new THREE.Color('#ffd39e');
  const tmp = new THREE.Color();

  for (let i = 0; i < config.count; i += 1) {
    const r = config.innerRadius + rng() * (config.outerRadius - config.innerRadius);
    const ang = rng() * Math.PI * 2;
    const y = (rng() + rng() - 1) * config.verticalSpread;

    positions[i * 3] = Math.cos(ang) * r;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = Math.sin(ang) * r;

    tmp.lerpColors(cWarm, cCool, clamp(r / config.outerRadius));
    const b = 0.25 + rng() * 0.5;
    colors[i * 3] = tmp.r * b;
    colors[i * 3 + 1] = tmp.g * b;
    colors[i * 3 + 2] = tmp.b * b;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.PointsMaterial({
    size: 0.72,
    map: createSoftDotTexture(),
    vertexColors: true,
    transparent: true,
    opacity: 0.48,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });

  const points = new THREE.Points(geo, mat);
  points.name = 'EclipticDust';
  return points;
}

function clamp(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Builds a smooth, indexed, deterministically displaced cratered rock geometry
 * for InstancedMesh asteroid & Kuiper belts. Uses SphereGeometry(1, 12, 9) so
 * shared vertices yield smooth curved normals with zero flat triangle facets.
 */
function createCrateredRockGeometry(seed = 0x70c4f1, segW = 12, segH = 9) {
  const rng = createSeededRng(seed);
  const geo = new THREE.SphereGeometry(1, segW, segH);
  const pos = geo.attributes.position;

  // Deterministic 6 impact craters around unit sphere
  const craters = [];
  for (let c = 0; c < 6; c += 1) {
    const u = rng();
    const v = rng();
    const th = u * Math.PI * 2;
    const ph = Math.acos(2 * v - 1);
    craters.push({
      x: Math.sin(ph) * Math.cos(th),
      y: Math.cos(ph),
      z: Math.sin(ph) * Math.sin(th),
      r: 0.3 + rng() * 0.25,
      depth: 0.12 + rng() * 0.1,
    });
  }

  // Random phase shifts for organic asymmetric boulder silhouette
  const px = rng() * 10;
  const py = rng() * 10;
  const pz = rng() * 10;

  for (let i = 0; i < pos.count; i += 1) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const len = Math.hypot(vx, vy, vz) || 1;
    const nx = vx / len;
    const ny = vy / len;
    const nz = vz / len;

    // Multi-harmonic 3D displacement (seamless across sphere seam because keyed on nx,ny,nz)
    const n1 = Math.sin(nx * 3.1 + px) * Math.cos(ny * 2.9 + py) * Math.sin(nz * 3.3 + pz);
    const n2 = Math.sin(nx * 6.7 - py) * Math.sin(ny * 6.1 + pz) * Math.cos(nz * 6.4 - px);
    const n3 = Math.cos(nx * 11.3 + nz * 9.7 + py);
    let disp = 1.0 + n1 * 0.17 + n2 * 0.08 + n3 * 0.035;

    // Carve smooth concave crater bowls with slight raised rims
    for (let c = 0; c < craters.length; c += 1) {
      const cr = craters[c];
      const dot = nx * cr.x + ny * cr.y + nz * cr.z;
      const angDist = Math.acos(Math.max(-1, Math.min(1, dot)));
      if (angDist < cr.r * 1.35) {
        const t = angDist / cr.r;
        if (t < 0.85) {
          const bowl = Math.cos((t / 0.85) * Math.PI * 0.5);
          disp -= bowl * cr.depth;
        } else {
          const rim = Math.sin(((t - 0.85) / 0.5) * Math.PI);
          disp += rim * cr.depth * 0.32;
        }
      }
    }

    pos.setXYZ(i, nx * disp, ny * disp, nz * disp);
  }

  geo.computeVertexNormals();
  return geo;
}

function buildAsteroidBelt(config, rockSeed = 0x9e3779b9) {
  const rng = createSeededRng(rockSeed);
  const geometry = createCrateredRockGeometry(rockSeed ^ 0x45d9f3b, 12, 9);
  // Pure matte Lambert shading guarantees zero plastic specular glare on rocky debris
  const material = new THREE.MeshLambertMaterial({ color: 0xffffff });

  const belt = new THREE.InstancedMesh(geometry, material, config.count);
  belt.name = 'AsteroidBelt';
  belt.frustumCulled = false;

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  const palette = config.colorPalette.map((hex) => new THREE.Color(hex));

  const radii = new Float32Array(config.count);
  const angles = new Float32Array(config.count);
  const heights = new Float32Array(config.count);

  for (let i = 0; i < config.count; i += 1) {
    const radialT = (rng() + rng()) * 0.5;
    const r = config.innerRadius + radialT * (config.outerRadius - config.innerRadius);
    const angle = rng() * Math.PI * 2;
    const y = (rng() + rng() - 1) * config.verticalSpread;

    radii[i] = r;
    angles[i] = angle;
    heights[i] = y;

    dummy.position.set(Math.cos(angle) * r, y, Math.sin(angle) * r);
    dummy.rotation.set(rng() * Math.PI * 2, rng() * Math.PI * 2, rng() * Math.PI * 2);

    const baseScale = config.minScale + Math.pow(rng(), 2.4) * (config.maxScale - config.minScale);
    dummy.scale.set(
      baseScale * (0.65 + rng() * 0.72),
      baseScale * (0.5 + rng() * 0.7),
      baseScale * (0.65 + rng() * 0.72),
    );
    dummy.updateMatrix();
    belt.setMatrixAt(i, dummy.matrix);

    const baseCol = palette[Math.floor(rng() * palette.length)];
    color.copy(baseCol).multiplyScalar(0.8 + rng() * 0.34);
    belt.setColorAt(i, color);
  }

  belt.instanceMatrix.needsUpdate = true;
  if (belt.instanceColor) belt.instanceColor.needsUpdate = true;
  belt.userData.sim = { radii, angles, heights, config };
  return belt;
}

// (Gargantua Black Hole & Solar Tidal Stream live in ./blackHoleFx.js)

function createDynamicTrail(colorHex, maxPoints = 44) {
  const positions = new Float32Array(maxPoints * 3);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setDrawRange(0, 0);
  const material = new THREE.LineBasicMaterial({
    color: new THREE.Color(colorHex),
    transparent: true,
    opacity: 0.72,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const line = new THREE.Line(geometry, material);
  line.frustumCulled = false;
  line.visible = false;
  return {
    line,
    positions,
    maxPoints,
    count: 0,
    sampleAccum: 0,
    reset() {
      this.count = 0;
      this.sampleAccum = 0;
      this.line.geometry.setDrawRange(0, 0);
      this.line.visible = false;
    },
    push(pos) {
      if (this.count < this.maxPoints) {
        const idx = this.count * 3;
        this.positions[idx] = pos.x;
        this.positions[idx + 1] = pos.y;
        this.positions[idx + 2] = pos.z;
        this.count += 1;
      } else {
        this.positions.copyWithin(0, 3);
        const idx = (this.maxPoints - 1) * 3;
        this.positions[idx] = pos.x;
        this.positions[idx + 1] = pos.y;
        this.positions[idx + 2] = pos.z;
      }
      this.line.geometry.attributes.position.needsUpdate = true;
      this.line.geometry.setDrawRange(0, this.count);
      this.line.visible = this.count >= 2;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}

// (Dual-tail GLSL comet lives in ./cometFx.js; spiral galaxy, distant comets & shooting stars in ./deepSpaceFx.js)

// ---------------------------------------------------------------------------
// Planet & Moon Assembly
// ---------------------------------------------------------------------------

function createMoonOrbitRing(radius, colorHex, segments = 64) {
  const pts = new Float32Array(segments * 3);
  for (let i = 0; i < segments; i += 1) {
    const a = (i / segments) * Math.PI * 2;
    pts[i * 3] = Math.cos(a) * radius;
    pts[i * 3 + 1] = 0;
    pts[i * 3 + 2] = Math.sin(a) * radius;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
  const mat = new THREE.LineBasicMaterial({
    color: new THREE.Color(colorHex || '#8ca4bf'),
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
  });
  const loop = new THREE.LineLoop(geo, mat);
  loop.raycast = () => {};
  return loop;
}

function buildPlanetSystem(body, sharedSphereGeo, sharedMoonGeo, sharedSmallMoonGeo, sunWorldPos, anisotropy) {
  const orbitPlane = new THREE.Group();
  orbitPlane.name = `${body.id}-orbit-plane`;
  orbitPlane.rotation.x = THREE.MathUtils.degToRad(body.orbitalInclinationDeg || 0);

  const orbitSegments = body.distance > 45 ? 192 : 128;
  const orbitLine = createGlowingOrbitLine(
    body.distance,
    body.orbitColor,
    body.initialAngle,
    orbitSegments,
  );
  orbitPlane.add(orbitLine);

  const pivot = new THREE.Group();
  pivot.name = `${body.id}-pivot`;
  orbitPlane.add(pivot);

  const tiltGroup = new THREE.Group();
  tiltGroup.name = `${body.id}-tilt`;
  tiltGroup.rotation.z = THREE.MathUtils.degToRad(body.axialTiltDeg);
  pivot.add(tiltGroup);

  const textures = getBodyTextures(body, anisotropy);
  const material = new THREE.MeshStandardMaterial({
    map: textures.map,
    roughnessMap: textures.roughnessMap || null,
    bumpMap: textures.bumpMap || null,
    bumpScale: body.bumpScale || 0,
    roughness: body.roughness ?? 0.9,
    metalness: body.metalness ?? 0.0,
  });
  attachSharpDetailShader(material, body.detailStrength || 0);

  // Progressively upgrade to real 2K NASA/Solar System Scope maps (instant procedural fallback!)
  if (body.textureUrl) {
    loadRealTexture(body.textureUrl, { srgb: true, repeatX: true, anisotropy }, (loaded) => {
      material.map = loaded;
      material.bumpMap = null; // Clear synthetic bump so real imagery stays razor clean
      material.needsUpdate = true;
    });
  }
  if (body.normalUrl) {
    loadRealTexture(body.normalUrl, { srgb: false, repeatX: true, anisotropy }, (loaded) => {
      material.normalMap = loaded;
      const ns = body.id === 'earth' ? 1.85 : 0.95;
      material.normalScale.set(ns, ns);
      material.needsUpdate = true;
    });
  }
  if (body.specularUrl) {
    loadRoughnessFromSpecular(body.specularUrl, anisotropy, (roughTex) => {
      material.roughnessMap = roughTex;
      material.roughness = 1.0;
      material.needsUpdate = true;
    });
  }

  const mesh = new THREE.Mesh(sharedSphereGeo, material);
  mesh.name = body.name;
  mesh.scale.setScalar(body.radius);
  mesh.userData.bodyId = body.id;
  tiltGroup.add(mesh);

  const worldPos = new THREE.Vector3();

  // Separate rotating cloud deck (Earth)
  let cloudMesh = null;
  if (body.hasClouds && textures.cloudMap) {
    const cloudMat = new THREE.MeshStandardMaterial({
      map: textures.cloudMap,
      transparent: true,
      opacity: 0.82,
      roughness: 1.0,
      metalness: 0.0,
      depthWrite: false,
    });
    if (body.cloudUrl) {
      // Real 2K clouds JPG is white-on-black -> bind as alphaMap so night side stays shadowed
      loadRealTexture(body.cloudUrl, { srgb: false, repeatX: true, anisotropy }, (loaded) => {
        cloudMat.map = null;
        cloudMat.alphaMap = loaded;
        cloudMat.color.set('#f4f7fb');
        cloudMat.opacity = 0.78;
        cloudMat.needsUpdate = true;
      });
    }
    cloudMesh = new THREE.Mesh(sharedSphereGeo, cloudMat);
    cloudMesh.name = `${body.id}-clouds`;
    cloudMesh.scale.setScalar(body.radius * 1.018);
    cloudMesh.raycast = () => {};
    tiltGroup.add(cloudMesh);
  }

  // Night-side city lights overlay (Earth) with dynamic twilight & cloud attenuation
  let nightMesh = null;
  if (body.hasNightLights && textures.nightMap) {
    const nightMat = createEarthNightLightsMaterial(textures.nightMap, sunWorldPos);
    if (body.nightUrl) {
      loadRealTexture(body.nightUrl, { srgb: true, repeatX: true, anisotropy }, (loaded) => {
        nightMat.uniforms.uMap.value = loaded;
      });
    }
    if (body.cloudUrl) {
      loadRealTexture(body.cloudUrl, { srgb: false, repeatX: true, anisotropy }, (loaded) => {
        nightMat.uniforms.uCloudMap.value = loaded;
        nightMat.uniforms.uHasClouds.value = 1.0;
      });
    }
    nightMesh = new THREE.Mesh(sharedSphereGeo, nightMat);
    nightMesh.name = `${body.id}-night-lights`;
    nightMesh.scale.setScalar(1.007); // Relative to parent planet mesh already scaled by radius
    nightMesh.raycast = () => {};
    mesh.add(nightMesh);
  }

  // Rayleigh Fresnel limb glow
  let atmosphereMesh = null;
  if (body.atmosphere) {
    const atmoMat = createAtmosphereMaterial(body.atmosphere, sunWorldPos);
    atmosphereMesh = new THREE.Mesh(sharedSphereGeo, atmoMat);
    atmosphereMesh.name = `${body.id}-atmosphere`;
    atmosphereMesh.scale.setScalar(body.radius * body.atmosphere.scale);
    atmosphereMesh.raycast = () => {};
    tiltGroup.add(atmosphereMesh);
  }

  // Planetary rings with analytical planet shadow + forward-scatter sheen
  let ringMesh = null;
  if (body.hasRings && body.ring) {
    const ringGeo = createRadialRingGeometry(
      body.ring.innerRadius,
      body.ring.outerRadius,
      body.ring.segments,
    );
    const ringTex = createRingTexture(body, anisotropy);
    const ringMat = createRingMaterial(
      ringTex,
      worldPos,
      sunWorldPos,
      body.radius,
      body.ring.opacity,
    );
    if (body.ring.textureUrl) {
      loadRealTexture(body.ring.textureUrl, { srgb: true, repeatX: false, anisotropy }, (loaded) => {
        ringMat.uniforms.uMap.value = loaded;
      });
    }
    ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.name = `${body.id}-rings`;
    ringMesh.raycast = () => {};
    tiltGroup.add(ringMesh);
  }

  // Moons: primary moons always visible; secondary/leftover moons live in `extraMoonsGroup`
  // (toggled cleanly by the MOONS button, off by default, zero stray trails!)
  const moons = [];
  const extraMoonsGroup = new THREE.Group();
  extraMoonsGroup.name = `${body.id}-extra-moons`;
  extraMoonsGroup.visible = false;
  pivot.add(extraMoonsGroup);

  if (Array.isArray(body.moons)) {
    for (const moonData of body.moons) {
      const isPrimary = moonData.primary !== false;
      const hostGroup = isPrimary ? pivot : extraMoonsGroup;

      const moonOrbitPlane = new THREE.Group();
      moonOrbitPlane.rotation.x = THREE.MathUtils.degToRad(moonData.orbitalInclinationDeg || 0);
      hostGroup.add(moonOrbitPlane);

      let moonOrbitRing = null;
      if (!isPrimary) {
        moonOrbitRing = createMoonOrbitRing(moonData.distance, moonData.accentColor, 64);
        moonOrbitPlane.add(moonOrbitRing);
      }

      const moonPivot = new THREE.Group();
      moonOrbitPlane.add(moonPivot);

      let mMat;
      if (moonData.textureStyle) {
        const mTex = getBodyTextures(moonData, anisotropy);
        mMat = new THREE.MeshStandardMaterial({
          map: mTex.map,
          bumpMap: mTex.bumpMap || null,
          bumpScale: moonData.bumpScale || 0,
          roughness: 0.96,
          metalness: 0.0,
        });
        attachSharpDetailShader(mMat, moonData.detailStrength || 0);
        if (moonData.textureUrl) {
          loadRealTexture(moonData.textureUrl, { srgb: true, repeatX: true, anisotropy }, (loaded) => {
            mMat.map = loaded;
            mMat.bumpMap = null;
            mMat.needsUpdate = true;
          });
        }
      } else {
        // Pure matte Lambert for tiny rocky/icy moons (zero plastic glare, ultra fast)
        mMat = new THREE.MeshLambertMaterial({
          color: new THREE.Color(moonData.colorTint || moonData.accentColor || '#a8a8a8'),
        });
      }

      const moonGeo = isPrimary ? sharedMoonGeo : sharedSmallMoonGeo;
      const moonMesh = new THREE.Mesh(moonGeo, mMat);
      moonMesh.name = moonData.name;
      moonMesh.scale.setScalar(moonData.radius);
      moonMesh.rotation.z = THREE.MathUtils.degToRad(moonData.axialTiltDeg || 0);
      moonMesh.userData.bodyId = moonData.id;
      moonPivot.add(moonMesh);

      moons.push({
        data: moonData,
        isPrimary,
        orbitPlane: moonOrbitPlane,
        orbitRing: moonOrbitRing,
        pivot: moonPivot,
        mesh: moonMesh,
        angle: moonData.initialAngle || 0,
        worldPos: new THREE.Vector3(),
      });
    }
  }

  const system = {
    data: body,
    orbitPlane,
    orbitLine,
    pivot,
    tiltGroup,
    mesh,
    cloudMesh,
    nightMesh,
    atmosphereMesh,
    ringMesh,
    moons,
    extraMoonsGroup,
    angle: body.initialAngle,
    worldPos,
    velocity: new THREE.Vector3(),
    simMass: body.simMass,
  };

  pivot.position.set(
    Math.cos(system.angle) * body.distance,
    0,
    Math.sin(system.angle) * body.distance,
  );
  orbitPlane.updateMatrixWorld(true);
  mesh.getWorldPosition(worldPos);
  return system;
}

// ---------------------------------------------------------------------------
// HUD Telemetry, Info Card & Planet Quick-Jump Dock
// ---------------------------------------------------------------------------

function createHudController(callbacks) {
  const elFps = document.getElementById('stat-fps');
  const elFt = document.getElementById('stat-ft');
  const elDpr = document.getElementById('stat-dpr');
  const elDraws = document.getElementById('stat-draws');
  const elTris = document.getElementById('stat-tris');
  const elStatusDot = document.getElementById('status-dot');
  const elStatusState = document.getElementById('status-state');
  const elStatusMode = document.getElementById('status-mode');

  const elNav = document.getElementById('planet-nav');
  const elInfoCard = document.getElementById('info-card');
  const elInfoBody = document.getElementById('info-body');
  const elInfoType = document.getElementById('info-type');
  const elInfoName = document.getElementById('info-name');
  const elInfoDesc = document.getElementById('info-desc');
  const elInfoStats = document.getElementById('info-stats');
  const elInfoCollapse = document.getElementById('info-collapse');
  const elInfoClose = document.getElementById('info-close');

  const elBtnPause = document.getElementById('btn-pause');
  const elBtnPauseIcon = document.getElementById('btn-pause-icon');
  const elSpeedSlider = document.getElementById('speed-slider');
  const elSpeedVal = document.getElementById('speed-value');
  const elZoomSlider = document.getElementById('zoom-slider');
  const elZoomVal = document.getElementById('zoom-value');
  const elBtnOrbits = document.getElementById('btn-orbits');
  const elBtnMoons = document.getElementById('btn-moons');
  const elBtnSandbox = document.getElementById('btn-sandbox');
  const elBtnRestore = document.getElementById('btn-restore');
  const elBtnReset = document.getElementById('btn-reset');
  const elBtnFullscreen = document.getElementById('btn-fullscreen');

  // Collapsible Telemetry & Director Drawer elements
  const elBtnDrawer = document.getElementById('btn-drawer');
  const elDrawer = document.getElementById('hud-drawer');
  const elStatBodies = document.getElementById('stat-bodies');
  const elStatTarget = document.getElementById('stat-target');
  const elStatTargetKin = document.getElementById('stat-target-kin');
  const elBtnGrid = document.getElementById('btn-grid');
  const elBtnQBalanced = document.getElementById('btn-q-balanced');
  const elBtnQCinema = document.getElementById('btn-q-cinema');
  elBtnQBalanced?.addEventListener('click', () => {
    elBtnQBalanced.classList.add('active');
    elBtnQCinema?.classList.remove('active');
    callbacks.onSetQuality('balanced');
  });
  elBtnQCinema?.addEventListener('click', () => {
    elBtnQCinema.classList.add('active');
    elBtnQBalanced?.classList.remove('active');
    callbacks.onSetQuality('cinema');
  });
  const elBtnRulers = document.getElementById('btn-rulers');
  const elBtnIncl = document.getElementById('btn-inclination');
  const elBhMassSlider = document.getElementById('bh-mass-slider');
  const elBhMassVal = document.getElementById('bh-mass-val');
  const elBtnSupernova = document.getElementById('btn-supernova');
  const elBtnPhoto = document.getElementById('btn-photo');
  const elBtnSnapshot = document.getElementById('btn-snapshot');
  const elBtnAudio = document.getElementById('btn-audio');
  const tourButtons = Array.from(document.querySelectorAll('[data-tour]'));

  let drawerOpen = false;
  elBtnDrawer?.addEventListener('click', () => {
    drawerOpen = !drawerOpen;
    if (elDrawer) elDrawer.hidden = !drawerOpen;
    elBtnDrawer.setAttribute('aria-expanded', String(drawerOpen));
  });

  elBtnGrid?.addEventListener('click', () => {
    const active = callbacks.onToggleGrid();
    elBtnGrid.classList.toggle('active', active);
  });
  elBtnRulers?.addEventListener('click', () => {
    const active = callbacks.onToggleRulers();
    elBtnRulers.classList.toggle('active', active);
  });
  elBtnIncl?.addEventListener('click', () => {
    const active = callbacks.onToggleInclination();
    elBtnIncl.classList.toggle('active', active);
  });
  elBhMassSlider?.addEventListener('input', () => {
    const m = parseFloat(elBhMassSlider.value);
    if (elBhMassVal) elBhMassVal.innerHTML = `${m.toFixed(1)}&times;`;
    callbacks.onBlackHoleMass(m);
  });
  elBtnSupernova?.addEventListener('click', () => callbacks.onSupernova());
  elBtnPhoto?.addEventListener('click', () => callbacks.onTogglePhotoMode());
  elBtnSnapshot?.addEventListener('click', () => callbacks.onSnapshot());
  elBtnAudio?.addEventListener('click', () => {
    const active = callbacks.onToggleAudio();
    elBtnAudio.classList.toggle('active', active);
    elBtnAudio.textContent = active ? 'DRONE ON' : 'DRONE OFF';
  });
  for (const btn of tourButtons) {
    btn.addEventListener('click', () => callbacks.onStartTour(btn.dataset.tour));
  }

  let infoCollapsed = false;
  const setCollapsed = (collapsed) => {
    infoCollapsed = collapsed;
    elInfoCard?.classList.toggle('collapsed', collapsed);
    if (elInfoBody) elInfoBody.hidden = collapsed;
    if (elInfoCollapse) {
      elInfoCollapse.innerHTML = collapsed ? '+' : '&minus;';
      elInfoCollapse.setAttribute('aria-expanded', String(!collapsed));
    }
  };
  elInfoCollapse?.addEventListener('click', () => setCollapsed(!infoCollapsed));

  const pills = new Map();

  function addPill(id, label, color) {
    if (!elNav) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'nav-pill';
    btn.dataset.bodyId = id;
    if (color) {
      const dot = document.createElement('span');
      dot.className = 'pill-dot';
      dot.style.backgroundColor = color;
      dot.style.color = color;
      btn.appendChild(dot);
    }
    const text = document.createElement('span');
    text.textContent = label;
    btn.appendChild(text);
    btn.addEventListener('click', () => callbacks.onSelect(id === 'overview' ? null : id));
    elNav.appendChild(btn);
    pills.set(id, btn);
  }

  addPill('overview', 'Overview', '#56c6ff');
  addPill(SUN_DATA.id, SUN_DATA.name, SUN_DATA.accentColor);
  for (const p of PLANETS_DATA) {
    addPill(p.id, p.name, p.accentColor);
  }
  addPill(COMET_DATA.id, 'Comet', COMET_DATA.accentColor);

  elInfoClose?.addEventListener('click', () => callbacks.onSelect(null));
  elBtnPause?.addEventListener('click', () => callbacks.onTogglePause());
  elBtnOrbits?.addEventListener('click', () => callbacks.onToggleOrbits());
  elBtnMoons?.addEventListener('click', () => callbacks.onToggleMoons());
  elBtnSandbox?.addEventListener('click', () => callbacks.onToggleSandbox());
  elBtnRestore?.addEventListener('click', () => callbacks.onRestoreOrbits());
  elBtnReset?.addEventListener('click', () => callbacks.onFullReset());
  elBtnFullscreen?.addEventListener('click', () => callbacks.onToggleFullscreen());
  elSpeedSlider?.addEventListener('input', () => {
    const v = parseFloat(elSpeedSlider.value);
    if (elSpeedVal) elSpeedVal.innerHTML = `${v.toFixed(1)}&times;`;
    callbacks.onSpeedChange(v);
  });
  let zoomDragging = false;
  elZoomSlider?.addEventListener('pointerdown', () => {
    zoomDragging = true;
  });
  window.addEventListener('pointerup', () => {
    zoomDragging = false;
  });
  elZoomSlider?.addEventListener('input', () => {
    const pct = parseFloat(elZoomSlider.value);
    if (elZoomVal) elZoomVal.textContent = `${Math.round(pct)}%`;
    callbacks.onZoomChange(pct / 100);
  });

  let accumTime = 0;
  let accumFrames = 0;
  let currentFpsClass = 'fps-good';
  const formatCompact = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`);
  const formatPeriod = (days) => {
    if (!days) return '—';
    return days >= 730 ? `${(days / 365.25).toFixed(1)} yr` : `${Math.round(days)} d`;
  };

  return {
    setDpr(dpr) {
      if (elDpr) elDpr.textContent = dpr.toFixed(2);
    },
    setOrbitsActive(active) {
      elBtnOrbits?.classList.toggle('active', active);
    },
    setMoonsActive(active) {
      elBtnMoons?.classList.toggle('active', active);
    },
    setSandboxActive(active) {
      elBtnSandbox?.classList.toggle('active', active);
      if (elBtnSandbox) elBtnSandbox.textContent = active ? 'BH ACTIVE' : 'BLACK HOLE';
      if (elBtnRestore) elBtnRestore.hidden = !active;
    },
    setSpeedDisplay(val) {
      if (elSpeedSlider) elSpeedSlider.value = String(val);
      if (elSpeedVal) elSpeedVal.innerHTML = `${val.toFixed(1)}&times;`;
    },
    setZoomDisplay(t) {
      if (zoomDragging) return;
      const pct = Math.round(Math.max(0, Math.min(1, t)) * 100);
      if (elZoomSlider) elZoomSlider.value = String(pct);
      if (elZoomVal) elZoomVal.textContent = `${pct}%`;
    },
    setActiveTour(tourName) {
      for (const btn of tourButtons) {
        btn.classList.toggle('active', btn.dataset.tour === tourName);
      }
    },
    setTargetTelemetry(bodiesText, targetName, kinText) {
      if (elStatBodies) elStatBodies.textContent = bodiesText;
      if (elStatTarget) elStatTarget.textContent = targetName;
      if (elStatTargetKin) elStatTargetKin.textContent = kinText;
    },
    setStatus(paused, modeLabel) {
      elStatusDot?.classList.toggle('paused', paused);
      if (elStatusState) elStatusState.textContent = paused ? 'PAUSED' : 'SYS NOMINAL';
      if (elBtnPauseIcon) elBtnPauseIcon.innerHTML = paused ? '&#9654;' : '&#10074;&#10074;';
      if (elStatusMode && modeLabel) elStatusMode.textContent = modeLabel;
    },
    setSelected(bodyData) {
      const activeKey = bodyData ? bodyData.id : 'overview';
      for (const [id, btn] of pills.entries()) {
        btn.classList.toggle('active', id === activeKey);
      }

      if (!elInfoCard) return;
      if (!bodyData) {
        elInfoCard.hidden = true;
        return;
      }

      if (elInfoType) elInfoType.textContent = bodyData.type || 'CELESTIAL BODY';
      if (elInfoName) elInfoName.textContent = bodyData.name;
      if (elInfoDesc) elInfoDesc.textContent = bodyData.description || '';

      if (elInfoStats) {
        const stats =
          bodyData.id === 'blackhole'
            ? [
                ['HORIZON', '12.4M km'],
                ['MASS', '4.2M M☉'],
                ['TYPE', 'Kerr Void'],
                ['DISK TILT', '18.0°'],
              ]
            : [
                ['RADIUS', `${bodyData.realRadiusKm.toLocaleString()} km`],
                ['DISTANCE', bodyData.realDistanceAU ? `${bodyData.realDistanceAU} AU` : '0 AU'],
                ['PERIOD', formatPeriod(bodyData.orbitalPeriodDays)],
                ['AXIAL TILT', bodyData.axialTiltDeg != null ? `${bodyData.axialTiltDeg.toFixed(1)}°` : '—'],
              ];
        elInfoStats.innerHTML = stats
          .map(
            ([label, val]) =>
              `<div class="info-stat"><span class="info-stat-label">${label}</span><span class="info-stat-val">${val}</span></div>`,
          )
          .join('');
      }
      elInfoCard.hidden = false;
      setCollapsed(false);
    },
    tick(rawDt, renderInfo) {
      accumTime += rawDt;
      accumFrames += 1;
      if (accumTime < 0.35) return;

      const avgDt = accumTime / accumFrames;
      const fps = Math.min(240, Math.round(1 / Math.max(avgDt, 0.0001)));
      if (elFps) {
        elFps.textContent = String(fps);
        const nextClass = fps >= 55 ? 'fps-good' : fps >= 35 ? 'fps-warn' : 'fps-crit';
        if (nextClass !== currentFpsClass) {
          elFps.classList.remove(currentFpsClass);
          elFps.classList.add(nextClass);
          currentFpsClass = nextClass;
        }
      }
      if (elFt) elFt.textContent = `${(avgDt * 1000).toFixed(1)} ms`;
      if (elDraws) elDraws.textContent = String(renderInfo.calls);
      if (elTris) elTris.textContent = formatCompact(renderInfo.triangles);

      accumTime = 0;
      accumFrames = 0;
    },
  };
}

// ---------------------------------------------------------------------------
// Main Application Bootstrap
// ---------------------------------------------------------------------------

function initSolarSystem() {
  const canvas = document.getElementById('solar-canvas');
  if (!canvas) throw new Error('Missing #solar-canvas element.');

  const state = {
    mode: 'orrery',
    timeScale: 1.0,
    paused: false,
    simTime: 0,
    showOrbits: true,
    selectedBodyId: null,
  };

  // Renderer capped strictly at 1.5 DPR for locked 60 FPS on integrated graphics
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
    alpha: false,
  });
  let activeDpr = getCappedPixelRatio();
  renderer.setPixelRatio(activeDpr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.16;
  renderer.shadowMap.enabled = false;

  const maxAnisotropy = renderer.capabilities.getMaxAnisotropy();

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#020308');

  const camera = new THREE.PerspectiveCamera(
    CAMERA_CONFIG.fov,
    window.innerWidth / window.innerHeight,
    CAMERA_CONFIG.near,
    CAMERA_CONFIG.far,
  );
  // Start slightly pulled back for a smooth cinematic glide-in intro
  camera.position.set(...CAMERA_CONFIG.introPosition);

  const controls = new OrbitControls(camera, canvas);
  controls.target.set(...CAMERA_CONFIG.defaultTarget);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.rotateSpeed = 0.65;
  controls.zoomSpeed = 0.92;
  controls.panSpeed = 0.7;
  controls.minDistance = CAMERA_CONFIG.minDistance;
  controls.maxDistance = CAMERA_CONFIG.maxDistance;
  controls.maxPolarAngle = Math.PI * 0.96;
  controls.update();

  // Subtle starlight fill keeps night hemispheres sculptural without washing out contrast
  scene.add(new THREE.HemisphereLight(0x3a5496, 0x0b1024, 0.42));
  scene.add(new THREE.AmbientLight(0x182542, 0.24));

  // Shared sphere geometries (64x64 Sun silhouette, 32x32 planets, 16x16 primary moons, 12x12 small moons)
  const sunSphereGeo = new THREE.SphereGeometry(1, 64, 64);
  const sharedPlanetGeo = new THREE.SphereGeometry(1, 32, 32);
  const sharedMoonGeo = new THREE.SphereGeometry(1, 16, 16);
  const sharedSmallMoonGeo = new THREE.SphereGeometry(1, 12, 12);

  // Environment layers
  const skyDome = buildNebulaSkyDome(maxAnisotropy);
  scene.add(skyDome);

  const starfield = buildStarfield(STARFIELD_CONFIG);
  scene.add(starfield);

  const dust = buildEclipticDust(DUST_CONFIG);
  scene.add(dust);

  const asteroidBelt = buildAsteroidBelt(ASTEROID_BELT_CONFIG, 0x9e3779b9);
  scene.add(asteroidBelt);

  const kuiperBelt = buildAsteroidBelt(KUIPER_BELT_CONFIG, 0x517a2c3d);
  kuiperBelt.name = 'KuiperBelt';
  scene.add(kuiperBelt);

  const eclipticGrid = buildEclipticGrid();
  scene.add(eclipticGrid);

  const auRulers = buildAuRulers();
  scene.add(auRulers);

  const supernova = buildSupernovaShockwave();
  scene.add(supernova.mesh);

  const audio = createAmbientAudio();

  const spiralGalaxy = buildSpiralGalaxy();
  scene.add(spiralGalaxy.mesh);

  const distantComets = buildDistantComets(createSoftDotTexture(), 4);
  scene.add(distantComets.group);

  const shootingStars = buildShootingStars(5);
  scene.add(shootingStars.group);

  // Sun (64x64 smooth silhouette, still overview -> boiling SDO waves & plumes on zoom)
  const sun = buildEnhancedSun(SUN_DATA, sunSphereGeo, {
    loadRealTexture,
    anisotropy: maxAnisotropy,
  });
  scene.add(sun.group);

  const pickableMeshes = [sun.mesh];
  const bodyIndex = new Map([[sun.data.id, sun]]);

  const planetSystems = PLANETS_DATA.map((planetData) => {
    const sys = buildPlanetSystem(
      planetData,
      planetData.id === 'earth' ? sunSphereGeo : sharedPlanetGeo,
      sharedMoonGeo,
      sharedSmallMoonGeo,
      sun.worldPos,
      maxAnisotropy,
    );
    scene.add(sys.orbitPlane);
    bodyIndex.set(planetData.id, sys);
    pickableMeshes.push(sys.mesh);
    for (const moon of sys.moons) {
      bodyIndex.set(moon.data.id, moon);
      pickableMeshes.push(moon.mesh);
    }
    return sys;
  });

  // In-place high-res label-free satellite tile patch draped straight onto 3D Earth
  const earthSysRef = bodyIndex.get('earth');
  const earthTiles = earthSysRef ? createEarthTileOverlay(earthSysRef.mesh, maxAnisotropy) : null;
  let lastCamNear = CAMERA_CONFIG.near;
  const _earthSpinAxis = new THREE.Vector3();

  const comet = buildDualTailComet(COMET_DATA, sharedMoonGeo, createSoftDotTexture);
  scene.add(comet.orbitPlane);
  scene.add(comet.tailsGroup);
  bodyIndex.set(comet.data.id, comet);
  pickableMeshes.push(comet.mesh);

  // Gargantua Black Hole, Solar Tidal Stream & dynamic slingshot trail group
  const blackHole = buildGargantuaBlackHole(sharedPlanetGeo);
  scene.add(blackHole.group);
  bodyIndex.set(blackHole.data.id, blackHole);
  pickableMeshes.push(blackHole.mesh);

  const tidalStream = buildSolarTidalStream(28);
  scene.add(tidalStream.mesh);

  const trailGroup = new THREE.Group();
  trailGroup.name = 'SandboxTrails';
  scene.add(trailGroup);
  for (const sys of planetSystems) {
    sys.trail = createDynamicTrail(sys.data.accentColor, 46);
    sys.sandboxPos = new THREE.Vector3();
    sys.sandboxVel = new THREE.Vector3();
    sys.muSun = 0;
    sys.absorbed = false;
    trailGroup.add(sys.trail.line);
  }
  comet.trail = createDynamicTrail(COMET_DATA.accentColor, 46);
  trailGroup.add(comet.trail.line);

  // Reusable scratch vectors for zero-allocation physics substeps
  const _acc = new THREE.Vector3();
  const _dir = new THREE.Vector3();
  const _localTmp = new THREE.Vector3();

  let showExtraMoons = false;
  function setShowMoons(visible) {
    showExtraMoons = Boolean(visible);
    for (const sys of planetSystems) {
      sys.extraMoonsGroup.visible = showExtraMoons;
    }
    hud.setMoonsActive(showExtraMoons);
    if (!showExtraMoons && state.selectedBodyId) {
      const sel = bodyIndex.get(state.selectedBodyId);
      if (sel && sel.isPrimary === false) selectBody(null);
    }
    return showExtraMoons;
  }

  function setShowOrbits(visible) {
    state.showOrbits = Boolean(visible);
    const showKepler = state.showOrbits && state.mode === 'orrery';
    for (const sys of planetSystems) sys.orbitLine.visible = showKepler;
    comet.orbitLine.visible = showKepler;
    hud.setOrbitsActive(state.showOrbits);
  }

  function enterSandbox() {
    if (state.mode === 'sandbox') return;
    state.mode = 'sandbox';

    // Spawn rogue black hole sweeping dramatically through the solar system
    blackHole.worldPos.set(72, 10, -46);
    blackHole.velocity.set(-9.5, -1.2, 6.2);
    blackHole.group.position.copy(blackHole.worldPos);
    blackHole.group.visible = true;

    sun.velocity.set(0, 0, 0);

    // Convert each planet's current circular Keplerian orbit into exact world pos/vel
    for (const sys of planetSystems) {
      const { data } = sys;
      sys.absorbed = false;
      sys.pivot.visible = true;
      sys.mesh.getWorldPosition(sys.sandboxPos);

      // Local tangential unit vector in orbitPlane for increasing angle: (-sin(a), 0, cos(a))
      const speed = data.orbitalSpeed * data.distance;
      _localTmp.set(-Math.sin(sys.angle), 0, Math.cos(sys.angle));
      sys.sandboxVel.copy(_localTmp).applyQuaternion(sys.orbitPlane.quaternion).multiplyScalar(speed);

      // Personal central mu keeps orbits steady until black hole perturbs them
      sys.muSun = speed * speed * data.distance;
      sys.orbitLine.visible = false;
      sys.trail.reset();
      sys.trail.push(sys.sandboxPos);
    }

    comet.orbitLine.visible = false;
    comet.trail.reset();
    hud.setSandboxActive(true);
    hud.setStatus(state.paused, 'SANDBOX · ROGUE BLACK HOLE');
    selectBody(null);
  }

  function restoreOrbits() {
    state.mode = 'orrery';
    blackHole.group.visible = false;
    tidalStream.mesh.visible = false;

    // Snap Sun back to system barycenter
    sun.worldPos.set(0, 0, 0);
    sun.velocity.set(0, 0, 0);
    sun.group.position.set(0, 0, 0);

    for (const sys of planetSystems) {
      sys.absorbed = false;
      sys.pivot.visible = true;
      sys.pivot.position.set(
        Math.cos(sys.angle) * sys.data.distance,
        0,
        Math.sin(sys.angle) * sys.data.distance,
      );
      sys.mesh.getWorldPosition(sys.worldPos);
      sys.orbitLine.visible = state.showOrbits;
      sys.orbitLine.material.uniforms.uPlanetAngle.value = sys.angle;
      sys.trail.reset();
    }

    comet.orbitLine.visible = state.showOrbits;
    comet.trail.reset();
    comet.updatePosition(sun.worldPos, camera.position, performance.now() * 0.001);

    if (state.selectedBodyId === BLACK_HOLE_DATA.id) {
      selectBody(null);
    }
    hud.setSandboxActive(false);
    hud.setStatus(state.paused, 'ORRERY · 2K REAL MAPS');
  }

  function toggleSandbox() {
    if (state.mode === 'sandbox') restoreOrbits();
    else enterSandbox();
  }

  // Spatial overlay toggles
  let exaggerationMode = false;
  function toggleGrid() {
    eclipticGrid.visible = !eclipticGrid.visible;
    return eclipticGrid.visible;
  }
  function toggleRulers() {
    auRulers.visible = !auRulers.visible;
    return auRulers.visible;
  }
  function toggleInclination() {
    exaggerationMode = !exaggerationMode;
    const mul = exaggerationMode ? 3.2 : 1.0;
    for (const sys of planetSystems) {
      sys.orbitPlane.rotation.x = THREE.MathUtils.degToRad((sys.data.orbitalInclinationDeg || 0) * mul);
      sys.orbitPlane.updateMatrixWorld(true);
      sys.mesh.getWorldPosition(sys.worldPos);
    }
    return exaggerationMode;
  }

  // Quality preset toggle: Balanced iGPU (default for low-end laptops) vs Cinema
  let qualityMode = 'balanced';
  let activeDprCap = 1.25;

  function applyQualityPreset(mode) {
    qualityMode = mode === 'cinema' ? 'cinema' : 'balanced';
    const isCinema = qualityMode === 'cinema';
    activeDprCap = isCinema ? 1.5 : 1.25;
    activeDpr = getCappedPixelRatio(activeDprCap);
    renderer.setPixelRatio(activeDpr);
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    hud.setDpr(activeDpr);

    starfield.geometry.setDrawRange(0, isCinema ? STARFIELD_CONFIG.count : 1400);
    if (starfield.material?.uniforms?.uPixelRatio) {
      starfield.material.uniforms.uPixelRatio.value = activeDpr;
    }
    asteroidBelt.count = isCinema ? ASTEROID_BELT_CONFIG.count : 560;
    kuiperBelt.count = isCinema ? KUIPER_BELT_CONFIG.count : 360;
    sun.setQuality(isCinema);
    blackHole.setQuality(isCinema);
    return qualityMode;
  }

  // Black hole mass scaling
  let bhMassScale = 1.0;
  function setBlackHoleMass(scale) {
    bhMassScale = Math.max(0.2, Math.min(3.0, Number(scale) || 1.0));
    blackHole.mu = 4600 * bhMassScale;
    blackHole.muSun = 420 * bhMassScale;
    blackHole.diskMat.uniforms.uMassScale.value = bhMassScale;
    blackHole.lensMat.uniforms.uMassScale.value = bhMassScale;
    const visualScale = 0.72 + bhMassScale * 0.28;
    blackHole.group.scale.setScalar(visualScale);
    if (state.selectedBodyId === BLACK_HOLE_DATA.id) {
      controls.minDistance = getMinSurfaceDistance(BLACK_HOLE_DATA.id);
    }
  }

  // Supernova / Eject dramatic shockwave impulse
  function triggerSupernova() {
    if (state.mode !== 'sandbox') {
      enterSandbox();
    }
    supernova.trigger(sun.worldPos);
    for (const sys of planetSystems) {
      if (sys.absorbed) continue;
      _dir.subVectors(sys.sandboxPos, sun.worldPos);
      const dist = Math.max(4, _dir.length());
      _dir.normalize();
      const impulse = 18.0 + (260.0 / (dist + 6.0));
      sys.sandboxVel.addScaledVector(_dir, impulse);
      sys.sandboxVel.y += (Math.sin(sys.angle * 3.0) * 3.2);
    }
    hud.setStatus(state.paused, 'SANDBOX · SUPERNOVA SHOCKWAVE');
  }

  // Photo mode & clean synchronous PNG snapshot (no preserveDrawingBuffer overhead!)
  const elPhotoOverlay = document.getElementById('photo-overlay');
  const elSnapFlash = document.getElementById('snapshot-flash');
  let photoMode = false;

  function togglePhotoMode(force) {
    photoMode = typeof force === 'boolean' ? force : !photoMode;
    document.body.classList.toggle('photo-mode', photoMode);
    if (elPhotoOverlay) elPhotoOverlay.hidden = !photoMode;
    return photoMode;
  }

  function takeSnapshot() {
    renderer.render(scene, camera);
    try {
      const dataUrl = canvas.toDataURL('image/png');
      const link = document.createElement('a');
      link.download = `solar-system-${Date.now()}.png`;
      link.href = dataUrl;
      link.click();
    } catch (err) {
      console.warn('[snapshot] Could not export PNG:', err);
    }
    if (elSnapFlash) {
      elSnapFlash.hidden = true;
      void elSnapFlash.offsetWidth;
      elSnapFlash.hidden = false;
      window.setTimeout(() => {
        elSnapFlash.hidden = true;
      }, 320);
    }
  }

  // Cinematic Camera Director spline tours (yields immediately on user interaction)
  const tour = {
    active: false,
    name: null,
    t: 0,
    duration: 24,
    posCurve: null,
    lookCurve: null,
  };

  function stopTour() {
    if (!tour.active) return;
    tour.active = false;
    tour.name = null;
    hud.setActiveTour(null);
  }

  function startTour(tourName) {
    if (!tourName || tour.name === tourName) {
      stopTour();
      return;
    }

    const getPos = (id) => {
      const b = bodyIndex.get(id);
      if (!b) return new THREE.Vector3();
      const v = new THREE.Vector3();
      b.mesh.getWorldPosition(v);
      return v;
    };

    const pSun = getPos('sun');
    const pMerc = getPos('mercury');
    const pVenus = getPos('venus');
    const pEarth = getPos('earth');
    const pMars = getPos('mars');
    const pJup = getPos('jupiter');
    const pSat = getPos('saturn');
    const pUran = getPos('uranus');
    const pNep = getPos('neptune');

    const offsetAbove = (p, d, y) => {
      const dir = p.lengthSq() > 0.1 ? p.clone().normalize() : new THREE.Vector3(0, 0, 1);
      const side = new THREE.Vector3(-dir.z, 0, dir.x);
      return p.clone().addScaledVector(dir, -d * 0.55).addScaledVector(side, d * 0.72).add(new THREE.Vector3(0, y, 0));
    };

    let camPts;
    let lookPts;
    let duration = 22;

    if (tourName === 'inner') {
      camPts = [
        offsetAbove(pSun, 26, 8),
        offsetAbove(pMerc, 5.5, 2.2),
        offsetAbove(pVenus, 7.2, 2.8),
        offsetAbove(pEarth, 6.2, 2.2),
        offsetAbove(pMars, 6.0, 2.5),
        new THREE.Vector3(10, 28, 62),
      ];
      lookPts = [pSun, pMerc, pVenus, pEarth, pMars, pSun];
      duration = 18;
    } else if (tourName === 'outer') {
      camPts = [
        offsetAbove(pJup, 20, 6.5),
        offsetAbove(pJup, 14, 3.2),
        offsetAbove(pSat, 20, 7.5),
        offsetAbove(pSat, 16, 4.0),
        offsetAbove(pUran, 14, 4.2),
        offsetAbove(pNep, 14, 4.2),
      ];
      lookPts = [pJup, pJup, pSat, pSat, pUran, pNep];
      duration = 20;
    } else {
      camPts = [
        new THREE.Vector3(24, 62, 145),
        offsetAbove(pEarth, 8.5, 3.0),
        offsetAbove(pMars, 8.0, 4.0),
        offsetAbove(pJup, 19, 6.0),
        offsetAbove(pSat, 21, 7.5),
        offsetAbove(pNep, 18, 6.0),
        new THREE.Vector3(...CAMERA_CONFIG.defaultPosition),
      ];
      lookPts = [pSun, pEarth, pMars, pJup, pSat, pNep, pSun];
      duration = 26;
    }

    state.selectedBodyId = null;
    camTransition.active = false;
    hud.setSelected(null);
    highlightOrbit(null);

    tour.active = true;
    tour.name = tourName;
    tour.t = 0;
    tour.duration = duration;
    tour.posCurve = new THREE.CatmullRomCurve3(camPts);
    tour.lookCurve = new THREE.CatmullRomCurve3(lookPts);
    hud.setActiveTour(tourName);
  }

  // Camera transition & follow state
  const camTransition = {
    active: true,
    targetPos: new THREE.Vector3(...CAMERA_CONFIG.defaultPosition),
    targetLook: new THREE.Vector3(...CAMERA_CONFIG.defaultTarget),
  };
  const prevFollowPos = new THREE.Vector3();
  const deltaFollowPos = new THREE.Vector3();

  function highlightOrbit(selectedId) {
    for (const sys of planetSystems) {
      const targetVal = !selectedId ? 1.0 : sys.data.id === selectedId ? 1.85 : 0.45;
      sys.orbitLine.material.uniforms.uHighlight.value = targetVal;
    }
    comet.orbitLine.material.opacity = !selectedId ? 0.16 : selectedId === comet.data.id ? 0.52 : 0.08;
  }

  // Reusable scratch vectors for surface clamp & selectBody (zero allocations)
  const _clampVec = new THREE.Vector3();
  const _ringNormal = new THREE.Vector3();

  /**
   * Reads a body's true outer visual radius from its actual meshes/shells:
   * base sphere, cloud/atmosphere shell, and ring outer radius for ringed
   * planets (Saturn/Uranus) when the camera sits near the ring plane.
   */
  function getBodySurfaceRadius(body, camPos) {
    if (!body) return SUN_DATA.radius;
    const data = body.data;
    if (data.id === 'sun') return sun.data.radius;
    if (data.id === BLACK_HOLE_DATA.id) {
      return BLACK_HOLE_DATA.horizonRadius * (0.72 + bhMassScale * 0.28);
    }

    let outerR = data.radius;
    if (body.cloudMesh) {
      outerR = Math.max(outerR, body.cloudMesh.scale.x);
    }
    if (body.atmosphereMesh) {
      outerR = Math.max(outerR, body.atmosphereMesh.scale.x);
    }
    if (data.hasRings && data.ring) {
      // Expand buffer smoothly when viewing Saturn/Uranus near their equatorial ring plane
      let ringWeight = 1.0;
      if (camPos && body.worldPos && body.tiltGroup) {
        _clampVec.subVectors(camPos, body.worldPos).normalize();
        _ringNormal.set(0, 1, 0).applyQuaternion(body.tiltGroup.quaternion).normalize();
        const elev = Math.abs(_clampVec.dot(_ringNormal));
        ringWeight = elev < 0.35 ? 1.0 : Math.max(0.0, 1.0 - (elev - 0.35) / 0.45);
      }
      const safeRingR = data.ring.outerRadius * (data.id === 'saturn' ? 1.06 : 1.02);
      outerR = Math.max(outerR, THREE.MathUtils.lerp(data.radius, safeRingR, ringWeight));
    }
    return outerR;
  }

  /**
   * Computes strict safe minimum camera distance = outerRadius * 1.18
   * (with a tiny floor so even tiny moons never clip the near plane).
   */
  function getMinSurfaceDistance(bodyId, camPos) {
    if (!bodyId) return SUN_DATA.radius * 1.18;
    if (bodyId === COMET_DATA.id) return Math.max(COMET_DATA.radius * 3.0, 1.2);
    const body = bodyIndex.get(bodyId);
    const outerR = getBodySurfaceRadius(body, camPos);
    // Strictly ABOVE patchMesh (1.0007 * R) on 64x64 Earth — zero clipping, zero black screen!
    if (bodyId === 'earth' && body?.data) return body.data.radius * 1.0022;
    return Math.max(outerR * 1.18, outerR + 0.16);
  }

  // Reusable scratch vectors for selectBody (zero allocations)
  const _selFromSun = new THREE.Vector3();
  const _selSide = new THREE.Vector3();
  const _selOffset = new THREE.Vector3();

  function selectBody(bodyId) {
    if (!bodyId || !bodyIndex.has(bodyId)) {
      state.selectedBodyId = null;
      controls.minDistance = getMinSurfaceDistance(null);
      camTransition.active = true;
      camTransition.targetPos.set(...CAMERA_CONFIG.defaultPosition);
      camTransition.targetLook.set(...CAMERA_CONFIG.defaultTarget);
      hud.setSelected(null);
      highlightOrbit(null);
      return;
    }

    const body = bodyIndex.get(bodyId);
    state.selectedBodyId = bodyId;
    controls.minDistance = getMinSurfaceDistance(bodyId);
    body.mesh.getWorldPosition(prevFollowPos);

    const viewDist =
      bodyId === 'sun'
        ? SUN_DATA.radius * 4.2
        : bodyId === 'blackhole'
          ? BLACK_HOLE_DATA.horizonRadius * 9.5
          : bodyId === 'comet'
            ? 14.0
            : Math.max(body.data.radius * (body.data.hasRings ? 5.6 : 4.9), Math.max(2.0, getMinSurfaceDistance(bodyId) * 2.2));

    // Frame focused body from its sunlit 3/4 crescent angle with breathing room
    _dir.subVectors(prevFollowPos, sun.worldPos);
    if (_dir.lengthSq() > 0.1) _selFromSun.copy(_dir).normalize();
    else _selFromSun.set(0.4, 0.25, 0.9).normalize();

    _selSide.set(-_selFromSun.z, 0, _selFromSun.x).normalize();
    _selOffset
      .copy(_selSide)
      .multiplyScalar(viewDist * 0.78)
      .addScaledVector(_selFromSun, -viewDist * 0.68);
    _selOffset.y += viewDist * 0.28;

    camTransition.active = true;
    camTransition.targetLook.copy(prevFollowPos);
    camTransition.targetPos.copy(prevFollowPos).add(_selOffset);
    hud.setSelected(body.data);
    highlightOrbit(bodyId);
  }

  function togglePause(force) {
    const nextPaused = typeof force === 'boolean' ? force : !state.paused;
    state.paused = nextPaused;
    // Clicking Play while speed slider is at 0 bumps speed cleanly back to 1.0x
    if (!state.paused && state.timeScale <= 0.001) {
      state.timeScale = 1.0;
      hud.setSpeedDisplay(1.0);
    }
    hud.setStatus(state.paused);
    return state.paused;
  }

  const hud = createHudController({
    onSelect(id) {
      stopTour();
      selectBody(id);
    },
    onTogglePause: () => togglePause(),
    onToggleOrbits: () => setShowOrbits(!state.showOrbits),
    onToggleMoons: () => setShowMoons(!showExtraMoons),
    onToggleSandbox: toggleSandbox,
    onRestoreOrbits: restoreOrbits,
    onFullReset() {
      stopTour();
      if (state.mode === 'sandbox') restoreOrbits();
      else {
        blackHole.group.visible = false;
        tidalStream.mesh.visible = false;
      }
      selectBody(null);
    },
    onToggleGrid: toggleGrid,
    onToggleRulers: toggleRulers,
    onToggleInclination: toggleInclination,
    onBlackHoleMass: setBlackHoleMass,
    onSupernova: triggerSupernova,
    onTogglePhotoMode: () => togglePhotoMode(),
    onToggleFullscreen: () => toggleFullscreen(),
    onSnapshot: takeSnapshot,
    onToggleAudio: () => audio.toggle(),
    onStartTour: startTour,
    onSetQuality: applyQualityPreset,
    onSpeedChange(v) {
      state.timeScale = Math.max(0, v);
      if (v <= 0.001 && !state.paused) {
        state.paused = true;
        hud.setStatus(true);
      } else if (v > 0.001 && state.paused) {
        state.paused = false;
        hud.setStatus(false);
      }
    },
    onZoomChange(t) {
      // Logarithmic zoom respecting the active per-body surface minDistance clamp
      camTransition.active = false;
      stopTour();
      // ALWAYS lock controls.target onto the selected body's real world center
      // (fixes zooming against a stale mid-transition target in empty space!)
      if (state.selectedBodyId) {
        const focused = bodyIndex.get(state.selectedBodyId);
        if (focused?.worldPos) {
          controls.target.copy(focused.worldPos);
          prevFollowPos.copy(focused.worldPos);
        }
      }
      const clampedT = Math.max(0, Math.min(1, t));
      // Exact altitude-logarithmic zoom on Earth so 0%..100% spans Solar System -> houses smoothly!
      if (state.selectedBodyId === 'earth' && earthSysRef) {
        const r = earthSysRef.data.radius;
        const minAlt = 0.0022; // Safe crisp close-up strictly above patchMesh (1.0007) -> z15 ESRI tiles!
        const maxAlt = CAMERA_CONFIG.maxDistance / r - 1.0;
        const targetAlt = maxAlt * Math.pow(minAlt / maxAlt, clampedT);
        const targetDist = r * (1.0 + targetAlt);
        controls.minDistance = r * (1.0 + minAlt);
        _dir.subVectors(camera.position, controls.target);
        if (_dir.lengthSq() < 1e-6) _dir.set(0, 0.35, 1);
        _dir.normalize();
        camera.position.copy(controls.target).addScaledVector(_dir, targetDist);
        controls.update();
        return;
      }
      const minD = controls.minDistance;
      const maxD = CAMERA_CONFIG.maxDistance;
      const targetDist = maxD * Math.pow(minD / maxD, clampedT);
      _dir.subVectors(camera.position, controls.target);
      if (_dir.lengthSq() < 1e-6) _dir.set(0, 0.35, 1);
      _dir.normalize();
      camera.position.copy(controls.target).addScaledVector(_dir, targetDist);
      controls.update();
    },
  });
  hud.setDpr(activeDpr);
  hud.setSelected(null);
  hud.setSandboxActive(false);
  hud.setStatus(false);
  controls.minDistance = getMinSurfaceDistance(null);
  applyQualityPreset('balanced');

  // Raycasting click-to-zoom + click-and-drag 3D black hole placement / throw!
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const dragHit = new THREE.Vector3();
  const bhDrag = {
    active: false,
    prevPos: new THREE.Vector3(),
    lastTime: 0,
    vel: new THREE.Vector3(),
  };
  let pointerDownX = 0;
  let pointerDownY = 0;

  const setPointerFromEvent = (e) => {
    const rect = canvas.getBoundingClientRect();
    pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
  };

  const onPointerDown = (e) => {
    pointerDownX = e.clientX;
    pointerDownY = e.clientY;

    if (state.mode === 'sandbox' && e.button === 0) {
      setPointerFromEvent(e);
      const hitBh = raycaster.intersectObject(blackHole.mesh, false).length > 0;
      if (hitBh || e.shiftKey) {
        dragPlane.constant = -blackHole.worldPos.y;
        if (raycaster.ray.intersectPlane(dragPlane, dragHit)) {
          stopTour();
          bhDrag.active = true;
          bhDrag.prevPos.copy(dragHit);
          bhDrag.lastTime = performance.now();
          bhDrag.vel.set(0, 0, 0);
          blackHole.worldPos.set(dragHit.x, blackHole.worldPos.y, dragHit.z);
          blackHole.group.position.copy(blackHole.worldPos);
          blackHole.velocity.set(0, 0, 0);
          controls.enabled = false;
        }
      }
    }
  };

  const onPointerMove = (e) => {
    if (!bhDrag.active) return;
    setPointerFromEvent(e);
    if (raycaster.ray.intersectPlane(dragPlane, dragHit)) {
      const now = performance.now();
      const dt = Math.max(0.008, (now - bhDrag.lastTime) * 0.001);
      bhDrag.vel.subVectors(dragHit, bhDrag.prevPos).divideScalar(dt).clampLength(0, 42);
      bhDrag.prevPos.copy(dragHit);
      bhDrag.lastTime = now;
      blackHole.worldPos.set(dragHit.x, blackHole.worldPos.y, dragHit.z);
      blackHole.group.position.copy(blackHole.worldPos);
    }
  };

  const onPointerUp = (e) => {
    if (bhDrag.active) {
      bhDrag.active = false;
      controls.enabled = true;
      blackHole.velocity.copy(bhDrag.vel);
      return;
    }

    const moved = Math.hypot(e.clientX - pointerDownX, e.clientY - pointerDownY);
    if (moved > 6) return;

    setPointerFromEvent(e);
    const hits = raycaster.intersectObjects(pickableMeshes, false);
    for (let i = 0; i < hits.length; i += 1) {
      let obj = hits[i].object;
      let visible = true;
      while (obj) {
        if (!obj.visible) {
          visible = false;
          break;
        }
        obj = obj.parent;
      }
      if (visible && hits[i].object.userData.bodyId) {
        stopTour();
        selectBody(hits[i].object.userData.bodyId);
        break;
      }
    }
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);

  const onControlStart = () => {
    if (camTransition.active && state.selectedBodyId) {
      const focused = bodyIndex.get(state.selectedBodyId);
      if (focused?.worldPos) {
        controls.target.copy(focused.worldPos);
        prevFollowPos.copy(focused.worldPos);
      }
    }
    camTransition.active = false;
    stopTour();
  };
  controls.addEventListener('start', onControlStart);

  // Resize, visibility, keyboard & context-loss handlers
  const handleResize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    activeDpr = getCappedPixelRatio(activeDprCap);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(activeDpr);
    renderer.setSize(w, h, false);
    if (starfield?.material?.uniforms?.uPixelRatio) {
      starfield.material.uniforms.uPixelRatio.value = activeDpr;
    }
    hud.setDpr(activeDpr);
  };
  window.addEventListener('resize', handleResize);

  let lastFrameTime = performance.now();
  const handleVisibility = () => {
    lastFrameTime = performance.now();
  };
  document.addEventListener('visibilitychange', handleVisibility);

  const btnFullscreenEl = document.getElementById('btn-fullscreen');
  const btnFsExitEl = document.getElementById('btn-fs-exit');
  const musicPopoverEl = document.getElementById('music-popover');
  const btnMusicEl = document.getElementById('btn-music');
  let fsWakeTimer = 0;

  const setMusicPopoverOpen = (open) => {
    if (!musicPopoverEl || !btnMusicEl) return;
    musicPopoverEl.hidden = !open;
    btnMusicEl.setAttribute('aria-expanded', String(open));
    btnMusicEl.classList.toggle('active', open);
  };

  const syncFullscreenBtn = () => {
    const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    document.body.classList.toggle('is-fullscreen', isFs);
    if (btnFsExitEl) btnFsExitEl.hidden = !isFs;
    if (isFs) {
      setMusicPopoverOpen(false);
    } else {
      document.body.classList.remove('fs-ui-awake');
      if (fsWakeTimer) {
        clearTimeout(fsWakeTimer);
        fsWakeTimer = 0;
      }
    }
    if (btnFullscreenEl) {
      btnFullscreenEl.classList.toggle('active', isFs);
      btnFullscreenEl.setAttribute('aria-pressed', String(isFs));
      btnFullscreenEl.textContent = isFs ? '\u26F6 EXIT' : '\u26F6 FULL';
    }
  };
  const onFsPointerMove = () => {
    if (!document.body.classList.contains('is-fullscreen')) return;
    document.body.classList.add('fs-ui-awake');
    if (fsWakeTimer) clearTimeout(fsWakeTimer);
    fsWakeTimer = setTimeout(() => {
      document.body.classList.remove('fs-ui-awake');
      fsWakeTimer = 0;
    }, 1600);
  };
  window.addEventListener('pointermove', onFsPointerMove, { passive: true });
  btnFsExitEl?.addEventListener('click', () => {
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    if (exit) Promise.resolve(exit.call(document)).catch(() => {});
  });

  const toggleFullscreen = () => {
    const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    try {
      if (isFs) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (exit) Promise.resolve(exit.call(document)).catch(() => {});
      } else {
        const el = document.documentElement;
        const req = el.requestFullscreen || el.webkitRequestFullscreen;
        if (req) Promise.resolve(req.call(el)).catch(() => {});
      }
    } catch {
      // Ignore fullscreen rejections (e.g. headless or restricted iframe)
    }
  };
  const handleFullscreenChange = () => {
    syncFullscreenBtn();
    handleResize();
  };
  document.addEventListener('fullscreenchange', handleFullscreenChange);
  document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
  syncFullscreenBtn();

  // -------------------------------------------------------------------------
  // Background Music Player (./music.mp3 — low default volume + timing seek)
  // -------------------------------------------------------------------------
  const bgMusic = document.getElementById('bg-music');
  const musicPlayEl = document.getElementById('music-play');
  const musicSeekEl = document.getElementById('music-seek');
  const musicTimeEl = document.getElementById('music-time');
  const musicMuteEl = document.getElementById('music-mute');
  const musicVolEl = document.getElementById('music-vol');
  const musicVolValEl = document.getElementById('music-vol-val');

  let userTouchedMusic = false;
  let seekingMusic = false;

  const formatClock = (sec) => {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const whole = Math.floor(sec);
    const m = Math.floor(whole / 60);
    const s = whole % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const syncMusicUi = () => {
    if (!bgMusic) return;
    const isPlaying = !bgMusic.paused && !bgMusic.ended;
    btnMusicEl?.classList.toggle('playing', isPlaying);
    if (musicPlayEl) musicPlayEl.innerHTML = isPlaying ? '&#10074;&#10074;' : '&#9654;';
    if (musicMuteEl) musicMuteEl.textContent = bgMusic.muted || bgMusic.volume <= 0.001 ? 'MUTE' : 'VOL';
    if (musicTimeEl) {
      musicTimeEl.textContent = `${formatClock(bgMusic.currentTime)} / ${formatClock(bgMusic.duration)}`;
    }
    if (musicSeekEl && !seekingMusic && Number.isFinite(bgMusic.duration) && bgMusic.duration > 0) {
      musicSeekEl.max = String(bgMusic.duration);
      musicSeekEl.value = String(bgMusic.currentTime);
    }
  };

  const tryStartMusic = () => {
    if (!bgMusic || userTouchedMusic || !bgMusic.paused) return;
    bgMusic.play().then(syncMusicUi).catch(() => {
      // Autoplay blocked by browser until next user gesture
    });
  };

  if (bgMusic) {
    bgMusic.volume = 0.22; // Soft ambient background level
    bgMusic.addEventListener('loadedmetadata', syncMusicUi);
    bgMusic.addEventListener('durationchange', syncMusicUi);
    bgMusic.addEventListener('timeupdate', syncMusicUi);
    bgMusic.addEventListener('play', syncMusicUi);
    bgMusic.addEventListener('pause', syncMusicUi);
    bgMusic.addEventListener('volumechange', syncMusicUi);
    bgMusic.addEventListener('seeked', () => {
      seekingMusic = false;
      syncMusicUi();
    });
    syncMusicUi();
    tryStartMusic();
  }

  const onFirstGestureMusic = () => {
    if (userTouchedMusic) return;
    tryStartMusic();
  };
  window.addEventListener('pointerdown', onFirstGestureMusic, { once: true, passive: true });
  window.addEventListener('keydown', onFirstGestureMusic, { once: true });

  btnMusicEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!musicPopoverEl) return;
    setMusicPopoverOpen(musicPopoverEl.hidden);
  });

  musicPlayEl?.addEventListener('click', () => {
    if (!bgMusic) return;
    userTouchedMusic = true;
    if (bgMusic.paused) {
      bgMusic.play().then(syncMusicUi).catch(() => {});
    } else {
      bgMusic.pause();
    }
  });

  const commitMusicSeek = () => {
    if (!bgMusic || !musicSeekEl) return;
    const raw = parseFloat(musicSeekEl.value);
    if (!Number.isFinite(raw)) {
      seekingMusic = false;
      return;
    }
    const maxDur = Number.isFinite(bgMusic.duration) && bgMusic.duration > 0 ? bgMusic.duration : raw;
    const target = Math.max(0, Math.min(maxDur - 0.05, raw));
    try {
      bgMusic.currentTime = target;
    } catch {
      seekingMusic = false;
    }
    if (musicTimeEl) {
      musicTimeEl.textContent = `${formatClock(target)} / ${formatClock(bgMusic.duration)}`;
    }
    // Safety release if browser doesn't fire seeked
    setTimeout(() => {
      seekingMusic = false;
    }, 350);
  };

  musicSeekEl?.addEventListener('pointerdown', () => {
    seekingMusic = true;
  });
  const endMusicSeek = () => {
    if (!seekingMusic) return;
    commitMusicSeek();
  };
  window.addEventListener('pointerup', endMusicSeek);
  musicSeekEl?.addEventListener('input', () => {
    if (!bgMusic) return;
    seekingMusic = true;
    const t = parseFloat(musicSeekEl.value);
    if (Number.isFinite(t) && musicTimeEl) {
      musicTimeEl.textContent = `${formatClock(t)} / ${formatClock(bgMusic.duration)}`;
    }
  });
  musicSeekEl?.addEventListener('change', () => {
    commitMusicSeek();
  });

  musicVolEl?.addEventListener('input', () => {
    if (!bgMusic) return;
    const v = Math.max(0, Math.min(100, parseFloat(musicVolEl.value) || 0));
    bgMusic.volume = v / 100;
    bgMusic.muted = v <= 0;
    if (musicVolValEl) musicVolValEl.textContent = `${Math.round(v)}%`;
  });

  musicMuteEl?.addEventListener('click', () => {
    if (!bgMusic) return;
    bgMusic.muted = !bgMusic.muted;
    syncMusicUi();
  });

  const onDocClickCloseMusic = (e) => {
    if (!musicPopoverEl || musicPopoverEl.hidden) return;
    if (musicPopoverEl.contains(e.target) || btnMusicEl?.contains(e.target)) return;
    setMusicPopoverOpen(false);
  };
  document.addEventListener('pointerdown', onDocClickCloseMusic);

  const handleKeyDown = (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.code === 'Space') {
      e.preventDefault();
      togglePause();
    } else if (e.code === 'KeyR' || e.code === 'Escape') {
      stopTour();
      if (photoMode && e.code === 'Escape') togglePhotoMode(false);
      else selectBody(null);
    } else if (e.code === 'KeyO') {
      setShowOrbits(!state.showOrbits);
    } else if (e.code === 'KeyM') {
      setShowMoons(!showExtraMoons);
    } else if (e.code === 'KeyB') {
      toggleSandbox();
    } else if (e.code === 'KeyH') {
      togglePhotoMode();
    } else if (e.code === 'KeyF') {
      toggleFullscreen();
    } else if (e.code === 'KeyP') {
      takeSnapshot();
    }
  };
  window.addEventListener('keydown', handleKeyDown);

  const handleContextLost = (e) => {
    e.preventDefault();
    hud.setStatus(true, 'WEBGL CONTEXT LOST');
  };
  canvas.addEventListener('webglcontextlost', handleContextLost);

  // -------------------------------------------------------------------------
  // Animation Loop (Delta-Time Clamped)
  // -------------------------------------------------------------------------

  let rafId = 0;

  function stepSimulation(simDt, realDt) {
    state.simTime += simDt;

    // Living shader animations always gently shimmer
    const shaderTime = performance.now() * 0.001;
    sun.updateFx(shaderTime, camera.quaternion, camera.position);
    spiralGalaxy.update(camera.position, shaderTime);
    distantComets.update(simDt, sun.worldPos, camera.position);
    starfield.material.uniforms.uTime.value = shaderTime;

    if (state.mode === 'sandbox') {
      blackHole.group.visible = true;
      blackHole.updateFx(shaderTime, camera.quaternion);
      tidalStream.update(
        true,
        sun.worldPos,
        sun.data.radius,
        blackHole.worldPos,
        BLACK_HOLE_DATA.horizonRadius * (0.72 + bhMassScale * 0.28),
        camera.position,
        shaderTime,
      );
    } else {
      blackHole.group.visible = false;
      tidalStream.mesh.visible = false;
    }

    shootingStars.update(realDt);
    supernova.update(realDt);

    if (simDt <= 0) {
      comet.updatePosition(sun.worldPos, camera.position, shaderTime);
      return;
    }

    sun.mesh.rotation.y += sun.data.rotationSpeed * simDt;
    asteroidBelt.rotation.y += ASTEROID_BELT_CONFIG.orbitSpeed * simDt;
    kuiperBelt.rotation.y += KUIPER_BELT_CONFIG.orbitSpeed * simDt;
    dust.rotation.y += 0.006 * simDt;

    if (state.mode === 'sandbox') {

      const subSteps = 4;
      const h = simDt / subSteps;
      const eps2 = 18.0;
      const maxAccel = 95.0;

      for (let step = 0; step < subSteps; step += 1) {
        // Gentle sweeping flyby path for the rogue black hole around the inner-mid system
        blackHole.worldPos.addScaledVector(blackHole.velocity, h);
        const bhDist = blackHole.worldPos.length();
        if (bhDist > 92) {
          _dir.copy(blackHole.worldPos).normalize();
          blackHole.velocity.addScaledVector(_dir, -12.0 * h);
        }

        // Gently tug the Sun so lighting & ring shadows drift dramatically too
        _dir.subVectors(blackHole.worldPos, sun.worldPos);
        const sunD2 = _dir.lengthSq() + eps2 * 4.0;
        const sunA = Math.min(25, blackHole.muSun / sunD2);
        sun.velocity.addScaledVector(_dir.normalize(), sunA * h);
        sun.worldPos.addScaledVector(sun.velocity, h);

        // N-body semi-implicit Euler integration for all 8 planets
        for (let i = 0; i < planetSystems.length; i += 1) {
          const sys = planetSystems[i];
          if (sys.absorbed) continue;

          _acc.set(0, 0, 0);

          // Sun pull
          _dir.subVectors(sun.worldPos, sys.sandboxPos);
          const dSun2 = _dir.lengthSq() + eps2;
          const aSun = Math.min(maxAccel, sys.muSun / dSun2);
          _acc.addScaledVector(_dir.normalize(), aSun);

          // Rogue black hole pull
          _dir.subVectors(blackHole.worldPos, sys.sandboxPos);
          const dBhSq = _dir.lengthSq();
          if (dBhSq < BLACK_HOLE_DATA.horizonRadius * BLACK_HOLE_DATA.horizonRadius * 0.96) {
            sys.absorbed = true;
            sys.pivot.visible = false;
            hud.setStatus(state.paused, `SANDBOX · ${sys.data.name.toUpperCase()} CONSUMED`);
            continue;
          }
          const aBh = Math.min(maxAccel, blackHole.mu / (dBhSq + eps2));
          _acc.addScaledVector(_dir.normalize(), aBh);

          sys.sandboxVel.addScaledVector(_acc, h);
          sys.sandboxPos.addScaledVector(sys.sandboxVel, h);
        }
      }

      blackHole.group.position.copy(blackHole.worldPos);
      sun.group.position.copy(sun.worldPos);

      for (let i = 0; i < planetSystems.length; i += 1) {
        const sys = planetSystems[i];
        if (sys.absorbed) continue;

        _localTmp.copy(sys.sandboxPos);
        sys.orbitPlane.worldToLocal(_localTmp);
        sys.pivot.position.copy(_localTmp);
        sys.mesh.rotation.y += sys.data.rotationSpeed * simDt;
        if (sys.cloudMesh) sys.cloudMesh.rotation.y += sys.data.rotationSpeed * 1.22 * simDt;
        sys.mesh.getWorldPosition(sys.worldPos);

        sys.trail.sampleAccum += simDt;
        if (sys.trail.sampleAccum >= 0.08) {
          sys.trail.sampleAccum = 0;
          sys.trail.push(sys.worldPos);
        }

        for (let m = 0; m < sys.moons.length; m += 1) {
          const moon = sys.moons[m];
          moon.angle += moon.data.orbitalSpeed * simDt;
          moon.pivot.position.set(
            Math.cos(moon.angle) * moon.data.distance,
            0,
            Math.sin(moon.angle) * moon.data.distance,
          );
          moon.mesh.rotation.y += moon.data.rotationSpeed * simDt;
          moon.mesh.getWorldPosition(moon.worldPos);
        }
      }

      comet.angle += comet.data.orbitalSpeed * simDt;
      comet.updatePosition(sun.worldPos, camera.position, shaderTime);
      comet.trail.sampleAccum += simDt;
      if (comet.trail.sampleAccum >= 0.08) {
        comet.trail.sampleAccum = 0;
        comet.trail.push(comet.worldPos);
      }
      return;
    }

    for (let i = 0; i < planetSystems.length; i += 1) {
      const sys = planetSystems[i];
      const { data } = sys;

      sys.angle += data.orbitalSpeed * simDt;
      sys.pivot.position.set(
        Math.cos(sys.angle) * data.distance,
        0,
        Math.sin(sys.angle) * data.distance,
      );
      const spinSlow =
        data.id === 'earth' && state.selectedBodyId === 'earth'
          ? THREE.MathUtils.clamp((camera.position.distanceTo(sys.worldPos) / data.radius - 1.05) / 0.85, 0.04, 1.0)
          : 1.0;
      sys.mesh.rotation.y += data.rotationSpeed * simDt * spinSlow;
      if (sys.cloudMesh) {
        sys.cloudMesh.rotation.y += data.rotationSpeed * 1.22 * simDt * spinSlow;
      }

      sys.orbitLine.material.uniforms.uPlanetAngle.value = sys.angle;
      sys.mesh.getWorldPosition(sys.worldPos);

      for (let m = 0; m < sys.moons.length; m += 1) {
        const moon = sys.moons[m];
        moon.angle += moon.data.orbitalSpeed * simDt;
        moon.pivot.position.set(
          Math.cos(moon.angle) * moon.data.distance,
          0,
          Math.sin(moon.angle) * moon.data.distance,
        );
        moon.mesh.rotation.y += moon.data.rotationSpeed * simDt;
        moon.mesh.getWorldPosition(moon.worldPos);
      }
    }

    comet.angle += comet.data.orbitalSpeed * simDt;
    comet.updatePosition(sun.worldPos, camera.position, shaderTime);
  }

  function animate(now) {
    rafId = requestAnimationFrame(animate);

    const rawDt = (now - lastFrameTime) * 0.001;
    lastFrameTime = now;
    const clampedDt = Math.min(Math.max(rawDt, 0), 0.05);
    const simDt = state.paused ? 0 : clampedDt * state.timeScale;

    stepSimulation(simDt, clampedDt);

    // Follow moving body smoothly when locked on (including drifting Sun / Black Hole / moons)
    if (state.selectedBodyId && !tour.active) {
      const focused = bodyIndex.get(state.selectedBodyId);
      if (focused) {
        const currentPos = focused.worldPos;
        deltaFollowPos.subVectors(currentPos, prevFollowPos);
        if (camTransition.active) {
          camTransition.targetPos.add(deltaFollowPos);
          camTransition.targetLook.add(deltaFollowPos);
        } else {
          camera.position.add(deltaFollowPos);
          controls.target.add(deltaFollowPos);
        }
        prevFollowPos.copy(currentPos);
      }
    }

    if (tour.active && tour.posCurve && tour.lookCurve) {
      tour.t += clampedDt / tour.duration;
      if (tour.t >= 1) {
        stopTour();
      } else {
        const u = Math.min(1, Math.max(0, tour.t));
        const easeU = u * u * (3 - 2 * u);
        tour.posCurve.getPointAt(easeU, _acc);
        tour.lookCurve.getPointAt(easeU, _dir);
        const lerpAlpha = 1 - Math.exp(-clampedDt * 3.8);
        camera.position.lerp(_acc, lerpAlpha);
        controls.target.lerp(_dir, lerpAlpha);
      }
    } else if (camTransition.active) {
      const alpha = 1 - Math.exp(-clampedDt * 4.2);
      camera.position.lerp(camTransition.targetPos, alpha);
      controls.target.lerp(camTransition.targetLook, alpha);
      if (
        camera.position.distanceToSquared(camTransition.targetPos) < 0.025 &&
        controls.target.distanceToSquared(camTransition.targetLook) < 0.025
      ) {
        camera.position.copy(camTransition.targetPos);
        controls.target.copy(camTransition.targetLook);
        camTransition.active = false;
      }
    }

    controls.update();

    // Per-frame post-update surface zoom lock (scratch vectors, zero allocations)
    const activeMinDist = getMinSurfaceDistance(state.selectedBodyId, camera.position);
    controls.minDistance = activeMinDist;
    const clampBody = state.selectedBodyId ? bodyIndex.get(state.selectedBodyId) : sun;
    const clampCenter = clampBody?.worldPos || sun.worldPos;
    _clampVec.subVectors(camera.position, clampCenter);
    const curCenterDist = _clampVec.length();
    if (curCenterDist < activeMinDist) {
      if (curCenterDist < 1e-5) _clampVec.set(0, 0.35, 1).normalize();
      else _clampVec.divideScalar(curCenterDist);
      camera.position.copy(clampCenter).addScaledVector(_clampVec, activeMinDist);
    }

    // In-place Earth satellite tile streaming + altitude-adaptive controls & near plane
    if (earthSysRef && earthTiles) {
      const alt = earthTiles.update(camera.position, earthSysRef.worldPos, earthSysRef.data.radius, now);

      if (state.selectedBodyId === 'earth' && alt < 0.85) {
        // Dynamically tighten both camera.near AND camera.far for rock-solid depth buffer precision
        const desiredNear = Math.max(0.00025, Math.min(CAMERA_CONFIG.near, (curCenterDist - earthSysRef.data.radius) * 0.20));
        const desiredFar = alt < 0.10 ? 48.0 : CAMERA_CONFIG.far;
        if (Math.abs(desiredNear - lastCamNear) / Math.max(desiredNear, 1e-6) > 0.08 || camera.far !== desiredFar) {
          camera.near = desiredNear;
          camera.far = desiredFar;
          camera.updateProjectionMatrix();
          lastCamNear = desiredNear;
        }
        // Smooth gentle pan/zoom speeds while zoomed in so tiles load effortlessly
        const speedFactor = THREE.MathUtils.clamp(alt * 0.95, 0.004, 0.42);
        controls.rotateSpeed = speedFactor;
        controls.zoomSpeed = THREE.MathUtils.clamp(0.22 + alt * 0.65, 0.18, 0.85);

        // Co-rotate camera gently with Earth's slowed spin when zoomed close so ground stays locked
        if (!state.paused && alt < 0.55) {
          const spinSlow = THREE.MathUtils.clamp((alt - 0.05) / 0.85, 0.04, 1.0);
          const spinDelta = earthSysRef.data.rotationSpeed * simDt * spinSlow;
          if (Math.abs(spinDelta) > 1e-7) {
            _earthSpinAxis.set(0, 1, 0).applyQuaternion(earthSysRef.tiltGroup.quaternion).normalize();
            _dir.subVectors(camera.position, earthSysRef.worldPos);
            _dir.applyAxisAngle(_earthSpinAxis, spinDelta);
            camera.position.copy(earthSysRef.worldPos).add(_dir);
          }
        }
      } else {
        if (lastCamNear !== CAMERA_CONFIG.near || camera.far !== CAMERA_CONFIG.far) {
          camera.near = CAMERA_CONFIG.near;
          camera.far = CAMERA_CONFIG.far;
          camera.updateProjectionMatrix();
          lastCamNear = CAMERA_CONFIG.near;
        }
        controls.rotateSpeed = 0.65;
        controls.zoomSpeed = 0.92;
      }

      // Fade clouds, atmosphere & night overlay gently as you descend beneath them
      const cloudVis = THREE.MathUtils.clamp((alt - 0.12) / 0.24, 0.0, 1.0);
      if (earthSysRef.cloudMesh) {
        earthSysRef.cloudMesh.visible = cloudVis > 0.02;
        earthSysRef.cloudMesh.material.opacity = 0.78 * cloudVis;
      }
      if (earthSysRef.atmosphereMesh) {
        earthSysRef.atmosphereMesh.visible = cloudVis > 0.02;
      }
      if (earthSysRef.nightMesh) {
        earthSysRef.nightMesh.visible = alt > 0.06;
      }
    }

    renderer.render(scene, camera);

    // Reactive ambient drone update (no-op when muted/off)
    if (audio.isEnabled()) {
      const bhDist = state.mode === 'sandbox' ? camera.position.distanceTo(blackHole.worldPos) : 999;
      const sunDist = camera.position.distanceTo(sun.worldPos);
      const prox = Math.max(
        state.mode === 'sandbox' ? clamp(1 - bhDist / 60) : 0,
        clamp(1 - sunDist / 45) * 0.65,
      );
      audio.update({
        timeScale: state.paused ? 0 : state.timeScale,
        sandboxActive: state.mode === 'sandbox',
        dangerProximity: prox,
      });
    }

    // Throttled telemetry drawer update (~4x/sec) avoids per-frame DOM thrash
    if (rawDt > 0) {
      hud.tick(Math.min(rawDt, 0.25), renderer.info.render);
      state._drawerAccum = (state._drawerAccum || 0) + rawDt;
      if (state._drawerAccum >= 0.25) {
        state._drawerAccum = 0;
        const alivePlanets = planetSystems.filter((p) => !p.absorbed).length;
        const visibleMoons = showExtraMoons ? 24 : 6;
        const bodiesText = `1+${alivePlanets}+${visibleMoons}${state.mode === 'sandbox' ? '+BH' : ''}`;
        if (state.selectedBodyId) {
          const fb = bodyIndex.get(state.selectedBodyId);
          const name = fb?.data?.name || state.selectedBodyId;
          const dSun = fb?.worldPos ? fb.worldPos.distanceTo(sun.worldPos).toFixed(1) : '—';
          const spd = fb?.sandboxVel && state.mode === 'sandbox'
            ? fb.sandboxVel.length().toFixed(1)
            : fb?.data?.orbitalSpeed != null && fb?.data?.distance != null
              ? (fb.data.orbitalSpeed * fb.data.distance).toFixed(1)
              : '—';
          hud.setTargetTelemetry(bodiesText, name, `${dSun}u / ${spd}`);
        } else {
          hud.setTargetTelemetry(bodiesText, tour.active ? `Tour: ${tour.name}` : 'Overview', '—');
        }
        // Keep ZOOM slider synced cleanly with active per-body surface clamp
        const maxD = CAMERA_CONFIG.maxDistance;
        let zoomT = 0;
        if (state.selectedBodyId === 'earth' && earthSysRef) {
          const r = earthSysRef.data.radius;
          const minAlt = 0.0022;
          const maxAlt = maxD / r - 1.0;
          const curAlt = Math.max(minAlt, Math.min(maxAlt, camera.position.distanceTo(controls.target) / r - 1.0));
          zoomT = Math.log(curAlt / maxAlt) / Math.log(minAlt / maxAlt);
        } else {
          const minD = controls.minDistance;
          const curDist = Math.max(minD, Math.min(maxD, camera.position.distanceTo(controls.target)));
          zoomT = Math.log(curDist / maxD) / Math.log(minD / maxD);
        }
        hud.setZoomDisplay(zoomT);
      }
    }
  }

  lastFrameTime = performance.now();
  rafId = requestAnimationFrame(animate);

  return {
    state,
    scene,
    camera,
    controls,
    renderer,
    sun,
    planetSystems,
    comet,
    blackHole,
    starfield,
    asteroidBelt,
    getBodyById: (id) => bodyIndex.get(id) || null,
    selectBody,
    toggleSandbox,
    enterSandbox,
    restoreOrbits,
    setTimeScale(scale) {
      state.timeScale = Math.max(0, Number(scale) || 0);
      hud.setSpeedDisplay(state.timeScale);
    },
    togglePause,
    setShowOrbits,
    setMode(mode, label) {
      state.mode = mode;
      hud.setStatus(state.paused, label);
    },
    resetCamera: () => selectBody(null),
    dispose() {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('visibilitychange', handleVisibility);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
      document.removeEventListener('pointerdown', onDocClickCloseMusic);
      window.removeEventListener('pointermove', onFsPointerMove);
      window.removeEventListener('pointerup', endMusicSeek);
      window.removeEventListener('pointerdown', onFirstGestureMusic);
      window.removeEventListener('keydown', onFirstGestureMusic);
      window.removeEventListener('keydown', handleKeyDown);
      if (fsWakeTimer) clearTimeout(fsWakeTimer);
      if (bgMusic) {
        bgMusic.pause();
        bgMusic.removeEventListener('loadedmetadata', syncMusicUi);
        bgMusic.removeEventListener('durationchange', syncMusicUi);
        bgMusic.removeEventListener('timeupdate', syncMusicUi);
        bgMusic.removeEventListener('play', syncMusicUi);
        bgMusic.removeEventListener('pause', syncMusicUi);
        bgMusic.removeEventListener('volumechange', syncMusicUi);
      }
      canvas.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('webglcontextlost', handleContextLost);
      controls.removeEventListener('start', onControlStart);
      controls.dispose();
      earthTiles?.dispose();
      audio.dispose();

      sunSphereGeo.dispose();
      sharedPlanetGeo.dispose();
      sharedMoonGeo.dispose();
      sharedSmallMoonGeo.dispose();
      skyDome.geometry.dispose();
      skyDome.material.dispose();
      starfield.geometry.dispose();
      starfield.material.dispose();
      dust.geometry.dispose();
      dust.material.dispose();
      asteroidBelt.geometry.dispose();
      asteroidBelt.material.dispose();
      kuiperBelt.geometry.dispose();
      kuiperBelt.material.dispose();
      disposeObjectTree(eclipticGrid);
      disposeObjectTree(auRulers);
      supernova.dispose();
      spiralGalaxy.dispose();
      distantComets.dispose();
      shootingStars.dispose();

      sun.dispose();
      comet.dispose();
      comet.trail?.dispose();

      blackHole.dispose();
      tidalStream.dispose();

      for (const sys of planetSystems) {
        sys.orbitLine.geometry.dispose();
        sys.orbitLine.material.dispose();
        sys.trail?.dispose();
        sys.mesh.material.dispose();
        sys.cloudMesh?.material.dispose();
        sys.nightMesh?.material.dispose();
        sys.atmosphereMesh?.material.dispose();
        if (sys.ringMesh) {
          sys.ringMesh.geometry.dispose();
          sys.ringMesh.material.dispose();
        }
        for (const moon of sys.moons) {
          moon.mesh.material.dispose();
          if (moon.orbitRing) {
            moon.orbitRing.geometry.dispose();
            moon.orbitRing.material.dispose();
          }
        }
      }

      disposeTextureCache();
      renderer.dispose();
    },
  };
}

export const solarSystemApp = initSolarSystem();
