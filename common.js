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

function message(text, good) { const m = $("msg"); m.textContent = text; m.className = good ? "good" : "bad"; m.hidden = !text; }

/** Calls the server. Throws an Error with .status (0 = no connection). */
async function request(path, body, token) {
  let r;
  try {
    const headers = { apikey: CONFIG.key, "Content-Type": "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    r = await fetch(CONFIG.url + path, { method: "POST", headers, body: JSON.stringify(body) });
  } catch { throw Object.assign(new Error("אין חיבור לאינטרנט. כדאי לנסות שוב."), { status: 0 }); }
  const data = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error("הייתה תקלה. כדאי לנסות שוב."), { status: r.status, data });
  return data;
}

/** Barcode scanning with the phone camera. Uses the phone's own reader, or zxing where there is none (iPhone). */
const scanner = {
  stream: null, reader: null, timer: null, active: false, audio: null,
  beep() {
    if (navigator.vibrate) navigator.vibrate(80);
    try { const o = this.audio.createOscillator(), g = this.audio.createGain(); o.frequency.value = 1000; g.gain.value = 0.15; o.connect(g).connect(this.audio.destination); o.start(); o.stop(this.audio.currentTime + 0.12); } catch { /* no sound */ }
  },
  stop() {
    this.active = false; clearInterval(this.timer); this.timer = null;
    if (this.reader) { this.reader.reset(); this.reader = null; }
    if (this.stream) { this.stream.getTracks().forEach(t => t.stop()); this.stream = null; }
    $("video").srcObject = null; $("camera").hidden = true;
  },
  async start(onCode) {
    message("");
    if (!navigator.mediaDevices) return message("המצלמה לא זמינה כאן. אפשר להקליד את הברקוד.");
    this.stop(); this.active = true; $("camera").hidden = false;
    try { this.audio ??= new AudioContext(); this.audio.resume(); } catch { /* no sound */ }  // phones allow sound only from a tap
    const video = $("video"), want = { video: { facingMode: "environment", width: { ideal: 1280 } } };
    const found = code => { if (!this.active) return; this.stop(); this.beep(); onCode(/^0\d{12}$/.test(code) ? code.slice(1) : code); };  // some phones add a 0 to 12-digit codes; the search tries both
    try {
      const formats = "BarcodeDetector" in window ? await BarcodeDetector.getSupportedFormats() : [];
      if (formats.includes("ean_13")) {
        const wanted = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39"].filter(f => formats.includes(f));
        const detector = new BarcodeDetector({ formats: wanted });
        const stream = await navigator.mediaDevices.getUserMedia(want);
        if (!this.active) return stream.getTracks().forEach(t => t.stop());
        this.stream = stream; video.srcObject = stream; await video.play();
        this.timer = setInterval(async () => { try { const c = await detector.detect(video); if (c.length) found(c[0].rawValue); } catch { /* next frame */ } }, 200);
      } else {
        if (!window.ZXing) await new Promise((ok, no) => document.head.append(el("script", { src: "zxing.min.js?v=0.23.0", onload: ok, onerror: no })));
        if (!this.active) return;
        this.reader = new ZXing.BrowserMultiFormatReader(new Map([[ZXing.DecodeHintType.POSSIBLE_FORMATS,
          ["EAN_13", "EAN_8", "UPC_A", "UPC_E", "CODE_128", "CODE_39"].map(f => ZXing.BarcodeFormat[f])]]));
        await this.reader.decodeFromConstraints(want, video, r => { if (r) found(r.getText()); });
      }
    } catch (e) {
      this.stop();
      message(e && e.name === "NotAllowedError" ? "צריך לאשר לדף להשתמש במצלמה." : "הסריקה לא עובדת בטלפון הזה. אפשר להקליד את הברקוד.");
    }
  },
};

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
