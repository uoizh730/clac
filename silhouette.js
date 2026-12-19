'use strict';
// Détourage fin des décors. vision.js donne une silhouette grossière, d'une image déjà un peu passée.
// Ici on la déforme pour suivre chaque partie du corps jusqu'à l'image du moment, puis la carte graphique
// la recale sur les vrais bords de cette image : cheveux, épaules, bras.

const FLOW_W = 12, FLOW_H = 21; // points où l'on mesure le mouvement
const FINE_W = 432, FINE_H = 768;
const LOOK_W = 216, LOOK_H = 384; // assez petite pour que le grain des cheveux ne compte pas
let fine = null; // carte graphique prête, ou false si le téléphone ne peut pas

const QUAD = `#version 300 es
out vec2 at;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0;
  at = corner;
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

// Étape 1 : l'image du moment, avec dans la transparence la silhouette déplacée.
const PACK = `#version 300 es
precision highp float;
in vec2 at;
out vec4 color;
uniform sampler2D look, mask, flow;
uniform float zoomNow, zoomBefore;
void main() {
  vec2 place = 0.5 + (at - 0.5) / zoomNow;
  vec2 before = place + texture(flow, place).xy;
  color = vec4(texture(look, at).rgb, texture(mask, 0.5 + (before - 0.5) * zoomBefore).a);
}`;

// Étape 2 : près du bord, chaque point rejoint le côté (personne ou décor) dont il a la couleur.
const REFINE = `#version 300 es
precision highp float;
in vec2 at;
out vec4 color;
uniform sampler2D packed;
const vec2 UNIT = vec2(1.0 / 360.0, 1.0 / 640.0);
void main() {
  vec2 spot = vec2(at.x, 1.0 - at.y); // le canevas a le haut en bas
  vec4 here = texture(packed, spot);
  float low = here.a, high = here.a;
  for (int i = 0; i < 8; i++) {
    float angle = float(i) * 0.7854;
    float near = texture(packed, spot + vec2(cos(angle), sin(angle)) * UNIT * 9.0).a;
    low = min(low, near);
    high = max(high, near);
  }
  if (high < 0.04) { color = vec4(0.0); return; }
  if (low > 0.96) { color = vec4(1.0); return; }
  float total = 0.0, inside = 0.0;
  vec3 front = vec3(0.0), back = vec3(0.0);
  float fronts = 0.0, backs = 0.0;
  for (int i = 0; i < 40; i++) {
    float reach = sqrt((float(i) + 0.5) / 40.0) * 13.0, angle = float(i) * 2.39996;
    vec4 other = texture(packed, spot + vec2(cos(angle), sin(angle)) * reach * UNIT);
    vec3 gap = other.rgb - here.rgb;
    float close = exp(-reach * reach / 110.0);
    float alike = exp(-dot(gap, gap) / 0.025) * close + 0.02 * close;
    total += alike;
    inside += alike * other.a;
    float f = smoothstep(0.75, 1.0, other.a) * close, b = smoothstep(0.75, 1.0, 1.0 - other.a) * close;
    front += other.rgb * f;
    fronts += f;
    back += other.rgb * b;
    backs += b;
  }
  float alpha = inside / total;
  // Couleurs bien différentes des deux côtés : la part de chacune donne le bord exact.
  if (fronts > 0.3 && backs > 0.3) {
    front /= fronts;
    back /= backs;
    vec3 span = front - back;
    float clear = smoothstep(0.02, 0.12, dot(span, span));
    float share = clamp(dot(here.rgb - back, span) / max(dot(span, span), 1e-4), 0.0, 1.0);
    alpha = mix(alpha, share, clear * 0.2);
  }
  // Loin du bord, la silhouette trouvée a raison.
  alpha = mix(alpha, here.a, 0.3);
  alpha = smoothstep(0.3, 0.72, alpha);
  color = vec4(alpha);
}`;

function openFine() {
  const canvas = makeCanvas(FINE_W, FINE_H);
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false });
  if (!gl) return false;
  const program = (source) => {
    const made = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, QUAD], [gl.FRAGMENT_SHADER, source]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      gl.attachShader(made, shader);
    }
    gl.linkProgram(made);
    if (!gl.getProgramParameter(made, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(made) || 'shader');
    return made;
  };
  const texture = () => {
    const made = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, made);
    for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, name, value);
    return made;
  };
  const made = {
    canvas, gl, pack: program(PACK), refine: program(REFINE),
    look: texture(), mask: texture(), flow: texture(), packed: texture(), frame: gl.createFramebuffer(),
    small: makeCanvas(LOOK_W, LOOK_H).getContext('2d', { alpha: false }), maskAt: 0,
  };
  gl.bindTexture(gl.TEXTURE_2D, made.packed);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, LOOK_W, LOOK_H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, made.frame);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, made.packed, 0);
  gl.bindVertexArray(gl.createVertexArray());
  for (const [one, names] of [[made.pack, ['look', 'mask', 'flow']], [made.refine, ['packed']]]) {
    gl.useProgram(one);
    names.forEach((name, i) => gl.uniform1i(gl.getUniformLocation(one, name), i));
  }
  made.zoomNow = gl.getUniformLocation(made.pack, 'zoomNow');
  made.zoomBefore = gl.getUniformLocation(made.pack, 'zoomBefore');
  canvas.addEventListener('webglcontextlost', () => { fine = null; });
  return made;
}

const flow = new Float32Array(FLOW_W * FLOW_H * 4);
const REACH = 5, TILE_SIDE = REACH * 2 + 1; // carré comparé autour de chaque point, en pixels de la petite image
const tile = { here: new Float32Array(TILE_SIDE * TILE_SIDE), gx: new Float32Array(TILE_SIDE * TILE_SIDE), gy: new Float32Array(TILE_SIDE * TILE_SIDE), weight: new Float32Array(TILE_SIDE * TILE_SIDE) };

/** Écart entre le carré et l'image passée, décalée de `dx, dy` pixels entiers (un point sur quatre). */
function tileGap({ g, w, h }, x, y, dx, dy) {
  let sum = 0, mean = 0, total = 0;
  for (let pass = 0; pass < 2; pass += 1) {
    for (let v = 0; v < TILE_SIDE; v += 2) {
      for (let u = 0; u < TILE_SIDE; u += 2) {
        const k = v * TILE_SIDE + u, px = x + u - REACH + dx, py = y + v - REACH + dy;
        if (!tile.weight[k] || px < 0 || py < 0 || px >= w || py >= h) continue;
        const gap = g[py * w + px] - tile.here[k];
        if (!pass) {
          mean += gap * tile.weight[k];
          total += tile.weight[k];
        } else sum += Math.min(40, Math.abs(gap - mean)) * tile.weight[k];
      }
    }
    if (total < 3) return Infinity;
    if (!pass) mean /= total;
  }
  return sum / total;
}

/** D'où vient chaque partie de l'image du moment, dans l'image où la silhouette a été trouvée. */
function measureFlow({ track, pixels, zoomed }) {
  const { p, q, e, f } = motionOf(track), size = p * p + q * q;
  const now = seenFrames.at(-1), from = now.levels[0], into = track.ref.levels[0], { g } = from;
  const { here, gx, gy, weight } = tile;
  const isPerson = (x, y) => { // x, y : pixels de la petite image
    const mx = Math.floor((0.5 + ((x + 0.5) / TINY_W - 0.5) * zoomed) * 256), my = Math.floor((0.5 + ((y + 0.5) / TINY_H - 0.5) * zoomed) * 256);
    return pixels[(Math.min(255, Math.max(0, my)) * 256 + Math.min(255, Math.max(0, mx))) * 4 + 3] / 255;
  };
  for (let j = 0, n = 0; j < FLOW_H; j += 1) {
    for (let i = 0; i < FLOW_W; i += 1, n += 4) {
      const x = Math.floor((i + 0.5) / FLOW_W * TINY_W), y = Math.floor((j + 0.5) / FLOW_H * TINY_H);
      // Au départ, tout le corps bouge d'un bloc ; puis chaque endroit cherche sa vraie place autour.
      const ux = (x + 0.5) * TINY - e, uy = (y + 0.5) * TINY - f;
      const startX = (p * ux + q * uy) / size / TINY - 0.5 - x, startY = (p * uy - q * ux) / size / TINY - 0.5 - y;
      let dx = startX, dy = startY, sure = 0, body = 0;
      if (now !== track.ref) {
        for (let v = -REACH; v <= REACH; v += 2) for (let u = -REACH; u <= REACH; u += 2) body += isPerson(x + u + startX, y + v + startY);
      }
      if (body > 1.5 && body < 35) { // seul le bord du corps compte
        for (let v = -REACH, k = 0; v <= REACH; v += 1) {
          for (let u = -REACH; u <= REACH; u += 1, k += 1) {
            const px = x + u, py = y + v, at = py * TINY_W + px;
            weight[k] = 0;
            if (px < 1 || py < 1 || px >= TINY_W - 1 || py >= TINY_H - 1) continue;
            here[k] = g[at];
            gx[k] = (g[at + 1] - g[at - 1]) / 2;
            gy[k] = (g[at + TINY_W] - g[at - TINY_W]) / 2;
            weight[k] = 0.15 + isPerson(px + startX, py + startY);
          }
        }
        // En gros : le meilleur décalage entier autour. Rester avec le corps est préféré.
        const bx = Math.round(startX), by = Math.round(startY);
        let best = tileGap(into, x, y, bx, by) * 0.85;
        const reach = best > 4 ? 6 : 0; // déjà bien tombé : inutile de chercher
        for (let v = -reach; v <= reach; v += 2) {
          for (let u = -reach; u <= reach; u += 2) {
            const gap = u || v ? tileGap(into, x, y, bx + u, by + v) + Math.hypot(u, v) * 0.3 : Infinity;
            if (gap < best) {
              best = gap;
              dx = bx + u;
              dy = by + v;
            }
          }
        }
        const coarseX = dx, coarseY = dy;
        // Puis au plus juste, entre deux pixels.
        for (let round = 0; round < 6; round += 1) {
          let mean = 0, total = 0;
          for (let pass = 0, xx = 40, xy = 0, yy = 40, rx = (startX - dx) * 40, ry = (startY - dy) * 40; pass < 2; pass += 1) {
            for (let k = 0; k < weight.length; k += 1) {
              if (!weight[k]) continue;
              const there = peek(into, x + k % TILE_SIDE - REACH + dx, y + Math.floor(k / TILE_SIDE) - REACH + dy);
              if (there < 0) continue;
              if (!pass) {
                mean += (there - here[k]) * weight[k];
                total += weight[k];
                continue;
              }
              const gap = there - here[k] - mean, w = weight[k] / (1 + (gap / 15) ** 2);
              xx += w * gx[k] * gx[k];
              xy += w * gx[k] * gy[k];
              yy += w * gy[k] * gy[k];
              rx -= w * gx[k] * gap;
              ry -= w * gy[k] * gap;
            }
            if (total < 8) break;
            if (!pass) {
              mean /= total;
              continue;
            }
            const det = xx * yy - xy * xy, mx = (yy * rx - xy * ry) / det, my = (xx * ry - xy * rx) / det;
            dx += mx;
            dy += my;
            sure = Math.min(1, det / (xx + yy) / 600);
            if (Math.abs(mx) + Math.abs(my) < 0.05) round = 6;
          }
          if (total < 8) break;
        }
        if (Math.hypot(dx - coarseX, dy - coarseY) > 3) {
          dx = coarseX;
          dy = coarseY;
          sure = 0;
        }
      }
      flow[n] = dx;
      flow[n + 1] = dy;
      flow[n + 3] = sure + 0.02;
    }
  }  // Un endroit incertain suit ses voisins.
  const smooth = new Float32Array(flow.length);
  for (let j = 0; j < FLOW_H; j += 1) {
    for (let i = 0; i < FLOW_W; i += 1) {
      let x = 0, y = 0, total = 0;
      for (let v = Math.max(0, j - 1); v <= Math.min(FLOW_H - 1, j + 1); v += 1) {
        for (let u = Math.max(0, i - 1); u <= Math.min(FLOW_W - 1, i + 1); u += 1) {
          const k = (v * FLOW_W + u) * 4, w = flow[k + 3] * (u === i && v === j ? 3 : 1);
          x += flow[k] * w;
          y += flow[k + 1] * w;
          total += w;
        }
      }
      const n = (j * FLOW_W + i) * 4;
      smooth[n] = x / total / TINY_W;
      smooth[n + 1] = y / total / TINY_H;
    }
  }
  return smooth;
}

/** Silhouette fine pour l'image du moment, ou null si la carte graphique ne suit pas. */
function fineSilhouette(cut, paint, zoomed) {
  if (fine === null) {
    try {
      fine = openFine();
    } catch (error) {
      console.error(error);
      fine = false;
    }
  }
  if (!fine) return null;
  const { gl } = fine;
  paint(fine.small, LOOK_W, LOOK_H, zoomed);
  const moves = measureFlow(cut);
  const use = (unit, texture) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
  };
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  use(0, fine.look);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, fine.small.canvas);
  use(1, fine.mask);
  if (fine.maskAt !== cut.at) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(cut.pixels.buffer));
    fine.maskAt = cut.at;
  }
  use(2, fine.flow);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, FLOW_W, FLOW_H, 0, gl.RGBA, gl.FLOAT, moves);

  gl.bindFramebuffer(gl.FRAMEBUFFER, fine.frame);
  gl.viewport(0, 0, LOOK_W, LOOK_H);
  gl.useProgram(fine.pack);
  gl.uniform1f(fine.zoomNow, zoomed);
  gl.uniform1f(fine.zoomBefore, cut.zoomed);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, FINE_W, FINE_H);
  gl.useProgram(fine.refine);
  use(0, fine.packed);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  return gl.isContextLost() ? null : fine.canvas;
}
