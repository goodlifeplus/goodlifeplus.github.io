"use strict";
let token = session.get("countToken"), who = session.get("countWho"), item = null, done = 0, busy = false;
let manager = session.get("countManager") === "yes";  // records what is taken out of the store, instead of counting; the server checks it too

const show = id => { for (const s of ["who", "find", "item"]) $(s).hidden = s !== id; $("logout").hidden = id === "who"; };
const rpc = (name, args) => request("/rest/v1/rpc/" + name, { p_token: token, ...args });
function leave(text) { scanner.stop(); token = who = ""; session.set("countToken", ""); session.set("countWho", ""); session.set("countManager", ""); manager = false; dress(); session.set("used", ""); item = null; done = 0; $("done").textContent = 0; $("whoForm").reset(); names = new Map(); $("progressBox").hidden = $("again").hidden = true; show("who"); message(text || (waiting().length ? "יש רישומים שעוד לא נשלחו. צריך להיכנס שוב כשיש קליטה." : "")); }
const explain = e => e.status === 401 || e.status === 403 ? leave("הכניסה נסגרה. אפשר לנסות להיכנס שוב, או לפנות למנהל החנות.") : message(e.message);

/** The page as a worker sees it, or as a manager does. */
function dress() {
  $("title").textContent = manager ? "נלקח מהחנות" : "ספירת מלאי"; $("doneText").textContent = manager ? "נרשמו עכשיו" : "נספרו עכשיו";
  $("placeBox").hidden = manager; $("toBox").hidden = !manager; $("qtyText").textContent = manager ? "כמה נלקח?" : "כמה יש במקום הזה?";
  if (manager) $("progressBox").hidden = $("again").hidden = true; else $("takenBox").hidden = true;
}
$("to").append(...Object.entries(PLACES).map(([name, sub]) => el("label", {}, el("input", { type: "radio", name: "to", value: name }), el("span", {}, el("b", { textContent: name }), el("small", { textContent: sub })))));
const whereTo = () => document.querySelector("input[name=to]:checked")?.value || "";

function home() { item = null; $("me").textContent = who; $("text").value = ""; $("results").textContent = ""; show("find"); drawWaiting(); manager ? taken() : todo(); if (!names.size) loadNames(); }

function fill(data) {
  item = data;
  const had = data.counted !== null;
  $("name").textContent = data.name; $("code").textContent = data.barcode;
  $("before").hidden = !had; sum(); for (const i of document.querySelectorAll("input[name=to]")) i.checked = false;
  $("save").textContent = manager ? "לרשום ולהוריד מהמלאי" : had ? "להוסיף לספירה" : "שמירה";
  if (had) $("before").textContent = `כבר נספר: ${Number(data.counted)}. הכמות החדשה תתווסף. (${[data.who, data.place].filter(Boolean).join(", ")}, ${data.at.slice(8, 10)}.${data.at.slice(5, 7)} ${data.at.slice(11, 16)})`;
  show("item");
}

/** Shows what the total will be, for an item that was already counted. */
function sum() {
  const add = $("qty").value;
  $("total").hidden = !item || item.counted === null || add === "";
  if (!$("total").hidden) $("total").textContent = `ביחד: ${Number(item.counted)} + ${Number(add)} = ${Number((Number(item.counted) + Number(add)).toFixed(3))}`;
}

/** The item list, kept while the page is open, so items are recognised without a connection. */
let names = new Map();
async function loadNames() { try { names = new Map(await rpc("count_names")); } catch { /* next time */ } }
const known = code => sameCode(code).find(b => names.has(b));
scanner.known = code => names.size ? Boolean(known(code)) : null;

async function open(barcode) {
  message("");
  let data;
  try { data = await rpc(manager ? "take_find" : "count_find", { p_barcode: known(barcode) || barcode }); if (manager) data.counted = null; }
  catch (e) {
    const b = e.status === 0 ? known(barcode) : undefined;
    if (!b) return explain(e);
    data = { barcode: b, name: names.get(b), counted: null, seen: null };
    message("אין קליטה. אפשר להמשיך, וזה יישלח לבד כשתחזור.");
  }
  if (data.error) { message(`הברקוד לא נמצא: ${barcode}. אפשר לסרוק שוב, או להקליד למטה ברקוד או שם מוצר.`); return scrollTo(0, 0); }
  $("qty").value = ""; fill(data); $("qty").focus({ preventScroll: true }); $("item").scrollIntoView();
}

// ---- saving ----
// Every save is first written on the phone, with its own code, and removed when the server has it. The code makes sure it is never counted twice.
const waiting = () => { try { return JSON.parse(memory.get("waiting") || "[]"); } catch { return []; } };
const drop = uid => memory.set("waiting", (l => l.length ? JSON.stringify(l) : "")(waiting().filter(e => e.uid !== uid)));
const mine = () => waiting().filter(e => e.who === who && Boolean(e.take) === manager);
const send = (e, seen) => e.take ? rpc("take_put", { p_uid: e.uid, p_barcode: e.barcode, p_qty: e.qty, p_place: e.place, p_age: (Date.now() - e.at) / 1000 }) : rpc("count_put", { p_uid: e.uid, p_barcode: e.barcode, p_qty: e.qty, p_place: e.place, p_seen: seen, p_age: (Date.now() - e.at) / 1000 });
function drawWaiting() { const n = mine().length; $("waiting").hidden = !n; $("waiting").textContent = n ? `${n === 1 ? "רישום אחד מחכה" : `${n} רישומים מחכים`} בטלפון לקליטה. לא לסגור את הדף עד שיישלחו.` : ""; }

async function save() {
  if (busy || !item || !$("qtyForm").reportValidity()) return;
  if (manager && !(Number($("qty").value) > 0)) return message("צריך לרשום כמה נלקח.");
  if (manager && !whereTo()) return message("צריך לבחור לאן נלקח.");
  busy = true;
  const e = { uid: newCode(), who, barcode: item.barcode, name: item.name, qty: Number($("qty").value), place: manager ? whereTo() : $("place").value, take: manager, at: Date.now() }, seen = item.seen;
  memory.set("waiting", JSON.stringify([...waiting(), e]));
  const stored = waiting().some(x => x.uid === e.uid);
  try {
    const data = await send(e, seen); drop(e.uid);
    if (data.error === "changed") { fill(data); message("המוצר נספר עכשיו גם בטלפון אחר. אם זה מקום אחר, ללחוץ שוב כדי להוסיף."); }
    else if (data.error) message("לא נשמר. כדאי לבדוק את הכמות ולנסות שוב.");
    else if (e.take) { $("done").textContent = ++done; message(`נרשם: ${data.name}, ${e.qty}, ${e.place}`, true); home(); scrollTo(0, 0); }
    else { $("done").textContent = ++done; message(`נשמר: ${data.name}, סה״כ ${Number(data.counted)}`, true); home(); }
  } catch (err) {
    const signedOut = err.status === 401 || err.status === 403, refused = err.status >= 400 && err.status < 500 && !signedOut;
    if (stored && signedOut) explain(err);  // kept on the phone, sent after the next sign-in
    else if (stored && !refused) { $("done").textContent = ++done; message(`אין קליטה. נשמר בטלפון: ${e.name}, ${e.qty}. יישלח לבד.`, true); home(); }
    else { drop(e.uid); explain(err); if (!err.status) message("אין חיבור, ולא נשמר. כדאי לנסות שוב."); }
  }
  busy = false; drawWaiting();
}

/** Sends what waited on this phone for the signed-in worker. */
async function flush() {
  if (busy || !token || !mine().length) return;
  busy = true; let sent = 0; const failed = [];
  try {
    for (const e of mine()) { const r = await send(e, null); drop(e.uid); r.error ? failed.push(e.name) : sent++; }
  } catch (err) { if (err.status === 401 || err.status === 403) explain(err); }
  busy = false; drawWaiting();
  if (failed.length) message(`לא התקבלו, צריך לרשום שוב: ${failed.join(", ")}`);
  else if (sent && token) { message(sent === 1 ? "הרישום שחיכה נשלח." : `${sent} רישומים שחיכו נשלחו.`, true); manager ? taken() : todo(); }
}
addEventListener("online", flush); setInterval(flush, 15000);

/** Progress, and items the owner asked to count again. */
async function todo() {
  try {
    const t = await rpc("count_todo"), p = t.total ? t.counted / t.total * 100 : 0;
    $("bar").value = p; $("progress").textContent = `${t.counted.toLocaleString("he-IL")} מתוך ${t.total.toLocaleString("he-IL")} מוצרים נספרו`; $("progressBox").hidden = false;
    $("again").hidden = !t.recount.length;
    $("againList").replaceChildren(...t.recount.map(i => el("button", { type: "button", className: "wide second", textContent: i.name, onclick: () => open(i.barcode) })));
  } catch (e) { if (e.status === 401 || e.status === 403) explain(e); }
}

/** What was taken lately. No prices and no costs: those are only the owner's. */
async function taken() {
  try {
    const rows = (await rpc("take_list")).slice(0, 30); if (!manager) return;
    $("takenBox").hidden = !rows.length;
    $("takenList").replaceChildren(...rows.map(r => el("div", { className: "item" }, el("div", { className: "top" }, el("div", {}, el("div", { className: "name", textContent: r.name }), el("div", { className: "muted", textContent: `${r.who} · ${r.at.slice(8, 10)}.${r.at.slice(5, 7)} ${r.at.slice(11, 16)}` })), el("div", { className: "key" }, el("b", { textContent: Number(r.qty) }), el("span", { textContent: r.place }))))));
  } catch (e) { if (e.status === 401 || e.status === 403) explain(e); }
}

$("scan").onclick = () => scanner.start(open);
$("stop").onclick = () => scanner.stop();
$("back").onclick = () => { message(""); home(); };
$("qty").oninput = sum;
$("place").value = session.get("place"); $("place").onchange = () => session.set("place", $("place").value);
$("qtyForm").onsubmit = e => { e.preventDefault(); save(); };
$("whoForm").onsubmit = async e => {
  e.preventDefault(); message("");
  try {
    const r = await request("/rest/v1/rpc/worker_login", { p_username: $("whoName").value, p_password: $("password").value });
    const errors = { bad_login: "שם המשתמש או הסיסמה לא נכונים.", locked: "הכניסה שלך נעולה כרגע.", wait: "היו יותר מדי ניסיונות. אפשר לנסות שוב בעוד 5 דקות." };
    if (r.error) return message(errors[r.error]);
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
    $("results").replaceChildren(...items.map(i => el("button", { type: "button", className: "wide second", textContent: i.name, onclick: () => open(i.barcode) })));
    if (!items.length) message("לא נמצא מוצר בשם הזה.");
  } catch (err) {
    if (err.status !== 0 || !names.size) return explain(err);
    const words = text.toLowerCase().split(/\s+/), found = [...names].filter(([, n]) => words.every(x => n.toLowerCase().includes(x))).slice(0, 25);
    $("results").replaceChildren(...found.map(([b, n]) => el("button", { type: "button", className: "wide second", textContent: n, onclick: () => open(b) })));
    message(found.length ? "אין קליטה. מחפש ברשימה ששמורה בטלפון." : "אין קליטה, ולא נמצא מוצר בשם הזה.");
  }
};
memory.set("countToken", ""); memory.set("countWho", "");  // older versions kept the sign-in after closing
dress();
if (expired()) signOut("צריך להיכנס שוב."); else if (token) home(); else show("who");
