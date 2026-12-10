# Changelog

## Unreleased

- **New layout, after Blender:** a top bar with menus, the five steps (*Scan › Room › Details ›
  Furnish › Export*), undo/redo, the view switch, *Play* and *Export*; an outliner of scans,
  rooms, doors, windows, models, features and materials on the left; properties on the right,
  with expert settings folded under *Advanced*; a status bar. Panels that floated over the view
  now sit in the properties column.
- **Camera:** an axis gizmo and Blender's numpad keys (`1` / `3` / `7`, `Ctrl` for the other side,
  `5`, `.`, `F` / `Home`), orthographic axis views that fall back to perspective when you orbit
  away, frame selected, and smooth moves between views. The view's name shows in its corner.
- **Focus mode** (`/`): keeps the selection solid and x-rays everything else, the scan included.
- A *Statistics* overlay, a keyboard-shortcuts dialog (`?`) and an About box.
- **Sky:** a panorama (or a plain painted sky) around the scene. Walls, floors and ceilings with
  the *Sky* material show it like a window onto the far distance, and play shows it outside the
  windows. Exported as unlit surfaces with the sky baked from the middle of each room.
- **Sky room (3D sky):** a room built at small scale as the view outside, drawn behind
  everything in play from a camera at your position ÷ its scale, so it moves a little as you
  walk. Its own sky surfaces show the panorama (one level only).
- **Walls one at a time:** with a room selected, a click selects one of its walls (in 3D, the
  plan or the outliner, which lists the selected room's walls). The wall under the pointer lights
  up with its name first, and the outliner and the view light each other up. A wall has its own
  name, colour and material; walls are named for the side of the room they face
  (`Room 1 · Wall 3 · north · 4.20 m`) until you name them. Adding or removing a corner keeps
  them on the right walls (fixes per-wall materials moving to the next wall).
- **Dollhouse walls** (`C`): *Cutaway* drops the walls between you and each room to a stub as
  you orbit, and hides the ceilings; *Walls down* drops them all. The stub's height is
  adjustable and its top is filled dark. Photos, scan textures, materials, glass, features and
  the scan's points on a cut wall go with it, and clicks go through what's cut away.
- Walls above the section cut no longer cast shadows.
- **Dollhouse camera in play:** `C` now goes first person → third person → *Dollhouse*, high up
  and back with the walls in front cut away. The wheel zooms it.
- Play fills the window (the panels hide), and *Full screen* / `F` fills the screen.
- Fixed: a recording started in play kept running after play stopped, with no key to stop it
  (`V` is the Select tool outside play). Stopping play now stops and saves it, and the *REC*
  badge is a stop button.
- **Paint tool** (`B`): point at a wall, floor or ceiling to see the paint on it, click to paint;
  `Shift` for every wall, `Alt` to pick up a surface's paint. Swatches: the project's colours,
  more colours, any colour, the sky, the tiling materials, and the room's own.
- Export: walls with their own colour get their own material; rooms list their walls
  (`extras.walls`: name, facing, colour).
- Fixed: scan points vanished in orthographic views (the 3D view's axis views and the plan
  view's *Trace over: points*).
- Stopping play with `Esc` goes back to the view you had before, orthographic included; `Enter`
  still carries on from where you stopped.

## 0.1.0 (alpha), 2026-12-08

First public release. Everything runs in the browser; scans, photos and projects stay on your
machine.

- **Scans:** open iPhone LiDAR exports (`.ply` point clouds or meshes, `.glb` textured meshes).
  Floor, ceiling and wall angle are found in Rust/WebAssembly; the scan is squared to its walls.
  Several scans can be linked into one project.
- **Rooms:** trace rooms in a plan view over a wall-density map, or let *Auto room* find the
  rectangle and its doors and windows. Walls have real thickness, mitred corners and openings;
  rooms from separate scans join door to door.
- **Wall view and photos:** look straight at a wall to place openings, and pin a photo's corners
  to straighten it onto the wall as a texture.
- **Materials:** seamless tiling materials cut from a photo or from the scan, for floors, walls
  and ceilings.
- **Features:** fireplaces, pictures, mirrors, tabletops and TVs as planes or boxes with their own
  picture, and relief (a normal map or real geometry) captured from the scan's shape.
- **Models:** a CC0 furniture library from Poly Haven, plus your own `.glb` files, with
  Blender-style move, rotate and scale handles.
- **Play:** walk through the rooms in first or third person with Rapier physics; record a video of the 3D
  view.
- **Export:** GLB, glTF or OBJ for Blender, Godot, Unity and the web; GLB exports pass the
  Khronos glTF validator.
- **Projects:** autosaved in the browser with undo/redo; save and open `.scan2scene` files.
  Opened elsewhere, a project asks for its scan file and re-attaches it by content. A *Stored
  here* line shows what the browser keeps and frees what nothing uses.
- **Look:** a Material 3 interface and the SceneScheme logo. System fonts only; the app loads
  nothing from the network.

Known limits: desktop browsers only (WebGPU, with a WebGL2 fallback); the iPhone side is a
third-party scanning app that exports `.ply` or `.glb`.
