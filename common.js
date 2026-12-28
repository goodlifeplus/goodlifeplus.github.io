"use strict";
const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };
const memory = { get(k) { try { return localStorage.getItem(k) || ""; } catch { return ""; } },
  set(k, v) { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch { /* private mode */ } } };

// The sign-in lives only in the open page: closing the page signs out.
const session = { get(k) { try { return sessionStorage.getItem(k) || ""; } catch { return ""; } },
  set(k, v) { try { v ? sessionStorage.setItem(k, v) : sessionStorage.removeItem(k); } catch { /* private mode */ } } };
/** Also signs out after 15 minutes without a touch, or awayMinutes in another app. Returns a check for use at page load. */
function autoSignOut(signedIn, leave, awayMinutes) {
  const older = (key, minutes) => Number(session.get(key)) > 0 && Date.now() - Number(session.get(key)) > minutes * 60000;
  const expired = () => Boolean(signedIn()) && (older("left", awayMinutes) || older("used", 15));
  const used = () => { if (!expired()) session.set("used", String(Date.now())); };
  const check = () => { if (expired()) leave("לא היה שימוש כמה דקות, אז התנתקת. צריך להיכנס שוב."); };
  for (const type of ["pointerdown", "keydown", "input"]) document.addEventListener(type, () => { check(); used(); }, true);
  document.addEventListener("visibilitychange", () => { if (document.hidden) session.set("left", String(Date.now())); else { check(); session.set("left", ""); } });
  setInterval(check, 20000);
  const atLoad = expired();
  session.set("left", "");  // a reload also marks the page as left
  return () => atLoad;
}

/** A barcode inside other text: always from left to right, and without marks that could turn the text around it. */
const cleanCode = b => String(b).replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, "");
const codeText = b => `\u2066${cleanCode(b)}\u2069`;
/** The barcode line under the name of a product, the same on every screen. */
const codeRow = b => b ? el("div", { className: "code" }, "ברקוד: ", el("bdi", { dir: "ltr", textContent: cleanCode(b) })) : "";
/** The barcode on a line of its own under a message, always written from left to right. */
const codeLine = b => b ? `\nברקוד: ${codeText(b)}` : "";
/** Puts a text on the screen. Each barcode in it is a piece of its own, so copying it gives the barcode without the direction marks. */
const write = (box, text) => box.replaceChildren(...String(text || "").split(/\u2066([^\u2066\u2069]*)\u2069/).map((s, i) => i % 2 ? el("bdi", { dir: "ltr", textContent: s }) : s));
function message(text, good) { const m = $("msg"); write(m, text); m.className = good ? "good" : "bad"; m.hidden = !text; }

/** One call that never waits forever: no answer in 20 seconds is the same as no connection (.status 0). */
async function timed(url, options) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), CONFIG.timeout || 20000);
  try {
    const r = await fetch(url, { ...options, signal: stop.signal });
    return { ok: r.ok, status: r.status, data: await r.json().catch(e => { if (stop.signal.aborted) throw e; return null; }) };
  } catch { throw Object.assign(new Error(stop.signal.aborted ? "השרת לא ענה בזמן. כדאי לנסות שוב." : "אין חיבור לאינטרנט. כדאי לנסות שוב."), { status: 0 }); }
  finally { clearTimeout(timer); }
}

/** Calls the server. Throws an Error with .status (0 = no connection). */
async function request(path, body, token) {
  const headers = { apikey: CONFIG.key, "Content-Type": "application/json" };
  if (token) headers.Authorization = "Bearer " + token;
  const r = await timed(CONFIG.url + path, { method: "POST", headers, body: JSON.stringify(body) });
  if (!r.ok) throw Object.assign(new Error("הייתה תקלה. כדאי לנסות שוב."), { status: r.status, data: r.data });
  return r.data;
}

/** Is the last digit of an EAN or UPC code right? */
const checkOk = b => /^(\d{8}|\d{12,13})$/.test(b) && [...b].reverse().reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0) % 10 === 0;
/** Ways the register may keep the same barcode, best first: other leading zeros, a stray ";", or without the last digit. */
function sameCode(code) {
  const c = code.trim(), all = [c, c.toUpperCase(), c.replace(/^0+/, ""), "0" + c, "00" + c, c + ";", ";" + c];
  if (/^\d{13}$/.test(c) && checkOk(c) && !checkOk(c.slice(0, 12))) all.push(c.slice(0, 12));
  return [...new Set(all)].filter(b => b && b !== "0;" && b !== ";");
}

/** Catalog barcodes that differ only by zeros in front. A person chooses between them only when the code itself is not in the catalog:
 *  the scanner always gives 0788... as 788..., the same as the register, so the item with exactly this code is the one the register sells. */
const twins = (code, has) => { if (has(code.trim())) return []; const c = code.trim().replace(/^0+/, ""); return /^\d{6,}$/.test(c) ? [c, "0" + c, "00" + c].filter(has) : []; };

/** Other codes that differ from this one only by zeros in front or a stray ";". The screen offers their products next to the one that was opened. */
const alike = code => { const c = code.trim().replace(/^;|;$/g, "").replace(/^0+/, ""); return /^\d{2,}$/.test(c) ? [..."012345"].map(n => "0".repeat(n) + c).concat(c + ";", ";" + c).filter(b => b !== code) : []; };

/** Barcode scanning with the phone camera. Uses the phone's own reader, and zxing where there is none (iPhone) or when it finds nothing. */
const scanner = {
  stream: null, timer: null, active: false, audio: null, run: 0, last: "", times: 0,
  known: () => null,  // set by each page: is this barcode in the catalog? null = the list is not here
  beep() {
    if (navigator.vibrate) navigator.vibrate(80);
    try { const o = this.audio.createOscillator(), g = this.audio.createGain(); o.frequency.value = 1000; g.gain.value = 0.15; o.connect(g).connect(this.audio.destination); o.start(); o.stop(this.audio.currentTime + 0.12); } catch { /* no sound */ }
  },
  /** Tells the person what happened to a reading, when the camera stays open: a high sound for added, a low one for not added. */
  told(added) {
    if (!this.active) return;
    this.tools.tip.textContent = added ? "נוסף לרשימה. אפשר לעבור למוצר הבא." : "לא נוסף. ההסבר כתוב בהודעה."; if (added) return this.beep();
    if (navigator.vibrate) navigator.vibrate([200, 80, 200]);
    try { const o = this.audio.createOscillator(), g = this.audio.createGain(); o.frequency.value = 280; g.gain.value = 0.2; o.connect(g).connect(this.audio.destination); o.start(); o.stop(this.audio.currentTime + 0.35); } catch { /* no sound */ }
  },
  stop() {
    this.active = false; this.run++; clearTimeout(this.timer); this.timer = null; this.last = ""; this.times = 0;
    if (this.stream) { this.stream.getTracks().forEach(t => t.stop()); this.stream = null; }
    $("video").srcObject = null; $("camera").hidden = true;
  },
  /** How many times in a row a code must be read. Codes in the catalog pass quickly; short ones are often a piece of a longer barcode. */
  needed(code, format) {
    const loose = format === "itf" || format === "codabar", strong = ["ean_13", "upc_a", "code_128"].includes(format), known = this.known(code);
    if (loose && code.length < 6) return Infinity;
    if (known) return strong ? 2 : loose ? 4 : 3;
    return known === null ? strong ? 3 : 8 : strong ? 5 : 15;
  },
  /** Counts a reading. True when the code can be trusted. */
  sure(code, format) {
    if (["ean_13", "ean_8", "upc_a"].includes(format) && !checkOk(code)) return false;
    this.times = code === this.last ? this.times + 1 : 1; this.last = code;
    return this.times >= this.needed(code, format);
  },
  /** The part of the camera picture inside the frame on the screen. */
  frame(video) {
    const W = video.videoWidth, H = video.videoHeight, scale = Math.max(video.clientWidth / W, video.clientHeight / H) || 1;
    const w = Math.min(W, video.clientWidth / scale || W) * 0.92, h = Math.min(H, video.clientHeight / scale || H) * 0.5;
    return { x: (W - w) / 2, y: (H - h) / 2, w, h };
  },
  canvas: document.createElement("canvas"),
  cut(video, f, most) {
    const k = Math.min(1, most / f.w), c = this.canvas; c.width = Math.round(f.w * k); c.height = Math.round(f.h * k);
    c.getContext("2d", { willReadFrequently: true }).drawImage(video, f.x, f.y, f.w, f.h, 0, 0, c.width, c.height); return c;
  },
  /** One reading with the phone's own reader: the barcode nearest to the middle of the frame. */
  async native(detector, video, turn) {
    const f = this.frame(video), whole = turn % 3 === 2, list = await detector.detect(whole ? video : this.cut(video, f, 1920));
    const middle = whole ? [f.x + f.w / 2, f.y + f.h / 2] : [this.canvas.width / 2, this.canvas.height / 2];
    return list.map(c => { const b = c.boundingBox, x = b.x + b.width / 2, y = b.y + b.height / 2; return { code: c.rawValue.trim(), format: c.format, away: Math.hypot(x - middle[0], y - middle[1]), inside: !whole || (Math.abs(x - middle[0]) < f.w / 2 && Math.abs(y - middle[1]) < f.h / 2) }; })
      .filter(c => c.code && c.inside).sort((a, b) => a.away - b.away)[0];
  },
  loading: null,
  zxing() { return this.loading ??= new Promise((ok, no) => window.ZXing ? ok() : document.head.append(el("script", { src: "zxing.min.js?v=0.23.0", onload: ok, onerror: no }))).catch(e => { this.loading = null; throw e; }); },
  decoder: null,
  /** One reading with zxing. The two ways to tell black from white take turns, and so do two picture sizes. */
  byZxing(video, turn) {
    const Z = window.ZXing;
    if (!this.decoder) { this.decoder = new Z.MultiFormatReader(); this.decoder.setHints(new Map([[Z.DecodeHintType.TRY_HARDER, true], [Z.DecodeHintType.POSSIBLE_FORMATS, ["EAN_13", "EAN_8", "UPC_A", "UPC_E", "CODE_128", "CODE_39", "CODE_93", "ITF", "CODABAR"].map(n => Z.BarcodeFormat[n])]])); }
    const source = new Z.HTMLCanvasElementLuminanceSource(this.cut(video, this.frame(video), turn % 4 < 2 ? 1280 : 800));
    try { const r = this.decoder.decodeWithState(new Z.BinaryBitmap(turn % 2 ? new Z.GlobalHistogramBinarizer(source) : new Z.HybridBinarizer(source))); return { code: r.getText().trim(), format: Z.BarcodeFormat[r.getBarcodeFormat()].toLowerCase() }; }
    catch { return undefined; }  // nothing found in this picture
  },
  tools: null,
  /** The frame, the light and the zoom around the camera picture. */
  dress() {
    if (this.tools) return;
    const video = $("video"), box = el("div", { className: "finder" }); video.before(box); box.append(video, el("i"));
    const button = text => el("button", { type: "button", className: "second", textContent: text, hidden: true });
    this.tools = { light: button("פנס"), zoom: button("הגדלה"), tip: el("p", { className: "muted" }) };
    box.after(el("div", { className: "row" }, this.tools.light, this.tools.zoom), this.tools.tip);
  },
  async open(want) {
    const get = video => navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 }, ...video } });
    let stream = await get(want);
    try {  // some phones open a wide or macro back camera; the main one is number 0
      const main = (await navigator.mediaDevices.enumerateDevices()).find(d => d.kind === "videoinput" && /camera2 0, facing back/.test(d.label));
      if (main && stream.getVideoTracks()[0].label !== main.label) { stream.getTracks().forEach(t => t.stop()); stream = await get({ deviceId: { exact: main.deviceId } }).catch(() => get(want)); }
    } catch (e) { if (!stream.active) throw e; }
    return stream;
  },
  /** Sharp focus, and the light and zoom buttons when the phone has them. */
  async adjust(track) {
    const can = track.getCapabilities ? track.getCapabilities() : {}, set = v => track.applyConstraints({ advanced: [v] }), { light, zoom } = this.tools;
    light.hidden = !can.torch; zoom.hidden = !(can.zoom && can.zoom.max >= 1.5);
    let on = false, near = false;
    light.setAttribute("aria-pressed", "false"); zoom.setAttribute("aria-pressed", "false");
    light.onclick = async () => { try { await set({ torch: !on }); on = !on; light.setAttribute("aria-pressed", String(on)); } catch { light.hidden = true; } };
    zoom.onclick = async () => { try { await set({ zoom: near ? Math.max(1, can.zoom.min) : Math.min(2, can.zoom.max) }); near = !near; zoom.setAttribute("aria-pressed", String(near)); } catch { zoom.hidden = true; } };
    if (can.focusMode && can.focusMode.includes("continuous")) await set({ focusMode: "continuous" }).catch(() => { /* keeps its own focus */ });
  },
  /** many: the camera stays open for one item after another. Each item is told once, until it is out of the picture for 2 seconds. Another item is told
   *  only 1 second after the last one was seen, so a neighbour in the same picture waits. Time alone cannot tell a second unit from a lost picture,
   *  so the list never raises a quantity by a scan (basket.scan), and the page says with told() what was done. */
  async start(onCode, many = false) {
    message("");
    if (!navigator.mediaDevices) return message("המצלמה לא זמינה כאן. אפשר להקליד את הברקוד.");
    this.stop(); this.active = true; this.dress(); let seen = 0, got = 0; const here = new Map(), bare = c => c.replace(/^0+/, ""); $("camera").hidden = false;
    this.tools.light.hidden = this.tools.zoom.hidden = true; this.tools.tip.textContent = "מכוונים ברקוד אחד לתוך המסגרת.";
    try { this.audio ??= new AudioContext(); this.audio.resume(); } catch { /* no sound */ }  // phones allow sound only from a tap
    const video = $("video"), mine = this.run;
    try {
      const formats = "BarcodeDetector" in window ? await BarcodeDetector.getSupportedFormats().catch(() => []) : [];
      let detector = formats.includes("ean_13") ? new BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "code_93", "itf", "codabar"].filter(f => formats.includes(f)) }) : null;
      if (!detector) await this.zxing();
      const stream = await this.open({ facingMode: "environment" });
      if (mine !== this.run) return stream.getTracks().forEach(t => t.stop());
      this.stream = stream; video.srcObject = stream; await video.play();
      if (mine !== this.run) return;
      this.adjust(stream.getVideoTracks()[0]).catch(() => { /* plain camera */ });
      const began = Date.now(); let turn = 0, broken = 0, helped = false;
      const look = async () => {
        if (mine !== this.run) return;
        const late = Date.now() - began > 4000; let r;
        if (late && !helped && !here.size) { helped = true; this.tools.tip.textContent = "עוד לא נקרא? כדאי להתרחק או להתקרב לאט, להפעיל הגדלה או פנס, או להקליד את הברקוד."; this.zxing().catch(() => { /* only an extra reader */ }); }
        if (video.readyState >= 2 && video.videoWidth) {
          if (detector) try { r = await this.native(detector, video, turn); broken = 0; } catch { if (++broken > 9) { detector = null; this.zxing().catch(() => { /* typing still works */ }); } }
          if (mine !== this.run) return;
          if (!r && window.ZXing && (!detector || late)) r = this.byZxing(video, turn);
          turn++;
        }
        if (many && r) {
          const now = Date.now(), code = bare(r.code);
          if (now - (here.get(code) ?? -Infinity) <= 2000) { here.set(code, now); seen = now; r = undefined; if (now - got > 1500) this.tools.tip.textContent = "המוצר הזה כבר נסרק. לעוד אחד: ללחוץ על + ברשימה."; }
          else if (now - seen <= 1000) r = undefined;
        }
        if (many && r && this.sure(r.code, r.format)) { seen = got = Date.now(); here.set(bare(r.code), seen); this.last = ""; this.times = 0; onCode(/^0\d{12}$/.test(r.code) ? r.code.slice(1) : r.code); }
        else if (!many && r && this.sure(r.code, r.format)) { this.stop(); this.beep(); return onCode(/^0\d{12}$/.test(r.code) ? r.code.slice(1) : r.code); }  // some phones add a 0 to 12-digit codes; the search tries both
        this.timer = setTimeout(look, 90);
      };
      look();
    } catch (e) {
      if (mine !== this.run) return;
      this.stop();
      message(e && e.name === "NotAllowedError" ? "צריך לאשר לדף להשתמש במצלמה." : "הסריקה לא עובדת בטלפון הזה. אפשר להקליד את הברקוד.");
    }
  },
};

/** A code for one save, so the server can tell when it gets the same one twice. */
const newCode = () => crypto.randomUUID ? crypto.randomUUID() : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));

/** Where goods go when they are taken out of the store. */
const PLACES = { "משרד": "לשימוש במשרד", "מחסן": "עבר למחסן", "חנות": "לשימוש בחנות עצמה", "פגום": "מקולקל או שבור", "בית": "לשימוש עצמי", "מסעדות": "יצא למסעדות" };

// ---- home screen app ----
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).catch(() => { /* works without it */ });
let installPrompt = null;
function drawInstall() {
  const installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  const iphone = /iPhone|iPad|iPod/.test(navigator.userAgent), phone = iphone || /Android/.test(navigator.userAgent);
  document.querySelectorAll(".install").forEach(box => {
    box.replaceChildren();
    if (installed || !(phone || installPrompt)) return;
    const card = el("div", { className: "card" }, el("h2", { textContent: "הוספה למסך הבית" }));
    if (installPrompt) card.append(el("button", { type: "button", className: "wide second", textContent: "להוסיף את האפליקציה", onclick: async () => { const p = installPrompt; installPrompt = null; await p.prompt(); await p.userChoice; drawInstall(); } }));
    else { const steps = el("ol", { className: "steps" }); steps.append(...(iphone ? ["פותחים את הדף ב-Safari.", "לוחצים על כפתור השיתוף (ריבוע עם חץ למעלה).", "בוחרים \"הוספה למסך הבית\"."] : ["פותחים את הדף ב-Chrome.", "לוחצים על שלוש הנקודות למעלה.", "בוחרים \"הוספה למסך הבית\"."]).map(t => el("li", { textContent: t }))); card.append(steps); }
    box.append(card);
  });
}
addEventListener("beforeinstallprompt", e => { e.preventDefault(); installPrompt = e; drawInstall(); });
addEventListener("appinstalled", () => { installPrompt = null; drawInstall(); });
drawInstall();
