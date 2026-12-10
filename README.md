<img src="public/logo.svg" width="72" height="72" alt="SceneScheme logo: a room corner, one wall still scan points">

# SceneScheme

Turn an iPhone LiDAR room scan into a simple, exportable 3D scene, right in the browser.
Everything runs locally: your scans never leave your machine.

**[▶ Open SceneScheme](https://pipebrain.github.io/scenescheme/)** in a desktop browser (Chrome, Edge or
Safari with WebGPU; others fall back to WebGL2). The hosted app is the same static site: scans you open
there are read in your browser and stored only in that browser, never uploaded.

MIT licensed. Built with three.js (WebGPU renderer, WebGL2 fallback), Svelte 5, TypeScript,
Vite, and a Rust → WebAssembly module (`wasm/scan-core`) for point cloud processing.

![SceneScheme with the synthetic sample room: the outliner on the left, a sofa selected in the 3D view with its move gizmo, and its properties on the right](docs/screenshot.jpg)

**v0.1.0 alpha.** See [CHANGELOG.md](CHANGELOG.md).

## The interface

Laid out like Blender, in five steps from scan to export:

- **Top bar:** the project name (click to rename), the menus (*File*, *Edit*, *View*, *Add*, *Scan*,
  *Help*), the steps *Scan › Room › Details › Furnish › Export*, undo and redo, the *3D* / *Plan* /
  *Wall* switch, *Play* and *Export*. A step opens its page in the properties panel; selecting
  something moves to the step it belongs to
- **Outliner** (left): scans, rooms with their doors and windows, models, features and materials.
  Click one to select it; `+` on a group adds one. A selected room lists its walls: point at one
  to light it up in the view, click to select it, double-click to rename it. *Stored here* sits
  at the bottom
- **Properties** (right): the settings of what's selected, or the current step's page when nothing
  is. Expert settings (the scan's up axis, voxel size and cut height, a model's play physics, …)
  fold away under *Advanced* sections, which remember whether you opened them
- **On the view:** its name in the corner (*User perspective*, *Top orthographic*, …); a tool
  palette (select, move, rotate, scale, transform, then room, door, window, paint, model); an axis gizmo
  and view buttons on the right; *Statistics* (from the status bar or *View*): points, timings,
  frame rate, the model's size
- **Camera (Blender's numpad):** click an axis on the gizmo, or `1` / `3` / `7` for front, right and
  top (`Ctrl` for back, left, bottom; the same key again flips to the other side). Axis views are
  orthographic; orbit away and the view goes back to perspective. `5` switches perspective and
  orthographic, `F` / `Home` frames everything, `.` frames the selection. The camera glides
  between views; a drag stops it
- **Focus** (`/`, or the button under the gizmo): the selection stays solid and everything else
  goes to a faint x-ray, the scan too, except the part around the selection. Selecting something
  else moves the focus; `/` again, *Leave* or deselecting ends it
- **Dollhouse walls** (`C`, the bars button under the gizmo, or *View*): *Walls up*; *Cutaway*,
  where the walls between you and each room drop to a low stub as you orbit and the ceilings go,
  as in The Sims; or *Walls down*, every wall at the stub. A bar along the bottom of the view
  switches between them and sets the *Stub* height (5 cm to 1.5 m). Everything on a cut wall
  goes with it: photos, scan textures, materials, sky surfaces, windows, features standing out
  from it, and the scan's points near it, while furniture in the room stays. Stubs get a dark
  top, as cut walls do in an architectural section, open at doorways. What's cut away can't be
  clicked, so a click goes through to the floor or the wall behind. The 3D view and play's
  dollhouse camera only: the plan, the wall view and play's other cameras keep every wall, and
  the export is unchanged
- `?` lists the keys

## Status

**Phase 1, scan viewer:** import `.ply` (ASCII or binary, point cloud or mesh export, Y-up or
Z-up); voxel downsampling and room analysis in WASM (floor, ceiling, wall angle); the scan is
squared to its walls with the floor at y = 0; dollhouse section cut; orbit view.

**Phase 2, room shells:**

- Plan view (top-down, orthographic) with a wall density map from WASM as a tracing underlay
- Room tool (`R`): click corners; snaps to detected walls, other corners and their x/z;
  segments stay square unless Shift; Alt turns snapping off; live dimensions
- Auto room: the rectangle of detected walls that the scan covers best (so furniture and glimpses
  of the next room through a doorway don't widen it), plus door/window detection
- Select tool (`V`): drag corners, walls (push/pull) or whole rooms; double-click a wall to add a
  corner; Alt-click a corner to remove it
- Door (`D`) and window (`W`) tools; openings drag along their wall; detect doors and windows from
  gaps in the scan (WASM)
- Parametric walls with mitred corners and real openings, floor, ceiling, window glass
- Undo/redo (`⌘Z` / `⇧⌘Z`), autosave of the project and the scan in the browser, save/open
  project files (`.scan2scene.json`, or a `.scan2scene` zip once a project has photos)
- Project files don't hold the scan itself (it can be large). Opened in a browser that doesn't have
  it, the scan shows as *not loaded · Locate file…* in the outliner, with a notice over the
  view: click either and pick the scan file, whatever it's called now, and it goes back in its
  place, the rooms lined up as before. *Add a scan…* also re-attaches a file with the same
  contents or the same name. The project keeps each scan's size and a hash, so picking a
  different file asks first
- *Stored here* (bottom of the outliner): what this browser keeps for the project, by kind (scans, wall
  photos, material photos, feature pictures, relief maps, the sky panorama, your models), and what nothing uses any
  more (images and scans left by removed photos, features or materials, or by a project opened
  over this one): *Free* deletes those, never anything the project or its undo history uses. If
  the browser may clear the site's storage when the disk runs low, it says so, and *Keep it* asks
  it not to

**Phase 3, export:**

- GLB (glTF binary), glTF (JSON) and OBJ; metres, Y up, opens directly in Blender, Godot, Unity
- Named nodes per room (walls, floor, ceiling, glass) with PBR materials and world-space UVs
  (1 unit = 1 m) for tiling textures
- Room and opening parameters in glTF `extras` (custom properties in Blender)
- Optional empties at every door and window (local +X along the wall, +Z into the room) for
  placing models, and optionally the scan as a coloured point cloud
- Exports pass the Khronos glTF validator: `node scripts/validate-export.mjs file.glb`

**Phase 4, objects:**

- Model library (`M`): 18 bundled CC0 household models from [Poly Haven](https://polyhaven.com/models)
  (seating, tables, bedroom, storage, electronics, lighting, decor), plus your own `.glb` uploads
  (stored in this browser; drop a `.glb` on the page to add one)
- Click a model, then click in the 3D or plan view to place it on the floor or on top of another
  model; `Q` / `E` rotate it 15° before placing; Shift-click places several
- Click a model to select it; drag it to slide it across the floor or onto other models, or use the
  gizmo and keys described under *3D handles* below
- Model panel: exact position, rotation, scale or real-world size, keep proportions, duplicate
  (`⌘D`), drop to floor, delete; every model shows its author and licence
- Placed models are exported as named nodes (asset id, author, licence in `extras`) with their
  meshes and PBR textures (JPEG kept as JPEG); duplicates share mesh data

**Phase 5, connected rooms:**

- Several scans per project (scan each room on its own): every scan is squared to its walls and
  set down beside the model, and keeps its own placement; the Scans list switches the one the room
  analysis and Auto room work on (click one in the outliner)
- Portals: select a door and choose *Connect to* a door in another room. That room, its scan,
  everything already joined to it and the models standing in it turn and slide so the two doors
  meet, one wall thickness apart
- Room graph panel: the rooms as a mini plan with their connections; flags connections whose
  doors were edited out of line, with *Re-align* and *Unlink*
- Rooms move as groups: Shift-drag a room, or *Turn 90°*, to move it with its scan, connected
  rooms and models (a plain drag still adjusts just the room over its scan)
- Shared walls: back-to-back walls are built once (by the taller room) with both rooms'
  openings cut through, and doorways get floor across the wall thickness
- Export: rooms list their scan and `connectedTo`; each portal is an empty in the middle of the
  doorway (local +Z from room a into room b); the root's `graph` lists rooms and portals
- Projects from earlier versions open as before (their one scan becomes the first scan)

**Phase 6, play:**

- *Play ▶* (or `Enter` with the Select tool) walks you through the model with rigid-body physics
  ([Rapier](https://rapier.rs)): walls, ceilings and window glass are solid, doorways are real
  openings, so you can walk from room to room
- A 1.7 m capsule player with Rapier's character controller: climbs low steps, slides along walls,
  jumps. `C` switches camera: first person at eye height (1.6 m), third person with the camera
  pulled in so walls don't block the view, and *Dollhouse*: high up and back looking down on the
  player, with the walls in front cut away and the ceilings gone (Walls down if the 3D view has
  them down). The mouse turns it around the player, the wheel zooms, and a click pushes what's in
  front of the player
- Play fills the window (the panels hide); *Full screen* or `F` fills the whole screen, and
  stopping play leaves it. In full screen `Esc` leaves full screen first, then stops
- Models are dynamic convex hulls: walk into them or click to push them; light things fly, heavy
  ones barely budge. The crosshair names what you're aiming at and its mass
- Mass is estimated from the kind of model and its size (sofa ≈ 39 kg, coffee table ≈ 25 kg,
  vase ≈ 2 kg); override it under *Play physics* in the model's properties, or tick *Fixed in place* so it can't move. Both are
  saved with the project and exported in each model's `extras` (`mass`, `fixed`)
- `Esc` stops and puts every model back; `Enter` stops and keeps where they ended up (one undo puts
  them back)
- Models placed overlapping each other are eased apart before play starts rather than flung
- Rapier (≈ 1.7 MB gzipped) only downloads the first time you press Play

**Phase 7, polish:**

- Room colours from the scan: *From scan* in the Room panel takes the walls', floor's and ceiling's
  colours from the scan points lying on them (the median, so pictures, sockets and furniture in
  front don't skew it); *Auto room* does it by itself. Change any of them with the colour pickers,
  or go back to the defaults. Where two rooms share a wall, each side has its own room's colour
- Colours are saved with the project and exported as per-room materials (and in each room's
  `extras` as `colors`), so they open in Blender as they look in the app
- Shadows from a high key light (walls and models cast them, ceilings don't, so light reaches the
  rooms in the 3D view and in play), soft environment lighting for reflections on wood, metal and
  gloss, and tone mapping so bright walls don't clip to white. *View › Shadows* turns them off on
  slow machines
- Video recording: *View › Record a video…*, or *● Record* / `V` in play mode, records the 3D view
  (not the panels) and saves an MP4 when you stop (WebM in browsers that can't record MP4). The
  *REC* badge stops it too; a recording started in play stops and saves when play does
- Mesh scans: `.glb` / `.gltf` exports (textured meshes, as most LiDAR apps produce) load as scans
  too. The mesh is turned into an even point cloud coloured from its textures, so analysis, *Auto
  room* and *From scan* colours work the same as with PLY. A small `.glb` dropped on the page is
  still a model to place; one the size of a room is taken as a scan

Not yet: picking things up and carrying them, stairs between floors, see-through portals.

**3D handles (Blender-style):**

- The tool palette on the left of the view picks the gizmo a selected model shows: *Select* (none),
  *Move* (red / green / blue arrows, plane squares, a white circle to move in the view plane),
  *Rotate* (axis rings, a white ring about the view, and a trackball inside), *Scale* (box-tipped
  axes, planes, the outer ring for uniform) or *Transform* (all three)
- Blender's keys work on whatever is selected, without the gizmo: `G` move, `R` rotate (`R R`
  trackball), `S` scale; then `X` / `Y` / `Z` lock an axis (again: the model's own axis; `Shift`
  with it: the plane without that axis), type a number for an exact value (`G Y 0.5`, `R Z 90`,
  `S 1.5`), `Enter` or click to finish, `Esc` or right-click to cancel. `Shift` gives fine control,
  `Ctrl` turns snapping off (or on) for the move. The numbers show in the status line as you go
- *Edit* menu: global or the model's own axes, *Snap while moving* and its steps (1 cm · 5° · 1%,
  5 cm · 15° · 5%, 10 cm · 45° · 10%)
- Axes and numbers are Blender's (Z up): the gizmo's colours, the `X` / `Y` / `Z` keys and the
  Model panel's Location / Rotation / Scale / Dimensions read the same as in Blender after export
- In the 3D view, click a wall to select its room: drag the white corners along the floor, the blue
  handle on a wall to push it in or out, or the cone above the room to set its height
- Click a door or window in the 3D view to select it: its frame's side edges set the width (`Alt`:
  both sides at once), the top the height, the bottom a window's sill, and the middle slides it
  along the wall, past a corner onto the next wall. The distances to both corners show while you
  work. In the plan view, drag an opening's ends to resize it
- `G` / `S` work on openings (slide, resize) and `G` / `R` on rooms (move, turn); `Alt+R` and
  `Alt+S` reset a model's rotation and size, `Alt+G` puts it back on the floor
- `Shift+A` opens an Add menu (Room, Door, Window, Model) at the pointer; the room tool is there
  now that `R` rotates

**Wall view and photos on walls:**

- *Wall* in the top bar, or double-click a wall in the 3D view, looks straight at a wall
  (orthographic). Only the scan near the wall shows (*Depth*: 5–150 cm in front of it), so
  furniture further into the room doesn't hide it. A mesh scan shows its own textured triangles
  here, much sharper than points; a PLY shows its points. `[` / `]` or ‹ › step round the walls,
  `Esc` goes back to 3D
- A 10 cm grid with rulers along the bottom and side; *Behind: density* shows how much scan lies
  on the wall, so doors and windows read as empty rectangles
- Doors and windows: click one to edit it with the same handles as in 3D. Dragging a side snaps
  it to the frame in the scan (the sharpest change in coverage nearby; `Ctrl` turns it off). The
  scan's suggestions show faint and dashed (*Suggestions*): click one to add it. `D` / `W` then a
  click add a door or window where you click
- *Photos*: add a photo of the wall (or of a rectangle you draw on it), then drag four pins onto
  the matching corners in the photo. The wall shows it straightened (a perspective correction,
  computed per pixel, so straight lines stay straight) and updates as you drag. A loupe magnifies
  the pin you're placing; `Shift` drags finely and the arrow keys nudge by a pixel. *Opacity*
  helps line it up with the scan; *Even light* divides out large-scale light falloff
- Photos are separate thin meshes 1 mm in front of the wall, with holes at doors and windows; the
  wall itself doesn't change. They show in the 3D view and in play too, lit and shadowed like
  the wall (a rough, matte material, the same as in the export); in the wall view they're unlit
  and drawn over the scan so you can line them up
- Photos are turned upright, shrunk to at most 4096 px and re-encoded as JPEG when added, which
  also drops their metadata (camera, GPS position, time). They stay in this browser, and go into
  saved `.scan2scene` files (a zip with `project.json` and `images/`)
- Export (glTF): each photo is baked into a flat JPEG at about 2 mm per pixel and exported as its
  own mesh and material, named like `Room 1 Wall 1 Photo`, with its rectangle and pins in
  `extras`. The export panel lists the photos with a checkbox each, so you choose what goes into
  the file

**The scan in 3D and on the model:**

- *Show as* (the scan's properties, the *View* menu, or the play bar):
  *Points*, *Textured mesh* or *Hidden*. One setting for 3D and play: play starts with what 3D
  shows, and a change in play stays when you stop. A
  mesh scan (.glb) can show its own textured triangles, unlit, with the section cut. With *Model:
  hidden* and *Textured mesh*, play lets you walk through the scan itself (the walls stay solid)
- *Scan texture on surfaces* (the room's properties) copies the scan's colours onto the room's walls, floor
  and ceiling. Each surface is drawn face-on from the mesh scan, keeping only what is within 6 cm
  in front of it and 8 cm behind, so pictures, skirting, sockets and rugs stay while most furniture
  doesn't; what furniture hid is filled in from around it. About 0.25 s a room, redone shortly
  after the room or the scan changes. At 5 mm per pixel it's as sharp as the scan's own texture
  (phone scans: blurry close up)
- The textures are thin meshes just in front of each surface, lit and shadowed like the walls and
  behind any photos, so a photo replaces them where it covers. They aren't stored: only the
  setting is saved, and the textures are rebuilt from the scan, which must be loaded in this
  browser. Furniture standing against a wall (a sideboard, a plant) can get painted onto it
- Export (glTF): one mesh and JPEG per surface, named like `Room 1 Wall 1 Scan Texture`, with
  `extras` saying which surface and how much of it was scanned (*Scan textures* in the export
  panel)

**Tiling materials:**

- *Materials* (the *Details* step, or `+` on Materials in the outliner): *From photo…* (a photo of a floor, tiles, a brick wall; at an angle is
  fine) or *From scan…* (a face-on capture of a floor, wall or ceiling from the mesh scan). Drag the
  four pins onto the corners of **one tile**: a clean patch, a whole number of planks or tiles
  across and along, corner to corner. Same pin editor and loupe as wall photos
- *Tile size*: type it, or *Measure…*: click two points on the tile a known distance apart and
  give the distance. Captures from the scan know their scale, so their size follows the pins
- The tile is straightened, its light evened out (*Even light*), and its edges blended into what
  continues past the opposite edges (*Edge blend*), so it repeats without seams even when the
  pins are a little off. *Repeat 3 × 3* shows it tiled, with *Seams* marking the tile edges
- Lay it from the material (*Put on Room 1: Floor / Walls / Ceiling*) or in the Room panel's
  *Materials* (floor, walls, ceiling), each with a *Turn* (⟲ 90°) and a *Shift* in cm, or with the
  paint tool. One wall can have its own material, or none, in its own panel (select the wall)
- A material goes over the room's colour and replaces the scan texture on that surface; photos go
  over materials. Materials are saved with the project; their images go into `.scan2scene` files
- Export (glTF): a mesh per surface (`Room 1 Floor Oak`) just in front of it, with a repeating
  JPEG tile (up to 2048 px) and UVs counted in tiles, so Blender, Godot and Unity lay it at the
  same size and direction. `extras` hold the tile size, turn and shift

**Walls one at a time:**

- With a room selected, click one of its walls in 3D (or in the plan, or its row in the outliner)
  to select just that wall; the wall under the pointer lights up first, with its name. `Esc` goes
  back to the room. Its panel has a *Name*, its own *Colour* (over the room's wall colour) and
  *Material* (over the room's walls' material), and *Face this wall* for the wall view
- Walls are named for the side of the room they're on, north being up in the top view:
  `Room 1 · Wall 3 · north · 4.20 m`. Give one a name (*Fireplace wall*) and it's called that
  everywhere: the outliner, panels, the wall view, the export
- Adding or removing a corner keeps each wall's name, colour and material on the same wall (both
  halves of a split wall keep the colour and material; the name stays on the first)

**Paint** (`B`, or the bucket in the tool palette):

- Point at a wall, floor or ceiling: it lights up, a label says which one, and it shows the paint
  before you click. Click to paint it (one undo step). `Shift`-click paints every wall of the room;
  `Alt`-click (or the picker in the bar) picks up a surface's paint
- The bar's swatches: the colours already in the project first, a few more, any colour (`+`), the
  *Sky*, every tiling material, and *the room's* (takes a wall back to its room's colour and
  material). Works in 3D, the plan and the wall view. The scan is hidden while you paint, since
  its points lie on the walls and would hide the paint; it comes back after
- Export: each wall with its own colour gets its own material (`Wall #9db4c6`); the room's
  `extras.walls` lists every wall's `name`, `facing` and `color`, in outline order

**Sky:**

- *Sky* in the *Details* step: *Panorama…* (an equirectangular photo, twice as wide as high: JPEG,
  PNG or WebP) or *Plain sky* (a painted blue sky over a grey-green ground). *Turn* and
  *Brightness*; *Save…* gets the panorama back out, e.g. for Blender's World background
- Give any wall, floor or ceiling the *Sky* material (paint it with *Sky*, or pick it in the room's
  or the wall's properties): it shows the sky in the direction you look through it, like a window onto
  the far distance. Play shows the sky outside the windows and doorways too, and the two line up
- *Sky room* (a 3D sky, under *Advanced* in the Sky panel): build the view outside as a room of
  its own at small scale (hills, a street, trees, a scan of the garden) and pick it. In play it's
  drawn behind everything at *Scale* (1 : 16 unless you change it), from a camera at your position
  ÷ the scale, so it moves a little as you walk; sky surfaces, windows and open doorways show it.
  *Ground height* sets where the world's floor is in it. The sky room's own sky surfaces show the
  panorama: a sky room never shows another one. It's left out of play's physics, so it's
  scenery, not somewhere to walk; in the editor it's an ordinary room you edit like any other
- Export (glTF): each sky surface is its own unlit mesh (`Room 1 Wall 2 Sky`) with the sky baked
  as seen from the middle of its room at eye height, since nothing outside the app looks it up
  by viewing direction. The root's `extras.sky` holds the panorama's name, turn and brightness;
  the sky room carries `extras.skyRoom` (`scale`, `groundHeight`). The panorama goes into saved
  `.scan2scene` files

**Feature planes** (a fireplace, a framed picture, a mirror, a tabletop, a TV):

- *Features* (the *Details* step, or `+` on Features in the outliner), *On a wall…* (or `Shift+A`, *Feature on a wall*): drag a rectangle
  on a wall, in the wall view or straight onto any wall in 3D. How far it stands out is measured
  in the scan (the distance most scan points over it are at; under 2.5 cm counts as flat), and
  its picture is captured face-on from the mesh scan, so a fireplace or a picture takes one drag
- Its own picture: *Capture from scan* (again, after resizing), or *Photo…* with the same pin
  editor as wall photos (drag the pins onto the feature's corners in the photo), *Even light*
- *Stands out* turns it into a box: the picture on the front, a blurred copy of its edge along the
  sides. *Shape*: rectangle, arch (round top) or oval
- On a wall: drag its edges to resize it and its middle to slide it (3D and wall view), or `G` /
  `S` (`S`, `Z` sets how far it stands out), or type the numbers in its panel
- *Free plane* (or `Shift+A`, *Free plane*): free-standing where the 3D view looks, moved, turned
  and resized with the gizmo or `G` / `R` / `S` like a model; *Lay flat* for a tabletop. *Thickness*
  makes it a slab
- *Relief* (needs a mesh scan): *Capture relief from scan* measures the scan's shape face-on over
  the front (5 mm grid; bricks, panels, a frame's moulding). It's levelled to the front's main
  surface and kept within ±8 cm of it (a deeper recess, like a firebox, is clipped). Shown as a
  normal map under the sun; *Strength* scales it. *Real geometry* (rectangles) makes the front a
  displaced 1 cm grid instead. The scan's triangles are about 1 cm, so finer detail isn't there.
  Capture it again after resizing (the panel says when it's stretched)
- Features stand in front of photos, materials and scan textures; ones standing out 2 cm or more
  are solid in play
- Export: each feature is its own object (`Feature 1`), its origin at the middle of its front,
  wall features under their room, free ones at the top level; `extras` `type: "feature"` with its
  wall and rectangle (or size), depth and shape; its picture as a JPEG (up to 2048 px). Relief as
  a glTF normal map (PNG; Blender sets up the Normal Map node), or with *Real geometry* as the
  displaced front itself (`extras` `relief: "normalMap"` or `"geometry"`). Height maps are kept in
  the project file (16-bit PNG), not the export

### Keys

`V` select · `Shift+A` add (Room, Door, Window, Model, Feature on a wall, Free plane) · `D` door · `W` window · `B` paint · `M` models ·
`P` plan/3D · `Delete` remove · `Enter` finish room · `Backspace` remove last corner ·
`Esc` cancel (a selected wall: back to its room) · wall view: `[` / `]` previous / next wall, `Esc` back to 3D · `?` all the keys

Camera: `1` / `3` / `7` front, right, top (`Ctrl`: the other side) · `5` perspective/orthographic ·
`F` / `Home` frame all · `.` frame selected · `/` focus · `C` walls up / cutaway / down

With something selected: `G` move · `R` rotate · `S` scale, then `X` / `Y` / `Z` and a number ·
`⌘D` duplicate a model or feature. While placing: `Q` / `E` rotate.

Playing: `W A S D` / arrows move · `Shift` run · `Space` jump · mouse (after *Capture mouse*, where the browser allows it; otherwise
drag) to look · click to push · `C` first/third person · `R` respawn · `Esc` stop and reset ·
`Enter` stop and keep · `V` start/stop recording.

Try it without a phone: load *Sample room*, then *Sample kitchen* (scanned separately,
at another angle), press *Auto room* for each, select the kitchen's door and connect it to the
living room's door. Place a few models, then press *Play ▶* and walk through the doorway. The
two samples are painted differently (cream and wood, sage and tile), so *Auto room* colours them
differently too.

## Getting a scan from your iPhone

Use a LiDAR scanning app that exports PLY or GLB, for example *3D Scanner App* (export → Point
Cloud → PLY, or the textured GLB) or *Scaniverse*. AirDrop the file to your Mac and drop it onto
the page.

## Credits

Bundled models are from [Poly Haven](https://polyhaven.com), released under
[CC0](https://creativecommons.org/publicdomain/zero/1.0/) (public domain); authors are listed in
`public/assets/polyhaven/catalog.json` and shown in the app. `npm run assets` downloads them
again from the Poly Haven API.

Physics: [Rapier](https://rapier.rs) by Dimforge (`@dimforge/rapier3d-compat`, Apache-2.0).

The UI follows [Material 3](https://m3.material.io). Its colour tokens are generated from one brand
colour with Google's [material-color-utilities](https://github.com/material-foundation/material-color-utilities)
(Apache-2.0, a dev dependency only: nothing from it ships in the app). The app uses system fonts and loads
nothing from the network.

## Development

Requires Node 20+ and Rust (with `wasm32-unknown-unknown` and `wasm-pack`).

```bash
npm install
npm run wasm      # build the Rust module into src/wasm/scan-core
npm run sample    # regenerate the synthetic scans in public/samples
npm run dev
```

`npm run test:wasm` runs the Rust unit tests; `npm run check` type-checks; `npm run build`
produces a static site in `dist/` (any static host works; WebGPU needs HTTPS or localhost). Pushes to
`main` build and deploy it to GitHub Pages (`.github/workflows/pages.yml`); set `BASE_PATH` when
hosting under a subpath.

`node scripts/make-theme.mjs` regenerates `src/theme.css` (Material 3 tokens) from the seed colour
at its top; `node scripts/make-logo.mjs` redraws `public/logo.svg` and `public/favicon.svg`.
