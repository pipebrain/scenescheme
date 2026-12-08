// Room groups and the rigid moves that place separately scanned rooms.
//
// A *group* is everything that has to move together to keep the model
// consistent: rooms traced on the same scan, the scan itself, rooms linked to
// them by portals (and so on, transitively), and the models standing in those
// rooms. Linking two doors moves the second room's whole group so that the
// doors meet: facing each other, with one wall thickness between the rooms.
import { clampOpening, edge, pointInPolygon } from './geometry';
import { newId, type Portal, type PortalEnd, type Project, type Room, type Vec2 } from './types';

/** p' = R(θ)·(p - pivot) + target, R a rotation about +Y (three.js convention). */
export interface Rigid {
  thetaDeg: number;
  pivot: Vec2;
  target: Vec2;
}

const DEG = Math.PI / 180;

export function rotate(v: Vec2, deg: number): Vec2 {
  const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG);
  return { x: v.x * c + v.z * s, z: -v.x * s + v.z * c };
}

export function applyRigid(r: Rigid, p: Vec2): Vec2 {
  const q = rotate({ x: p.x - r.pivot.x, z: p.z - r.pivot.z }, r.thetaDeg);
  return { x: q.x + r.target.x, z: q.z + r.target.z };
}

export const normDeg = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

export interface Group {
  rooms: Set<string>;
  scans: Set<string>;
}

/** Everything that moves with a room or a scan. */
export function groupOf(p: Project, seed: { roomId?: string; scanId?: string }): Group {
  const g: Group = { rooms: new Set(), scans: new Set() };
  const roomQ: string[] = seed.roomId ? [seed.roomId] : [];
  const scanQ: string[] = seed.scanId ? [seed.scanId] : [];
  while (roomQ.length || scanQ.length) {
    const sid = scanQ.pop();
    if (sid !== undefined) {
      if (g.scans.has(sid) || !p.scans.some((s) => s.id === sid)) continue;
      g.scans.add(sid);
      for (const r of p.rooms) if (r.scanId === sid) roomQ.push(r.id);
      continue;
    }
    const rid = roomQ.pop()!;
    if (g.rooms.has(rid)) continue;
    const room = p.rooms.find((r) => r.id === rid);
    if (!room) continue;
    g.rooms.add(rid);
    if (room.scanId) scanQ.push(room.scanId);
    for (const x of p.portals) {
      if (x.a.roomId === rid) roomQ.push(x.b.roomId);
      if (x.b.roomId === rid) roomQ.push(x.a.roomId);
    }
  }
  return g;
}

/** Apply a rigid move to a group: its rooms, scans and the models standing in its rooms. */
export function moveGroup(p: Project, g: Group, r: Rigid): Project {
  const rooms = p.rooms.filter((x) => g.rooms.has(x.id));
  const inGroup = (pos: Vec2) => rooms.some((room) => pointInPolygon(pos, room.outline));
  return {
    ...p,
    rooms: p.rooms.map((room) =>
      g.rooms.has(room.id)
        ? { ...room, outline: room.outline.map((v) => { const q = applyRigid(r, v); return { x: r4(q.x), z: r4(q.z) }; }) }
        : room,
    ),
    scans: p.scans.map((s) => {
      if (!g.scans.has(s.id)) return s;
      // world = R(yaw)·raw + offset, so the offset moves like a point and yaw adds up.
      const o = applyRigid(r, { x: s.alignment.offsetX, z: s.alignment.offsetZ });
      return { ...s, alignment: { ...s.alignment, yawDeg: r4(normDeg(s.alignment.yawDeg + r.thetaDeg)), offsetX: r4(o.x), offsetZ: r4(o.z) } };
    }),
    objects: p.objects.map((o) => {
      if (!inGroup({ x: o.position.x, z: o.position.z })) return o;
      const q = applyRigid(r, { x: o.position.x, z: o.position.z });
      return {
        ...o,
        position: { ...o.position, x: r4(q.x), z: r4(q.z) },
        rotation: { ...o.rotation, y: r4(normDeg(o.rotation.y + r.thetaDeg)) },
      };
    }),
  };
}

export function translation(dx: number, dz: number): Rigid {
  return { thetaDeg: 0, pivot: { x: 0, z: 0 }, target: { x: dx, z: dz } };
}

/** Turn about the centre of a room's floor. */
export function turnAbout(room: Room, deg: number): Rigid {
  const c = centroid(room.outline);
  return { thetaDeg: deg, pivot: c, target: c };
}

export function centroid(outline: Vec2[]): Vec2 {
  // Shoelace centroid; the winding's sign cancels between numerator and area.
  let a = 0, cx = 0, cz = 0;
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i], q = outline[(i + 1) % outline.length];
    const k = p.x * q.z - q.x * p.z;
    a += k;
    cx += (p.x + q.x) * k;
    cz += (p.z + q.z) * k;
  }
  if (Math.abs(a) < 1e-9) {
    const n = outline.length || 1;
    return { x: outline.reduce((s, v) => s + v.x, 0) / n, z: outline.reduce((s, v) => s + v.z, 0) / n };
  }
  return { x: cx / (3 * a), z: cz / (3 * a) };
}

// ------------------------------------------------------------------ portals

export interface DoorFrame {
  room: Room;
  /** Centre of the doorway on the room's inner wall face. */
  centre: Vec2;
  /** Outward wall normal (out of the room). */
  normal: Vec2;
  width: number;
}

export function doorFrame(p: Project, end: PortalEnd): DoorFrame | null {
  const room = p.rooms.find((r) => r.id === end.roomId);
  const raw = room?.openings.find((o) => o.id === end.openingId);
  if (!room || !raw || raw.kind !== 'door' || raw.wall >= room.outline.length) return null;
  const o = clampOpening(room, raw);
  const e = edge(room.outline, o.wall);
  return { room, centre: { x: e.a.x + e.dir.x * o.offset, z: e.a.z + e.dir.z * o.offset }, normal: e.normal, width: o.width };
}

/**
 * The move that brings door `b` (and its room) to door `a`: the doors face
 * each other, centred, with room a's wall thickness between the inner faces.
 */
export function portalRigid(p: Project, a: PortalEnd, b: PortalEnd): Rigid | null {
  const fa = doorFrame(p, a), fb = doorFrame(p, b);
  if (!fa || !fb) return null;
  // Rotate nb onto -na: cos = nb·(-na), sin from the 2D cross product (see rotate()).
  const t = { x: -fa.normal.x, z: -fa.normal.z };
  const c = fb.normal.x * t.x + fb.normal.z * t.z;
  const s = fb.normal.z * t.x - fb.normal.x * t.z;
  let theta = Math.atan2(s, c) / DEG;
  const right = Math.round(theta / 90) * 90;
  if (Math.abs(theta - right) < 0.01) theta = right; // squared rooms: keep exact right angles
  const gap = fa.room.thickness;
  return {
    thetaDeg: normDeg(theta),
    pivot: fb.centre,
    target: { x: fa.centre.x + fa.normal.x * gap, z: fa.centre.z + fa.normal.z * gap },
  };
}

/** How far a portal's doors are from meeting: 0, 0 when aligned. */
export function portalMisfit(p: Project, portal: Portal): { degrees: number; metres: number } | null {
  const r = portalRigid(p, portal.a, portal.b);
  if (!r) return null;
  const moved = applyRigid(r, r.pivot); // = target
  return { degrees: Math.abs(r.thetaDeg), metres: Math.hypot(moved.x - r.pivot.x, moved.z - r.pivot.z) };
}

export const isAligned = (m: { degrees: number; metres: number }) => m.degrees < 0.5 && m.metres < 0.02;

export function doorInPortal(p: Project, end: PortalEnd): Portal | undefined {
  const same = (e: PortalEnd) => e.roomId === end.roomId && e.openingId === end.openingId;
  return p.portals.find((x) => same(x.a) || same(x.b));
}

/**
 * Link door `b` to door `a`, moving b's group so the doors meet. Fails if the
 * rooms are already joined some other way and the doors don't line up, since
 * moving one would break the other connection.
 */
export function connectDoors(p: Project, a: PortalEnd, b: PortalEnd): { project: Project; portal: Portal } | { error: string } {
  if (a.roomId === b.roomId) return { error: 'Pick a door in a different room.' };
  if (doorInPortal(p, a) || doorInPortal(p, b)) return { error: 'One of these doors is already connected.' };
  const r = portalRigid(p, a, b);
  if (!r) return { error: 'Both ends of a connection must be doors.' };
  const portal: Portal = { id: newId('portal'), a, b };
  const g = groupOf(p, { roomId: b.roomId });
  if (g.rooms.has(a.roomId)) {
    // Already placed relative to each other (same scan, or joined elsewhere):
    // record the link without moving anything, if the doors roughly meet.
    const m = portalMisfit(p, portal)!;
    if (m.metres > 0.15 || m.degrees > 5) {
      return { error: 'These rooms are already placed relative to each other (they share a scan or are joined through other doors), and these two doors are too far apart to link. Move the doors so they meet, or unlink the other connection.' };
    }
    return { project: { ...p, portals: [...p.portals, portal] }, portal };
  }
  return { project: { ...moveGroup(p, g, r), portals: [...p.portals, portal] }, portal };
}

/** Move b's side of an existing portal back into line (after doors were edited). */
export function realign(p: Project, portal: Portal): Project | { error: string } {
  const r = portalRigid(p, portal.a, portal.b);
  if (!r) return { error: 'This connection has lost a door.' };
  const without = { ...p, portals: p.portals.filter((x) => x.id !== portal.id) };
  const g = groupOf(without, { roomId: portal.b.roomId });
  if (g.rooms.has(portal.a.roomId)) return { error: 'These rooms are also joined some other way, so neither can move on its own.' };
  return moveGroup(p, g, r);
}
