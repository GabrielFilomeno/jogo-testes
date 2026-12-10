// Página "Enviar report" — leitura de pastas/ZIPs, conferência do selo (SHA-256)
// e envio em partes para o Google Apps Script.
(function () {
  var MAX_REPORT_BYTES = 200 * 1024 * 1024; // 200 MB
  var CHUNK_BYTES = 2 * 1024 * 1024; // 2 MB por parte
  var ALLOWED_EXTS = [".json", ".jpg", ".png", ".mp4", ".txt"];

  // Detecta celular pelo navegador (além da regra de largura no CSS).
  if (/Android|iPhone|iPod|IEMobile|Opera Mini/i.test(navigator.userAgent || "")) {
    document.documentElement.classList.add("is-phone-device");
  }

  var gateEl = document.getElementById("password-gate");
  var contentEl = document.getElementById("report-unlocked");
  var formEl = document.getElementById("gate-form");
  var inputEl = document.getElementById("gate-password");
  var submitEl = document.getElementById("gate-submit");
  var errorEl = document.getElementById("gate-error");

  var dropZone = document.getElementById("drop-zone");
  var folderInput = document.getElementById("folder-input");
  var zipInput = document.getElementById("zip-input");
  var pickFolderBtn = document.getElementById("pick-folder-btn");
  var pickZipBtn = document.getElementById("pick-zip-btn");
  var listEl = document.getElementById("report-list");
  var sendPanelEl = document.getElementById("report-send-panel");
  var testerNameInput = document.getElementById("tester-name");
  var sendAllBtn = document.getElementById("send-all-btn");
  var sendSummaryEl = document.getElementById("send-summary");
  var dropFeedbackEl = document.getElementById("drop-feedback");

  if (!gateEl || !contentEl || !window.SiteGate) {
    return;
  }

  var uploadConfig = null;
  var reports = [];
  var nextItemId = 1;
  var isSendingBatch = false;

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) {
      return "0 B";
    }
    if (bytes < 1024) {
      return bytes + " B";
    }
    if (bytes < 1024 * 1024) {
      return (bytes / 1024).toFixed(1).replace(".", ",") + " KB";
    }
    return (bytes / (1024 * 1024)).toFixed(1).replace(".", ",") + " MB";
  }

  function getExt(name) {
    var idx = name.lastIndexOf(".");
    return idx === -1 ? "" : name.slice(idx).toLowerCase();
  }

  function isSafeRelativePath(p) {
    if (!p || typeof p !== "string") {
      return false;
    }
    if (p.startsWith("/") || p.startsWith("\\") || p.indexOf("\0") !== -1) {
      return false;
    }
    var parts = p.split(/[\\/]+/);
    for (var i = 0; i < parts.length; i++) {
      if (parts[i] === ".." || parts[i] === ".") {
        return false;
      }
    }
    return true;
  }

  function normalizePath(p) {
    return String(p || "").replace(/\\/g, "/").replace(/^\/+/, "");
  }

  function stripCommonRoot(entries) {
    if (!entries.length) {
      return { rootName: "", entries: entries };
    }
    var firstSlash = entries[0].relPath.indexOf("/");
    if (firstSlash <= 0) {
      return { rootName: "", entries: entries };
    }
    var candidate = entries[0].relPath.slice(0, firstSlash);
    var prefix = candidate + "/";
    for (var i = 0; i < entries.length; i++) {
      if (!entries[i].relPath.startsWith(prefix)) {
        return { rootName: "", entries: entries };
      }
    }
    return {
      rootName: candidate,
      entries: entries.map(function (e) {
        return {
          relPath: e.relPath.slice(prefix.length),
          size: e.size,
          getBuffer: e.getBuffer,
          getBlob: e.getBlob
        };
      }).filter(function (e) {
        return e.relPath.length > 0;
      })
    };
  }

  async function sha256Hex(arrayBuffer) {
    var digest = await window.crypto.subtle.digest("SHA-256", arrayBuffer);
    var bytes = new Uint8Array(digest);
    var hex = "";
    for (var i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, "0");
    }
    return hex;
  }

  function bytesToBase64(uint8) {
    var chunkSize = 0x8000;
    var parts = [];
    for (var i = 0; i < uint8.length; i += chunkSize) {
      var sub = uint8.subarray(i, i + chunkSize);
      parts.push(String.fromCharCode.apply(null, sub));
    }
    return window.btoa(parts.join(""));
  }

  function generateUploadId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID().replace(/-/g, "");
    }
    var buf = new Uint8Array(16);
    window.crypto.getRandomValues(buf);
    var hex = "";
    for (var i = 0; i < buf.length; i++) {
      hex += buf[i].toString(16).padStart(2, "0");
    }
    return hex;
  }

  function resolveEndpointConfig() {
    var endpoint = uploadConfig && uploadConfig.endpoint ? uploadConfig.endpoint : "";
    var uploadKey = uploadConfig && uploadConfig.uploadKey ? uploadConfig.uploadKey : "";

    // Apenas em testes locais (localhost / 127.0.0.1), permite redirecionar para um servidor mock.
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

  function showDropFeedback(msg) {
    if (!dropFeedbackEl) {
      return;
    }
    dropFeedbackEl.textContent = msg || "";
    dropFeedbackEl.hidden = !msg;
  }

  // --- Leitura recursiva de pastas (drag & drop) ---

  function readAllDirectoryEntries(dirReader) {
    return new Promise(function (resolve, reject) {
      var all = [];
      function readBatch() {
        dirReader.readEntries(function (batch) {
          if (!batch.length) {
            resolve(all);
          } else {
            for (var i = 0; i < batch.length; i++) {
              all.push(batch[i]);
            }
            readBatch();
          }
        }, reject);
      }
      readBatch();
    });
  }

  function entryToFile(fileEntry) {
    return new Promise(function (resolve, reject) {
      fileEntry.file(resolve, reject);
    });
  }

  async function collectEntryFiles(entry, prefix) {
    if (entry.isFile) {
      var file = await entryToFile(entry);
      var relPath = normalizePath(prefix ? prefix + "/" + entry.name : entry.name);
      return [
        {
          relPath: relPath,
          size: file.size,
          getBuffer: function () { return file.arrayBuffer(); },
          getBlob: function () { return Promise.resolve(file); }
        }
      ];
    }
    if (entry.isDirectory) {
      var reader = entry.createReader();
      var children = await readAllDirectoryEntries(reader);
      var collected = [];
      var nextPrefix = prefix ? prefix + "/" + entry.name : entry.name;
      for (var i = 0; i < children.length; i++) {
        var sub = await collectEntryFiles(children[i], nextPrefix);
        for (var j = 0; j < sub.length; j++) {
          collected.push(sub[j]);
        }
      }
      return collected;
    }
    return [];
  }

  // Se o usuário soltar uma pasta-mãe contendo várias pastas de report dentro,
  // separa cada subpasta com report.json como um report independente.
  function splitPotentialMultiReportFolder(folderName, entries) {
    var hasRootReport = entries.some(function (e) {
      return e.relPath.toLowerCase() === "report.json";
    });
    if (hasRootReport) {
      return [{ name: folderName, entries: entries }];
    }

    var groups = new Map();
    var hasLooseAtRoot = false;
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      var slash = e.relPath.indexOf("/");
      if (slash === -1) {
        hasLooseAtRoot = true;
      } else {
        var subName = e.relPath.slice(0, slash);
        if (!groups.has(subName)) {
          groups.set(subName, []);
        }
        groups.get(subName).push({
          relPath: e.relPath.slice(slash + 1),
          size: e.size,
          getBuffer: e.getBuffer,
          getBlob: e.getBlob
        });
      }
    }

    if (!hasLooseAtRoot && groups.size > 0) {
      var subReports = [];
      var anyHasReportJson = false;
      groups.forEach(function (subEntries, subName) {
        if (subEntries.some(function (se) { return se.relPath.toLowerCase() === "report.json"; })) {
          anyHasReportJson = true;
        }
        subReports.push({ name: subName, entries: subEntries });
      });
      if (anyHasReportJson) {
        return subReports;
      }
    }

    return [{ name: folderName, entries: entries }];
  }

  async function readZipFileAsBatch(zipFile) {
    if (!window.JSZip) {
      throw new Error("A biblioteca de compactação (JSZip) não carregou.");
    }
    var zip = await window.JSZip.loadAsync(zipFile);
    var rawEntries = [];
    zip.forEach(function (relativePath, zipEntry) {
      if (zipEntry.dir) {
        return;
      }
      var clean = normalizePath(relativePath);
      rawEntries.push({
        relPath: clean,
        size: (zipEntry._data && typeof zipEntry._data.uncompressedSize === "number")
          ? zipEntry._data.uncompressedSize
          : -1,
        zipEntry: zipEntry
      });
    });

    // Garante tamanho real quando o cabeçalho do ZIP não informa.
    var entries = [];
    for (var i = 0; i < rawEntries.length; i++) {
      (function (item) {
        var cachedBuf = null;
        entries.push({
          relPath: item.relPath,
          size: item.size,
          getBuffer: async function () {
            if (!cachedBuf) {
              cachedBuf = await item.zipEntry.async("arraybuffer");
            }
            return cachedBuf;
          },
          getBlob: async function () {
            var buf = await this.getBuffer();
            return new Blob([buf]);
          }
        });
      })(rawEntries[i]);
    }

    // Se algum arquivo do ZIP veio com tamanho desconhecido (-1), calcula antes de validar.
    for (var j = 0; j < entries.length; j++) {
      if (entries[j].size < 0) {
        var b = await entries[j].getBuffer();
        entries[j].size = b.byteLength;
      }
    }

    var stripped = stripCommonRoot(entries);
    var baseName = zipFile.name.replace(/\.zip$/i, "");
    return {
      name: stripped.rootName || baseName,
      entries: stripped.entries
    };
  }

  // --- Validação do report ---

  async function validateReportItem(item) {
    item.status = "checking";
    item.errors = [];
    item.warnings = [];
    item.verifiedEntries = [];
    item.meta = null;
    item.extraFiles = [];

    var entries = item.entries || [];
    var totalBytes = 0;
    for (var i = 0; i < entries.length; i++) {
      totalBytes += entries[i].size;
    }
    item.totalBytes = totalBytes;

    if (!entries.length) {
      item.status = "invalid";
      item.errors.push("A pasta está vazia.");
      return;
    }

    // 1. Limite de tamanho (checado antes de ler tudo para a memória)
    if (totalBytes > MAX_REPORT_BYTES) {
      item.status = "invalid";
      item.errors.push(
        "Esta pasta tem " + formatBytes(totalBytes) + " e passa do limite de 200 MB por report."
      );
      return;
    }

    // 2. Segurança de caminhos e extensões permitidas
    var unsafePaths = [];
    var disallowedFiles = [];
    var entryByName = new Map();

    for (var k = 0; k < entries.length; k++) {
      var entry = entries[k];
      var rel = normalizePath(entry.relPath);
      if (!isSafeRelativePath(rel)) {
        unsafePaths.push(rel);
        continue;
      }
      entry.relPath = rel;
      var ext = getExt(rel);
      if (ALLOWED_EXTS.indexOf(ext) === -1) {
        disallowedFiles.push(rel);
      }
      entryByName.set(rel, entry);
    }

    if (unsafePaths.length > 0) {
      item.status = "invalid";
      item.errors.push("Caminho de arquivo inválido encontrado na pasta.");
      return;
    }

    // 3. Presença e leitura de report.json
    var reportJsonEntry = entryByName.get("report.json");
    if (!reportJsonEntry) {
      item.status = "invalid";
      item.errors.push(
        "Falta o arquivo report.json. Escolha uma pasta criada pela ferramenta de report do jogo (F12)."
      );
      return;
    }

    var reportJsonBuf;
    var meta;
    try {
      reportJsonBuf = await reportJsonEntry.getBuffer();
      var text = new TextDecoder("utf-8").decode(reportJsonBuf);
      meta = JSON.parse(text);
    } catch (e) {
      item.status = "invalid";
      item.errors.push("O arquivo report.json está corrompido ou não pôde ser lido.");
      return;
    }

    item.meta = meta;

    // Carrega miniatura de frame_marked.png (ou frame.jpg) para o tester ver o que vai enviar.
    var thumbEntry = entryByName.get("frame_marked.png") || entryByName.get("frame.jpg");
    if (thumbEntry) {
      try {
        var thumbBlob = await thumbEntry.getBlob();
        item.thumbUrl = URL.createObjectURL(thumbBlob);
      } catch (e) {
        // Sem miniatura não impede a conferência.
      }
    }

    // 4. Extensões não permitidas
    if (disallowedFiles.length > 0) {
      item.status = "invalid";
      item.errors.push(
        "Arquivo não permitido encontrado: " + disallowedFiles.join(", ") +
        ". Só são aceitos arquivos .json, .jpg, .png, .mp4 e .txt."
      );
      return;
    }

    // 5. Estrutura do selo (lista de arquivos + assinatura)
    if (!meta || typeof meta !== "object" || !Array.isArray(meta.files)) {
      item.status = "invalid";
      item.errors.push("O report.json não traz a lista de arquivos do jogo (campo files).");
      return;
    }

    if (typeof meta.signature !== "string" || meta.signature.trim().length === 0) {
      item.status = "invalid";
      item.errors.push("O report.json não tem a assinatura (selo) do jogo.");
      return;
    }

    // 6. Confere cada arquivo da lista (existência, extensão, tamanho e SHA-256)
    var listedNames = new Set();
    var missingFiles = [];
    var changedFiles = [];
    var badListedFiles = [];
    var verified = [
      {
        relPath: "report.json",
        size: reportJsonBuf.byteLength,
        buffer: reportJsonBuf
      }
    ];

    for (var m = 0; m < meta.files.length; m++) {
      var spec = meta.files[m];
      if (!spec || typeof spec.name !== "string" || typeof spec.sha256 !== "string" || typeof spec.size !== "number") {
        badListedFiles.push("(item inválido na lista)");
        continue;
      }
      var cleanName = normalizePath(spec.name);
      if (!isSafeRelativePath(cleanName) || ALLOWED_EXTS.indexOf(getExt(cleanName)) === -1) {
        badListedFiles.push(cleanName || "(nome inválido)");
        continue;
      }
      listedNames.add(cleanName);

      var actual = entryByName.get(cleanName);
      if (!actual) {
        missingFiles.push(cleanName);
        continue;
      }

      var fileBuf = await actual.getBuffer();
      if (fileBuf.byteLength !== spec.size) {
        changedFiles.push(cleanName);
        continue;
      }

      var actualHash = await sha256Hex(fileBuf);
      if (actualHash !== spec.sha256.toLowerCase()) {
        changedFiles.push(cleanName);
        continue;
      }

      verified.push({
        relPath: cleanName,
        size: fileBuf.byteLength,
        buffer: fileBuf
      });
    }

    // 7. Identifica arquivos extras que o jogo não listou
    var extraFiles = [];
    entryByName.forEach(function (_entry, relPath) {
      if (relPath !== "report.json" && !listedNames.has(relPath)) {
        extraFiles.push(relPath);
      }
    });
    item.extraFiles = extraFiles;

    if (badListedFiles.length > 0) {
      item.errors.push("A lista do report.json contém entradas inválidas: " + badListedFiles.join(", ") + ".");
    }
    if (missingFiles.length > 0) {
      item.errors.push(
        "Arquivo(s) faltando na pasta: " + missingFiles.join(", ") +
        ". O report está incompleto e não pode ser enviado."
      );
    }
    if (changedFiles.length > 0) {
      item.errors.push(
        "Arquivo(s) alterado(s) depois que o jogo criou o report: " + changedFiles.join(", ") +
        ". Por segurança, reports alterados não podem ser enviados."
      );
    }

    if (item.errors.length > 0) {
      item.status = "invalid";
      return;
    }

    if (extraFiles.length > 0) {
      item.warnings.push(
        "Arquivo(s) fora da lista do jogo serão ignorados e não enviados: " + extraFiles.join(", ") + "."
      );
    }

    item.verifiedEntries = verified;
    var verifiedTotal = 0;
    for (var v = 0; v < verified.length; v++) {
      verifiedTotal += verified[v].size;
    }
    item.verifiedBytes = verifiedTotal;
    item.status = "ready";
  }

  // --- Envio em partes (chunked upload) ---

  async function ensureZipBuilt(item) {
    if (item.zipBytes) {
      return item.zipBytes;
    }
    if (!window.JSZip) {
      throw new Error("A biblioteca de compactação (JSZip) não carregou.");
    }
    var zip = new window.JSZip();
    for (var i = 0; i < item.verifiedEntries.length; i++) {
      var entry = item.verifiedEntries[i];
      var ext = getExt(entry.relPath);
      var alreadyCompressed = ext === ".jpg" || ext === ".png" || ext === ".mp4";
      zip.file(entry.relPath, entry.buffer, {
        compression: alreadyCompressed ? "STORE" : "DEFLATE"
      });
    }
    var bytes = await zip.generateAsync({ type: "uint8array" });
    if (bytes.byteLength > MAX_REPORT_BYTES) {
      throw new Error("O arquivo compactado passou de 200 MB.");
    }
    item.zipBytes = bytes;
    item.uploadId = generateUploadId();
    item.sentParts = new Set();
    return bytes;
  }

  async function postChunk(endpoint, payload) {
    var resp;
    try {
      resp = await window.fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        redirect: "follow",
        body: JSON.stringify(payload)
      });
    } catch (netErr) {
      throw new Error("Não foi possível conectar ao servidor de envio. Confira sua internet e tente de novo.");
    }

    var text = await resp.text();
    var data;
    try {
      data = JSON.parse(text);
    } catch (parseErr) {
      throw new Error("Resposta inesperada do servidor (HTTP " + resp.status + ").");
    }

    if (!resp.ok || !data || data.ok === false) {
      throw new Error((data && data.error) ? data.error : ("Falha no envio (HTTP " + resp.status + ")."));
    }
    return data;
  }

  async function sendSingleReport(item) {
    if (item.status !== "ready" && item.status !== "error") {
      return;
    }

    var cfg = resolveEndpointConfig();
    if (!cfg.endpoint || window.SiteGate.isPlaceholder(cfg.endpoint) || !cfg.uploadKey || window.SiteGate.isPlaceholder(cfg.uploadKey)) {
      item.status = "error";
      item.sendError = "O endereço de envio ainda não foi configurado no site. Avise o Gabriel.";
      renderReports();
      return;
    }

    item.status = "sending";
    item.sendError = "";
    item.progressPct = 5;
    item.progressLabel = "Preparando arquivo ZIP...";
    renderReports();

    try {
      var zipBytes = await ensureZipBuilt(item);
      var totalBytes = zipBytes.byteLength;
      var totalParts = Math.max(1, Math.ceil(totalBytes / CHUNK_BYTES));
      var testerName = testerNameInput ? testerNameInput.value.trim() : "";

      var finalReply = null;

      for (var partIndex = 0; partIndex < totalParts; partIndex++) {
        if (item.sentParts.has(partIndex)) {
          continue;
        }

        var start = partIndex * CHUNK_BYTES;
        var end = Math.min(start + CHUNK_BYTES, totalBytes);
        var slice = zipBytes.subarray(start, end);

        item.progressLabel = totalParts === 1
          ? "Enviando report..."
          : ("Enviando parte " + (partIndex + 1) + " de " + totalParts + "...");
        item.progressPct = Math.max(10, Math.round((item.sentParts.size / totalParts) * 90));
        renderReports();

        var reply = await postChunk(cfg.endpoint, {
          action: "chunk",
          uploadKey: cfg.uploadKey,
          uploadId: item.uploadId,
          partIndex: partIndex,
          totalParts: totalParts,
          totalBytes: totalBytes,
          folderName: item.name,
          testerName: testerName,
          source: "site",
          dataBase64: bytesToBase64(slice)
        });

        item.sentParts.add(partIndex);
        item.progressPct = Math.round((item.sentParts.size / totalParts) * 95);

        if (reply && reply.id) {
          finalReply = reply;
        }
      }

      item.status = "sent";
      item.progressPct = 100;
      item.progressLabel = "Enviado!";
      item.sentId = finalReply && finalReply.id ? finalReply.id : item.uploadId;
      item.serverDropped = finalReply && Array.isArray(finalReply.dropped) ? finalReply.dropped : [];
      renderReports();
    } catch (err) {
      item.status = "error";
      item.sendError = (err && err.message) ? err.message : "Erro ao enviar o report.";
      item.progressLabel = "Envio interrompido";
      renderReports();
    }
  }

  async function sendAllReadyReports() {
    if (isSendingBatch) {
      return;
    }
    isSendingBatch = true;
    renderReports();
    try {
      for (var i = 0; i < reports.length; i++) {
        if (reports[i].status === "ready" || reports[i].status === "error") {
          await sendSingleReport(reports[i]);
        }
      }
    } finally {
      isSendingBatch = false;
      renderReports();
    }
  }

  // --- Adição de lotes na fila ---

  async function addBatches(batches) {
    showDropFeedback("");
    if (!batches.length) {
      showDropFeedback("Nenhum arquivo encontrado. Arraste ou escolha uma pasta de report ou um arquivo .zip.");
      return;
    }

    var newItems = [];
    for (var i = 0; i < batches.length; i++) {
      var batch = batches[i];
      var item = {
        id: nextItemId++,
        name: batch.name || "report",
        entries: batch.entries,
        totalBytes: 0,
        verifiedBytes: 0,
        status: "checking",
        errors: [],
        warnings: [],
        extraFiles: [],
        meta: null,
        thumbUrl: "",
        verifiedEntries: [],
        zipBytes: null,
        uploadId: "",
        sentParts: new Set(),
        progressPct: 0,
        progressLabel: "",
        sendError: "",
        sentId: "",
        serverDropped: []
      };
      reports.push(item);
      newItems.push(item);
    }

    renderReports();

    for (var j = 0; j < newItems.length; j++) {
      await validateReportItem(newItems[j]);
      renderReports();
    }
  }

  function removeReport(itemId) {
    for (var i = 0; i < reports.length; i++) {
      if (reports[i].id === itemId) {
        if (reports[i].thumbUrl) {
          URL.revokeObjectURL(reports[i].thumbUrl);
        }
        reports.splice(i, 1);
        break;
      }
    }
    renderReports();
  }

  // --- Eventos de drag & drop e seleção de arquivos ---

  async function handleDroppedItems(dataTransfer) {
    showDropFeedback("");
    var batches = [];
    var looseFiles = [];

    try {
      var items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
      var hasEntries = items.some(function (it) {
        return typeof it.webkitGetAsEntry === "function";
      });

      if (hasEntries && items.length > 0) {
        var entries = [];
        for (var i = 0; i < items.length; i++) {
          var entry = items[i].webkitGetAsEntry();
          if (entry) {
            entries.push(entry);
          }
        }

        for (var j = 0; j < entries.length; j++) {
          var ent = entries[j];
          if (ent.isDirectory) {
            var dirFiles = await collectEntryFiles(ent, "");
            var split = splitPotentialMultiReportFolder(ent.name, dirFiles);
            for (var s = 0; s < split.length; s++) {
              batches.push(split[s]);
            }
          } else if (ent.isFile) {
            var file = await entryToFile(ent);
            if (/\.zip$/i.test(file.name)) {
              batches.push(await readZipFileAsBatch(file));
            } else {
              looseFiles.push({
                relPath: normalizePath(file.name),
                size: file.size,
                getBuffer: function () { return file.arrayBuffer(); },
                getBlob: function () { return Promise.resolve(file); }
              });
            }
          }
        }
      } else {
        var files = dataTransfer.files ? Array.from(dataTransfer.files) : [];
        for (var f = 0; f < files.length; f++) {
          var fl = files[f];
          if (/\.zip$/i.test(fl.name)) {
            batches.push(await readZipFileAsBatch(fl));
          } else {
            looseFiles.push({
              relPath: normalizePath(fl.webkitRelativePath || fl.name),
              size: fl.size,
              getBuffer: function () { return fl.arrayBuffer(); },
              getBlob: function () { return Promise.resolve(fl); }
            });
          }
        }
      }

      if (looseFiles.length > 0) {
        var stripped = stripCommonRoot(looseFiles);
        batches.push({
          name: stripped.rootName || "Arquivos selecionados",
          entries: stripped.entries
        });
      }

      await addBatches(batches);
    } catch (err) {
      showDropFeedback("Não foi possível ler os arquivos: " + (err && err.message ? err.message : "erro desconhecido"));
    }
  }

  async function handleFolderInputFiles(fileList) {
    var files = Array.from(fileList || []);
    if (!files.length) {
      return;
    }

    var groups = new Map();
    for (var i = 0; i < files.length; i++) {
      (function (file) {
        var rel = normalizePath(file.webkitRelativePath || file.name);
        var slash = rel.indexOf("/");
        var root = slash > 0 ? rel.slice(0, slash) : "Pasta selecionada";
        var inner = slash > 0 ? rel.slice(slash + 1) : rel;
        if (!groups.has(root)) {
          groups.set(root, []);
        }
        groups.get(root).push({
          relPath: inner,
          size: file.size,
          getBuffer: function () { return file.arrayBuffer(); },
          getBlob: function () { return Promise.resolve(file); }
        });
      })(files[i]);
    }

    var batches = [];
    groups.forEach(function (entries, rootName) {
      var split = splitPotentialMultiReportFolder(rootName, entries);
      for (var s = 0; s < split.length; s++) {
        batches.push(split[s]);
      }
    });

    await addBatches(batches);
  }

  async function handleZipInputFiles(fileList) {
    var files = Array.from(fileList || []);
    if (!files.length) {
      return;
    }
    var batches = [];
    try {
      for (var i = 0; i < files.length; i++) {
        batches.push(await readZipFileAsBatch(files[i]));
      }
      await addBatches(batches);
    } catch (err) {
      showDropFeedback("Não foi possível abrir o arquivo ZIP: " + (err && err.message ? err.message : "arquivo inválido"));
    }
  }

  // --- Renderização da fila de reports ---

  function createEl(tag, className, text) {
    var el = document.createElement(tag);
    if (className) {
      el.className = className;
    }
    if (typeof text === "string") {
      el.textContent = text;
    }
    return el;
  }

  function renderReports() {
    listEl.replaceChildren();

    for (var i = 0; i < reports.length; i++) {
      var item = reports[i];
      var card = createEl("article", "report-item");
      card.setAttribute("data-report-status", item.status);
      if (item.status === "ready" || item.status === "sending") {
        card.classList.add("is-valid");
      } else if (item.status === "invalid" || item.status === "error") {
        card.classList.add("is-invalid");
      } else if (item.status === "sent") {
        card.classList.add("is-sent");
      }

      // Cabeçalho do card
      var head = createEl("div", "report-item-head");
      var titleGroup = createEl("div", "report-item-title");
      titleGroup.appendChild(createEl("h3", "report-item-name", item.name));
      titleGroup.appendChild(createEl("span", "report-item-size", formatBytes(item.totalBytes)));

      var pill = createEl("span", "status-pill");
      if (item.status === "checking") {
        pill.classList.add("status-pill-warn");
        pill.textContent = "Conferindo...";
      } else if (item.status === "ready") {
        pill.classList.add("status-pill-ready");
        pill.textContent = "Pronto para enviar";
      } else if (item.status === "sending") {
        pill.classList.add("status-pill-warn");
        pill.textContent = "Enviando...";
      } else if (item.status === "sent") {
        pill.classList.add("status-pill-ok");
        pill.textContent = "Enviado!";
      } else if (item.status === "error") {
        pill.classList.add("status-pill-error");
        pill.textContent = "Erro no envio";
      } else {
        pill.classList.add("status-pill-error");
        pill.textContent = "Não pode ser enviado";
      }
      titleGroup.appendChild(pill);
      head.appendChild(titleGroup);

      if (item.status !== "sending") {
        var removeBtn = createEl("button", "link-button", "Remover");
        removeBtn.type = "button";
        removeBtn.setAttribute("aria-label", "Remover " + item.name);
        (function (id) {
          removeBtn.addEventListener("click", function () {
            removeReport(id);
          });
        })(item.id);
        head.appendChild(removeBtn);
      }

      card.appendChild(head);

      // Corpo com miniatura + tags + comentário
      if (item.meta || item.thumbUrl) {
        var body = createEl("div", "report-item-body" + (item.thumbUrl ? " has-thumb" : ""));

        if (item.thumbUrl) {
          var thumbWrap = createEl("div", "report-thumb");
          var img = document.createElement("img");
          img.src = item.thumbUrl;
          img.alt = "Prévia da imagem marcada do report " + item.name;
          thumbWrap.appendChild(img);
          body.appendChild(thumbWrap);
        }

        var metaBlock = createEl("div", "report-meta-block");
        if (item.meta && Array.isArray(item.meta.tags) && item.meta.tags.length > 0) {
          var tagsWrap = createEl("div", "report-tags");
          for (var t = 0; t < item.meta.tags.length; t++) {
            tagsWrap.appendChild(createEl("span", "report-tag", String(item.meta.tags[t])));
          }
          metaBlock.appendChild(tagsWrap);
        }

        var detailParts = [];
        var priority = item.meta && (item.meta.importance || item.meta.priority);
        if (priority) {
          detailParts.push("Importância: " + priority);
        }
        if (item.meta && item.meta.area) {
          detailParts.push("Área: " + item.meta.area);
        }
        if (item.meta && item.meta.gameVersion) {
          detailParts.push("Versão: " + item.meta.gameVersion);
        }
        if (detailParts.length > 0) {
          metaBlock.appendChild(createEl("p", "report-details", detailParts.join(" · ")));
        }

        if (item.meta && item.meta.comment) {
          metaBlock.appendChild(createEl("p", "report-comment", String(item.meta.comment)));
        } else if (item.meta) {
          metaBlock.appendChild(createEl("p", "report-details", "Sem comentário escrito."));
        }

        body.appendChild(metaBlock);
        card.appendChild(body);
      }

      // Mensagens de erro de validação
      for (var e = 0; e < item.errors.length; e++) {
        var errBox = createEl("p", "report-msg report-msg-error", item.errors[e]);
        errBox.setAttribute("role", "alert");
        card.appendChild(errBox);
      }

      // Avisos (ex.: arquivos extras ignorados)
      for (var w = 0; w < item.warnings.length; w++) {
        card.appendChild(createEl("p", "report-msg report-msg-warn", item.warnings[w]));
      }

      // Barra de progresso / estado do envio
      if (item.status === "sending" || item.status === "sent" || item.status === "error") {
        var progWrap = createEl("div", "progress-wrap");
        var track = createEl("div", "progress-track");
        track.setAttribute("role", "progressbar");
        track.setAttribute("aria-valuemin", "0");
        track.setAttribute("aria-valuemax", "100");
        track.setAttribute("aria-valuenow", String(item.progressPct || 0));

        var fill = createEl("div", "progress-fill");
        fill.style.width = (item.progressPct || 0) + "%";
        track.appendChild(fill);
        progWrap.appendChild(track);

        var progRow = createEl("div", "progress-row");
        progRow.appendChild(createEl("span", "", item.progressLabel || ""));
        progRow.appendChild(createEl("span", "", (item.progressPct || 0) + "%"));
        progWrap.appendChild(progRow);
        card.appendChild(progWrap);
      }

      if (item.status === "error" && item.sendError) {
        var sendErrBox = createEl("div", "report-msg report-msg-error");
        sendErrBox.setAttribute("role", "alert");
        sendErrBox.appendChild(createEl("p", "", item.sendError));
        var retryBtn = createEl("button", "button button-small", "Tentar de novo");
        retryBtn.type = "button";
        retryBtn.style.marginTop = "0.65rem";
        (function (repItem) {
          retryBtn.addEventListener("click", function () {
            sendSingleReport(repItem);
          });
        })(item);
        sendErrBox.appendChild(retryBtn);
        card.appendChild(sendErrBox);
      }

      if (item.status === "sent") {
        var okText = "Enviado! Código do report: " + item.sentId + ".";
        if (item.serverDropped && item.serverDropped.length > 0) {
          okText += " Arquivos ignorados pelo servidor: " + item.serverDropped.join(", ") + ".";
        }
        card.appendChild(createEl("p", "report-msg report-msg-ok", okText));
      }

      listEl.appendChild(card);
    }

    // Atualiza painel de envio
    var readyCount = reports.filter(function (r) {
      return r.status === "ready" || r.status === "error";
    }).length;
    var checkingCount = reports.filter(function (r) {
      return r.status === "checking";
    }).length;

    sendPanelEl.hidden = reports.length === 0;
    sendAllBtn.disabled = isSendingBatch || readyCount === 0 || checkingCount > 0;

    if (isSendingBatch) {
      sendAllBtn.textContent = "Enviando...";
    } else if (readyCount === 1) {
      sendAllBtn.textContent = "Enviar report";
    } else if (readyCount > 1) {
      sendAllBtn.textContent = "Enviar " + readyCount + " reports";
    } else {
      sendAllBtn.textContent = "Enviar report";
    }

    if (sendSummaryEl) {
      var sentCount = reports.filter(function (r) { return r.status === "sent"; }).length;
      if (sentCount > 0 && readyCount === 0 && checkingCount === 0) {
        sendSummaryEl.textContent = sentCount === 1
          ? "Report enviado com sucesso! Você pode arrastar mais pastas se quiser."
          : (sentCount + " reports enviados com sucesso!");
      } else if (readyCount > 0) {
        sendSummaryEl.textContent = readyCount === 1
          ? "1 report pronto para envio."
          : (readyCount + " reports prontos para envio.");
      } else {
        sendSummaryEl.textContent = "";
      }
    }
  }

  // --- Inicialização dos eventos ---

  if (dropZone && folderInput && zipInput) {
    dropZone.addEventListener("click", function (event) {
      if (event.target.closest("button, input")) {
        return;
      }
      folderInput.click();
    });

    dropZone.addEventListener("keydown", function (event) {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        folderInput.click();
      }
    });

    if (pickFolderBtn) {
      pickFolderBtn.addEventListener("click", function (event) {
        event.stopPropagation();
        folderInput.click();
      });
    }

    if (pickZipBtn) {
      pickZipBtn.addEventListener("click", function (event) {
        event.stopPropagation();
        zipInput.click();
      });
    }

    folderInput.addEventListener("change", function () {
      var files = folderInput.files;
      handleFolderInputFiles(files).finally(function () {
        folderInput.value = "";
      });
    });

    zipInput.addEventListener("change", function () {
      var files = zipInput.files;
      handleZipInputFiles(files).finally(function () {
        zipInput.value = "";
      });
    });

    var dragDepth = 0;
    dropZone.addEventListener("dragenter", function (event) {
      event.preventDefault();
      dragDepth++;
      dropZone.classList.add("is-dragover");
    });

    dropZone.addEventListener("dragover", function (event) {
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "copy";
      }
      dropZone.classList.add("is-dragover");
    });

    dropZone.addEventListener("dragleave", function (event) {
      event.preventDefault();
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        dropZone.classList.remove("is-dragover");
      }
    });

    dropZone.addEventListener("drop", function (event) {
      event.preventDefault();
      dragDepth = 0;
      dropZone.classList.remove("is-dragover");
      if (event.dataTransfer) {
        handleDroppedItems(event.dataTransfer);
      }
    });
  }

  if (sendAllBtn) {
    sendAllBtn.addEventListener("click", function () {
      sendAllReadyReports();
    });
  }

  if (testerNameInput) {
    try {
      var rememberedName = (window.localStorage.getItem("jogo_testes_tester_name_v1") || "").trim();
      if (rememberedName && !testerNameInput.value) {
        testerNameInput.value = rememberedName;
      }
      testerNameInput.addEventListener("change", function () {
        var val = testerNameInput.value.trim();
        if (val) {
          window.localStorage.setItem("jogo_testes_tester_name_v1", val);
        }
      });
    } catch (e) {
      // Ignora em modo privado restrito.
    }
  }

  // Conecta com o portão de senha
  window.SiteGate.mountGate({
    gateEl: gateEl,
    contentEl: contentEl,
    formEl: formEl,
    inputEl: inputEl,
    submitEl: submitEl,
    errorEl: errorEl,
    logoutEls: document.querySelectorAll("[data-gate-logout]"),
    onUnlock: function (config) {
      uploadConfig = config && config.upload ? config.upload : null;
      renderReports();
    },
    onLock: function () {
      uploadConfig = null;
    }
  });
})();
