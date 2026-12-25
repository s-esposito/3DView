// Blender-parity viewport camera math and Walk/Fly controller.
// Pure camera helpers (standard axis views, 15° step-orbit, Alt+orbit cardinal snap,
// Perspective ↔ Orthographic frustum sync) are DOM-free and unit-tested under Node.
import * as THREE from "three";

import type { ProjectionMode, StandardView } from "../shared/messages";
export type { ProjectionMode, StandardView };

/** The view's vertical field of view, in degrees. */
export const DEFAULT_FOV = 60;

/** 15° orbit / roll step (Blender's Numpad 2/4/6/8 & Shift+4/6 increment). */
export const STEP_ANGLE_RAD = Math.PI / 12;
/** Default zoom factor per Numpad +/- press. */
export const ZOOM_STEP_FACTOR = 1.2;

const POLE_EPS = 1e-4;

/** Unit vector from target to camera for each of Blender's 6 cardinal views (Three Y-up). */
export function standardViewDirection(view: StandardView): THREE.Vector3 {
  switch (view) {
    case "front":
      return new THREE.Vector3(0, 0, 1);
    case "back":
      return new THREE.Vector3(0, 0, -1);
    case "right":
      return new THREE.Vector3(1, 0, 0);
    case "left":
      return new THREE.Vector3(-1, 0, 0);
    case "top":
      // Tiny +Z offset keeps OrbitControls spherical polar angle non-singular with up = +Y.
      return new THREE.Vector3(0, 1, POLE_EPS).normalize();
    case "bottom":
      return new THREE.Vector3(0, -1, POLE_EPS).normalize();
  }
}

/** Nearest cardinal view to an offset vector (`camera.position - target`), for Alt+orbit snap. */
export function nearestCardinalView(offset: THREE.Vector3): StandardView {
  const ax = Math.abs(offset.x);
  const ay = Math.abs(offset.y);
  const az = Math.abs(offset.z);
  if (ax >= ay && ax >= az) {
    return offset.x >= 0 ? "right" : "left";
  }
  if (ay >= ax && ay >= az) {
    return offset.y >= 0 ? "top" : "bottom";
  }
  return offset.z >= 0 ? "front" : "back";
}

/**
 * Step-orbit `offset` (`camera.position - target`) by `deltaYawRad` (azimuth) and
 * `deltaPitchRad` (polar, positive = down toward equator / south pole) while keeping radius
 * exact and clamping polar angle away from the poles.
 */
export function stepOrbitOffset(
  offset: THREE.Vector3,
  deltaYawRad: number,
  deltaPitchRad: number
): THREE.Vector3 {
  const sph = new THREE.Spherical().setFromVector3(offset);
  sph.theta += deltaYawRad;
  sph.phi = Math.max(POLE_EPS, Math.min(Math.PI - POLE_EPS, sph.phi + deltaPitchRad));
  return new THREE.Vector3().setFromSpherical(sph);
}

/** Visible half-height of a PerspectiveCamera at `distance` from its target. */
export function orthoHalfHeight(distance: number, fovDeg: number): number {
  return Math.max(distance, 1e-6) * Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2);
}

/** Equivalent PerspectiveCamera distance matching an OrthographicCamera's visible half-height. */
export function perspectiveDistance(halfHeight: number, zoom: number, fovDeg: number): number {
  const tanHalf = Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2);
  return halfHeight / Math.max(zoom, 1e-6) / Math.max(tanHalf, 1e-6);
}

/**
 * Copy a PerspectiveCamera's viewpoint onto an OrthographicCamera without changing framing.
 * Places the ortho camera at least `2 × sceneDiag` back along the view ray with positive `near`
 * so Radix's distance-based Gaussian splat sort keeps every splat cleanly in front of the eye.
 */
export function syncOrthoFromPerspective(
  ortho: THREE.OrthographicCamera,
  persp: THREE.PerspectiveCamera,
  target: THREE.Vector3,
  sceneDiag: number
): void {
  const offset = persp.position.clone().sub(target);
  const dist = Math.max(offset.length(), 1e-6);
  const dir = offset.divideScalar(dist);
  const halfH = orthoHalfHeight(dist, persp.fov);
  const aspect = Math.max(persp.aspect, 1e-3);
  const diag = Math.max(sceneDiag, 1e-3);
  const standOff = Math.max(dist, diag * 2);

  ortho.left = -halfH * aspect;
  ortho.right = halfH * aspect;
  ortho.top = halfH;
  ortho.bottom = -halfH;
  ortho.zoom = 1;
  ortho.near = Math.max(diag / 1000, 1e-5);
  ortho.far = standOff + diag * 100;
  ortho.position.copy(target).addScaledVector(dir, standOff);
  ortho.up.copy(persp.up);
  ortho.lookAt(target);
  ortho.updateProjectionMatrix();
}

/** Copy an OrthographicCamera's viewpoint back onto a PerspectiveCamera without changing framing. */
export function syncPerspectiveFromOrtho(
  persp: THREE.PerspectiveCamera,
  ortho: THREE.OrthographicCamera,
  target: THREE.Vector3
): void {
  const offset = ortho.position.clone().sub(target);
  const len = Math.max(offset.length(), 1e-6);
  const dir = offset.divideScalar(len);
  const dist = perspectiveDistance(Math.abs(ortho.top), ortho.zoom, persp.fov);

  persp.position.copy(target).addScaledVector(dir, dist);
  persp.up.copy(ortho.up);
  persp.lookAt(target);
  persp.updateProjectionMatrix();
}

/** Update an OrthographicCamera's horizontal frustum for a new viewport aspect ratio. */
export function resizeOrthoCamera(ortho: THREE.OrthographicCamera, aspect: number): void {
  const halfH = Math.abs(ortho.top);
  ortho.left = -halfH * aspect;
  ortho.right = halfH * aspect;
  ortho.updateProjectionMatrix();
}

export interface WalkSavedState {
  position: THREE.Vector3;
  target: THREE.Vector3;
  projection: ProjectionMode;
  rollDeg: number;
  distance: number;
}

export interface WalkCallbacks {
  dom: HTMLElement;
  camera: THREE.PerspectiveCamera;
  onConfirm: (forward: THREE.Vector3, savedDistance: number) => void;
  onCancel: (saved: WalkSavedState) => void;
  onMoved: () => void;
}

/**
 * Blender-style first-person Walk / Fly navigation (`Shift + ~`).
 * WASD / Arrows move horizontally along the camera basis, Q/E move down/up in world Y,
 * Shift boosts speed (2.5×), Alt slows (0.3×), scroll wheel scales base speed, mouse look
 * uses Pointer Lock when available (falling back to relative pointer motion), LMB / Enter /
 * Space confirms, and RMB / Esc cancels and restores the pre-walk camera.
 */
export class WalkController {
  private _active = false;
  private saved?: WalkSavedState;
  private speed = 1;
  private readonly keys = new Set<string>();
  private readonly euler = new THREE.Euler(0, 0, 0, "YXZ");
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly move = new THREE.Vector3();
  private lastPointer?: { x: number; y: number };
  private hadPointerLock = false;
  private hud?: HTMLElement;

  constructor(private readonly cb: WalkCallbacks) {}

  get active(): boolean {
    return this._active;
  }

  enter(saved: WalkSavedState, sceneDiag: number): void {
    if (this._active) return;
    this._active = true;
    this.saved = {
      position: saved.position.clone(),
      target: saved.target.clone(),
      projection: saved.projection,
      rollDeg: saved.rollDeg,
      distance: Math.max(saved.distance, 1e-4),
    };
    this.speed = Math.max(sceneDiag * 0.35, 0.05);
    this.keys.clear();
    this.lastPointer = undefined;
    this.hadPointerLock = false;
    this.euler.setFromQuaternion(this.cb.camera.quaternion, "YXZ");
    this.euler.z = 0;

    window.addEventListener("keydown", this.onKeyDown, true);
    window.addEventListener("keyup", this.onKeyUp, true);
    window.addEventListener("mousemove", this.onMouseMove, true);
    window.addEventListener("mousedown", this.onMouseDown, true);
    window.addEventListener("wheel", this.onWheel, { capture: true, passive: false });
    window.addEventListener("contextmenu", this.onContextMenu, true);
    window.addEventListener("blur", this.onBlur);
    document.addEventListener("pointerlockchange", this.onPointerLockChange);

    try {
      // Modern Chromium returns a Promise that rejects asynchronously in sandboxed webviews.
      void Promise.resolve(this.cb.dom.requestPointerLock?.()).catch(() => {});
    } catch {
      // Sandboxed webviews may refuse pointer lock; relative mousemove still works.
    }
    this.showHud();
  }

  confirm(): void {
    if (!this._active || !this.saved) return;
    const dist = this.saved.distance;
    this.cleanup();
    this.cb.camera.getWorldDirection(this.forward);
    this.cb.onConfirm(this.forward.clone(), dist);
  }

  cancel(): void {
    if (!this._active || !this.saved) return;
    const saved = this.saved;
    this.cleanup();
    this.cb.onCancel(saved);
  }

  /** Advance camera position by `dtSec` based on currently held keys. Returns true if moved. */
  tick(dtSec: number): boolean {
    if (!this._active || dtSec <= 0) return false;
    const f = (this.keys.has("KeyW") || this.keys.has("ArrowUp") ? 1 : 0) -
              (this.keys.has("KeyS") || this.keys.has("ArrowDown") ? 1 : 0);
    const r = (this.keys.has("KeyD") || this.keys.has("ArrowRight") ? 1 : 0) -
              (this.keys.has("KeyA") || this.keys.has("ArrowLeft") ? 1 : 0);
    const u = (this.keys.has("KeyE") ? 1 : 0) - (this.keys.has("KeyQ") ? 1 : 0);
    if (f === 0 && r === 0 && u === 0) return false;

    const mult = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight")
      ? 2.5
      : this.keys.has("AltLeft") || this.keys.has("AltRight")
        ? 0.3
        : 1;
    this.cb.camera.getWorldDirection(this.forward);
    this.right.crossVectors(this.forward, THREE.Object3D.DEFAULT_UP).normalize();
    this.move.set(0, 0, 0);
    if (f !== 0) this.move.addScaledVector(this.forward, f);
    if (r !== 0) this.move.addScaledVector(this.right, r);
    if (u !== 0) this.move.y += u;
    if (this.move.lengthSq() > 0) {
      this.move.normalize().multiplyScalar(this.speed * mult * dtSec);
      this.cb.camera.position.add(this.move);
      this.cb.camera.updateMatrixWorld();
      return true;
    }
    return false;
  }

  private cleanup(): void {
    this._active = false;
    this.saved = undefined;
    this.keys.clear();
    this.lastPointer = undefined;
    this.hadPointerLock = false;
    window.removeEventListener("keydown", this.onKeyDown, true);
    window.removeEventListener("keyup", this.onKeyUp, true);
    window.removeEventListener("mousemove", this.onMouseMove, true);
    window.removeEventListener("mousedown", this.onMouseDown, true);
    window.removeEventListener("wheel", this.onWheel, true);
    window.removeEventListener("contextmenu", this.onContextMenu, true);
    window.removeEventListener("blur", this.onBlur);
    document.removeEventListener("pointerlockchange", this.onPointerLockChange);
    if (document.pointerLockElement === this.cb.dom) {
      document.exitPointerLock?.();
    }
    this.hud?.remove();
    this.hud = undefined;
  }

  private showHud(): void {
    this.hud?.remove();
    const el = document.createElement("div");
    el.className = "viewer-walk-hud";
    this.hud = el;
    this.updateHud();
    document.body.appendChild(el);
  }

  private updateHud(): void {
    if (!this.hud) return;
    const sp = this.speed >= 10 ? this.speed.toFixed(0) : this.speed >= 1 ? this.speed.toFixed(1) : this.speed.toFixed(2);
    this.hud.textContent = `Walk (${sp} u/s) · WASD move · Q/E down/up · Scroll speed · Click/Enter confirm · Esc cancel`;
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.code === "Escape") {
      this.cancel();
      return;
    }
    if (e.code === "Enter" || e.code === "Space") {
      this.confirm();
      return;
    }
    this.keys.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    e.preventDefault();
    e.stopImmediatePropagation();
    this.keys.delete(e.code);
  };

  private onMouseMove = (e: MouseEvent): void => {
    let dx: number;
    let dy: number;
    if (document.pointerLockElement === this.cb.dom) {
      dx = e.movementX;
      dy = e.movementY;
    } else if (this.lastPointer) {
      dx = e.clientX - this.lastPointer.x;
      dy = e.clientY - this.lastPointer.y;
      this.lastPointer = { x: e.clientX, y: e.clientY };
    } else {
      this.lastPointer = { x: e.clientX, y: e.clientY };
      return;
    }
    if (dx === 0 && dy === 0) return;
    const sensitivity = 0.0022;
    this.euler.y -= dx * sensitivity;
    this.euler.x = Math.max(-Math.PI / 2 + 0.01, Math.min(Math.PI / 2 - 0.01, this.euler.x - dy * sensitivity));
    this.cb.camera.quaternion.setFromEuler(this.euler);
    this.cb.onMoved();
  };

  private onMouseDown = (e: MouseEvent): void => {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.button === 2) {
      this.cancel();
    } else if (e.button === 0) {
      this.confirm();
    }
  };

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    e.stopImmediatePropagation();
    this.speed = Math.max(1e-4, Math.min(1e5, this.speed * (e.deltaY < 0 ? 1.25 : 1 / 1.25)));
    this.updateHud();
  };

  private onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private onBlur = (): void => {
    this.cancel();
  };

  private onPointerLockChange = (): void => {
    if (!this._active) return;
    if (document.pointerLockElement === this.cb.dom) {
      this.hadPointerLock = true;
    } else if (this.hadPointerLock) {
      // Esc under Pointer Lock exits lock in Chromium/Electron without reliably delivering
      // keydown("Escape") to the page — cancel Walk mode immediately.
      this.cancel();
    }
  };
}
