// Desbloqueio por senha para áreas restritas (download e envio de reports).
// Usa WebCrypto (PBKDF2-SHA-256, 200.000 iterações + AES-GCM) sobre window.SiteProtectedConfig.
(function () {
  var STORAGE_KEY = "jogo_testes_gate_v1";

  function base64ToBytes(b64) {
    var bin = window.atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }

  function hasWebCrypto() {
    return Boolean(window.crypto && window.crypto.subtle && typeof window.TextEncoder === "function");
  }

  function getSavedPassword() {
    try {
      return window.localStorage.getItem(STORAGE_KEY) || "";
    } catch (e) {
      return "";
    }
  }

  function savePassword(password) {
    try {
      window.localStorage.setItem(STORAGE_KEY, password);
    } catch (e) {
      // Ignora erro de armazenamento em modo privado restrito.
    }
  }

  function clearSavedPassword() {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch (e) {
      // Ignora erro de armazenamento.
    }
  }

  async function decryptConfig(password) {
    if (!hasWebCrypto()) {
      throw new Error("INSECURE_CONTEXT");
    }
    var blob = window.SiteProtectedConfig;
    if (!blob || !blob.salt || !blob.iv || !blob.ciphertext) {
      throw new Error("MISSING_CONFIG");
    }

    var encoder = new TextEncoder();
    var passwordBytes = encoder.encode(password);
    var salt = base64ToBytes(blob.salt);
    var iv = base64ToBytes(blob.iv);
    var ciphertext = base64ToBytes(blob.ciphertext);
    var iterations = Number(blob.iterations) || 200000;

    var baseKey = await window.crypto.subtle.importKey(
      "raw",
      passwordBytes,
      { name: "PBKDF2" },
      false,
      ["deriveKey"]
    );

    var aesKey = await window.crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt: salt,
        iterations: iterations,
        hash: "SHA-256"
      },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"]
    );

    var plainBuffer = await window.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv },
      aesKey,
      ciphertext
    );

    var jsonText = new TextDecoder("utf-8").decode(plainBuffer);
    return JSON.parse(jsonText);
  }

  function isPlaceholder(value) {
    if (!value || typeof value !== "string") {
      return true;
    }
    return value.indexOf("SUBSTITUIR_") !== -1 || value.indexOf("PLACEHOLDER") !== -1;
  }

  function mountGate(options) {
    var gateEl = options.gateEl;
    var contentEl = options.contentEl;
    var formEl = options.formEl;
    var inputEl = options.inputEl;
    var submitEl = options.submitEl;
    var errorEl = options.errorEl;
    var logoutEls = options.logoutEls || [];
    var onUnlock = options.onUnlock;
    var onLock = options.onLock;

    if (!gateEl || !contentEl || !formEl || !inputEl) {
      return;
    }

    function showError(msg) {
      if (!errorEl) {
        return;
      }
      errorEl.textContent = msg;
      errorEl.hidden = !msg;
    }

    function setLocked() {
      gateEl.hidden = false;
      contentEl.hidden = true;
      showError("");
      inputEl.value = "";
      if (typeof onLock === "function") {
        onLock();
      }
    }

    function setUnlocked(config) {
      gateEl.hidden = true;
      contentEl.hidden = false;
      showError("");
      if (typeof onUnlock === "function") {
        onUnlock(config);
      }
    }

    if (!hasWebCrypto()) {
      setLocked();
      showError("Abra o site pelo endereço https:// ou por um servidor local para liberar o acesso com senha.");
      if (submitEl) {
        submitEl.disabled = true;
      }
      inputEl.disabled = true;
      return;
    }

    for (var i = 0; i < logoutEls.length; i++) {
      logoutEls[i].addEventListener("click", function () {
        clearSavedPassword();
        setLocked();
        inputEl.focus();
      });
    }

    formEl.addEventListener("submit", async function (event) {
      event.preventDefault();
      var password = inputEl.value.trim();
      if (!password) {
        showError("Digite a senha.");
        inputEl.focus();
        return;
      }

      var originalLabel = submitEl ? submitEl.textContent : "";
      if (submitEl) {
        submitEl.disabled = true;
        submitEl.textContent = "Verificando...";
      }
      showError("");

      try {
        var config = await decryptConfig(password);
        savePassword(password);
        setUnlocked(config);
      } catch (err) {
        if (err && err.message === "MISSING_CONFIG") {
          showError("A configuração protegida do site não foi encontrada.");
        } else {
          showError("Senha errada.");
        }
        inputEl.select();
        inputEl.focus();
      } finally {
        if (submitEl) {
          submitEl.disabled = false;
          submitEl.textContent = originalLabel;
        }
      }
    });

    // Tenta abrir automaticamente se a senha já estiver salva neste navegador.
    var saved = getSavedPassword();
    if (saved) {
      decryptConfig(saved).then(
        function (config) {
          setUnlocked(config);
        },
        function () {
          clearSavedPassword();
          setLocked();
        }
      );
    } else {
      setLocked();
    }
  }

  window.SiteGate = {
    decryptConfig: decryptConfig,
    getSavedPassword: getSavedPassword,
    savePassword: savePassword,
    clearSavedPassword: clearSavedPassword,
    isPlaceholder: isPlaceholder,
    mountGate: mountGate
  };
})();
