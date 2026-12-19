'use strict';
// Dessin au doigt dans l'aperçu. Les textes restent au-dessus.

const drawing = byId('drawing');
const drawingCtx = drawing.getContext('2d');
const PEN_SIZES = [10, 22, 46]; // sur les 1080 de large de l'image

let strokes = [];   // { color, size, points }
let stroke = null;  // trait en cours, avec le doigt qui le fait
let pen = { color: COLORS[2], size: PEN_SIZES[1] };

/** Trace le trait à partir du point `from`, en arrondissant entre les points. */
function inkStroke({ color, size, points }, from = 0) {
  const c = drawingCtx;
  const middleOf = (i) => ({ x: (points[i - 1].x + points[i].x) / 2, y: (points[i - 1].y + points[i].y) / 2 });
  c.strokeStyle = color;
  c.lineWidth = size;
  c.lineCap = c.lineJoin = 'round';
  c.beginPath();
  const first = from > 1 ? middleOf(from - 1) : points[0];
  c.moveTo(first.x, first.y);
  c.lineTo(first.x, first.y);
  for (let i = Math.max(1, from); i < points.length; i += 1) {
    const { x, y } = middleOf(i);
    c.quadraticCurveTo(points[i - 1].x, points[i - 1].y, x, y);
  }
  c.stroke();
}

function redraw() {
  drawingCtx.clearRect(0, 0, drawing.width, drawing.height);
  strokes.forEach((one) => inkStroke(one));
  byId('undo').disabled = !strokes.length;
}

function penPoint(event) {
  const box = drawing.getBoundingClientRect();
  return {
    x: (event.clientX - box.left) / box.width * drawing.width,
    y: (event.clientY - box.top) / box.height * drawing.height,
  };
}

drawing.addEventListener('pointerdown', (event) => {
  if (stroke) return;
  stroke = { id: event.pointerId, ...pen, points: [penPoint(event)] };
  strokes.push(stroke);
  inkStroke(stroke);
  byId('undo').disabled = false;
  edits += 1;
});

drawing.addEventListener('pointermove', (event) => {
  if (event.pointerId !== stroke?.id) return;
  const from = stroke.points.length;
  const steps = event.getCoalescedEvents?.() ?? [];
  stroke.points.push(...(steps.length ? steps : [event]).map(penPoint));
  inkStroke(stroke, from);
});

for (const type of ['pointerup', 'pointercancel']) {
  drawing.addEventListener(type, (event) => {
    if (event.pointerId !== stroke?.id) return;
    // Termine le trait exactement sous le doigt.
    stroke.points.push(stroke.points.at(-1));
    inkStroke(stroke, stroke.points.length - 1);
    stroke = null;
    edits += 1;
  });
}

const penButtons = COLORS.map((color) => {
  const button = document.createElement('button');
  button.style.background = color;
  button.setAttribute('aria-label', `Couleur ${color}`);
  button.addEventListener('click', () => { pen.color = color; showPen(); });
  byId('pen-colors').append(button);
  return button;
});
const sizeButtons = PEN_SIZES.map((size, index) => {
  const button = document.createElement('button');
  button.setAttribute('aria-label', ['Trait fin', 'Trait moyen', 'Trait épais'][index]);
  button.style.setProperty('--dot', `${8 + index * 8}px`);
  button.addEventListener('click', () => { pen.size = size; showPen(); });
  byId('pen-sizes').append(button);
  return button;
});

function showPen() {
  penButtons.forEach((button, index) => button.classList.toggle('chosen', COLORS[index] === pen.color));
  sizeButtons.forEach((button, index) => button.classList.toggle('chosen', PEN_SIZES[index] === pen.size));
}

byId('draw').addEventListener('click', () => { review.classList.add('drawing'); });
byId('draw-done').addEventListener('click', () => { review.classList.remove('drawing'); });
byId('undo').addEventListener('click', () => {
  if (stroke) return;
  strokes.pop();
  edits += 1;
  redraw();
});

function paintDrawing(c) {
  if (strokes.length) c.drawImage(drawing, 0, 0, c.canvas.width, c.canvas.height);
}

function resetDrawing() {
  strokes = [];
  stroke = null;
  pen = { color: COLORS[2], size: PEN_SIZES[1] };
  review.classList.remove('drawing');
  redraw();
  showPen();
}
resetDrawing();
