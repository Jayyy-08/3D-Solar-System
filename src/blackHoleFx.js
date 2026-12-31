/**
 * Interstellar (Gargantua) Relativistic Black Hole & Solar Tidal Stream FX
 *
 * Strictly zero raymarching / zero post-processing so integrated GPUs stay at
 * 60 FPS:
 * - Pitch-black event horizon void sphere (clickable).
 * - Razor-sharp incandescent Einstein photon ring hugging the silhouette.
 * - Wide tilted/warped relativistic accretion disk shader with striated
 *   fibrous dust lanes, spiral Keplerian shear, warm amber/copper-to-white-hot
 *   thermal gradient, and relativistic Doppler beaming.
 * - Camera-oriented upper & lower lensed halo arches wrapping seamlessly behind
 *   the event horizon sphere.
 * - Zero-allocation animated Solar Tidal Stream pulling glowing plasma from the
 *   Sun into the black hole's accretion disk when they pass close.
 */

import * as THREE from 'three';

export const BLACK_HOLE_DATA = {
  id: 'blackhole',
  name: 'Rogue Black Hole',
  type: 'Wandering Singularity',
  horizonRadius: 2.5,
  realRadiusKm: 12_400_000,
  realDistanceAU: 0,
  orbitalPeriodDays: 0,
  axialTiltDeg: 18,
  accentColor: '#ff9642',
  description:
    'A wandering supermassive singularity with a Doppler-beamed accretion disk tearing planets off their Keplerian rails.',
};

function createWarpedDiskGeometry(innerR, outerR, radialSegs, thetaSegs) {
  const geo = new THREE.RingGeometry(innerR, outerR, thetaSegs, radialSegs);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const span = outerR - innerR;

  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const r = Math.sqrt(x * x + y * y);
    uv.setXY(i, (r - innerR) / span, 0.5);
  }
  geo.rotateX(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

export function buildGargantuaBlackHole(sharedSphereGeo) {
  const group = new THREE.Group();
  group.name = 'RogueBlackHole';
  group.visible = false;

  const R = BLACK_HOLE_DATA.horizonRadius;

  // 1. Pitch-black event horizon void sphere
  const coreMat = new THREE.MeshBasicMaterial({ color: 0x000000, toneMapped: false });
  const mesh = new THREE.Mesh(sharedSphereGeo, coreMat);
  mesh.name = 'RogueBlackHoleCore';
  mesh.scale.setScalar(R);
  mesh.userData.bodyId = BLACK_HOLE_DATA.id;
  group.add(mesh);

  // 2. Razor-sharp white-gold Einstein photon ring silhouette
  const photonMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    vertexShader: /* glsl */ `
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        float rim = clamp(dot(vN, -vV) * 1.98, 0.0, 1.0);
        float tight = pow(rim, 4.4);
        float outerGlow = pow(rim, 2.2) * 0.36;
        vec3 col = mix(vec3(1.0, 0.42, 0.08), vec3(1.0, 0.96, 0.86), pow(rim, 1.8));
        gl_FragColor = vec4(col, clamp(tight * 1.35 + outerGlow, 0.0, 1.0));
      }
    `,
  });
  const photonRing = new THREE.Mesh(sharedSphereGeo, photonMat);
  photonRing.scale.setScalar(R * 1.19);
  photonRing.raycast = () => {};
  group.add(photonRing);

  // 3. Wide tilted/warped relativistic accretion disk with striated dust lanes & Doppler beaming
  const diskGeo = createWarpedDiskGeometry(R * 1.18, R * 5.05, 4, 88);
  const diskMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uMassScale: { value: 1.0 },
      uQuality: { value: 0.7 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
    vertexShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vLocalPos;
      varying vec3 vWorldPos;
      varying vec3 vWorldTangent;

      void main() {
        vUv = uv;
        vec3 p = position;
        // Subtle organic relativistic vertical warp across outer disk
        float ang = atan(p.z, p.x);
        float warp = sin(ang * 2.0 + uTime * 0.35) * 0.14 * uv.x;
        p.y += warp;
        vLocalPos = p;

        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorldPos = wp.xyz;
        vec3 tangent = normalize(vec3(-p.z, 0.0, p.x) + vec3(0.0001, 0.0, 0.0));
        vWorldTangent = normalize(mat3(modelMatrix) * tangent);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uMassScale;
      uniform float uQuality;

      varying vec2 vUv;
      varying vec3 vLocalPos;
      varying vec3 vWorldPos;
      varying vec3 vWorldTangent;

      void main() {
        float r = vUv.x;
        float ang = atan(vLocalPos.z, vLocalPos.x);

        // Keplerian differential shear (inner radius orbits much faster than outer)
        float shear = 1.6 / (0.28 + r);
        float swirlA = 0.5 + 0.5 * sin(ang * 4.0 - r * 26.0 + uTime * shear * 0.85);
        float swirlB = 0.5 + 0.5 * cos(ang * 8.0 - r * 42.0 + uTime * shear * 0.55);

        // Striated fibrous dust lanes cutting concentrically through the disk
        float lanes = 0.52
          + 0.28 * sin(r * 58.0 + swirlA * 1.4 - uTime * 0.5)
          + 0.2 * cos(r * 102.0 - swirlB * 1.6) * (0.4 + 0.6 * uQuality);
        float dustGap = smoothstep(0.06, 0.32, lanes);

        float density = clamp((0.46 + swirlA * 0.34 + swirlB * 0.2) * (0.58 + 0.52 * dustGap), 0.0, 1.25);

        // Relativistic Doppler beaming: approaching side brighter/bluer-white, receding dimmer copper
        vec3 toCam = normalize(cameraPosition - vWorldPos);
        float doppler = dot(normalize(vWorldTangent), toCam);
        float beam = clamp(1.0 + doppler * 0.68, 0.32, 1.72);

        float inner = smoothstep(0.0, 0.06, r);
        float outer = pow(clamp(1.0 - r, 0.0, 1.0), 1.45);
        float iscoRing = exp(-pow((r - 0.045) / 0.04, 2.0));

        float alpha = clamp((inner * outer * density + iscoRing * 0.85) * beam * (0.8 + uMassScale * 0.14), 0.0, 1.0);
        if (alpha < 0.004) discard;

        // Thermal gradient: white-hot ISCO -> amber-gold -> fibrous copper -> deep crimson
        vec3 colWhite = vec3(1.0, 0.96, 0.86);
        vec3 colAmber = vec3(1.0, 0.62, 0.16);
        vec3 colCopper = vec3(0.82, 0.28, 0.06);
        vec3 colDeep = vec3(0.32, 0.05, 0.07);

        float heat = clamp(outer * 0.92 + iscoRing * 0.65 - (1.0 - dustGap) * 0.22, 0.0, 1.0);
        vec3 col = mix(colDeep, colCopper, smoothstep(0.04, 0.38, heat));
        col = mix(col, colAmber, smoothstep(0.36, 0.72, heat));
        col = mix(col, colWhite, smoothstep(0.72, 1.0, heat));
        // Subtle blue-white shift on strongly approaching limb
        col = mix(col, vec3(0.82, 0.92, 1.0), smoothstep(0.38, 0.98, doppler) * outer * 0.36);
        col *= beam;

        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  const accretionDisk = new THREE.Mesh(diskGeo, diskMat);
  accretionDisk.rotation.z = THREE.MathUtils.degToRad(18);
  accretionDisk.rotation.x = THREE.MathUtils.degToRad(9);
  accretionDisk.raycast = () => {};
  group.add(accretionDisk);

  // 4. Camera-oriented Gargantua upper & lower lensed halo arches behind the black void
  const lensGeo = new THREE.PlaneGeometry(R * 10.2, R * 10.2);
  const lensMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uMassScale: { value: 1.0 },
      uQuality: { value: 0.7 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uMassScale;
      uniform float uQuality;
      varying vec2 vUv;

      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        // Tilt the lensed halo to match Gargantua's 18-degree accretion disk lean
        float c = cos(-0.31);
        float s = sin(-0.31);
        vec2 q = vec2(p.x * c - p.y * s, p.x * s + p.y * c);

        // Gently stretch horizontally into classic upper & lower gravitational lensing arches
        float r = length(vec2(q.x * 0.96, q.y * 1.08));
        if (r > 1.0 || r < 0.19) discard;

        // Bright thin bent arches strongest above (+y) and below (-y) the black shadow
        float archWeight = 0.28 + 0.72 * pow(abs(q.y) / max(r, 0.001), 0.78);
        float innerArch = exp(-pow((r - 0.275) / 0.068, 2.0));
        float outerArch = exp(-pow((r - 0.36) / 0.145, 2.0)) * 0.56;

        float ang = atan(q.y, q.x);
        float stria = 0.72 + 0.28 * sin(r * 64.0 + sin(ang * 4.0) * 1.4 - uTime * 1.1) * (0.45 + 0.55 * uQuality);

        // Match Doppler left-right brightness asymmetry
        float asym = clamp(1.0 + (q.x / max(r, 0.1)) * 0.42, 0.55, 1.45);
        float softHalo = pow(clamp(1.0 - r, 0.0, 1.0), 2.8) * 0.26;

        float alpha = clamp((innerArch * 0.95 + outerArch) * archWeight * stria * asym + softHalo, 0.0, 1.0);
        alpha *= smoothstep(0.19, 0.235, r) * (0.85 + uMassScale * 0.12);

        vec3 col = mix(vec3(0.86, 0.26, 0.05), vec3(1.0, 0.78, 0.38), innerArch);
        col = mix(col, vec3(1.0, 0.95, 0.84), pow(innerArch, 2.2) * 0.78);
        gl_FragColor = vec4(col * asym, alpha);
      }
    `,
  });
  const lensHalo = new THREE.Mesh(lensGeo, lensMat);
  lensHalo.raycast = () => {};
  group.add(lensHalo);

  return {
    data: BLACK_HOLE_DATA,
    group,
    mesh,
    photonRing,
    accretionDisk,
    diskGeo,
    diskMat,
    lensHalo,
    lensGeo,
    lensMat,
    worldPos: new THREE.Vector3(72, 10, -46),
    velocity: new THREE.Vector3(-9.5, -1.2, 6.2),
    mu: 4600,
    muSun: 420,
    setQuality(isCinema) {
      diskMat.uniforms.uQuality.value = isCinema ? 1.0 : 0.45;
      lensMat.uniforms.uQuality.value = isCinema ? 1.0 : 0.45;
    },
    updateFx(shaderTime, cameraQuat) {
      diskMat.uniforms.uTime.value = shaderTime;
      lensMat.uniforms.uTime.value = shaderTime;
      lensHalo.quaternion.copy(cameraQuat);
    },
    dispose() {
      coreMat.dispose();
      photonMat.dispose();
      diskGeo.dispose();
      diskMat.dispose();
      lensGeo.dispose();
      lensMat.dispose();
    },
  };
}

/**
 * Animated Solar Tidal Stream ribbon (ZERO per-frame allocations!)
 * Stretches a curved glowing plasma bridge from the Sun's nearest surface limb
 * into the black hole's accretion disk when Sandbox brings them close together.
 */
export function buildSolarTidalStream(segments = 28) {
  const vertexCount = (segments + 1) * 2;
  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const indices = new Uint16Array(segments * 6);

  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    uvs[i * 4] = t;
    uvs[i * 4 + 1] = 0;
    uvs[i * 4 + 2] = t;
    uvs[i * 4 + 3] = 1;
    if (i < segments) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      const base = i * 6;
      indices[base] = a;
      indices[base + 1] = c;
      indices[base + 2] = b;
      indices[base + 3] = b;
      indices[base + 4] = c;
      indices[base + 5] = d;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uStrength: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uStrength;
      varying vec2 vUv;

      void main() {
        float crossEdge = pow(sin(vUv.y * 3.14159265), 1.45);
        float flowA = 0.5 + 0.5 * sin(vUv.x * 22.0 - uTime * 5.2 + vUv.y * 3.0);
        float flowB = 0.5 + 0.5 * cos(vUv.x * 38.0 - uTime * 7.8 - vUv.y * 4.5);
        float filament = 0.42 + flowA * 0.4 + flowB * 0.28;
        float endFade = smoothstep(0.0, 0.1, vUv.x) * smoothstep(1.0, 0.88, vUv.x);

        float alpha = crossEdge * filament * endFade * uStrength * 0.92;
        if (alpha < 0.008) discard;

        vec3 sunHot = vec3(1.0, 0.92, 0.62);
        vec3 plasmaMid = vec3(1.0, 0.46, 0.08);
        vec3 bhRim = vec3(1.0, 0.84, 0.52);

        vec3 col = mix(sunHot, plasmaMid, smoothstep(0.05, 0.55, vUv.x));
        col = mix(col, bhRim, smoothstep(0.65, 1.0, vUv.x));
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'SolarTidalStream';
  mesh.frustumCulled = false;
  mesh.visible = false;
  mesh.raycast = () => {};

  // Hoisted scratch vectors (strictly zero allocations per frame)
  const _dir = new THREE.Vector3();
  const _p0 = new THREE.Vector3();
  const _p1 = new THREE.Vector3();
  const _p2 = new THREE.Vector3();
  const _side = new THREE.Vector3();
  const _perp = new THREE.Vector3();
  const _pt = new THREE.Vector3();
  const _next = new THREE.Vector3();
  const _tan = new THREE.Vector3();

  return {
    mesh,
    update(active, sunPos, sunRadius, bhPos, bhHorizon, cameraPos, shaderTime) {
      if (!active) {
        mesh.visible = false;
        return;
      }
      _dir.subVectors(bhPos, sunPos);
      const dist = _dir.length();
      const maxRange = 78.0;
      if (dist > maxRange || dist < sunRadius + bhHorizon * 0.8) {
        mesh.visible = false;
        return;
      }

      const strength = Math.pow(Math.max(0, 1.0 - (dist - 12.0) / (maxRange - 12.0)), 1.3);
      if (strength < 0.03) {
        mesh.visible = false;
        return;
      }

      _dir.divideScalar(dist);
      // Anchor start on Sun's limb facing black hole; end spiraling into accretion rim
      _p0.copy(sunPos).addScaledVector(_dir, sunRadius * 0.92);
      _p2.copy(bhPos).addScaledVector(_dir, -bhHorizon * 1.45);
      // Control point bows sideways slightly for an authentic sweeping tidal arc
      _side.set(-_dir.z, 0.35, _dir.x).normalize();
      _p1.lerpVectors(_p0, _p2, 0.48).addScaledVector(_side, Math.min(18.0, dist * 0.28));

      const arr = geometry.attributes.position.array;
      for (let i = 0; i <= segments; i += 1) {
        const t = i / segments;
        const it = 1 - t;
        _pt.set(
          it * it * _p0.x + 2 * it * t * _p1.x + t * t * _p2.x,
          it * it * _p0.y + 2 * it * t * _p1.y + t * t * _p2.y,
          it * it * _p0.z + 2 * it * t * _p1.z + t * t * _p2.z,
        );

        // Compute curve tangent & camera-facing ribbon perpendicular
        _next.set(
          2 * it * (_p1.x - _p0.x) + 2 * t * (_p2.x - _p1.x),
          2 * it * (_p1.y - _p0.y) + 2 * t * (_p2.y - _p1.y),
          2 * it * (_p1.z - _p0.z) + 2 * t * (_p2.z - _p1.z),
        );
        _tan.subVectors(cameraPos, _pt);
        _perp.crossVectors(_next, _tan).normalize();

        // Taper wide from Sun surface down into tighter glowing siphon near black hole
        const width = (2.15 * (1.0 - t * 0.62) + Math.sin(t * 9.0 - shaderTime * 3.0) * 0.2) * (0.6 + strength * 0.6);

        const idx = i * 6;
        arr[idx] = _pt.x + _perp.x * width;
        arr[idx + 1] = _pt.y + _perp.y * width;
        arr[idx + 2] = _pt.z + _perp.z * width;
        arr[idx + 3] = _pt.x - _perp.x * width;
        arr[idx + 4] = _pt.y - _perp.y * width;
        arr[idx + 5] = _pt.z - _perp.z * width;
      }

      geometry.attributes.position.needsUpdate = true;
      material.uniforms.uTime.value = shaderTime;
      material.uniforms.uStrength.value = strength;
      mesh.visible = true;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
