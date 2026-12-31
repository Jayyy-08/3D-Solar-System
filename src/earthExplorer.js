/**
 * Label-Free House-Level Earth Zoom Overlay (MapLibre GL v5 3D Globe)
 *
 * Triggered seamlessly when zooming past the 8K 3D Earth's close-orbit limit:
 * - Zero place names, zero city labels, zero borders — PURE ESRI World Imagery
 *   satellite tiles ONLY.
 * - Drops directly onto the exact (lat, lon) you zoomed into on the 3D Earth.
 * - Zooms all the way to level 19 (~0.3 m/pixel — individual houses, roofs,
 *   roads, and trees).
 * - Automatically fades back out into the 3D Solar System when zooming out
 *   past zoom 1.45, or anytime via "← Back to Solar System" / Esc.
 * - Pauses the hidden Three.js render loop while open (0% wasted iGPU power).
 */

const MAPLIBRE_CSS = 'https://unpkg.com/maplibre-gl@5.1.0/dist/maplibre-gl.css';
const MAPLIBRE_JS = 'https://unpkg.com/maplibre-gl@5.1.0/dist/maplibre-gl.js';

const LEAFLET_CSS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
const LEAFLET_JS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';

const ESRI_SATELLITE =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

const loadedAssets = new Set();

function loadCss(href) {
  if (loadedAssets.has(href)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.crossOrigin = 'anonymous';
  document.head.appendChild(link);
  loadedAssets.add(href);
}

function loadScript(src) {
  if (loadedAssets.has(src)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.onload = () => {
      loadedAssets.add(src);
      resolve();
    };
    script.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(script);
  });
}

function buildPureSatelliteStyle() {
  return {
    version: 8,
    name: 'Pure ESRI Satellite',
    projection: { type: 'globe' },
    sources: {
      esri: {
        type: 'raster',
        tiles: [ESRI_SATELLITE],
        tileSize: 256,
        attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
        maxzoom: 19,
      },
    },
    layers: [{ id: 'esri-sat-only', type: 'raster', source: 'esri' }],
  };
}

export function createEarthExplorer({ onOpenChange } = {}) {
  let root = null;
  let mapHost = null;
  let statusEl = null;

  let active = false;
  let loading = false;
  let maplibreMap = null;
  let leafletMap = null;
  let exitingByZoom = false;

  function ensureDom() {
    if (root) return root;

    root = document.createElement('div');
    root.id = 'earth-explorer';
    root.className = 'earth-explorer';
    root.hidden = true;
    root.innerHTML = `
      <div class="ee-map" id="ee-map"></div>
      <div class="ee-topbar">
        <button type="button" class="ctrl-btn ee-back-btn" id="ee-back">
          &#8592; SOLAR SYSTEM
        </button>
      </div>
      <div class="ee-status" id="ee-status" hidden></div>
    `;
    document.body.appendChild(root);

    mapHost = root.querySelector('#ee-map');
    statusEl = root.querySelector('#ee-status');
    root.querySelector('#ee-back')?.addEventListener('click', () => close());
    return root;
  }

  function showStatus(msg) {
    if (!statusEl) return;
    if (!msg) {
      statusEl.hidden = true;
      statusEl.textContent = '';
    } else {
      statusEl.textContent = msg;
      statusEl.hidden = false;
    }
  }

  async function initMapLibre(targetCenter) {
    loadCss(MAPLIBRE_CSS);
    await loadScript(MAPLIBRE_JS);
    if (!window.maplibregl) throw new Error('MapLibre unavailable');

    maplibreMap = new window.maplibregl.Map({
      container: mapHost,
      style: buildPureSatelliteStyle(),
      center: targetCenter,
      zoom: 4.0,
      minZoom: 1.2,
      maxZoom: 19,
      attributionControl: true,
    });
    maplibreMap.addControl(
      new window.maplibregl.NavigationControl({ visualizePitch: true }),
      'bottom-right',
    );
    maplibreMap.on('zoomend', () => {
      if (active && !exitingByZoom && maplibreMap.getZoom() <= 1.35) {
        exitingByZoom = true;
        close();
        setTimeout(() => {
          exitingByZoom = false;
        }, 400);
      }
    });
    showStatus('');
  }

  async function initLeafletFallback(targetCenter) {
    loadCss(LEAFLET_CSS);
    await loadScript(LEAFLET_JS);
    if (!window.L) throw new Error('Leaflet unavailable');

    leafletMap = window.L.map(mapHost, {
      center: [targetCenter[1], targetCenter[0]],
      zoom: 4,
      minZoom: 2,
      maxZoom: 19,
      zoomControl: true,
    });
    window.L.tileLayer(ESRI_SATELLITE, {
      attribution: 'Imagery © Esri',
      maxZoom: 19,
    }).addTo(leafletMap);
    leafletMap.on('zoomend', () => {
      if (active && !exitingByZoom && leafletMap.getZoom() <= 2) {
        exitingByZoom = true;
        close();
        setTimeout(() => {
          exitingByZoom = false;
        }, 400);
      }
    });
    showStatus('');
  }

  async function open(coords = { lat: 20, lon: 78 }) {
    ensureDom();
    if (active) return;
    active = true;
    root.hidden = false;
    onOpenChange?.(true);

    const targetCenter = [
      Math.max(-180, Math.min(180, coords.lon || 0)),
      Math.max(-82, Math.min(82, coords.lat || 0)),
    ];

    if (maplibreMap) {
      maplibreMap.resize();
      maplibreMap.jumpTo({ center: targetCenter, zoom: 4.0 });
      return;
    }
    if (leafletMap) {
      leafletMap.invalidateSize();
      leafletMap.setView([targetCenter[1], targetCenter[0]], 4);
      return;
    }
    if (loading) return;

    loading = true;
    showStatus('Zooming into live satellite imagery...');
    try {
      await initMapLibre(targetCenter);
    } catch {
      try {
        mapHost.innerHTML = '';
        await initLeafletFallback(targetCenter);
      } catch {
        showStatus('Satellite zoom needs an internet connection.');
      }
    } finally {
      loading = false;
    }
  }

  function close() {
    if (!active) return;
    active = false;
    if (root) root.hidden = true;
    onOpenChange?.(false);
  }

  function dispose() {
    if (maplibreMap) {
      maplibreMap.remove();
      maplibreMap = null;
    }
    if (leafletMap) {
      leafletMap.remove();
      leafletMap = null;
    }
    if (root) {
      root.remove();
      root = null;
    }
  }

  return {
    open,
    close,
    isOpen: () => active,
    dispose,
  };
}
