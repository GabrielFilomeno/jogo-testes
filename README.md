# Site dos testes

Esta pasta tem o site dos testes de Jogo, em arquivos simples (HTML, CSS e JS).
Não precisa de programa nem de montagem: abra o `index.html` no navegador.
Funciona como está no GitHub Pages e na Vercel.

## Páginas
- `index.html`: início, apresentação do jogo e atalhos principais.
- `testes.html`: visão geral dos dois testes (`encosta-mina.html` e `ruinas-do-canion.html`).
- `combate.html`: novos efeitos visuais em fotos grandes e ajustes de combate.
- `galeria.html`: fotos atuais da Encosta e da Mina e imagens anteriores.
- `controles.html`: guia rápido de teclado e mouse.
- `novidades.html`: histórico de atualizações por data (mais recente primeiro).
- `baixar.html`: requisitos mínimos e botão de download para Windows.

## Como ligar o download
Edite `js/downloads.js`:
coloque `available: true` e preencha `url`, `version` e `sizeMB`.
O botão em `baixar.html` passa a mostrar "Baixar para Windows", a versão e o tamanho.

As imagens são opcionais. Coloque os arquivos `.jpg` na pasta `img`,
com os nomes usados nas páginas. Se faltar alguma, o espaço dela some.
