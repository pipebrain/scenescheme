// Blender's axes (Z up) for everything the user reads or types: gizmo colours,
// key constraints, readouts and number fields. Internally the app stays Y-up
// like three.js and glTF; Blender's glTF importer maps glTF (x, y, z) to
// Blender (x, -z, y), and these helpers do the same.
import * as THREE from 'three/webgpu';
import type { Vec3 } from '../model/types';

export type AxisName = 'X' | 'Y' | 'Z';
export const AXIS_NAMES: AxisName[] = ['X', 'Y', 'Z'];

/** Blender's axis colours. */
export const AXIS_COLORS = [0xff3352, 0x8bdc00, 0x2890ff] as const;

/** Blender axis i as a direction in app (Y-up) space: X → +x, Y → −z, Z → +y. */
export const BLENDER_AXES: readonly THREE.Vector3[] = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0)];

/** The app-space local axis (0 = x, 1 = y, 2 = z) that Blender axis i reads as. */
export const APP_AXIS_OF_BLENDER = [0, 2, 1] as const;

/** App position → Blender location. */
export function toBlender(v: Vec3): Vec3 {
  return { x: v.x, y: -v.z, z: v.y };
}

/** Blender location → app position. */
export function fromBlender(v: Vec3): Vec3 {
  return { x: v.x, y: v.z, z: -v.y };
}

/** App scale (local x, y, z) → Blender scale (X, Y, Z). */
export function scaleToBlender(s: Vec3): Vec3 {
  return { x: s.x, y: s.z, z: s.y };
}

export function scaleFromBlender(s: Vec3): Vec3 {
  return { x: s.x, y: s.z, z: s.y };
}

const DEG = Math.PI / 180;
/** Rotation taking app space to Blender space: +90° about X. */
const TO_B = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
const FROM_B = TO_B.clone().invert();

/** App rotation (degrees, Euler YXZ, as stored) → quaternion. */
export function quatOf(r: Vec3): THREE.Quaternion {
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(r.x * DEG, r.y * DEG, r.z * DEG, 'YXZ'));
}

/** Quaternion → app rotation (degrees, Euler YXZ), rounded to 0.01°. */
export function eulerOf(q: THREE.Quaternion): Vec3 {
  const e = new THREE.Euler().setFromQuaternion(q, 'YXZ');
  const r = (v: number) => +(Math.round(v / DEG / 0.01) * 0.01).toFixed(2);
  return { x: r(e.x), y: r(e.y), z: r(e.z) };
}

// Blender's "XYZ Euler" turns about X first, then Y, then Z (matrix Rz·Ry·Rx),
// which three.js calls order 'ZYX'.

/** App rotation → Blender rotation (degrees, Euler XYZ, Blender's default mode). */
export function rotationToBlender(r: Vec3): Vec3 {
  const qb = TO_B.clone().multiply(quatOf(r)).multiply(FROM_B);
  const e = new THREE.Euler().setFromQuaternion(qb, 'ZYX');
  const d = (v: number) => {
    const x = +(v / DEG).toFixed(2);
    return Object.is(x, -0) ? 0 : x;
  };
  return { x: d(e.x), y: d(e.y), z: d(e.z) };
}

/** Blender rotation (degrees, Euler XYZ) → app rotation (degrees, Euler YXZ). */
export function rotationFromBlender(r: Vec3): Vec3 {
  const qb = new THREE.Quaternion().setFromEuler(new THREE.Euler(r.x * DEG, r.y * DEG, r.z * DEG, 'ZYX'));
  return eulerOf(FROM_B.clone().multiply(qb).multiply(TO_B));
}
