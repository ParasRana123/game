import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { STAGE_HEIGHT, STAGE_WIDTH } from '@shared/combat/constants';
import { MatchState } from '@shared/types';
import { Fighter3DActor } from './Fighter3DActor';
import { FIGHT_CAMERA_FOV, FightCameraRig } from './fightCamera';
import { addCinematicLights, applyStudioEnvironment, configureRealisticRenderer, disposeStudioEnvironment } from './realism';
import { Stage3D } from './stage/Stage3D';

interface ThreeFightCanvasProps {
  matchStateRef: React.MutableRefObject<MatchState | null>;
  /** Shared with the Phaser scene so its 2D overlays follow the same camera. */
  cameraRig: FightCameraRig;
  paused: boolean;
  matchKey: number | string;
}

/**
 * Bottom layer of the fight view: the full 3D arena and the 3D fighters, rendered opaque in the
 * same letterboxed 16:9 box Phaser uses (Scale.FIT), so the two layers line up pixel for pixel.
 */
export const ThreeFightCanvas: React.FC<ThreeFightCanvasProps> = ({
  matchStateRef,
  cameraRig,
  paused,
  matchKey,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    configureRealisticRenderer(renderer, 0.95);
    const canvas = renderer.domElement;
    canvas.style.position = 'absolute';
    canvas.style.display = 'block';
    container.appendChild(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(FIGHT_CAMERA_FOV, STAGE_WIDTH / STAGE_HEIGHT, 0.1, 120);

    applyStudioEnvironment(renderer, scene, 0.3);
    const keyLight = addCinematicLights(scene, { scale: 1.4, shadowBox: [-10, 10, 7, -3] });

    // Letterbox to the 16:9 stage exactly like Phaser's Scale.FIT + CENTER_BOTH
    const resize = () => {
      const cw = container.clientWidth || STAGE_WIDTH;
      const ch = container.clientHeight || STAGE_HEIGHT;
      const w = Math.min(cw, (ch * STAGE_WIDTH) / STAGE_HEIGHT);
      const h = (w * STAGE_HEIGHT) / STAGE_WIDTH;
      renderer.setSize(Math.round(w), Math.round(h), false);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      canvas.style.left = `${(cw - w) / 2}px`;
      canvas.style.top = `${(ch - h) / 2}px`;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    let actors: [Fighter3DActor, Fighter3DActor] | null = null;
    let stage: Stage3D | null = null;
    let lastTime = performance.now();
    let raf = 0;

    const tick = (now: number) => {
      const dtSec = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;
      const state = matchStateRef.current;

      if (state) {
        if (!stage) stage = new Stage3D(scene, state.arenaId, state.isBossFight, keyLight);
        if (!actors) {
          actors = [new Fighter3DActor(state.fighters[0]), new Fighter3DActor(state.fighters[1])];
          scene.add(actors[0].group);
          scene.add(actors[1].group);
        }

        const effectiveDt = pausedRef.current ? 0 : dtSec;
        const tSec = now / 1000;
        actors[0].update(state.fighters[0], effectiveDt, tSec, 0.72);
        actors[1].update(state.fighters[1], effectiveDt, tSec, 0.72);
        stage.update(tSec, Boolean(state.specialBanner));
        cameraRig.update(state, effectiveDt);
      }

      cameraRig.applyTo(camera);
      renderer.render(scene, camera);
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      if (actors) {
        actors[0].dispose();
        actors[1].dispose();
      }
      stage?.dispose();
      disposeStudioEnvironment(renderer);
      renderer.dispose();
      if (canvas.parentNode === container) container.removeChild(canvas);
    };
  }, [matchKey, matchStateRef, cameraRig]);

  return <div ref={hostRef} className="pointer-events-none absolute inset-0 z-0 w-full h-full" />;
};
