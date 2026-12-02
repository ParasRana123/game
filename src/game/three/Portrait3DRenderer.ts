import * as THREE from 'three';
import { CHARACTERS } from '@shared/characters';
import { CharacterId } from '@shared/types';
import { loadCharacterGLB } from './Fighter3DLoader';
import { addCinematicLights, applyStudioEnvironment, configureRealisticRenderer } from './realism';

const portraitUrlCache = new Map<CharacterId, string>();
const inFlight = new Map<CharacterId, Promise<string | null>>();
let sharedRenderer: THREE.WebGLRenderer | null = null;
let renderQueue: Promise<void> = Promise.resolve();

function getRenderer(): THREE.WebGLRenderer | null {
  if (typeof document === 'undefined') return null;
  if (!sharedRenderer) {
    try {
      sharedRenderer = new THREE.WebGLRenderer({
        alpha: true,
        antialias: true,
        preserveDrawingBuffer: true,
      });
      sharedRenderer.setSize(256, 256, false);
      configureRealisticRenderer(sharedRenderer, 1.0);
      sharedRenderer.shadowMap.enabled = false; // Head-and-shoulders portraits need no shadow pass
    } catch {
      return null;
    }
  }
  return sharedRenderer;
}

export function getCachedPortrait3D(charId: CharacterId): string | null {
  return portraitUrlCache.get(charId) ?? null;
}

export function renderPortrait3D(charId: CharacterId): Promise<string | null> {
  const cached = portraitUrlCache.get(charId);
  if (cached) return Promise.resolve(cached);

  const pending = inFlight.get(charId);
  if (pending) return pending;

  const p = new Promise<string | null>((resolve) => {
    renderQueue = renderQueue.then(async () => {
      if (portraitUrlCache.has(charId)) {
        resolve(portraitUrlCache.get(charId)!);
        return;
      }
      const renderer = getRenderer();
      if (!renderer) {
        resolve(null);
        return;
      }

      try {
        const gltf = await loadCharacterGLB(charId);
        const def = CHARACTERS[charId];
        const scene = new THREE.Scene();

        const camera = new THREE.PerspectiveCamera(27, 1, 0.1, 20);
        const headY = def.isBoss ? 1.66 : 1.54;
        camera.position.set(0.22, headY + 0.03, 1.06);
        camera.lookAt(0, headY - 0.03, 0);

        applyStudioEnvironment(renderer, scene, 0.4);
        addCinematicLights(scene, { scale: 0.5, rimColor: new THREE.Color(def.palette.aura).lerp(new THREE.Color(0xffffff), 0.5) });

        scene.add(gltf.scene);
        gltf.scene.rotation.set(0, 0.14, 0);
        gltf.scene.position.set(0, 0, 0);
        gltf.scene.updateMatrixWorld(true);

        renderer.clear();
        renderer.render(scene, camera);
        const dataUrl = renderer.domElement.toDataURL('image/png');
        scene.remove(gltf.scene);

        portraitUrlCache.set(charId, dataUrl);
        resolve(dataUrl);
      } catch {
        resolve(null);
      } finally {
        inFlight.delete(charId);
      }
    });
  });

  inFlight.set(charId, p);
  return p;
}
