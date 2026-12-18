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
import { resolveFinish, type Grain } from "@/lib/learn3d/finish";
import { buildShape, type ShapeKit } from "./shapes";

// three ships without types here (see types-three.d.ts); keep the looseness in one alias.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export type Three = {
  THREE: Any; OrbitControls: Any; GLTFLoader: Any; RoomEnvironment: Any;
  RoundedBoxGeometry: Any; geoUtils: { mergeGeometries: Any; toCreasedNormals: Any };
  post: { EffectComposer: Any; RenderPass: Any; UnrealBloomPass: Any; OutputPass: Any; ShaderPass: Any; GTAOPass: Any };
};

export async function loadThree(): Promise<Three> {
  const [THREE, oc, gl, env, ec, rp, bp, op, sp, rb, gu, ao] = await Promise.all([
    import("three"),
    import("three/examples/jsm/controls/OrbitControls.js"),
    import("three/examples/jsm/loaders/GLTFLoader.js"),
    import("three/examples/jsm/environments/RoomEnvironment.js"),
    import("three/examples/jsm/postprocessing/EffectComposer.js"),
    import("three/examples/jsm/postprocessing/RenderPass.js"),
    import("three/examples/jsm/postprocessing/UnrealBloomPass.js"),
    import("three/examples/jsm/postprocessing/OutputPass.js"),
    import("three/examples/jsm/postprocessing/ShaderPass.js"),
    import("three/examples/jsm/geometries/RoundedBoxGeometry.js"),
    import("three/examples/jsm/utils/BufferGeometryUtils.js"),
    import("three/examples/jsm/postprocessing/GTAOPass.js"),
  ]);
  return {
    THREE, OrbitControls: oc.OrbitControls, GLTFLoader: gl.GLTFLoader, RoomEnvironment: env.RoomEnvironment,
    RoundedBoxGeometry: rb.RoundedBoxGeometry, geoUtils: { mergeGeometries: gu.mergeGeometries, toCreasedNormals: gu.toCreasedNormals },
    post: { EffectComposer: ec.EffectComposer, RenderPass: rp.RenderPass, UnrealBloomPass: bp.UnrealBloomPass, OutputPass: op.OutputPass, ShaderPass: sp.ShaderPass, GTAOPass: ao.GTAOPass },
  };
}

/** Studio: real finishes, soft shadows, studio lights, glow bloom. Schematic: the flat diagram look. */
export type Look = "studio" | "schematic";

export type ViewerEvents = {
  onSelect?: (id: string | null) => void;
  onHover?: (id: string | null) => void;
  /** Cycle time changed (throttled). */
  onTime?: (t: number) => void;
  /** Parts found inside GLB files (expand: true), to add to the tree. */
  onExtraParts?: (parts: Part[]) => void;
  onError?: (msg: string) => void;
  /** Photo mode progress: samples so far, the target, and whether the light-path shader is still compiling. null when it ends. */
  onPhoto?: (s: PhotoState | null) => void;
};

/** Render quality. Auto steps down on a slow graphics card; High and Ultra never do. */
export type Quality = "auto" | "high" | "ultra";

export type PhotoState = { samples: number; max: number; compiling: boolean };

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
/** Samples per pixel before a photo counts as finished (it looks clean well before this). */
const PHOTO_SAMPLES = 400;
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

  // Look
  private look: Look = "studio";
  private lights: { hemi: Any; key: Any; fill: Any; rim: Any };
  private ground: Any = null;
  private backdrop: Any = null;
  private textures = new Map<string, Any>();
  private envs: { schematic: Any; studio: Any };
  private composer: Any = null;
  private glowComposer: Any = null;
  private bloom: Any = null;
  private black: Any = null;
  private bloomOn = true;
  private ao: Any = null;
  private aoOn = true;
  /** Rough model radius, for effects that work in world units (ambient occlusion, focus blur). */
  private modelR = 10;
  /** Slow turntable drift during a walkthrough, paused while the user is steering. */
  private drift = false;
  private lastUser = 0;
  // Photo mode (path tracing): built on first use and kept, because its shader takes a while to compile.
  private photo: { cam: Any; floor: Any; saved: { env: Any; envInt: number; bg: Any; exposure: number }; stale: number; camDirty: boolean; lastReport: number; max: number } | null = null;
  private photoKit: { lib: Any; pt: Any; envRT: Any; bg: Any } | null = null;
  /** Frame times while something moves, to step quality down on a slow GPU. */
  private perf = { frames: 0, ms: 0, since: 0, demoted: 0 };
  private quality: Quality = "high";

  constructor(three: Three, el: HTMLElement, labelsEl: HTMLElement, ev: ViewerEvents, authHeader: Record<string, string> = {}) {
    this.three = three;
    this.T = three.THREE;
    this.el = el;
    this.labelsEl = labelsEl;
    this.ev = ev;
    this.authHeader = authHeader;
    const T = this.T;

    this.renderer = new T.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(this.pixelRatio());
    this.renderer.setClearColor(BG, 1);
    this.renderer.localClippingEnabled = true;
    this.renderer.toneMapping = T.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.domElement.style.display = "block";
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    this.renderer.domElement.style.outline = "none";
    el.appendChild(this.renderer.domElement);

    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = T.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = true;

    this.scene3 = new T.Scene();
    const pmrem = new T.PMREMGenerator(this.renderer);
    this.envs = {
      schematic: pmrem.fromScene(new three.RoomEnvironment(), 0.04).texture,
      studio: pmrem.fromScene(this.softboxRoom(), 0.02).texture,
    };
    this.scene3.environment = this.envs.studio;
    pmrem.dispose();
    this.scene3.environmentIntensity = 0.55;
    // Three-point studio rig: warm key (casts the shadows), cool fill, the station's green as the rim.
    const hemi = new T.HemisphereLight(0xd8f5e6, 0x0a1410, 0.9);
    const key = new T.DirectionalLight(0xffffff, 1.5);
    key.position.set(1, 2, 1.4);
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0004;
    const fill = new T.DirectionalLight(0xa9c8ff, 0);
    fill.position.set(-1.6, 0.9, 1.1);
    const rim = new T.DirectionalLight(0x7dffc0, 0.45);
    rim.position.set(-1.5, 0.6, -1.2);
    this.scene3.add(hemi, key, key.target, fill, rim);
    this.lights = { hemi, key, fill, rim };

    this.camera = new T.PerspectiveCamera(40, 1, 0.05, 5000);
    this.camera.position.set(20, 15, 25);
    this.controls = new three.OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener("change", () => { this.dirty = true; if (this.photo) this.photo.camDirty = true; });
    this.controls.addEventListener("start", () => { this.tween = null; this.lastUser = performance.now(); });
    this.controls.addEventListener("end", () => { this.lastUser = performance.now(); });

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
    const kit: ShapeKit = { T: this.T, RoundedBoxGeometry: this.three.RoundedBoxGeometry, ...this.three.geoUtils };
    let built = null;
    try { built = buildShape(kit, g); } catch (e) { this.ev.onError?.(`Couldn't build a ${g.type}: ${(e as Error).message}`); }
    if (!built) return null;
    // The plain version of the shape gives the outline: one line per real edge, not one per facet of a rounded corner.
    if (built.edge) built.geo.userData.edgeSrc = built.edge;
    this.geoCache.set(key, built.geo);
    return built.geo;
  }

  private material(p: Part): Any {
    const m = this.look === "studio" ? this.studioMaterial(p) : this.schematicMaterial(p);
    m.userData.base = { opacity: m.userData.gem ? m.opacity : p.opacity ?? 1 };
    m.clipShadows = true;
    // Cut faces: inside surfaces show green-tinted where a section plane opens the part.
    m.onBeforeCompile = (sh: Any) => {
      sh.fragmentShader = sh.fragmentShader.replace("#include <dithering_fragment>", "#include <dithering_fragment>\n if (!gl_FrontFacing) { gl_FragColor.rgb = mix(gl_FragColor.rgb * 0.5, vec3(0.13, 0.85, 0.45), 0.45); }");
    };
    m.customProgramCacheKey = () => "aos-cut";
    return m;
  }

  /** A real surface: the measured colour of the metal, its roughness, grain and any lacquer. */
  private studioMaterial(p: Part): Any {
    const T = this.T;
    const r = this.tree ? resolveFinish(p, this.tree.byId) : null;
    const f = r?.finish;
    const opacity = p.opacity ?? 1;
    const m = new T.MeshPhysicalMaterial({
      color: new T.Color(r?.color ?? p.color ?? "#8d9c95"),
      metalness: f ? f.metal : Math.min(p.metal ?? 0.2, 0.6),
      roughness: f ? f.rough : Math.max(p.rough ?? 0.45, 0.3),
      clearcoat: f ? f.clearcoat ?? 0 : 0.15,
      clearcoatRoughness: f?.clearcoatRough ?? 0.15,
      transparent: opacity < 1,
      opacity,
      depthWrite: opacity >= 0.6,
      emissive: new T.Color(0x000000),
    });
    if (f?.transmission) {
      // Real refraction costs an extra scene pass; a tinted, glossy see-through solid reads the same at this size.
      m.transparent = true;
      m.opacity = Math.min(opacity, 1 - f.transmission * 0.45);
      m.userData.gem = true;
      m.ior = f.ior ?? 1.5;
      m.specularIntensity = 1;
      m.sheen = 0;
    }
    if (f?.anisotropy) m.anisotropy = f.anisotropy;
    const grain = f?.grain ?? "none";
    if (grain !== "none") {
      const tex = this.grainTexture(grain);
      if (grain === "pcb") { m.map = tex; m.color.set(0xffffff); }
      else m.roughnessMap = tex;
      m.bumpMap = tex;
      m.bumpScale = (f?.bump ?? 0.5) * 0.6;
    }
    m.userData.finish = r?.kind ?? null;
    return m;
  }

  private schematicMaterial(p: Part): Any {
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
    return m;
  }

  /**
   * Procedural surface grain, drawn once on a canvas and shared: brushed and turned
   * metal streaks, cast-metal pitting, watchmakers' perlage circles, PCB traces.
   * Used as the roughness and bump map, so highlights break up the way real metal does.
   */
  private grainTexture(kind: Grain): Any {
    const hit = this.textures.get(kind);
    if (hit) return hit;
    const T = this.T;
    const N = kind === "pcb" ? 512 : 256;
    const c = document.createElement("canvas");
    c.width = c.height = N;
    const g = c.getContext("2d")!;
    let seed = 1337;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    if (kind === "brushed" || kind === "turned") {
      g.fillStyle = "#c8c8c8"; g.fillRect(0, 0, N, N);
      for (let i = 0; i < N * 6; i++) {
        const y = rnd() * N, v = 150 + rnd() * 105, len = N * (0.2 + rnd() * 0.8);
        g.strokeStyle = `rgba(${v},${v},${v},${0.18 + rnd() * 0.3})`;
        g.lineWidth = 0.5 + rnd() * (kind === "turned" ? 0.8 : 1.4);
        // Drawn three times, a tile apart, so the streaks wrap and the texture tiles without seams.
        const x = rnd() * N;
        for (const dx of [-N, 0, N]) for (const dy of [-N, 0, N]) { g.beginPath(); g.moveTo(x - len / 2 + dx, y + dy); g.lineTo(x + len / 2 + dx, y + dy); g.stroke(); }
      }
    } else if (kind === "cast") {
      const img = g.createImageData(N, N);
      for (let i = 0; i < N * N; i++) {
        const v = 170 + rnd() * 70 - (rnd() < 0.04 ? 80 : 0);
        img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255;
      }
      g.putImageData(img, 0, 0);
      g.filter = "blur(0.6px)"; g.drawImage(c, 0, 0); g.filter = "none";
    } else if (kind === "perlage") {
      g.fillStyle = "#b4b4b4"; g.fillRect(0, 0, N, N);
      const step = N / 8;
      // 8 columns by 8 rows on a whole-tile grid, so the circles line up across tile edges.
      for (let row = -1; row <= 9; row++) for (let col = -1; col <= 9; col++) {
        const cx = col * step + (Math.abs(row) % 2 ? step / 2 : 0), cy = row * step;
        const grad = g.createRadialGradient(cx, cy, 0, cx, cy, step * 0.75);
        grad.addColorStop(0, "#f2f2f2"); grad.addColorStop(0.55, "#a8a8a8"); grad.addColorStop(1, "#d8d8d8");
        g.fillStyle = grad; g.beginPath(); g.arc(cx, cy, step * 0.75, 0, Math.PI * 2); g.fill();
        g.strokeStyle = "rgba(90,90,90,0.5)"; g.lineWidth = 1;
        for (let k = 0; k < 6; k++) { g.beginPath(); g.arc(cx, cy, step * (0.15 + k * 0.1), 0, Math.PI * 2); g.stroke(); }
      }
    } else if (kind === "pcb") {
      // Solder-mask green with copper traces and vias: used as the colour map too.
      g.fillStyle = "#1f4a36"; g.fillRect(0, 0, N, N);
      g.lineCap = "round";
      for (let i = 0; i < 70; i++) {
        let x = rnd() * N, y = rnd() * N;
        g.strokeStyle = rnd() < 0.5 ? "#2f6b4a" : "#3d7a52"; g.lineWidth = 1 + rnd() * 2.5;
        g.beginPath(); g.moveTo(x, y);
        for (let k = 0; k < 4; k++) { if (rnd() < 0.5) x += (rnd() - 0.5) * 160; else y += (rnd() - 0.5) * 160; g.lineTo(x, y); }
        g.stroke();
        g.fillStyle = "#c9a948"; g.beginPath(); g.arc(x, y, 2.2, 0, Math.PI * 2); g.fill();
      }
    }
    const tex = new T.CanvasTexture(c);
    tex.wrapS = tex.wrapT = T.RepeatWrapping;
    tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy?.() ?? 1);
    if (kind === "pcb") tex.colorSpace = T.SRGBColorSpace;
    else tex.repeat.set(2, 2);
    this.textures.set(kind, tex);
    return tex;
  }

  /** Switch between the Studio and Schematic looks; rebuilds materials in place. */
  setLook(look: Look) {
    if (look === this.look) { this.applyStage(); this.applyLook(); return; }
    this.look = look;
    for (const n of this.nodes.values()) {
      if (n.part.geometry?.type === "glb" || !n.part.geometry || !n.mats.length) continue;
      const old = n.mats[0];
      const mat = this.material(n.part);
      mat.userData.glow = old.userData.glow; mat.userData.glowColor = old.userData.glowColor; mat.userData.fade = old.userData.fade;
      for (const mesh of n.meshes) if (mesh.material === old) mesh.material = mat;
      n.mats = [mat];
      old.dispose();
    }
    this.applyStage();
    this.applyLook();
  }
  getLook(): Look { return this.look; }

  /** Lights, shadows, floor, background and bloom for the current look and model size. */
  private applyStage() {
    const T = this.T;
    const studio = this.look === "studio";
    const { hemi, key, fill, rim } = this.lights;
    this.scene3.environment = studio ? this.envs.studio : this.envs.schematic;
    this.scene3.environmentIntensity = studio ? 1.25 : 0.55;
    hemi.intensity = studio ? 0.45 : 0.9;
    key.intensity = studio ? 1.8 : 1.5;
    key.color.set(studio ? 0xfff0dc : 0xffffff);
    fill.intensity = studio ? 0.6 : 0;
    rim.intensity = studio ? 0.9 : 0.45;
    key.castShadow = studio;
    this.renderer.toneMappingExposure = studio ? 1.0 : 1.05;
    const box = new T.Box3().setFromObject(this.root);
    if (!box.isEmpty()) {
      const size = box.getSize(new T.Vector3()), c = box.getCenter(new T.Vector3());
      const R = Math.max(size.x, size.y, size.z) * 0.9 + 1e-3;
      // Shadow camera wrapped tightly round the model (exploded view included) for crisp, cheap shadows.
      key.target.position.copy(c);
      key.position.copy(c).add(new T.Vector3(1, 2, 1.4).normalize().multiplyScalar(R * 3));
      const cam = key.shadow.camera;
      cam.left = cam.bottom = -R * 2.2; cam.right = cam.top = R * 2.2;
      cam.near = R * 0.5; cam.far = R * 6;
      cam.updateProjectionMatrix();
      key.shadow.normalBias = R * 0.004;
      key.shadow.radius = this.quality === "auto" ? 4 : 6;
      this.modelR = R;
      this.tuneAo();
      if (this.ground) { this.scene3.remove(this.ground); this.ground.geometry.dispose(); this.ground.material.dispose(); this.ground = null; }
      if (studio) {
        this.ground = new T.Mesh(new T.PlaneGeometry(R * 12, R * 12), new T.ShadowMaterial({ color: 0x000000, opacity: 0.55 }));
        this.ground.rotation.x = -Math.PI / 2;
        this.ground.position.set(c.x, box.min.y - size.y * 0.04 - R * 0.002, c.z);
        this.ground.receiveShadow = true;
        this.ground.userData.stage = true;
        this.scene3.add(this.ground);
      }
    }
    if (this.grid) this.grid.material.opacity = studio ? 0.22 : 0.55;
    if (studio && !this.backdrop) this.backdrop = this.backdropTexture();
    this.scene3.background = studio ? this.backdrop : null;
    for (const n of this.nodes.values()) for (const m of n.meshes) { m.receiveShadow = studio; }
    // In photo mode the path tracer brings its own floor and lights.
    if (this.photo) {
      if (this.grid) this.grid.visible = false;
      if (this.ground) this.ground.visible = false;
      for (const l of Object.values(this.lights)) l.visible = false;
      this.scene3.background = this.photoKit?.bg ?? this.scene3.background;
      this.scene3.environment = this.photoKit?.envRT.texture ?? this.scene3.environment;
      this.photoStale();
    }
    this.dirty = true;
  }

  /**
   * What the metal reflects in the Studio look: a black room with softboxes, the way
   * product shots are lit. Dark surroundings with a few bright panels give metal its
   * contrast; a bright room (the Schematic's) turns every metal chalky white.
   */
  private softboxRoom(): Any {
    const T = this.T;
    const env = new T.Scene();
    env.add(new T.Mesh(new T.BoxGeometry(10, 10, 10), new T.MeshBasicMaterial({ color: 0x2c3430, side: T.BackSide })));
    const panel = (w: number, h: number, pos: Vec3, color: number, power: number) => {
      const m = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ color: new T.Color(color).multiplyScalar(power), side: T.DoubleSide }));
      m.position.set(...pos);
      m.lookAt(0, 0, 0);
      env.add(m);
    };
    panel(9, 5, [0, 4.9, 0.5], 0xffffff, 5);        // overhead softbox
    panel(2, 6, [4.9, 0.6, 1.5], 0xfff2e2, 5);      // warm strip, key side
    panel(2, 6, [-4.9, 0.4, -1], 0xc8ffe4, 3);      // cool green strip, rim side
    panel(6, 1.2, [0, 1.2, -4.9], 0xffffff, 2.5);   // back kicker
    panel(6, 4, [0.5, 1.5, 4.9], 0xffffff, 2.2);    // soft front fill
    panel(8, 3, [0, -4.9, 0], 0x2a3a32, 1);         // floor bounce
    return env;
  }

  /** A dark studio sweep with a faint green glow behind the model, instead of a flat fill. */
  private backdropTexture(): Any {
    const T = this.T;
    const c = document.createElement("canvas");
    c.width = 16; c.height = 256;
    const g = c.getContext("2d")!;
    const grad = g.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, "#020403"); grad.addColorStop(0.55, "#0b1a12"); grad.addColorStop(0.7, "#0d1f15"); grad.addColorStop(1, "#030605");
    g.fillStyle = grad; g.fillRect(0, 0, 16, 256);
    const tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace;
    return tex;
  }

  /**
   * Selective bloom: only things that are meant to glow (the spark, combustion, a signal)
   * shine. A first pass renders just the glowing parts (everything else black, see-through
   * housings left out so the glow inside still shows), blurs it, and adds it over the
   * normal render. Polished-metal highlights stay crisp instead of smearing. Built on first use.
   */
  private ensureComposer(): Any | null {
    if (this.composer) return this.composer;
    const T = this.T, P = this.three.post;
    try {
      const w = Math.max(1, this.el.clientWidth), h = Math.max(1, this.el.clientHeight);
      const pr = this.renderer.getPixelRatio();
      const glow = new P.EffectComposer(this.renderer, new T.WebGLRenderTarget(w, h, { type: T.HalfFloatType }));
      glow.renderToScreen = false;
      glow.setPixelRatio(pr);
      glow.setSize(w, h);
      glow.addPass(new P.RenderPass(this.scene3, this.camera));
      this.bloom = new P.UnrealBloomPass(new T.Vector2(w / 2, h / 2), 0.7, 0.25, 0.2);
      glow.addPass(this.bloom);
      const main = new P.EffectComposer(this.renderer, new T.WebGLRenderTarget(w, h, { type: T.HalfFloatType, samples: 4 }));
      main.setPixelRatio(pr);
      main.setSize(w, h);
      main.addPass(new P.RenderPass(this.scene3, this.camera));
      // Ambient occlusion: the soft darkening where parts meet and in corners, which is what makes them look seated, not floating.
      try {
        const ao = new P.GTAOPass(this.scene3, this.camera, w, h);
        ao.blendIntensity = 1;
        ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 4, rings: 2, samples: 16 });
        // See-through housings and the x-ray ghosts mustn't cast occlusion onto what's inside them,
        // and a cut-away half mustn't either: hide them and apply the section plane for the AO's own depth pass.
        const over = ao._overrideVisibility.bind(ao), restore = ao._restoreVisibility.bind(ao);
        ao._overrideVisibility = () => {
          over();
          this.scene3.traverse((o: Any) => {
            if (!o.isMesh || !o.visible || o.userData.stage) return;
            const m = Array.isArray(o.material) ? o.material[0] : o.material;
            if ((m?.opacity ?? 1) < 0.6 || !m?.depthWrite) { o.visible = false; ao._visibilityCache.push(o); }
          });
          this.renderer.clippingPlanes = this.section ? [this.plane] : [];
          ao.normalMaterial.side = this.section ? T.DoubleSide : T.FrontSide;
        };
        ao._restoreVisibility = () => { restore(); this.renderer.clippingPlanes = []; };
        main.addPass(ao);
        this.ao = ao;
        this.tuneAo();
      } catch (e) {
        this.aoOn = false;
        this.ev.onError?.(`Contact shadows unavailable: ${(e as Error).message}`);
      }
      const mix = new P.ShaderPass(new T.ShaderMaterial({
        uniforms: { baseTexture: { value: null }, bloomTexture: { value: glow.renderTarget2.texture }, vignette: { value: 0.32 } },
        vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        // Glow added on top, then a gentle lens vignette that pulls the eye to the middle of the frame.
        fragmentShader: "uniform sampler2D baseTexture; uniform sampler2D bloomTexture; uniform float vignette; varying vec2 vUv; void main() { vec4 c = texture2D(baseTexture, vUv) + vec4(texture2D(bloomTexture, vUv).rgb, 0.0); float d = length((vUv - 0.5) * vec2(1.0, 0.85)) * 1.4142; c.rgb *= 1.0 - vignette * smoothstep(0.35, 1.0, d); gl_FragColor = c; }",
      }), "baseTexture");
      mix.needsSwap = true;
      main.addPass(mix);
      main.addPass(new P.OutputPass());
      this.black = new T.MeshBasicMaterial({ color: 0x000000 });
      this.glowComposer = glow;
      this.composer = main;
    } catch (e) {
      this.bloomOn = false;
      this.ev.onError?.(`Glow effect unavailable: ${(e as Error).message}`);
    }
    return this.composer;
  }

  private draw() {
    // The floor only shows from above it: seen from below, the grid would draw across the model.
    const above = (o: Any) => this.camera.position.y > o.position.y + 1e-3;
    if (this.grid) this.grid.visible = above(this.grid);
    if (this.ground) this.ground.visible = above(this.ground);
    const post = this.look === "studio" && this.bloomOn ? this.ensureComposer() : null;
    if (!post) { this.renderer.render(this.scene3, this.camera); return; }
    // Glow pass: only glowing parts keep their material.
    const swapped: [Any, Any][] = [];
    const hidden: Any[] = [];
    let any = false;
    this.black.clippingPlanes = this.section ? [this.plane] : [];
    this.scene3.traverse((o: Any) => {
      if (!o.visible) return;
      if (o.isMesh && o.userData.partId) {
        const m = Array.isArray(o.material) ? o.material[0] : o.material;
        if ((m?.userData.glow ?? 0) > 0.01) { any = true; return; }
        if (m && m.opacity < 0.6) { o.visible = false; hidden.push(o); return; }
        swapped.push([o, o.material]);
        o.material = this.black;
      } else if (o.isLineSegments || o.isGridHelper || o.userData.stage) { o.visible = false; hidden.push(o); }
    });
    const bg = this.scene3.background;
    if (any) {
      this.scene3.background = null;
      // Pure black behind the glow pass: even the near-black backdrop would bloom into a haze.
      this.renderer.setClearColor(0x000000, 1);
      this.glowComposer.render();
      this.renderer.setClearColor(BG, 1);
      this.glowClear = false;
      this.scene3.background = bg;
    }
    for (const [o, m] of swapped) o.material = m;
    for (const o of hidden) o.visible = true;
    if (!any) this.clearGlow();
    post.render();
  }

  /** Pixels drawn per screen pixel. Ultra supersamples for the cleanest edges. */
  private pixelRatio() {
    const dpr = window.devicePixelRatio || 1;
    return this.quality === "ultra" ? Math.min(3, Math.max(2, dpr * 1.5)) : this.quality === "high" ? Math.min(dpr, 2) : Math.min(dpr, 1.5);
  }

  /** Switch render quality: shadow map size and softness, occlusion samples and pixel ratio. */
  setQuality(q: Quality) {
    this.quality = q;
    // Undo whatever a slow stretch in Auto turned off (an effect that failed to load stays off).
    if (this.perf.demoted) { if (this.ao) this.aoOn = true; if (this.composer) this.bloomOn = true; }
    this.perf.demoted = 0; this.perf.frames = 0; this.perf.ms = 0;
    const key = this.lights.key, size = q === "auto" ? 2048 : 4096;
    if (key.shadow.mapSize.x !== size) {
      key.shadow.mapSize.set(size, size);
      if (key.shadow.map) { key.shadow.map.dispose(); key.shadow.map = null; }
    }
    key.shadow.radius = q === "auto" ? 4 : 6;
    this.renderer.setPixelRatio(this.pixelRatio());
    this.tuneAo();
    this.resize();
    this.dirty = true;
  }
  getQuality(): Quality { return this.quality; }

  /** Occlusion reach scales with the model: a watch and an engine differ by a factor of ten in scene units. */
  private tuneAo() {
    if (!this.ao) return;
    const R = this.modelR;
    this.ao.updateGtaoMaterial({ radius: R * 0.035, thickness: R * 0.5, distanceExponent: 1, distanceFallOff: 0.5, scale: 1.6, samples: this.quality === "ultra" ? 32 : this.quality === "high" ? 24 : 16 });
    this.ao.enabled = this.aoOn;
  }

  /** Nothing glows: blank the glow buffer instead of rendering it. */
  private glowClear = false;
  private clearGlow() {
    if (this.glowClear) return;
    const r = this.renderer, rt = this.glowComposer.renderTarget2;
    const prev = r.getRenderTarget();
    r.setRenderTarget(rt); r.setClearColor(0x000000, 0); r.clear(); r.setRenderTarget(prev); r.setClearColor(BG, 1);
    this.glowClear = true;
  }

  /** On a slow frame rate while moving, drop the glow, then the extra pixels. Never below the schematic's cost. */
  private measure(ms: number, moving: boolean) {
    const p = this.perf;
    if (this.quality !== "auto") { p.frames = 0; p.ms = 0; return; }
    if (!moving || this.look !== "studio" || document.hidden) { p.frames = 0; p.ms = 0; return; }
    // A throttled window (minimised, behind other apps) gives capped, long gaps that say nothing about the GPU.
    if (ms >= 99) return;
    p.frames++; p.ms += ms;
    if (p.frames < 90) return;
    const avg = p.ms / p.frames;
    p.frames = 0; p.ms = 0;
    if (avg < 28 || p.demoted >= 3) return;
    p.demoted++;
    if (this.aoOn && this.ao) { this.aoOn = false; this.ao.enabled = false; }
    else if (this.bloomOn) this.bloomOn = false;
    else { this.renderer.setPixelRatio(1); this.resize(); }
    this.dirty = true;
  }

  /** Build the model. GLB parts arrive asynchronously; the promise waits for them. */
  async load(model: Scene): Promise<void> {
    const T = this.T;
    this.exitPhoto();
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
    this.applyStage();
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
    const src = geo.userData?.edgeSrc ?? geo;
    const count = src.attributes?.position?.count ?? 0;
    if (count > 60000) return null;
    const e = new this.T.EdgesGeometry(src, 28);
    if (src !== geo) { src.dispose(); delete geo.userData.edgeSrc; }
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
    this.photoStale();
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
    this.photoStale();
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
      if (this.photo && !fade) opacity = this.photoMaterial(m, opacity);
      const transparent = opacity < 0.999;
      if (m.transparent !== transparent) { m.transparent = transparent; m.needsUpdate = true; }
      m.opacity = opacity;
      m.depthWrite = opacity >= 0.6;
      const side = this.section ? T.DoubleSide : T.FrontSide;
      if (m.side !== side) { m.side = side; m.needsUpdate = true; }
      if ((m.clippingPlanes?.length ?? 0) !== planes.length) { m.clippingPlanes = planes; m.needsUpdate = true; }
      if (m.emissive && this.photo && glow <= 0.01) m.emissive.setHex(0x000000);
      else if (m.emissive) {
        // In Studio, glow (a spark, a signal) is pushed past the bloom threshold so it actually shines.
        if (glow > 0.01) m.emissive.set(m.userData.glowColor ?? GREEN).multiplyScalar((0.25 + glow * 1.1) * (this.look === "studio" ? 1.5 : 1));
        else if (sel) m.emissive.setHex(GREEN).multiplyScalar(0.42);
        else if (lit) m.emissive.setHex(GREEN).multiplyScalar(0.22);
        else if (hov) m.emissive.setHex(GREEN).multiplyScalar(0.12);
        else m.emissive.setHex(0x000000);
      }
    }
    const fades = !!n.part.anim?.some((a) => a.type === "glow" && a.fade);
    const lit0 = (n.mats[0]?.userData.glow ?? 0) > 0.01;
    const solid = (n.mats[0]?.opacity ?? 1) > 0.5 && !n.mats[0]?.userData.gem;
    for (const mesh of n.meshes) {
      mesh.visible = n.shown && (!fades || lit0);
      mesh.castShadow = this.look === "studio" && solid && !fades;
    }
    for (const e of n.edges) {
      e.visible = n.shown && !fades && !this.photo;
      const mat = e.material;
      // Studio keeps outlines for what you are pointing at; the rest is just the surface.
      const quiet = this.look === "studio" && !this.xray;
      mat.opacity = sel ? 0.9 : lit ? (quiet ? 0.35 : 0.55) : this.xray ? 0.32 : hov ? 0.35 : dimOthers ? 0.06 : quiet ? 0.035 : 0.16;
      if ((mat.clippingPlanes?.length ?? 0) !== planes.length) { mat.clippingPlanes = planes; mat.needsUpdate = true; }
    }
  }

  private loop = (now: number) => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, (now - (this.last || now)) / 1000);
    this.last = now;
    let moved = false;
    if (this.photo) {
      // A photo holds still: no motion, no drift. Only the camera and the view settings change it.
      if (Math.abs(this.explodeTarget - this.explodeAmt) > 1e-4) {
        this.explodeAmt += (this.explodeTarget - this.explodeAmt) * Math.min(1, dt * 7);
        if (Math.abs(this.explodeTarget - this.explodeAmt) < 1e-3) this.explodeAmt = this.explodeTarget;
        this.applyPose();
      }
      if (this.tween) { this.tween = null; }
      this.controls.update();
      this.photoFrame(now);
      return;
    }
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
      // Ease in and out (smootherstep), and swing round the subject on an arc instead of cutting through it.
      const e = k * k * k * (k * (k * 6 - 15) + 10);
      const T = this.T;
      const [p0, t0] = this.tween.from, [p1, t1] = this.tween.to;
      const s0 = new T.Spherical().setFromVector3(p0.clone().sub(t0)), s1 = new T.Spherical().setFromVector3(p1.clone().sub(t1));
      let dTheta = s1.theta - s0.theta;
      if (dTheta > Math.PI) dTheta -= Math.PI * 2; else if (dTheta < -Math.PI) dTheta += Math.PI * 2;
      const s = new T.Spherical(
        Math.exp(Math.log(Math.max(s0.radius, 1e-6)) + (Math.log(Math.max(s1.radius, 1e-6)) - Math.log(Math.max(s0.radius, 1e-6))) * e),
        s0.phi + (s1.phi - s0.phi) * e,
        s0.theta + dTheta * e,
      );
      this.controls.target.lerpVectors(t0, t1, e);
      this.camera.position.copy(this.controls.target).add(new T.Vector3().setFromSpherical(s));
      if (k >= 1) { this.tween = null; this.camera.position.copy(p1); this.controls.target.copy(t1); }
      this.dirty = true;
    } else if (this.drift && now - this.lastUser > 2500 && !document.hidden) {
      // A slow turntable while the walkthrough plays, the way a product reel keeps the camera alive.
      this.orbit(dt * 2.2, 0);
    }
    if (this.controls.update()) this.dirty = true;
    this.measure(dt * 1000, moved || !!this.tween);
    if (!this.dirty) return;
    this.dirty = false;
    this.draw();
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
      const from: [Any, Any] = [this.camera.position.clone(), this.controls.target.clone()];
      const a = from[0].clone().sub(from[1]), b = pos.clone().sub(target);
      const turn = a.lengthSq() > 1e-9 && b.lengthSq() > 1e-9 ? a.angleTo(b) : 0;
      const zoom = Math.abs(Math.log(Math.max(b.length(), 1e-6) / Math.max(a.length(), 1e-6)));
      const slide = from[1].distanceTo(target) / Math.max(this.modelR, 1e-3);
      // Longer moves take longer, so every move reads at the same, unhurried pace.
      const ms = Math.min(2200, 750 + turn * 420 + zoom * 380 + slide * 260);
      this.tween = { from, to: [pos, target], start: performance.now(), ms };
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


  // ---- Photo mode --------------------------------------------------------------------
  //
  // The live view is rasterised: fast, but light only bounces once. Photo mode hands the
  // same scene to a GPU path tracer (three-gpu-pathtracer), which follows light as it
  // bounces between parts, through the ruby and glass, and off a glossy floor, with a real
  // lens (focus blur). Each frame adds samples, so the image starts grainy and clears up
  // over a few seconds while the view holds still. The library and its shader load only
  // the first time photo mode opens.

  isPhoto() { return !!this.photo; }

  async setPhoto(on: boolean, focus: string[] | null = null): Promise<void> {
    if (!on) { this.exitPhoto(); return; }
    if (this.photo || this.disposed) return;
    const T = this.T;
    this.ev.onPhoto?.({ samples: 0, max: PHOTO_SAMPLES, compiling: true });
    try {
      if (!this.photoKit) {
        const lib = await import("three-gpu-pathtracer");
        if (this.disposed) return;
        const pt = new lib.WebGLPathTracer(this.renderer);
        pt.tiles.set(2, 2);
        pt.renderDelay = 0;
        pt.minSamples = 2;
        pt.fadeDuration = 300;
        pt.bounces = 8;
        pt.transmissiveBounces = 8;
        pt.filterGlossyFactor = 0.5;
        // Multiple importance sampling roughly doubles the shader. On Windows (ANGLE/D3D11) that one change takes the
        // first-ever compile from about 70 s, with a 35 s freeze of the window, to about 20 s in the background
        // with a ~5 s pause. Our light is mostly the big soft environment, where MIS buys little.
        pt.multipleImportanceSampling = false;
        pt.dynamicLowRes = true;
        pt.lowResScale = 0.3;
        // While the light-path shader compiles (a few seconds the first time), keep showing the normal view.
        pt.rasterizeSceneCallback = () => this.renderer.render(this.scene3, this.camera);
        // The studio's softbox room as a cube map: the path tracer lights the model from its bright panels.
        const envRT = new T.WebGLCubeRenderTarget(512, { type: T.HalfFloatType });
        const room = this.softboxRoom();
        new T.CubeCamera(0.05, 50, envRT).update(this.renderer, room);
        room.traverse((o: Any) => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
        const bg = new lib.GradientEquirectTexture(128);
        bg.topColor.set(0x010302); bg.bottomColor.set(0x0b1b13); bg.exponent = 1.6;
        bg.update();
        this.photoKit = { lib, pt, envRT, bg };
      }
      if (this.disposed || this.photo) return;
      const { lib, pt, envRT, bg } = this.photoKit;
      const box = new T.Box3().setFromObject(this.root);
      const R = this.modelR;
      const c = box.isEmpty() ? new T.Vector3() : box.getCenter(new T.Vector3());
      const floorY = box.isEmpty() ? 0 : box.min.y - (box.max.y - box.min.y) * 0.04;
      // A dark studio floor, glossy under the model (it shows a soft reflection) and fading to matte
      // towards the edge, so there's no hard horizon line behind the model.
      const fade = this.radialTexture(["#4d4d4d", "#9a9a9a", "#ffffff"]);
      const floor = new T.Mesh(new T.PlaneGeometry(R * 14, R * 14), new T.MeshPhysicalMaterial({ color: 0x0b0f0d, roughness: 1, roughnessMap: fade, metalness: 0, specularIntensity: 0.25 }));
      floor.rotation.x = -Math.PI / 2;
      floor.position.set(c.x, floorY, c.z);
      floor.userData.photo = true;
      // All the light comes from the studio room's softboxes (the environment). A separate area light
      // looked the same but, without multiple importance sampling, sprinkled the image with fireflies.
      this.scene3.add(floor);
      const saved = { env: this.scene3.environment, envInt: this.scene3.environmentIntensity, bg: this.scene3.background, exposure: this.renderer.toneMappingExposure };
      this.scene3.environment = envRT.texture;
      this.scene3.environmentIntensity = 2.2;
      this.scene3.background = bg;
      this.renderer.toneMappingExposure = 1.25;
      // Lights the path tracer can't use well (hard directional sun, hemisphere) are swapped for the softbox and the room.
      for (const l of Object.values(this.lights)) l.visible = false;
      if (this.grid) this.grid.visible = false;
      if (this.ground) this.ground.visible = false;
      this.labelsEl.style.visibility = "hidden";
      const cam = new lib.PhysicalCamera(this.camera.fov, this.camera.aspect, this.camera.near, this.camera.far);
      cam.apertureBlades = 6;
      this.photo = { cam, floor, saved, stale: 0, camDirty: true, lastReport: 0, max: PHOTO_SAMPLES };
      this.photoFocus = focus && focus.length ? focus : null;
      this.applyLook();
      this.syncPhotoCamera();
      pt.setScene(this.scene3, cam);
      this.photo.stale = 0;
      this.dirty = true;
    } catch (e) {
      this.exitPhoto();
      this.ev.onError?.(`Photo mode isn't available here: ${(e as Error).message}`);
      this.ev.onPhoto?.(null);
    }
  }

  private photoFocus: string[] | null = null;

  /**
   * A path tracer renders "40% opaque" as a random sprinkle of hits and misses, which stays grainy
   * for hundreds of samples. So in a photo, see-through housings become what they'd be on a real
   * display model, clear glass, and gems become real refracting stones; everything else is solid.
   * Returns the opacity to use. The originals come back when photo mode ends.
   */
  private photoMaterial(m: Any, opacity: number): number {
    if (!("transmission" in m)) return opacity < 0.6 ? opacity : 1;
    if (!m.userData.photoOrig) m.userData.photoOrig = { tr: m.transmission, ro: m.roughness, me: m.metalness, th: m.thickness, ior: m.ior };
    const o = m.userData.photoOrig;
    if (m.userData.gem) { m.transmission = 1; m.roughness = 0.02; m.metalness = 0; m.thickness = 0.5; m.ior = 1.76; }
    else if (opacity < 0.6) { m.transmission = 1; m.roughness = 0.05; m.metalness = 0; m.thickness = 0; m.ior = 1.5; }
    else { m.transmission = o.tr; m.roughness = o.ro; m.metalness = o.me; m.thickness = o.th; m.ior = o.ior; }
    return 1;
  }

  private restorePhotoMaterials() {
    for (const n of this.nodes.values()) for (const m of n.mats) {
      const o = m.userData.photoOrig;
      if (!o) continue;
      m.transmission = o.tr; m.roughness = o.ro; m.metalness = o.me; m.thickness = o.th; m.ior = o.ior;
      delete m.userData.photoOrig;
    }
  }

  /** A small radial gradient (centre → edge), for the photo floor's fade. */
  private radialTexture(stops: string[]): Any {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d")!;
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    stops.forEach((s, i) => grad.addColorStop(i / (stops.length - 1), s));
    g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
    return new this.T.CanvasTexture(c);
  }

  /** Point the lens where the live camera is, focused on the selected part or the orbit centre. */
  private syncPhotoCamera() {
    const ph = this.photo;
    if (!ph) return;
    const T = this.T;
    const cam = ph.cam;
    cam.position.copy(this.camera.position);
    cam.quaternion.copy(this.camera.quaternion);
    cam.fov = this.camera.fov; cam.aspect = this.camera.aspect; cam.near = this.camera.near; cam.far = this.camera.far;
    cam.updateProjectionMatrix();
    const fb = this.photoFocus ? this.boxOf(this.photoFocus) : null;
    const target = fb ? fb.getCenter(new T.Vector3()) : this.controls.target;
    // Distance along the view axis, so the focal plane passes through the subject.
    const dir = new T.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    const dist = Math.max(cam.near * 2, target.clone().sub(cam.position).dot(dir));
    cam.focusDistance = dist;
    // Aperture in world units (the library reads bokehSize in thousandths): a shallow, product-shot depth of field.
    cam.bokehSize = dist * 0.016 * 1000;
    cam.updateMatrixWorld();
    ph.camDirty = false;
  }

  private photoStale() { if (this.photo) this.photo.stale = performance.now() + 140; }

  private photoFrame(now: number) {
    const ph = this.photo, kit = this.photoKit;
    if (!ph || !kit) return;
    const pt = kit.pt;
    if (ph.stale && now >= ph.stale) {
      ph.stale = 0;
      this.scene3.updateMatrixWorld(true);
      try { pt.setScene(this.scene3, ph.cam); } catch (e) { this.ev.onError?.(`Photo update failed: ${(e as Error).message}`); }
    }
    if (ph.camDirty) { this.syncPhotoCamera(); pt.updateCamera(); }
    if (pt.samples < ph.max || pt.isCompiling) pt.renderSample();
    if (now - ph.lastReport > 200) {
      ph.lastReport = now;
      this.ev.onPhoto?.({ samples: Math.floor(pt.samples), max: ph.max, compiling: !!pt.isCompiling });
    }
  }

  /** The finished photo as a PNG data URL. */
  photoImage(): string | null {
    const ph = this.photo, kit = this.photoKit;
    if (!ph || !kit) return null;
    // Draw the accumulated image and read it back in the same task, before the browser clears the canvas.
    kit.pt.renderSample();
    return this.renderer.domElement.toDataURL("image/png");
  }

  private exitPhoto() {
    const ph = this.photo;
    if (!ph) return;
    this.photo = null;
    this.restorePhotoMaterials();
    this.scene3.remove(ph.floor);
    ph.floor.geometry.dispose(); ph.floor.material.roughnessMap?.dispose(); ph.floor.material.dispose();
    this.scene3.environment = ph.saved.env;
    this.scene3.environmentIntensity = ph.saved.envInt;
    this.scene3.background = ph.saved.bg;
    this.renderer.toneMappingExposure = ph.saved.exposure;
    for (const l of Object.values(this.lights)) l.visible = true;
    this.labelsEl.style.visibility = "";
    this.photoKit?.pt.reset();
    this.applyStage();
    this.applyLook();
    this.ev.onPhoto?.(null);
    this.dirty = true;
  }

  // ---- Settings from the UI -----------------------------------------------------------

  setExplode(a: number, instant = false) { this.explodeTarget = Math.max(0, Math.min(1, a)); if (instant) { this.explodeAmt = this.explodeTarget; this.applyPose(); } this.dirty = true; }
  setXray(on: boolean) { this.xray = on; this.applyLook(); }
  setDrift(on: boolean) { this.drift = on; if (on) this.lastUser = performance.now() - 1500; }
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
    this.draw();
    return this.renderer.domElement.toDataURL("image/png");
  }

  private resize() {
    const w = Math.max(1, this.el.clientWidth), h = Math.max(1, this.el.clientHeight);
    this.renderer.setSize(w, h, false);
    for (const c of [this.composer, this.glowComposer]) {
      if (!c) continue;
      c.setPixelRatio(this.renderer.getPixelRatio());
      c.setSize(w, h);
    }
    if (this.glowComposer) this.glowClear = false;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.photo) this.photo.camDirty = true;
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
    this.exitPhoto();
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
    if (this.ground) { this.ground.geometry.dispose(); this.ground.material.dispose(); }
    for (const t of this.textures.values()) t.dispose();
    this.textures.clear();
    this.backdrop?.dispose?.();
    for (const c of [this.composer, this.glowComposer]) { c?.renderTarget1?.dispose?.(); c?.renderTarget2?.dispose?.(); }
    this.bloom?.dispose?.();
    this.black?.dispose?.();
    this.envs.studio.dispose(); this.envs.schematic.dispose();
    if (this.photoKit) { this.photoKit.pt.dispose(); this.photoKit.envRT.dispose(); this.photoKit.bg.dispose(); this.photoKit = null; }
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
