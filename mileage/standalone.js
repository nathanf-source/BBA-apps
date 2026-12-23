/*
  Standalone mode for BroomesBox web apps.
  The apps were first written to run inside Claude, where they ask for
  "claude.use('db')" and friends. This file answers those requests on the phone
  itself instead, so the same app runs on its own:
    - db: saved in this browser's storage (localStorage), on this phone only
    - user: always "me"
    - downloads: files are saved with the browser's normal download
  It also registers the offline helper (sw.js) and adds a small
  "Back up / Restore" bar, since nothing is stored anywhere else.

  Set window.SA_APP = "mileage" (or "invoices") before loading this file.
*/
(function () {
  "use strict";
  var APP = window.SA_APP || "app";
  var PREFIX = "sa:" + APP + ":";

  function read(coll) {
    try { return JSON.parse(localStorage.getItem(PREFIX + coll)) || {}; } catch (e) { return {}; }
  }
  function write(coll, obj) {
    try { localStorage.setItem(PREFIX + coll, JSON.stringify(obj)); }
    catch (e) { var err = new Error("This phone's storage for the app is full."); err.code = "storage_full"; throw err; }
  }
  function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
  function freeze(v) { return Object.freeze(clone(v)); }

  var listeners = {};          // collection path -> [{cb, id?}]
  function notify(coll) {
    (listeners[coll] || []).slice().forEach(function (l) {
      setTimeout(function () { l.id ? l.cb(docSnap(coll, l.id)) : l.cb(collSnap(coll)); }, 0);
    });
  }
  function docSnap(coll, id) {
    var all = read(coll), has = Object.prototype.hasOwnProperty.call(all, id);
    var data = has ? freeze(all[id]) : undefined;
    return { id: id, exists: has, metadata: { fromCache: false }, data: function () { return data; } };
  }
  function collSnap(coll) {
    var all = read(coll);
    var docs = Object.keys(all).map(function (id) { var d = freeze(all[id]); return { id: id, exists: true, data: function () { return d; } }; });
    return { docs: docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false } };
  }
  function docRef(coll, id) {
    return {
      id: id,
      get: function () { return Promise.resolve(docSnap(coll, id)); },
      set: function (data) { var all = read(coll); all[id] = clone(data); write(coll, all); notify(coll); return Promise.resolve(); },
      update: function (data) {
        var all = read(coll);
        if (!all[id]) { var e = new Error("Not found"); e.code = "not_found"; return Promise.reject(e); }
        Object.keys(data).forEach(function (k) { all[id][k] = clone(data[k]); });
        write(coll, all); notify(coll); return Promise.resolve();
      },
      delete: function () { var all = read(coll); delete all[id]; write(coll, all); notify(coll); return Promise.resolve(); },
      onSnapshot: function (cb) {
        var l = { cb: cb, id: id }; (listeners[coll] = listeners[coll] || []).push(l);
        setTimeout(function () { cb(docSnap(coll, id)); }, 0);
        return function () { listeners[coll] = listeners[coll].filter(function (x) { return x !== l; }); };
      }
    };
  }
  function collRef(coll) {
    return {
      get: function () { return Promise.resolve(collSnap(coll)); },
      doc: function (id) { return docRef(coll, String(id)); },
      onSnapshot: function (cb) {
        var l = { cb: cb }; (listeners[coll] = listeners[coll] || []).push(l);
        setTimeout(function () { cb(collSnap(coll)); }, 0);
        return function () { listeners[coll] = listeners[coll].filter(function (x) { return x !== l; }); };
      }
    };
  }
  var db = Object.freeze({
    collection: function (path) { return collRef(String(path)); },
    doc: function (path) { var p = String(path), i = p.lastIndexOf("/"); return docRef(p.slice(0, i), p.slice(i + 1)); }
  });

  function toBlob(data, filename) {
    if (data instanceof Blob) return data;
    var type = /\.pdf$/i.test(filename) ? "application/pdf" : /\.csv$/i.test(filename) ? "text/csv" : /\.json$/i.test(filename) ? "application/json" : "application/octet-stream";
    return new Blob([data], { type: type });
  }
  function saveFile(filename, data) {
    var blob = toBlob(data, filename), url = URL.createObjectURL(blob);
    var a = document.createElement("a"); a.href = url; a.download = filename; a.rel = "noopener";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
  }
  var downloads = Object.freeze({ save: function (o) { saveFile(o.filename, o.data); return Promise.resolve(); } });
  var user = Object.freeze({ id: function () { return Promise.resolve("me"); } });

  window.claude = Object.freeze({
    use: function (name) {
      return Promise.resolve(name === "db" ? db : name === "downloads" ? downloads : name === "user" ? user : null);
    }
  });

  // ---- Back up / Restore ----
  function backup() {
    var out = { app: APP, savedAt: new Date().toISOString(), data: {} };
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k.indexOf(PREFIX) === 0) out.data[k.slice(PREFIX.length)] = JSON.parse(localStorage.getItem(k));
    }
    var d = new Date(), stamp = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    saveFile(APP + "-backup-" + stamp + ".json", JSON.stringify(out, null, 1));
    try { localStorage.setItem("sa-lastbackup:" + APP, new Date().toISOString()); } catch (e) {}
    paintBar();
  }
  function restore(file) {
    var r = new FileReader();
    r.onload = function () {
      var j; try { j = JSON.parse(r.result); } catch (e) { alert("That file couldn't be read. Pick a backup made by this app."); return; }
      if (!j || j.app !== APP || typeof j.data !== "object") { alert("That backup is for a different app."); return; }
      var n = Object.keys(j.data).length;
      if (!confirm("Replace everything in this app with the backup from " + String(j.savedAt || "").slice(0, 10) + "? (" + n + " lists)")) return;
      var drop = [];
      for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k.indexOf(PREFIX) === 0) drop.push(k); }
      drop.forEach(function (k) { localStorage.removeItem(k); });
      Object.keys(j.data).forEach(function (c) { localStorage.setItem(PREFIX + c, JSON.stringify(j.data[c])); });
      location.reload();
    };
    r.readAsText(file);
  }
  var bar;
  function paintBar() {
    if (!bar) return;
    var last = null; try { last = localStorage.getItem("sa-lastbackup:" + APP); } catch (e) {}
    bar.querySelector(".sa-when").textContent = last ? "Last backup: " + new Date(last).toLocaleDateString("en-CA", { month: "short", day: "numeric" }) : "Not backed up yet";
  }
  function addBar() {
    var st = document.createElement("style");
    st.textContent = ".sa-bar{max-width:560px;margin:28px auto 40px;padding:16px 18px;border-radius:20px;background:rgba(255,253,249,.9);color:#1F1A17;" +
      "font:14px/1.4 'Helvetica Neue',Helvetica,Arial,sans-serif;box-shadow:0 10px 30px rgba(120,90,60,.07);box-sizing:border-box}" +
      ".sa-bar p{margin:0 0 10px;color:#8A7F76}.sa-bar b{color:#1F1A17}.sa-row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}" +
      ".sa-bar button,.sa-bar label{font:600 11px 'Helvetica Neue',Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase;border-radius:99px;padding:11px 16px;cursor:pointer;" +
      "border:1px solid #1F1A17;background:transparent;color:#1F1A17}.sa-bar button.k{background:#1F1A17;color:#FBF6EF}.sa-when{color:#8A7F76;font-size:12px;margin-left:auto}" +
      ".sa-bar input{position:absolute;width:1px;height:1px;opacity:0}";
    document.head.appendChild(st);
    bar = document.createElement("section");
    bar.className = "sa-bar";
    bar.innerHTML = '<p><b>Your data lives on this phone only.</b> Back it up now and then, and keep the file somewhere safe, like Google Drive.</p>' +
      '<div class="sa-row"><button type="button" class="k" id="sa-backup">Back up</button>' +
      '<label for="sa-restore">Restore<input type="file" id="sa-restore" accept=".json,application/json"></label><span class="sa-when"></span></div>';
    var host = document.querySelector("main") || document.body;
    host.appendChild(bar);
    bar.querySelector("#sa-backup").addEventListener("click", backup);
    bar.querySelector("#sa-restore").addEventListener("change", function (e) { var f = e.target.files && e.target.files[0]; e.target.value = ""; if (f) restore(f); });
    paintBar();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", addBar); else addBar();

  // ---- Works offline once opened ----
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    window.addEventListener("load", function () { navigator.serviceWorker.register("sw.js").catch(function () {}); });
  }
})();
