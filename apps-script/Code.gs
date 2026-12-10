/**
 * Receptor de reports do Jogo (Google Apps Script — Web App).
 *
 * Recebe reports enviados em partes pelo site dos testes ou por dentro do jogo,
 * confere a chave de envio (UPLOAD_KEY), confere o selo do jogo (HMAC-SHA-256
 * com SIGNING_KEY) e os hashes SHA-256 de cada arquivo, descarta arquivos extras
 * não listados pelo jogo e salva o ZIP e os arquivos soltos em:
 *   Google Drive -> projeto-jogo-reports/<data>_<codigo>_<n>/
 *
 * Propriedades obrigatórias em Configurações do projeto -> Propriedades de script:
 *   - UPLOAD_KEY   : chave secreta longa para autorizar envios e registro de downloads
 *   - SIGNING_KEY  : chave secreta compartilhada com o jogo para conferir o selo dos reports
 * Propriedades opcionais:
 *   - ROOT_FOLDER         : nome da pasta no Drive (padrão: projeto-jogo-reports)
 *   - DOWNLOAD_SHEET_NAME : nome da planilha de downloads no Drive (padrão: projeto-jogo-downloads)
 */

var MAX_TOTAL_BYTES = 200 * 1024 * 1024; // 200 MB
var MAX_PARTS = 200;
var MAX_SINGLE_PART_BYTES = 15 * 1024 * 1024; // 15 MB por parte
var TMP_FOLDER_NAME = "_tmp";
var TMP_TTL_MS = 24 * 60 * 60 * 1000; // 24 horas
var DEFAULT_DOWNLOAD_SHEET_NAME = "projeto-jogo-downloads";
var DOWNLOAD_TIMEZONE = "America/Sao_Paulo";
var ALLOWED_EXTS = {
  ".json": true,
  ".jpg": true,
  ".png": true,
  ".mp4": true,
  ".txt": true
};

function doGet() {
  return jsonResponse({
    ok: true,
    service: "jogo-report-upload",
    version: 1
  });
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ ok: false, error: "Pedido vazio." });
    }

    var body;
    try {
      body = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return jsonResponse({ ok: false, error: "Corpo JSON inválido." });
    }

    var props = PropertiesService.getScriptProperties();

    // Launcher dos testers: tem chave própria (LAUNCHER_KEY), separada da chave de envio de reports.
    if (body && body.action === "launcher") {
      return handleLauncher_(body, props);
    }

    var expectedUploadKey = props.getProperty("UPLOAD_KEY") || "";
    var signingKey = props.getProperty("SIGNING_KEY") || "";
    var rootFolderName = props.getProperty("ROOT_FOLDER") || "projeto-jogo-reports";
    var downloadSheetName = props.getProperty("DOWNLOAD_SHEET_NAME") || DEFAULT_DOWNLOAD_SHEET_NAME;

    if (!expectedUploadKey) {
      return jsonResponse({
        ok: false,
        error: "Servidor ainda não configurado (falta UPLOAD_KEY nas Propriedades de script)."
      });
    }

    if (!body || typeof body.uploadKey !== "string" || !constantTimeEqual(body.uploadKey, expectedUploadKey)) {
      return jsonResponse({ ok: false, error: "Chave de envio inválida." });
    }

    var action = String(body.action || "chunk");

    if (action === "download") {
      return handleDownloadLog_(body, downloadSheetName);
    }

    // Site dos testes (depois da senha): link do launcher para baixar.
    if (action === "launcherDownload") {
      return handleLauncherDownload_(props);
    }

    if (!signingKey) {
      return jsonResponse({
        ok: false,
        error: "Servidor ainda não configurado (falta SIGNING_KEY nas Propriedades de script)."
      });
    }

    var uploadId = String(body.uploadId || "");
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(uploadId)) {
      return jsonResponse({ ok: false, error: "uploadId inválido." });
    }

    var rootFolder = getOrCreateFolder_(DriveApp.getRootFolder(), rootFolderName);
    var tmpRoot = getOrCreateFolder_(rootFolder, TMP_FOLDER_NAME);

    if (action === "status") {
      return handleStatus_(tmpRoot, uploadId);
    }

    if (action !== "chunk") {
      return jsonResponse({ ok: false, error: "Ação desconhecida: " + action });
    }

    return handleChunk_(rootFolder, tmpRoot, body, signingKey);
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: "Erro interno ao receber o report: " + (err && err.message ? err.message : String(err))
    });
  }
}

// ---------------------------------------------------------------------------
// Launcher dos testers
// Pasta no Drive (LAUNCHER_FOLDER, padrão "projeto-jogo-testes/launcher"):
//   channel.json            {"versions": ["2026-12-10", ...]}  (mais nova por último)
//   manifests/<versão>.json lista de arquivos da versão (caminho, tamanho, sha256)
//   blobs/<sha256>.gz       cada arquivo do jogo, compactado, com o nome da impressão digital
// Responde a versão mais nova cujos arquivos já subiram TODOS para o Drive,
// com o id do Drive de cada arquivo, para o launcher baixar pela API do Drive.
// ---------------------------------------------------------------------------
var LAUNCHER_CACHE_SECONDS = 600;

function handleLauncher_(body, props) {
  var expected = props.getProperty("LAUNCHER_KEY") || "";
  if (!expected) {
    return jsonResponse({ ok: false, error: "Servidor ainda não configurado (falta LAUNCHER_KEY nas Propriedades de script)." });
  }
  if (typeof body.launcherKey !== "string" || !constantTimeEqual(body.launcherKey, expected)) {
    return jsonResponse({ ok: false, error: "Chave do launcher inválida." });
  }

  var folder = findFolderByPath_(props.getProperty("LAUNCHER_FOLDER") || "projeto-jogo-testes/launcher");
  if (!folder) return jsonResponse({ ok: false, error: "Nenhuma versão publicada ainda." });
  var blobsFolder = findSubfolder_(folder, "blobs");
  var manifestsFolder = findSubfolder_(folder, "manifests");
  var channelFile = newestFileByName_(folder, "channel.json");
  if (!blobsFolder || !manifestsFolder || !channelFile) {
    return jsonResponse({ ok: false, error: "Nenhuma versão publicada ainda." });
  }

  // Os arquivos herdam o compartilhamento da pasta: o launcher baixa sem login.
  if (blobsFolder.getSharingAccess() !== DriveApp.Access.ANYONE_WITH_LINK) {
    blobsFolder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  }

  var versions = (JSON.parse(channelFile.getBlob().getDataAsString("UTF-8")).versions || []).slice();
  var cache = CacheService.getScriptCache();
  var ids = null;

  for (var i = versions.length - 1; i >= 0; i--) {
    var version = String(versions[i]);
    var cacheKey = "launcher-m-" + version;
    var cached = cache.get(cacheKey);
    if (cached) {
      return jsonResponse({ ok: true, manifest: JSON.parse(cached) });
    }

    var manifestFile = newestFileByName_(manifestsFolder, version + ".json");
    if (!manifestFile) continue;
    var manifest = JSON.parse(manifestFile.getBlob().getDataAsString("UTF-8"));
    if (!ids) ids = listBlobIds_(blobsFolder);

    var complete = true;
    for (var j = 0; j < manifest.files.length && complete; j++) {
      var id = ids[manifest.files[j].sha256 + ".gz"];
      if (id) manifest.files[j].id = id; else complete = false;
    }
    // Pacotes de arquivos pequenos (um pedido em vez de centenas).
    if (complete && manifest.packs) {
      for (var p = 0; p < manifest.packs.length && complete; p++) {
        var pid = ids[manifest.packs[p].sha256 + ".gz"];
        if (pid) manifest.packs[p].id = pid; else complete = false;
      }
    }
    if (complete && manifest.launcher) {
      var lid = ids[manifest.launcher.sha256 + ".gz"];
      if (lid) manifest.launcher.id = lid; else complete = false;
    }
    if (!complete) continue; // ainda subindo para o Drive: entrega a anterior

    // Novidades de todas as versões (a mais nova primeiro), para o aviso e a lista do launcher.
    var notesFile = newestFileByName_(folder, "notes.json");
    if (notesFile) {
      try {
        manifest.notes = JSON.parse(notesFile.getBlob().getDataAsString("UTF-8")).versions || [];
      } catch (notesErr) {
        // Sem novidades legíveis o launcher continua funcionando.
      }
    }

    var text = JSON.stringify(manifest);
    if (text.length < 90000) cache.put(cacheKey, text, LAUNCHER_CACHE_SECONDS);
    return jsonResponse({ ok: true, manifest: manifest });
  }
  return jsonResponse({ ok: false, error: "A versão nova ainda está subindo para o Drive. Tente de novo em alguns minutos." });
}

function handleLauncherDownload_(props) {
  var path = props.getProperty("LAUNCHER_EXE_PATH") || "projeto-jogo-testes/JogoLauncher.exe";
  var cut = path.lastIndexOf("/");
  var folder = findFolderByPath_(path.substring(0, cut));
  var file = folder ? newestFileByName_(folder, path.substring(cut + 1)) : null;
  if (!file) return jsonResponse({ ok: false, error: "O launcher ainda não foi publicado." });
  if (file.getSharingAccess() !== DriveApp.Access.ANYONE_WITH_LINK) {
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  }
  return jsonResponse({
    ok: true,
    url: "https://drive.usercontent.google.com/download?id=" + encodeURIComponent(file.getId()) + "&export=download&confirm=t",
    sizeBytes: file.getSize(),
    updated: Utilities.formatDate(file.getLastUpdated(), DOWNLOAD_TIMEZONE, "yyyy-MM-dd")
  });
}

function findFolderByPath_(path) {
  var folder = DriveApp.getRootFolder();
  var parts = String(path).split("/");
  for (var i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    folder = findSubfolder_(folder, parts[i]);
    if (!folder) return null;
  }
  return folder;
}

// O Drive aceita dois arquivos com o mesmo nome (por exemplo, depois de um conflito de sincronização): vale o mais novo.
function newestFileByName_(folder, name) {
  var it = folder.getFilesByName(name);
  var best = null;
  while (it.hasNext()) {
    var f = it.next();
    if (!best || f.getLastUpdated() > best.getLastUpdated()) best = f;
  }
  return best;
}

function listBlobIds_(blobsFolder) {
  var ids = {};
  var it = blobsFolder.getFiles();
  while (it.hasNext()) {
    var f = it.next();
    var name = f.getName();
    if (/^[0-9a-f]{64}\.gz$/.test(name) && !ids[name]) ids[name] = f.getId();
  }
  return ids;
}

function handleDownloadLog_(body, sheetName) {
  var name = sanitizeShortText_(body.name, 80);
  var version = sanitizeShortText_(body.version, 60);
  if (!name) {
    return jsonResponse({ ok: false, error: "Nome do testador não informado." });
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var ss = getOrCreateDownloadSpreadsheet_(sheetName);
    var sheet = ss.getSheets()[0];
    var nowStr = Utilities.formatDate(new Date(), DOWNLOAD_TIMEZONE, "yyyy-MM-dd HH:mm:ss");
    sheet.appendRow([nowStr, name, version]);
    return jsonResponse({ ok: true, logged: true, at: nowStr });
  } finally {
    lock.releaseLock();
  }
}

function getOrCreateDownloadSpreadsheet_(sheetName) {
  var root = DriveApp.getRootFolder();
  var files = root.getFilesByName(sheetName);
  while (files.hasNext()) {
    var file = files.next();
    if (!file.isTrashed() && file.getMimeType() === MimeType.GOOGLE_SHEETS) {
      return SpreadsheetApp.openById(file.getId());
    }
  }

  var ss = SpreadsheetApp.create(sheetName);
  var sheet = ss.getSheets()[0];
  sheet.setName("Downloads");
  sheet.appendRow(["Data e hora (America/Sao_Paulo)", "Nome", "Versão"]);
  sheet.getRange(1, 1, 1, 3).setFontWeight("bold");
  sheet.setFrozenRows(1);
  return ss;
}

function handleStatus_(tmpRoot, uploadId) {
  var uploadDir = findSubfolder_(tmpRoot, uploadId);
  if (!uploadDir) {
    return jsonResponse({ ok: true, uploadId: uploadId, receivedParts: [] });
  }
  var received = listReceivedPartIndices_(uploadDir);
  return jsonResponse({ ok: true, uploadId: uploadId, receivedParts: received });
}

function handleChunk_(rootFolder, tmpRoot, body, signingKey) {
  var uploadId = String(body.uploadId);
  var partIndex = Number(body.partIndex);
  var totalParts = Number(body.totalParts);
  var totalBytes = Number(body.totalBytes || 0);

  if (!isInteger_(partIndex) || !isInteger_(totalParts) || totalParts < 1 || totalParts > MAX_PARTS) {
    return jsonResponse({ ok: false, error: "Número de partes inválido." });
  }
  if (partIndex < 0 || partIndex >= totalParts) {
    return jsonResponse({ ok: false, error: "Índice da parte fora do intervalo." });
  }
  if (!Number.isFinite(totalBytes) || totalBytes <= 0 || totalBytes > MAX_TOTAL_BYTES) {
    return jsonResponse({ ok: false, error: "O report passa do limite de 200 MB." });
  }
  if (typeof body.dataBase64 !== "string" || body.dataBase64.length === 0) {
    return jsonResponse({ ok: false, error: "Parte sem dados." });
  }

  var partBytes;
  try {
    partBytes = Utilities.base64Decode(body.dataBase64);
  } catch (b64Err) {
    return jsonResponse({ ok: false, error: "Dados base64 inválidos." });
  }

  if (!partBytes || partBytes.length === 0 || partBytes.length > MAX_SINGLE_PART_BYTES) {
    return jsonResponse({ ok: false, error: "Tamanho de parte inválido." });
  }

  var uploadDir = getOrCreateFolder_(tmpRoot, uploadId);
  var partFileName = "part_" + pad4_(partIndex) + ".bin";
  replaceFileInFolder_(uploadDir, partFileName, Utilities.newBlob(partBytes, "application/octet-stream", partFileName));

  var meta = {
    uploadId: uploadId,
    totalParts: totalParts,
    totalBytes: totalBytes,
    folderName: sanitizeShortText_(body.folderName, 80),
    testerName: sanitizeShortText_(body.testerName, 60),
    source: sanitizeShortText_(body.source || "site", 24),
    updatedAt: new Date().toISOString()
  };
  replaceFileInFolder_(
    uploadDir,
    "meta.json",
    Utilities.newBlob(JSON.stringify(meta), "application/json", "meta.json")
  );

  var received = listReceivedPartIndices_(uploadDir);
  if (received.length < totalParts) {
    return jsonResponse({
      ok: true,
      status: "part_received",
      uploadId: uploadId,
      partIndex: partIndex,
      receivedParts: received.length,
      totalParts: totalParts
    });
  }

  // Confirma que todas as partes 0..totalParts-1 estão presentes.
  for (var i = 0; i < totalParts; i++) {
    if (received.indexOf(i) === -1) {
      return jsonResponse({
        ok: true,
        status: "part_received",
        uploadId: uploadId,
        partIndex: partIndex,
        receivedParts: received.length,
        totalParts: totalParts
      });
    }
  }

  return finalizeUpload_(rootFolder, tmpRoot, uploadDir, meta, signingKey);
}

function finalizeUpload_(rootFolder, tmpRoot, uploadDir, meta, signingKey) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);

  try {
    // Junta as partes em ordem.
    var combined = [];
    var joinedLength = 0;

    for (var i = 0; i < meta.totalParts; i++) {
      var partFile = findFile_(uploadDir, "part_" + pad4_(i) + ".bin");
      if (!partFile) {
        return jsonResponse({ ok: false, error: "Parte faltando ao montar o arquivo: " + i });
      }
      var bytes = partFile.getBlob().getBytes();
      joinedLength += bytes.length;
      if (joinedLength > MAX_TOTAL_BYTES) {
        trashFolder_(uploadDir);
        return jsonResponse({ ok: false, error: "O report passa do limite de 200 MB." });
      }
      for (var b = 0; b < bytes.length; b++) {
        combined.push(bytes[b]);
      }
    }

    var zipBlob = Utilities.newBlob(combined, "application/zip", "report.zip");

    var unzippedBlobs;
    try {
      unzippedBlobs = Utilities.unzip(zipBlob);
    } catch (unzipErr) {
      trashFolder_(uploadDir);
      return jsonResponse({ ok: false, error: "O arquivo enviado não é um ZIP válido." });
    }

    if (!unzippedBlobs || unzippedBlobs.length === 0) {
      trashFolder_(uploadDir);
      return jsonResponse({ ok: false, error: "O ZIP está vazio." });
    }

    var entries = normalizeZipBlobs_(unzippedBlobs);
    if (entries.error) {
      trashFolder_(uploadDir);
      return jsonResponse({ ok: false, error: entries.error });
    }

    var entryMap = entries.map;
    var reportJsonEntry = entryMap["report.json"];
    if (!reportJsonEntry) {
      trashFolder_(uploadDir);
      return jsonResponse({ ok: false, error: "Falta o arquivo report.json dentro do ZIP." });
    }

    var reportJsonObj;
    try {
      reportJsonObj = JSON.parse(reportJsonEntry.blob.getDataAsString("UTF-8"));
    } catch (jsonErr) {
      trashFolder_(uploadDir);
      return jsonResponse({ ok: false, error: "O arquivo report.json é inválido." });
    }

    if (!reportJsonObj || !Array.isArray(reportJsonObj.files) || typeof reportJsonObj.signature !== "string") {
      trashFolder_(uploadDir);
      return jsonResponse({ ok: false, error: "O report.json não traz a lista de arquivos ou a assinatura do jogo." });
    }

    // 1. Confere o selo do jogo (HMAC-SHA-256 do JSON canônico de files).
    var canonical = canonicalFilesJson_(reportJsonObj.files);
    var expectedSig = hmacSha256Hex_(canonical, signingKey);
    if (!constantTimeEqual(reportJsonObj.signature.toLowerCase(), expectedSig)) {
      trashFolder_(uploadDir);
      return jsonResponse({
        ok: false,
        error: "Assinatura do report inválida. Só arquivos criados pelo jogo são aceitos."
      });
    }

    // 2. Confere todos os arquivos listados em report.json (existência, extensão, tamanho, SHA-256).
    var listedMap = {};
    var verifiedList = [
      {
        relPath: "report.json",
        blob: Utilities.newBlob(reportJsonEntry.blob.getBytes(), "application/json", "report.json")
      }
    ];

    for (var f = 0; f < reportJsonObj.files.length; f++) {
      var spec = reportJsonObj.files[f];
      if (!spec || typeof spec.name !== "string" || typeof spec.sha256 !== "string" || typeof spec.size !== "number") {
        trashFolder_(uploadDir);
        return jsonResponse({ ok: false, error: "Entrada inválida na lista de arquivos do report.json." });
      }

      var cleanName = normalizePath_(spec.name);
      if (!isSafeRelativePath_(cleanName) || !isAllowedExtension_(cleanName)) {
        trashFolder_(uploadDir);
        return jsonResponse({ ok: false, error: "Arquivo não permitido na lista do report: " + cleanName });
      }

      listedMap[cleanName] = true;
      var actual = entryMap[cleanName];
      if (!actual) {
        trashFolder_(uploadDir);
        return jsonResponse({ ok: false, error: "Arquivo faltando no report: " + cleanName });
      }

      var fileBytes = actual.blob.getBytes();
      if (fileBytes.length !== spec.size) {
        trashFolder_(uploadDir);
        return jsonResponse({ ok: false, error: "Arquivo alterado (tamanho não confere): " + cleanName });
      }

      var actualHash = sha256Hex_(fileBytes);
      if (!constantTimeEqual(actualHash, spec.sha256.toLowerCase())) {
        trashFolder_(uploadDir);
        return jsonResponse({ ok: false, error: "Arquivo alterado (hash SHA-256 não confere): " + cleanName });
      }

      verifiedList.push({
        relPath: cleanName,
        blob: Utilities.newBlob(fileBytes, mimeForPath_(cleanName), cleanName)
      });
    }

    // 3. Descarta qualquer arquivo extra que não esteja na lista do jogo.
    var dropped = [];
    var allNames = Object.keys(entryMap);
    for (var a = 0; a < allNames.length; a++) {
      var name = allNames[a];
      if (name !== "report.json" && !listedMap[name]) {
        dropped.push(name);
      }
    }
    dropped.sort();

    // 4. Salva na pasta final projeto-jogo-reports/<data>_<codigo>_<n>/
    var folderId = createDestinationFolderId_(rootFolder, meta.uploadId);
    var destFolder = rootFolder.createFolder(folderId);

    var zipBlobsToSave = [];
    for (var v = 0; v < verifiedList.length; v++) {
      var item = verifiedList[v];
      saveRelativeBlob_(destFolder, item.relPath, item.blob);
      zipBlobsToSave.push(item.blob);
    }

    // Salva o ZIP contendo apenas os arquivos verificados (nunca salva arquivos descartados).
    var finalZipBlob = dropped.length > 0
      ? Utilities.zip(zipBlobsToSave, folderId + ".zip")
      : Utilities.newBlob(combined, "application/zip", folderId + ".zip");
    destFolder.createFile(finalZipBlob);

    // Salva metadados do envio sem alterar o report.json assinado pelo jogo.
    var senderInfo = {
      id: folderId,
      testerName: meta.testerName || "",
      source: meta.source || "site",
      originalFolderName: meta.folderName || "",
      receivedAt: new Date().toISOString(),
      dropped: dropped
    };
    destFolder.createFile(
      Utilities.newBlob(JSON.stringify(senderInfo, null, 2), "application/json", "sender.json")
    );

    // Limpa os arquivos temporários desta entrega e envios antigos abandonados.
    trashFolder_(uploadDir);
    cleanupOldTempFolders_(tmpRoot);

    var response = {
      ok: true,
      id: folderId
    };
    if (dropped.length > 0) {
      response.dropped = dropped;
    }
    return jsonResponse(response);
  } finally {
    lock.releaseLock();
  }
}

// --- Selo do jogo e criptografia ---

function canonicalFilesJson_(files) {
  var sorted = files.slice().sort(function (a, b) {
    var na = String(a.name || "");
    var nb = String(b.name || "");
    return na < nb ? -1 : (na > nb ? 1 : 0);
  });
  var parts = [];
  for (var i = 0; i < sorted.length; i++) {
    var f = sorted[i];
    parts.push(JSON.stringify({
      name: String(f.name),
      size: Number(f.size),
      sha256: String(f.sha256).toLowerCase()
    }));
  }
  return "[" + parts.join(",") + "]";
}

function hmacSha256Hex_(message, key) {
  var sigBytes = Utilities.computeHmacSha256Signature(message, key, Utilities.Charset.UTF_8);
  return bytesToHex_(sigBytes);
}

function sha256Hex_(bytes) {
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes);
  return bytesToHex_(digest);
}

function bytesToHex_(signedBytes) {
  var hex = [];
  for (var i = 0; i < signedBytes.length; i++) {
    var v = signedBytes[i];
    if (v < 0) {
      v += 256;
    }
    hex.push((v < 16 ? "0" : "") + v.toString(16));
  }
  return hex.join("");
}

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") {
    return false;
  }
  var len = Math.max(a.length, b.length);
  var diff = a.length ^ b.length;
  for (var i = 0; i < len; i++) {
    var ca = i < a.length ? a.charCodeAt(i) : 0;
    var cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

// --- Utilitários de ZIP, caminhos e Google Drive ---

function normalizeZipBlobs_(blobs) {
  var raw = [];
  for (var i = 0; i < blobs.length; i++) {
    var blob = blobs[i];
    var name = normalizePath_(blob.getName() || "");
    if (!name || name.charAt(name.length - 1) === "/") {
      continue;
    }
    if (!isSafeRelativePath_(name)) {
      return { error: "Caminho de arquivo inválido dentro do ZIP: " + name };
    }
    raw.push({ relPath: name, blob: blob });
  }

  // Remove uma pasta-raiz única caso o ZIP tenha sido criado compactando a pasta inteira.
  if (raw.length > 0) {
    var firstSlash = raw[0].relPath.indexOf("/");
    if (firstSlash > 0) {
      var candidatePrefix = raw[0].relPath.slice(0, firstSlash + 1);
      var allSharePrefix = true;
      for (var j = 0; j < raw.length; j++) {
        if (raw[j].relPath.indexOf(candidatePrefix) !== 0) {
          allSharePrefix = false;
          break;
        }
      }
      if (allSharePrefix) {
        for (var k = 0; k < raw.length; k++) {
          raw[k].relPath = raw[k].relPath.slice(candidatePrefix.length);
        }
      }
    }
  }

  var map = {};
  for (var m = 0; m < raw.length; m++) {
    if (!raw[m].relPath) {
      continue;
    }
    map[raw[m].relPath] = raw[m];
  }
  return { map: map };
}

function createDestinationFolderId_(rootFolder, uploadId) {
  var dateStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || "America/Sao_Paulo", "yyyy-MM-dd");
  var code = uploadId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 6).toLowerCase();
  if (code.length < 4) {
    code = "rep";
  }

  var n = 1;
  while (true) {
    var candidate = dateStr + "_" + code + "_" + n;
    if (!findSubfolder_(rootFolder, candidate)) {
      return candidate;
    }
    n++;
  }
}

function saveRelativeBlob_(destFolder, relPath, blob) {
  var parts = relPath.split("/");
  var folder = destFolder;
  for (var i = 0; i < parts.length - 1; i++) {
    folder = getOrCreateFolder_(folder, parts[i]);
  }
  var fileName = parts[parts.length - 1];
  folder.createFile(blob.copyBlob().setName(fileName));
}

function getOrCreateFolder_(parent, name) {
  var existing = findSubfolder_(parent, name);
  return existing || parent.createFolder(name);
}

function findSubfolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : null;
}

function findFile_(folder, name) {
  var it = folder.getFilesByName(name);
  return it.hasNext() ? it.next() : null;
}

function replaceFileInFolder_(folder, name, blob) {
  var it = folder.getFilesByName(name);
  while (it.hasNext()) {
    it.next().setTrashed(true);
  }
  folder.createFile(blob.setName(name));
}

function listReceivedPartIndices_(uploadDir) {
  var indices = [];
  var it = uploadDir.getFiles();
  while (it.hasNext()) {
    var file = it.next();
    var m = /^part_(\d{4})\.bin$/.exec(file.getName());
    if (m) {
      indices.push(parseInt(m[1], 10));
    }
  }
  indices.sort(function (a, b) { return a - b; });
  return indices;
}

function trashFolder_(folder) {
  try {
    folder.setTrashed(true);
  } catch (e) {
    // Ignora se já foi removido.
  }
}

function cleanupOldTempFolders_(tmpRoot) {
  var cutoff = Date.now() - TMP_TTL_MS;
  var it = tmpRoot.getFolders();
  while (it.hasNext()) {
    var sub = it.next();
    if (sub.getLastUpdated().getTime() < cutoff) {
      trashFolder_(sub);
    }
  }
}

function normalizePath_(p) {
  return String(p || "").replace(/\\/g, "/").replace(/^\/+/, "");
}

function isSafeRelativePath_(p) {
  if (!p || p.indexOf("\0") !== -1 || p.charAt(0) === "/" || p.charAt(0) === "\\") {
    return false;
  }
  var parts = p.split(/[\\/]+/);
  for (var i = 0; i < parts.length; i++) {
    if (parts[i] === ".." || parts[i] === "." || parts[i] === "") {
      return false;
    }
  }
  return true;
}

function isAllowedExtension_(name) {
  var idx = name.lastIndexOf(".");
  if (idx === -1) {
    return false;
  }
  var ext = name.slice(idx).toLowerCase();
  return Boolean(ALLOWED_EXTS[ext]);
}

function mimeForPath_(name) {
  var idx = name.lastIndexOf(".");
  var ext = idx === -1 ? "" : name.slice(idx).toLowerCase();
  if (ext === ".json") return "application/json";
  if (ext === ".jpg") return "image/jpeg";
  if (ext === ".png") return "image/png";
  if (ext === ".mp4") return "video/mp4";
  if (ext === ".txt") return "text/plain";
  return "application/octet-stream";
}

function sanitizeShortText_(val, maxLen) {
  return String(val || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, maxLen);
}

function isInteger_(n) {
  return typeof n === "number" && isFinite(n) && Math.floor(n) === n;
}

function pad4_(n) {
  var s = String(n);
  while (s.length < 4) {
    s = "0" + s;
  }
  return s;
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
