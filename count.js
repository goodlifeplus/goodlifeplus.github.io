"use strict";
let token = session.get("countToken"), who = session.get("countWho"), item = null, done = 0, busy = false;

const show = id => { for (const s of ["who", "find", "item"]) $(s).hidden = s !== id; $("logout").hidden = id === "who"; };
const rpc = (name, args) => request("/rest/v1/rpc/" + name, { p_token: token, ...args });
function leave(text) { scanner.stop(); token = who = ""; session.set("countToken", ""); session.set("countWho", ""); session.set("used", ""); item = null; done = 0; $("done").textContent = 0; $("whoForm").reset(); show("who"); message(text || ""); }
const explain = e => e.status === 401 || e.status === 403 ? leave("הכניסה נסגרה. אפשר לנסות להיכנס שוב, או לפנות למנהל החנות.") : message(e.message);

function home() { item = null; $("me").textContent = who; $("text").value = ""; $("results").textContent = ""; show("find"); }

function fill(data) {
  item = data;
  const had = data.counted !== null;
  $("name").textContent = data.name; $("code").textContent = data.barcode;
  $("before").hidden = !had; sum();
  $("save").textContent = had ? "להוסיף לספירה" : "שמירה";
  if (had) $("before").textContent = `כבר נספר: ${Number(data.counted)}. הכמות החדשה תתווסף. (${[data.who, data.place].filter(Boolean).join(", ")}, ${data.at.slice(8, 10)}.${data.at.slice(5, 7)} ${data.at.slice(11, 16)})`;
  show("item");
}

/** Shows what the total will be, for an item that was already counted. */
function sum() {
  const add = $("qty").value;
  $("total").hidden = !item || item.counted === null || add === "";
  if (!$("total").hidden) $("total").textContent = `ביחד: ${Number(item.counted)} + ${Number(add)} = ${Number((Number(item.counted) + Number(add)).toFixed(3))}`;
}

async function open(barcode) {
  message("");
  try {
    const data = await rpc("count_find", { p_barcode: barcode });
    if (data.error) { message(`מוצר לא נמצא. הברקוד: ${barcode}. אפשר לסרוק שוב, או להקליד למטה את שם המוצר.`); return scrollTo(0, 0); }
    $("qty").value = ""; fill(data); $("qty").focus({ preventScroll: true }); $("item").scrollIntoView();
  } catch (e) { explain(e); }
}

async function save() {
  if (busy || !$("qtyForm").reportValidity()) return;
  busy = true;
  try {
    const data = await rpc("count_save", { p_barcode: item.barcode, p_qty: Number($("qty").value), p_mode: "add", p_seen: item.seen, p_place: $("place").value });
    if (data.error === "changed") { fill(data); message("המוצר נספר עכשיו גם בטלפון אחר. אם זה מקום אחר, ללחוץ שוב כדי להוסיף."); }
    else if (data.error) message("לא נשמר. כדאי לבדוק את הכמות ולנסות שוב.");
    else { $("done").textContent = ++done; message(`נשמר: ${data.name}, סה״כ ${Number(data.counted)}`, true); home(); }
  } catch (e) { explain(e); if (!e.status) message("אין חיבור, ולא בטוח שנשמר. לסרוק שוב את המוצר ולבדוק."); }
  busy = false;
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
    token = r.token; who = r.username; session.set("countToken", token); session.set("countWho", who); session.set("used", String(Date.now())); $("password").value = ""; home();
  } catch (err) { message(err.message); }
};
async function signOut(text) { const old = token; leave(text); try { await request("/rest/v1/rpc/worker_logout", { p_token: old }); } catch { /* signed out here anyway */ } }
$("logout").onclick = () => signOut();
const expired = autoSignOut(() => token, signOut, 15);
$("typeForm").onsubmit = async e => {
  e.preventDefault(); scanner.stop(); message("");
  const text = $("text").value.trim();
  if (!text) return;
  if (/^\d+$/.test(text)) return open(text);
  try {
    const items = await rpc("count_search", { p_text: text });
    $("results").replaceChildren(...items.map(i => el("button", { type: "button", className: "wide second", textContent: i.name, onclick: () => open(i.barcode) })));
    if (!items.length) message("לא נמצא מוצר בשם הזה.");
  } catch (err) { explain(err); }
};
memory.set("countToken", ""); memory.set("countWho", "");  // older versions kept the sign-in after closing
if (expired()) signOut("צריך להיכנס שוב."); else if (token) home(); else show("who");
