// Classic script (parses in any engine): probes the features the wallet needs and, when one is
// missing, replaces the splash with what to do. Served from the page's own origin, so the CSP
// needs no inline hash for it — an inline copy drifted from its hash and was silently blocked.
(function () {
  // The splash is dark unless the user chose otherwise in Settings: a stored Light, or a stored
  // Match device on a light-mode device, is stamped before the first frame so the splash
  // matches the app. Nothing stored means dark, whatever the device prefers.
  try {
    var th = window.localStorage.getItem("theme");
    // Development builds stored nothing for "Auto" and left this marker; theme.ts turns that
    // pair into a stored Match device on this same boot.
    if (th === null && window.localStorage.getItem("theme_choice_seen") !== null) th = "system";
    var light =
      th === "light" ||
      (th === "system" && !!window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches);
    if (light) {
      document.documentElement.setAttribute("data-theme", "light");
      var tc = document.querySelector('meta[name="theme-color"]');
      if (tc) tc.setAttribute("content", "#eef2f0");
      var sb = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
      if (sb) sb.setAttribute("content", "default");
    }
  } catch (e) {
    /* storage blocked: dark */
  }
  var ok = false;
  try {
    // No eval-based syntax probe here: it needs CSP 'unsafe-eval', which we
    // do NOT grant (a wallet holding a seed in localStorage must keep the
    // script surface minimal). Any engine with BigInt + WebAssembly +
    // crypto.getRandomValues already supports the es2020 syntax the bundle
    // uses, so these capability checks are a sufficient gate on their own.
    ok =
      typeof BigInt === "function" &&
      typeof WebAssembly === "object" &&
      typeof Promise !== "undefined" &&
      typeof crypto !== "undefined" &&
      typeof crypto.getRandomValues === "function";
  } catch (e) {
    ok = false;
  }
  // A failure before the app's own code can run: a module of the bundle that this engine cannot
  // parse, or one that throws while it loads (rc34 on WebKit before Safari 16.4: "Invalid regular
  // expression: invalid group specifier name"). main.tsx sets window.__zkasMainStarted in its body,
  // which runs only after every module it imports has loaded; until then nothing else can say what
  // went wrong, and the splash would spin forever. Once main runs, its boot().catch and the React
  // error screen own failures, so nothing here paints over a working wallet.
  var failShown = false;
  function mainStarted() {
    return !!window.__zkasMainStarted;
  }
  function describe(err, where) {
    var meta = document.querySelector('meta[name="zkas-version"]');
    var nav = window.navigator || {};
    var lines = [
      "ZKas Wallet " + ((meta && meta.getAttribute("content")) || "unknown"),
      "Time: " + new Date().toISOString(),
      "Platform: " + (nav.userAgent || "unknown"),
      "Page: " + location.origin + location.pathname,
      "Error: " + ((err && err.name) || "Error") + ": " + ((err && err.message) || String(err)),
    ];
    if (where) lines.push("Where: " + where);
    lines.push("", "Stack:", (err && err.stack) || "(none)", "", "Before the app started (boot-probe).");
    return lines.join("\n");
  }
  function showStartFailure(err, where) {
    if (failShown || mainStarted()) return;
    var el = document.querySelector(".boot");
    if (!el) return;
    failShown = true;
    var report = describe(err, where);
    var box = document.createElement("div");
    box.style.cssText = "max-width:460px;padding:24px;text-align:center;color:var(--boot-ink,#eefaf6);";
    var mark = document.createElement("div");
    mark.style.cssText = "font-size:24px;font-weight:700;margin-bottom:12px;";
    mark.textContent = "ZKas";
    var what = document.createElement("p");
    what.style.cssText = "color:var(--boot-body,#a6bab2);line-height:1.5;";
    what.textContent =
      "The wallet could not start on this device. Your money is safe: it is on the chain, and your keys are in this device's storage, which was not changed.";
    var how = document.createElement("p");
    how.style.cssText = "color:var(--boot-body,#a6bab2);line-height:1.5;";
    how.textContent =
      "Update this system or browser and open the wallet again. If it still stops, send us the technical details below.";
    var msg = document.createElement("p");
    msg.style.cssText = "color:#7a7a8c;line-height:1.5;font-size:12px;word-break:break-all;";
    msg.textContent = ((err && err.name) || "Error") + ": " + ((err && err.message) || String(err));
    var det = document.createElement("details");
    det.style.cssText = "text-align:start;margin-top:8px;";
    var sum = document.createElement("summary");
    sum.style.cssText = "color:var(--boot-body,#a6bab2);font-size:13px;cursor:pointer;";
    sum.textContent = "Technical details";
    var pre = document.createElement("pre");
    pre.style.cssText = "white-space:pre-wrap;word-break:break-all;max-height:220px;overflow:auto;font-size:11px;color:var(--boot-body,#a6bab2);";
    pre.textContent = report;
    var copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "Copy";
    copy.style.cssText = "margin-top:8px;padding:8px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.2);background:transparent;color:inherit;";
    copy.onclick = function () {
      function done() { copy.textContent = "Copied"; }
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(report).then(done, fallback);
          return;
        }
      } catch (e) { /* fall back */ }
      fallback();
      function fallback() {
        var ta = document.createElement("textarea");
        ta.value = report;
        ta.style.cssText = "position:fixed;opacity:0;";
        document.body.appendChild(ta);
        ta.select();
        try { if (document.execCommand("copy")) done(); } catch (e) { /* the text stays on screen */ }
        document.body.removeChild(ta);
      }
    };
    var again = document.createElement("button");
    again.type = "button";
    again.textContent = "Try again";
    again.style.cssText = "margin-top:16px;padding:10px 18px;border-radius:8px;border:0;background:rgb(var(--boot-mint,24,216,189));color:#06110e;font-weight:600;";
    again.onclick = function () { location.reload(); };
    det.appendChild(sum);
    det.appendChild(pre);
    det.appendChild(copy);
    box.appendChild(mark);
    box.appendChild(what);
    box.appendChild(how);
    box.appendChild(msg);
    box.appendChild(det);
    box.appendChild(again);
    el.innerHTML = "";
    el.appendChild(box);
    el.setAttribute("role", "alert");
  }
  // Wait a moment: a module that failed is final, but give a main module that is still loading
  // the chance to start (then this does nothing).
  function onStartFailure(err, where) {
    if (failShown || mainStarted()) return;
    setTimeout(function () { showStartFailure(err, where); }, 1200);
  }
  window.__zkasShowStartFailure = showStartFailure;
  try {
    window.addEventListener(
      "error",
      function (e) {
        var t = e && e.target;
        if (t && t !== window && t.tagName) {
          // A script of the app that could not be loaded at all (not an image or a font).
          if (t.tagName === "SCRIPT" || (t.tagName === "LINK" && /modulepreload/.test(t.rel || "")))
            onStartFailure({ name: "LoadError", message: "could not load " + (t.src || t.href) }, "");
          return;
        }
        onStartFailure(e.error || { name: "Error", message: e.message }, (e.filename || "") + ":" + (e.lineno || 0) + ":" + (e.colno || 0));
      },
      true
    );
    window.addEventListener("unhandledrejection", function (e) {
      if (e && e.reason) onStartFailure(e.reason, "");
    });
  } catch (e) {
    /* an engine without addEventListener cannot run the wallet anyway; the check below says so */
  }

  if (!ok) {
    failShown = true;
    var el = document.querySelector(".boot");
    if (el) {
      el.innerHTML =
        '<div style="max-width:420px;padding:24px;text-align:center;color:var(--boot-ink,#eefaf6);">' +
        '<div style="font-size:24px;font-weight:700;margin-bottom:12px;"><span style="color:rgb(var(--boot-mint,24,216,189));">Z</span>Kas</div>' +
        '<p style="color:var(--boot-body,#a6bab2);line-height:1.5;">This device’s web engine is too old to run the wallet’s cryptography.</p>' +
        '<p style="color:var(--boot-body,#a6bab2);line-height:1.5;">On Android, update <b>Android System WebView</b> (and Chrome) in the Play Store, then reopen the app. In a browser, please update it or try another one.</p>' +
        "</div>";
    }
  }
})();
