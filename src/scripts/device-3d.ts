import {
  Box3,
  CanvasTexture,
  CircleGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  ExtrudeGeometry,
  Group,
  LinearFilter,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  RingGeometry,
  Scene,
  ShaderMaterial,
  Shape,
  ShapeGeometry,
  SRGBColorSpace,
  Texture,
  Vector3,
  VideoTexture,
  WebGLRenderer,
  type BufferGeometry,
  type Material,
} from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

type Kind = "phone" | "browser";

interface Station {
  slug: string;
  device: HTMLElement;
  kind: Kind;
  img: HTMLImageElement | null;
  video: HTMLVideoElement | null;
  accent: Color;
  /** Position et taille du cadre CSS, en coordonnées du document. */
  cx: number;
  cy: number;
  w: number;
  h: number;
  poster: Texture | null;
  videoTex: VideoTexture | null;
  bar: CanvasTexture | null;
}

/** Tout en pixels CSS : une unité de la scène vaut un pixel de la page. */
interface Spec {
  w: number;
  h: number;
  depth: number;
  radius: number;
  rim: number;
  padSide: number;
  padTop: number;
  padBottom: number;
  screenTop: number;
  screenBottom: number;
  bar: number;
}

const FOV = 20;
/** Hauteur de la barre d'état d'un iPhone, en largeur d'écran (54 pt sur 393). */
const STATUS_BAR = 0.137;
const TAU = Math.PI * 2;

const smoothstep = (a: number, b: number, x: number): number => {
  const t = MathUtils.clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// three ne lit ni oklch ni color-mix : le canvas 2D convertit en sRGB.
const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
function cssColor(value: string, fallback = "#888"): Color {
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = fallback;
  probe.fillStyle = value.trim() || fallback;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
  return new Color().setRGB(r! / 255, g! / 255, b! / 255, SRGBColorSpace);
}

const token = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name);
const rem = (): number => parseFloat(getComputedStyle(document.documentElement).fontSize);

// Mêmes mesures que les cadres de global.css, pour que le passage de l'un à
// l'autre (transitions de page, redimensionnement) ne fasse aucun saut.
function specFor(kind: Kind, w: number, h: number): Spec {
  const r = rem();
  if (kind === "phone") {
    const pad = 0.6 * r;
    const screen = 0.12136 * (w - 2 * pad);
    return {
      w, h, depth: 0.115 * w, radius: screen + pad, rim: 0.014 * w,
      padSide: pad, padTop: pad, padBottom: pad,
      screenTop: screen, screenBottom: screen, bar: 0,
    };
  }
  const radius = 0.75 * r;
  return {
    w, h, depth: Math.max(10, 0.014 * w), radius, rim: 1.5,
    padSide: 1, padTop: 2.25 * r + 1, padBottom: 1,
    screenTop: 0, screenBottom: radius - 1, bar: 1,
  };
}

function lerpSpec(a: Spec, b: Spec, t: number): Spec {
  const out = { ...a };
  for (const key of Object.keys(a) as (keyof Spec)[]) out[key] = MathUtils.lerp(a[key], b[key], t);
  return out;
}

function roundedRect(w: number, h: number, top: number, bottom: number): Shape {
  const x = -w / 2;
  const y = -h / 2;
  const t = Math.min(top, w / 2, h / 2);
  const b = Math.min(bottom, w / 2, h / 2);
  const s = new Shape();
  s.moveTo(x + b, y);
  s.lineTo(x + w - b, y);
  s.absarc(x + w - b, y + b, b, -Math.PI / 2, 0, false);
  s.lineTo(x + w, y + h - t);
  s.absarc(x + w - t, y + h - t, t, 0, Math.PI / 2, false);
  s.lineTo(x + t, y + h);
  s.absarc(x + t, y + h - t, t, Math.PI / 2, Math.PI, false);
  s.lineTo(x, y + b);
  s.absarc(x + b, y + b, b, Math.PI, Math.PI * 1.5, false);
  return s;
}

// Les captures n'ont pas de barre d'état : sous la Dynamic Island, la capture
// descend d'une bande, que le bord de la texture remplit avec la couleur du
// haut de l'app, comme une barre d'état en mode plein écran.
function planarUV(geometry: BufferGeometry, w: number, h: number, band: number): void {
  const pos = geometry.getAttribute("position");
  const uv = geometry.getAttribute("uv");
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, pos.getX(i) / w + 0.5, (pos.getY(i) - (h / 2 - band)) / h + 1);
  }
  uv.needsUpdate = true;
}

function barTexture(host: string, width: number, height: number, dpr: number): CanvasTexture {
  const r = rem();
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext("2d")!;
  ctx.scale(dpr, dpr);
  // Fond opaque à la couleur exacte du cadre CSS : éclairée, la façade
  // ressortait grise.
  ctx.fillStyle = token("--surface").trim() || "#222";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = token("--line").trim() || "#444";
  ctx.fillRect(0, height - 1, width, 1);
  const dot = 0.25 * r;
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.arc(0.85 * r + dot + i * (2 * dot + 0.35 * r), height / 2, dot, 0, TAU);
    ctx.fill();
  }
  if (host) {
    ctx.font = `${0.75 * r}px ui-monospace, Menlo, monospace`;
    const pillW = Math.min(24 * r, ctx.measureText(host).width + 1.8 * r);
    const pillH = 0.75 * r * 1.6 + 0.3 * r;
    ctx.fillStyle = token("--bg").trim() || "#111";
    ctx.beginPath();
    ctx.roundRect((width - pillW) / 2, (height - pillH) / 2, pillW, pillH, pillH / 2);
    ctx.fill();
    ctx.fillStyle = token("--ink-2").trim() || "#aaa";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(host, width / 2, height / 2 + 0.5);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

const glowMaterial = (): ShaderMaterial =>
  new ShaderMaterial({
    uniforms: { uColor: { value: new Color() }, uOpacity: { value: 0.16 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec2 vUv;
      void main() {
        float d = length((vUv - 0.5) * 2.0);
        gl_FragColor = vec4(uColor, pow(smoothstep(1.0, 0.0, d), 2.2) * uOpacity);
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
  });

// Vitre de l'écran : invisible de face, elle ne renvoie la lumière du studio
// qu'en biais. Un voile constant donnait l'air d'un écran mat en plein soleil.
const sheenMaterial = (): ShaderMaterial =>
  new ShaderMaterial({
    vertexShader: /* glsl */ `
      varying vec3 vNormal;
      varying vec3 vView;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNormal = normalize(normalMatrix * normal);
        vView = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vNormal;
      varying vec3 vView;
      void main() {
        vec3 r = reflect(-vView, normalize(vNormal));
        float band = smoothstep(0.16, 0.0, abs(r.x * 0.75 + r.y * 0.65 - 0.32));
        float fresnel = pow(1.0 - max(dot(normalize(vNormal), vView), 0.0), 4.0);
        gl_FragColor = vec4(vec3(1.0), band * 0.075 + fresnel * 0.5);
      }`,
    transparent: true,
    depthWrite: false,
  });

export function start(): void {
  const html = document.documentElement;
  const stations: Station[] = Array.from(
    document.querySelectorAll<HTMLElement>(".showcase .device")
  ).map((device) => {
    const section = device.closest<HTMLElement>(".showcase");
    return {
      slug: section?.id.replace(/^projet-/, "") ?? "",
      device,
      kind: device.classList.contains("device--phone") ? "phone" : "browser",
      img: device.querySelector("img"),
      video: device.querySelector("video"),
      accent: cssColor(getComputedStyle(section ?? device).getPropertyValue("--accent")),
      cx: 0, cy: 0, w: 0, h: 0,
      poster: null, videoTex: null, bar: null,
    };
  });

  const canvas = document.createElement("canvas");
  canvas.className = "webgl-device";
  canvas.setAttribute("aria-hidden", "true");
  document.body.append(canvas);

  // preserveDrawingBuffer : sans lui, Firefox rend un tampon vide à la copie
  // de l'image figée au départ vers une fiche.
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
  renderer.setClearColor(0x000000, 0);
  const dpr = Math.min(window.devicePixelRatio, 2);
  renderer.setPixelRatio(dpr);

  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.75;
  const key = new DirectionalLight(0xffffff, 0.7);
  key.position.set(-1, 1.5, 2);
  const rimLight = new DirectionalLight(0xffffff, 0.5);
  rimLight.position.set(1.5, -0.5, -2);
  scene.add(key, rimLight);

  const camera = new PerspectiveCamera(FOV, 1, 1, 10);

  // Façade en verre noir pour le téléphone, chrome de fenêtre pour le navigateur.
  const glassBlack = cssColor("#060608");
  const surface = cssColor(token("--surface"), "#222");
  const frontMat = new MeshPhysicalMaterial({
    color: glassBlack.clone(),
    roughness: 0.08,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
  });
  // Aluminium anodisé dans la couleur du projet, comme un boîtier unibody.
  const metalMat = new MeshPhysicalMaterial({ metalness: 0.88, roughness: 0.34 });
  // Verre teinté dans la masse : même couleur que l'aluminium, mais lisse.
  const backGlassMat = new MeshPhysicalMaterial({
    metalness: 0.55,
    roughness: 0.1,
    clearcoat: 1,
    clearcoatRoughness: 0.04,
  });
  const ringMat = new MeshPhysicalMaterial({ metalness: 1, roughness: 0.18 });
  const chromeMat = new MeshPhysicalMaterial({ color: 0xd8d8dc, metalness: 1, roughness: 0.08 });
  // Traitement antireflet : les reflets virent au violet et au vert selon l'angle.
  const lensMat = new MeshPhysicalMaterial({
    color: 0x05070a,
    roughness: 0.04,
    clearcoat: 1,
    iridescence: 1,
    iridescenceIOR: 1.8,
    iridescenceThicknessMaximum: 380,
  });
  const lensCoreMat = new MeshPhysicalMaterial({ color: 0x0b1020, metalness: 0.6, roughness: 0.12 });
  const flashMat = new MeshPhysicalMaterial({ color: 0xbdb5a2, roughness: 0.55, clearcoat: 1 });
  const blackMat = new MeshBasicMaterial({ color: 0x000000 });
  const lidarMat = new MeshPhysicalMaterial({ color: 0x07070a, roughness: 0.15, clearcoat: 1 });
  const screenMat = new MeshBasicMaterial({ toneMapped: false });
  const sheenMat = sheenMaterial();
  const barMat = new MeshBasicMaterial({ transparent: true, toneMapped: false, depthWrite: false });
  const glowMat = glowMaterial();

  const device = new Group();
  const body = new Mesh(undefined, [frontMat, metalMat]);
  const back = new Mesh(undefined, metalMat);
  const screen = new Mesh(undefined, screenMat);
  const sheen = new Mesh(undefined, sheenMat);
  const bar = new Mesh(new PlaneGeometry(1, 1), barMat);
  sheen.renderOrder = 2;
  bar.renderOrder = 2;
  const phoneBits = new Group();
  const buttons = new Group();
  phoneBits.add(buttons);
  device.add(body, back, screen, sheen, bar, phoneBits);
  const glow = new Mesh(new PlaneGeometry(1, 1), glowMat);
  glow.renderOrder = -1;
  scene.add(glow, device);

  // Détails propres au téléphone, construits une fois à sa taille : pendant
  // la métamorphose en navigateur, ils rentrent dans le boîtier.
  let phoneSize = { w: 0, h: 0 };
  const buildPhoneBits = (spec: Spec): void => {
    for (const child of [...phoneBits.children, ...buttons.children]) {
      if (child === buttons) continue;
      (child as Mesh).geometry.dispose();
      child.removeFromParent();
    }
    const { w: W, h: H, depth: D, rim, radius } = spec;
    phoneSize = { w: W, h: H };
    const backZ = -D / 2 - 0.5;
    const add = (geometry: BufferGeometry, material: Material, x: number, y: number, z: number, parent = phoneBits): Mesh => {
      const mesh = new Mesh(geometry, material);
      mesh.position.set(x, y, z);
      parent.add(mesh);
      return mesh;
    };
    // Vu de dos, l'axe x est inversé : le bloc photo est en haut à gauche.
    const fromBack = (bx: number): number => -bx;

    const plateauH = 0.255 * H;
    const plateauD = 0.024 * W;
    const plateauY = H / 2 - rim - plateauH / 2;
    const plateau = new ExtrudeGeometry(roundedRect(W - 2 * rim - 2, plateauH, radius - rim - 1, 0.16 * W), {
      depth: plateauD * 0.4,
      bevelEnabled: true,
      bevelThickness: plateauD * 0.3,
      bevelSize: plateauD * 0.3,
      bevelOffset: -plateauD * 0.3,
      bevelSegments: 4,
      curveSegments: 32,
    });
    plateau.rotateY(Math.PI);
    add(plateau, metalMat, 0, plateauY, backZ - plateauD * 0.3);
    const plateauZ = backZ - plateauD;

    const R = 0.103 * W;
    const lensH = 0.032 * W;
    const col = -W / 2 + rim + 0.2 * W;
    const lenses: [number, number][] = [
      [col, plateauY + 0.1205 * W],
      [col, plateauY - 0.1205 * W],
      [col + 0.215 * W, plateauY],
    ];
    for (const [bx, by] of lenses) {
      const x = fromBack(bx);
      const tube = new CylinderGeometry(R, R, lensH, 64, 1, true);
      tube.rotateX(Math.PI / 2);
      add(tube, ringMat, x, by, plateauZ - lensH / 2);
      const top = plateauZ - lensH;
      const face = (geometry: BufferGeometry, material: Material, z: number): void => {
        geometry.rotateY(Math.PI);
        add(geometry, material, x, by, z);
      };
      face(new RingGeometry(R * 0.84, R, 64), ringMat, top);
      face(new RingGeometry(R * 0.78, R * 0.84, 64), chromeMat, top + 0.3);
      face(new CircleGeometry(R * 0.78, 64), lensMat, top + 0.8);
      face(new CircleGeometry(R * 0.36, 48), lensCoreMat, top + 0.7);
    }
    const sideX = W / 2 - rim - 0.12 * W;
    const disc = (r: number, material: Material, bx: number, by: number): void => {
      const geometry = new CircleGeometry(r, 48);
      geometry.rotateY(Math.PI);
      add(geometry, material, fromBack(bx), by, plateauZ - 0.2);
    };
    disc(0.036 * W, flashMat, sideX, plateauY + 0.1 * W);
    disc(0.033 * W, lidarMat, sideX, plateauY - 0.1 * W);
    disc(0.009 * W, blackMat, sideX - 0.1 * W, plateauY + 0.16 * W);

    // Fenêtre de verre MagSafe, sous le plateau.
    const inset = rim + 0.06 * W;
    const winTop = plateauY - plateauH / 2 - 0.05 * W;
    const winBottom = -H / 2 + inset;
    const win = new ShapeGeometry(roundedRect(W - 2 * inset, winTop - winBottom, 0.08 * W, 0.12 * W), 32);
    win.rotateY(Math.PI);
    add(win, backGlassMat, 0, (winTop + winBottom) / 2, backZ - 0.3);

    // Dynamic Island, aux proportions d'un iPhone (126 × 37 pt sur 393).
    const sw = W - 2 * spec.padSide;
    const islandW = 0.32 * sw;
    const islandH = 0.094 * sw;
    const island = new ShapeGeometry(roundedRect(islandW, islandH, islandH / 2, islandH / 2), 32);
    add(island, blackMat, 0, H / 2 - spec.padTop - 0.028 * sw - islandH / 2, D / 2 + 0.7);

    // Boutons : action et volume à gauche, côté et Camera Control à droite.
    const knob = 0.013 * W;
    const thick = D * 0.36;
    const button = (side: -1 | 1, fromTop: number, length: number, material: Material = metalMat): void => {
      const geometry = new RoundedBoxGeometry(knob * 2, length * H, thick, 3, Math.min(knob, thick / 2) * 0.9);
      add(geometry, material, side * (W / 2 - knob * 0.4), H / 2 - fromTop * H - (length * H) / 2, 0, buttons);
    };
    button(-1, 0.2, 0.05);
    button(-1, 0.285, 0.075);
    button(-1, 0.38, 0.075);
    button(1, 0.27, 0.115);
    button(1, 0.56, 0.12, lidarMat);
  };

  let geometryKey = "";
  const rebuild = (spec: Spec): void => {
    const k = [spec.w, spec.h, spec.depth, spec.radius, spec.padTop, spec.screenTop]
      .map((v) => v.toFixed(1))
      .join();
    if (k === geometryKey) return;
    geometryKey = k;
    for (const mesh of [body, screen, back]) mesh.geometry?.dispose();

    const edge = spec.depth * 0.34;
    const slab = new ExtrudeGeometry(roundedRect(spec.w, spec.h, spec.radius, spec.radius), {
      depth: spec.depth - 2 * edge,
      bevelEnabled: true,
      bevelThickness: edge,
      bevelSize: spec.rim,
      bevelOffset: -spec.rim,
      bevelSegments: 6,
      curveSegments: 32,
    });
    slab.translate(0, 0, -(spec.depth - 2 * edge) / 2);
    body.geometry = slab;

    const rear = new ShapeGeometry(
      roundedRect(spec.w - 2 * spec.rim, spec.h - 2 * spec.rim, spec.radius - spec.rim, spec.radius - spec.rim),
      32
    );
    rear.rotateY(Math.PI);
    rear.translate(0, 0, -spec.depth / 2 - 0.5);
    back.geometry = rear;

    const sw = spec.w - 2 * spec.padSide;
    const sh = spec.h - spec.padTop - spec.padBottom;
    const face = new ShapeGeometry(roundedRect(sw, sh, spec.screenTop, spec.screenBottom), 32);
    planarUV(face, sw, sh, (1 - spec.bar) * STATUS_BAR * sw);
    face.translate(0, (spec.padBottom - spec.padTop) / 2, spec.depth / 2 + 0.4);
    screen.geometry = face;
    sheen.geometry = face;

    const barH = spec.padTop - 1;
    bar.scale.set(spec.w - 2 * spec.rim, barH, 1);
    bar.position.set(0, spec.h / 2 - barH / 2, spec.depth / 2 + 0.45);
  };

  const textureFor = (s: Station): Texture | null => {
    if (s.video && s.videoTex && s.video.classList.contains("is-playing") && s.video.readyState >= 2) {
      return s.videoTex;
    }
    if (!s.poster && s.img?.complete && s.img.naturalWidth > 0) {
      s.poster = new Texture(s.img);
      s.poster.colorSpace = SRGBColorSpace;
      // Sans mipmaps : l'écran est affiché presque à sa taille réelle, et le
      // niveau inférieur adoucissait tout le texte de la capture.
      s.poster.generateMipmaps = false;
      s.poster.minFilter = LinearFilter;
      s.poster.needsUpdate = true;
    }
    return s.poster;
  };

  for (const s of stations) {
    if (s.video) {
      s.videoTex = new VideoTexture(s.video);
      s.videoTex.colorSpace = SRGBColorSpace;
    }
  }

  let vw = 0;
  let vh = 0;
  let dirty = true;
  let active = false;

  const measure = (): void => {
    vw = window.innerWidth;
    vh = window.innerHeight;
    renderer.setSize(vw, vh, false);
    camera.aspect = vw / vh;
    const distance = vh / 2 / Math.tan(MathUtils.degToRad(FOV / 2));
    camera.position.set(0, 0, distance);
    camera.near = distance / 10;
    camera.far = distance * 4;
    camera.updateProjectionMatrix();
    for (const s of stations) {
      const r = s.device.getBoundingClientRect();
      s.cx = r.left + r.width / 2 + window.scrollX;
      s.cy = r.top + r.height / 2 + window.scrollY;
      s.w = r.width;
      s.h = r.height;
      const host = s.device.querySelector(".device-url")?.textContent ?? "";
      s.bar?.dispose();
      s.bar = s.kind === "browser" ? barTexture(host, r.width - 3, 2.25 * rem(), dpr) : null;
    }
    const phone = stations.find((s) => s.kind === "phone");
    if (phone && (phone.w !== phoneSize.w || phone.h !== phoneSize.h)) {
      buildPhoneBits(specFor("phone", phone.w, phone.h));
    }
    geometryKey = "";
    dirty = true;
  };

  const pointer = { x: -1e4, y: -1e4 };
  const tilt = { x: 0, y: 0 };
  window.addEventListener(
    "pointermove",
    (event) => {
      pointer.x = event.clientX;
      pointer.y = event.clientY;
    },
    { passive: true }
  );
  document.addEventListener("pointerleave", () => {
    pointer.x = pointer.y = -1e4;
  });

  let shown: Station = stations[0]!;

  const update = (): boolean => {
    const centre = window.scrollY + vh / 2;
    const offsets = stations.map((s) => s.cy - centre);
    const last = stations.length - 1;

    let from = stations[0]!;
    let to = from;
    let travel = 0;
    let sx: number;
    let sy: number;
    let rx = 0;
    let ry = 0;
    let rz = 0;
    let lift = 0;

    if (offsets[0]! >= 0) {
      // Arrivée depuis le hero : l'écran monte avec sa section, couché vers
      // l'arrière, et se redresse en atteignant le centre.
      const k = Math.min(1, offsets[0]! / vh);
      sx = from.cx - window.scrollX;
      sy = vh / 2 + offsets[0]!;
      rx = -0.9 * k * k;
      ry = (from.cx > vw / 2 ? -0.5 : 0.5) * k;
    } else if (offsets[last]! <= 0) {
      from = to = stations[last]!;
      const k = Math.min(1, -offsets[last]! / vh);
      sx = from.cx - window.scrollX;
      sy = vh / 2 + offsets[last]!;
      rx = 0.6 * k * k;
    } else {
      let i = 0;
      while (offsets[i + 1]! <= 0) i++;
      from = stations[i]!;
      to = stations[i + 1]!;
      const t = -offsets[i]! / (offsets[i + 1]! - offsets[i]!);
      travel = smoothstep(0.18, 0.82, t);
      const dir = Math.sign(to.cx - from.cx) || 1;
      sx = MathUtils.lerp(from.cx, to.cx, travel) - window.scrollX;
      // Linéaire en t : les deux sections défilent, l'écran reste au centre.
      sy = vh / 2;
      const arc = Math.sin(travel * Math.PI);
      ry = dir * travel * TAU;
      rz = -dir * 0.18 * arc;
      rx = 0.12 * arc;
      lift = -0.45 * vh * arc;
    }

    // Les dimensions changent pendant que l'appareil montre son dos.
    const morph = smoothstep(0.3, 0.7, travel);
    const spec = lerpSpec(specFor(from.kind, from.w, from.h), specFor(to.kind, to.w, to.h), morph);
    rebuild(spec);

    // L'écran change pendant qu'il montre son dos : la permutation ne se voit jamais.
    shown = travel < 0.5 ? from : to;
    const map = textureFor(shown);
    if (screenMat.map !== map) {
      screenMat.map = map;
      screenMat.color.copy(map ? new Color(0xffffff) : cssColor(token("--bg"), "#111"));
      screenMat.needsUpdate = true;
    }
    const barTex = shown.bar ?? from.bar ?? to.bar;
    if (barMat.map !== barTex) {
      barMat.map = barTex;
      barMat.needsUpdate = true;
    }
    barMat.opacity = spec.bar;
    bar.visible = spec.bar > 0.01 && barTex !== null;

    frontMat.color.copy(glassBlack).lerp(surface, spec.bar);
    frontMat.roughness = MathUtils.lerp(0.08, 0.45, spec.bar);
    const accent = from.accent.clone().lerp(to.accent, travel);
    metalMat.color.copy(accent).multiplyScalar(0.82);
    ringMat.color.copy(accent).multiplyScalar(0.55);
    backGlassMat.color.copy(accent).multiplyScalar(0.7);
    glowMat.uniforms.uColor!.value.copy(accent);

    // Le bloc photo rentre dans le dos dès le début de la métamorphose, avant
    // que le boîtier ne s'élargisse assez pour le déformer.
    const phone = 1 - smoothstep(0, 0.3, spec.bar);
    phoneBits.visible = phone > 0.02 && phoneSize.w > 0;
    if (phoneSize.w > 0) {
      phoneBits.scale.set(spec.w / phoneSize.w, spec.h / phoneSize.h, Math.max(phone, 0.001));
      buttons.scale.x = Math.max(phone, 0.001);
    }

    // Bascule au survol, sur le modèle des cadres CSS.
    const over =
      travel === 0 && Math.abs(pointer.x - sx) < spec.w / 2 && Math.abs(pointer.y - sy) < spec.h / 2;
    const ampX = MathUtils.lerp(16, 9, spec.bar);
    const ampY = MathUtils.lerp(26, 12, spec.bar);
    tilt.x = MathUtils.lerp(tilt.x, over ? MathUtils.degToRad(((pointer.y - sy) / spec.h) * ampX) : 0, 0.1);
    tilt.y = MathUtils.lerp(tilt.y, over ? MathUtils.degToRad(((pointer.x - sx) / spec.w) * ampY) : 0, 0.1);

    device.position.set(sx - vw / 2, vh / 2 - sy, lift);
    device.rotation.set(rx + tilt.x, ry + tilt.y, rz);
    glow.position.set(sx - vw / 2, vh / 2 - sy, lift - spec.depth * 4);
    glow.scale.set(spec.w * 1.9 + spec.h * 0.25, spec.h * 1.45, 1);

    const visible = sy + spec.h > -vh * 0.2 && sy - spec.h < vh * 1.2;
    device.visible = glow.visible = visible;
    return visible;
  };

  const frame = (): void => {
    requestAnimationFrame(frame);
    if (!active || document.hidden) return;
    const visible = update();
    if (!visible && !dirty) return;
    dirty = false;
    renderer.render(scene, camera);
  };

  const enable = (): void => {
    measure();
    active = true;
    html.classList.add("has-3d");
  };

  // Départ vers une fiche : l'appareil tel qu'il est à l'instant du clic est
  // figé dans une image qui porte le nom de transition de l'écran, et la fiche
  // le reçoit exactement, même en pleine rotation. Firefox ne met aucun canvas
  // dans ses captures de transition (WebGL ou 2D) : il faut une vraie image,
  // décodée avant de lancer la navigation.
  let still: HTMLImageElement | null = null;

  const freeze = async (slug: string): Promise<void> => {
    update();
    renderer.render(scene, camera);
    const box = new Box3().setFromObject(device);
    const xs: number[] = [];
    const ys: number[] = [];
    for (const x of [box.min.x, box.max.x])
      for (const y of [box.min.y, box.max.y])
        for (const z of [box.min.z, box.max.z]) {
          const p = new Vector3(x, y, z).project(camera);
          xs.push(((p.x + 1) / 2) * vw);
          ys.push(((1 - p.y) / 2) * vh);
        }
    const left = Math.max(0, Math.floor(Math.min(...xs)) - 2);
    const top = Math.max(0, Math.floor(Math.min(...ys)) - 2);
    const width = Math.min(vw, Math.ceil(Math.max(...xs)) + 2) - left;
    const height = Math.min(vh, Math.ceil(Math.max(...ys)) + 2) - top;
    if (width <= 0 || height <= 0) return;

    const crop = document.createElement("canvas");
    crop.width = Math.round(width * dpr);
    crop.height = Math.round(height * dpr);
    crop.getContext("2d")?.drawImage(canvas, left * dpr, top * dpr, crop.width, crop.height, 0, 0, crop.width, crop.height);
    const blob = await new Promise<Blob | null>((resolve) => crop.toBlob(resolve));
    if (!blob) return;

    still = new Image();
    still.alt = "";
    still.src = URL.createObjectURL(blob);
    Object.assign(still.style, {
      position: "fixed",
      left: `${left}px`,
      top: `${top}px`,
      width: `${width}px`,
      height: `${height}px`,
      zIndex: "2",
      pointerEvents: "none",
      viewTransitionName: `ecran-${slug}`,
    });
    await still.decode().catch(() => undefined);
    document.body.append(still);
    for (const s of stations) if (s.slug === slug) s.device.style.viewTransitionName = "none";
    html.classList.add("vt-leaving");
    active = false;
  };

  const thaw = (): void => {
    if (still) URL.revokeObjectURL(still.src);
    still?.remove();
    still = null;
    for (const s of stations) s.device.style.viewTransitionName = `ecran-${s.slug}`;
    html.classList.remove("vt-leaving");
  };

  document.addEventListener("click", (event) => {
    const link = (event.target as Element | null)?.closest<HTMLAnchorElement>('a[href^="/projets/"]');
    if (
      !link ||
      !active ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      link.target
    ) {
      return;
    }
    const slug = new URL(link.href).pathname.split("/")[2] ?? "";
    if (!stations.some((s) => s.slug === slug)) return;
    event.preventDefault();
    void freeze(slug).finally(() => location.assign(link.href));
  });

  window.addEventListener("pageswap", () => {
    if (!still) html.classList.remove("has-3d");
    active = false;
  });
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    thaw();
    enable();
  });

  let resizeTimer = 0;
  window.addEventListener("resize", () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(measure, 120);
  });
  document.fonts?.ready.then(() => {
    if (active) measure();
  });

  // Attendre la fin d'une éventuelle transition d'arrivée : pendant qu'elle
  // joue, la page montre les cadres CSS, qui portent les noms de transition.
  const arrivals = html
    .getAnimations({ subtree: true })
    .filter((a) => (a.effect as KeyframeEffect | null)?.pseudoElement?.startsWith("::view-transition"))
    .map((a) => a.finished.catch(() => undefined));
  void Promise.all(arrivals).then(() => {
    enable();
    requestAnimationFrame(frame);
  });
}
