/**
 * The sticker studio screen, as one self-contained HTML document.
 *
 * Why a WebView: the app ships no image-processing native module, and React
 * Native views cannot be rasterised. A `<canvas>` gives us the real work —
 * masks, flood fill, paths, transforms, WebP encoding — with one WYSIWYG
 * implementation shared by the preview and the export, so what the user sees is
 * byte-for-byte what gets saved.
 *
 * The document talks to React Native through `postMessage`:
 *   ready | state | draft | exported | error
 * and exposes `window.LIVON` for commands:
 *   load, exportSticker, setTool, undo, redo, clearMask
 *
 * Everything here is plain ES2017; Android WebView on the supported range
 * handles it, and there is no network access, so the studio works offline.
 */

export const EDITOR_HTML = String.raw`<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<style>
  :root {
    --bg: #0B1020;
    --panel: #141B2E;
    --panel2: #1B2438;
    --line: #2A3550;
    --text: #E8EEF9;
    --muted: #8C9AB6;
    --accent: #27E1C1;
  }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body {
    margin: 0; height: 100%; background: var(--bg); color: var(--text);
    font-family: -apple-system, "Roboto", "Segoe UI", sans-serif; overflow: hidden;
    user-select: none; -webkit-user-select: none;
  }
  body { display: flex; flex-direction: column; }
  #viewport { flex: 1; position: relative; overflow: hidden; display: flex; align-items: center; justify-content: center; }
  #stageWrap { position: relative; width: 512px; height: 512px; transform-origin: center; }
  #checker {
    position: absolute; inset: 0; border-radius: 18px;
    background-image:
      linear-gradient(45deg, #1A2236 25%, transparent 25%),
      linear-gradient(-45deg, #1A2236 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #1A2236 75%),
      linear-gradient(-45deg, transparent 75%, #1A2236 75%);
    background-size: 32px 32px;
    background-position: 0 0, 0 16px, 16px -16px, -16px 0;
    background-color: #10182A;
  }
  canvas { position: absolute; inset: 0; width: 100%; height: 100%; border-radius: 18px; }
  #overlay { pointer-events: none; }
  #empty {
    position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
    flex-direction: column; gap: 10px; color: var(--muted); text-align: center; padding: 24px;
    background: rgba(10,16,30,.55); border-radius: 18px;
  }
  #empty b { color: var(--text); font-size: 16px; }
  #empty span { font-size: 11.5px; line-height: 17px; }
  #empty .srcRow { display: flex; gap: 8px; width: 100%; margin-top: 2px; }
  #empty .srcCard {
    flex: 1; display: flex; flex-direction: column; align-items: center; gap: 5px;
    background: var(--panel2); border: 1px solid var(--line); color: var(--text);
    border-radius: 14px; padding: 12px 4px; font-size: 11px; font-weight: 700;
  }
  #empty .srcCard .g { font-size: 22px; }
  #hint {
    position: absolute; left: 8px; right: 8px; bottom: 8px; text-align: center;
    font-size: 11.5px; color: var(--text); background: rgba(10,16,30,.78);
    border-radius: 10px; padding: 6px 10px; opacity: 0; transition: opacity .18s;
    pointer-events: none;
  }
  #hint.on { opacity: 1; }

  #tools {
    display: flex; gap: 4px; padding: 8px 8px 4px; overflow-x: auto;
    background: var(--panel); border-top: 1px solid var(--line);
    scrollbar-width: none;
  }
  #tools::-webkit-scrollbar { display: none; }
  .tool {
    flex: 0 0 auto; min-width: 54px; height: 52px; border-radius: 12px;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 2px; background: transparent; color: var(--muted); border: 0;
    font-size: 9.5px; font-weight: 700; letter-spacing: .3px;
  }
  .tool .g { font-size: 19px; line-height: 22px; }
  .tool.on { background: rgba(39,225,193,.14); color: var(--accent); }

  #sheet {
    display: none; background: var(--panel2); border-top: 1px solid var(--line);
    padding: 10px 12px 12px; max-height: 196px; overflow-y: auto;
  }
  #sheet.on { display: block; }
  .row { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
  .row:last-child { margin-bottom: 0; }
  .label { font-size: 10px; font-weight: 800; letter-spacing: 1px; color: var(--muted); width: 58px; }
  .chip {
    padding: 7px 11px; border-radius: 10px; background: #232E48; color: var(--text);
    border: 1px solid var(--line); font-size: 12px; font-weight: 600;
  }
  .chip.on { border-color: var(--accent); color: var(--accent); background: rgba(39,225,193,.1); }
  .swatch { width: 30px; height: 30px; border-radius: 9px; border: 2px solid transparent; }
  .swatch.on { border-color: #fff; }
  input[type=text] {
    flex: 1; min-width: 120px; height: 38px; border-radius: 10px; background: #0F1628;
    color: var(--text); border: 1px solid var(--line); padding: 0 10px; font-size: 14px;
  }
  input[type=range] { flex: 1; accent-color: var(--accent); }
  .btn {
    height: 38px; padding: 0 14px; border-radius: 10px; border: 1px solid var(--line);
    background: #232E48; color: var(--text); font-weight: 700; font-size: 12.5px;
  }
  .btn.accent { background: var(--accent); color: #04231F; border-color: var(--accent); }
  .btn.wide { width: 100%; }
  #emojiGrid { display: flex; flex-wrap: wrap; gap: 4px; }
  #emojiGrid button { width: 38px; height: 38px; font-size: 22px; background: transparent; border: 0; }
  #layerList { display: flex; flex-direction: column; gap: 6px; }
  .layerRow {
    display: flex; align-items: center; gap: 8px; background: #0F1628;
    border: 1px solid var(--line); border-radius: 10px; padding: 6px 8px;
  }
  .layerRow.on { border-color: var(--accent); }
  .layerName { flex: 1; font-size: 12.5px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .layerBtn { width: 32px; height: 30px; border-radius: 8px; border: 1px solid var(--line); background: #1B2438; color: var(--text); }
  #toast {
    position: fixed; left: 12px; right: 12px; top: 12px; background: #232E48;
    border: 1px solid var(--line); color: var(--text); border-radius: 12px;
    padding: 10px 12px; font-size: 12.5px; text-align: center; opacity: 0;
    transform: translateY(-6px); transition: all .18s; pointer-events: none; z-index: 20;
  }
  #toast.on { opacity: 1; transform: translateY(0); }
</style>
</head>
<body>
  <div id="viewport">
    <div id="stageWrap">
      <div id="checker"></div>
      <canvas id="stage" width="512" height="512"></canvas>
      <canvas id="overlay" width="512" height="512"></canvas>
      <div id="empty">
        <b>Start a sticker</b>
        <div class="srcRow">
          <button class="srcCard" data-src="library" aria-label="Choose a photo from the gallery"><span class="g">🖼️</span>Gallery</button>
          <button class="srcCard" data-src="camera" aria-label="Take a photo"><span class="g">📷</span>Camera</button>
          <button class="srcCard" data-src="clipboard" aria-label="Paste an image"><span class="g">📋</span>Paste</button>
        </div>
        <div class="srcRow">
          <button class="srcCard" data-src="clip" aria-label="Turn a video or GIF into a sticker"><span class="g">🎞️</span>Video / GIF · 3s</button>
        </div>
        <span>Only use images you own or have permission to use.</span>
        <button id="srcClose" aria-label="Keep the current sticker" style="display:none;position:absolute;top:8px;right:10px;width:34px;height:34px;border-radius:17px;border:1px solid var(--line);background:var(--panel2);color:var(--text);font-size:15px">✕</button>
      </div>
    </div>
    <div id="hint"></div>
  </div>

  <div id="sheet"></div>

  <div id="tools">
    <button class="tool" data-tool="move"><span class="g">✥</span><span>MOVE</span></button>
    <button class="tool" data-tool="cut"><span class="g">✂️</span><span>CUTOUT</span></button>
    <button class="tool" data-tool="brush"><span class="g">🩹</span><span>ERASE</span></button>
    <button class="tool" data-tool="lasso"><span class="g">🌀</span><span>LASSO</span></button>
    <button class="tool" data-tool="shape"><span class="g">⭐</span><span>SHAPE</span></button>
    <button class="tool" data-tool="outline"><span class="g">🖌️</span><span>OUTLINE</span></button>
    <button class="tool" data-tool="text"><span class="g">T</span><span>TEXT</span></button>
    <button class="tool" data-tool="emoji"><span class="g">😀</span><span>EMOJI</span></button>
    <button class="tool" data-tool="pen"><span class="g">✏️</span><span>PEN</span></button>
    <button class="tool" data-tool="layers"><span class="g">☰</span><span>LAYERS</span></button>
  </div>

  <div id="toast"></div>

<script>
(function () {
  'use strict';

  var SIZE = 512;
  var PAD = 0.06;
  var LADDER = [
    { scale: 1, q: 0.92 }, { scale: 1, q: 0.82 }, { scale: 0.9, q: 0.78 },
    { scale: 0.9, q: 0.7 }, { scale: 0.8, q: 0.66 }, { scale: 0.8, q: 0.58 },
    { scale: 0.7, q: 0.5 }, { scale: 0.62, q: 0.45 }, { scale: 0.55, q: 0.4 },
    { scale: 0.46, q: 0.34 }
  ];
  var LIMIT = 100 * 1024;

  var stage = document.getElementById('stage');
  var overlay = document.getElementById('overlay');
  var ctx = stage.getContext('2d');
  var octx = overlay.getContext('2d');
  var viewport = document.getElementById('viewport');
  var wrap = document.getElementById('stageWrap');
  var empty = document.getElementById('empty');
  var sheet = document.getElementById('sheet');
  var hintEl = document.getElementById('hint');
  var toastEl = document.getElementById('toast');

  var base = document.createElement('canvas'); base.width = SIZE; base.height = SIZE;
  var bctx = base.getContext('2d');
  var mask = document.createElement('canvas'); mask.width = SIZE; mask.height = SIZE;
  var mctx = mask.getContext('2d');
  var autoMask = document.createElement('canvas'); autoMask.width = SIZE; autoMask.height = SIZE;
  var actx = autoMask.getContext('2d');
  var tmp = document.createElement('canvas'); tmp.width = SIZE; tmp.height = SIZE;
  var tctx = tmp.getContext('2d');

  var src = null;            // Image
  var srcW = 0, srcH = 0;
  var frame = { x: SIZE / 2, y: SIZE / 2, scale: 1, rot: 0 };
  var layers = [];           // {id,type,x,y,scale,rot,...}
  var selected = null;
  var tool = 'move';
  var brushMode = 'erase';
  var brushSize = 34;
  var zoom = 1;
  var tolerance = 40;
  var shape = 'none';
  var outline = { on: true, color: '#FFFFFF', width: 8 };
  var drawColor = '#FFFFFF';
  var penSize = 10;
  var textStyle = { font: 'sans', color: '#FFFFFF', stroke: false, shadow: true };
  var history = [], future = [];
  var animFrames = [];      // data: URLs, one per sampled frame
  var animDuration = 0;
  var animFps = 10;
  var gesture = null;
  var changed = false;
  var draftTimer = null;
  var pointerCount = 0;
  var fitScale = 1;
  var lassoRemove = false;

  // The source chooser lives inside this document on purpose: on Android a
  // React Native view drawn over a WebView does not reliably receive touches,
  // so the gallery/camera/paste buttons must belong to the WebView.
  document.querySelectorAll('[data-src]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      post('pick', { source: btn.getAttribute('data-src') });
    });
  });

  // -------------------------------------------------------------- messaging
  function post(type, payload) {
    try {
      var msg = JSON.stringify({ type: type, payload: payload || {} });
      if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(msg);
    } catch (e) {}
  }
  function toast(text) {
    toastEl.textContent = text;
    toastEl.classList.add('on');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { toastEl.classList.remove('on'); }, 2200);
  }
  function hint(text) {
    hintEl.textContent = text || '';
    hintEl.classList.toggle('on', !!text);
  }
  function uid() { return 'l' + Math.random().toString(36).slice(2, 9); }

  // -------------------------------------------------------------- history
  function snapshot() {
    return {
      mask: mask.toDataURL('image/png'),
      layers: JSON.parse(JSON.stringify(layers)),
      frame: { x: frame.x, y: frame.y, scale: frame.scale, rot: frame.rot },
      outline: { on: outline.on, color: outline.color, width: outline.width },
      selected: selected
    };
  }
  function pushHistory() {
    history.push(snapshot());
    if (history.length > 24) history.shift();
    future.length = 0;
    markChanged();
    emitState();
  }
  function restore(state) {
    layers = state.layers;
    frame = state.frame;
    outline = state.outline;
    selected = state.selected;
    var im = new Image();
    im.onload = function () {
      mctx.clearRect(0, 0, SIZE, SIZE);
      mctx.drawImage(im, 0, 0);
      render();
    };
    im.src = state.mask;
  }
  function undo() {
    if (!history.length) return;
    future.push(snapshot());
    restore(history.pop());
    render();
    emitState();
    markChanged();
  }
  function redo() {
    if (!future.length) return;
    history.push(snapshot());
    restore(future.pop());
    render();
    emitState();
    markChanged();
  }

  function markChanged() {
    changed = true;
    emitState();
    clearTimeout(draftTimer);
    draftTimer = setTimeout(function () {
      post('draft', {
        layers: layers,
        mask: mask.toDataURL('image/png'),
        frame: frame,
        outline: outline
      });
    }, 1400);
  }
  function emitState() {
    post('state', {
      canUndo: history.length > 0,
      canRedo: future.length > 0,
      hasImage: !!src,
      changed: changed,
      layers: layers.map(function (l) {
        return { id: l.id, label: layerLabel(l), type: l.type, visible: l.visible !== false };
      }),
      selected: selected,
      outline: outline,
      shape: shape
    });
  }
  function layerLabel(l) {
    if (l.type === 'text') return String(l.text).slice(0, 22);
    if (l.type === 'emoji') return 'Emoji ' + l.text;
    if (l.type === 'pen') return 'Drawing';
    return 'Layer';
  }

  // -------------------------------------------------------------- loading
  function load(opts) {
    if (opts.image) {
      var im = new Image();
      im.onload = function () {
        src = im;
        srcW = im.naturalWidth;
        srcH = im.naturalHeight;
        animFrames = opts.frames && opts.frames.length ? opts.frames : [];
        animDuration = opts.durationMs || 0;
        animFps = opts.fps || 10;
        post('source', { animated: animFrames.length > 1, frames: animFrames.length, durationMs: animDuration });
        empty.style.display = 'none';
        var fit = Math.min(SIZE / srcW, SIZE / srcH) * 0.94;
        frame = opts.frame || { x: SIZE / 2, y: SIZE / 2, scale: fit, rot: 0 };
        layers = opts.layers || [];
        outline = opts.outline || { on: true, color: '#FFFFFF', width: 8 };
        if (opts.mask) {
          var mm = new Image();
          mm.onload = function () {
            mctx.clearRect(0, 0, SIZE, SIZE);
            mctx.drawImage(mm, 0, 0);
            actx.clearRect(0, 0, SIZE, SIZE);
            actx.drawImage(mm, 0, 0);
            render(); emitState(); post('ready', {});
          };
          mm.src = opts.mask;
        } else {
          resetMask();
          render(); emitState(); post('ready', {});
        }
        selected = null;
      };
      im.onerror = function () { post('error', { message: 'That image could not be opened.' }); };
      im.src = opts.image;
    } else {
      post('ready', {});
    }
    if (opts.layers) layers = opts.layers;
  }

  function maskOpaque() {
    mctx.globalCompositeOperation = 'source-over';
    mctx.clearRect(0, 0, SIZE, SIZE);
    mctx.fillStyle = '#fff';
    mctx.fillRect(0, 0, SIZE, SIZE);
  }
  function resetMask() {
    maskOpaque();
    actx.clearRect(0, 0, SIZE, SIZE);
    actx.drawImage(mask, 0, 0);
  }

  // -------------------------------------------------------------- drawing
  function drawFrame(target) {
    target.save();
    target.translate(frame.x, frame.y);
    target.rotate(frame.rot);
    target.scale(frame.scale, frame.scale);
    target.drawImage(src, -srcW / 2, -srcH / 2, srcW, srcH);
    target.restore();
  }

  function outlineDraw(target) {
    if (!outline.on || outline.width <= 0) return;
    var w = outline.width;
    target.save();
    target.fillStyle = outline.color;
    var steps = 20;
    // Dilate the mask by stamping it around a ring; layer text/pens are not
    // outlined, only the cutout, which is what makes it read as a sticker.
    for (var i = 0; i < steps; i++) {
      var a = (Math.PI * 2 * i) / steps;
      target.globalAlpha = 1;
      target.drawImage(coloredMask(outline.color), Math.cos(a) * w, Math.sin(a) * w);
    }
    target.restore();
  }

  var colorMaskCache = { color: null, canvas: null };
  function coloredMask(color) {
    if (colorMaskCache.color === color) return colorMaskCache.canvas;
    var c = document.createElement('canvas'); c.width = SIZE; c.height = SIZE;
    var cc = c.getContext('2d');
    cc.drawImage(mask, 0, 0);
    cc.globalCompositeOperation = 'source-in';
    cc.fillStyle = color;
    cc.fillRect(0, 0, SIZE, SIZE);
    colorMaskCache = { color: color, canvas: c };
    return c;
  }

  function applyMaskToBase() {
    bctx.clearRect(0, 0, SIZE, SIZE);
    drawFrame(bctx);
    bctx.globalCompositeOperation = 'destination-in';
    bctx.drawImage(mask, 0, 0);
    bctx.globalCompositeOperation = 'source-over';
  }

  function drawLayer(target, l) {
    if (l.visible === false) return;
    target.save();
    target.translate(l.x, l.y);
    target.rotate(l.rot || 0);
    target.scale(l.scale || 1, l.scale || 1);
    if (l.type === 'text') {
      target.font = fontCss(l);
      target.textAlign = 'center';
      target.textBaseline = 'middle';
      if (l.shadow) {
        target.shadowColor = 'rgba(0,0,0,.45)';
        target.shadowBlur = 8;
        target.shadowOffsetY = 3;
      }
      if (l.stroke) {
        target.lineWidth = Math.max(2, l.size * 0.12);
        target.strokeStyle = l.strokeColor || '#000';
        target.lineJoin = 'round';
        target.strokeText(l.text, 0, 0);
        target.shadowColor = 'transparent';
      }
      target.fillStyle = l.color;
      target.fillText(l.text, 0, 0);
    } else if (l.type === 'emoji') {
      target.font = (l.size || 64) + 'px "Noto Color Emoji", sans-serif';
      target.textAlign = 'center';
      target.textBaseline = 'middle';
      target.fillText(l.text, 0, 0);
    } else if (l.type === 'pen') {
      target.strokeStyle = l.color;
      target.lineWidth = l.width;
      target.lineCap = 'round';
      target.lineJoin = 'round';
      target.beginPath();
      var pts = l.points;
      if (pts.length) {
        target.moveTo(pts[0][0], pts[0][1]);
        for (var i = 1; i < pts.length; i++) target.lineTo(pts[i][0], pts[i][1]);
        if (pts.length === 1) target.lineTo(pts[0][0] + 0.1, pts[0][1] + 0.1);
        target.stroke();
      }
    }
    target.restore();

    if (selected === l.id) {
      var b = layerBounds(l);
      target.save();
      target.strokeStyle = '#27E1C1';
      target.setLineDash([6, 5]);
      target.lineWidth = 2;
      target.strokeRect(b.x, b.y, b.w, b.h);
      target.restore();
    }
  }

  function fontCss(l) {
    var fam = l.font === 'serif' ? 'Georgia, serif'
      : l.font === 'mono' ? '"Roboto Mono", monospace'
      : l.font === 'condensed' ? '"Roboto Condensed", sans-serif'
      : 'Roboto, sans-serif';
    return '900 ' + (l.size || 52) + 'px ' + fam;
  }

  function measureText(l) {
    ctx.save();
    ctx.font = fontCss(l);
    var m = ctx.measureText(l.text);
    ctx.restore();
    var w = Math.max(m.width, (l.size || 52) * 0.4);
    var h = (l.size || 52) * 1.2;
    return { w: w, h: h };
  }

  function layerBounds(l) {
    var w = 120, h = 120;
    if (l.type === 'text') {
      var m = measureText(l);
      w = m.w + 16; h = m.h + 8;
    } else if (l.type === 'emoji') {
      w = (l.size || 64) * 1.1; h = (l.size || 64) * 1.2;
    } else if (l.type === 'pen') {
      var minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
      l.points.forEach(function (p) {
        minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
        minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
      });
      return { x: minX + l.x, y: minY + l.y, w: maxX - minX, h: maxY - minY };
    }
    var s = l.scale || 1;
    return { x: l.x - (w * s) / 2, y: l.y - (h * s) / 2, w: w * s, h: h * s };
  }

  function render() {
    ctx.clearRect(0, 0, SIZE, SIZE);
    if (!src) return;
    applyMaskToBase();
    if (outline.on) outlineDraw(ctx);
    ctx.drawImage(base, 0, 0);
    for (var i = 0; i < layers.length; i++) drawLayer(ctx, layers[i]);
    if (lassoPath && lassoPath.length > 1) {
      octx.clearRect(0, 0, SIZE, SIZE);
      octx.strokeStyle = '#27E1C1';
      octx.lineWidth = 2 / zoom;
      octx.setLineDash([7, 5]);
      octx.beginPath();
      octx.moveTo(lassoPath[0][0], lassoPath[0][1]);
      for (var j = 1; j < lassoPath.length; j++) octx.lineTo(lassoPath[j][0], lassoPath[j][1]);
      octx.stroke();
    } else {
      octx.clearRect(0, 0, SIZE, SIZE);
    }
  }

  // -------------------------------------------------------------- auto cutout
  function colorDistance(r1, g1, b1, r2, g2, b2) {
    var dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
    return Math.sqrt(dr * dr + dg * dg + db * db);
  }

  function autoCutout() {
    if (!src) return;
    pushHistory();
    var work = document.createElement('canvas'); work.width = SIZE; work.height = SIZE;
    var wctx = work.getContext('2d');
    drawFrame(wctx);
    var img = wctx.getImageData(0, 0, SIZE, SIZE);
    var d = img.data;
    // Sample the *photo's* border, not the canvas border: a fitted photo has
    // transparent padding around it, and averaging that padding would pick
    // black as the background colour and remove nothing.
    var halfW = (srcW / 2) * frame.scale;
    var halfH = (srcH / 2) * frame.scale;
    var bx0 = Math.max(0, Math.round(frame.x - halfW));
    var bx1 = Math.min(SIZE - 1, Math.round(frame.x + halfW));
    var by0 = Math.max(0, Math.round(frame.y - halfH));
    var by1 = Math.min(SIZE - 1, Math.round(frame.y + halfH));
    var samples = [];
    function sample(x, y) {
      x = Math.min(SIZE - 1, Math.max(0, x));
      y = Math.min(SIZE - 1, Math.max(0, y));
      var i = (y * SIZE + x) * 4;
      if (d[i + 3] > 8) samples.push([d[i], d[i + 1], d[i + 2]]);
    }
    for (var s = 0; s <= 24; s++) {
      var tx = Math.round(bx0 + ((bx1 - bx0) * s) / 24);
      var ty = Math.round(by0 + ((by1 - by0) * s) / 24);
      sample(tx, by0); sample(tx, by1); sample(bx0, ty); sample(bx1, ty);
    }
    sample(Math.round(frame.x), Math.round(frame.y));
    var avg = [0, 0, 0];
    samples.forEach(function (s) { avg[0] += s[0]; avg[1] += s[1]; avg[2] += s[2]; });
    avg = avg.map(function (v) { return samples.length ? v / samples.length : 0; });

    var threshold = tolerance * 2.4;
    var seen = new Uint8Array(SIZE * SIZE);
    var queue = [];
    function visit(x, y) {
      if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
      var p = y * SIZE + x;
      if (seen[p]) return;
      seen[p] = 1;
      var i = p * 4;
      if (d[i + 3] < 8) { queue.push([x, y]); return; }
      if (colorDistance(d[i], d[i + 1], d[i + 2], avg[0], avg[1], avg[2]) <= threshold) {
        queue.push([x, y]);
      }
    }
    for (var k = 0; k < SIZE; k++) { visit(k, 0); visit(k, SIZE - 1); visit(0, k); visit(SIZE - 1, k); }
    // Seed along the photo's own edge too, in case it fills the whole canvas.
    for (var s2 = 0; s2 <= 24; s2++) {
      var sx = Math.round(bx0 + ((bx1 - bx0) * s2) / 24);
      var sy = Math.round(by0 + ((by1 - by0) * s2) / 24);
      visit(sx, by0); visit(sx, by1); visit(bx0, sy); visit(bx1, sy);
    }
    while (queue.length) {
      var pt = queue.pop();
      var px = pt[0], py = pt[1];
      var idx = (py * SIZE + px) * 4;
      d[idx + 3] = 0;
      visit(px + 1, py); visit(px - 1, py); visit(px, py + 1); visit(px, py - 1);
    }
    // Feather the rim by a pixel so the cutout does not look like scissors.
    wctx.putImageData(img, 0, 0);
    mctx.globalCompositeOperation = 'source-over';
    mctx.clearRect(0, 0, SIZE, SIZE);
    mctx.filter = 'blur(1px)';
    mctx.drawImage(work, 0, 0);
    mctx.filter = 'none';
    // Keep only alpha: the work canvas is the source with removed pixels.
    mctx.globalCompositeOperation = 'source-in';
    mctx.fillStyle = '#fff';
    mctx.fillRect(0, 0, SIZE, SIZE);
    mctx.globalCompositeOperation = 'source-over';
    actx.clearRect(0, 0, SIZE, SIZE);
    actx.drawImage(mask, 0, 0);
    colorMaskCache.color = null;
    render(); markChanged(); emitState();
    toast('Background removed — brush to fix the edges');
  }

  // -------------------------------------------------------------- brushes
  function localPoint(e) {
    var r = stage.getBoundingClientRect();
    return [
      ((e.clientX - r.left) / r.width) * SIZE,
      ((e.clientY - r.top) / r.height) * SIZE
    ];
  }

  function brushAt(x, y, erase) {
    colorMaskCache.color = null;
    mctx.save();
    if (erase) {
      mctx.globalCompositeOperation = 'destination-out';
      mctx.beginPath();
      mctx.arc(x, y, brushSize / 2, 0, Math.PI * 2);
      mctx.fill();
    } else {
      mctx.globalCompositeOperation = 'source-over';
      mctx.beginPath();
      mctx.arc(x, y, brushSize / 2, 0, Math.PI * 2);
      mctx.clip();
      mctx.drawImage(autoMask, 0, 0);
    }
    mctx.restore();
    applyMaskToBase();
    render();
  }

  function applyShape(name) {
    if (!src) return;
    pushHistory();
    var p = new Path2D();
    if (name === 'circle') {
      p.arc(SIZE / 2, SIZE / 2, SIZE / 2 - 4, 0, Math.PI * 2);
    } else if (name === 'square') {
      p.rect(4, 4, SIZE - 8, SIZE - 8);
    } else if (name === 'rounded') {
      roundRect(p, 4, 4, SIZE - 8, SIZE - 8, 86);
    } else if (name === 'heart') {
      heart(p);
    } else if (name === 'star') {
      star(p);
    } else {
      return;
    }
    tctx.clearRect(0, 0, SIZE, SIZE);
    tctx.fillStyle = '#fff';
    tctx.fill(p);
    mctx.globalCompositeOperation = 'destination-in';
    mctx.drawImage(tmp, 0, 0);
    mctx.globalCompositeOperation = 'source-over';
    actx.clearRect(0, 0, SIZE, SIZE);
    actx.drawImage(mask, 0, 0);
    colorMaskCache.color = null;
    render(); markChanged(); emitState();
  }

  function roundRect(p, x, y, w, h, r) {
    p.moveTo(x + r, y);
    p.lineTo(x + w - r, y);
    p.quadraticCurveTo(x + w, y, x + w, y + r);
    p.lineTo(x + w, y + h - r);
    p.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    p.lineTo(x + r, y + h);
    p.quadraticCurveTo(x, y + h, x, y + h - r);
    p.lineTo(x, y + r);
    p.quadraticCurveTo(x, y, x + r, y);
    p.closePath();
  }
  function heart(p) {
    var c = SIZE / 2;
    p.moveTo(c, SIZE * 0.84);
    p.bezierCurveTo(SIZE * 0.06, SIZE * 0.56, SIZE * 0.18, SIZE * 0.12, c, SIZE * 0.32);
    p.bezierCurveTo(SIZE * 0.82, SIZE * 0.12, SIZE * 0.94, SIZE * 0.56, c, SIZE * 0.84);
    p.closePath();
  }
  function star(p) {
    var c = SIZE / 2, outer = SIZE * 0.46, inner = outer * 0.44;
    for (var i = 0; i < 10; i++) {
      var r = i % 2 ? inner : outer;
      var a = (Math.PI / 5) * i - Math.PI / 2;
      var x = c + Math.cos(a) * r, y = c + Math.sin(a) * r;
      if (i === 0) p.moveTo(x, y); else p.lineTo(x, y);
    }
    p.closePath();
  }

  function lassoCommit(removeInside) {
    if (!lassoPath || lassoPath.length < 3) { lassoPath = null; render(); return; }
    pushHistory();
    tctx.clearRect(0, 0, SIZE, SIZE);
    tctx.fillStyle = '#fff';
    tctx.beginPath();
    tctx.moveTo(lassoPath[0][0], lassoPath[0][1]);
    for (var i = 1; i < lassoPath.length; i++) tctx.lineTo(lassoPath[i][0], lassoPath[i][1]);
    tctx.closePath();
    tctx.fill();
    mctx.globalCompositeOperation = removeInside ? 'destination-out' : 'destination-in';
    mctx.drawImage(tmp, 0, 0);
    mctx.globalCompositeOperation = 'source-over';
    actx.clearRect(0, 0, SIZE, SIZE);
    actx.drawImage(mask, 0, 0);
    lassoPath = null;
    colorMaskCache.color = null;
    render(); markChanged(); emitState();
  }

  // -------------------------------------------------------------- layers
  function addText(text) {
    if (!src || !text.trim()) return;
    pushHistory();
    var l = {
      id: uid(), type: 'text', text: text.slice(0, 60),
      x: SIZE / 2, y: SIZE * 0.42, scale: 1, rot: 0,
      size: 56, font: textStyle.font, color: textStyle.color,
      stroke: textStyle.stroke, shadow: textStyle.shadow
    };
    layers.push(l); selected = l.id;
    render(); markChanged(); emitState();
  }
  function addEmoji(emoji) {
    if (!src) return;
    pushHistory();
    var l = { id: uid(), type: 'emoji', text: emoji, x: SIZE / 2, y: SIZE / 2, scale: 1, rot: 0, size: 84 };
    layers.push(l); selected = l.id;
    render(); markChanged(); emitState();
  }
  function addPen() {
    if (!src) return;
    var l = { id: uid(), type: 'pen', points: [], color: drawColor, width: penSize, x: 0, y: 0, scale: 1, rot: 0 };
    layers.push(l); selected = l.id;
    return l;
  }
  function deleteSelected() {
    if (!selected) return;
    pushHistory();
    layers = layers.filter(function (l) { return l.id !== selected; });
    selected = null;
    render(); markChanged(); emitState();
  }
  function moveLayer(dir) {
    var i = layers.findIndex(function (l) { return l.id === selected; });
    if (i < 0) return;
    var j = i + dir;
    if (j < 0 || j >= layers.length) return;
    pushHistory();
    var t = layers[i]; layers[i] = layers[j]; layers[j] = t;
    render(); markChanged(); emitState();
  }

  // -------------------------------------------------------------- gestures
  function hitTest(x, y) {
    for (var i = layers.length - 1; i >= 0; i--) {
      var l = layers[i];
      if (l.visible === false) continue;
      var s = l.scale || 1;
      var dx = x - l.x, dy = y - l.y;
      var cos = Math.cos(-(l.rot || 0)), sin = Math.sin(-(l.rot || 0));
      var lx = (dx * cos - dy * sin) / s, ly = (dx * sin + dy * cos) / s;
      var b = layerBounds(l);
      var cx = b.x + b.w / 2 - l.x, cy = b.y + b.h / 2 - l.y;
      var w = b.w / s, h = b.h / s;
      if (Math.abs(lx - cx) <= w / 2 + 6 && Math.abs(ly - cy) <= h / 2 + 6) return l;
    }
    return null;
  }

  var lassoPath = null;

  stage.addEventListener('pointerdown', function (e) {
    if (!src) return;
    stage.setPointerCapture(e.pointerId);
    pointerCount += 1;
    var p = localPoint(e);
    if (tool === 'brush') {
      pushHistory();
      gesture = { kind: 'brush', erase: brushMode === 'erase' };
      brushAt(p[0], p[1], gesture.erase);
      return;
    }
    if (tool === 'lasso') {
      lassoPath = [p];
      gesture = { kind: 'lasso' };
      return;
    }
    if (tool === 'pen') {
      pushHistory();
      var layer = addPen();
      layer.points.push([p[0] - layer.x, p[1] - layer.y]);
      gesture = { kind: 'pen', layer: layer };
      render();
      return;
    }
    if (tool === 'cut') {
      // Tap-to-remove is the gentlest way to clean a corner the flood fill kept.
      pushHistory();
      brushAt(p[0], p[1], true);
      brushAt(p[0] + 3, p[1], true);
      brushAt(p[0] - 3, p[1], true);
      gesture = { kind: 'cutTap' };
      return;
    }
    // Move tool: pick a layer, else move the photo, two fingers pinch it.
    var hit = hitTest(p[0], p[1]);
    selected = hit ? hit.id : null;
    gesture = {
      kind: 'move', target: hit, start: p,
      startX: hit ? hit.x : frame.x,
      startY: hit ? hit.y : frame.y,
      startScale: hit ? (hit.scale || 1) : frame.scale,
      startRot: hit ? (hit.rot || 0) : frame.rot,
      pointers: [[e.pointerId, p[0], p[1]]],
      moved: false
    };
    render(); emitState();
  });

  stage.addEventListener('pointermove', function (e) {
    if (!gesture) return;
    var p = localPoint(e);
    if (gesture.kind === 'brush') {
      brushAt(p[0], p[1], gesture.erase);
      return;
    }
    if (gesture.kind === 'lasso' && lassoPath) {
      lassoPath.push(p);
      render();
      return;
    }
    if (gesture.kind === 'pen' && gesture.layer) {
      gesture.layer.points.push([p[0] - gesture.layer.x, p[1] - gesture.layer.y]);
      render();
      return;
    }
    if (gesture.kind === 'move') {
      gesture.moved = true;
      var target = gesture.target;
      if (e.isPrimary === false || pointerCount > 1) {
        // Track the two fingers for pinch + twist around their midpoint.
        var list = gesture.pointers.filter(function (q) { return q[0] !== e.pointerId; });
        list.push([e.pointerId, p[0], p[1]]);
        gesture.pointers = list;
        if (list.length >= 2) {
          if (!gesture.pinch) {
            gesture.pinch = {
              dist: Math.max(1, Math.hypot(list[0][1] - list[1][1], list[0][2] - list[1][2])),
              angle: Math.atan2(list[1][2] - list[0][2], list[1][1] - list[0][1]),
              scale: target ? (target.scale || 1) : frame.scale,
              rot: target ? (target.rot || 0) : frame.rot
            };
          }
          var dist = Math.max(1, Math.hypot(list[0][1] - list[1][1], list[0][2] - list[1][2]));
          var angle = Math.atan2(list[1][2] - list[0][2], list[1][1] - list[0][1]);
          var nextScale = Math.min(6, Math.max(0.15, gesture.pinch.scale * (dist / gesture.pinch.dist)));
          var nextRot = gesture.pinch.rot + (angle - gesture.pinch.angle);
          if (target) { target.scale = nextScale; target.rot = nextRot; }
          else { frame.scale = nextScale; frame.rot = nextRot; }
          render();
          return;
        }
      }
      var dx = p[0] - gesture.start[0];
      var dy = p[1] - gesture.start[1];
      if (target) {
        target.x = gesture.startX + dx;
        target.y = gesture.startY + dy;
      } else {
        frame.x = gesture.startX + dx;
        frame.y = gesture.startY + dy;
      }
      render();
      return;
    }
  });

  function endGesture(e) {
    pointerCount = Math.max(0, pointerCount - 1);
    if (!gesture) return;
    if (gesture.kind === 'lasso') { lassoCommit(lassoRemove); gesture = null; return; }
    if (gesture.kind === 'move' && gesture.moved) markChanged();
    if (gesture.kind === 'brush' || gesture.kind === 'pen' || gesture.kind === 'cutTap') markChanged();
    gesture = null;
    render(); emitState();
  }
  stage.addEventListener('pointerup', endGesture);
  stage.addEventListener('pointercancel', endGesture);
  stage.addEventListener('pointerleave', function (e) { if (gesture && gesture.kind === 'brush') endGesture(e); });

  // Wheel zoom for desktop/preview testing; pinch handled above for layers.
  viewport.addEventListener('wheel', function (e) {
    e.preventDefault();
    zoom = Math.min(3, Math.max(1, zoom - e.deltaY * 0.0015));
    applyZoom();
  }, { passive: false });

  function applyZoom() {
    wrap.style.transform = 'scale(' + fitScale * zoom + ')';
    hint(zoom > 1 ? 'Pinch with two fingers to rotate and resize, drag to move' : '');
  }

  // The stage is a 512 px document; the phone is narrower, so it is fitted to
  // the viewport and the fit is composed with the user's zoom. Pointer maths
  // stays correct because every gesture reads the live bounding rect.
  function fitStage() {
    var r = viewport.getBoundingClientRect();
    fitScale = Math.min((r.width - 20) / SIZE, (r.height - 20) / SIZE, 1);
    if (fitScale <= 0) fitScale = 0.6;
    applyZoom();
  }
  window.addEventListener('resize', fitStage);

  // -------------------------------------------------------------- export
  function compose(scale) {
    var out = document.createElement('canvas');
    out.width = Math.round(SIZE * scale);
    out.height = Math.round(SIZE * scale);
    var oc = out.getContext('2d');
    var pad = Math.round(out.width * PAD);
    // The composite is drawn into a padded square, so nothing touches the edge.
    oc.drawImage(stage, pad, pad, out.width - pad * 2, out.height - pad * 2);
    return out;
  }

  function bytesOf(dataUrl) {
    var i = dataUrl.indexOf(',');
    var b64 = dataUrl.slice(i + 1);
    var pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
    return Math.floor((b64.length * 3) / 4) - pad;
  }

  // -------------------------------------------------------------- animation
  // Animated WebP is not something canvas can encode directly, but every frame
  // *can* be encoded as a still WebP. This muxer wraps those stills in ANMF
  // chunks, which is exactly what an animated WebP file is.
  function u32(n) {
    return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
  }
  function u24(n) {
    return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];
  }
  function riffChunk(tag, data) {
    var out = [];
    for (var i = 0; i < 4; i++) out.push(tag.charCodeAt(i));
    out = out.concat(u32(data.length), data);
    if (data.length % 2) out.push(0);
    return out;
  }
  function frameChunks(bytes) {
    // Keep only ALPH / VP8 / VP8L: the frame payload, without its own container.
    var out = [];
    var i = 12;
    while (i + 8 <= bytes.length) {
      var tag = String.fromCharCode(bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]);
      var len = bytes[i + 4] | (bytes[i + 5] << 8) | (bytes[i + 6] << 16) | (bytes[i + 7] << 24);
      var end = i + 8 + len + (len % 2);
      if (tag === 'ALPH' || tag === 'VP8 ' || tag === 'VP8L') {
        for (var j = i; j < Math.min(end, bytes.length); j++) out.push(bytes[j]);
      }
      i = end;
    }
    return out;
  }
  function muxAnimated(frames, w, h, delayMs) {
    var vp8x = [0x12, 0, 0, 0].concat(u24(w - 1), u24(h - 1));
    var anim = [0, 0, 0, 0, 0, 0];
    var body = [];
    frames.forEach(function (bytes) {
      var header = u24(0)
        .concat(u24(0), u24(w - 1), u24(h - 1), u24(delayMs), [0])
        .concat(frameChunks(bytes));
      body = body.concat(riffChunk('ANMF', header));
    });
    var chunks = riffChunk('VP8X', vp8x).concat(riffChunk('ANIM', anim), body);
    var file = [82, 73, 70, 70].concat(u32(chunks.length + 4), [87, 69, 66, 80], chunks);
    return new Uint8Array(file);
  }
  function base64Of(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }
  function bytesOfBase64(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function loadImage(url) {
    return new Promise(function (resolve, reject) {
      var im = new Image();
      im.onload = function () { resolve(im); };
      im.onerror = reject;
      im.src = url;
    });
  }

  async function exportAnimated(keepSelection) {
    var first = src;
    var firstW = srcW, firstH = srcH;
    var ANIM_LIMIT = 500 * 1024;
    try {
      // A coarser rung also drops frames, so the encoder never has to encode
      // the full 30-frame set at every quality step.
      for (var r = 0; r < LADDER.length; r += 2) {
        var step = LADDER[r];
        var w = Math.round(SIZE * step.scale);
        var sample = Math.max(1, Math.round(animFps / Math.max(3, step.fps)));
        var stills = [];
        for (var i = 0; i < animFrames.length; i += sample) {
          var im = await loadImage(animFrames[i]);
          src = im; srcW = im.naturalWidth; srcH = im.naturalHeight;
          render();
          var url = compose(step.scale).toDataURL('image/webp', step.q);
          stills.push(bytesOfBase64(url.slice(url.indexOf(',') + 1)));
        }
        var delay = Math.round(1000 / Math.max(3, Math.min(step.fps, animFps)) * sample);
        var file = muxAnimated(stills, w, w, delay);
        if (file.length <= ANIM_LIMIT) {
          src = first; srcW = firstW; srcH = firstH;
          selected = keepSelection; render();
          post('exported', {
            base64: 'data:image/webp;base64,' + base64Of(file),
            bytes: file.length,
            width: w,
            height: w,
            quality: step.q,
            format: 'image/webp',
            kind: 'animated',
            durationMs: animDuration,
            frames: stills.length,
            fits: true,
            layers: {
              version: 1,
              frame: frame,
              outline: outline,
              layers: layers,
              shape: shape,
              mask: mask.toDataURL('image/png')
            }
          });
          return;
        }
      }
      src = first; srcW = firstW; srcH = firstH;
      selected = keepSelection; render();
      post('error', { message: 'This clip is too detailed to fit in 500 KB.' });
    } catch (e) {
      src = first; srcW = firstW; srcH = firstH;
      selected = keepSelection; render();
      post('error', { message: 'Could not encode the animation.' });
    }
  }

  /** Reopen the source chooser over whatever is loaded, for a fresh start. */
  function openSources() {
    document.getElementById('srcClose').style.display = src ? 'block' : 'none';
    empty.style.display = 'flex';
  }

  function exportSticker() {
    if (!src) { post('error', { message: 'Add an image first.' }); return; }
    if (animFrames.length > 1) {
      var keepAnim = selected;
      selected = null; lassoPath = null; render();
      post('encoding', { kind: 'animated' });
      exportAnimated(keepAnim);
      return;
    }
    // The dashed selection box and lasso preview are UI, never pixels.
    var keepSelection = selected;
    selected = null;
    lassoPath = null;
    render();
    var best = null;
    for (var i = 0; i < LADDER.length; i++) {
      var step = LADDER[i];
      var canvas = compose(step.scale);
      var dataUrl = canvas.toDataURL('image/webp', step.q);
      if (dataUrl.indexOf('data:image/webp') !== 0) {
        dataUrl = canvas.toDataURL('image/png');
      }
      var bytes = bytesOf(dataUrl);
      best = {
        base64: dataUrl,
        bytes: bytes,
        width: canvas.width,
        height: canvas.height,
        quality: step.q,
        scale: step.scale,
        format: dataUrl.indexOf('webp') >= 0 ? 'image/webp' : 'image/png'
      };
      if (bytes <= LIMIT) break;
    }
    if (!best) { post('error', { message: 'Export failed.' }); return; }
    post('exported', {
      base64: best.base64,
      bytes: best.bytes,
      width: best.width,
      height: best.height,
      quality: best.quality,
      format: best.format,
      kind: 'static',
      fits: best.bytes <= LIMIT,
      layers: {
        version: 1,
        frame: frame,
        outline: outline,
        layers: layers,
        shape: shape,
        // Kept so the sticker reopens with the exact cutout, not a guess.
        mask: mask.toDataURL('image/png')
      }
    });
    selected = keepSelection;
    render();
  }

  // -------------------------------------------------------------- UI
  var PANELS = {};
  var TOOLS = document.querySelectorAll('.tool');

  function selectTool(name) {
    tool = name;
    TOOLS.forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-tool') === name); });
    var panel = PANELS[name];
    if (typeof panel === 'function') {
      renderLayers();
    } else if (panel) {
      sheet.innerHTML = panel;
      sheet.classList.add('on');
      bindPanel(name);
    } else {
      sheet.classList.remove('on');
      sheet.innerHTML = '';
    }
    if (name === 'move') selected = selected;
    render(); emitState();
  }

  function bindPanel(name) {
    var q = function (sel) { return sheet.querySelector(sel); };
    var qa = function (sel) { return Array.prototype.slice.call(sheet.querySelectorAll(sel)); };
    qa('[data-act]').forEach(function (el) {
      el.addEventListener('click', function () {
        var act = el.getAttribute('data-act');
        if (act === 'auto') autoCutout();
        if (act === 'reset') { pushHistory(); resetMask(); colorMaskCache.color = null; render(); markChanged(); }
        if (act === 'erase') { brushMode = 'erase'; selectTool('brush'); }
        if (act === 'restore') { brushMode = 'restore'; selectTool('brush'); }
        if (act === 'delete') deleteSelected();
        if (act === 'up') moveLayer(1);
        if (act === 'down') moveLayer(-1);
        if (act === 'addText') {
          var input = q('#textInput');
          addText(input.value);
          input.value = '';
        }
        if (act === 'close') selectTool('move');
      });
    });
    qa('[data-mode]').forEach(function (el) {
      el.addEventListener('click', function () {
        lassoRemove = el.getAttribute('data-mode') === 'cut';
        selectTool('lasso');
      });
    });
    var range = q('#brushSize');
    if (range) range.addEventListener('input', function () { brushSize = +range.value; });
    var zoomRange = q('#zoomRange');
    if (zoomRange) zoomRange.addEventListener('input', function () { zoom = +zoomRange.value; applyZoom(); });
    var tol = q('#tolerance');
    if (tol) tol.addEventListener('input', function () { tolerance = +tol.value; });
    qa('[data-shape]').forEach(function (el) {
      el.addEventListener('click', function () {
        shape = el.getAttribute('data-shape');
        if (shape !== 'none') applyShape(shape);
        qa('[data-shape]').forEach(function (e2) { e2.classList.toggle('on', e2 === el); });
      });
    });
    qa('[data-outline]').forEach(function (el) {
      el.addEventListener('click', function () {
        outline.color = el.getAttribute('data-outline');
        qa('[data-outline]').forEach(function (e2) { e2.classList.toggle('on', e2 === el); });
        render(); markChanged();
      });
    });
    var ow = q('#outlineWidth');
    if (ow) ow.addEventListener('input', function () { outline.width = +ow.value; render(); markChanged(); });
    var ot = q('#outlineOn');
    if (ot) ot.addEventListener('click', function () {
      outline.on = !outline.on;
      ot.classList.toggle('on', outline.on);
      ot.textContent = outline.on ? 'Outline on' : 'Outline off';
      render(); markChanged();
    });
    qa('[data-font]').forEach(function (el) {
      el.addEventListener('click', function () {
        textStyle.font = el.getAttribute('data-font');
        qa('[data-font]').forEach(function (e2) { e2.classList.toggle('on', e2 === el); });
      });
    });
    qa('[data-color]').forEach(function (el) {
      el.addEventListener('click', function () {
        drawColor = el.getAttribute('data-color');
        textStyle.color = drawColor;
        qa('[data-color]').forEach(function (e2) { e2.classList.toggle('on', e2 === el); });
      });
    });
    qa('[data-toggle]').forEach(function (el) {
      el.addEventListener('click', function () {
        var key = el.getAttribute('data-toggle');
        textStyle[key] = !textStyle[key];
        el.classList.toggle('on', !!textStyle[key]);
      });
    });
    var pen = q('#penSize');
    if (pen) pen.addEventListener('input', function () { penSize = +pen.value; });
    qa('[data-emoji]').forEach(function (el) {
      el.addEventListener('click', function () { addEmoji(el.textContent); });
    });
    qa('[data-layer]').forEach(function (el) {
      el.addEventListener('click', function () {
        selected = el.getAttribute('data-layer');
        render(); emitState();
        selectTool('layers');
      });
    });
  }

  function swatches(selectedColor) {
    var colors = ['#FFFFFF', '#111111', '#FF2D95', '#27E1C1', '#FFD166', '#7C5CFF', '#FF5A5F', '#2D9CDB'];
    return colors.map(function (c) {
      return '<button class="swatch ' + (c === selectedColor ? 'on' : '') + '" data-color="' + c +
        '" style="background:' + c + '" aria-label="Colour ' + c + '"></button>';
    }).join('');
  }

  PANELS.move = '<div class="row"><span class="label">GESTURE</span><span style="font-size:12px;color:#8C9AB6">Drag to move · pinch to resize and rotate</span></div>' +
    '<div class="row"><span class="label">ZOOM</span><input id="zoomRange" type="range" min="1" max="3" step="0.05" value="1" /><button class="btn" data-act="close">Done</button></div>';

  PANELS.cut = '<div class="row"><button class="btn accent" data-act="auto">✨ Remove background</button>' +
    '<button class="btn" data-act="reset">Reset</button></div>' +
    '<div class="row"><span class="label">STRENGTH</span><input id="tolerance" type="range" min="10" max="90" value="40" /></div>' +
    '<div class="row"><span class="label">FIX</span><button class="btn" data-act="erase">Erase</button><button class="btn" data-act="restore">Restore</button></div>';

  PANELS.brush = '<div class="row"><span class="label">MODE</span>' +
    '<button class="btn ' + (brushMode === 'erase' ? 'accent' : '') + '" data-act="erase">Erase</button>' +
    '<button class="btn ' + (brushMode === 'restore' ? 'accent' : '') + '" data-act="restore">Restore</button></div>' +
    '<div class="row"><span class="label">SIZE</span><input id="brushSize" type="range" min="8" max="120" value="' + brushSize + '" /></div>' +
    '<div class="row"><button class="btn wide" data-act="close">Done</button></div>';

  PANELS.lasso = '<div class="row"><span class="label">LASSO</span><span style="font-size:12px;color:#8C9AB6">Draw around the part you want. Every stroke is undoable.</span></div>' +
    '<div class="row"><button class="btn ' + (lassoRemove ? '' : 'accent') + '" data-mode="keep">Keep inside</button>' +
    '<button class="btn ' + (lassoRemove ? 'accent' : '') + '" data-mode="cut">Cut hole</button></div>';

  PANELS.shape = '<div class="row"><span class="label">SHAPE</span>' +
    ['none', 'circle', 'square', 'rounded', 'heart', 'star'].map(function (s) {
      return '<button class="chip ' + (shape === s ? 'on' : '') + '" data-shape="' + s + '">' +
        (s === 'none' ? 'None' : s[0].toUpperCase() + s.slice(1)) + '</button>';
    }).join('') + '</div>';

  PANELS.outline = '<div class="row"><button class="btn ' + (outline.on ? 'accent' : '') + '" id="outlineOn">' +
    (outline.on ? 'Outline on' : 'Outline off') + '</button>' +
    '<input id="outlineWidth" type="range" min="0" max="24" value="' + outline.width + '" /></div>' +
    '<div class="row"><span class="label">COLOUR</span>' + ['#FFFFFF', '#111111', '#27E1C1', '#FF2D95', '#FFD166', '#7C5CFF'].map(function (c) {
      return '<button class="swatch ' + (outline.color === c ? 'on' : '') + '" data-outline="' + c + '" style="background:' + c + '"></button>';
    }).join('') + '</div>';

  PANELS.text = '<div class="row"><input id="textInput" type="text" placeholder="Type something…" />' +
    '<button class="btn accent" data-act="addText">Add</button></div>' +
    '<div class="row"><span class="label">FONT</span>' +
    ['sans', 'serif', 'mono', 'condensed'].map(function (f) {
      return '<button class="chip ' + (textStyle.font === f ? 'on' : '') + '" data-font="' + f + '">' + f.toUpperCase() + '</button>';
    }).join('') + '</div>' +
    '<div class="row"><span class="label">COLOUR</span>' + swatches(textStyle.color) + '</div>' +
    '<div class="row"><button class="chip ' + (textStyle.stroke ? 'on' : '') + '" data-toggle="stroke">Stroke</button>' +
    '<button class="chip ' + (textStyle.shadow ? 'on' : '') + '" data-toggle="shadow">Shadow</button>' +
    '<button class="btn" data-act="delete">Delete layer</button></div>';

  PANELS.emoji = '<div class="row"><span class="label">STICKER</span></div><div id="emojiGrid">' +
    ['😂', '😍', '🔥', '💯', '✨', '🎉', '😎', '🥳', '😭', '🤯', '👑', '💖', '🌈', '🍕', '⚡', '🌟', '💀', '🦄', '🎯', '👏', '🙌', '💥', '🍀', '❤️'].map(function (e) {
      return '<button data-emoji>' + e + '</button>';
    }).join('') + '</div>';

  PANELS.pen = '<div class="row"><span class="label">COLOUR</span>' + swatches(drawColor) + '</div>' +
    '<div class="row"><span class="label">SIZE</span><input id="penSize" type="range" min="2" max="40" value="' + penSize + '" />' +
    '<button class="btn" data-act="delete">Delete</button></div>';

  PANELS.layers = function () { return ''; };

  TOOLS.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var name = btn.getAttribute('data-tool');
      selectTool(name);
      if (name === 'layers') renderLayers();
    });
  });

  function renderLayers() {
    var html = '<div id="layerList">';
    if (!layers.length) {
      html += '<div style="font-size:12px;color:#8C9AB6;padding:6px 2px">Add text, emoji or a drawing to see layers here.</div>';
    }
    for (var i = layers.length - 1; i >= 0; i--) {
      var l = layers[i];
      html += '<div class="layerRow ' + (selected === l.id ? 'on' : '') + '" data-layer="' + l.id + '">' +
        '<span class="layerName">' + layerLabel(l) + '</span></div>';
    }
    html += '</div>';
    html += '<div class="row" style="margin-top:10px"><button class="btn" data-act="up">Bring forward</button>' +
      '<button class="btn" data-act="down">Send back</button><button class="btn" data-act="delete">Delete</button></div>' +
      '<div class="row"><button class="btn wide" data-act="close">Done</button></div>';
    sheet.innerHTML = html;
    bindPanel('layers');
  }

  document.querySelector('[data-tool="move"]').classList.add('on');
  selectTool('move');
  fitStage();

  document.getElementById('srcClose').onclick = function () { empty.style.display = 'none'; };

  window.LIVON = {
    load: load,
    openSources: openSources,
    exportSticker: exportSticker,
    undo: undo,
    redo: redo,
    setTool: selectTool,
    deleteSelected: deleteSelected,
    setOutline: function (o) { outline = o; render(); markChanged(); }
  };

  post('ready', {});
})();
</script>
</body>
</html>`;
