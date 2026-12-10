# Receptor de reports (Google Apps Script)

Este pequeno script roda grátis na sua conta do Google e salva cada report recebido na pasta `projeto-jogo-reports/` do seu Google Drive (que aparece automaticamente no seu PC pelo Google Drive para computador).

Ele recebe reports tanto pelo **site dos testes** (`report.html`) quanto, no futuro, por dentro do próprio jogo (botão **Enviar reports** no menu do Esc).

---

## Como colocar no ar (leva ~2 minutos)

### 1. Criar o projeto no Google Apps Script
1. Entre em [script.google.com](https://script.google.com) com a sua conta do Google.
2. Clique em **Novo projeto**.
3. Dê um nome em cima, por exemplo: `Jogo - Receptor de Reports`.
4. Apague o código vazio que aparece em `Código.gs`, copie **todo** o conteúdo de `apps-script/Code.gs` e cole lá.
5. Clique em **Salvar** (ícone de disquete ou `Ctrl+S`).

### 2. Guardar as duas chaves secretas (nunca no código)
1. No menu da esquerda, clique na engrenagem **Configurações do projeto**.
2. Role até **Propriedades de script** e clique em **Adicionar propriedade de script**.
3. Crie estas duas propriedades:
   - **`UPLOAD_KEY`**: invente um texto longo e aleatório (ex.: 32+ letras e números, como se fosse uma senha bem comprida). Essa chave autoriza o site e o jogo a mandar reports.
   - **`SIGNING_KEY`**: invente outro texto longo e aleatório diferente. Essa é a chave do **selo do jogo** — a mesma chave vai ser usada pelo jogo quando o Claude construir a ferramenta de report (F12).
4. Clique em **Salvar propriedades de script**.
   *(Guarde essas duas chaves num lugar seguro do seu PC, fora do Git, para passar ao Claude quando for ligar no jogo e para colocar na configuração do site.)*

### 3. Publicar como App da Web
1. No canto superior direito, clique em **Implantar** → **Nova implantação**.
2. Clique na engrenagem ao lado de "Selecionar tipo" e escolha **App da Web**.
3. Preencha:
   - **Descrição**: `v1`
   - **Executar como**: **Eu** (sua conta do Google)
   - **Quem pode acessar**: **Qualquer pessoa** *(não se preocupe: sem a `UPLOAD_KEY` e sem o selo do jogo, o script recusa qualquer envio)*.
4. Clique em **Implantar**.
5. O Google vai pedir permissão para o script criar pastas no seu Google Drive e registrar downloads numa planilha do Google Planilhas: clique em **Autorizar acesso**, escolha sua conta → **Avançado** → **Acessar Jogo - Receptor de Reports (não seguro)** → **Permitir**. *(O aviso "não seguro" é normal porque o script é particular da sua conta.)*
6. Copie o **URL do app da Web** (termina com `/exec`).

### 4. Ligar no site dos testes
No terminal, dentro da pasta `jogo-testes`, rode:

```bash
node tools/encrypt-config.mjs
```

Informe a senha dos testes, o link do jogo no Google Drive, o **URL do app da Web** copiado acima e a **`UPLOAD_KEY`**. O script gera o arquivo criptografado `js/protected-config.js` sem expor nada em texto aberto.

> **Dica:** se um dia precisar atualizar o `Code.gs`, vá em **Implantar** → **Gerenciar implantações** → lápis (editar) → escolha **Nova versão** → **Implantar**. Assim o endereço `/exec` não muda.

---

## Como funciona o protocolo de envio (para o site e para o jogo)

Esta seção documenta o contrato exato entre o receptor (`Code.gs`), o site (`js/report.js`) e o futuro cliente em C# dentro do jogo.

### Transporte e CORS
- **Método:** `POST` para o URL `/exec` do Web App.
- **Cabeçalho:** `Content-Type: text/plain;charset=utf-8` (evita preflight `OPTIONS` no navegador, pois o Google Apps Script não responde `OPTIONS`).
- **Redirecionamento:** seguir `302` (`redirect: "follow"`).
- **Resposta:** sempre JSON (`application/json`) com `{ "ok": true, ... }` ou `{ "ok": false, "error": "mensagem em português" }`.

### 1. Enviar parte (`action: "chunk"`)
O cliente compacta o report em um único `.zip` (limite total **200 MB**), divide em partes de ~2 a 4 MB (máximo 15 MB por parte, até 200 partes) e envia cada parte em Base64:

```json
{
  "action": "chunk",
  "uploadKey": "<UPLOAD_KEY>",
  "uploadId": "a1b2c3d4e5f67890",
  "partIndex": 0,
  "totalParts": 3,
  "totalBytes": 5242880,
  "folderName": "report_2026-12-09_14-30-00",
  "testerName": "Apelido opcional",
  "source": "site",
  "dataBase64": "<bytes da parte em base64>"
}
```

- `uploadId`: 8 a 64 caracteres `[a-zA-Z0-9_-]`, único por envio.
- `source`: `"site"` ou `"game"`.
- Reenviar uma parte que falhou (mesmo `uploadId` e mesmo `partIndex`) sobrescreve a parte anterior sem recomeçar do zero.

**Resposta enquanto faltam partes:**
```json
{
  "ok": true,
  "status": "part_received",
  "uploadId": "a1b2c3d4e5f67890",
  "partIndex": 0,
  "receivedParts": 1,
  "totalParts": 3
}
```

**Resposta quando a última parte completa o envio:**
```json
{
  "ok": true,
  "id": "2026-12-09_a1b2c3_1"
}
```
Se o ZIP tinha arquivos extras fora da lista do `report.json`, eles **não são salvos** e vêm listados em `dropped`:
```json
{
  "ok": true,
  "id": "2026-12-09_a1b2c3_1",
  "dropped": ["anotacao_extra.txt"]
}
```

### 2. Consultar partes já recebidas (`action: "status"`)
Útil para retomar um envio interrompido sem reenviar partes que já chegaram:

```json
{
  "action": "status",
  "uploadKey": "<UPLOAD_KEY>",
  "uploadId": "a1b2c3d4e5f67890"
}
```

Resposta:
```json
{
  "ok": true,
  "uploadId": "a1b2c3d4e5f67890",
  "receivedParts": [0, 1]
}
```

### 3. Registrar download do jogo (`action: "download"`)
Quando alguém baixa o jogo em `baixar.html`, o site envia o nome informado pelo testador e a versão:

```json
{
  "action": "download",
  "uploadKey": "<UPLOAD_KEY>",
  "name": "Nome do testador",
  "version": "2026-12-09"
}
```

O script adiciona uma linha na planilha **`projeto-jogo-downloads`** na raiz do Google Drive do Gabriel (cria a planilha sozinho no primeiro uso, com as colunas `Data e hora (America/Sao_Paulo)`, `Nome` e `Versão`). Resposta: `{ "ok": true, "logged": true, "at": "2026-12-09 22:55:00" }`.
O download no site nunca é bloqueado se esse registro falhar; o site guarda uma tentativa pendente no navegador e tenta registrar mais uma vez na próxima visita.

### 4. Regra do selo do jogo (HMAC-SHA-256)
O `report.json` deve conter:
- `files`: lista de objetos `{ "name": "...", "size": 1234, "sha256": "<64 hex minúsculos>" }` com todos os arquivos gerados pelo jogo na pasta (exceto o próprio `report.json`).
- `signature`: HMAC-SHA-256 em **hex minúsculo** (UTF-8), calculado com `SIGNING_KEY` sobre o **JSON canônico** de `files`:
  1. Ordenar `files` por `name` em ordem crescente ordinal/ASCII (`a.name < b.name`).
  2. Serializar cada item com as chaves na ordem exata `name`, `size`, `sha256` (hex minúsculo), sem espaços:
     `[{"name":"actions.txt","size":120,"sha256":"..."},{"name":"clip.mp4","size":4096,"sha256":"..."}]`

Regras aplicadas pelo `Code.gs`:
- Assinatura ausente ou errada → **recusa** o report inteiro e apaga os temporários.
- Qualquer arquivo listado em `files` faltando, com extensão fora de `.json .jpg .png .mp4 .txt`, tamanho diferente ou SHA-256 diferente → **recusa** o report inteiro.
- Qualquer arquivo presente no ZIP que não seja `report.json` nem esteja em `files` → **descarta** (não salva nem solto nem dentro do ZIP final) e informa o nome em `dropped`.
- Onde fica salvo: `projeto-jogo-reports/<YYYY-MM-DD>_<codigo>_<n>/`, contendo os arquivos verificados soltos, o ZIP verificado (`<id>.zip`) e um pequeno `sender.json` com apelido/origem/data.

---

## Launcher dos testers (`action: "launcher"`)

O launcher pergunta ao script qual é a versão atual do jogo. Detalhes do launcher no repositório do jogo, em `docs/launcher.md`.

### Configurar (uma vez)
1. Em **Propriedades de script**, adicione **`LAUNCHER_KEY`** com o valor guardado em `game-reports/secrets/apps-script-keys.txt` (o mesmo que vai embutido no launcher). É uma chave separada da `UPLOAD_KEY`: dá para trocar uma sem mexer na outra.
2. Opcional: **`LAUNCHER_FOLDER`** (padrão `projeto-jogo-testes/launcher`).
3. **Implantar** → **Gerenciar implantações** → lápis → **Nova versão** → **Implantar** (o endereço `/exec` continua o mesmo).

### Pedido
```json
{ "action": "launcher", "launcherKey": "<LAUNCHER_KEY>" }
```

### Resposta
```json
{ "ok": true, "manifest": { "format": 1, "version": "2026-12-10", "exe": "Jogo.exe",
  "files": [ { "path": "Jogo.exe", "size": 123, "sha256": "...", "packedSize": 100, "id": "<id do arquivo no Drive>" } ],
  "launcher": { "version": "1.0.0", "size": 1, "sha256": "...", "packedSize": 1, "id": "..." } } }
```

### Regras
- Lê `channel.json` e entrega a versão **mais nova cujos arquivos já subiram todos** para `blobs/`; enquanto a nova ainda sobe, entrega a anterior.
- Deixa a pasta `blobs/` como **"qualquer pessoa com o link pode ver"** (os arquivos herdam), para o launcher baixar sem login. Os nomes são impressões digitais; sem a lista da versão, ninguém sabe o que baixar.
- Também entrega o id de cada **pacote** (`manifest.packs`): os arquivos pequenos da versão juntos num arquivo só, para a primeira instalação fazer um pedido em vez de centenas. A versão só é entregue quando os pacotes também já subiram.
- Guarda a resposta por 10 minutos (cache do Apps Script).
