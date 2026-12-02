import * as THREE from 'three';
import { GROUND_Y, STAGE_HEIGHT, STAGE_LEFT, STAGE_RIGHT, STAGE_WIDTH } from '@shared/combat/constants';
import { MatchState } from '@shared/types';

/** Stage pixels -> metres; must match Fighter3DActor. */
export const PX_TO_METERS = 0.0112;
export const FIGHT_CAMERA_FOV = 34;

const TAN_HALF_FOV = Math.tan(THREE.MathUtils.degToRad(FIGHT_CAMERA_FOV / 2));
const ASPECT = STAGE_WIDTH / STAGE_HEIGHT;
/** The original fixed camera distance that shows the whole 1280x720 stage. */
const FULL_VIEW_DIST = (STAGE_HEIGHT * 0.5 * PX_TO_METERS) / TAN_HALF_FOV;
const MIN_DIST = 5.6;
const SIDE_MARGIN_M = 1.7;
const STAGE_MIN_X = (STAGE_LEFT - STAGE_WIDTH / 2) * PX_TO_METERS - 1.2;
const STAGE_MAX_X = (STAGE_RIGHT - STAGE_WIDTH / 2) * PX_TO_METERS + 1.2;

export interface PhaserCameraView {
  /** Stage-pixel point at the centre of the screen. */
  centerX: number;
  centerY: number;
  zoom: number;
}

/**
 * Fighting-game camera: frames both fighters as tightly as their separation allows, rises
 * with jumps, never shows past the stage walls, and shakes on heavy hits.
 *
 * The camera only translates (it always looks straight down -Z), so the z = 0 fighter plane maps to
 * the screen by a uniform scale + offset. `phaserView()` turns that into a Phaser camera
 * zoom/centre so every 2D overlay (projectiles, sparks, nameplates) stays glued to the 3D fighters.
 */
export class FightCameraRig {
  private x = 0;
  private y = 0;
  private dist = FULL_VIEW_DIST;
  private shakeX = 0;
  private shakeY = 0;
  private initialised = false;

  update(state: MatchState, dtSec: number): void {
    const [a, b] = state.fighters;
    const ax = (a.x - STAGE_WIDTH / 2) * PX_TO_METERS;
    const bx = (b.x - STAGE_WIDTH / 2) * PX_TO_METERS;
    const highest = Math.max(GROUND_Y - a.y, GROUND_Y - b.y, 0) * PX_TO_METERS;

    // Distance that keeps both fighters (plus margin) in frame horizontally
    const halfW = Math.abs(ax - bx) / 2 + SIDE_MARGIN_M;
    const wantDist = THREE.MathUtils.clamp(halfW / (ASPECT * TAN_HALF_FOV), MIN_DIST, FULL_VIEW_DIST);
    const halfH = wantDist * TAN_HALF_FOV;

    // Ground sits ~15% above the bottom edge; rise to keep a jumping fighter's head in shot
    let wantY = halfH * 0.7;
    wantY = Math.max(wantY, highest + 2.0 - halfH * 0.85);

    // Centre on the fighters but never reveal beyond the stage walls
    const viewHalfW = halfH * ASPECT;
    let wantX = (ax + bx) / 2;
    const minX = STAGE_MIN_X + viewHalfW;
    const maxX = STAGE_MAX_X - viewHalfW;
    wantX = minX > maxX ? 0 : THREE.MathUtils.clamp(wantX, minX, maxX);

    if (!this.initialised) {
      this.x = wantX;
      this.y = wantY;
      this.dist = wantDist;
      this.initialised = true;
    } else if (dtSec > 0) {
      // Frame-rate independent critically damped follow; zoom-out reacts faster than zoom-in
      const kPos = 1 - Math.exp(-dtSec * 6);
      const kZoom = 1 - Math.exp(-dtSec * (wantDist > this.dist ? 7 : 3));
      this.x += (wantX - this.x) * kPos;
      this.y += (wantY - this.y) * kPos;
      this.dist += (wantDist - this.dist) * kZoom;
    }

    if (state.hitstopFrames > 0 && dtSec > 0) {
      const amp = 0.05 * (this.dist / MIN_DIST);
      this.shakeX = (Math.random() - 0.5) * amp;
      this.shakeY = (Math.random() - 0.5) * amp * 0.7;
    } else {
      this.shakeX = 0;
      this.shakeY = 0;
    }
  }

  applyTo(camera: THREE.PerspectiveCamera): void {
    const cx = this.x + this.shakeX;
    const cy = this.y + this.shakeY;
    camera.fov = FIGHT_CAMERA_FOV;
    camera.aspect = ASPECT;
    camera.position.set(cx, cy, this.dist);
    camera.lookAt(cx, cy, 0);
    camera.updateProjectionMatrix();
  }

  phaserView(): PhaserCameraView {
    const halfH = this.dist * TAN_HALF_FOV;
    return {
      centerX: STAGE_WIDTH / 2 + (this.x + this.shakeX) / PX_TO_METERS,
      centerY: GROUND_Y - (this.y + this.shakeY) / PX_TO_METERS,
      zoom: (STAGE_HEIGHT * 0.5 * PX_TO_METERS) / halfH,
    };
  }
}
