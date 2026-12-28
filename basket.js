"use strict";
const unitsText = n => { const v = Math.round(n * 1000) / 1000; return v === 1 ? "יחידה אחת" : `${v.toLocaleString("he-IL", { maximumFractionDigits: 3 })} יחידות`; };
/** A list of items that are taken out of the store together. Used by the owner's app and by the managers' page, both with sale prices.
 *  costs(): true when costs are shown too, only in the owner's app. Costs are never kept on the phone.
 *  profit(item): the profit of one unit as [[label, text], ...], shown together with the costs. Only the owner's app gives it.
 *  The list stays on this phone until it is recorded or cleared. box: the element it is drawn in; key(): where it is kept; record(rows, place): saves it. */
function makeBasket({ box, key, costs = () => false, profit = () => [], record, say }) {
  const num = new Intl.NumberFormat("he-IL", { maximumFractionDigits: 3 }), nis = new Intl.NumberFormat("he-IL", { style: "currency", currency: "ILS" }), cash = v => `\u2068${nis.format(v)}\u2069`;
  const round = v => Math.min(100000, Math.round(v * 1000) / 1000), amount = v => { const n = Number(v); return n > 0 && n < 1e7 ? n : 0; }, cents = (each, r) => Math.round((each || 0) * r.qty * 100 + 1e-6);
  const cost = new Map(), learn = (r, i) => { const p = i.sale_price === undefined ? i.price : i.sale_price; if (p !== undefined) r.price = p === null && i.sale_price === undefined ? null : amount(p); if (i.cost !== undefined) cost.set(r.barcode, amount(i.cost)); };  // price null, or no cost here: not known yet; 0: the catalog has none
  let added = 0, rows = [], bar = null, text = "", onlyHere = "";  // text: the list as it was last kept or read; onlyHere: its place, when the phone refuses to keep it
  const keep = () => { text = rows.length ? JSON.stringify(rows) : ""; memory.set(key(), text); onlyHere = memory.get(key()) === text ? "" : key(); };
  function load() {
    if (onlyHere && onlyHere === key()) return;
    text = memory.get(key()); rows = [];
    try { for (const r of JSON.parse(text || "[]")) if (r && typeof r.barcode === "string" && r.barcode && Number(r.qty) > 0) rows.push({ barcode: r.barcode, name: String(r.name || r.barcode), price: r.price === null ? null : amount(r.price), qty: round(Number(r.qty)) }); } catch { /* not a list */ }
  }
  /** The same page can be open twice on one phone. True when the other one changed the list: then this one takes the new list first. */
  const changed = () => { if (onlyHere || memory.get(key()) === text) return false; load(); return true; };
  addEventListener("storage", () => { if (changed()) draw(); });
  const said = () => `${rows.length === 1 ? "מוצר אחד" : `${num.format(rows.length)} מוצרים`}, ${unitsText(rows.reduce((n, r) => n + r.qty, 0))}`;
  const without = (each, what) => { const n = rows.filter(r => !(each(r) > 0)).length; return n ? `. לא כולל ${n === 1 ? "מוצר אחד" : `${num.format(n)} מוצרים`} בלי ${what}` : ""; }, sumOf = each => cash(rows.reduce((s, r) => s + cents(each(r), r), 0) / 100);
  const priceOf = r => r.price, costOf = r => cost.get(r.barcode);
  function total() { if (!bar) return; bar.sub.textContent = said() + without(priceOf, "מחיר"); bar.sum.textContent = sumOf(priceOf); if (bar.cost) { bar.cost.textContent = sumOf(costOf); bar.costSub.textContent = "עלות לפני מע״מ" + without(costOf, "עלות"); } }
  function line(r) {
    const sum = el("b"), spent = costs() ? el("b") : null, own = costOf(r), qty = el("input", { type: "number", inputMode: "decimal", min: 0.001, max: 100000, step: "any", value: r.qty, className: "order", ariaLabel: `כמות: ${r.name}` });
    const button = (text, label, run) => el("button", { type: "button", className: "second", textContent: text, ariaLabel: `${label}: ${r.name}`, onclick: run });
    const update = () => { sum.textContent = r.price > 0 ? cash(cents(r.price, r) / 100) : r.price === null ? "-" : "אין מחיר"; if (spent) spent.textContent = own > 0 ? cash(cents(own, r) / 100) : own === undefined ? "לא נטענה" : "אין עלות"; less.disabled = r.qty <= 1; keep(); total(); };
    const set = v => { r.qty = round(v); qty.value = r.qty; update(); };
    const less = button("−", "פחות", () => set(Math.max(1, r.qty - 1))), more = button("+", "עוד", () => set(r.qty + 1));
    qty.oninput = () => { const v = round(Number(qty.value)); if (v > 0) { r.qty = v; update(); } };
    qty.onchange = () => { qty.value = r.qty; };
    const top = el("div", { className: "top" }, el("div", {}, el("div", { className: "name", textContent: r.name }), codeRow(r.barcode)));
    top.append(el("div", { className: "key" }, sum, el("span", { textContent: r.price > 0 ? `${cash(r.price)} ליחידה` : r.price === null ? "המחיר לא נטען" : "בקטלוג" })));
    update();
    return el("div", { className: "item" }, top, spent ? el("div", { className: "line" }, el("span", { textContent: `עלות לפני מע״מ${own > 0 ? `, ${cash(own)} ליחידה` : ""}` }), spent) : "", spent && own !== undefined && r.price !== null ? el("div", { className: "facts" }, ...profit({ barcode: r.barcode, name: r.name, cost: own, sale_price: r.price }).map(([k, v]) => el("span", {}, k + " ", el("b", { textContent: v })))) : "", el("div", { className: "basketbar" }, more, qty, less, button("הסרה", "הסרה", () => { rows = rows.filter(x => x !== r); keep(); say(""); draw(); })));
  }
  function send(place) {
    if (!rows.length || !confirm(`לרשום ${said()}, ולהוריד מהמלאי?\nלאן: ${place}`)) return;
    if (changed()) { draw(); return say("הרשימה השתנתה בחלון אחר של האפליקציה, ולא נרשם כלום. לבדוק את הרשימה וללחוץ שוב."); }
    const all = rows; rows = []; keep(); say(""); draw(); scrollTo(0, 0); record(all, place);
  }
  function draw() {
    bar = null;
    if (!rows.length) return box.replaceChildren(el("p", { className: "muted", textContent: "הרשימה ריקה. סורקים מוצר אחרי מוצר, או מחפשים לפי שם. בסוף בוחרים לאן הכל נלקח." }));
    bar = { sub: el("span"), sum: el("strong"), ...(costs() ? { cost: el("b"), costSub: el("span") } : {}) };
    box.replaceChildren(el("section", { className: "card" }, ...rows.map(line)),
      el("section", { className: "card" }, el("fieldset", {}, el("legend", { textContent: "לאן נלקח? הלחיצה רושמת את כל הרשימה ומורידה מהמלאי" }),
        el("div", { className: "places" }, ...Object.entries(PLACES).map(([name, sub]) => el("button", { type: "button", className: "second", onclick: () => send(name) }, el("b", { textContent: name }), el("small", { textContent: sub }))))),
      el("button", { type: "button", className: "wide second", textContent: "נקה את הרשימה בלי לרשום", onclick() { if (!confirm("לנקות את כל הרשימה?\nשום דבר לא יירשם ולא יירד מהמלאי.")) return; rows = []; keep(); say(""); draw(); scrollTo(0, 0); } })),
      el("div", { className: "hero baskettotal" }, el("div", { className: "grow" }, el("b", { textContent: "מחיר מכירה כולל מע״מ" }), bar.sub), bar.sum, bar.cost ? el("div", { className: "spent" }, bar.costSub, bar.cost) : ""));
    total();
  }
  return {
    draw, get rows() { return rows; },
    load,
    add(i, qty = 1) {
      changed();
      const row = rows.find(r => r.barcode === i.barcode) || { barcode: i.barcode, name: i.name || i.barcode, price: null, qty: 0 };
      learn(row, i); added++; row.qty = round(row.qty + qty); rows = [row, ...rows.filter(r => r !== row)]; keep(); draw();
      session.set("used", String(Date.now()));  // scanning without touching the screen is also use
      say(`ברשימה: ${row.name}, כמות ${num.format(row.qty)}${codeLine(row.barcode)}`, true);
    },
    /** From the camera. A product that is already in the list is not raised: only a person knows if there is really one more. */
    scan(i) {
      changed(); const row = rows.find(r => r.barcode === i.barcode); if (!row) return this.add(i);
      const before = [row.price, costOf(row)].join(); learn(row, i);
      if (rows[0] !== row || before !== [row.price, costOf(row)].join()) { rows = [row, ...rows.filter(r => r !== row)]; keep(); draw(); }
      session.set("used", String(Date.now()));
      say(`${row.name} כבר ברשימה, כמות ${num.format(row.qty)}. לא נוסף עוד אחד. אם יש עוד, ללחוץ על +.${codeLine(row.barcode)}`, false);
    },
    get added() { return added; },
    /** At sign-out: costs leave the memory of the page and the screen. The list itself stays on the phone. */
    forget() { cost.clear(); bar = null; box.replaceChildren(); },
    /** The product in the hand is another one with a look-alike barcode: moves one unit to it. */
    swap(from, i) {
      changed(); const row = rows.find(r => r.barcode === from);
      if (!row) { draw(); return say("המוצר כבר לא ברשימה, ולא הוחלף כלום.", false); }
      const n = Math.min(1, row.qty); row.qty = round(row.qty - n); if (!(row.qty > 0)) rows = rows.filter(r => r !== row);
      this.add(i, n);
    },
    /** New names, prices and costs from the catalog. True when something on the screen changed. */
    fresh(items) { const now = new Map(items.map(i => [i.barcode, i])), look = () => JSON.stringify(rows.map(r => [r.name, r.price, costOf(r)])), before = look(); for (const r of rows) { const i = now.get(r.barcode); if (i) { r.name = i.name || r.name; learn(r, i); } } keep(); return look() !== before; },
  };
}
const SWAP = "יש עוד מוצר עם ברקוד דומה. אם הוא זה שביד, לחיצה מחליפה יחידה אחת:", MORE = "יש עוד מוצר עם ברקוד דומה. אם הוא זה שביד, לחיצה מוסיפה אותו:";
/** Buttons to choose one of several items. */
const choices = (title, items, pick) => items.length ? [el("p", { className: "muted", textContent: title }), ...items.map(i => el("button", { type: "button", className: "menu", onclick: e => { if (e.currentTarget.isConnected) pick(i); } },
  el("div", { className: "grow" }, el("div", { className: "name", textContent: i.name || i.barcode }), codeRow(i.barcode)), i.side ? el("b", { textContent: i.side }) : ""))] : [];
