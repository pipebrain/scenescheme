// Mass estimates for play mode.
//
// Furniture is mostly panels, frames and padding around empty space, so mass
// grows with surface, not volume: a dining table's bounding box is huge but
// mostly air. We take the surface area of the model's bounding box and a
// per-kind figure in kg per m² of that surface, calibrated against typical
// real items (sofa ~40 kg, coffee table ~25 kg, bookshelf ~50 kg, vase ~2 kg).
import type { Vec3 } from '../model/types';

const KG_PER_M2: Record<string, number> = {
  seating: 7, // upholstered: sofa 1.57 x 0.66 x 0.80 m -> ~39 kg
  tables: 4.5, // coffee table ~25 kg, dining table ~57 kg
  bedroom: 4, // bed frame ~42 kg
  storage: 5.2, // bookshelf ~50 kg, drawer cabinet ~38 kg
  electronics: 15, // old TV ~23 kg
  lighting: 1.5, // desk lamp ~3.5 kg
  decor: 5, // vase ~2 kg, potted plant ~20 kg
};
const DEFAULT_KG_PER_M2 = 5;

/** Estimated mass (kg) of a model of the given kind and real size (m). */
export function estimateMass(category: string | undefined, size: Vec3): number {
  const { x, y, z } = size;
  const area = 2 * (x * y + y * z + x * z);
  const kg = area * (KG_PER_M2[category ?? ''] ?? DEFAULT_KG_PER_M2);
  return Math.round(Math.min(500, Math.max(0.2, kg)) * 10) / 10;
}
