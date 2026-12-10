// Controla a área protegida de download em baixar.html.
// Os dados reais ficam criptografados em js/protected-config.js e só abrem com a senha.
// Depois da senha, pede o nome do testador (lembrado no navegador) e registra o download
// no Google Apps Script sem nunca bloquear o download se o registro falhar.
(function () {
  var NAME_STORAGE_KEY = "jogo_testes_tester_name_v1";
  var PENDING_LOG_KEY = "jogo_testes_pending_download_log_v1";

  var gateEl = document.getElementById("password-gate");
  var contentEl = document.getElementById("download-unlocked");
  var formEl = document.getElementById("gate-form");
  var inputEl = document.getElementById("gate-password");
  var submitEl = document.getElementById("gate-submit");
  var errorEl = document.getElementById("gate-error");

  var nameGateEl = document.getElementById("download-name-gate");
  var nameFormEl = document.getElementById("download-name-form");
  var nameInputEl = document.getElementById("download-tester-name");
  var nameErrorEl = document.getElementById("download-name-error");
  var downloadReadyEl = document.getElementById("download-ready");
  var testerLabelEl = document.getElementById("download-tester-label");
  var changeNameBtn = document.getElementById("download-change-name");
  var slot = document.getElementById("download-slot");

  if (!gateEl || !contentEl || !slot || !window.SiteGate) {
    return;
  }

  var unlockedConfig = null;

  function getSavedName() {
    try {
      return (window.localStorage.getItem(NAME_STORAGE_KEY) || "").trim();
    } catch (e) {
      return "";
    }
  }

  function saveName(name) {
    try {
      window.localStorage.setItem(NAME_STORAGE_KEY, name);
    } catch (e) {
      // Ignora em modo privado restrito.
    }
  }

  function readPendingLog() {
    try {
      var raw = window.localStorage.getItem(PENDING_LOG_KEY);
      if (!raw) {
        return null;
      }
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed.name === "string" && parsed.retriesLeft > 0) {
        return parsed;
      }
      return null;
    } catch (e) {
      return null;
    }
  }

  function savePendingLog(entry) {
    try {
      window.localStorage.setItem(PENDING_LOG_KEY, JSON.stringify(entry));
    } catch (e) {
      // Ignora em modo privado restrito.
    }
  }

  function clearPendingLog() {
    try {
      window.localStorage.removeItem(PENDING_LOG_KEY);
    } catch (e) {
      // Ignora em modo privado restrito.
    }
  }

  function resolveUploadConfig() {
    var upload = unlockedConfig && unlockedConfig.upload ? unlockedConfig.upload : {};
    var endpoint = upload.endpoint || "";
    var uploadKey = upload.uploadKey || "";

    // Apenas em testes locais (localhost / 127.0.0.1), permite apontar para um mock local.
    var host = window.location.hostname;
    if (host === "127.0.0.1" || host === "localhost") {
      var params = new URLSearchParams(window.location.search);
      var mockEp = params.get("mockEndpoint");
      if (mockEp && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(mockEp)) {
        endpoint = mockEp;
        var mockKey = params.get("mockKey");
        if (mockKey) {
          uploadKey = mockKey;
        }
      }
    }

    return { endpoint: endpoint, uploadKey: uploadKey };
  }

  async function sendDownloadLog(name, version, allowSaveForRetry) {
    var cfg = resolveUploadConfig();
    if (
      !cfg.endpoint ||
      window.SiteGate.isPlaceholder(cfg.endpoint) ||
      !cfg.uploadKey ||
      window.SiteGate.isPlaceholder(cfg.uploadKey)
    ) {
      if (allowSaveForRetry) {
        savePendingLog({ name: name, version: version, retriesLeft: 1 });
      }
      return false;
    }

    try {
      var resp = await window.fetch(cfg.endpoint, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        redirect: "follow",
        keepalive: true,
        body: JSON.stringify({
          action: "download",
          uploadKey: cfg.uploadKey,
          name: name,
          version: version || ""
        })
      });
      var text = await resp.text();
      var data = JSON.parse(text);
      if (resp.ok && data && data.ok === true) {
        clearPendingLog();
        return true;
      }
    } catch (e) {
      // Melhor esforço: nunca trava o download.
    }

    if (allowSaveForRetry) {
      savePendingLog({ name: name, version: version, retriesLeft: 1 });
    }
    return false;
  }

  function retryPendingLogOnce() {
    var pending = readPendingLog();
    if (!pending) {
      return;
    }
    // Limpa antes de enviar para garantir que tente novamente apenas UMA vez.
    clearPendingLog();
    sendDownloadLog(pending.name, pending.version, false);
  }

  function showNameError(msg) {
    if (!nameErrorEl) {
      return;
    }
    nameErrorEl.textContent = msg;
    nameErrorEl.hidden = !msg;
  }

  function renderDownloadSlot(config, testerName) {
    var dl = config && config.download ? config.download : null;
    var pendingNotes = document.querySelectorAll("[data-download-pending]");

    if (!dl || !dl.available) {
      var soonBtn = document.createElement("button");
      soonBtn.className = "button";
      soonBtn.type = "button";
      soonBtn.disabled = true;
      soonBtn.textContent = "Em breve";
      slot.replaceChildren(soonBtn);
      for (var i = 0; i < pendingNotes.length; i++) {
        pendingNotes[i].hidden = false;
      }
      return;
    }

    var details = [];
    if (dl.version) {
      details.push("Versão " + dl.version);
    }
    if (typeof dl.sizeMB === "number" && dl.sizeMB > 0) {
      details.push(dl.sizeMB + " MB");
    }
    var kindLabel = dl.kind === "installer" ? "Instalador" : "Arquivo zip";

    var meta = document.createElement("p");
    meta.className = "download-meta";
    meta.textContent = [kindLabel].concat(details).join(" · ");

    if (window.SiteGate.isPlaceholder(dl.url)) {
      var waitingBtn = document.createElement("button");
      waitingBtn.className = "button";
      waitingBtn.type = "button";
      waitingBtn.disabled = true;
      waitingBtn.textContent = "Baixar para Windows (link em preparação)";

      var note = document.createElement("p");
      note.className = "download-note";
      note.textContent = "Acesso liberado! O arquivo está sendo colocado no Google Drive e o botão vai ficar ativo assim que o link for atualizado.";

      slot.replaceChildren(waitingBtn, meta, note);
    } else {
      var link = document.createElement("a");
      link.className = "button";
      link.id = "download-btn";
      link.href = dl.url;
      link.rel = "noopener noreferrer";
      link.textContent = "Baixar para Windows";

      link.addEventListener("click", function () {
        // Registra o download em segundo plano sem bloquear o navegador.
        sendDownloadLog(testerName, dl.version || "", true);
      });

      slot.replaceChildren(link, meta);
    }

    for (var j = 0; j < pendingNotes.length; j++) {
      pendingNotes[j].hidden = true;
    }
  }

  function updateNameStep(forceAskName) {
    var savedName = getSavedName();
    if (!savedName || forceAskName) {
      nameGateEl.hidden = false;
      downloadReadyEl.hidden = true;
      showNameError("");
      if (nameInputEl) {
        nameInputEl.value = savedName;
      }
    } else {
      nameGateEl.hidden = true;
      downloadReadyEl.hidden = false;
      if (testerLabelEl) {
        testerLabelEl.textContent = savedName;
      }
      renderDownloadSlot(unlockedConfig, savedName);
    }
  }

  if (nameFormEl && nameInputEl) {
    nameFormEl.addEventListener("submit", function (event) {
      event.preventDefault();
      var name = nameInputEl.value.trim();
      if (!name) {
        showNameError("Digite seu nome ou apelido para continuar.");
        nameInputEl.focus();
        return;
      }
      saveName(name);
      showNameError("");
      updateNameStep(false);
    });
  }

  if (changeNameBtn) {
    changeNameBtn.addEventListener("click", function () {
      updateNameStep(true);
      if (nameInputEl) {
        nameInputEl.focus();
        nameInputEl.select();
      }
    });
  }

  window.SiteGate.mountGate({
    gateEl: gateEl,
    contentEl: contentEl,
    formEl: formEl,
    inputEl: inputEl,
    submitEl: submitEl,
    errorEl: errorEl,
    logoutEls: document.querySelectorAll("[data-gate-logout]"),
    onUnlock: function (config) {
      unlockedConfig = config;
      retryPendingLogOnce();
      updateNameStep(false);
    },
    onLock: function () {
      unlockedConfig = null;
    }
  });
})();
