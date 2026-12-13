// Mise en page desktop seulement : sous 60rem, l'écran suit le titre dans le
// flux et n'a plus de côté vers lequel voyager.
const QUERY =
  "(hover: hover) and (pointer: fine) and (min-width: 60.01rem) and (prefers-reduced-motion: no-preference)";

export const wants3D = (): boolean =>
  document.querySelector(".showcase .device") !== null &&
  window.matchMedia(QUERY).matches &&
  "WebGL2RenderingContext" in window;
