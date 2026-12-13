import {
  Color,
  CanvasTexture,
  DirectionalLight,
  ExtrudeGeometry,
  Group,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  ShaderMaterial,
  Shape,
  ShapeGeometry,
  SRGBColorSpace,
  Texture,
  VideoTexture,
  WebGLRenderer,
  type BufferGeometry,
} from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

type Kind = "phone" | "browser";

interface Station {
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
  padSide: number;
  padTop: number;
  padBottom: number;
  screenTop: number;
  screenBottom: number;
  bar: number;
}

const FOV = 20;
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
      w, h, depth: 0.09 * w, radius: screen + pad,
      padSide: pad, padTop: pad, padBottom: pad,
      screenTop: screen, screenBottom: screen, bar: 0,
    };
  }
  const radius = 0.75 * r;
  return {
    w, h, depth: Math.max(10, 0.014 * w), radius,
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

function planarUV(geometry: BufferGeometry, w: number, h: number): void {
  const pos = geometry.getAttribute("position");
  const uv = geometry.getAttribute("uv");
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, pos.getX(i) / w + 0.5, pos.getY(i) / h + 0.5);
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
  const css = getComputedStyle(document.documentElement);
  const line = css.getPropertyValue("--line").trim() || "#444";
  const bg = css.getPropertyValue("--bg").trim() || "#111";
  const ink2 = css.getPropertyValue("--ink-2").trim() || "#aaa";
  ctx.fillStyle = line;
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
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect((width - pillW) / 2, (height - pillH) / 2, pillW, pillH, pillH / 2);
    ctx.fill();
    ctx.fillStyle = ink2;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(host, width / 2, height / 2 + 0.5);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

const glowShader = {
  uniforms: { uColor: { value: new Color() }, uOpacity: { value: 0.2 } },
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
      float a = pow(smoothstep(1.0, 0.0, d), 2.2) * uOpacity;
      gl_FragColor = vec4(uColor, a);
      #include <colorspace_fragment>
    }`,
};

export function start(): void {
  const html = document.documentElement;
  const stations: Station[] = Array.from(
    document.querySelectorAll<HTMLElement>(".showcase .device")
  ).map((device) => ({
    device,
    kind: device.classList.contains("device--phone") ? "phone" : "browser",
    img: device.querySelector("img"),
    video: device.querySelector("video"),
    accent: cssColor(
      getComputedStyle(device.closest<HTMLElement>(".showcase") ?? device).getPropertyValue("--accent")
    ),
    cx: 0, cy: 0, w: 0, h: 0,
    poster: null, videoTex: null, bar: null,
  }));

  const canvas = document.createElement("canvas");
  canvas.className = "webgl-device";
  canvas.setAttribute("aria-hidden", "true");
  document.body.append(canvas);

  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setClearColor(0x000000, 0);
  const dpr = Math.min(window.devicePixelRatio, 2);
  renderer.setPixelRatio(dpr);
  const maxAniso = renderer.capabilities.getMaxAnisotropy();

  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;
  const key = new DirectionalLight(0xffffff, 0.6);
  key.position.set(-1, 1.5, 2);
  scene.add(key);

  const camera = new PerspectiveCamera(FOV, 1, 1, 10);

  const bodyMat = new MeshPhysicalMaterial({
    color: cssColor(token("--surface"), "#222"),
    metalness: 0.55,
    roughness: 0.38,
    clearcoat: 1,
    clearcoatRoughness: 0.2,
  });
  const backMat = new MeshPhysicalMaterial({
    metalness: 0.7,
    roughness: 0.26,
    clearcoat: 1,
    clearcoatRoughness: 0.08,
  });
  const screenMat = new MeshBasicMaterial({ toneMapped: false });
  // Une vitre presque invisible de face, qui ne prend la lumière qu'en biais.
  const glassMat = new MeshPhysicalMaterial({
    color: 0xffffff,
    metalness: 1,
    roughness: 0.06,
    transparent: true,
    opacity: 0.09,
    depthWrite: false,
  });
  const barMat = new MeshBasicMaterial({ transparent: true, toneMapped: false, depthWrite: false });
  const glowMat = new ShaderMaterial({
    ...glowShader,
    uniforms: { uColor: { value: new Color() }, uOpacity: { value: 0.16 } },
    transparent: true,
    depthWrite: false,
  });

  const device = new Group();
  const body = new Mesh(undefined, bodyMat);
  const screen = new Mesh(undefined, screenMat);
  const glass = new Mesh(undefined, glassMat);
  const back = new Mesh(undefined, backMat);
  const bar = new Mesh(new PlaneGeometry(1, 1), barMat);
  glass.renderOrder = 2;
  bar.renderOrder = 2;
  device.add(body, screen, glass, back, bar);
  const glow = new Mesh(new PlaneGeometry(1, 1), glowMat);
  glow.renderOrder = -1;
  scene.add(glow, device);

  let geometryKey = "";
  const rebuild = (spec: Spec): void => {
    const k = [spec.w, spec.h, spec.depth, spec.radius, spec.padTop, spec.screenTop]
      .map((v) => v.toFixed(1))
      .join();
    if (k === geometryKey) return;
    geometryKey = k;
    for (const mesh of [body, screen, back]) mesh.geometry?.dispose();

    const bevel = Math.min(spec.depth * 0.3, 4);
    const outline = roundedRect(spec.w, spec.h, spec.radius, spec.radius);
    const slab = new ExtrudeGeometry(outline, {
      depth: spec.depth - 2 * bevel,
      bevelEnabled: true,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelOffset: -bevel,
      bevelSegments: 4,
      curveSegments: 24,
    });
    slab.translate(0, 0, -(spec.depth - 2 * bevel) / 2);
    body.geometry = slab;

    const sw = spec.w - 2 * spec.padSide;
    const sh = spec.h - spec.padTop - spec.padBottom;
    const face = new ShapeGeometry(roundedRect(sw, sh, spec.screenTop, spec.screenBottom), 24);
    planarUV(face, sw, sh);
    face.translate(0, (spec.padBottom - spec.padTop) / 2, spec.depth / 2 + 0.3);
    screen.geometry = face;
    glass.geometry = face;

    const rear = new ShapeGeometry(roundedRect(spec.w - 2, spec.h - 2, spec.radius, spec.radius), 24);
    rear.rotateY(Math.PI);
    rear.translate(0, 0, -spec.depth / 2 - 0.3);
    back.geometry = rear;

    const barH = spec.padTop - 1;
    bar.scale.set(spec.w - 2, barH, 1);
    bar.position.set(0, spec.h / 2 - barH / 2, spec.depth / 2 + 0.35);
  };

  const textureFor = (s: Station): Texture | null => {
    if (s.video && s.videoTex && s.video.classList.contains("is-playing") && s.video.readyState >= 2) {
      return s.videoTex;
    }
    if (!s.poster && s.img?.complete && s.img.naturalWidth > 0) {
      s.poster = new Texture(s.img);
      s.poster.colorSpace = SRGBColorSpace;
      s.poster.anisotropy = maxAniso;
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
      // Le cadre CSS est mesuré sans sa bascule au survol, désactivée ici.
      const r = s.device.getBoundingClientRect();
      s.cx = r.left + r.width / 2 + window.scrollX;
      s.cy = r.top + r.height / 2 + window.scrollY;
      s.w = r.width;
      s.h = r.height;
      const host = s.device.querySelector(".device-url")?.textContent ?? "";
      s.bar?.dispose();
      s.bar = s.kind === "browser" ? barTexture(host, r.width - 2, 2.25 * rem(), dpr) : null;
    }
    geometryKey = "";
    dirty = true;
  };

  const pointer = { x: -1e4, y: -1e4 };
  const tilt = { x: 0, y: 0, tx: 0, ty: 0 };
  let dirty = true;
  let active = false;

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

  const frame = (): void => {
    requestAnimationFrame(frame);
    if (!active || document.hidden) return;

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

    const spec = lerpSpec(specFor(from.kind, from.w, from.h), specFor(to.kind, to.w, to.h), travel);
    rebuild(spec);

    // L'écran change pendant qu'il montre son dos : la permutation ne se voit jamais.
    const shown = travel < 0.5 ? from : to;
    const map = textureFor(shown);
    if (screenMat.map !== map) {
      screenMat.map = map;
      screenMat.color.copy(map ? new Color(0xffffff) : cssColor(token("--bg"), "#111"));
      screenMat.needsUpdate = true;
    }
    const barTex = (travel < 0.5 ? from : to).bar ?? from.bar ?? to.bar;
    if (barMat.map !== barTex) {
      barMat.map = barTex;
      barMat.needsUpdate = true;
    }
    barMat.opacity = spec.bar;
    bar.visible = spec.bar > 0.01 && barTex !== null;

    const accent = from.accent.clone().lerp(to.accent, travel);
    // Dos en métal teinté plutôt qu'en aplat : la couleur du projet passe
    // dans les reflets sans écraser le châssis.
    backMat.color.copy(bodyMat.color).lerp(accent, 0.6);
    glowMat.uniforms.uColor.value.copy(accent);

    // Bascule au survol, sur le modèle des cadres CSS.
    const over =
      Math.abs(pointer.x - sx) < spec.w / 2 && Math.abs(pointer.y - sy) < spec.h / 2 && travel === 0;
    const amp = MathUtils.lerp(16, 9, spec.bar);
    const ampY = MathUtils.lerp(26, 12, spec.bar);
    tilt.tx = over ? MathUtils.degToRad(((pointer.y - sy) / spec.h) * amp) : 0;
    tilt.ty = over ? MathUtils.degToRad(((pointer.x - sx) / spec.w) * ampY) : 0;
    tilt.x = MathUtils.lerp(tilt.x, tilt.tx, 0.1);
    tilt.y = MathUtils.lerp(tilt.y, tilt.ty, 0.1);

    device.position.set(sx - vw / 2, vh / 2 - sy, lift);
    device.rotation.set(rx + tilt.x, ry + tilt.y, rz);

    glow.position.set(sx - vw / 2, vh / 2 - sy, lift - spec.depth * 4);
    glow.scale.set(spec.w * 1.9 + spec.h * 0.25, spec.h * 1.45, 1);

    const visible = sy + spec.h > -vh * 0.2 && sy - spec.h < vh * 1.2;
    if (!visible && !dirty) return;
    dirty = false;
    device.visible = glow.visible = visible;
    renderer.render(scene, camera);
  };

  const enable = (): void => {
    measure();
    active = true;
    html.classList.add("has-3d");
  };

  // La capture de départ d'une transition de page doit montrer les cadres CSS :
  // ce sont eux qui ont un nom de transition, et la fiche les attend.
  window.addEventListener("pageswap", () => {
    active = false;
    html.classList.remove("has-3d");
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) enable();
  });

  let resizeTimer = 0;
  window.addEventListener("resize", () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(measure, 120);
  });
  document.fonts?.ready.then(measure);

  // Attendre la fin d'une éventuelle transition d'arrivée : pendant qu'elle
  // joue, la page montre déjà les cadres CSS.
  const arrivals = html
    .getAnimations({ subtree: true })
    .filter((a) => (a.effect as KeyframeEffect | null)?.pseudoElement?.startsWith("::view-transition"))
    .map((a) => a.finished.catch(() => undefined));
  void Promise.all(arrivals).then(() => {
    enable();
    requestAnimationFrame(frame);
  });
}
