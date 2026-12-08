// Optional pictures: when a file is missing, remove the whole figure.
document.addEventListener(
  "error",
  (event) => {
    const target = event.target;
    if (target instanceof HTMLImageElement && target.dataset.optional === "true") {
      const figure = target.closest("figure");
      if (figure) {
        figure.remove();
      }
    }
  },
  true
);

// Gallery lightbox: click a picture to enlarge it; Esc, the close button or
// a click on the dark overlay closes it; arrows or buttons move between shots.
(function () {
  function initLightbox() {
    const galleries = Array.from(document.querySelectorAll(".gallery"));
    if (galleries.length === 0) {
      return;
    }

    let overlay = null;
    let overlayImage = null;
    let overlayCaption = null;
    let overlayCount = null;
    let closeButton = null;
    let prevButton = null;
    let nextButton = null;
    let controlsWrap = null;
    let current = -1;
    let lastFocus = null;

    function slides() {
      return Array.from(document.querySelectorAll(".gallery .shot img"));
    }

    function buildOverlay() {
      overlay = document.createElement("div");
      overlay.className = "lightbox";
      overlay.hidden = true;
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", "Imagem ampliada");

      overlayCount = document.createElement("p");
      overlayCount.className = "lightbox-count";

      closeButton = document.createElement("button");
      closeButton.type = "button";
      closeButton.className = "lightbox-close";
      closeButton.setAttribute("aria-label", "Fechar imagem ampliada");
      closeButton.textContent = "×";

      const stage = document.createElement("div");
      stage.className = "lightbox-stage";

      overlayImage = document.createElement("img");
      overlayImage.alt = "";
      stage.append(overlayImage);

      overlayCaption = document.createElement("p");
      overlayCaption.className = "lightbox-caption";

      controlsWrap = document.createElement("div");
      controlsWrap.className = "lightbox-controls";

      prevButton = document.createElement("button");
      prevButton.type = "button";
      prevButton.className = "lightbox-nav";
      prevButton.setAttribute("aria-label", "Foto anterior");
      prevButton.textContent = "‹";

      nextButton = document.createElement("button");
      nextButton.type = "button";
      nextButton.className = "lightbox-nav";
      nextButton.setAttribute("aria-label", "Próxima foto");
      nextButton.textContent = "›";

      controlsWrap.append(prevButton, nextButton);
      overlay.append(overlayCount, closeButton, stage, overlayCaption, controlsWrap);
      document.body.append(overlay);

      overlay.addEventListener("click", (event) => {
        if (event.target === overlay) {
          close();
        }
      });
      closeButton.addEventListener("click", close);
      prevButton.addEventListener("click", (event) => {
        event.stopPropagation();
        step(-1);
      });
      nextButton.addEventListener("click", (event) => {
        event.stopPropagation();
        step(1);
      });
    }

    function show(index) {
      const list = slides();
      if (list.length === 0) {
        return;
      }
      current = (index + list.length) % list.length;
      const source = list[current];
      overlayImage.src = source.currentSrc || source.src;
      overlayImage.alt = source.alt;
      const figure = source.closest("figure");
      const caption = figure ? figure.querySelector("figcaption") : null;
      const text = caption ? caption.textContent.trim() : source.alt;
      overlayCaption.textContent = text;
      overlayCaption.hidden = text.length === 0;
      overlayCount.textContent = (current + 1) + " / " + list.length;
      controlsWrap.hidden = list.length <= 1;
    }

    function open(index) {
      if (!overlay) {
        buildOverlay();
      }
      lastFocus = document.activeElement;
      show(index);
      overlay.hidden = false;
      document.body.style.overflow = "hidden";
      closeButton.focus();
    }

    function close() {
      if (!overlay || overlay.hidden) {
        return;
      }
      overlay.hidden = true;
      overlayImage.removeAttribute("src");
      document.body.style.overflow = "";
      if (lastFocus instanceof HTMLElement) {
        lastFocus.focus();
      }
    }

    function step(delta) {
      if (!overlay || overlay.hidden) {
        return;
      }
      show(current + delta);
    }

    for (const gallery of galleries) {
      gallery.addEventListener("click", (event) => {
        const button = event.target.closest(".shot-open");
        if (!button) {
          return;
        }
        const image = button.querySelector("img");
        const index = slides().indexOf(image);
        if (index !== -1) {
          open(index);
        }
      });
    }

    document.addEventListener("keydown", (event) => {
      if (!overlay || overlay.hidden) {
        return;
      }
      if (event.key === "Escape") {
        close();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        step(1);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        step(-1);
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initLightbox);
  } else {
    initLightbox();
  }
})();
