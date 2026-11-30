// Free resource pages: copy buttons + the optional "send me the next one" email box.
// The email goes to /api/lead with source "free-<slug>" (the worker files it separately from
// the Chapter 1 leads). No sensitive values here.
(function () {
  document.querySelectorAll("[data-copy]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var el = document.getElementById(btn.getAttribute("data-copy"));
      var text = el ? el.innerText.replace(/\s*Copy\s*$/, "").trim() : "";
      var done = function () {
        btn.textContent = "Copied";
        setTimeout(function () { btn.textContent = "Copy"; }, 1800);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () {});
      }
    });
  });

  var form = document.getElementById("sub-form");
  if (!form) return;
  var msg = document.getElementById("sub-msg");
  form.addEventListener("submit", async function (e) {
    e.preventDefault();
    var email = (form.email.value || "").trim().toLowerCase();
    var name = (form.name ? form.name.value : "").trim();
    var btn = form.querySelector("button");
    btn.disabled = true;
    msg.style.color = "";
    msg.textContent = "Sending…";
    try {
      var r = await fetch("/api/lead", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email, name: name, source: "free-" + (form.getAttribute("data-slug") || "page") }),
      });
      var d = await r.json().catch(function () { return {}; });
      if (!r.ok) throw new Error(d.error || "Something went wrong. Try again.");
      form.innerHTML = "";
      msg.textContent = "Done. The next free resource will land in your inbox.";
    } catch (err) {
      btn.disabled = false;
      msg.style.color = "var(--bad)";
      msg.textContent = err.message;
    }
  });
})();
