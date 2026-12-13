import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { SplitText } from "gsap/SplitText";

gsap.registerPlugin(ScrollTrigger, SplitText);

// Bornes de l'axe de chasse d'Archivo (62–125 %) : au-delà, la fonte plafonne.
const NARROW = 62;
const REST = 102;
const MAX_STRETCH = 16;

export async function start(): Promise<void> {
  await document.fonts.ready;
  const titles = gsap.utils.toArray<HTMLElement>(".showcase-text h2");
  if (titles.length === 0) return;
  document.documentElement.classList.add("has-split");

  for (const title of titles) {
    const { chars } = SplitText.create(title, { type: "words,chars", charsClass: "tc", aria: "auto" });
    // Les lettres naissent étroites et maigres, puis prennent la chasse et la
    // graisse du titre : le mot se construit sur les axes de la fonte.
    gsap.fromTo(
      chars,
      { "--s": NARROW, "--w": 200, yPercent: 55, opacity: 0 },
      {
        "--s": REST,
        "--w": 600,
        yPercent: 0,
        opacity: 1,
        duration: 1.3,
        ease: "expo.out",
        stagger: { each: 0.045, from: "start" },
        scrollTrigger: {
          trigger: title,
          start: "top 82%",
          toggleActions: "play none none reverse",
        },
      }
    );
  }

  // La vitesse de défilement élargit les titres visibles, qui se resserrent
  // dès que la page s'arrête.
  const stretch = titles.map((title) => gsap.quickTo(title, "--vel", { duration: 0.5, ease: "power3.out" }));
  const skew = titles.map((title) => gsap.quickTo(title, "skewX", { duration: 0.5, ease: "power3.out" }));
  const settle = gsap.delayedCall(0.12, () => {
    stretch.forEach((to) => to(0));
    skew.forEach((to) => to(0));
  });

  ScrollTrigger.create({
    onUpdate: (self) => {
      const v = gsap.utils.clamp(-1, 1, self.getVelocity() / 3500);
      stretch.forEach((to) => to(Math.abs(v) * MAX_STRETCH));
      skew.forEach((to) => to(-v * 7));
      settle.restart(true);
    },
  });
}
