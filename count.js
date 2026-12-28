"use strict";
let token = session.get("countToken"), who = session.get("countWho"), item = null, done = 0, busy = false;
let counted = [];  // what was counted here since signing in, newest first; only in the open page
let manager = session.get("countManager") === "yes";  // records what is taken out of the store, instead of counting; the server checks it too

const show = id => { for (const s of ["who", "find", "item"]) $(s).hidden = s !== id; $("logout").hidden = id === "who"; };
const rpc = (name, args) => request("/rest/v1/rpc/" + name, { p_token: token, ...args });
function leave(text) { scanner.stop(); $("basketBox").replaceChildren(); token = who = ""; session.set("countToken", ""); session.set("countWho", ""); session.set("countManager", ""); manager = false; dress(); session.set("used", ""); item = null; done = 0; counted = []; drawCounted(); $("done").textContent = 0; $("whoForm").reset(); names = new Map(); prices = new Map(); $("progressBox").hidden = $("again").hidden = true; show("who"); message([text, waiting().length ? "יש רישומים שעוד לא נשלחו. צריך להיכנס שוב כשיש קליטה." : ""].filter(Boolean).join(" ")); }
const explain = e => e.status === 401 || e.status === 403 ? leave("הכניסה נסגרה. אפשר לנסות להיכנס שוב, או לפנות למנהל החנות.") : message(e.message);

/** The page as a worker sees it, or as a manager does. */
function dress() {
  $("title").textContent = manager ? "נלקח מהחנות" : "ספירת מלאי"; $("doneText").textContent = manager ? "נרשמו עכשיו" : "נספרו עכשיו";
  $("basketBox").hidden = !manager; $("placeBox").hidden = manager; $("toBox").hidden = !manager; $("qtyText").textContent = manager ? "כמה נלקח?" : "כמה יש במקום הזה?";
  if (manager) $("progressBox").hidden = $("again").hidden = true; else $("takenBox").hidden = true;
}
$("to").append(...Object.entries(PLACES).map(([name, sub]) => el("label", {}, el("input", { type: "radio", name: "to", value: name }), el("span", {}, el("b", { textContent: name }), el("small", { textContent: sub })))));
const whereTo = () => document.querySelector("input[name=to]:checked")?.value || "";

function home() { item = null; again = null; $("me").textContent = who; $("text").value = ""; $("results").textContent = ""; show("find"); drawWaiting(); if (manager) { basket.load(); reprice(); basket.draw(); } manager ? taken() : todo(); if (!names.size) loadNames(); }

function fill(data) {
  item = data;
  const had = data.counted !== null;
  $("name").textContent = data.name; $("code").replaceChildren(codeRow(data.barcode)); drawOther();
  $("before").hidden = !had; sum(); for (const i of document.querySelectorAll("input[name=to]")) i.checked = false;
  $("save").textContent = manager ? "לרשום ולהוריד מהמלאי" : had ? "להוסיף לספירה" : "שמירה";
  if (had) $("before").textContent = `כבר נספר: ${Number(data.counted)}. הכמות החדשה תתווסף. (${[data.who, data.place].filter(Boolean).join(", ")}, ${data.at.slice(8, 10)}.${data.at.slice(5, 7)} ${data.at.slice(11, 16)})`;
  show("item");
}

/** Products with a look-alike barcode, from the list on the phone. */
const others = code => alike(code).filter(b => names.has(b)).map(b => ({ barcode: b, name: names.get(b), sale_price: prices.get(b) }));
const drawOther = () => { if (item) $("other").replaceChildren(...choices("יש עוד מוצר עם ברקוד דומה. אם הוא זה שביד, ללחוץ עליו:", others(item.barcode), i => open(i.barcode, true))); };

/** Shows what the total will be, for an item that was already counted. */
function sum() {
  const add = $("qty").value;
  $("total").hidden = !item || item.counted === null || add === "";
  if (!$("total").hidden) $("total").textContent = `ביחד: ${Number(item.counted)} + ${Number(add)} = ${Number((Number(item.counted) + Number(add)).toFixed(3))}`;
}

/** Phones that signed in before have a code, so wrong passwords typed elsewhere do not stop them. */
const devices = () => { try { return JSON.parse(memory.get("devices") || "{}"); } catch { return {}; } }, sameName = n => n.trim().replace(/\s+/g, " ").toLowerCase();

/** The item list, kept while the page is open, so items are recognised without a connection. */
let names = new Map(), prices = new Map();  // prices: sale prices, only for a manager; costs are never sent to this page
async function loadNames() { const me = token; try { const l = await rpc(manager ? "take_names" : "count_names"); if (me !== token) return; names = new Map(l); prices = new Map(manager ? l.map(([b, , p]) => [b, p]) : []); drawOther(); if (manager && reprice()) basket.draw(); } catch { /* next time */ } }
const reprice = () => basket.fresh(basket.rows.filter(r => prices.has(r.barcode)).map(r => ({ barcode: r.barcode, name: names.get(r.barcode), sale_price: prices.get(r.barcode) })));
const known = code => sameCode(code).find(b => names.has(b));
scanner.known = code => names.size ? Boolean(known(code)) : null;

async function open(barcode, exact, scanned) {
  const me = token;
  message(""); again = null; if (manager) $("results").replaceChildren();
  const same = exact ? [] : twins(barcode, b => names.has(b));
  if (same.length > 1) {
    home(); $("results").replaceChildren(...same.map(b => el("button", { type: "button", className: "wide second", onclick: () => open(b, true) }, names.get(b), codeRow(b))));
    message("יש כמה מוצרים עם הברקוד הזה. לבחור למטה את מה שמחזיקים ביד."); return $("results").scrollIntoView({ block: "center" });
  }
  let data;
  try { data = await rpc(manager ? "take_find" : "count_find", { p_barcode: exact ? barcode : known(barcode) || barcode }); if (manager) data.counted = null; }
  catch (e) {
    if (me !== token) return;
    const b = e.status === 0 ? known(barcode) : undefined;
    if (!b) return explain(e);
    data = { barcode: b, name: names.get(b), counted: null, seen: null, sale_price: prices.get(b) };
    message("אין קליטה. אפשר להמשיך, וזה יישלח לבד כשתחזור.");
  }
  if (me !== token) return;  // signed out while waiting for the answer
  if (data.error) { message(`הברקוד לא נמצא: ${barcode}. אפשר לסרוק שוב, או להקליד למטה ברקוד או שם מוצר.`); return scrollTo(0, 0); }
  if (manager) { if (data.sale_price !== undefined) prices.set(data.barcode, data.sale_price); const n = basket.added; scanned ? basket.scan(data) : basket.add(data); $("text").value = ""; const raised = basket.added > n; return $("results").replaceChildren(...choices(raised ? SWAP : MORE, others(data.barcode), i => { $("results").replaceChildren(); raised ? basket.swap(data.barcode, i) : basket.add(i); })); }
  $("qty").value = ""; fill(data); $("qty").focus({ preventScroll: true }); $("item").scrollIntoView();
}

// ---- saving ----
// Every save is first written on the phone, with its own code, and removed when the server has it. The code makes sure it is never counted twice.
// One the server refused stays in the list with the reason, until it is recorded again or taken off the list by hand.
const waiting = () => { try { return JSON.parse(memory.get("waiting") || "[]"); } catch { return []; } };
const store = l => memory.set("waiting", l.length ? JSON.stringify(l) : "");
const drop = uid => store(waiting().filter(e => e.uid !== uid));
const refuse = (uid, problem) => { counted = counted.filter(c => c.uid !== uid); store(waiting().map(e => e.uid === uid ? { ...e, problem } : e)); };
const REASONS = { old: "נרשם לפני יותר מיומיים, או לפני שהספירה הנוכחית התחילה.", replaced: "הכמות תוקנה על ידי מנהל החנות אחרי הספירה הזאת, ולכן היא לא נוספה.", not_found: "הברקוד לא נמצא בקטלוג.", bad_input: "הכמות או המקום לא תקינים." };
const sameRole = e => Boolean(e.take) === manager;
const mine = () => waiting().filter(e => e.who === who && sameRole(e) && !e.problem);
const send = (e, seen) => e.take ? rpc("take_put", { p_uid: e.uid, p_barcode: e.barcode, p_qty: e.qty, p_place: e.place, p_age: (Date.now() - e.at) / 1000 }) : rpc("count_put", { p_uid: e.uid, p_barcode: e.barcode, p_qty: e.qty, p_place: e.place, p_seen: seen, p_age: (Date.now() - e.at) / 1000 });

/** The last items counted here, with their barcodes. */
function drawCounted() {
  const w = waiting(), late = new Set(w.map(e => e.uid)); counted = counted.filter(c => !w.some(e => e.uid === c.uid && e.problem));  // refused, maybe in another window
  const l = manager ? [] : counted; $("countedBox").hidden = !l.length;
  $("countedList").replaceChildren(...l.map(c => el("div", { className: "item" }, el("div", { className: "top" }, el("div", {}, el("div", { className: "name", textContent: c.name }), codeRow(c.barcode), el("div", { className: "muted", textContent: [c.place, new Date(c.at).toTimeString().slice(0, 5), late.has(c.uid) ? "מחכה לקליטה" : ""].filter(Boolean).join(" · ") })), el("div", { className: "key" }, el("b", { textContent: c.qty }), el("span", { textContent: "נספר" }))))));
}

/** Everything that waits on this phone: what will be sent, and what cannot be sent now and why. */
function drawWaiting() {
  drawCounted();
  const all = waiting(), n = mine().length, open = Boolean($("waiting").querySelector("details[open]")); $("waiting").hidden = !all.length; if (!all.length) return $("waiting").replaceChildren();
  const stuck = all.length - n, text = [n ? `${n === 1 ? "רישום אחד מחכה" : `${n} רישומים מחכים`} בטלפון לקליטה. לא לסגור את הדף עד שיישלחו.` : "", stuck ? `${stuck === 1 ? "רישום אחד לא נשלח" : `${stuck} רישומים לא נשלחו`} וצריך לטפל בזה.` : ""].filter(Boolean).join(" ");
  const why = e => e.who !== who ? `נרשם בכניסה של ${e.who}. יישלח אחרי כניסה בשם הזה.` : !sameRole(e) ? "נרשם בתפקיד אחר, ולכן לא יישלח מכאן. להראות למנהל החנות." : e.problem ? `לא התקבל. ${REASONS[e.problem] || "השרת לא קיבל את הרישום."}` : "יישלח לבד כשתהיה קליטה.";
  const when = t => { const d = new Date(t), two = v => String(v).padStart(2, "0"); return `${two(d.getDate())}.${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}`; };
  $("waiting").replaceChildren(el("div", { textContent: text }), el("details", { open }, el("summary", { textContent: "לראות מה מחכה" }), ...all.map(e => {
    const row = el("div", { className: "item" }, el("div", { className: "name", textContent: `${e.name}: ${e.qty}` }), codeRow(e.barcode), el("div", { className: "muted", textContent: [e.take ? `נלקח: ${e.place}` : e.place, when(e.at)].filter(Boolean).join(" · ") }), el("div", { textContent: why(e) }));
    if (e.who === who && sameRole(e) && e.problem) row.append(el("button", { type: "button", className: "second small", textContent: "לרשום שוב", onclick: () => redo(e) }));
    if (e.who === who && (e.problem || !sameRole(e))) row.append(el("button", { type: "button", className: "second small", textContent: "להסיר מהרשימה", onclick() { if (confirm(`להסיר את הרישום?\n${e.name}, ${e.qty}${codeLine(e.barcode)}\nהוא לא יישלח.`)) { drop(e.uid); drawWaiting(); } } }));
    return row; })));
}
/** Opens the item of a refused entry with its quantity. The entry leaves the list when the new one is saved. After the owner's correction the old quantity is only told, not filled in: it may already be part of the number. */
async function redo(e) { if (e.take) { basket.add({ ...e, sale_price: prices.get(e.barcode) }, e.qty); drop(e.uid); return drawWaiting(); } await open(e.barcode, true); if (!item) return; again = e.uid; if (e.problem === "replaced") message(`קודם נרשם כאן ${e.qty}, ואחר כך מנהל החנות תיקן את הכמות. לרשום רק מה שלא נכלל בה.${codeLine(e.barcode)}`); else $("qty").value = e.qty; sum(); }

let saving = null, again = null;  // the item that is being sent now; the refused entry that is recorded again
async function save() {
  if (!item) return;
  if (busy && saving === item) return message("שומר, רק רגע...", true);
  if (!$("qtyForm").reportValidity()) return;
  if (manager && !(Number($("qty").value) > 0)) return message("צריך לרשום כמה נלקח.");
  if (manager && !whereTo()) return message("צריך לבחור לאן נלקח.");
  const me = token, from = item, here = () => item === from, e = { uid: newCode(), who, barcode: item.barcode, name: item.name, qty: Number($("qty").value), place: manager ? whereTo() : $("place").value, take: manager, at: Date.now() }, seen = item.seen, old = again;
  store([...waiting(), e]);
  const stored = waiting().some(x => x.uid === e.uid), saved = d => { if (old) drop(old); $("done").textContent = ++done; if (!e.take) counted = [{ ...e, barcode: d?.barcode || e.barcode, name: d?.name || e.name }, ...counted].slice(0, 30); };
  if (busy) {  // an earlier one is still on its way
    if (!stored) return message("הרישום הקודם עוד נשלח. ללחוץ שוב בעוד רגע.");
    saved(); message(`נשמר בטלפון: ${e.name}, ${e.qty}. יישלח מיד אחרי הרישום הקודם.${codeLine(e.barcode)}`, true); return home();
  }
  const later = () => { busy = false; saving = null; drawWaiting(); if (token) flush(true); };
  busy = true; saving = from; message("שומר...", true);
  try {
    const data = await send(e, seen);
    if (token !== me) { if (data.error) refuse(e.uid, data.error); else { drop(e.uid); if (old) drop(old); } return later(); }  // someone else may be signed in now
    drop(e.uid);
    if (data.error === "changed") { if (here()) fill(data); message(`${e.name} נספר עכשיו גם בטלפון אחר, ולא נשמר מכאן. אם זה מקום אחר, ${here() ? "ללחוץ שוב כדי להוסיף" : "לסרוק ולרשום שוב"}.${codeLine(e.barcode)}`); }
    else if (data.error) message(`לא נשמר: ${e.name}, ${e.qty}. ${REASONS[data.error] || "כדאי לנסות שוב."}${codeLine(e.barcode)}`);
    else { saved(data); message(e.take ? `נרשם: ${data.name}, ${e.qty}, ${e.place}` : `נשמר: ${data.name}, סה״כ ${Number(data.counted)}${codeLine(data.barcode)}`, true); if (here()) { home(); if (e.take) scrollTo(0, 0); } }
  } catch (err) {
    if (token !== me) { if (old && stored) drop(old); return later(); }  // it stays on the phone for the one who counted
    const signedOut = err.status === 401 || err.status === 403, refused = err.status >= 400 && err.status < 500 && !signedOut;
    if (stored && signedOut) { if (old) drop(old); explain(err); }  // kept on the phone, sent after the next sign-in
    else if (stored && !refused) { saved(); message(`אין קליטה. נשמר בטלפון: ${e.name}, ${e.qty}. יישלח לבד.${codeLine(e.barcode)}`, true); if (here()) home(); }
    else { drop(e.uid); explain(err); if (!err.status) message("אין חיבור, ולא נשמר. כדאי לנסות שוב."); }
  }
  busy = false; saving = null; drawWaiting();
  if (mine().length && $("msg").className === "good") flush(true);
}

/** Sends what waited on this phone for the signed-in worker. One that is refused does not hold back the others. */
async function flush(quiet) {
  if (busy || !token || !mine().length) return;
  busy = true; let sent = 0; const failed = [], me = token;
  for (const e of mine()) {
    if (token !== me) break;
    try { const r = await send(e, null); if (r.error) { refuse(e.uid, r.error); failed.push(e.name); } else { drop(e.uid); sent++; counted = counted.map(c => c.uid === e.uid ? { ...c, barcode: r.barcode || c.barcode, name: r.name || c.name } : c); } }
    catch (err) {
      if (token !== me) break;
      if (err.status === 401 || err.status === 403) { explain(err); break; }
      if (!(err.status >= 400 && err.status < 500) || err.status === 408 || err.status === 429) break;  // no connection, or the server is busy: later
      refuse(e.uid, "refused"); failed.push(e.name);
    }
  }
  busy = false; drawWaiting(); if (token !== me) return;
  if (failed.length) message(`לא התקבלו: ${failed.join(", ")}. הם שמורים ברשימה למעלה.`);
  else if (sent && token) { if (quiet !== true) message(sent === 1 ? "הרישום שחיכה נשלח." : `${sent} רישומים שחיכו נשלחו.`, true); manager ? taken() : todo(); }
}
addEventListener("storage", e => { if (e.key === "waiting" || e.key === null) drawWaiting(); });  // another window of this phone sent or refused something
addEventListener("online", () => flush()); setInterval(() => flush(), 15000);

/** Progress, and items the owner asked to count again. */
async function todo() {
  try {
    const t = await rpc("count_todo"), p = t.total ? t.counted / t.total * 100 : 0;
    $("bar").value = p; $("progress").textContent = `${t.counted.toLocaleString("he-IL")} מתוך ${t.total.toLocaleString("he-IL")} מוצרים נספרו`; $("progressBox").hidden = false;
    $("again").hidden = !t.recount.length;
    $("againList").replaceChildren(...t.recount.map(i => el("button", { type: "button", className: "wide second", onclick: () => open(i.barcode, true) }, i.name, codeRow(i.barcode))));
  } catch (e) { if (e.status === 401 || e.status === 403) explain(e); }
}

/** What was taken lately. No prices and no costs: those are only the owner's. */
async function taken() {
  try {
    const rows = (await rpc("take_list")).slice(0, 30); if (!manager) return;
    $("takenBox").hidden = !rows.length;
    $("takenList").replaceChildren(...rows.map(r => el("div", { className: "item" }, el("div", { className: "top" }, el("div", {}, el("div", { className: "name", textContent: r.name }), codeRow(r.barcode), el("div", { className: "muted", textContent: `${r.who} · ${r.at.slice(8, 10)}.${r.at.slice(5, 7)} ${r.at.slice(11, 16)}` })), el("div", { className: "key" }, el("b", { textContent: Number(r.qty) }), el("span", { textContent: r.place }))))));
  } catch (e) { if (e.status === 401 || e.status === 403) explain(e); }
}

/** The manager's list of items that are taken together, with sale prices and no costs. Recorded through the same waiting list, so it also works without a connection. */
const basket = makeBasket({ box: $("basketBox"), key: () => "basket:" + who, say: message, async record(rows, place) {
  const me = token;
  const l = rows.map(r => ({ uid: newCode(), who, barcode: r.barcode, name: r.name, qty: r.qty, place, take: true, at: Date.now() }));
  store([...waiting(), ...l]);
  if (!waiting().some(e => e.uid === l[0].uid)) { for (const r of [...rows].reverse()) basket.add(r, r.qty); return message("הטלפון לא מצליח לשמור, ושום דבר לא נרשם. אפשר לנסות דפדפן אחר."); }
  done += l.length; $("done").textContent = done; drawWaiting(); message("רושם...", true);
  while (busy) await new Promise(r => setTimeout(r, 200));
  if (me === token) await flush(true); if (!token || me !== token) return;
  const left = l.filter(e => waiting().some(x => x.uid === e.uid)), stuck = waiting().some(e => e.problem && l.some(x => x.uid === e.uid));
  if (!left.length) message(`נרשם: ${l.length === 1 ? "מוצר אחד" : `${l.length} מוצרים`}, ${unitsText(l.reduce((n, e) => n + e.qty, 0))}, ${place}`, true);
  else if (!stuck) message(`אין קליטה. ${left.length === 1 ? "רישום אחד שמור" : `${left.length} רישומים שמורים`} בטלפון, וזה יישלח לבד.`);
} });
let scans = Promise.resolve();
$("scan").onclick = () => manager ? scanner.start(code => { scans = scans.then(async () => { if (!manager) return; const n = basket.added; await open(code, false, true); scanner.told(basket.added > n); }); }, true) : scanner.start(open);
$("stop").onclick = () => scanner.stop();
$("back").onclick = () => { message(""); home(); };
$("qty").oninput = sum;
$("place").value = session.get("place"); $("place").onchange = () => session.set("place", $("place").value);
$("qtyForm").onsubmit = e => { e.preventDefault(); save(); };
$("whoForm").onsubmit = async e => {
  e.preventDefault(); message("");
  try {
    const r = await request("/rest/v1/rpc/worker_login", { p_username: $("whoName").value, p_password: $("password").value, p_device: devices()[sameName($("whoName").value)] || null });
    const errors = { bad_login: "שם המשתמש או הסיסמה לא נכונים.", locked: "הכניסה שלך נעולה כרגע.", wait: "היו יותר מדי ניסיונות. אפשר לנסות שוב בעוד 5 דקות." };
    if (r.error) return message(errors[r.error]);
    if (r.device) memory.set("devices", JSON.stringify({ ...devices(), [sameName(r.username)]: r.device }));
    token = r.token; who = r.username; manager = Boolean(r.manager); session.set("countManager", manager ? "yes" : ""); dress(); session.set("countToken", token); session.set("countWho", who); session.set("used", String(Date.now())); $("password").value = ""; home(); flush();
  } catch (err) { message(err.message); }
};
async function signOut(text) { const old = token; leave(text); try { await request("/rest/v1/rpc/worker_logout", { p_token: old }); } catch { /* signed out here anyway */ } }
$("logout").onclick = () => signOut();
const expired = autoSignOut(() => token, signOut, 15);
$("typeForm").onsubmit = async e => {
  e.preventDefault(); scanner.stop(); message("");
  const text = $("text").value.trim();
  if (!text) return;
  if (/^\d+$/.test(text) || known(text)) return open(text);  // some barcodes have letters
  try {
    const items = await rpc("count_search", { p_text: text });
    $("results").replaceChildren(...items.map(i => el("button", { type: "button", className: "wide second", onclick: () => open(i.barcode, true) }, i.name, codeRow(i.barcode))));
    if (!items.length) message("לא נמצא מוצר בשם הזה.");
  } catch (err) {
    if (err.status !== 0 || !names.size) return explain(err);
    const words = text.toLowerCase().split(/\s+/), found = [...names].filter(([, n]) => words.every(x => n.toLowerCase().includes(x))).slice(0, 25);
    $("results").replaceChildren(...found.map(([b, n]) => el("button", { type: "button", className: "wide second", onclick: () => open(b, true) }, n, codeRow(b))));
    message(found.length ? "אין קליטה. מחפש ברשימה ששמורה בטלפון." : "אין קליטה, ולא נמצא מוצר בשם הזה.");
  }
};
memory.set("countToken", ""); memory.set("countWho", "");  // older versions kept the sign-in after closing
dress();
if (expired()) signOut("צריך להיכנס שוב."); else if (token) home(); else { show("who"); if (waiting().length) message("יש רישומים שעוד לא נשלחו. צריך להיכנס כשיש קליטה."); }
