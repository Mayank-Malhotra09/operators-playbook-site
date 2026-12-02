// Free resource pages: email-first gate, copy buttons and the email box.
// Resource pages start with <html class="gated"> (inline head script) unless this browser has already
// signed up. The email box then moves to the top; a successful sign-up opens the page and is remembered,
// so the other resources open straight away. This is a friendly gate, not security.
// The email goes to /api/lead with source "free-<slug>" (kept apart from the Chapter 1 leads).
// If our sign-up service is down, the page opens anyway: people were promised the resource.
(function () {
  var root = document.documentElement;
  var form = document.getElementById("sub-form");
  var msg = document.getElementById("sub-msg");
  var box = form && form.closest(".sub");
  var slug = (form && form.getAttribute("data-slug")) || "page";
  var isResource = slug !== "index";
  var gated = root.classList.contains("gated");

  document.querySelectorAll("[data-copy]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var el = document.getElementById(btn.getAttribute("data-copy"));
      var text = el ? el.innerText.trim() : "";
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () {
          btn.textContent = "Copied";
          setTimeout(function () { btn.textContent = "Copy"; }, 1800);
        }, function () {});
      }
    });
  });

  if (!form) { root.classList.remove("gated"); return; }

  if (isResource && !gated) { box.remove(); return; } // already signed up on this browser

  if (gated) {
    var lede = document.querySelector(".wrap > .lede");
    box.classList.add("gate");
    box.querySelector("h3").textContent = "Enter your email to open it";
    box.querySelector("p").innerHTML =
      'It opens right here, straight away. We\'ll also email you new free resources. Unsubscribe anytime. <a href="/privacy">Privacy</a>';
    form.querySelector("button").textContent = "Open it";
    lede.parentNode.insertBefore(box, lede.nextSibling);
  }

  function open(remember) {
    if (remember) { try { localStorage.setItem("opf_email", "1"); } catch (e) {} }
    root.classList.remove("gated");
    box.remove();
    window.scrollTo(0, 0);
  }

  form.addEventListener("submit", async function (e) {
    e.preventDefault();
    var btn = form.querySelector("button");
    btn.disabled = true;
    msg.style.color = "";
    msg.textContent = gated ? "Opening…" : "Sending…";
    var r = null, d = {};
    try {
      r = await fetch("/api/lead", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: (form.email.value || "").trim().toLowerCase(), source: "free-" + slug }),
      });
      d = await r.json().catch(function () { return {}; });
    } catch (err) {}
    if (r && r.ok) {
      if (gated) return open(true);
      form.innerHTML = "";
      msg.textContent = "Done. The next free resource will land in your inbox.";
      return;
    }
    if (gated && (!r || r.status >= 500)) return open(false); // our side failed: let them in, ask next time
    btn.disabled = false;
    msg.style.color = "var(--bad)";
    msg.textContent = d.error || "Something went wrong. Try again.";
  });
})();
