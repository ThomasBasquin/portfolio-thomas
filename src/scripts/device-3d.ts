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
  Vector2,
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
  /** Seul le halo derrière l'appareil prend la couleur du projet. */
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
  /** Haut de l'écran réservé : barre d'état du téléphone, barre du navigateur. */
  top: number;
  /** 0 pour le téléphone, 1 pour le moniteur. */
  monitor: number;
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
    const sw = w - 2 * pad;
    const screen = 0.12136 * sw;
    return {
      w, h, depth: 0.115 * w, radius: screen + pad, rim: 0.014 * w,
      padSide: pad, padTop: pad, padBottom: pad,
      screenTop: screen, screenBottom: screen, top: STATUS_BAR * sw, monitor: 0,
    };
  }
  // Bordure de 1,5 px et marge de 1,9 % de la largeur, comme .device--browser.
  const bezel = 1.5 + 0.019 * w;
  return {
    w, h, depth: 0.045 * w, radius: 0.85 * r, rim: 1.5,
    padSide: bezel, padTop: bezel, padBottom: bezel,
    screenTop: 3, screenBottom: 3, top: 2.25 * r, monitor: 1,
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

function planarUV(geometry: BufferGeometry, w: number, h: number): void {
  const pos = geometry.getAttribute("position");
  const uv = geometry.getAttribute("uv");
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / w + 0.5, pos.getY(i) / h + 0.5);
  uv.needsUpdate = true;
}

// Poire croquée, centrée, haute d'une unité : corps en deux lobes, morsure
// sur le flanc droit, queue et feuille séparées comme sur un logo.
function pearShapes(): Shape[] {
  const outline = new Shape();
  outline.moveTo(0, -0.5);
  outline.bezierCurveTo(0.21, -0.5, 0.34, -0.37, 0.34, -0.19);
  outline.bezierCurveTo(0.34, -0.02, 0.21, 0.07, 0.17, 0.2);
  outline.bezierCurveTo(0.14, 0.31, 0.08, 0.37, 0, 0.37);
  outline.bezierCurveTo(-0.08, 0.37, -0.14, 0.31, -0.17, 0.2);
  outline.bezierCurveTo(-0.21, 0.07, -0.34, -0.02, -0.34, -0.19);
  outline.bezierCurveTo(-0.34, -0.37, -0.21, -0.5, 0, -0.5);
  const points = outline.getPoints(48);

  const bite = new Vector2(0.37, -0.06);
  const r = 0.135;
  const inside = (p: Vector2): boolean => p.distanceTo(bite) < r;
  const first = points.findIndex(inside);
  let last = first;
  while (last + 1 < points.length && inside(points[last + 1]!)) last++;
  const a = points[first - 1]!;
  const b = points[last + 1]!;
  let from = Math.atan2(a.y - bite.y, a.x - bite.x);
  let to = Math.atan2(b.y - bite.y, b.x - bite.x);
  // Le contour tourne dans le sens direct : l'arc de la morsure passe par
  // l'intérieur du fruit, côté gauche du cercle.
  if (to > from) to -= Math.PI * 2;
  const arc: Vector2[] = [];
  for (let i = 0; i <= 16; i++) {
    const t = from + ((to - from) * i) / 16;
    arc.push(new Vector2(bite.x + r * Math.cos(t), bite.y + r * Math.sin(t)));
  }
  const body = new Shape([...points.slice(0, first), ...arc, ...points.slice(last + 1)]);

  const stem = new Shape();
  stem.moveTo(-0.012, 0.35);
  stem.bezierCurveTo(-0.01, 0.42, 0.0, 0.47, 0.03, 0.51);
  stem.lineTo(0.055, 0.495);
  stem.bezierCurveTo(0.03, 0.46, 0.022, 0.41, 0.022, 0.35);
  stem.closePath();

  const leaf = new Shape();
  leaf.moveTo(0.05, 0.43);
  leaf.bezierCurveTo(0.08, 0.53, 0.17, 0.57, 0.25, 0.56);
  leaf.bezierCurveTo(0.23, 0.47, 0.14, 0.41, 0.05, 0.43);
  return [body, stem, leaf];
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

// La capture se place dans le fragment, pas dans les UV : une ShapeGeometry
// relie le haut et le bas de l'écran par de longs triangles, et des UV
// bornées par sommet y étiraient tout le haut de l'image. Les captures n'ont
// pas de barre d'état : elles commencent sous la bande du haut, qui prend la
// couleur des bords de leur première ligne, comme sur un iPhone.
const screenMaterial = (): ShaderMaterial =>
  new ShaderMaterial({
    uniforms: {
      map: { value: null },
      hasMap: { value: 0 },
      bg: { value: new Vector3() },
      size: { value: new Vector2(1, 1) },
      top: { value: 0 },
      fade: { value: 0 },
      texAspect: { value: 1 },
      texel: { value: 0.001 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D map;
      uniform float hasMap;
      uniform vec3 bg;
      uniform vec2 size;
      uniform float top;
      uniform float fade;
      uniform float texAspect;
      uniform float texel;
      varying vec2 vUv;
      void main() {
        float fromTop = (1.0 - vUv.y) * size.y;
        vec2 uv = vec2(vUv.x, 1.0 - (fromTop - top) / (size.x * texAspect));
        // Quatre prises par pixel : la capture est réduite d'environ un tiers,
        // et une seule prise sans mipmaps hachait le petit texte.
        vec2 dx = dFdx(uv) * 0.25;
        vec2 dy = dFdy(uv) * 0.25;
        vec3 color = bg;
        if (hasMap > 0.5) {
          float y = 1.0 - 2.0 * texel;
          vec3 status = 0.25 * (
            texture2D(map, vec2(0.012, y)).rgb + texture2D(map, vec2(0.03, y)).rgb +
            texture2D(map, vec2(0.97, y)).rgb + texture2D(map, vec2(0.988, y)).rgb);
          // Bord de défilement façon iOS 26 : sous la barre d'état, le contenu
          // se floute et s'éclaircit progressivement ; dans la moitié basse de
          // la barre, sa première ligne, très floutée, prolonge le dégradé
          // jusqu'à la couleur unie autour de la Dynamic Island.
          float edge = 0.0;
          vec3 smear = status;
          if (fade > 0.5) {
            smear = vec3(0.0);
            for (int i = 0; i < 21; i++) {
              float w = float(i) / 20.0 - 0.5;
              smear += texture2D(map, vec2(clamp(vUv.x + w * 0.32, 0.0, 1.0), 1.0 - 6.0 * texel)).rgb;
            }
            smear /= 21.0;
          }
          if (fromTop < top) {
            float k = fade > 0.5 ? smoothstep(top * 0.35, top, fromTop) : 0.0;
            color = mix(status, smear, k * k);
          } else if (uv.y >= 0.0) {
            color = 0.25 * (
              texture2D(map, uv + dx + dy).rgb + texture2D(map, uv + dx - dy).rgb +
              texture2D(map, uv - dx + dy).rgb + texture2D(map, uv - dx - dy).rgb);
            if (fade > 0.5) {
              float t = clamp((fromTop - top) / fade, 0.0, 1.0);
              edge = (1.0 - t) * (1.0 - t) * (1.0 - t);
              if (edge > 0.01) {
                vec3 blur = vec3(0.0);
                for (int i = 0; i < 6; i++) {
                  float o = (float(i) - 2.5) * edge * 0.014;
                  blur += texture2D(map, vec2(uv.x + o, uv.y + o * 0.5)).rgb;
                }
                color = mix(color, blur / 6.0, edge);
                color = mix(color, smear, edge * 0.85);
              }
            }
          }
        }
        // Textures et sortie restent en sRGB, sans conversion : c'est le seul
        // réglage qui rend les mêmes couleurs que les cadres CSS.
        gl_FragColor = vec4(color, 1.0);
      }`,
  });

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

  // Une seule finition du premier au dernier projet : façade en verre noir,
  // titane noir.
  const frontMat = new MeshPhysicalMaterial({
    color: cssColor(token("--glass-black"), "#060608"),
    roughness: 0.08,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
  });
  // Titane noir, d'après un iPhone Pro réel : cadre brossé à peine plus clair
  // que le dos en verre dépoli, bloc photo en verre brillant plus sombre.
  const metalMat = new MeshPhysicalMaterial({ color: 0x3a3b3e, metalness: 0.85, roughness: 0.34 });
  // Grandes faces planes du pied : plus mates, sans quoi elles renvoient le
  // studio en aplat blanc.
  const standMat = new MeshPhysicalMaterial({ color: 0x3a3b3e, metalness: 0.8, roughness: 0.58 });
  const backMat = new MeshPhysicalMaterial({
    color: 0x101113,
    roughness: 0.62,
    specularIntensity: 0.55,
  });
  const backGlass = backMat.color.clone();
  const bumpMat = new MeshPhysicalMaterial({
    color: 0x161719,
    roughness: 0.14,
    clearcoat: 1,
    clearcoatRoughness: 0.05,
  });
  // Bagues en métal anodisé noir.
  const ringMat = new MeshPhysicalMaterial({ color: 0x101113, metalness: 0.7, roughness: 0.36 });
  // Verre presque noir : traitement antireflet, un reflet violet à peine
  // perceptible selon l'angle.
  const lensMat = new MeshPhysicalMaterial({
    color: 0x010102,
    roughness: 0.06,
    specularIntensity: 0.5,
    clearcoat: 0.6,
    iridescence: 0.12,
    iridescenceIOR: 1.8,
    iridescenceThicknessMaximum: 380,
  });
  const flashMat = new MeshPhysicalMaterial({ color: 0xd6d2c6, roughness: 0.3, clearcoat: 1, transmission: 0 });
  const blackMat = new MeshBasicMaterial({ color: 0x000000 });
  const lidarMat = new MeshPhysicalMaterial({ color: 0x040405, roughness: 0.4, specularIntensity: 0.5 });
  // Logo poli sur le verre dépoli : sombre de face, il ne brille qu'en biais.
  const logoMat = new MeshPhysicalMaterial({ color: 0x2c2d30, metalness: 0.9, roughness: 0.14 });
  const buttonMat = new MeshPhysicalMaterial({ color: 0x1a1b1d, roughness: 0.25, clearcoat: 1 });
  const screenMat = screenMaterial();
  const bg = cssColor(token("--bg"), "#111").getRGB({ r: 0, g: 0, b: 0 }, SRGBColorSpace);
  screenMat.uniforms.bg!.value.set(bg.r, bg.g, bg.b);
  const sheenMat = sheenMaterial();
  const barMat = new MeshBasicMaterial({ transparent: true, toneMapped: false, depthWrite: false });
  const glowMat = glowMaterial();

  const device = new Group();
  const body = new Mesh(undefined, [frontMat, metalMat]);
  const back = new Mesh(undefined, backMat);
  const screen = new Mesh(undefined, screenMat);
  const sheen = new Mesh(undefined, sheenMat);
  const bar = new Mesh(new PlaneGeometry(1, 1), barMat);
  sheen.renderOrder = 2;
  // La vitre partage la géométrie de l'écran : posée dans le même plan, le GPU
  // la gardait ou la rejetait par carreaux dès que l'appareil passait de
  // profil. Décalée devant l'écran, elle ne lui dispute plus la profondeur.
  sheen.position.z = 0.6;
  bar.renderOrder = 2;
  const phoneBits = new Group();
  const buttons = new Group();
  phoneBits.add(buttons);
  const monitorBits = new Group();
  device.add(body, back, screen, sheen, bar, phoneBits, monitorBits);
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

    // Bloc photo carré en haut à gauche (vu de dos), relevé, aux coins très
    // arrondis. Repères mesurés en largeur d'appareil depuis son coin.
    const S = 0.495 * W;
    const margin = 0.043 * W;
    const bumpD = 0.02 * W;
    const left = -W / 2 + margin;
    const top0 = H / 2 - margin;
    const at = (u: number, v: number): [number, number] => [left + u * W, top0 - v * W];
    const bump = new ExtrudeGeometry(roundedRect(S, S, 0.1 * W, 0.1 * W), {
      depth: bumpD * 0.3,
      bevelEnabled: true,
      bevelThickness: bumpD * 0.35,
      bevelSize: bumpD * 0.35,
      bevelOffset: -bumpD * 0.35,
      bevelSegments: 5,
      curveSegments: 40,
    });
    bump.rotateY(Math.PI);
    const [bcx, bcy] = at(S / W / 2, S / W / 2);
    add(bump, bumpMat, fromBack(bcx), bcy, backZ - bumpD * 0.35);
    const bumpZ = backZ - bumpD;

    const R = 0.1 * W;
    const lensH = 0.03 * W;
    const lenses: [number, number][] = [at(0.13, 0.13), at(0.13, 0.365), at(0.345, 0.248)];
    for (const [bx, by] of lenses) {
      const x = fromBack(bx);
      const tube = new CylinderGeometry(R, R * 1.04, lensH, 64, 1, true);
      tube.rotateX(Math.PI / 2);
      add(tube, ringMat, x, by, bumpZ - lensH / 2);
      const top = bumpZ - lensH;
      const face = (geometry: BufferGeometry, material: Material, z: number): void => {
        geometry.rotateY(Math.PI);
        add(geometry, material, x, by, z);
      };
      // Bague et verre seulement : un liseré clair et un cœur posé devant le
      // verre découpaient l'objectif en anneaux trop visibles.
      face(new RingGeometry(R * 0.84, R, 64), ringMat, top);
      face(new CircleGeometry(R * 0.84, 64), lensMat, top + 0.6);
    }
    const disc = (r: number, material: Material, [bx, by]: [number, number], z = bumpZ - 0.2): void => {
      const geometry = new CircleGeometry(r, 48);
      geometry.rotateY(Math.PI);
      add(geometry, material, fromBack(bx), by, z);
    };
    disc(0.042 * W, ringMat, at(0.375, 0.088), bumpZ - 0.15);
    disc(0.034 * W, flashMat, at(0.375, 0.088));
    disc(0.034 * W, lidarMat, at(0.375, 0.41));
    disc(0.008 * W, blackMat, at(0.25, 0.045));

    const logoSize = 0.27 * W;
    const logo = new ShapeGeometry(pearShapes(), 24);
    logo.scale(logoSize, logoSize, 1);
    logo.rotateY(Math.PI);
    add(logo, logoMat, 0, 0, backZ - 0.15);

    // Dynamic Island, aux proportions d'un iPhone (126 × 37 pt sur 393).
    const sw = W - 2 * spec.padSide;
    const islandW = 0.32 * sw;
    const islandH = 0.094 * sw;
    const island = new ShapeGeometry(roundedRect(islandW, islandH, islandH / 2, islandH / 2), 32);
    add(island, blackMat, 0, H / 2 - spec.padTop - 0.028 * sw - islandH / 2, D / 2 + 0.7);

    // Boutons en relief : action et volume à gauche, bouton latéral à droite.
    const knob = 0.013 * W;
    const thick = D * 0.36;
    const button = (side: -1 | 1, fromTop: number, length: number, material: Material = metalMat): void => {
      const geometry = new RoundedBoxGeometry(knob * 2, length * H, thick, 3, Math.min(knob, thick / 2) * 0.9);
      add(geometry, material, side * (W / 2 - knob * 0.4), H / 2 - fromTop * H - (length * H) / 2, 0, buttons);
    };
    button(-1, 0.19, 0.047);
    button(-1, 0.27, 0.07);
    button(-1, 0.36, 0.07);
    button(1, 0.255, 0.108);

    // Camera Control : une surface tactile plate en saphir, à fleur de la
    // tranche dans un fin cerclage, rien qui dépasse.
    const control = (width: number, length: number, material: Material, lift: number): void => {
      const geometry = new ShapeGeometry(roundedRect(width, length, width / 2, width / 2), 24);
      geometry.rotateY(Math.PI / 2);
      add(geometry, material, W / 2 + lift, H / 2 - 0.64 * H - 0.0565 * H, 0, buttons);
    };
    control(D * 0.46, 0.113 * H + D * 0.08, metalMat, 0.25);
    control(D * 0.38, 0.113 * H, buttonMat, 0.35);
  };

  // Pied d'un écran externe d'Apple : une tôle d'aluminium pliée, accrochée
  // au dos par une charnière, inclinée vers l'arrière jusqu'à la table puis
  // repliée vers l'avant en socle. Il sort du dos pendant la métamorphose.
  let monitorSize = { w: 0, h: 0 };
  const buildMonitorBits = (spec: Spec): void => {
    for (const child of [...monitorBits.children]) {
      (child as Mesh).geometry.dispose();
      child.removeFromParent();
    }
    const { w: W, h: H, depth: D } = spec;
    monitorSize = { w: W, h: H };
    const sheet = 0.011 * W;
    const armW = 0.3 * W;
    // Même hauteur que le pied CSS : 19 % de la largeur sous l'écran.
    const floorY = -H / 2 - 0.19 * W;
    const backZ = -D / 2;
    const hinge = { y: -0.12 * H, z: backZ - 0.024 * W };
    const heel = { y: floorY + sheet, z: backZ - 0.2 * W };
    const toeZ = D / 2 + 0.01 * W;
    const add = (geometry: BufferGeometry, x: number, y: number, z: number, rx = 0): Mesh => {
      const mesh = new Mesh(geometry, standMat);
      mesh.position.set(x, y, z);
      mesh.rotation.x = rx;
      monitorBits.add(mesh);
      return mesh;
    };

    const barrel = new CylinderGeometry(0.024 * W, 0.024 * W, armW, 40);
    barrel.rotateZ(Math.PI / 2);
    add(barrel, 0, hinge.y, hinge.z);
    const mount = new RoundedBoxGeometry(armW * 0.92, 0.1 * H, 0.03 * W, 3, 0.008 * W);
    add(mount, 0, hinge.y + 0.02 * H, backZ - 0.012 * W);

    const dy = heel.y - hinge.y;
    const dz = heel.z - hinge.z;
    const arm = new RoundedBoxGeometry(armW, Math.hypot(dy, dz), sheet, 3, sheet * 0.45);
    add(arm, 0, (hinge.y + heel.y) / 2, (hinge.z + heel.z) / 2, Math.atan2(dz, dy));

    const footLength = toeZ - heel.z + sheet;
    const foot = new RoundedBoxGeometry(armW, sheet, footLength, 3, sheet * 0.45);
    add(foot, 0, floorY + sheet / 2, (toeZ + heel.z) / 2);
  };

  let geometryKey = "";
  const rebuild = (spec: Spec): void => {
    const k = [spec.w, spec.h, spec.depth, spec.radius, spec.padTop, spec.screenTop, spec.top, spec.monitor * 100]
      .map((v) => v.toFixed(1))
      .join();
    if (k === geometryKey) return;
    geometryKey = k;
    for (const mesh of [body, screen, back]) mesh.geometry?.dispose();

    // Tranche arrondie du téléphone, flancs droits à peine chanfreinés du moniteur.
    const edge = spec.depth * MathUtils.lerp(0.34, 0.14, spec.monitor);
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
    planarUV(face, sw, sh);
    const screenY = (spec.padBottom - spec.padTop) / 2;
    face.translate(0, screenY, spec.depth / 2 + 0.4);
    screen.geometry = face;
    sheen.geometry = face;
    screenMat.uniforms.size!.value.set(sw, sh);
    screenMat.uniforms.top!.value = spec.top;
    screenMat.uniforms.fade!.value = 0.09 * sw * (1 - spec.monitor);

    bar.scale.set(sw, spec.top, 1);
    bar.position.set(0, screenY + sh / 2 - spec.top / 2, spec.depth / 2 + 0.45);
  };

  // L'image figée au départ vers une fiche montre l'affiche, comme le cadre
  // de la fiche à son arrivée : la vidéo en cours aurait laissé deux écrans
  // différents se fondre l'un dans l'autre.
  let posterOnly = false;
  const textureFor = (s: Station): Texture | null => {
    if (
      !posterOnly &&
      s.video &&
      s.videoTex &&
      s.video.classList.contains("is-playing") &&
      s.video.readyState >= 2
    ) {
      return s.videoTex;
    }
    if (!s.poster && s.img?.complete && s.img.naturalWidth > 0) {
      s.poster = new Texture(s.img);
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
      s.videoTex.generateMipmaps = false;
      s.videoTex.minFilter = LinearFilter;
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
      s.bar = null;
      if (s.kind === "browser") {
        const spec = specFor("browser", r.width, r.height);
        s.bar = barTexture(host, r.width - 2 * spec.padSide, spec.top, dpr);
      }
    }
    const phone = stations.find((s) => s.kind === "phone");
    if (phone && (phone.w !== phoneSize.w || phone.h !== phoneSize.h)) {
      buildPhoneBits(specFor("phone", phone.w, phone.h));
    }
    const monitor = stations.find((s) => s.kind === "browser");
    if (monitor && (monitor.w !== monitorSize.w || monitor.h !== monitorSize.h)) {
      buildMonitorBits(specFor("browser", monitor.w, monitor.h));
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

    // Les dimensions changent pendant que l'appareil tourne, avant qu'il ne
    // montre son dos : dans les deux sens, c'est le dos de l'appareil d'arrivée
    // (bloc photo ou pied) qui fait face à mi-parcours.
    const morph = smoothstep(0.18, 0.46, travel);
    const spec = lerpSpec(specFor(from.kind, from.w, from.h), specFor(to.kind, to.w, to.h), morph);
    rebuild(spec);

    // L'écran change pendant qu'il montre son dos : la permutation ne se voit jamais.
    shown = travel < 0.5 ? from : to;
    const map = textureFor(shown);
    const uniforms = screenMat.uniforms;
    if (uniforms.map!.value !== map) {
      uniforms.map!.value = map;
      uniforms.hasMap!.value = map ? 1 : 0;
    }
    const [texW, texH] = shown.video && map === shown.videoTex
      ? [shown.video.videoWidth, shown.video.videoHeight]
      : [shown.img?.naturalWidth ?? 1, shown.img?.naturalHeight ?? 1];
    uniforms.texAspect!.value = texH / Math.max(1, texW);
    uniforms.texel!.value = 1 / Math.max(1, texH);
    const barTex = shown.bar ?? from.bar ?? to.bar;
    if (barMat.map !== barTex) {
      barMat.map = barTex;
      barMat.needsUpdate = true;
    }
    barMat.opacity = spec.monitor;
    bar.visible = spec.monitor > 0.01 && barTex !== null;

    glowMat.uniforms.uColor!.value.copy(from.accent).lerp(to.accent, travel);
    // Dos en verre dépoli pour le téléphone, en titane pour le moniteur.
    backMat.color.copy(backGlass).lerp(metalMat.color, spec.monitor);
    backMat.metalness = 0.85 * spec.monitor;
    backMat.roughness = MathUtils.lerp(0.62, 0.4, spec.monitor);

    // Le bloc photo rentre dans le dos dès le début de la métamorphose, avant
    // que le boîtier ne s'élargisse assez pour le déformer ; le pied du
    // moniteur n'en sort qu'à la fin, une fois le boîtier à sa taille.
    const phone = 1 - smoothstep(0, 0.25, spec.monitor);
    phoneBits.visible = phone > 0.02 && phoneSize.w > 0;
    if (phoneSize.w > 0) {
      phoneBits.scale.set(spec.w / phoneSize.w, spec.h / phoneSize.h, Math.max(phone, 0.001));
      buttons.scale.x = Math.max(phone, 0.001);
    }
    const stand = smoothstep(0.3, 0.75, spec.monitor);
    monitorBits.visible = stand > 0.02 && monitorSize.w > 0;
    if (monitorSize.w > 0) {
      const grow = Math.max(stand, 0.001);
      monitorBits.scale.set(spec.w / monitorSize.w, (spec.h / monitorSize.h) * grow, grow);
    }

    // Bascule au survol, sur le modèle des cadres CSS.
    const over =
      travel === 0 && Math.abs(pointer.x - sx) < spec.w / 2 && Math.abs(pointer.y - sy) < spec.h / 2;
    const ampX = MathUtils.lerp(16, 9, spec.monitor);
    const ampY = MathUtils.lerp(26, 12, spec.monitor);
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

  // Le canvas reçoit son image avant d'apparaître, sous les cadres CSS qui
  // s'effacent par-dessus : aucun creux ni double image pendant le relais.
  const enable = (): void => {
    measure();
    active = true;
    update();
    renderer.render(scene, camera);
    dirty = false;
    html.classList.add("has-3d");
  };

  // Départ vers une fiche : l'appareil tel qu'il est à l'instant du clic est
  // figé dans une image qui porte le nom de transition de l'écran, et la fiche
  // le reçoit exactement, même en pleine rotation. Firefox ne met aucun canvas
  // dans ses captures de transition (WebGL ou 2D) : il faut une vraie image,
  // décodée avant de lancer la navigation. Elle est posée dans un cadre aux
  // dimensions du boîtier seul ; ce qui dépasse (boutons, pied du moniteur)
  // déborde, comme le pied dessiné en CSS sur la fiche.
  interface Still {
    slug: string;
    wrap: HTMLDivElement;
    url: string;
  }
  let still: Still | null = null;

  const screenRect = (box: Box3): { left: number; top: number; right: number; bottom: number } => {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const x of [box.min.x, box.max.x])
      for (const y of [box.min.y, box.max.y])
        for (const z of [box.min.z, box.max.z]) {
          const p = new Vector3(x, y, z).project(camera);
          xs.push(((p.x + 1) / 2) * vw);
          ys.push(((1 - p.y) / 2) * vh);
        }
    return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
  };

  const capture = async (slug: string): Promise<Still | null> => {
    posterOnly = true;
    update();
    renderer.render(scene, camera);
    const all = screenRect(new Box3().setFromObject(device, true));
    const frameRect = screenRect(new Box3().setFromObject(body, true));
    const left = Math.max(0, Math.floor(all.left) - 2);
    const top = Math.max(0, Math.floor(all.top) - 2);
    const width = Math.min(vw, Math.ceil(all.right) + 2) - left;
    const height = Math.min(vh, Math.ceil(all.bottom) + 2) - top;
    const crop = document.createElement("canvas");
    if (width > 0 && height > 0) {
      crop.width = Math.round(width * dpr);
      crop.height = Math.round(height * dpr);
      crop.getContext("2d")?.drawImage(canvas, left * dpr, top * dpr, crop.width, crop.height, 0, 0, crop.width, crop.height);
    }
    // Rendu normal rétabli dans la même tâche : l'affiche n'est jamais vue.
    posterOnly = false;
    update();
    renderer.render(scene, camera);
    if (width <= 0 || height <= 0) return null;
    const blob = await new Promise<Blob | null>((resolve) => crop.toBlob(resolve));
    if (!blob) return null;

    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.alt = "";
    img.src = url;
    await img.decode().catch(() => undefined);
    Object.assign(img.style, {
      position: "absolute",
      left: `${left - frameRect.left}px`,
      top: `${top - frameRect.top}px`,
      width: `${width}px`,
      height: `${height}px`,
      maxWidth: "none",
    });
    const wrap = document.createElement("div");
    Object.assign(wrap.style, {
      position: "fixed",
      left: `${frameRect.left}px`,
      top: `${frameRect.top}px`,
      width: `${frameRect.right - frameRect.left}px`,
      height: `${frameRect.bottom - frameRect.top}px`,
      zIndex: "2",
      pointerEvents: "none",
      viewTransitionName: `ecran-${slug}`,
    });
    wrap.append(img);
    return { slug, wrap, url };
  };

  const show = (s: Still): void => {
    still = s;
    document.body.append(s.wrap);
    for (const st of stations) if (st.slug === s.slug) st.device.style.viewTransitionName = "none";
    html.classList.add("vt-leaving");
    active = false;
  };

  const discard = (s: Still | null): void => {
    if (!s) return;
    URL.revokeObjectURL(s.url);
    s.wrap.remove();
  };

  const thaw = (): void => {
    discard(still);
    still = null;
    for (const s of stations) s.device.style.viewTransitionName = `ecran-${s.slug}`;
    html.classList.remove("vt-leaving");
  };

  const target = (event: MouseEvent): { slug: string; href: string } | null => {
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
      return null;
    }
    const slug = new URL(link.href).pathname.split("/")[2] ?? "";
    return stations.some((s) => s.slug === slug) ? { slug, href: link.href } : null;
  };

  // La fiche est demandée dès le survol, et l'image figée dès l'appui : au
  // relâchement, il ne reste qu'à naviguer.
  const prefetched = new Set<string>();
  document.addEventListener(
    "pointerover",
    (event) => {
      const link = (event.target as Element | null)?.closest<HTMLAnchorElement>('a[href^="/projets/"]');
      if (!link || prefetched.has(link.href)) return;
      prefetched.add(link.href);
      const hint = document.createElement("link");
      hint.rel = "prefetch";
      hint.href = link.href;
      document.head.append(hint);
    },
    { passive: true }
  );

  let early: { slug: string; still: Promise<Still | null> } | null = null;
  document.addEventListener("pointerdown", (event) => {
    const t = target(event);
    if (!t) return;
    const previous = early;
    void previous?.still.then(discard);
    early = { slug: t.slug, still: capture(t.slug) };
  });

  document.addEventListener("click", (event) => {
    const t = target(event);
    if (!t) return;
    event.preventDefault();
    const pending = early?.slug === t.slug ? early.still : capture(t.slug);
    early = null;
    void pending
      .then((s) => {
        if (s) show(s);
      })
      .finally(() => location.assign(t.href));
  });

  window.addEventListener("pageswap", () => {
    if (!still) html.classList.remove("has-3d");
    active = false;
  });

  // Retour par l'historique : l'image figée est restée en place et sert
  // d'arrivée à la transition ; le canvas ne la remplace qu'une fois celle-ci
  // finie, dans la même image.
  const handOff = (): void => {
    enable();
    thaw();
  };
  let restoring = false;
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    if ("onpagereveal" in window) restoring = true;
    else handOff();
  });
  window.addEventListener("pagereveal", (event) => {
    if (!restoring) return;
    restoring = false;
    const transition = (event as Event & { viewTransition?: ViewTransition | null }).viewTransition;
    void (transition ? transition.finished.catch(() => undefined) : Promise.resolve()).then(handOff);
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
