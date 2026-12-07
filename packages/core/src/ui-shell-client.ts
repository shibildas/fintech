/**
 * Browser-side helpers shared by every dashboard: money formatting, field validation,
 * plain-language results, toasts, tab switching and sign-in. Written with String.raw so
 * regular expressions read exactly as they run in the browser.
 */
export const SHELL_CLIENT_JS = String.raw`
    (function () {
      if (new URLSearchParams(location.search).get("embed") === "1") {
        const ms = document.getElementById("sideMicroservices");
        if (ms) ms.classList.add("hidden");
      }
      const m = location.pathname.match(/^\/(p[1-4])(\/|$)/);
      if (!m) return;
      const prefix = "/" + m[1];
      const origFetch = window.fetch.bind(window);
      window.fetch = function (input, init) {
        if (typeof input === "string" && input.startsWith("/") && !input.startsWith(prefix + "/")) {
          return origFetch(prefix + input, init);
        }
        return origFetch(input, init);
      };
    })();

    const MIN_UX_DELAY_MS = 320;
    let currentUser = null;
    function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
    function esc(s) {
      return String(s ?? "").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
    }
    /** Formats an amount held in paise as Indian rupees, e.g. 150000 -> ₹1,500.00. */
    function formatInr(paise) {
      const n = Number(paise || 0) / 100;
      return "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    /** Converts what a person types in rupees ("1,500.50") to integer paise for the API. */
    function rupeesToPaise(raw) {
      return Math.round(Number(String(raw ?? "").replace(/[₹,\s]/g, "")) * 100);
    }
    function plural(n, one, many) { return n + " " + (Number(n) === 1 ? one : (many || one + "s")); }
    function rupeesOf(id) { return rupeesToPaise(document.getElementById(id)?.value); }
    function formatWhen(iso) {
      const d = new Date(iso);
      if (!iso || isNaN(d.getTime())) return String(iso ?? "—");
      return d.toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
    }

    /* Field validation with messages that say how to fix the input. */
    function clearFieldErrors(ids) {
      for (const id of ids) {
        const el = document.getElementById(id);
        if (!el) continue;
        el.classList.remove("input-invalid");
        el.removeAttribute("aria-invalid");
        const holder = el.closest("label") || el.parentElement;
        const next = holder?.querySelector(".field-err");
        if (next) next.remove();
      }
    }
    function setFieldError(id, msg) {
      const el = document.getElementById(id);
      if (!el) return;
      el.classList.add("input-invalid");
      el.setAttribute("aria-invalid", "true");
      const holder = el.closest("label") || el.parentElement;
      let err = holder?.querySelector(".field-err");
      if (!err) { err = document.createElement("span"); err.className = "field-err"; holder?.appendChild(err); }
      err.textContent = msg;
      el.addEventListener("input", () => clearFieldErrors([id]), { once: true });
    }
    function validateFields(rules) {
      clearFieldErrors(rules.map(r => r.id));
      let firstBad = null;
      for (const r of rules) {
        const el = document.getElementById(r.id);
        const err = r.check(el ? el.value.trim() : "");
        if (err) { setFieldError(r.id, err); if (!firstBad) firstBad = el; }
      }
      if (firstBad) { firstBad.focus(); toast("Check the highlighted fields", "err"); return false; }
      return true;
    }
    const V = {
      vpa: v => /^[a-z0-9._-]{2,64}@[a-z0-9]{2,32}$/i.test(v) ? "" : "Enter a UPI ID like anita@psp1",
      rupees: v => { const n = v.replace(/[₹,\s]/g, ""); return /^\d+(\.\d{1,2})?$/.test(n) && Number(n) > 0 ? "" : "Enter an amount in rupees, like 500 or 499.50"; },
      posInt: v => (/^\d+$/.test(v) && Number(v) > 0) ? "" : "Enter a whole number above 0",
      pin: v => /^\d{4,6}$/.test(v) ? "" : "Enter 4 to 6 digits",
      otp: v => /^\d{6}$/.test(v) ? "" : "Enter the 6-digit code",
      mobile: v => /^[6-9]\d{9}$/.test(v.replace(/[\s-]/g, "")) ? "" : "Enter a 10-digit Indian mobile number",
      nonEmpty: v => v.length > 0 ? "" : "This field is required",
      luhn: v => {
        const d = v.replace(/[\s-]/g, "");
        if (!/^\d{13,19}$/.test(d)) return "Card numbers have 13 to 19 digits";
        let sum = 0, dbl = false;
        for (let i = d.length - 1; i >= 0; i--) { let n = Number(d[i]); if (dbl) { n *= 2; if (n > 9) n -= 9; } sum += n; dbl = !dbl; }
        return sum % 10 === 0 ? "" : "This card number isn't valid. Check the digits.";
      }
    };

    function toast(message, kind = "info") {
      const root = document.getElementById("toast-root");
      if (!root) return;
      const el = document.createElement("div");
      el.className = "toast " + kind;
      el.textContent = message;
      root.appendChild(el);
      requestAnimationFrame(() => el.classList.add("show"));
      setTimeout(() => { el.classList.remove("show"); setTimeout(() => el.remove(), 200); }, 3200);
    }

    function resultHolder(btn) {
      const card = btn && btn.closest(".card");
      if (!card) return null;
      let holder = card.querySelector(":scope > .action-result");
      if (!holder) { holder = document.createElement("div"); holder.className = "action-result"; holder.setAttribute("role", "status"); card.appendChild(holder); }
      return holder;
    }
    /** Shows an outcome box under the card the person was working in. */
    function showNotice(btn, kind, title, detailRows, note) {
      const holder = resultHolder(btn);
      if (!holder) return;
      const rows = (detailRows || []).map(r => '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>').join("");
      holder.innerHTML = '<div class="notice ' + kind + '"><strong>' + esc(title) + '</strong>' + (note ? '<p>' + esc(note) + '</p>' : '') + (rows ? '<dl>' + rows + '</dl>' : '') + '</div>';
    }
    function showRaw(outId, data, meta) {
      const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
      const el = outId ? document.getElementById(outId) : null;
      if (el) el.textContent = text;
      const insp = document.getElementById("inspectorOut");
      if (insp) insp.textContent = typeof data === "string" ? data : JSON.stringify(data, null, 2);
      const metaEl = document.getElementById("inspectorMeta");
      if (metaEl && meta) {
        const cls = meta.status >= 200 && meta.status < 300 ? "ok" : meta.status >= 400 ? "err" : "neutral";
        metaEl.innerHTML = '<span class="badge ' + cls + '">HTTP ' + (meta.status || "-") + '</span><span>' + (meta.elapsedMs ?? 0) + ' ms</span>';
      }
    }
    /**
     * Runs one user action with a busy button, then reports the outcome in plain words.
     * The callback returns { status, body, successText?, note?, details?, display?, silent? }.
     * Background refreshes (btn === null) stay quiet unless they fail.
     */
    async function runAction(btn, outId, loadingText, fn) {
      const started = performance.now();
      const origHtml = btn ? btn.innerHTML : "";
      if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner" aria-hidden="true"></span><span>' + esc(loadingText) + '…</span>'; }
      try {
        const [result] = await Promise.all([fn(), sleep(btn ? MIN_UX_DELAY_MS : 0)]);
        const elapsedMs = Math.round(performance.now() - started);
        if (result && typeof result === "object" && "status" in result) {
          showRaw(outId, result.display ?? result.body ?? result, { status: result.status, elapsedMs });
          const ok = result.status >= 200 && result.status < 300;
          if (ok) {
            if (btn && !result.silent) {
              const title = result.successText || "Done";
              const rows = result.details === false ? [] : (result.details || autoDetails(result.body));
              showNotice(btn, "ok", title, rows, result.note);
              toast(title, "ok");
            }
          } else {
            const msg = friendlyError(result.status, result.body);
            if (btn) showNotice(btn, "err", result.errorTitle || "Couldn't finish that", [], msg);
            toast(msg, "err");
          }
        }
        return result;
      } catch (err) {
        const elapsedMs = Math.round(performance.now() - started);
        showRaw(outId, { error: err?.message || String(err) }, { status: 0, elapsedMs });
        const msg = err instanceof TypeError ? friendlyError(0) : (err?.message || "Something went wrong");
        if (btn) showNotice(btn, "err", "Couldn't finish that", [], msg);
        toast(msg, "err");
      } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = origHtml; }
      }
    }
    async function api(method, path, bodyObj) {
      const headers = bodyObj !== undefined ? { "content-type": "application/json" } : {};
      const r = await fetch(path, { method, headers, body: bodyObj === undefined ? undefined : JSON.stringify(bodyObj) });
      let body = {};
      try { body = await r.json(); } catch {}
      return { status: r.status, body };
    }

    function switchTab(tabId, btn) {
      const needsAdmin = btn && btn.dataset.admin === "1" && currentUser && currentUser.role !== "admin";
      document.querySelectorAll(".view-pane").forEach(p => p.classList.add("hidden"));
      const lock = document.getElementById("adminLock");
      if (lock) lock.classList.toggle("hidden", !needsAdmin);
      const target = document.getElementById("view-" + tabId);
      if (target && !needsAdmin) target.classList.remove("hidden");
      document.querySelectorAll(".side-tab").forEach(b => { b.classList.remove("active"); b.removeAttribute("aria-current"); });
      if (btn) {
        btn.classList.add("active");
        btn.setAttribute("aria-current", "page");
        document.getElementById("viewTitle").textContent = btn.dataset.label || btn.textContent.trim();
        document.getElementById("viewDesc").textContent = btn.dataset.desc || "";
      }
    }
    function applySignedInUser(user) {
      currentUser = user;
      document.getElementById("authGate").classList.add("hidden");
      document.getElementById("appShell").classList.remove("hidden");
      const name = user.displayName || user.username;
      document.getElementById("uDisplay").textContent = name;
      document.getElementById("uName").textContent = (user.role === "admin" ? "Admin" : "Team member") + " · " + user.username;
      document.getElementById("uAvatar").textContent = name.split(/\s+/).filter(w => /[a-z]/i.test(w)).map(w => w[0]).join("").slice(0, 2).toUpperCase();
      document.querySelectorAll(".side-tab[data-admin='1'] .lock").forEach(el => el.classList.toggle("hidden", user.role === "admin"));
      const first = document.querySelector(".side-tab");
      if (first) switchTab(first.dataset.tab, first);
      if (typeof window.onAppAuthenticated === "function") window.onAppAuthenticated(user);
    }
    function useDemoAccount(btn) {
      document.getElementById("loginUser").value = btn.dataset.user;
      if (btn.dataset.pass) {
        document.getElementById("loginPass").value = btn.dataset.pass;
        document.getElementById("loginForm").requestSubmit();
      } else {
        document.getElementById("loginPass").focus();
      }
    }
    async function handleUiLogin(e) {
      e.preventDefault();
      if (!validateFields([
        { id: "loginUser", check: v => /^[a-z0-9._-]{3,64}$/i.test(v) ? "" : "Enter your username, like switch.ops" },
        { id: "loginPass", check: v => v.length >= 8 ? "" : "Passwords have at least 8 characters" }
      ])) return;
      const btn = document.getElementById("loginBtn");
      const errEl = document.getElementById("loginErr");
      errEl.classList.add("hidden");
      const orig = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner" aria-hidden="true"></span><span>Signing in…</span>';
      try {
        const [r] = await Promise.all([
          api("POST", "/api/auth/login", { username: document.getElementById("loginUser").value.trim(), password: document.getElementById("loginPass").value }),
          sleep(MIN_UX_DELAY_MS)
        ]);
        if (r.status !== 200) {
          errEl.textContent = r.status === 401 ? "That username and password don't match. Try again, or pick a demo account." : friendlyError(r.status, r.body);
          errEl.classList.remove("hidden");
          return;
        }
        toast("Signed in as " + r.body.user.displayName, "ok");
        applySignedInUser(r.body.user);
      } catch {
        errEl.textContent = friendlyError(0);
        errEl.classList.remove("hidden");
      } finally {
        btn.disabled = false;
        btn.innerHTML = orig;
      }
    }
    async function handleUiLogout(btn) {
      await runAction(btn, null, "Signing out", async () => ({ ...(await api("POST", "/api/auth/logout", {})), silent: true }));
      currentUser = null;
      document.getElementById("appShell").classList.add("hidden");
      document.getElementById("authGate").classList.remove("hidden");
      document.getElementById("loginPass").value = "";
      toast("Signed out", "info");
    }
    (async function bootAuth() {
      try {
        const r = await api("GET", "/api/auth/me");
        if (r.status === 200 && r.body.authenticated && r.body.user) applySignedInUser(r.body.user);
      } catch {}
    })();
`;
