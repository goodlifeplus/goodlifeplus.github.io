"use strict";
// The basket in the owner's app. Needs app.js and basket.js. Saves with the same server function as "taken from the store" (owner_take), once per item.
function basketSay(text, good) { write($("basketLast"), text); $("basketLast").className = "picked" + (good ? "" : " missing"); $("basketLast").hidden = !text; }
const basketBox = el("div");
let basketSold = null;  // the sales of this month, for the average profit; null when they were not read
const basket = makeBasket({ box: basketBox, key: () => "basket", costs: () => !hidden, profit: i => gain(i, basketSold), say: basketSay,
  record(rows, place) { keepOut([...toTake(), ...rows.map(r => ({ uid: newCode(), barcode: r.barcode, name: r.name, qty: r.qty, place, at: Date.now() }))]); sendTaken(); } });

// What was recorded waits here with its own code until the server has it, so a lost answer or a second try never takes anything twice.
let outHere = null;  // only when the phone refuses to keep anything
const toTake = () => { if (outHere) return outHere; try { const l = JSON.parse(memory.get("basketOut") || "[]"); return Array.isArray(l) ? l.filter(e => e && e.uid) : []; } catch { return []; } };
const keepOut = l => { const text = l.length ? JSON.stringify(l) : ""; memory.set("basketOut", text); outHere = memory.get("basketOut") === text ? null : l; };
let sendingTaken = false;
function drawToTake() {
  const l = toTake(); $("basketWait").hidden = $("basketLogin").hidden = !l.length; if (!l.length) return;
  $("basketLogin").textContent = `${l.length === 1 ? "רישום אחד מהסל עוד לא נשלח" : `${plain.format(l.length)} רישומים מהסל עוד לא נשלחו`}. אחרי הכניסה הם יישלחו.`;
  if (sendingTaken) return $("basketWait").replaceChildren(el("div", { className: "name", textContent: `רושם... נשארו ${plain.format(l.length)}` }));
  $("basketWait").replaceChildren(el("div", { className: "name", textContent: `עוד לא נרשם: ${count(l.length)}. ${outHere ? "הטלפון לא מצליח לשמור את זה, אז לא לסגור את הדף." : "שמור בטלפון, ויישלח לבד כשיש קליטה."}` }), ...l.map(e => el("div", { style: "margin-top:8px" }, `${e.name}: ${plain.format(e.qty)}, ${e.place}${e.problem ? `. ${e.problem}` : ""}`, codeRow(e.barcode))),
    el("button", { type: "button", className: "wide", textContent: "לנסות שוב", onclick: () => sendTaken() }));
  if (l.some(e => e.problem)) $("basketWait").append(el("button", { type: "button", className: "wide second", textContent: "להסיר את מה שלא התקבל", onclick() { if (confirm("להסיר את הרישומים שלא התקבלו?\nהם לא יירדו מהמלאי.")) { keepOut(toTake().filter(e => !e.problem)); drawToTake(); } } }));
}
/** An answer that will not change by trying again. Anything else (no connection, busy, signed out) waits for the next try. */
const never = s => s >= 400 && s < 500 && ![401, 403, 404, 408, 429].includes(s);
/** quiet: tried by itself, so only the list of what waits changes on the screen. */
async function sendTaken(quiet) {
  if (sendingTaken || !toTake().length) return drawToTake();
  const mine = era; sendingTaken = true; let done = 0, units = 0, refused = false, why = ""; const places = new Set();
  const refuse = (uid, problem) => { refused = true; keepOut(toTake().map(x => x.uid === uid ? { ...x, problem } : x)); };
  for (const e of toTake()) {
    if (mine !== era) break;
    if (quiet && e.problem) continue;
    drawToTake();
    try {
      const r = await rpc("owner_take", { p_uid: e.uid, p_barcode: e.barcode, p_qty: e.qty, p_place: e.place, p_age: Math.max(0, (Date.now() - e.at) / 1000) || 0 });  // the time it was recorded, so a count that was made meanwhile stays right
      if (r.error) refuse(e.uid, { not_found: "הברקוד לא נמצא בקטלוג", old: "עברו יותר מיומיים. להסיר, ולרשום שוב אם צריך" }[r.error] || "השרת לא קיבל את הרישום");
      else { keepOut(toTake().filter(x => x.uid !== e.uid)); done++; units += e.qty; places.add(e.place); }
    } catch (err) { if (never(err.status)) { refuse(e.uid, "השרת לא קיבל את הרישום"); continue; } why = err.quiet ? "" : err.message; break; }  // no connection: the rest waits
  }
  sendingTaken = false; drawToTake(); if (quiet || mine !== era || tab !== "basket") return;
  const ok = done ? `נרשם: ${count(done)}, ${unitsText(units)}, ${[...places].join(", ")}.` : "";
  if (why || refused) message([ok, `עוד לא נרשם: ${count(toTake().length)}. הפירוט למטה.`, why].filter(Boolean).join(" ")); else if (done) message(ok, true);
}

const sendAlone = () => { if (session.get("refresh") && toTake().some(e => !e.problem)) sendTaken(true); };
addEventListener("online", sendAlone); setInterval(sendAlone, 15000); drawToTake();

/** These barcodes from the catalog, 100 at a time so that the address stays short. */
async function fromCatalog(codes) {
  const out = []; for (let i = 0; i < codes.length; i += 100) out.push(...await read(`items?select=barcode,name,sale_price,cost&barcode=in.(${encodeURIComponent(codes.slice(i, i + 100).map(b => `"${b.replace(/["\\]/g, "\\$&")}"`).join(","))})`));
  return out;
}
let basketAsk = 0, basketTyping = 0, basketQueue = Promise.resolve();
const offer = (title, items, pick = i => basket.add(i)) => $("basketChoice").replaceChildren(...choices(title, items.map(i => ({ ...i, side: i.sale_price > 0 ? money(i.sale_price) : "" })), i => { $("basketFind").value = ""; offer("", []); pick(i); }));
/** A scanned or typed barcode. The item with exactly this code comes first. When there is none and two others fit (zeros in front), a person chooses. */
async function basketCode(code, scanned) {
  const wanted = sameCode(code.replace(/["\\]/g, "")); if (!wanted.length) return false;
  const mine = era, found = await fromCatalog([...new Set([...wanted, ...wanted.flatMap(alike)])]); if (mine !== era) return true;
  const bare = b => b.replace(/^0+/, ""), first = wanted.map(b => found.find(i => i.barcode === b)).find(Boolean);
  if (!first) return false;
  const same = first.barcode === wanted[0] ? [first] : found.filter(i => bare(i.barcode) === bare(first.barcode)), others = found.filter(i => alike(first.barcode).includes(i.barcode));
  if (same.length > 1) { basketSay("יש כמה מוצרים עם הברקוד הזה, ועוד לא נוסף כלום. לבחור למטה.", false); offer("מה מהם אצלך ביד?", same); } else { const n = basket.added; scanned ? basket.scan(first) : basket.add(first); basket.added > n ? offer(SWAP, others, i => basket.swap(first.barcode, i)) : offer(MORE, others); }
  return true;
}
const basketFail = err => { if (!err.quiet) basketSay(`לא נוסף לרשימה. ${err.message}`, false); };
/** One scan after another, in order. */
function basketScanned(code) {
  const mine = era;
  basketQueue = basketQueue.then(async () => { if (mine !== era || tab !== "basket") return; const n = basket.added; try { if (!await basketCode(code, true)) basketSay(`הברקוד ${code} לא נמצא, ולא נוסף לרשימה.`, false); } catch (err) { basketFail(err); } scanner.told(basket.added > n); });
}
async function basketSearch(enter) {
  const mine = ++basketAsk, from = era, text = $("basketFind").value.trim(), words = text.replace(/["\\,()*%_]/g, " ").trim().split(/\s+/).join("*");
  try {
    if (enter && /^[\w;.\/-]+$/.test(text) && await basketCode(text)) { if (mine === basketAsk) $("basketFind").value = ""; return; }
    if (words.length < 2) { offer("", []); if (enter && text) basketSay(`${text} לא נמצא.`, false); return; }
    const like = encodeURIComponent(`"*${words}*"`), items = await read(`items?select=barcode,name,sale_price,cost&or=(name.ilike.${like},barcode.like.${like})&order=name&limit=25`);
    if (mine !== basketAsk || from !== era || tab !== "basket") return;
    const own = /^\d{8,}$/.test(words) && items.find(i => i.barcode === words); const others = own ? items.filter(i => alike(own.barcode).includes(i.barcode)) : []; if (own) items.splice(0, items.length, own);
    offer(items.length === 25 ? "25 התוצאות הראשונות. לחיצה מוסיפה לרשימה." : "לחיצה מוסיפה לרשימה.", items, i => { if (others.length) offer(SWAP, others, x => basket.swap(own.barcode, x)); basket.add(i); });
    if (!items.length) basketSay("לא מצאתי מוצר כזה.", false); else if ($("basketLast").classList.contains("missing")) basketSay("");
  } catch (err) { if (mine === basketAsk) basketFail(err); }
}
/** Opening the screen takes today's names, prices and costs from the catalog. Without a connection the kept ones stay. */
screens.basket = async () => {
  const mine = era; basketSay(""); offer("", []); $("basketFind").value = ""; basketSold = null; basket.load(); drawToTake();
  const sold = averages().then(m => { if (mine !== era) return; basketSold = m; if (tab === "basket" && !basketBox.contains(document.activeElement)) basket.draw(); }, () => { /* only the average is missing */ });
  if (basket.rows.length) try { const now = await fromCatalog(basket.rows.map(r => r.barcode)); if (mine !== era) return []; basket.fresh(now); }
  catch (err) { if (err.quiet || mine !== era) throw err; basketSay("אין חיבור. המחירים כאן הם מהפעם הקודמת.", false); }
  if (basket.rows.length) await extra(sold); if (mine !== era) return [];
  basket.draw(); return [basketBox];
};
addEventListener("signedout", () => { basketAsk++; clearTimeout(basketTyping); basketSay(""); offer("", []); $("basketFind").value = ""; basketSold = null; basket.forget(); });  // nothing with a cost stays in the page
$("basketScan").onclick = () => { if (!codes) loadCodes(); scanner.stop(); $("basketScan").after($("camera")); scanner.start(basketScanned, true); };
$("basketFind").oninput = () => { clearTimeout(basketTyping); basketAsk++; basketTyping = setTimeout(() => basketSearch(false), 350); };
$("basketForm").onsubmit = e => { e.preventDefault(); clearTimeout(basketTyping); basketSearch(true); };
