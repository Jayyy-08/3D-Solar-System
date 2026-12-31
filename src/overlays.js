/**
 * Modular spatial overlays and FX helpers for the 3D Solar System:
 * - Toggleable ecliptic polar/radial grid (1 draw call via LineSegments)
 * - Concentric AU distance rulers with crisp procedural Canvas sprite labels
 * - Orbital inclination comparison mode (stems + visual tilt exaggeration)
 * - Expanding Supernova / Eject shockwave ring FX
 */

import * as THREE from 'three';

function createAuLabelSprite(text, color = '#7bd6ff') {
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 48;
  const ctx = canvas.getContext('2d');

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = 'rgba(4, 12, 28, 0.72)';
  ctx.strokeStyle = 'rgba(86, 198, 255, 0.5)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(10, 6, 140, 36, 8);
  ctx.fill();
  ctx.stroke();

  ctx.font = 'bold 20px ui-monospace, Menlo, Consolas, monospace';
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 80, 25);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;

  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(8.2, 2.45, 1);
  sprite.raycast = () => {};
  return sprite;
}

/**
 * Creates a crisp subtle polar ecliptic grid sitting cleanly at y = -0.25.
 */
export function buildEclipticGrid(maxRadius = 148, rings = 8, spokes = 24) {
  const positions = [];
  const y = -0.25;

  // Concentric circles
  const ringSegs = 96;
  for (let rIdx = 1; rIdx <= rings; rIdx += 1) {
    const r = (rIdx / rings) * maxRadius;
    for (let i = 0; i < ringSegs; i += 1) {
      const a0 = (i / ringSegs) * Math.PI * 2;
      const a1 = ((i + 1) / ringSegs) * Math.PI * 2;
      positions.push(Math.cos(a0) * r, y, Math.sin(a0) * r);
      positions.push(Math.cos(a1) * r, y, Math.sin(a1) * r);
    }
  }

  // Radial spokes
  for (let s = 0; s < spokes; s += 1) {
    const a = (s / spokes) * Math.PI * 2;
    positions.push(Math.cos(a) * 10, y, Math.sin(a) * 10);
    positions.push(Math.cos(a) * maxRadius, y, Math.sin(a) * maxRadius);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const mat = new THREE.LineBasicMaterial({
    color: new THREE.Color('#3ca6e8'),
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
  });

  const grid = new THREE.LineSegments(geo, mat);
  grid.name = 'EclipticGrid';
  grid.visible = false;
  grid.raycast = () => {};
  return grid;
}

/**
 * Concentric AU distance marker rings matched to the compressed planet distances.
 */
export function buildAuRulers() {
  const group = new THREE.Group();
  group.name = 'AuRulers';
  group.visible = false;

  const markers = [
    { label: '1 AU · EARTH', radius: 23.2, color: '#56c6ff' },
    { label: '5 AU · JUPITER', radius: 51.0, color: '#e6b882' },
    { label: '10 AU · SATURN', radius: 70.0, color: '#ebd098' },
    { label: '20 AU · URANUS', radius: 88.0, color: '#78e6f0' },
    { label: '30 AU · NEPTUNE', radius: 104.0, color: '#6b9cff' },
    { label: 'KUIPER ~40 AU', radius: 126.0, color: '#9ab6db' },
  ];

  const segs = 128;
  for (let m = 0; m < markers.length; m += 1) {
    const { label, radius, color } = markers[m];
    const pts = [];
    for (let i = 0; i < segs; i += 1) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(Math.cos(a) * radius, -0.15, Math.sin(a) * radius);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const mat = new THREE.LineBasicMaterial({
      color: new THREE.Color(color),
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    const ring = new THREE.LineLoop(geo, mat);
    ring.raycast = () => {};
    group.add(ring);

    const sprite = createAuLabelSprite(label, color);
    const angle = m % 2 === 0 ? Math.PI * 0.42 : -Math.PI * 0.42;
    sprite.position.set(Math.cos(angle) * radius, 1.35, Math.sin(angle) * radius);
    group.add(sprite);
  }

  return group;
}

/**
 * Expanding additive shockwave ring + flash triggered by "Supernova / Eject".
 */
export function buildSupernovaShockwave() {
  const geo = new THREE.RingGeometry(0.75, 1.0, 96);
  geo.rotateX(-Math.PI / 2);

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uProgress: { value: 1.0 },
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
      uniform float uProgress;
      varying vec2 vUv;
      void main() {
        float fade = pow(max(1.0 - uProgress, 0.0), 1.6);
        vec3 col = mix(vec3(0.35, 0.85, 1.0), vec3(1.0, 0.72, 0.3), 1.0 - uProgress);
        gl_FragColor = vec4(col * (1.4 + (1.0 - uProgress) * 1.2), fade * 0.92);
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'SupernovaShockwave';
  mesh.visible = false;
  mesh.raycast = () => {};

  let active = false;
  let progress = 1.0;

  return {
    mesh,
    trigger(origin) {
      active = true;
      progress = 0.0;
      mesh.position.copy(origin);
      mesh.scale.setScalar(2.0);
      mat.uniforms.uProgress.value = 0.0;
      mesh.visible = true;
    },
    update(dt) {
      if (!active) return;
      progress += dt * 0.58;
      if (progress >= 1.0) {
        active = false;
        mesh.visible = false;
        return;
      }
      const ease = 1.0 - Math.pow(1.0 - progress, 2.2);
      mesh.scale.setScalar(2.5 + ease * 150.0);
      mat.uniforms.uProgress.value = progress;
    },
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}

/**
 * Helper to safely dispose overlay groups (geometries, materials, sprite maps).
 */
export function disposeObjectTree(root) {
  root.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose();
    if (obj.material) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m.map && m.map.isCanvasTexture) m.map.dispose();
        m.dispose();
      }
    }
  });
}
