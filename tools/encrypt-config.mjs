#!/usr/bin/env node
// Gera js/protected-config.js com as configurações sensíveis criptografadas
// pela senha dos testes (PBKDF2-SHA-256, 200.000 iterações + AES-256-GCM).
//
// Uso interativo:
//   node tools/encrypt-config.mjs
//
// Uso automático (por variáveis de ambiente, para scripts):
//   node tools/encrypt-config.mjs --env

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { fileURLToPath } from "node:url";

const ITERATIONS = 200000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const KEY_BYTES = 32;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const outPath = path.resolve(__dirname, "..", "js", "protected-config.js");

function encryptPayload(payloadObj, password) {
  const plaintext = Buffer.from(JSON.stringify(payloadObj), "utf8");
  const salt = crypto.randomBytes(SALT_BYTES);
  const iv = crypto.randomBytes(IV_BYTES);
  const key = crypto.pbkdf2Sync(password, salt, ITERATIONS, KEY_BYTES, "sha256");

  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  // WebCrypto AES-GCM espera ciphertext || authTag (16 bytes no fim).
  const combined = Buffer.concat([encrypted, authTag]);

  return {
    v: 1,
    kdf: "PBKDF2-SHA256",
    iterations: ITERATIONS,
    cipher: "AES-GCM",
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    ciphertext: combined.toString("base64")
  };
}

function verifyRoundTrip(blob, password) {
  const salt = Buffer.from(blob.salt, "base64");
  const iv = Buffer.from(blob.iv, "base64");
  const combined = Buffer.from(blob.ciphertext, "base64");
  const encrypted = combined.subarray(0, combined.length - 16);
  const authTag = combined.subarray(combined.length - 16);
  const key = crypto.pbkdf2Sync(password, salt, blob.iterations, KEY_BYTES, "sha256");

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return JSON.parse(decrypted.toString("utf8"));
}

async function readInputsFromEnv() {
  const password = process.env.JOGO_CFG_PASSWORD || "";
  if (!password) {
    throw new Error("Variável JOGO_CFG_PASSWORD não definida.");
  }

  const availableRaw = (process.env.JOGO_CFG_DOWNLOAD_AVAILABLE ?? "true").trim().toLowerCase();
  const available = availableRaw !== "false" && availableRaw !== "0" && availableRaw !== "n";
  const url = (process.env.JOGO_CFG_DOWNLOAD_URL || "").trim();
  const version = (process.env.JOGO_CFG_DOWNLOAD_VERSION || "").trim();
  const sizeNum = Number(process.env.JOGO_CFG_DOWNLOAD_SIZE_MB || "0");
  const sizeMB = Number.isFinite(sizeNum) && sizeNum > 0 ? sizeNum : null;
  const kind = (process.env.JOGO_CFG_DOWNLOAD_KIND || "zip").trim() === "installer" ? "installer" : "zip";

  const endpoint = (process.env.JOGO_CFG_UPLOAD_ENDPOINT || "").trim();
  const uploadKey = (process.env.JOGO_CFG_UPLOAD_KEY || "").trim();

  return {
    password,
    payload: {
      download: { available, url, version, sizeMB, kind },
      upload: { endpoint, uploadKey }
    }
  };
}

async function readInputsInteractive() {
  const rl = readline.createInterface({ input, output });
  try {
    console.log("=== Gerador de configuração protegida (js/protected-config.js) ===\n");
    console.log("Os dados abaixo ficam trancados com a senha dos testes.");
    console.log("Nada aparece em texto aberto no código do site.\n");

    const password = (await rl.question("Senha dos testes: ")).trim();
    if (!password) {
      throw new Error("A senha não pode ficar vazia.");
    }
    const confirm = (await rl.question("Digite a senha novamente: ")).trim();
    if (password !== confirm) {
      throw new Error("As senhas não conferem.");
    }

    console.log("\n--- Download do jogo ---");
    const availAns = (await rl.question("Download disponível? [S/n]: ")).trim().toLowerCase();
    const available = availAns !== "n" && availAns !== "nao" && availAns !== "não";
    const url = (await rl.question("Link do arquivo no Google Drive: ")).trim();
    const version = (await rl.question("Versão (ex.: 2026-12-09): ")).trim();
    const sizeStr = (await rl.question("Tamanho em MB (ex.: 425): ")).trim();
    const sizeNum = Number(sizeStr.replace(",", "."));
    const sizeMB = Number.isFinite(sizeNum) && sizeNum > 0 ? sizeNum : null;
    const kindAns = (await rl.question("Tipo (zip ou installer) [zip]: ")).trim().toLowerCase();
    const kind = kindAns === "installer" ? "installer" : "zip";

    console.log("\n--- Envio de reports (Google Apps Script) ---");
    const endpoint = (await rl.question("Endereço do Web App (https://script.google.com/macros/s/.../exec): ")).trim();
    const uploadKey = (await rl.question("Chave secreta de envio (UPLOAD_KEY): ")).trim();

    return {
      password,
      payload: {
        download: { available, url, version, sizeMB, kind },
        upload: { endpoint, uploadKey }
      }
    };
  } finally {
    rl.close();
  }
}

async function main() {
  const useEnv = process.argv.includes("--env");
  const { password, payload } = useEnv
    ? await readInputsFromEnv()
    : await readInputsInteractive();

  const blob = encryptPayload(payload, password);
  const check = verifyRoundTrip(blob, password);
  if (JSON.stringify(check) !== JSON.stringify(payload)) {
    throw new Error("Falha na verificação interna de descriptografia.");
  }

  const fileContent = [
    "// Configuração protegida por senha (PBKDF2-SHA-256 + AES-256-GCM).",
    "// Gerado por tools/encrypt-config.mjs — não edite à mão.",
    "window.SiteProtectedConfig = " + JSON.stringify(blob, null, 2) + ";",
    ""
  ].join("\n");

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, fileContent, { encoding: "utf8" });
  console.log("\nArquivo atualizado com sucesso: " + outPath);
}

main().catch((err) => {
  console.error("Erro:", err.message || err);
  process.exit(1);
});
