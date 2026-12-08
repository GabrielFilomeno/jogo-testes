// Mobile navigation toggle and compatibility redirects for older anchor links.
(function () {
  var page = (window.location.pathname.split("/").pop() || "index.html").toLowerCase();

  var legacyRedirects = {
    "encosta-mina.html": {
      "#combate": "combate.html",
      "#combat-heading": "combate.html",
      "#atualizacao-2026-12-08": "novidades.html#atualizacao-2026-12-08",
      "#update-2026-12-08": "novidades.html#atualizacao-2026-12-08",
      "#download": "baixar.html",
      "#controls": "controles.html",
      "#pictures": "galeria.html#anteriores",
      "#gallery": "galeria.html#anteriores"
    },
    "ruinas-do-canion.html": {
      "#controls": "controles.html"
    }
  };

  function checkLegacyRedirect() {
    var hash = window.location.hash.toLowerCase();
    if (hash && legacyRedirects[page] && legacyRedirects[page][hash]) {
      window.location.replace(legacyRedirects[page][hash]);
      return true;
    }
    return false;
  }

  if (checkLegacyRedirect()) {
    return;
  }

  window.addEventListener("hashchange", checkLegacyRedirect);

  function initNav() {
    var header = document.querySelector(".site-header");
    var toggle = document.querySelector(".menu-toggle");
    var nav = document.getElementById("site-nav");
    if (!header || !toggle || !nav) {
      return;
    }

    header.classList.add("has-js");
    var label = toggle.querySelector(".menu-toggle-label");

    function setOpen(open) {
      header.classList.toggle("is-open", open);
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      toggle.setAttribute("aria-label", open ? "Fechar menu" : "Abrir menu");
      if (label) {
        label.textContent = open ? "Fechar" : "Menu";
      }
    }

    toggle.addEventListener("click", function () {
      setOpen(!header.classList.contains("is-open"));
    });

    nav.addEventListener("click", function (event) {
      if (event.target.closest("a")) {
        setOpen(false);
      }
    });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && header.classList.contains("is-open")) {
        setOpen(false);
        toggle.focus();
      }
    });

    document.addEventListener("click", function (event) {
      if (header.classList.contains("is-open") && !header.contains(event.target)) {
        setOpen(false);
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initNav);
  } else {
    initNav();
  }
})();
