"use strict";
const unitsText = n => { const v = Math.round(n * 1000) / 1000; return v === 1 ? "יחידה אחת" : `${v.toLocaleString("he-IL", { maximumFractionDigits: 3 })} יחידות`; };
/** A list of items that are taken out of the store together. Used by the owner's app (with prices) and by the managers' page (without).
 *  The list stays on this phone until it is recorded or cleared. box: the element it is drawn in; key(): where it is kept; record(rows, place): saves it. */
function makeBasket({ box, key, prices, record, say }) {
  const num = new Intl.NumberFormat("he-IL", { maximumFractionDigits: 3 }), nis = new Intl.NumberFormat("he-IL", { style: "currency", currency: "ILS" }), cash = v => `\u2068${nis.format(v)}\u2069`;
  const round = v => Math.min(100000, Math.round(v * 1000) / 1000), cents = r => Math.round(r.price * r.qty * 100 + 1e-6);
  let added = 0, rows = [], bar = null, text = "", onlyHere = "";  // text: the list as it was last kept or read; onlyHere: its place, when the phone refuses to keep it
  const keep = () => { text = rows.length ? JSON.stringify(rows) : ""; memory.set(key(), text); onlyHere = memory.get(key()) === text ? "" : key(); };
  function load() {
    if (onlyHere && onlyHere === key()) return;
    text = memory.get(key()); rows = [];
    try { for (const r of JSON.parse(text || "[]")) if (r && typeof r.barcode === "string" && r.barcode && Number(r.qty) > 0) rows.push({ barcode: r.barcode, name: String(r.name || r.barcode), price: Number(r.price) || 0, qty: round(Number(r.qty)) }); } catch { /* not a list */ }
  }
  /** The same page can be open twice on one phone. True when the other one changed the list: then this one takes the new list first. */
  const changed = () => { if (onlyHere || memory.get(key()) === text) return false; load(); return true; };
  addEventListener("storage", () => { if (changed()) draw(); });
  const said = () => `${rows.length === 1 ? "מוצר אחד" : `${num.format(rows.length)} מוצרים`}, ${unitsText(rows.reduce((n, r) => n + r.qty, 0))}`;
  function total() { if (!bar) return; bar.sub.textContent = said(); if (prices) bar.sum.textContent = cash(rows.reduce((s, r) => s + cents(r), 0) / 100); }
  function line(r) {
    const sum = el("b"), qty = el("input", { type: "number", inputMode: "decimal", min: 0.001, max: 100000, step: "any", value: r.qty, className: "order", ariaLabel: `כמות: ${r.name}` });
    const button = (text, label, run) => el("button", { type: "button", className: "second", textContent: text, ariaLabel: `${label}: ${r.name}`, onclick: run });
    const update = () => { if (prices) sum.textContent = r.price > 0 ? cash(cents(r) / 100) : "אין מחיר"; less.disabled = r.qty <= 1; keep(); total(); };
    const set = v => { r.qty = round(v); qty.value = r.qty; update(); };
    const less = button("−", "פחות", () => set(Math.max(1, r.qty - 1))), more = button("+", "עוד", () => set(r.qty + 1));
    qty.oninput = () => { const v = round(Number(qty.value)); if (v > 0) { r.qty = v; update(); } };
    qty.onchange = () => { qty.value = r.qty; };
    const top = el("div", { className: "top" }, el("div", {}, el("div", { className: "name", textContent: r.name }), el("div", { className: "muted", textContent: r.barcode })));
    if (prices) top.append(el("div", { className: "key" }, sum, el("span", { textContent: r.price > 0 ? `${cash(r.price)} ליחידה` : "בקטלוג" })));
    update();
    return el("div", { className: "item" }, top, el("div", { className: "basketbar" }, more, qty, less, button("הסרה", "הסרה", () => { rows = rows.filter(x => x !== r); keep(); say(""); draw(); })));
  }
  function send(place) {
    if (!rows.length || !confirm(`לרשום ${said()}, ולהוריד מהמלאי?\nלאן: ${place}`)) return;
    if (changed()) { draw(); return say("הרשימה השתנתה בחלון אחר של האפליקציה, ולא נרשם כלום. לבדוק את הרשימה וללחוץ שוב."); }
    const all = rows; rows = []; keep(); say(""); draw(); scrollTo(0, 0); record(all, place);
  }
  function draw() {
    bar = null;
    if (!rows.length) return box.replaceChildren(el("p", { className: "muted", textContent: "הרשימה ריקה. סורקים מוצר אחרי מוצר, או מחפשים לפי שם. בסוף בוחרים לאן הכל נלקח." }));
    bar = { sub: el("span"), sum: el("strong") };
    box.replaceChildren(el("section", { className: "card" }, ...rows.map(line)),
      el("section", { className: "card" }, el("fieldset", {}, el("legend", { textContent: "לאן נלקח? הלחיצה רושמת את כל הרשימה ומורידה מהמלאי" }),
        el("div", { className: "places" }, ...Object.entries(PLACES).map(([name, sub]) => el("button", { type: "button", className: "second", onclick: () => send(name) }, el("b", { textContent: name }), el("small", { textContent: sub }))))),
      el("button", { type: "button", className: "wide second", textContent: "נקה את הרשימה בלי לרשום", onclick() { if (!confirm("לנקות את כל הרשימה?\nשום דבר לא יירשם ולא יירד מהמלאי.")) return; rows = []; keep(); say(""); draw(); scrollTo(0, 0); } })),
      el("div", { className: "hero baskettotal" }, el("div", { className: "grow" }, el("b", { textContent: prices ? "סך הכל לפי מחיר מכירה" : "ברשימה" }), bar.sub), prices ? bar.sum : ""));
    total();
  }
  return {
    draw, get rows() { return rows; },
    load,
    add(i, qty = 1) {
      changed();
      const row = rows.find(r => r.barcode === i.barcode) || { barcode: i.barcode, name: i.name || i.barcode, price: Number(i.sale_price) || 0, qty: 0 };
      added++; row.qty = round(row.qty + qty); rows = [row, ...rows.filter(r => r !== row)]; keep(); draw();
      session.set("used", String(Date.now()));  // scanning without touching the screen is also use
      say(`ברשימה: ${row.name}, כמות ${num.format(row.qty)}`, true);
    },
    /** From the camera. A product that is already in the list is not raised: only a person knows if there is really one more. */
    scan(i) {
      changed(); const row = rows.find(r => r.barcode === i.barcode); if (!row) return this.add(i);
      if (rows[0] !== row) { rows = [row, ...rows.filter(r => r !== row)]; keep(); draw(); }
      session.set("used", String(Date.now()));
      say(`${row.name} כבר ברשימה, כמות ${num.format(row.qty)}. לא נוסף עוד אחד. אם יש עוד, ללחוץ על +.`, false);
    },
    get added() { return added; },
    /** The product in the hand is another one with a look-alike barcode: moves one unit to it. */
    swap(from, i) {
      changed(); const row = rows.find(r => r.barcode === from);
      if (!row) { draw(); return say("המוצר כבר לא ברשימה, ולא הוחלף כלום.", false); }
      const n = Math.min(1, row.qty); row.qty = round(row.qty - n); if (!(row.qty > 0)) rows = rows.filter(r => r !== row);
      this.add(i, n);
    },
    /** New names and prices from the catalog. */
    fresh(items) { const now = new Map(items.map(i => [i.barcode, i])); for (const r of rows) { const i = now.get(r.barcode); if (i) { r.name = i.name || r.name; r.price = Number(i.sale_price) || 0; } } keep(); },
  };
}
const SWAP = "יש עוד מוצר עם ברקוד דומה. אם הוא זה שביד, לחיצה מחליפה יחידה אחת:", MORE = "יש עוד מוצר עם ברקוד דומה. אם הוא זה שביד, לחיצה מוסיפה אותו:";
/** Buttons to choose one of several items. */
const choices = (title, items, pick) => items.length ? [el("p", { className: "muted", textContent: title }), ...items.map(i => el("button", { type: "button", className: "menu", onclick: e => { if (e.currentTarget.isConnected) pick(i); } },
  el("div", { className: "grow" }, el("div", { className: "name", textContent: i.name || i.barcode }), el("div", { className: "muted", textContent: i.barcode })), i.side ? el("b", { textContent: i.side }) : ""))] : [];
