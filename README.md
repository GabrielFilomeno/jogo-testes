# Site dos testes

Esta pasta tem o site dos testes de Jogo, em arquivos simples (HTML, CSS e JS).
Não precisa de programa nem de montagem para navegar nas páginas abertas: abra o `index.html` no navegador ou publique direto no GitHub Pages.
*(Para testar a senha localmente, abra por um servidor local em `http://localhost` ou `http://127.0.0.1`, pois a criptografia WebCrypto exige `https://` ou `localhost`.)*

## Páginas
- `index.html`: início, apresentação do jogo e atalhos principais.
- `testes.html`: visão geral dos dois testes (`encosta-mina.html` e `ruinas-do-canion.html`).
- `combate.html`: novos efeitos visuais em fotos grandes e ajustes de combate.
- `galeria.html`: fotos atuais da Encosta e da Mina e imagens anteriores.
- `controles.html`: guia rápido de teclado e mouse (incluindo o atalho `F12` para reports).
- `novidades.html`: histórico de atualizações por data (mais recente primeiro).
- `report.html`: área protegida por senha para enviar pastas de report (arrastando ou escolhendo a pasta ou um `.zip`).
- `baixar.html`: área protegida por senha (pede também o nome do testador) com requisitos mínimos, registro de download e botão de download para Windows.

## Configuração protegida por senha (`js/protected-config.js`)
O link do download do jogo, o endereço do script de envio de reports e a chave secreta de envio **nunca ficam em texto aberto** no repositório. Tudo fica criptografado em `js/protected-config.js` com a senha dos testes (PBKDF2-SHA-256 com 200.000 iterações + AES-GCM).

Para atualizar o link de download, a versão, o endereço do Apps Script ou trocar a senha, rode no terminal (precisa de Node.js):

```bash
node tools/encrypt-config.mjs
```

O script pergunta a senha e os dados (link no Google Drive, versão, tamanho em MB, endereço `/exec` do Apps Script e `UPLOAD_KEY`) e reescreve `js/protected-config.js` já criptografado.

## Receptor de reports (`apps-script/`)
Como o GitHub Pages só entrega arquivos estáticos, os reports enviados por `report.html` (e, futuramente, por dentro do próprio jogo) são recebidos por um Google Apps Script que salva tudo em `projeto-jogo-reports/` no Google Drive do Gabriel:
- `apps-script/Code.gs`: código do receptor (envio em partes de até 200 MB, conferência da chave de envio, conferência do selo HMAC-SHA-256 e dos hashes SHA-256, descarte de arquivos extras, e registro de quem baixou o jogo na planilha `projeto-jogo-downloads`).
- `apps-script/README.md`: passo a passo de ~2 minutos para publicar o script na conta do Google e a especificação do protocolo de envio em partes.

## Bibliotecas locais (`js/vendor/`)
- `js/vendor/jszip.min.js` (JSZip 3.10.1, licença MIT em `js/vendor/JSZIP-LICENSE.txt`): usado localmente no navegador para ler e compactar pastas de report sem depender de CDN externa.

As imagens são opcionais. Coloque os arquivos `.jpg` na pasta `img`,
com os nomes usados nas páginas. Se faltar alguma, o espaço dela some.
