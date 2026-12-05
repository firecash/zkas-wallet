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
  if (!ok) {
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
