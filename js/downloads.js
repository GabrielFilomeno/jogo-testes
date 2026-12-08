// Turn the download on here:
// 1. Set available to true.
// 2. Fill url with the public address of the Windows file.
// 3. Fill version (for example "1.0") and sizeMB (for example 850).
// kind can be "installer" or "zip"; it only changes the small label.
window.SiteDownloads = {
  encostaMina: {
    available: false,
    url: "",
    version: "",
    sizeMB: null,
    kind: "installer"
  }
};

(function () {
  const slot = document.getElementById("download-slot");
  if (!slot) {
    return;
  }

  const config = window.SiteDownloads.encostaMina;

  if (!config.available) {
    slot.innerHTML = '<button class="button" type="button" disabled>Em breve</button>';
    return;
  }

  const details = [];
  if (config.version) {
    details.push("Versão " + config.version);
  }
  if (typeof config.sizeMB === "number") {
    details.push(config.sizeMB + " MB");
  }

  const kindLabel = config.kind === "zip" ? "Arquivo zip" : "Instalador";
  const link = document.createElement("a");
  link.className = "button";
  link.href = config.url;
  link.textContent = "Baixar para Windows";

  const meta = document.createElement("p");
  meta.className = "download-meta";
  meta.textContent = [kindLabel].concat(details).join(" · ");

  slot.replaceChildren(link, meta);

  const pendingNotes = document.querySelectorAll("[data-download-pending]");
  for (const note of pendingNotes) {
    note.hidden = true;
  }
})();