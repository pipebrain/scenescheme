# Plan: 3D handles and photo projection

Status: steps 0–4 done (step 4's scan-mesh part; its photo-only part is optional and not started), plus scan textures (between 1 and 2). Steps in order; each one builds on the one before.

| Step | What | Builds on | Size |
|---|---|---|---|
| 0 | Blender-style 3D handles for models, doors, windows, walls, corners, room height | — | L |
| 1 | Wall view (face-on) + corner-pin photo projection | 0 | L |
| 2 | Tiling materials from photos | 1 | M |
| 3 | Feature planes as their own objects | 0, 1 | M |
| 4 | Depth and normal maps (scan mesh first, photo-only later) | 3 | M–L |

Decisions already made (from the design questions):

- Gizmo **and** Blender's modal keys.
- A Blender-style **tool strip on the left** of the view, with a small header for orientation and snapping.
- Handles for **doors & windows, room walls & corners, and room height**, as well as models.
- Show **Blender's axes (Z up)** in the gizmo and number fields. Internally the app stays Y-up (three.js / glTF).

---

## Step 0: Blender-style 3D handles (done)

Built as planned, in `engine/gizmo.ts` (the gizmo), `editor/transform.ts` (moves, turns and scaling shared by the gizmo and the keys), `editor/handles3d.ts` (room and opening handles, 3D picking) and `engine/axes.ts` (Blender axes). Differences from the plan:

- `Alt+G` puts a model back on the floor rather than at the origin (the origin means nothing in a room).
- A free `G` never takes a model below the floor.
- The readout sits in the status line rather than a header bar, so a wrapped toolbar can't cover it.
- Scale handles always use the model's own axes (a turned model can't be stretched along world axes without shearing).
- Rooms get `G` and `R` (move, turn about the vertical); openings get `G` and `S`; neither shows the gizmo, since their own handles fit them better.


### What exists today

- Models: three.js's stock `TransformControls` gizmo (plan and 3D view), Move/Rotate/Scale buttons in the top toolbar, `G`/`E`/`S` switch its mode, a Snap toggle (5 cm / 15° / 5%), and number fields in the Model panel.
- Doors and windows: slide along their wall in the **plan view only**; width, height and sill are typed in the Room panel.
- Walls and corners: plan view only. Room height: typed only.

### Tool strip and header

- A vertical strip on the left edge of the view (plan and 3D): **Select · Move · Rotate · Scale · Transform** (all three at once), Blender's order and icons style. The active tool's gizmo shows on whatever is selected.
- A slim header above the view: **Orientation** (Global / Local), **Snap** (magnet toggle + step: 1 / 5 / 10 cm, 5 / 15 / 45°, 5 / 10%).
- The Room / Door / Window / Models tools stay in the top toolbar (they *add* things), plus a Blender-style **Shift+A** "Add" menu with the same entries.

### The gizmo

A new gizmo replacing `TransformControls`, drawn on top of the scene at a constant screen size:

- **Move:** red X / green Y / blue Z arrows, small plane squares (move in XY, XZ, YZ), a white centre circle (move in the view plane).
- **Rotate:** three axis rings, an outer white ring (rotate about the view direction), and free trackball rotation inside.
- **Scale:** box-tipped axes, plane squares (scale two axes), centre circle (uniform).
- Hover highlights the handle; an axis pointing straight at the camera hides (as in Blender). In the plan view only the handles that make sense from above show.
- While dragging: a readout in the header like Blender's, e.g. `D: 0.42 m (0.42 m) along X`, and the dimension labels in the view.

### Blender's modal keys

- `G` grab, `R` rotate, `S` scale start a transform right away, following the mouse (no handle needed).
- `X` / `Y` / `Z` lock to that axis (press again: the object's local axis; again: free). `Shift+X/Y/Z` locks to the plane *without* that axis.
- Type a number (with `-`, `.`, `Backspace`) for an exact value: `G X 0.5 Enter` moves 50 cm along X.
- `Enter` or click confirms; `Esc` or right-click (two-finger click on a trackpad) cancels.
- Hold `Ctrl` to toggle snapping for the drag, `Shift` for fine control (1/10 speed).
- `Alt+G` / `Alt+R` / `Alt+S` reset position / rotation / scale.
- **Key changes:** `R` becomes Rotate as in Blender, so the Room tool moves to **Shift+A → Room** and its toolbar button. `E` stays as an extra key for Rotate for now. Play-mode keys don't change.

### Doors and windows in 3D

When selected, the opening gets a frame on the wall's inner face with handles:

- **Left / right edge:** change width (the other edge stays put; `Alt` widens both sides evenly).
- **Top edge:** height. **Bottom edge:** sill (windows; doors keep sill 0).
- **Middle:** slide along the wall; dragging past a corner moves it onto the next wall of the same room.
- `G` slides along the wall, `S` scales width and height about the centre, typed numbers work as above.
- Live labels while dragging: width, height, sill, **and the distance to each corner** (the main help for accuracy).
- Everything goes through the existing `clampOpening`, so an opening can't leave its wall.

### Walls, corners and height in 3D

- **Corners:** spheres at floor level, dragged in the floor plane, with the same snapping guides as the plan view.
- **Walls:** a handle in the middle of each wall face; drag along the wall's normal to push it in or out (corners stay square, as the plan's wall drag does).
- **Height:** a handle on the ceiling edge; drag up or down. The section cut follows so the handle stays visible.
- These use the editor's existing room operations (vertex, edge and room drags), now given 3D handles.

### Number fields (Blender's N panel)

- Model panel: Location / Rotation / Scale / Dimensions shown in **Blender's axes** (X, Y = −app Z, Z = app Y), rotation in degrees, so the numbers match Blender after export.
- Room panel: opening width/height/sill/offset; wall length; room height (as now).

### Under the hood

- One `Handle` type for everything: a shape, a constraint (axis, plane, along wall, along wall normal, vertical, free) and an apply function. The gizmo, opening frames and room handles are all lists of handles, so dragging, snapping, labels and undo are written once.
- Each drag or modal transform is **one undo step** (the store's `begin` / `end`), with live preview while dragging.
- A single axis-conversion helper for Blender ↔ app coordinates, used by labels, fields and the readout.

### Done when

- Every operation can be done with handles, with keys + numbers, and with fields, in plan and 3D view, and undoes in one step.
- Opening and wall edits in 3D give exactly the same project data as the same edits in the plan.
- Export of a moved/rotated model matches its fields in Blender (checked headless as before).

---

## Step 1: Wall view and corner-pin projection (done)

Built as planned below, with these differences:

- The preview straightens the photo **per pixel in the shader** (the homography is a uniform), so it follows the pins live with no texture rebuild. Export bakes the same mapping into a flat JPEG on the CPU (about 2 mm per pixel, at most 4096 px; a whole wall takes ~0.1 s). Outside the photo the edge pixels repeat.
- In the wall view photos draw **over** the scan (picture frames and furniture stand in front of the wall face); in 3D and play they're depth-tested as usual, and lit and shadowed like the wall (a matte standard material, roughness 0.9, matching the export). The wall view keeps them unlit so they match the photo.
- The density image and frame snapping use the scan's **full-resolution** points in a slab around the wall (10 cm in front, 8 cm behind), in 2 cm cells averaged with their neighbours. Suggestions reuse the WASM door / window detector (`suggestOpenings`, also used by *Detect openings*).
- **No new dependency:** the `.scan2scene` bundle uses a small zip writer (stored entries) and reader (stored or deflated, through the browser's `DecompressionStream`), not fflate.
- Photos are stored in IndexedDB as `image:<hash>` (SHA-256 of the re-encoded JPEG). Data: `Project.wallImages: WallImage[]` with `{ roomId, wall, rect?, imageId, name, pins, levelling, opacity? }`; pins are photo coordinates (0..1, y down) for the target's bottom-left, bottom-right, top-right, top-left corners.
- Not built: **From scan** as a photo source (an orthographic capture of the mesh), and showing a slice of PLY points sharper than the general point size. Removing a corner can leave a photo on the wrong wall (photos keep their wall's index).
- Checked: a checkerboard photographed (synthetically) at a steep angle comes out with every cell in place and edges within 2 mm after pinning; the export opens in Blender with the photo the right way round and holes at the openings; a dragged door edge snapped onto the doorway in a real scan.


### Wall view

- Select a wall and press **View wall** (or double-click it in 3D): an orthographic camera looks straight at the wall's inner face, framed to the wall's width and the room height.
- Only a thin slice of the scan near the wall shows (default 30 cm in front to 15 cm behind; slider), so the room's furniture doesn't hide it.
- Background: the **scan's textured mesh**, clipped to that slice. This means keeping the parsed mesh for GLB scans (today it's thrown away after making points). PLY scans show their points, blurrier.
- Overlay: the drawn wall and its openings with the step-0 handles, a 10 cm grid, and rulers along the bottom and side.

### Help placing openings

- A density image of the points on the wall plane: doors and windows are empty rectangles.
- **Suggested openings** appear faint; click to accept, or drag to adjust.
- Opening edges **snap** to sharp density changes (door frames) while dragging.

### Corner-pin projection

- **Add image** to a target: the whole wall, or a rectangle you draw on it.
- Source: a photo file (JPEG, PNG, WebP; HEIC works in Safari only, so ask for JPEG) or **From scan** (an orthographic capture of the mesh, already straight).
- Pin editor: the photo in a panel next to the wall view. Drag four pins to the photo's matching corners; the wall shows a live preview. Opacity slider to check it lines up.
- The four pins give a perspective correction (homography). The photo is **straightened into a flat texture** at about 2 mm per pixel (at most 4096 px), on the GPU, then shown on the wall. It's never mapped skewed onto two triangles.
- A brightness-evening slider (divides out large-scale light falloff).
- Pins stay editable later; the original photo is kept (downscaled to 4096 px) so it can be re-straightened.

### Showing it

- A projected image is a separate thin **decal** mesh 1 mm in front of the wall, built from the wall's inner face so openings stay as holes. The wall itself doesn't change.

### Data

- `ImageAsset { id, hash, width, height }`: bytes in the browser's storage (IndexedDB), keyed by hash.
- `Projection { id, roomId, wall, rect | 'whole', imageId, pins: 4 × [u, v], levelling }` in the project.
- **Project files:** `.scan2scene.json` can't hold images. Saving becomes a zip bundle (project JSON + images); JSON-only projects still open. Needs a small open-source zip library (e.g. fflate, MIT).

### Export

- Each decal is its own mesh with its own material and embedded JPEG, named like `Room 1 Wall 2 Photo`, with extras pointing back to the projection. Blender opens it textured.
- The export dialog lists the photos it will include, each with a checkbox (privacy).

### Done when

- A test photo of a checkerboard taken at an angle comes out with straight lines after pinning.
- A door traced over a projected wall photo lands within about 2 cm of the real frame in the scan.
- The export opens in Blender with the photo on the wall and holes at the openings.

---

## Between steps 1 and 2: the scan in 3D and scan textures (done)

Added after step 1, from use: the wall view showed the textured scan, but the 3D and play views showed only points and plain walls.

- **Show scan: Points / Textured mesh / Hidden** for the 3D and play views (`Viewer.setScanLook`). The mesh is the one the wall view uses (unlit, double-sided), now with the section cut. Plan view keeps the points. Play hides points as before but keeps a textured mesh.
- **Scan texture on surfaces** (`Room.scanTexture`, engine/scanSkin.ts). For each wall, the floor and the ceiling, an orthographic camera faces the surface with near / far planes 6 cm in front and 8 cm behind it, and draws only the scan meshes (on their own layer) into a half-float render target (`Viewer.bakeScan`), read back to sRGB bytes. Empty pixels are filled by push-pull (average down a pyramid, fill each level from the coarser one, bilinear). Under 8 % scanned, a surface gets nothing. Decals reuse `decalGeometry` (walls, holes at openings) and `capGeometry` (floor, ceiling), 0.5 mm in front, with UVs from projecting each vertex through the bake camera, so image and geometry can't disagree. The material is lit like the walls, with a smaller polygon offset than photos so photos stay in front.
- Not stored: only the flag is saved; textures are rebaked about 250 ms after the room, its openings, the scan's placement or the loaded scans change (the stale ones hide meanwhile). A 3.9 × 3.4 m room takes about 0.25 s (774 × 488 px walls, 200 px per metre).
- Export: `Room N Wall K Scan Texture` / `Floor` / `Ceiling` meshes with a JPEG each, `extras.type = 'scanTexture'`.
- Checked on a real scan: textures upright and in place (lining up with the scan mesh drawn over them in play), photo over the scan texture with no z-fighting at grazing angles, the export valid (0 errors, 0 warnings) and right way round in Blender.
- Limits: things touching a surface come along (a sideboard's back, a plant against the wall, chair feet on the rug). Step 2's clean patches and step 3's feature planes are the way past that.
- For step 2: `bakeScan` is the "wall-view capture from the scan" its flow mentions; a capture can feed the tile picker directly.

---

## Step 2: Tiling materials from photos (done)

Built as planned below, with these differences:

- **Decals, not room UVs.** Each surface with a material gets a thin mesh 0.5 mm in front of it (walls with holes at the openings, floor and ceiling as the outline), like the scan texture, instead of new UVs and materials on the room's own meshes. One wall can then differ from the rest without splitting the wall mesh, and the layers stack the same everywhere: colour < scan texture or material < photo. A surface's material replaces its scan texture (the scan texture skips it).
- **Tiling in the UVs**, not `KHR_texture_transform`: the decal's UVs are the surface's metres (walls: along and up; floor and ceiling: plan X and −Z), shifted, turned and divided by the tile size. Every importer lays it the same; Blender shows the UVs counting tiles. The export texture repeats (`REPEAT` sampler).
- **Seamless edges by continuation.** The tile is straightened with a margin past its right and bottom edges (the homography extends past the pins); the first columns and rows are cross-faded (smoothstep) with what continues past the opposite edges. With the pins on whole planks the result is exact; a few percent off, the seam becomes a soft blend (faint doubled joints near the edges). *Edge blend* sets the band (default 15 %).
- **Size**: typed, or *Measure* (two clicks on the tile and a distance, scaling both sides). Captures from the scan (`TileMaterial.pxPerM`, 400 px per metre) take their size from the pins.
- **Assigning**: buttons in the material (floor, walls, ceiling of the selected room) and selects in the Room panel and the wall view, not drag and drop.
- Data: `Project.materials: TileMaterial[]` (`{ name, imageId, pins, size, levelling, blend, pxPerM? }`), `Room.materials: { floor?, ceiling?, walls?, wall?: { [index]: SurfaceMaterial | null } }`, `SurfaceMaterial = { materialId, rotation, offset }`. The pin editor is now its own component (`PinEditor.svelte`), shared with wall photos.
- Tiles bake on the CPU (`bakeTile`, ~1024 px in the app, 2048 px in the export) about 120 ms after the pins or sliders stop; the old tile stays meanwhile.
- Checked: a synthetic photo of a 14 cm plank floor at a steep angle, pinned on one repeat (56 × 120 cm), gives joints at 0, 13.9, 28, 41.9 cm; laid on a floor it reads seamless from 1 m in play; turning it 90° turns the planks; in Blender the floor's UVs advance one tile per 0.56 m across and 1.2 m along, planks along X as in the app, validator clean. Pins 3 % off: hard seams without blending, soft with 15 %. A capture of the real floor from the scan takes ~0.8 s and its size follows the pins.
- Not built yet: random tile variation to hide repeats on large floors.


### Flow

1. Add a photo (or use a wall-view capture from the scan).
2. Drag a **four-corner box** over a clean patch: the same pin editor as step 1.
3. Give its **real size**: type it ("this tile is 30 cm") or click two points a known distance apart. Scan captures know their size already.
4. The app straightens it, evens out the brightness, and **blends the edges** so it repeats without seams. A 3×3 preview shows the repeat, with a seam toggle.
5. Assign it: drop it on a floor, a ceiling, all walls of a room, or one wall. Rotate (plank direction, snapping to the walls) and offset per surface.

### Under the hood

- `Material { id, name, imageId, pins, size: [w, h] m, levelling, rotation, offset }` in a project material list, shown in a Materials panel.
- Room geometry gets **texture coordinates in metres** (floor and ceiling: plan X/Z; walls: distance along the wall and height). A material's size and rotation then become a simple transform.
- Materials override room colours; colours stay as the fallback and for surfaces without a material.
- Hiding repeats on large floors: version 1 relies on picking a bigger patch. Later: random tile variation in the shader (it only shows in the app; the export would need a larger baked tile).

### Export

- Room surfaces export with their material's texture and a texture transform (glTF `KHR_texture_transform`, which Blender's importer turns into a Mapping node), so the tiling is the same in Blender.

### Done when

- A photo of a wooden floor taken at an angle gives planks of the right width on the room floor, with no visible seams at 1 m viewing distance.
- The same floor in Blender has the same plank size and direction.

---

## Step 3: Feature planes (done)

Built as planned below, with these differences:

- **Depth from the scan.** Drawing a feature on a wall measures how far the scan stands out over the middle of its rectangle (the busiest 3 cm band of point distances from the wall, up to 0.9 m; under 2.5 cm is flat) and captures its picture straight away when a mesh scan is loaded. A picture frame or a sideboard is then one drag. *From scan* measures again.
- **Drawing in 3D** works on any wall under the pointer (the rectangle shows on that wall while dragging), as well as on the viewed wall in the wall view.
- **Capture** is an orthographic view along the feature's normal over its front, keeping the scan from 6 cm in front of the front to 8 cm behind the wall (3 cm behind a free feature's back), 400 px per metre up to 2048 px, gaps filled. It's stored as an image with pins on its corners, so it can be trimmed like a photo.
- **Sides** of a box use the front's edge UVs with a blurred copy of the picture (material group 1; in the export a 64 px blurred JPEG), so the edge colours run along them without streaks.
- **Masks** are three fixed shapes: rectangle, arch (straight sides and a half-ellipse top, a semicircle when it fits) and oval; no free polygons yet. A box follows the shape (curved sides have smooth normals).
- **Listed** in its own *Features* section of the sidebar (the "scene graph" is the room graph); selecting one opens its panel, which replaces the wall view's photo panel while it's open.
- Wall features take `G` (over the wall) and `S` (`X` / `Y` size, `Z` depth); free ones the full gizmo and `G` / `R` / `S`, like a model. `⌘D` duplicates.
- Data: `Project.features: Feature[]`, `Feature { id, name, host: { roomId, wall, rect } | { position, rotation, size }, depth, mask?, image?: { imageId, name, pins, levelling, fromScan? } }`. A wall feature's front is `depth` (at least 1.5 mm) in front of the wall; a free one's origin is the middle of its front, its local +Z out of the front.
- Play: features standing out 2 cm or more are fixed convex hulls.
- Checked on a real scan: a framed picture (flat, 59 × 46 cm) and a sideboard as a fireplace stand-in (measured 46 cm deep, 2.40 × 0.75 m) each from one drag; the sideboard blocks the player in play (a ray at knee height stops at its front, above it at the wall); a tabletop as a free plane laid flat and moved with typed `R` / `G` values, captured from the scan; an oval with a 3 cm rim; a picture drawn straight onto a wall in 3D. In Blender: four separate objects with their pictures, the sideboard 2.40 × 0.46 × 0.75 m, the tabletop at its place; validator clean.

### Planned

- A **feature** is a rectangle you draw on a wall (in the wall view, or by clicking a wall in 3D and dragging), with its own image from a photo (pinned) or **Capture from scan** (one click).
- It can stand out from the wall: a protrusion distance (e.g. a fireplace front), optionally as a box with the image on its front.
- **Free planes** not on a wall (a tabletop, a TV) get the full step-0 gizmo.
- Wall features get step-0 handles: edges resize, middle slides along the wall.
- Optional simple mask (polygon or arch) for things that aren't rectangles, like an arched mirror.
- Listed in the scene graph; exported as named meshes with `type: "feature"` in extras.
- `Feature { id, host: { roomId, wall, rect } | { pose }, depth, projection, mask? }`.

### Done when

- A fireplace and a framed picture can be made from the scan in under a minute each, look right in play mode, and come into Blender as separate objects.

---

## Step 4: Depth and normal maps (scan-mesh part done)

Built from the scan mesh, with these details and differences:

- **Capture:** the same face-on orthographic view and slab as *Capture from scan*, drawing the scan mesh with a material that writes its distance out of the front (out in red, in in green: the output is clamped at 0) into a half-float target. 200 px per metre, up to 1024 px.
- **Cleaning:** a plane fitted to the main surface (within 2 cm, then 1 cm, of the median) is taken off, so a slight lean isn't relief; clipped to ±8 cm; gaps filled (pull-push); 3 × 3 median; a 1-2-1 blur against the mesh's facets.
- **Stored** as a 16-bit PNG in browser storage and the project file (red high byte, green low; exact round trip). `Feature.relief { heightId, range, strength, displace, size }`; the normal map is made from it when loaded.
- **In the app:** a tangent-space normal map on the front (TSL `normalMap`, screen-space tangents), *Strength* 0–3. **Real geometry** (rectangles only) makes the front a displaced grid (1 cm, at most 200 × 200 cells) with sides down to the wall, and drops the normal map (it would add the relief twice). Play draws it; colliders are still the feature's box.
- **Export:** glTF `normalTexture` (PNG; three's exporter flips green for glTF, as the meshes have no tangents, which the validator notes as a warning: Blender computes them), or the displaced grid. The height map isn't put in the GLB: Blender's importer skips images no material uses, and the displaced grid is the useful form there.
- **Checked** on the real scan: a sideboard (−8…+6.9 cm: the plinth recessed under the body, the deeper right-hand cabinet, the top lip, all clear as real geometry), two framed pictures (the frame standing 1–3 cm proud of the canvas), a cluttered tabletop. In Blender the landscape picture as a normal map and as displaced geometry light the same way from above and from the left (so the normal map's green is the right way round); validator 0 errors.

### From the scan mesh (as planned)

- For a feature, render the scan mesh's depth orthographically within its rectangle and slice, measured from the feature plane: a **height map** (16-bit), cleaned up (median filter, fill holes), then a **normal map** from it.
- The mesh (triangles of about 1 cm in Apple's scans) gives far more detail than the points (about 1.6 cm apart), but fine detail in the photo isn't real geometry.
- In the app: the normal map on the feature's material. Export: glTF `normalTexture`; glTF has no displacement, so the height map is also exported as a PNG next to the file, or as a displaced grid mesh (option) for Blender.

### From a photo alone (later, optional)

- A free local depth model (e.g. Depth Anything V2 Small, Apache-2.0, about 100 MB, run with onnxruntime-web, MIT, on WebGPU). Its depth is relative, so it's scaled using the feature's plane and size.
- A large download: ask before downloading, and make it optional.

### Done when

- A brick fireplace or a panelled door shows believable relief under the app's sun and in Blender.

---

## Cross-cutting

- **Storage:** images in IndexedDB, keyed by hash; finished textures saved at 2048 px by default (4096 max). Shown in a storage line in the Project panel (done: *Stored here*, by kind, with unused items to free, measured only once the stored project is loaded and again just before freeing, and the browser's persistence).
- **Scan mesh:** kept for GLB scans (parsed once per session, from the stored GLB bytes).
- **Privacy:** photos never leave the machine; the export dialog lists every embedded image.
- **HEIC:** ask for JPEG (iPhone camera setting "Most Compatible", or export as JPEG). Free HEIC decoders are LGPL, which sits badly in an MIT web app.
- **New dependencies:** none in step 1 (its zip code is our own); onnxruntime-web (MIT) and a depth model only for step 4's optional part, and only with your approval.
- **Testing:** each step tested in the separate test copy of the app (`scantest.localhost`), never your own project, plus headless Blender checks of the export.
