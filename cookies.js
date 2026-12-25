/* First-party loading preference. Not a replacement for Google's certified CMP. */
(() => {
  "use strict";
  const NAME = "rlfaster_cookie_choice_v1";
  const MAX_AGE = 180 * 24 * 60 * 60;
  const AD_CLIENT = "ca-pub-7711006504994000";
  const AD_SRC = "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=" + AD_CLIENT;
  const adPage = document.querySelector('meta[name="google-adsense-account"]')?.content === AD_CLIENT;
  const isProduction = /^(www\.)?rlfaster\.fr$/i.test(location.hostname);
  const domain = isProduction ? "; Domain=rlfaster.fr" : "";
  let panel, detail, toggle, status, googleButton, choice = null, adsStarted = false, channel = null;
  let runtimeDenied = false;
  function readChoice() {
    if (runtimeDenied) return "deny";
    try {
      // A deny wins if legacy host/domain cookies coexist.
      const values = document.cookie.split(";").map(x => x.trim())
        .filter(x => x.startsWith(NAME + "=")).map(x => x.slice(NAME.length + 1));
      if (values.includes("deny")) return "deny";
      if (values.length && values.every(x => x === "allow")) return "allow";
    } catch { /* blocked storage: stay denied */ }
    return null;
  }
  function persist(value) {
    try {
      // Replace any host-only cookie from an older deployment.
      if (domain) document.cookie = NAME + "=; Max-Age=0; Path=/; SameSite=Lax; Secure";
      document.cookie = NAME + "=" + value + "; Max-Age=" + MAX_AGE +
        "; Path=/; SameSite=Lax" + (location.protocol === "https:" ? "; Secure" : "") + domain;
      runtimeDenied = false;
      return readChoice() === value;
    } catch { return false; }
  }
  function startAds() {
    if (!adPage || choice !== "allow" || adsStarted || !isProduction || location.protocol !== "https:") return;
    if (document.getElementById("rlf-adsense-script")) { adsStarted = true; return; }
    adsStarted = true;
    const script = document.createElement("script");
    script.id = "rlf-adsense-script";
    script.src = AD_SRC;
    script.async = true;
    script.crossOrigin = "anonymous";
    script.referrerPolicy = "strict-origin-when-cross-origin";
    script.addEventListener("error", () => { script.remove(); adsStarted = false; });
    document.head.appendChild(script);
  }
  function removeOpenParam() {
    try {
      const url = new URL(location.href);
      if (url.searchParams.get("cookies") === "1") {
        url.searchParams.delete("cookies");
        history.replaceState(history.state, "", url.href);
      }
    } catch { /* optional convenience only */ }
  }
  function refreshGoogleButton() {
    if (!googleButton) return;
    googleButton.hidden = choice !== "allow";
    googleButton.textContent = adPage ? "Modifier aussi mes choix publicitaires Google" : "Gérer les choix Google depuis l’accueil";
  }
  function showPanel(expanded = false, focus = false) {
    toggle.checked = choice === "allow";
    detail.hidden = !expanded;
    document.getElementById("rlf-cookie-customize").setAttribute("aria-expanded", String(expanded));
    refreshGoogleButton();
    status.textContent = "";
    panel.hidden = false;
    if (!panel.open) panel.showModal();
    panel.scrollTop = 0;
    document.getElementById("rlf-cookie-heading").focus({preventScroll:true});
  }
  function hidePanel() {
    if (panel.open) panel.close();
    panel.hidden = true;
  }
  function setChoice(value) {
    const saved = persist(value);
    removeOpenParam();
    if (!saved) {
      // Never load ads without a durable explicit permission. If the browser
      // rejects a withdrawal write, retain the refusal for this document.
      runtimeDenied = true;
      choice = "deny";
      toggle.checked = false;
      refreshGoogleButton();
      status.textContent = "Ton navigateur n’a pas enregistré ce choix. La publicité reste désactivée sur cette page.";
      if (adsStarted) {
        try { sessionStorage.setItem(NAME + "_stop", "1"); } catch {}
        location.reload();
      } else if (value === "deny") {
        // Refusing must always give access, even if cookie storage is blocked.
        hidePanel();
      }
      return;
    }
    try { sessionStorage.removeItem(NAME + "_stop"); } catch {}
    choice = value;
    refreshGoogleButton();
    hidePanel();
    try { channel?.postMessage("updated"); } catch {}
    if (value === "deny" && adsStarted) {
      // An already executed third-party script cannot safely be undone by
      // removing its element. Reload with the refusal already persisted.
      location.reload();
      return;
    }
    if (value === "allow") startAds();
  }
  function syncChoice() {
    const next = readChoice();
    if (next === choice) return;
    choice = next;
    if (choice !== "allow" && adsStarted) { location.reload(); return; }
    if (choice === null) showPanel();
    else {
      hidePanel();
      refreshGoogleButton();
      if (choice === "allow") startAds();
    }
  }
  function openGoogleSettings() {
    if (choice !== "allow") return;
    if (!adPage) { location.assign("/?cookies=1"); return; }
    // Official Google Privacy & messaging revocation API. No fabricated TCF
    // consent strings or consent signals are sent by this site-level gate.
    if (typeof window.googlefc?.showRevocationMessage === "function" && window.googlefc?.callbackQueue?.push) {
      hidePanel();
      try { window.googlefc.callbackQueue.push(window.googlefc.showRevocationMessage); return; }
      catch { showPanel(true); }
    }
    status.textContent = "Le message publicitaire Google n’est pas disponible pour le moment. Tu peux toujours désactiver son chargement ici.";
  }
  function init() {
    try { runtimeDenied = sessionStorage.getItem(NAME + "_stop") === "1"; } catch {}
    choice = readChoice();
    panel = document.createElement("dialog");
    panel.id = "rlf-cookie-panel";
    panel.hidden = true;
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-labelledby","rlf-cookie-heading");
    panel.innerHTML = `
      <div class="rlf-cookie-content">
      <img class="rlf-cookie-brand" src="/logo.svg" alt="RLFaster" width="205" height="60">
      <div class="rlf-cookie-head"><span class="rlf-cookie-icon" aria-hidden="true">🍪</span><h2 id="rlf-cookie-heading" tabindex="-1">Cookies et confidentialité</h2></div>
      <p>Les cookies nécessaires permettent la connexion Epic Games et mémorisent ton choix. Google AdSense peut utiliser des traceurs publicitaires pour financer RLFaster. Tu peux refuser : toutes les fonctionnalités du site restent accessibles. Google peut ensuite afficher son propre message de consentement.</p>
      <div class="rlf-cookie-links"><a href="/confidentialite/#cookies">Politique de confidentialité</a><a href="https://policies.google.com/technologies/partner-sites?hl=fr" target="_blank" rel="noopener noreferrer">Utilisation des données par Google</a></div>
      <div class="rlf-cookie-actions">
        <button type="button" id="rlf-cookie-reject">Tout refuser</button>
        <button type="button" id="rlf-cookie-accept">Tout accepter</button>
        <button type="button" id="rlf-cookie-customize" aria-expanded="false" aria-controls="rlf-cookie-details">Personnaliser</button>
      </div>
      <div id="rlf-cookie-details" hidden>
        <div class="rlf-cookie-choice"><div class="rlf-cookie-option"><span><strong>Cookies nécessaires</strong><small>Connexion et sécurité du compte (jusqu’à 30 jours) ; mémorisation de ton choix (180 jours).</small></span><span class="rlf-cookie-always">Toujours actifs</span></div></div>
        <div class="rlf-cookie-choice"><label class="rlf-cookie-option" for="rlf-cookie-advertising"><span><strong>Chargement de Google AdSense</strong><small>Autorise le chargement du service de publicité sur l’accueil. Les choix publicitaires détaillés sont gérés séparément par le message de consentement Google, lorsqu’il est disponible.</small></span><input id="rlf-cookie-advertising" class="rlf-cookie-toggle" type="checkbox"></label></div>
        <button type="button" class="rlf-cookie-save" id="rlf-cookie-save">Enregistrer mes choix</button>
        <button type="button" class="rlf-cookie-google" id="rlf-cookie-google" hidden>Modifier mes choix Google</button>
      </div>
      <p class="rlf-cookie-status" id="rlf-cookie-status" role="status" aria-live="polite"></p>
      </div>`;
    document.body.appendChild(panel);
    detail = document.getElementById("rlf-cookie-details");
    toggle = document.getElementById("rlf-cookie-advertising");
    status = document.getElementById("rlf-cookie-status");
    googleButton = document.getElementById("rlf-cookie-google");
    document.getElementById("rlf-cookie-reject").addEventListener("click", () => setChoice("deny"));
    document.getElementById("rlf-cookie-accept").addEventListener("click", () => setChoice("allow"));
    document.getElementById("rlf-cookie-customize").addEventListener("click", () => {
      detail.hidden = !detail.hidden;
      document.getElementById("rlf-cookie-customize").setAttribute("aria-expanded", String(!detail.hidden));
    });
    document.getElementById("rlf-cookie-save").addEventListener("click", () => setChoice(toggle.checked ? "allow" : "deny"));
    googleButton.addEventListener("click", openGoogleSettings);
    panel.addEventListener("cancel", event => {
      event.preventDefault();
      // Closing without a choice never enables optional cookies.
      hidePanel();
    });
    document.querySelectorAll("[data-rlfaster-cookies]").forEach(button => button.addEventListener("click", () => showPanel(true, true)));
    try {
      channel = new BroadcastChannel("rlfaster-cookies-v1");
      channel.addEventListener("message", syncChoice);
    } catch {}
    window.addEventListener("focus", syncChoice);
    window.addEventListener("pageshow", syncChoice);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) syncChoice(); });
    const requested = new URL(location.href).searchParams.get("cookies") === "1";
    const readingPolicy = /\/confidentialite\/?$/.test(location.pathname) && location.hash === "#cookies";
    if (requested || runtimeDenied || (choice === null && !readingPolicy)) showPanel(requested || runtimeDenied);
    if (choice === "allow") startAds();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, {once:true});
  else init();
})();
