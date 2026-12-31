/**
 * Deep-Space FX Module — Zoom-Out Spiral Galaxy, Distant Comets & Shooting Stars
 *
 * Strictly zero per-frame allocations and ultra-lightweight for ~60 FPS on iGPU:
 * - Realistic astrophotography logarithmic spiral galaxy (1 quad, 2 tris) that
 *   stays hidden close-up and smoothly crossfades in as the camera zooms far
 *   out past the outer planets & Kuiper Belt.
 * - Pool of 4 distant icy background comets gliding well outside planetary
 *   sightlines with soft feathered wakes pointing away from the Sun.
 * - Pool of 5 recycled fast shooting-star streaks across the celestial sphere.
 */

import * as THREE from 'three';

function createSeededRng(seed = 0x6a1a8c31) {
  let s = seed >>> 0;
  return () => {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Logarithmic spiral galaxy plane resembling real astrophotography:
 * warm golden core bulge, blue-white star-forming spiral arms, dark dust
 * lanes along leading arm edges, and subtle H-II rose knots.
 * Invisible during close-up/overview shots; fades in smoothly past ~135u.
 */
export function buildSpiralGalaxy() {
  const geo = new THREE.PlaneGeometry(1240, 1240);
  geo.rotateX(-Math.PI / 2);

  const galaxyGroup = new THREE.Group();
  galaxyGroup.name = 'ZoomOutSpiralGalaxy';
  galaxyGroup.position.set(0, 0, 0);
  galaxyGroup.rotation.set(0, 0.35, 0);
  galaxyGroup.visible = false;

  const layers = [];
  // 7 stacked thick cloud layers spanning y = -34..+34 (thick smoky body + bright glowing arms)
  const layerConfigs = [
    { y: -32, scale: 0.94, rotY: -0.14, smoke: 1.0, density: 0.62, additive: false, order: 6 },
    { y: -18, scale: 1.00, rotY: -0.06, smoke: 1.0, density: 0.78, additive: false, order: 6 },
    { y: -7,  scale: 1.03, rotY: -0.02, smoke: 1.0, density: 0.92, additive: false, order: 6 },
    { y: 0,   scale: 1.05, rotY:  0.00, smoke: 1.0, density: 1.00, additive: false, order: 6 },
    { y: 8,   scale: 1.02, rotY:  0.03, smoke: 1.0, density: 0.88, additive: false, order: 6 },
    { y: 20,  scale: 0.98, rotY:  0.08, smoke: 1.0, density: 0.72, additive: false, order: 6 },
    { y: 34,  scale: 0.92, rotY:  0.15, smoke: 0.0, density: 0.56, additive: true,  order: 7 },
  ];

  const vertexShader = /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `;

  const fragmentShader = /* glsl */ `
    uniform float uOpacity;
    uniform float uTime;
    uniform float uDensity;
    uniform float uLayerSeed;
    uniform float uIsSmoke;
    varying vec2 vUv;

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
      for (int i = 0; i < 4; i++) {
        v += a * noise2D(p);
        p = p * 2.08 + vec2(11.3, 19.7);
        a *= 0.48;
      }
      return v;
    }

    void main() {
      if (uOpacity < 0.005) discard;

      vec2 p = vUv * 2.0 - 1.0;
      vec2 q = vec2(p.x, p.y * 1.06);
      float r = length(q);
      if (r > 1.0) discard;

      float ang = atan(q.y, q.x) + uTime * 0.004 + uLayerSeed * 0.08;
      float logR = log(r + 0.075);

      float warp = (fbm2D(q * 3.6 + vec2(1.7 + uLayerSeed, -2.3)) - 0.5) * 0.62;
      float fine = fbm2D(q * 8.5 + vec2(-4.1, 2.8 + uLayerSeed * 0.5));

      float armPhase = ang - logR * 2.75 + warp * 1.7;
      float primaryArms = pow(0.5 + 0.5 * cos(armPhase * 2.0), 1.85);
      float secondarySpurs = pow(0.5 + 0.5 * cos(armPhase * 2.0 + 1.55 + fine * 1.2), 2.8) * 0.52;
      float arms = clamp(primaryArms + secondarySpurs, 0.0, 1.0);

      // Thick smoky dust clouds enveloping the center & spiral lanes
      float bulge = exp(-r * r * 14.0) * 1.35 + exp(-r * 4.8) * 0.58;
      float armCloud = smoothstep(0.98, 0.20, r) * (0.34 + 0.66 * arms) * (0.48 + 0.72 * fine);
      float edgeFeather = smoothstep(1.0, 0.28, r) * smoothstep(0.98, 0.55, max(abs(p.x), abs(p.y)));

      // Rich smoky cosmic palette: warm creamy core -> dusty amber -> deep smoky slate-blue arms
      vec3 colCore = vec3(0.98, 0.86, 0.64);
      vec3 colBulge = vec3(0.84, 0.56, 0.34);
      vec3 colArmBlue = vec3(0.32, 0.50, 0.78);
      vec3 colSmoke = vec3(0.16, 0.19, 0.28);
      vec3 colHii = vec3(0.84, 0.34, 0.48);

      vec3 col = mix(colSmoke, colArmBlue, arms * (0.48 + 0.52 * fine));
      col = mix(col, colBulge, exp(-r * 3.8));
      col = mix(col, colCore, exp(-r * r * 18.0));

      float hiiMask = smoothstep(0.66, 0.86, fine) * primaryArms * smoothstep(0.16, 0.34, r) * smoothstep(0.76, 0.44, r);
      col = mix(col, colHii, hiiMask * 0.48);

      // Smooth circular Gaussian pinpoint star clusters
      vec2 starCell = q * 118.0;
      vec2 starId = floor(starCell);
      vec2 starUv = fract(starCell) - 0.5;
      vec2 jitter = vec2(hash21(starId + 1.7 + uLayerSeed), hash21(starId + 9.3)) - 0.5;
      float sDist = length(starUv - jitter * 0.55);
      float sExist = step(0.955, hash21(starId + uLayerSeed));
      float starDot = exp(-sDist * sDist * 48.0) * sExist * (arms + exp(-r * 7.5));
      col += vec3(0.88, 0.92, 1.0) * starDot * 0.42;

      float density = (bulge + armCloud) * edgeFeather * uDensity * uOpacity;
      // Normal-blended smoky layers veil planets inside cleanly; additive top glow adds luminosity
      float alpha = uIsSmoke > 0.5
        ? clamp(density * 0.72, 0.0, 0.88)
        : clamp(density * 0.52, 0.0, 0.68);
      if (alpha < 0.004) discard;
      gl_FragColor = vec4(col, alpha);
    }
  `;

  for (let i = 0; i < layerConfigs.length; i += 1) {
    const cfg = layerConfigs[i];
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: { value: 0.0 },
        uTime: { value: 0.0 },
        uDensity: { value: cfg.density },
        uLayerSeed: { value: i * 1.73 },
        uIsSmoke: { value: cfg.smoke },
      },
      transparent: true,
      depthWrite: false,
      blending: cfg.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
      vertexShader,
      fragmentShader,
    });
    const m = new THREE.Mesh(geo, mat);
    m.position.y = cfg.y;
    m.rotation.y = cfg.rotY;
    m.scale.setScalar(cfg.scale);
    m.renderOrder = cfg.order;
    m.raycast = () => {};
    galaxyGroup.add(m);
    layers.push({ mesh: m, mat });
  }

  let currentOpacity = 0.0;
  let lastTime = 0;

  return {
    mesh: galaxyGroup,
    material: layers[3].mat,
    update(cameraPos, shaderTime) {
      const dt = lastTime > 0 ? Math.min(0.1, Math.max(0.0, shaderTime - lastTime)) : 0.016;
      lastTime = shaderTime;

      const dist = cameraPos.length();
      // Keep planets crystal-clear up to ~145u; engulf softly inside thick smoky galaxy past ~295u
      const targetOpacity = THREE.MathUtils.smoothstep(dist, 145.0, 295.0);
      currentOpacity = THREE.MathUtils.lerp(currentOpacity, targetOpacity, 1.0 - Math.exp(-dt * 4.5));
      const isVisible = currentOpacity > 0.005;
      galaxyGroup.visible = isVisible;
      if (isVisible) {
        for (let i = 0; i < layers.length; i += 1) {
          layers[i].mat.uniforms.uOpacity.value = currentOpacity;
          layers[i].mat.uniforms.uTime.value = shaderTime;
        }
      }
    },
    dispose() {
      geo.dispose();
      for (let i = 0; i < layers.length; i += 1) {
        layers[i].mat.dispose();
      }
    },
  };
}

/**
 * Pool of distant icy background comets gliding well outside main planet
 * sightlines with subtle glowing comas and feathered wakes pointing away from Sun.
 */
export function buildDistantComets(softDotTex, count = 4) {
  const rng = createSeededRng(0xc0ae7501);
  const group = new THREE.Group();
  group.name = 'DistantComets';

  const items = [];
  const headMatShared = new THREE.SpriteMaterial({
    map: softDotTex,
    color: new THREE.Color('#9cdfff'),
    transparent: true,
    opacity: 0.72,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });

  const wakeMatShared = new THREE.ShaderMaterial({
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
      varying vec2 vUv;
      void main() {
        float lenFade = smoothstep(0.0, 0.1, vUv.y) * pow(clamp(1.0 - vUv.y, 0.0, 1.0), 2.1);
        float wFade = smoothstep(0.0, 0.5, 1.0 - abs(vUv.x * 2.0 - 1.0));
        vec3 col = mix(vec3(0.76, 0.92, 1.0), vec3(0.28, 0.58, 0.95), vUv.y);
        gl_FragColor = vec4(col, lenFade * wFade * 0.48);
      }
    `,
  });

  for (let i = 0; i < count; i += 1) {
    const semiMajor = 175 + rng() * 95;
    const ecc = 0.25 + rng() * 0.3;
    const incX = (rng() - 0.5) * 1.1;
    const ascY = (i / count) * Math.PI * 2 + rng() * 0.8;
    const speed = 0.025 + rng() * 0.025;
    const angle = rng() * Math.PI * 2;
    const tailLen = 14 + rng() * 14;

    const head = new THREE.Sprite(headMatShared);
    head.scale.setScalar(2.4 + rng() * 1.4);
    head.raycast = () => {};
    group.add(head);

    const wakePositions = new Float32Array(12); // 2-segment quad (4 verts)
    const wakeUvs = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
    const wakeGeo = new THREE.BufferGeometry();
    wakeGeo.setAttribute('position', new THREE.BufferAttribute(wakePositions, 3));
    wakeGeo.setAttribute('uv', new THREE.BufferAttribute(wakeUvs, 2));
    wakeGeo.setIndex([0, 2, 1, 1, 2, 3]);

    const wake = new THREE.Mesh(wakeGeo, wakeMatShared);
    wake.frustumCulled = false;
    wake.raycast = () => {};
    group.add(wake);

    items.push({
      head,
      wake,
      wakeGeo,
      semiMajor,
      p: semiMajor * (1 - ecc * ecc),
      ecc,
      speed,
      angle,
      tailLen,
      planeQuat: new THREE.Quaternion().setFromEuler(new THREE.Euler(incX, ascY, 0)),
    });
  }

  // Hoisted scratch vectors (zero per-frame allocations)
  const _pos = new THREE.Vector3();
  const _away = new THREE.Vector3();
  const _tip = new THREE.Vector3();
  const _toCam = new THREE.Vector3();
  const _perp = new THREE.Vector3();

  return {
    group,
    update(simDt, sunPos, cameraPos) {
      for (let i = 0; i < items.length; i += 1) {
        const c = items[i];
        c.angle += c.speed * simDt;
        const r = c.p / (1 + c.ecc * Math.cos(c.angle));
        _pos.set(Math.cos(c.angle) * r, 0, Math.sin(c.angle) * r).applyQuaternion(c.planeQuat);
        c.head.position.copy(_pos);

        _away.subVectors(_pos, sunPos).normalize();
        _tip.copy(_pos).addScaledVector(_away, c.tailLen);
        _toCam.subVectors(cameraPos, _pos);
        _perp.crossVectors(_away, _toCam);
        if (_perp.lengthSq() < 1e-6) _perp.set(0, 1, 0);
        else _perp.normalize();

        const arr = c.wakeGeo.attributes.position.array;
        const wBase = 0.55;
        const wTip = 2.4;
        arr[0] = _pos.x + _perp.x * wBase;
        arr[1] = _pos.y + _perp.y * wBase;
        arr[2] = _pos.z + _perp.z * wBase;
        arr[3] = _pos.x - _perp.x * wBase;
        arr[4] = _pos.y - _perp.y * wBase;
        arr[5] = _pos.z - _perp.z * wBase;
        arr[6] = _tip.x + _perp.x * wTip;
        arr[7] = _tip.y + _perp.y * wTip;
        arr[8] = _tip.z + _perp.z * wTip;
        arr[9] = _tip.x - _perp.x * wTip;
        arr[10] = _tip.y - _perp.y * wTip;
        arr[11] = _tip.z - _perp.z * wTip;
        c.wakeGeo.attributes.position.needsUpdate = true;
      }
    },
    dispose() {
      headMatShared.dispose();
      wakeMatShared.dispose();
      for (const c of items) {
        c.wakeGeo.dispose();
      }
    },
  };
}

/**
 * Pool of occasional fast shooting-star streaks across the outer celestial sphere
 * (zero per-frame allocations, recycled timers).
 */
export function buildShootingStars(count = 5) {
  const rng = createSeededRng(0xfeedface);
  const pool = [];
  const group = new THREE.Group();
  group.name = 'ShootingStars';

  for (let i = 0; i < count; i += 1) {
    const positions = new Float32Array(6);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.LineBasicMaterial({
      color: new THREE.Color(i % 2 === 0 ? '#d6f4ff' : '#fff0d4'),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const line = new THREE.Line(geo, mat);
    line.frustumCulled = false;
    group.add(line);

    pool.push({
      line,
      geo,
      mat,
      active: false,
      cooldown: 1.0 + rng() * 4.5,
      life: 0,
      maxLife: 0.65,
      start: new THREE.Vector3(),
      vel: new THREE.Vector3(),
    });
  }

  const _head = new THREE.Vector3();
  const _tail = new THREE.Vector3();

  return {
    group,
    update(dt) {
      for (let i = 0; i < pool.length; i += 1) {
        const m = pool[i];
        if (!m.active) {
          m.cooldown -= dt;
          if (m.cooldown <= 0) {
            m.active = true;
            m.life = 0;
            m.maxLife = 0.48 + rng() * 0.48;
            const theta = rng() * Math.PI * 2;
            const phi = 0.22 + rng() * 1.15;
            const radius = 215 + rng() * 95;
            m.start.set(
              radius * Math.sin(phi) * Math.cos(theta),
              radius * Math.cos(phi),
              radius * Math.sin(phi) * Math.sin(theta),
            );
            m.vel.set(rng() - 0.5, -(0.22 + rng() * 0.42), rng() - 0.5).normalize().multiplyScalar(175 + rng() * 65);
          }
          continue;
        }

        m.life += dt;
        const t = m.life / m.maxLife;
        if (t >= 1) {
          m.active = false;
          m.mat.opacity = 0;
          m.cooldown = 2.2 + rng() * 5.8;
          continue;
        }

        const arr = m.geo.attributes.position.array;
        _head.copy(m.start).addScaledVector(m.vel, m.life);
        _tail.copy(m.start).addScaledVector(m.vel, Math.max(0, m.life - 0.14));
        arr[0] = _tail.x;
        arr[1] = _tail.y;
        arr[2] = _tail.z;
        arr[3] = _head.x;
        arr[4] = _head.y;
        arr[5] = _head.z;
        m.geo.attributes.position.needsUpdate = true;
        m.mat.opacity = Math.sin(t * Math.PI) * 0.88;
      }
    },
    dispose() {
      for (let i = 0; i < pool.length; i += 1) {
        pool[i].geo.dispose();
        pool[i].mat.dispose();
      }
    },
  };
}
