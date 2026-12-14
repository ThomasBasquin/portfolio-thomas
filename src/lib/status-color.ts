import path from "node:path";
import sharp from "sharp";

const cache = new Map<string, string | undefined>();

/**
 * Couleur de la barre d'état d'un téléphone : celle du haut de la capture,
 * lue sur ses bords, là où une app a son fond plutôt qu'un logo ou un titre.
 */
export async function statusColor(poster: string): Promise<string | undefined> {
  if (cache.has(poster)) return cache.get(poster);
  let out: string | undefined;
  try {
    const file = path.join(process.cwd(), "public", poster);
    const { width = 0 } = await sharp(file).metadata();
    const edge = Math.max(1, Math.round(width * 0.04));
    const strips = await Promise.all(
      [0, width - edge].map((left) =>
        sharp(file).extract({ left, top: 0, width: edge, height: 4 }).removeAlpha().raw().toBuffer()
      )
    );
    const sum = [0, 0, 0];
    let n = 0;
    for (const strip of strips) {
      for (let i = 0; i < strip.length; i += 3) {
        sum[0] += strip[i]!;
        sum[1] += strip[i + 1]!;
        sum[2] += strip[i + 2]!;
        n++;
      }
    }
    out = `rgb(${sum.map((v) => Math.round(v / n)).join(" ")})`;
  } catch {
    out = undefined;
  }
  cache.set(poster, out);
  return out;
}
