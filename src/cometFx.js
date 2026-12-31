/**
 * Realistic Dual-Tail Comet Shader Module
 *
 * Replaces hard-edged ConeGeometry comet tails with two camera-facing,
 * feathered additive GLSL plasma/dust ribbons (zero per-frame allocations):
 * - Ion tail: narrow, straight, wispy blue-cyan plasma pointing radially away
 *   from the Sun with animated longitudinal FBM streaks.
 * - Dust tail: wider, softer pale-cream/amber-white tail fanning outward and
 *   curving gently opposite the comet's orbital velocity vector.
 * - Both tails feather cleanly lengthwise and widthwise and scale subtly with
 *   Sun proximity.
 */

import * as THREE from 'three';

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
    float a = 0.55;
    for (int i = 0; i < 3; i++) {
      v += a * noise2D(p);
      p = p * 2.05 + vec2(13.7, 7.9);
      a *= 0.48;
    }
    return v;
  }
`;

function createTailRibbonGeometry(segmentsY = 14) {
  const vertexCount = (segmentsY + 1) * 2;
  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const indices = new Uint16Array(segmentsY * 6);

  for (let i = 0; i <= segmentsY; i += 1) {
    const v = i / segmentsY;
    uvs[i * 4] = 0;
    uvs[i * 4 + 1] = v;
    uvs[i * 4 + 2] = 1;
    uvs[i * 4 + 3] = v;

    if (i < segmentsY) {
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

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  return geo;
}

function createTailMaterial({ colorCore, colorTip, speed, streakScaleX, streakScaleY, opacity }) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uProximity: { value: 1.0 },
      uCore: { value: new THREE.Color(colorCore) },
      uTip: { value: new THREE.Color(colorTip) },
      uSpeed: { value: speed },
      uScaleX: { value: streakScaleX },
      uScaleY: { value: streakScaleY },
      uOpacity: { value: opacity },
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
      uniform float uProximity;
      uniform vec3 uCore;
      uniform vec3 uTip;
      uniform float uSpeed;
      uniform float uScaleX;
      uniform float uScaleY;
      uniform float uOpacity;

      varying vec2 vUv;

      ${GLSL_NOISE_2D}

      void main() {
        // Exact dual-axis feathering
        float lenFade = smoothstep(0.0, 0.08, vUv.y) * pow(clamp(1.0 - vUv.y, 0.0, 1.0), 2.2);
        float widthMask = smoothstep(0.0, 0.5, 1.0 - abs(vUv.x * 2.0 - 1.0));

        // Animated longitudinal FBM streaks flowing away from the comet head
        float n1 = fbm2D(vec2((vUv.x - 0.5) * uScaleX, vUv.y * uScaleY - uTime * uSpeed));
        float n2 = noise2D(vec2((vUv.x - 0.5) * (uScaleX * 1.9), vUv.y * (uScaleY * 1.5) - uTime * uSpeed * 1.45));
        float streaks = clamp(0.45 + n1 * 0.55 + (n2 - 0.5) * 0.35, 0.0, 1.2);

        float alpha = lenFade * widthMask * streaks * uOpacity * (0.6 + 0.45 * uProximity);
        if (alpha < 0.005) discard;

        vec3 col = mix(uCore, uTip, pow(vUv.y, 0.72));
        col *= (0.85 + 0.3 * n1);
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
}

export function buildDualTailComet(data, sharedMoonGeo, createSoftDotTexture) {
  const orbitPlane = new THREE.Group();
  orbitPlane.name = 'CometOrbitPlane';
  orbitPlane.rotation.y = THREE.MathUtils.degToRad(data.ascendingNodeDeg);
  orbitPlane.rotation.x = THREE.MathUtils.degToRad(data.inclinationDeg);

  // Build true elliptical orbit track
  const segments = 160;
  const trackPositions = new Float32Array(segments * 3);
  const { semiMajorAxis: a, eccentricity: e } = data;
  const p = a * (1 - e * e);

  for (let i = 0; i < segments; i += 1) {
    const theta = (i / segments) * Math.PI * 2;
    const r = p / (1 + e * Math.cos(theta));
    trackPositions[i * 3] = Math.cos(theta) * r;
    trackPositions[i * 3 + 1] = 0;
    trackPositions[i * 3 + 2] = Math.sin(theta) * r;
  }

  const trackGeo = new THREE.BufferGeometry();
  trackGeo.setAttribute('position', new THREE.BufferAttribute(trackPositions, 3));
  const trackMat = new THREE.LineBasicMaterial({
    color: new THREE.Color('#6ee2ff'),
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
  });
  const orbitLine = new THREE.LineLoop(trackGeo, trackMat);
  orbitPlane.add(orbitLine);

  const pivot = new THREE.Group();
  orbitPlane.add(pivot);

  // Icy glowing nucleus
  const nucleusMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#eafbff'),
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(sharedMoonGeo, nucleusMat);
  mesh.name = data.name;
  mesh.scale.setScalar(data.radius);
  mesh.userData.bodyId = data.id;
  pivot.add(mesh);

  // Tight glowing icy coma anchored to nucleus
  const coma = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: createSoftDotTexture(),
      color: new THREE.Color('#a8ecff'),
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  coma.scale.setScalar(2.8);
  coma.raycast = () => {};
  pivot.add(coma);

  // World-space dual-tail ribbon meshes (parented under a separate scene group so
  // vertex coordinates match world space cleanly with zero quaternion gymnastics!)
  const tailsGroup = new THREE.Group();
  tailsGroup.name = 'CometDualTails';

  const ionSegs = 14;
  const ionGeo = createTailRibbonGeometry(ionSegs);
  const ionMat = createTailMaterial({
    colorCore: '#c8f6ff',
    colorTip: '#247eff',
    speed: 1.55,
    streakScaleX: 8.5,
    streakScaleY: 3.4,
    opacity: 0.82,
  });
  const ionTail = new THREE.Mesh(ionGeo, ionMat);
  ionTail.frustumCulled = false;
  ionTail.raycast = () => {};
  tailsGroup.add(ionTail);

  const dustSegs = 16;
  const dustGeo = createTailRibbonGeometry(dustSegs);
  const dustMat = createTailMaterial({
    colorCore: '#fff3d4',
    colorTip: '#d99a56',
    speed: 0.65,
    streakScaleX: 4.5,
    streakScaleY: 2.2,
    opacity: 0.52,
  });
  const dustTail = new THREE.Mesh(dustGeo, dustMat);
  dustTail.frustumCulled = false;
  dustTail.raycast = () => {};
  tailsGroup.add(dustTail);

  // Hoisted scratch vectors (strictly zero allocations per frame)
  const worldPos = new THREE.Vector3();
  const prevWorldPos = new THREE.Vector3();
  const orbVelDir = new THREE.Vector3(1, 0, 0);
  const _awayDir = new THREE.Vector3();
  const _antiVelDir = new THREE.Vector3();
  const _pt = new THREE.Vector3();
  const _toCam = new THREE.Vector3();
  const _perp = new THREE.Vector3();
  const _tan = new THREE.Vector3();
  const _tmpNext = new THREE.Vector3();
  let initializedPos = false;

  function updateRibbon(geo, segs, startPos, mainDir, curveDir, length, baseWidth, tipWidth, curveAmt, camPos) {
    const arr = geo.attributes.position.array;
    for (let i = 0; i <= segs; i += 1) {
      const t = i / segs;
      const dist = t * length;
      const bend = t * t * curveAmt;
      _pt.copy(startPos).addScaledVector(mainDir, dist).addScaledVector(curveDir, bend);

      // Local forward tangent for camera-aligned billboarding
      const tNext = Math.min(1, t + 0.04);
      _tmpNext
        .copy(startPos)
        .addScaledVector(mainDir, tNext * length)
        .addScaledVector(curveDir, tNext * tNext * curveAmt);
      _tan.subVectors(_tmpNext, _pt);
      _toCam.subVectors(camPos, _pt);
      _perp.crossVectors(_tan, _toCam);
      if (_perp.lengthSq() < 1e-6) _perp.set(0, 1, 0);
      else _perp.normalize();

      const halfW = (baseWidth + (tipWidth - baseWidth) * t) * 0.5;
      const idx = i * 6;
      arr[idx] = _pt.x + _perp.x * halfW;
      arr[idx + 1] = _pt.y + _perp.y * halfW;
      arr[idx + 2] = _pt.z + _perp.z * halfW;
      arr[idx + 3] = _pt.x - _perp.x * halfW;
      arr[idx + 4] = _pt.y - _perp.y * halfW;
      arr[idx + 5] = _pt.z - _perp.z * halfW;
    }
    geo.attributes.position.needsUpdate = true;
  }

  const comet = {
    data,
    orbitPlane,
    orbitLine,
    tailsGroup,
    pivot,
    mesh,
    coma,
    ionTail,
    dustTail,
    angle: data.initialAngle,
    worldPos,
    simMass: 0.001,
    updatePosition(sunPos, cameraPos, shaderTime = 0) {
      const r = p / (1 + e * Math.cos(this.angle));
      this.pivot.position.set(Math.cos(this.angle) * r, 0, Math.sin(this.angle) * r);
      this.mesh.getWorldPosition(this.worldPos);

      if (initializedPos) {
        _tan.subVectors(this.worldPos, prevWorldPos);
        if (_tan.lengthSq() > 1e-7) {
          orbVelDir.copy(_tan).normalize();
        }
      } else {
        // Compute analytical initial tangent slightly ahead along ellipse
        const aNext = this.angle + 0.02;
        const rNext = p / (1 + e * Math.cos(aNext));
        _tmpNext.set(Math.cos(aNext) * rNext, 0, Math.sin(aNext) * rNext);
        this.orbitPlane.localToWorld(_tmpNext);
        orbVelDir.subVectors(_tmpNext, this.worldPos).normalize();
        initializedPos = true;
      }
      prevWorldPos.copy(this.worldPos);

      // Radially away from Sun
      _awayDir.subVectors(this.worldPos, sunPos);
      const sunDist = Math.max(1.0, _awayDir.length());
      _awayDir.divideScalar(sunDist);

      // Curve direction: opposite orbital velocity vector
      _antiVelDir.copy(orbVelDir).negate();

      // Sun proximity scales tail length & brightness cleanly
      const proximity = Math.max(0.32, Math.min(1.4, 1.38 - sunDist / 68.0));
      this.coma.scale.setScalar(1.9 + proximity * 2.1);

      if (cameraPos) {
        // Ion tail: narrow, straight, wispy blue-cyan plasma strictly radially away from Sun
        updateRibbon(
          ionGeo,
          ionSegs,
          this.worldPos,
          _awayDir,
          _antiVelDir,
          10.5 + proximity * 14.0,
          0.42,
          1.75 + proximity * 0.65,
          0.0, // straight!
          cameraPos,
        );

        // Dust tail: wider, softer pale-cream/amber-white, curved gently opposite orbital velocity
        updateRibbon(
          dustGeo,
          dustSegs,
          this.worldPos,
          _awayDir,
          _antiVelDir,
          8.5 + proximity * 11.0,
          0.75,
          4.2 + proximity * 1.8,
          4.6 + proximity * 4.2, // gentle backward sweep!
          cameraPos,
        );

        ionMat.uniforms.uTime.value = shaderTime;
        ionMat.uniforms.uProximity.value = proximity;
        dustMat.uniforms.uTime.value = shaderTime;
        dustMat.uniforms.uProximity.value = proximity;
      }
    },
    dispose() {
      trackGeo.dispose();
      trackMat.dispose();
      nucleusMat.dispose();
      coma.material.dispose();
      ionGeo.dispose();
      ionMat.dispose();
      dustGeo.dispose();
      dustMat.dispose();
    },
  };

  orbitPlane.updateMatrixWorld(true);
  comet.updatePosition(new THREE.Vector3(0, 0, 0), new THREE.Vector3(14, 42, 114), 0);
  return comet;
}
