// Behaviour shared by the Login and Signup pages.
(() => {
  const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

  // ---------- helpers ----------
  function setFieldError(input, message) {
    const field = input.closest(".field");
    const slot = field.querySelector(".field-error");
    field.classList.toggle("has-error", Boolean(message));
    input.setAttribute("aria-invalid", message ? "true" : "false");
    if (slot) slot.textContent = message || "";
  }

  function clearErrors(form) {
    form.querySelectorAll("input").forEach(i => setFieldError(i, ""));
  }

  function showBanner(text) {
    const box = document.getElementById("message");
    if (!box) return;
    box.textContent = text || "";
    box.hidden = !text;
  }

  function setLoading(button, loading, idleText, busyText) {
    button.disabled = loading;
    button.replaceChildren();
    if (loading) {
      const s = document.createElement("span");
      s.className = "spinner";
      s.setAttribute("aria-hidden", "true");
      button.append(s, busyText);
    } else {
      button.append(idleText);
    }
  }

  // ---------- show / hide password ----------
  document.querySelectorAll("[data-toggle-password]").forEach(btn => {
    btn.addEventListener("click", () => {
      const input = document.getElementById(btn.dataset.togglePassword);
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      btn.textContent = show ? "Hide" : "Show";
      btn.setAttribute("aria-pressed", String(show));
      btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
    });
  });

  // ---------- Caps Lock warning ----------
  document.querySelectorAll("input[type=password], input[data-password]").forEach(input => {
    const hint = input.closest(".field").querySelector(".caps-hint");
    if (!hint) return;
    const check = e => {
      if (typeof e.getModifierState === "function") hint.hidden = !e.getModifierState("CapsLock");
    };
    input.addEventListener("keydown", check);
    input.addEventListener("keyup", check);
    input.addEventListener("blur", () => { hint.hidden = true; });
  });

  // ================= LOGIN =================
  const loginForm = document.getElementById("loginForm");
  if (loginForm) {
    const email = document.getElementById("email");
    const password = document.getElementById("password");
    const btn = document.getElementById("loginBtn");

    loginForm.addEventListener("submit", async event => {
      event.preventDefault();
      showBanner("");
      clearErrors(loginForm);

      const emailValue = email.value.trim();
      let firstBad = null;
      if (!EMAIL_RE.test(emailValue)) {
        setFieldError(email, "Enter a valid email address.");
        firstBad = email;
      }
      if (!password.value) {
        setFieldError(password, "Enter your password.");
        firstBad = firstBad || password;
      }
      if (firstBad) { firstBad.focus(); return; }

      setLoading(btn, true, "Log in", "Logging in…");
      try {
        const res = await fetch("/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          // password is NOT trimmed: it must match what signup stored
          body: JSON.stringify({ email: emailValue, password: password.value })
        });
        let data = {};
        try { data = await res.json(); } catch (_) { /* non-JSON error page */ }

        if (res.ok && data.success) {
          window.location.href = "/";
          return;                              // keep the spinner while redirecting
        }
        showBanner(data.message || (res.status === 429
          ? "Too many attempts. Please try again in 15 minutes."
          : "Login failed. Please try again."));
        password.value = "";
        password.focus();
      } catch (err) {
        console.error(err);
        showBanner("Can't reach the server. Check your connection and try again.");
      }
      setLoading(btn, false, "Log in");
    });
  }

  // ================= SIGNUP =================
  const signupForm = document.getElementById("signupForm");
  if (signupForm) {
    const username = document.getElementById("username");
    const email = document.getElementById("email");
    const password = document.getElementById("password");
    const confirm = document.getElementById("confirm");
    const btn = document.getElementById("signupBtn");
    const meter = document.getElementById("meter");
    const meterLabel = document.getElementById("meterLabel");
    const rules = {
      length: document.querySelector('[data-rule="length"]'),
      case:   document.querySelector('[data-rule="case"]'),
      number: document.querySelector('[data-rule="number"]'),
      symbol: document.querySelector('[data-rule="symbol"]')
    };
    const LABELS = ["", "Weak", "Fair", "Good", "Strong"];

    function evaluate(pw) {
      const checks = {
        length: pw.length >= 8,
        case:   /[a-z]/.test(pw) && /[A-Z]/.test(pw),
        number: /\d/.test(pw),
        symbol: /[^A-Za-z0-9]/.test(pw)
      };
      for (const [k, ok] of Object.entries(checks)) rules[k].classList.toggle("met", ok);
      let level = 0;
      if (pw) {
        level = Object.values(checks).filter(Boolean).length;
        if (!checks.length) level = 1;                       // too short is always "Weak"
        if (level === 4 && pw.length < 10) level = 3;        // "Strong" needs some length
      }
      meter.dataset.level = String(level);
      meterLabel.textContent = pw ? `Password strength: ${LABELS[level]}` : "";
      return checks.length;
    }

    function checkConfirm() {
      if (confirm.value && confirm.value !== password.value) {
        setFieldError(confirm, "Passwords do not match.");
        return false;
      }
      setFieldError(confirm, "");
      return true;
    }

    password.addEventListener("input", () => {
      evaluate(password.value);
      setFieldError(password, "");
      if (confirm.value) checkConfirm();
    });
    confirm.addEventListener("input", checkConfirm);
    email.addEventListener("blur", () => {
      if (email.value.trim() && !EMAIL_RE.test(email.value.trim())) {
        setFieldError(email, "Enter a valid email address.");
      }
    });
    [username, email].forEach(i => i.addEventListener("input", () => setFieldError(i, "")));
    evaluate(password.value);

    signupForm.addEventListener("submit", event => {
      clearErrors(signupForm);
      showBanner("");
      let firstBad = null;
      const bad = (input, msg) => { setFieldError(input, msg); firstBad = firstBad || input; };

      const name = username.value.trim();
      if (!name) bad(username, "Choose a username.");
      else if (name.length > 40) bad(username, "Username must be 40 characters or fewer.");
      if (!EMAIL_RE.test(email.value.trim())) bad(email, "Enter a valid email address.");
      if (password.value.length < 8) bad(password, "Password must be at least 8 characters.");
      if (!confirm.value) bad(confirm, "Re-enter your password.");
      else if (confirm.value !== password.value) bad(confirm, "Passwords do not match.");

      if (firstBad) {
        event.preventDefault();
        firstBad.focus();
        return;
      }
      setLoading(btn, true, "Create account", "Creating account…");   // form then submits normally
    });
  }
})();