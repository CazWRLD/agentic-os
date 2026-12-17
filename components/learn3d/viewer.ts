/**
 * The 3D engine behind the Learning Station's model view: plain three.js, no React.
 * The React layer (model-station.tsx) owns the state and calls in; this class owns
 * the WebGL scene, the camera, picking, labels and the per-frame motion.
 *
 * Built for a mid-range GPU and a busy app: it renders only when something changed
 * (camera, motion, a setting), caps the pixel ratio, and stops when hidden.
 * three.js is loaded by the caller with import(), so none of this is in the app's
 * startup bundle.
 */

import { pose, tree, type Geometry, type Part, type Scene, type Section, type Tree, type Vec3 } from "@/lib/learn3d/scene";

// three ships without types here (see types-three.d.ts); keep the looseness in one alias.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export type Three = { THREE: Any; OrbitControls: Any; GLTFLoader: Any; RoomEnvironment: Any };

export async function loadThree(): Promise<Three> {
  const [THREE, oc, gl, env] = await Promise.all([
    import("three"),
    import("three/examples/jsm/controls/OrbitControls.js"),
    import("three/examples/jsm/loaders/GLTFLoader.js"),
    import("three/examples/jsm/environments/RoomEnvironment.js"),
  ]);
  return { THREE, OrbitControls: oc.OrbitControls, GLTFLoader: gl.GLTFLoader, RoomEnvironment: env.RoomEnvironment };
}

export type ViewerEvents = {
  onSelect?: (id: string | null) => void;
  onHover?: (id: string | null) => void;
  /** Cycle time changed (throttled). */
  onTime?: (t: number) => void;
  /** Parts found inside GLB files (expand: true), to add to the tree. */
  onExtraParts?: (parts: Part[]) => void;
  onError?: (msg: string) => void;
};

type Node = {
  part: Part;
  group: Any;
  meshes: Any[];
  edges: Any[];
  mats: Any[];
  base: { pos: Any; quat: Any };
  /** Exploded-view offset at full explode, parent space. */
  explode: Any;
  /** Not hidden or isolated away. */
  shown: boolean;
};

const GREEN = 0x39ff88;
const BG = 0x060a08;

export class ModelViewer {
  private T: Any;
  private three: Three;
  private el: HTMLElement;
  private labelsEl: HTMLElement;
  private ev: ViewerEvents;
  private renderer: Any;
  private scene3: Any;
  private camera: Any;
  private controls: Any;
  private root: Any;
  private grid: Any = null;
  private raycaster: Any;
  private plane: Any;
  private nodes = new Map<string, Node>();
  private tree: Tree | null = null;
  private model: Scene | null = null;
  private authHeader: Record<string, string>;
  private geoCache = new Map<string, Any>();

  // State
  private t = 0;
  private playing = false;
  private speed = 1;
  private range: { from: number; to: number; start: number; ms: number } | null = null;
  private explodeAmt = 0;
  private explodeTarget = 0;
  private xray = false;
  private section: Section | null = null;
  private hidden = new Set<string>();
  private isolated: Set<string> | null = null;
  private highlighted = new Set<string>();
  private selected: string | null = null;
  private hovered: string | null = null;
  private labelIds: string[] = [];
  private labelEls = new Map<string, HTMLElement>();
  private tween: { from: [Any, Any]; to: [Any, Any]; start: number; ms: number } | null = null;
  private dirty = true;
  private raf = 0;
  private last = 0;
  private lastTimeEvent = 0;
  private disposed = false;
  private ro: ResizeObserver;
  private down: { x: number; y: number } | null = null;

  constructor(three: Three, el: HTMLElement, labelsEl: HTMLElement, ev: ViewerEvents, authHeader: Record<string, string> = {}) {
    this.three = three;
    this.T = three.THREE;
    this.el = el;
    this.labelsEl = labelsEl;
    this.ev = ev;
    this.authHeader = authHeader;
    const T = this.T;

    this.renderer = new T.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.setClearColor(BG, 1);
    this.renderer.localClippingEnabled = true;
    this.renderer.toneMapping = T.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.domElement.style.display = "block";
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    this.renderer.domElement.style.outline = "none";
    el.appendChild(this.renderer.domElement);

    this.scene3 = new T.Scene();
    const pmrem = new T.PMREMGenerator(this.renderer);
    this.scene3.environment = pmrem.fromScene(new three.RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    this.scene3.environmentIntensity = 0.55;
    this.scene3.add(new T.HemisphereLight(0xd8f5e6, 0x0a1410, 0.9));
    const key = new T.DirectionalLight(0xffffff, 1.5);
    key.position.set(1, 2, 1.4);
    this.scene3.add(key);
    const rim = new T.DirectionalLight(0x7dffc0, 0.45);
    rim.position.set(-1.5, 0.6, -1.2);
    this.scene3.add(rim);

    this.camera = new T.PerspectiveCamera(40, 1, 0.05, 5000);
    this.camera.position.set(20, 15, 25);
    this.controls = new three.OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener("change", () => { this.dirty = true; });
    this.controls.addEventListener("start", () => { this.tween = null; });

    this.root = new T.Group();
    this.scene3.add(this.root);
    this.raycaster = new T.Raycaster();
    this.plane = new T.Plane(new T.Vector3(0, 0, -1), 0);

    const c = this.renderer.domElement as HTMLCanvasElement;
    c.addEventListener("pointerdown", this.onDown);
    c.addEventListener("pointerup", this.onUp);
    c.addEventListener("pointermove", this.onMove);
    c.addEventListener("pointerleave", this.onLeave);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(el);
    this.resize();
    document.addEventListener("visibilitychange", this.onVisibility);
    this.loop(performance.now());
  }

  // ---- Building ---------------------------------------------------------------

  private geometry(g: Geometry): Any | null {
    const key = JSON.stringify(g);
    const hit = this.geoCache.get(key);
    if (hit) return hit;
    const T = this.T;
    let geo: Any = null;
    switch (g.type) {
      case "box": geo = new T.BoxGeometry(...g.size); break;
      case "cylinder": geo = new T.CylinderGeometry(g.radiusTop ?? g.radius, g.radius, g.height, g.segments ?? 40); break;
      case "cone": geo = new T.ConeGeometry(g.radius, g.height, 40); break;
      case "sphere": geo = new T.SphereGeometry(g.radius, 32, 18); break;
      case "torus": geo = new T.TorusGeometry(g.radius, g.tube, 12, 64, ((g.arc ?? 360) * Math.PI) / 180); break;
      case "capsule": geo = new T.CapsuleGeometry(g.radius, g.length, 6, 16); break;
      case "tube": {
        const h = g.height / 2;
        const pts = [new T.Vector2(g.inner, -h), new T.Vector2(g.outer, -h), new T.Vector2(g.outer, h), new T.Vector2(g.inner, h), new T.Vector2(g.inner, -h)];
        geo = new T.LatheGeometry(pts, g.segments ?? 48);
        break;
      }
      case "gear": geo = this.gear(g); break;
      case "helix": {
        const h = g.pitch * g.turns;
        const curve = new T.Curve();
        curve.getPoint = (u: number, out = new T.Vector3()) => out.set(g.radius * Math.cos(u * g.turns * Math.PI * 2), -h / 2 + u * h, g.radius * Math.sin(u * g.turns * Math.PI * 2));
        geo = new T.TubeGeometry(curve, Math.min(900, Math.ceil(g.turns * 28)), g.wire, 6, false);
        break;
      }
      case "spiral": {
        const curve = new T.Curve();
        curve.getPoint = (u: number, out = new T.Vector3()) => {
          const r = g.inner + (g.outer - g.inner) * u, a = u * g.turns * Math.PI * 2;
          return out.set(r * Math.cos(a), r * Math.sin(a), 0);
        };
        geo = new T.TubeGeometry(curve, Math.min(1200, Math.ceil(g.turns * 40)), g.wire, 5, false);
        break;
      }
      case "glb": return null;
    }
    if (geo) this.geoCache.set(key, geo);
    return geo;
  }

  private gear(g: Extract<Geometry, { type: "gear" }>): Any {
    const T = this.T;
    const n = g.teeth, R = g.radius;
    const d = g.toothDepth ?? Math.min(R * 0.25, (2.2 * R) / n);
    const ro = R + d * 0.45, rr = Math.max(R * 0.2, R - d * 0.55);
    const p = (Math.PI * 2) / n;
    const s = new T.Shape();
    for (let i = 0; i < n; i++) {
      const a = i * p;
      const pts: [number, number][] = [[rr, a], [ro, a + 0.18 * p], [ro, a + 0.42 * p], [rr, a + 0.6 * p]];
      pts.forEach(([r, ang], j) => {
        const x = r * Math.cos(ang), y = r * Math.sin(ang);
        if (i === 0 && j === 0) s.moveTo(x, y); else s.lineTo(x, y);
      });
      // Root arc to the next tooth.
      s.absarc(0, 0, rr, a + 0.6 * p, a + p, false);
    }
    if (g.bore && g.bore > 0) {
      const hole = new T.Path();
      hole.absarc(0, 0, g.bore, 0, Math.PI * 2, true);
      s.holes.push(hole);
    }
    const geo = new T.ExtrudeGeometry(s, { depth: g.thickness, bevelEnabled: false, curveSegments: 3 });
    geo.translate(0, 0, -g.thickness / 2);
    return geo;
  }

  private material(p: Part): Any {
    const T = this.T;
    const m = new T.MeshStandardMaterial({
      color: new T.Color(p.color ?? "#8d9c95"),
      metalness: p.metal ?? 0.35,
      roughness: p.rough ?? 0.5,
      transparent: (p.opacity ?? 1) < 1,
      opacity: p.opacity ?? 1,
      depthWrite: (p.opacity ?? 1) >= 0.6,
      emissive: new T.Color(0x000000),
    });
    m.userData.base = { opacity: p.opacity ?? 1 };
    // Cut faces: inside surfaces show green-tinted where a section plane opens the part.
    m.onBeforeCompile = (sh: Any) => {
      sh.fragmentShader = sh.fragmentShader.replace("#include <dithering_fragment>", "#include <dithering_fragment>\n if (!gl_FrontFacing) { gl_FragColor.rgb = mix(gl_FragColor.rgb * 0.5, vec3(0.13, 0.85, 0.45), 0.45); }");
    };
    m.customProgramCacheKey = () => "aos-cut";
    return m;
  }

  /** Build the model. GLB parts arrive asynchronously; the promise waits for them. */
  async load(model: Scene): Promise<void> {
    const T = this.T;
    this.clear();
    this.model = model;
    this.tree = tree(model);
    this.t = 0;
    this.range = null;
    const edgeMat = new T.LineBasicMaterial({ color: GREEN, transparent: true, opacity: 0.16, depthWrite: false });
    const glbJobs: Promise<void>[] = [];

    const build = (id: string, parentObj: Any) => {
      const p = this.tree!.byId.get(id)!;
      const group = new T.Group();
      group.name = id;
      group.userData.partId = id;
      if (p.position) group.position.set(...p.position);
      if (p.rotation) group.rotation.set(...(p.rotation.map((d) => (d * Math.PI) / 180) as Vec3), "YXZ");
      if (p.scale) group.scale.set(...p.scale);
      parentObj.add(group);
      const node: Node = { part: p, group, meshes: [], edges: [], mats: [], base: { pos: group.position.clone(), quat: group.quaternion.clone() }, explode: new T.Vector3(), shown: true };
      this.nodes.set(id, node);
      if (p.geometry?.type === "glb") {
        glbJobs.push(this.loadGlb(node, p.geometry, edgeMat));
      } else if (p.geometry) {
        const geo = this.geometry(p.geometry);
        if (geo) {
          const mat = this.material(p);
          node.mats.push(mat);
          const edgeGeo = this.edgeGeo(geo);
          const c1 = p.repeat?.count ?? 1, c2 = p.repeat?.count2 ?? 1;
          for (let i = 0; i < c1; i++) for (let j = 0; j < c2; j++) {
            const mesh = new T.Mesh(geo, mat);
            mesh.userData.partId = id;
            const o = p.repeat ? [p.repeat.offset[0] * i + (p.repeat.offset2?.[0] ?? 0) * j, p.repeat.offset[1] * i + (p.repeat.offset2?.[1] ?? 0) * j, p.repeat.offset[2] * i + (p.repeat.offset2?.[2] ?? 0) * j] : [0, 0, 0];
            mesh.position.set(o[0], o[1], o[2]);
            group.add(mesh);
            node.meshes.push(mesh);
            if (edgeGeo) {
              const line = new T.LineSegments(edgeGeo, edgeMat.clone());
              line.position.copy(mesh.position);
              line.userData.edge = true;
              group.add(line);
              node.edges.push(line);
            }
          }
        }
      }
      for (const c of this.tree!.children.get(id) ?? []) build(c, group);
    };
    for (const r of this.tree.roots) build(r, this.root);
    await Promise.all(glbJobs);
    if (this.disposed) return;
    this.computeExplode();
    this.applyLook();
    this.applyPose();
    this.addGrid();
    // The model's own viewpoint sets the direction; the distance is fitted to the panel, however narrow.
    if (model.camera) this.setCamera(model.camera.position, model.camera.target, false);
    this.frame(null, false);
    this.dirty = true;
  }

  private edgeGeo(geo: Any): Any | null {
    const key = geo.uuid;
    const k = `edge:${key}`;
    const hit = this.geoCache.get(k);
    if (hit) return hit;
    const count = geo.attributes?.position?.count ?? 0;
    if (count > 60000) return null;
    const e = new this.T.EdgesGeometry(geo, 28);
    this.geoCache.set(k, e);
    return e;
  }

  private async loadGlb(node: Node, g: Extract<Geometry, { type: "glb" }>, edgeMat: Any): Promise<void> {
    const T = this.T;
    const url = /^https:/.test(g.src) || g.src.startsWith("/") ? g.src : `/api/learn/model/file/${encodeURIComponent(g.src)}`;
    try {
      const loader = new this.three.GLTFLoader();
      if (url.startsWith("/")) loader.setRequestHeader(this.authHeader);
      const gltf = await loader.loadAsync(url);
      if (this.disposed) return;
      let obj = gltf.scene;
      if (g.node) obj = gltf.scene.getObjectByName(g.node) ?? gltf.scene;
      node.group.add(obj);
      const extra: Part[] = [];
      const claim = (o: Any, owner: Node) => {
        o.traverse((m: Any) => {
          if (!m.isMesh) return;
          if (m.userData.partId && m.userData.partId !== node.part.id) return;
          m.userData.partId = owner.part.id;
          const mats = (Array.isArray(m.material) ? m.material : [m.material]).map((x: Any) => {
            const c = x.clone();
            c.userData.base = { opacity: c.opacity ?? 1 };
            if (!c.emissive) c.emissive = new T.Color(0);
            return c;
          });
          m.material = Array.isArray(m.material) ? mats : mats[0];
          owner.meshes.push(m);
          owner.mats.push(...mats);
          const eg = this.edgeGeo(m.geometry);
          if (eg) {
            const line = new T.LineSegments(eg, edgeMat.clone());
            line.userData.edge = true;
            m.add(line);
            owner.edges.push(line);
          }
        });
      };
      if (node.part.expand) {
        // Each named node becomes a sub-part (two levels deep), so a Blender-split file explodes and labels per part.
        const walk = (o: Any, parentId: string, depth: number) => {
          for (const ch of [...o.children]) {
            if (!ch.name || depth > 2) { continue; }
            const pid = `${node.part.id}/${ch.name}`.slice(0, 120);
            if (this.nodes.has(pid)) continue;
            const part: Part = { id: pid, name: ch.name.replace(/[_.]+/g, " ").trim(), parent: parentId, kind: depth === 0 ? "part" : "subpart" };
            extra.push(part);
            const sub: Node = { part, group: ch, meshes: [], edges: [], mats: [], base: { pos: ch.position.clone(), quat: ch.quaternion.clone() }, explode: new T.Vector3(), shown: true };
            ch.userData.partId = pid;
            this.nodes.set(pid, sub);
            walk(ch, pid, depth + 1);
          }
        };
        walk(obj, node.part.id, 0);
        // Deepest first, so each mesh belongs to its nearest named part.
        for (const p of [...extra].reverse()) claim(this.nodes.get(p.id)!.group, this.nodes.get(p.id)!);
      }
      claim(obj, node);
      if (extra.length && this.model && this.tree) {
        this.model = { ...this.model, parts: [...this.model.parts, ...extra] };
        this.tree = tree(this.model);
        this.ev.onExtraParts?.(extra);
      }
    } catch (e) {
      this.ev.onError?.(`Couldn't load ${g.src}: ${(e as Error).message}`);
    }
  }

  private addGrid() {
    const T = this.T;
    if (this.grid) { this.scene3.remove(this.grid); this.grid.geometry.dispose(); this.grid.material.dispose(); }
    const box = new T.Box3().setFromObject(this.root);
    if (box.isEmpty()) return;
    const size = box.getSize(new T.Vector3());
    const span = Math.max(size.x, size.z, size.y) * 2.2;
    this.grid = new T.GridHelper(span, 24, 0x1f6b44, 0x12301f);
    this.grid.position.set((box.min.x + box.max.x) / 2, box.min.y - size.y * 0.04, (box.min.z + box.max.z) / 2);
    this.grid.material.transparent = true;
    this.grid.material.opacity = 0.55;
    this.scene3.add(this.grid);
  }

  /** Exploded view: explicit offsets, or each part pushed away from its siblings' common centre. */
  private computeExplode() {
    const T = this.T;
    if (!this.tree) return;
    this.root.updateMatrixWorld(true);
    const centreOf = (id: string): Any | null => {
      const n = this.nodes.get(id);
      if (!n) return null;
      const b = new T.Box3().setFromObject(n.group);
      return b.isEmpty() ? null : b.getCenter(new T.Vector3());
    };
    const sizeOf = (id: string): number => {
      const n = this.nodes.get(id);
      if (!n) return 0;
      const b = new T.Box3().setFromObject(n.group);
      return b.isEmpty() ? 0 : b.getSize(new T.Vector3()).length();
    };
    const visit = (ids: string[], parentObj: Any) => {
      const centres = ids.map((id) => centreOf(id));
      const valid = centres.filter(Boolean) as Any[];
      const mid = valid.length ? valid.reduce((a, c) => a.add(c), new T.Vector3()).multiplyScalar(1 / valid.length) : new T.Vector3();
      const span = Math.max(...ids.map(sizeOf), 1e-3);
      ids.forEach((id, i) => {
        const n = this.nodes.get(id)!;
        if (n.part.explode) {
          n.explode.set(...n.part.explode);
        } else if (ids.length > 1 && centres[i]) {
          // World direction away from the group's centre, turned into the parent's space.
          const dir = centres[i].clone().sub(mid);
          const len = dir.length();
          if (len > span * 0.02) {
            const world = dir.multiplyScalar(0.9);
            const inv = parentObj.matrixWorld.clone().invert();
            const o = new T.Vector3().setFromMatrixPosition(parentObj.matrixWorld);
            const p1 = o.clone().add(world).applyMatrix4(inv);
            const p0 = o.clone().applyMatrix4(inv);
            n.explode.copy(p1.sub(p0));
          }
        }
        const kids = this.tree!.children.get(id) ?? [];
        if (kids.length) visit(kids, n.group);
      });
    };
    visit(this.tree.roots, this.root);
  }

  // ---- Per-frame -----------------------------------------------------------------

  private applyPose() {
    const T = this.T;
    const q = new T.Quaternion();
    for (const n of this.nodes.values()) {
      if (!n.part.anim && n.explode.lengthSq() === 0) continue;
      const ps = pose(n.part.anim, this.t);
      n.group.position.copy(n.base.pos).addScaledVector(n.explode, this.explodeAmt);
      n.group.position.x += ps.offset[0];
      n.group.position.y += ps.offset[1];
      n.group.position.z += ps.offset[2];
      n.group.quaternion.copy(n.base.quat);
      for (const r of ps.rot) n.group.quaternion.multiply(q.setFromAxisAngle(new T.Vector3(...r.axis), r.angle));
      if (ps.glow > 0 || n.mats.some((m) => m.userData.glow)) {
        for (const m of n.mats) {
          m.userData.glow = ps.glow;
          m.userData.glowColor = ps.glowColor;
          m.userData.fade = ps.fade;
        }
        this.lookOf(n);
      }
    }
  }

  private visibleIds(): Set<string> | null {
    if (!this.isolated || !this.tree) return null;
    const out = new Set<string>();
    for (const id of this.isolated) {
      // The part, everything under it, and the chain above it (so it keeps its place).
      let cur: string | undefined = id;
      while (cur) { out.add(cur); cur = this.tree.byId.get(cur)?.parent; }
      const walk = (x: string) => { out.add(x); for (const c of this.tree!.children.get(x) ?? []) walk(c); };
      walk(id);
    }
    return out;
  }

  private ancestorsIn(id: string, set: Set<string>): boolean {
    let cur: string | undefined = id;
    while (cur) { if (set.has(cur)) return true; cur = this.tree?.byId.get(cur)?.parent; }
    return false;
  }

  /** Colours, transparency, visibility and clipping for every part. */
  private applyLook() {
    const vis = this.visibleIds();
    for (const n of this.nodes.values()) {
      const id = n.part.id;
      n.shown = !this.ancestorsIn(id, this.hidden) && (!vis || (vis.has(id) && this.isolatedOwn(id, vis)));
      this.lookOf(n);
    }
    this.dirty = true;
  }

  /** In isolate mode a part's own meshes show only if it is inside an isolated subtree (ancestors are just carriers). */
  private isolatedOwn(id: string, vis: Set<string>): boolean {
    if (!this.isolated) return vis.has(id);
    return this.ancestorsIn(id, this.isolated);
  }

  private lookOf(n: Node) {
    const T = this.T;
    const id = n.part.id;
    const sel = this.selected !== null && this.ancestorsIn(id, new Set([this.selected]));
    const lit = this.highlighted.size > 0 && this.ancestorsIn(id, this.highlighted);
    const hov = this.hovered !== null && this.ancestorsIn(id, new Set([this.hovered]));
    const dimOthers = this.highlighted.size > 0 && !lit && !sel;
    const planes = this.section ? [this.plane] : [];
    for (const m of n.mats) {
      const base = m.userData.base?.opacity ?? 1;
      const glow = m.userData.glow ?? 0;
      const fade = !!m.userData.fade;
      let opacity = base;
      if (fade) opacity = Math.max(0, glow * 0.85);
      if (this.xray && !sel && !lit) opacity = Math.min(opacity, 0.14);
      else if (dimOthers && !this.xray) opacity = Math.min(opacity, 0.55);
      const transparent = opacity < 0.999;
      if (m.transparent !== transparent) { m.transparent = transparent; m.needsUpdate = true; }
      m.opacity = opacity;
      m.depthWrite = opacity >= 0.6;
      const side = this.section ? T.DoubleSide : T.FrontSide;
      if (m.side !== side) { m.side = side; m.needsUpdate = true; }
      if ((m.clippingPlanes?.length ?? 0) !== planes.length) { m.clippingPlanes = planes; m.needsUpdate = true; }
      if (m.emissive) {
        if (glow > 0.01) m.emissive.set(m.userData.glowColor ?? GREEN).multiplyScalar(0.25 + glow * 1.1);
        else if (sel) m.emissive.setHex(GREEN).multiplyScalar(0.42);
        else if (lit) m.emissive.setHex(GREEN).multiplyScalar(0.22);
        else if (hov) m.emissive.setHex(GREEN).multiplyScalar(0.12);
        else m.emissive.setHex(0x000000);
      }
    }
    const fades = !!n.part.anim?.some((a) => a.type === "glow" && a.fade);
    const lit0 = (n.mats[0]?.userData.glow ?? 0) > 0.01;
    for (const mesh of n.meshes) mesh.visible = n.shown && (!fades || lit0);
    for (const e of n.edges) {
      e.visible = n.shown && !fades;
      const mat = e.material;
      mat.opacity = sel ? 0.9 : lit ? 0.55 : this.xray ? 0.32 : hov ? 0.35 : dimOthers ? 0.06 : 0.16;
      if ((mat.clippingPlanes?.length ?? 0) !== planes.length) { mat.clippingPlanes = planes; mat.needsUpdate = true; }
    }
  }

  private loop = (now: number) => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, (now - (this.last || now)) / 1000);
    this.last = now;
    let moved = false;
    if (this.range) {
      const k = Math.min(1, (now - this.range.start) / this.range.ms);
      this.t = this.range.from + (this.range.to - this.range.from) * k;
      moved = true;
      if (k >= 1) this.range = null;
    } else if (this.playing && this.model) {
      this.t = (this.t + (dt * this.speed) / (this.model.cycle?.seconds ?? 4)) % 1;
      moved = true;
    }
    if (Math.abs(this.explodeTarget - this.explodeAmt) > 1e-4) {
      this.explodeAmt += (this.explodeTarget - this.explodeAmt) * Math.min(1, dt * 7);
      if (Math.abs(this.explodeTarget - this.explodeAmt) < 1e-3) this.explodeAmt = this.explodeTarget;
      moved = true;
    }
    if (moved) {
      this.applyPose();
      this.dirty = true;
      if (now - this.lastTimeEvent > 90) { this.lastTimeEvent = now; this.ev.onTime?.(this.t); }
    }
    if (this.tween) {
      const k = Math.min(1, (now - this.tween.start) / this.tween.ms);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      this.camera.position.lerpVectors(this.tween.from[0], this.tween.to[0], e);
      this.controls.target.lerpVectors(this.tween.from[1], this.tween.to[1], e);
      if (k >= 1) this.tween = null;
      this.dirty = true;
    }
    if (this.controls.update()) this.dirty = true;
    if (!this.dirty) return;
    this.dirty = false;
    this.renderer.render(this.scene3, this.camera);
    this.placeLabels();
  };

  private onVisibility = () => { if (!document.hidden) { this.last = 0; this.dirty = true; } };

  // ---- Picking ---------------------------------------------------------------------

  private pick(clientX: number, clientY: number): string | null {
    const T = this.T;
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new T.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const meshes: Any[] = [];
    for (const n of this.nodes.values()) for (const m of n.meshes) if (m.visible && isShown(m)) meshes.push(m);
    const hits = this.raycaster.intersectObjects(meshes, false);
    for (const h of hits) {
      if (this.section && this.plane.distanceToPoint(h.point) < 0) continue;
      const mat = Array.isArray(h.object.material) ? h.object.material[0] : h.object.material;
      if (mat && mat.opacity < 0.05) continue;
      // In x-ray, faded parts don't block the ones you can see.
      if (this.xray && mat && mat.opacity < 0.2 && hits.some((o: Any) => o !== h && ((Array.isArray(o.object.material) ? o.object.material[0] : o.object.material)?.opacity ?? 1) >= 0.2)) continue;
      return h.object.userData.partId ?? null;
    }
    return null;
  }

  private onDown = (e: PointerEvent) => { this.down = { x: e.clientX, y: e.clientY }; };
  private onUp = (e: PointerEvent) => {
    const d = this.down;
    this.down = null;
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5 || e.button !== 0) return;
    const id = this.pick(e.clientX, e.clientY);
    this.ev.onSelect?.(id);
  };
  private hoverAt = 0;
  private onMove = (e: PointerEvent) => {
    if (this.down || e.buttons) return;
    const now = performance.now();
    if (now - this.hoverAt < 50) return;
    this.hoverAt = now;
    const id = this.pick(e.clientX, e.clientY);
    if (id !== this.hovered) {
      this.hovered = id;
      this.renderer.domElement.style.cursor = id ? "pointer" : "grab";
      this.applyLook();
      this.ev.onHover?.(id);
    }
  };
  private onLeave = () => { if (this.hovered) { this.hovered = null; this.applyLook(); this.ev.onHover?.(null); } };

  // ---- Labels ----------------------------------------------------------------------

  setLabels(ids: string[]) {
    this.labelIds = ids.filter((id) => this.nodes.has(id)).slice(0, 12);
    for (const [id, el] of this.labelEls) if (!this.labelIds.includes(id)) { el.remove(); this.labelEls.delete(id); }
    for (const id of this.labelIds) {
      if (this.labelEls.has(id)) continue;
      const el = document.createElement("div");
      el.className = "aos3d-label";
      el.textContent = this.nodes.get(id)!.part.name;
      el.dataset.part = id;
      this.labelsEl.appendChild(el);
      this.labelEls.set(id, el);
    }
    this.dirty = true;
  }

  private placeLabels() {
    if (!this.labelIds.length) return;
    const T = this.T;
    const w = this.el.clientWidth, h = this.el.clientHeight;
    for (const id of this.labelIds) {
      const el = this.labelEls.get(id);
      const n = this.nodes.get(id);
      if (!el || !n) continue;
      const box = this.boxOf([id]);
      if (!box) { el.style.display = "none"; continue; }
      const c = box.getCenter(new T.Vector3());
      c.y = box.max.y;
      const p = c.project(this.camera);
      if (p.z > 1 || p.x < -1.1 || p.x > 1.1 || p.y < -1.1 || p.y > 1.1) { el.style.display = "none"; continue; }
      el.style.display = "block";
      el.style.transform = `translate(${((p.x + 1) / 2) * w}px, ${((1 - p.y) / 2) * h}px) translate(-50%, -130%)`;
    }
  }

  // ---- Camera ----------------------------------------------------------------------

  private boxOf(ids: string[] | null): Any | null {
    const T = this.T;
    const box = new T.Box3();
    this.root.updateMatrixWorld(true);
    const add = (n: Node) => { for (const m of n.meshes) if (m.visible && isShown(m)) box.expandByObject(m); };
    if (!ids || !ids.length) { for (const n of this.nodes.values()) add(n); }
    else for (const id of ids) {
      const set = new Set([id]);
      for (const n of this.nodes.values()) if (this.ancestorsIn(n.part.id, set)) add(n);
    }
    if (box.isEmpty() && ids?.length) {
      // Nothing visible (hidden or fading): fall back to the parts' own extents.
      for (const id of ids) { const n = this.nodes.get(id); if (n) box.expandByObject(n.group); }
    }
    return box.isEmpty() ? null : box;
  }

  /** Frame parts (or everything), keeping the current viewing direction. */
  frame(ids: string[] | null, animate = true) {
    const T = this.T;
    const box = this.boxOf(ids);
    if (!box) return;
    const sphere = box.getBoundingSphere(new T.Sphere());
    const fov = (this.camera.fov * Math.PI) / 180;
    const aspect = Math.max(0.3, this.camera.aspect);
    const fit = Math.max(sphere.radius / Math.sin(fov / 2), sphere.radius / Math.sin(Math.atan(Math.tan(fov / 2) * aspect))) * 1.12;
    const dir = this.camera.position.clone().sub(this.controls.target);
    if (dir.lengthSq() < 1e-6) dir.set(1, 0.8, 1.2);
    dir.normalize();
    this.moveTo(sphere.center.clone().addScaledVector(dir, fit), sphere.center.clone(), animate);
  }

  /** Back to the model's starting view, fitted to the panel. */
  home() {
    const c = this.model?.camera;
    if (c) this.setCamera(c.position, c.target, false);
    this.frame(null, true);
  }

  setCamera(position: Vec3, target: Vec3, animate = true) {
    const T = this.T;
    this.moveTo(new T.Vector3(...position), new T.Vector3(...target), animate);
  }

  private moveTo(pos: Any, target: Any, animate: boolean) {
    if (!animate) {
      this.tween = null;
      this.camera.position.copy(pos);
      this.controls.target.copy(target);
      this.controls.update();
    } else {
      this.tween = { from: [this.camera.position.clone(), this.controls.target.clone()], to: [pos, target], start: performance.now(), ms: 850 };
    }
    const r = pos.distanceTo(target);
    this.camera.near = Math.max(0.01, r / 500);
    this.camera.far = r * 60 + 100;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  /** Keyboard camera: orbit by degrees, zoom by a factor, pan by a fraction of the view. */
  orbit(dAz: number, dEl: number) {
    const T = this.T;
    const off = this.camera.position.clone().sub(this.controls.target);
    const s = new T.Spherical().setFromVector3(off);
    s.theta += (dAz * Math.PI) / 180;
    s.phi = Math.min(Math.PI - 0.05, Math.max(0.05, s.phi - (dEl * Math.PI) / 180));
    off.setFromSpherical(s);
    this.camera.position.copy(this.controls.target).add(off);
    this.controls.update();
    this.dirty = true;
  }
  zoom(f: number) {
    const off = this.camera.position.clone().sub(this.controls.target).multiplyScalar(f);
    this.camera.position.copy(this.controls.target).add(off);
    this.controls.update();
    this.dirty = true;
  }
  pan(dx: number, dy: number) {
    const T = this.T;
    const dist = this.camera.position.distanceTo(this.controls.target);
    const right = new T.Vector3().setFromMatrixColumn(this.camera.matrix, 0);
    const up = new T.Vector3().setFromMatrixColumn(this.camera.matrix, 1);
    const move = right.multiplyScalar(dx * dist).add(up.multiplyScalar(dy * dist));
    this.camera.position.add(move);
    this.controls.target.add(move);
    this.controls.update();
    this.dirty = true;
  }

  // ---- Settings from the UI -----------------------------------------------------------

  setExplode(a: number, instant = false) { this.explodeTarget = Math.max(0, Math.min(1, a)); if (instant) { this.explodeAmt = this.explodeTarget; this.applyPose(); } this.dirty = true; }
  setXray(on: boolean) { this.xray = on; this.applyLook(); }
  setSection(s: Section | null) {
    this.section = s;
    if (s) {
      const T = this.T;
      const n = s.axis === "x" ? new T.Vector3(-1, 0, 0) : s.axis === "y" ? new T.Vector3(0, -1, 0) : new T.Vector3(0, 0, -1);
      if (s.flip) n.negate();
      this.plane.set(n, s.flip ? -s.offset : s.offset);
    }
    this.applyLook();
  }
  setHidden(ids: Iterable<string>) { this.hidden = new Set(ids); this.applyLook(); }
  setIsolate(ids: string[] | null) { this.isolated = ids && ids.length ? new Set(ids) : null; this.applyLook(); }
  setHighlight(ids: string[]) { this.highlighted = new Set(ids); this.applyLook(); }
  setSelected(id: string | null) { this.selected = id; this.applyLook(); }
  setPlaying(on: boolean) { this.playing = on; if (on) this.range = null; this.dirty = true; }
  setSpeed(s: number) { this.speed = s; }
  setTime(t: number) { this.range = null; this.t = ((t % 1) + 1) % 1; this.applyPose(); this.dirty = true; this.ev.onTime?.(this.t); }
  /** Play the cycle from one time to another over `seconds`, then hold. */
  playRange(from: number, to: number, seconds: number) {
    this.playing = false;
    this.range = { from, to, start: performance.now(), ms: Math.max(200, seconds * 1000) };
  }
  time() { return this.t; }
  /** Section plane offsets that make sense for this model, per axis. */
  extent(): { min: Vec3; max: Vec3 } | null {
    const box = this.boxOf(null);
    return box ? { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] } : null;
  }
  /** A PNG of the current view (for "Celeste, look at this"). */
  snapshot(): string {
    this.renderer.render(this.scene3, this.camera);
    return this.renderer.domElement.toDataURL("image/png");
  }

  private resize() {
    const w = Math.max(1, this.el.clientWidth), h = Math.max(1, this.el.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  private clear() {
    for (const el of this.labelEls.values()) el.remove();
    this.labelEls.clear();
    this.labelIds = [];
    this.root.traverse((o: Any) => {
      if (o.isMesh || o.isLineSegments) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) m?.dispose?.();
      }
    });
    this.root.clear();
    for (const g of this.geoCache.values()) g.dispose?.();
    this.geoCache.clear();
    this.nodes.clear();
    this.hidden.clear();
    this.isolated = null;
    this.highlighted.clear();
    this.selected = null;
    this.hovered = null;
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    document.removeEventListener("visibilitychange", this.onVisibility);
    const c = this.renderer.domElement as HTMLCanvasElement;
    c.removeEventListener("pointerdown", this.onDown);
    c.removeEventListener("pointerup", this.onUp);
    c.removeEventListener("pointermove", this.onMove);
    c.removeEventListener("pointerleave", this.onLeave);
    this.clear();
    if (this.grid) { this.grid.geometry.dispose(); this.grid.material.dispose(); }
    this.scene3.environment?.dispose?.();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss?.();
    c.remove();
  }
}

/** Visible all the way up (a hidden parent hides its children). */
function isShown(o: Any): boolean {
  let cur = o;
  while (cur) { if (!cur.visible) return false; cur = cur.parent; }
  return true;
}
