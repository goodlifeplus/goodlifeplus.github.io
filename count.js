"use strict";
const code = location.hash.slice(1) || memory.get("countCode");
if (code) memory.set("countCode", code);
let who = memory.get("countWho"), item = null, done = 0, busy = false;

const show = id => { for (const s of ["who", "find", "item"]) $(s).hidden = s !== id; };
const rpc = (name, args) => request("/rest/v1/rpc/" + name, { p_code: code, ...args });
const explain = e => message(e.status === 401 || e.status === 403 ? "הקישור כבר לא פעיל. צריך לבקש קישור חדש." : e.message);

function home() { item = null; $("me").textContent = who; $("text").value = ""; $("results").textContent = ""; show("find"); }

function fill(data) {
  item = data;
  const had = data.counted !== null;
  $("name").textContent = data.name; $("code").textContent = data.barcode;
  $("before").hidden = $("add").hidden = !had;
  $("save").textContent = had ? "להחליף את הספירה הקודמת" : "שמירה";
  if (had) $("before").textContent = `כבר נספר: ${Number(data.counted)} (${data.who || "במחשב"}, ${data.at.slice(8, 10)}.${data.at.slice(5, 7)} ${data.at.slice(11, 16)})`;
  show("item");
}

async function open(barcode) {
  message("");
  try {
    const data = await rpc("count_find", { p_barcode: barcode });
    if (data.error) return message(`הברקוד ${barcode} לא נמצא בקטלוג.`);
    $("qty").value = ""; fill(data); $("qty").focus();
  } catch (e) { explain(e); }
}

async function save(mode) {
  if (busy || !$("qtyForm").reportValidity()) return;
  busy = true;
  try {
    const data = await rpc("count_save", { p_barcode: item.barcode, p_qty: Number($("qty").value), p_mode: mode, p_who: who, p_seen: item.seen });
    if (data.error === "changed") { fill(data); message("המוצר נספר עכשיו גם בטלפון אחר. לבחור: להחליף או להוסיף."); }
    else if (data.error) message("לא נשמר. כדאי לבדוק את הכמות ולנסות שוב.");
    else { $("done").textContent = ++done; message(`נשמר: ${data.name}, ${Number(data.counted)}`, true); home(); }
  } catch (e) { explain(e); if (!e.status) message("אין חיבור, ולא בטוח שנשמר. לסרוק שוב את המוצר ולבדוק."); }
  busy = false;
}

$("scan").onclick = () => scanner.start(open);
$("stop").onclick = () => scanner.stop();
$("back").onclick = () => { message(""); home(); };
$("add").onclick = () => save("add");
$("qtyForm").onsubmit = e => { e.preventDefault(); save("replace"); };
$("whoForm").onsubmit = e => { e.preventDefault(); who = $("whoName").value.trim(); if (who) { memory.set("countWho", who); home(); } };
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
if (!code) message("הקישור לא מלא. צריך לפתוח את הקישור המלא שנשלח."); else if (who) home(); else show("who");
