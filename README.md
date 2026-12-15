# Aurion Online — primeira versão

## Conteúdo
- `game.html`: jogo original com a primeira integração de salas online.
- `server.js`: servidor WebSocket para salas de até 2 jogadores.
- `package.json`: dependências e comando de inicialização.

## Publicação no Render
1. Envie os três arquivos para a raiz do repositório GitHub `aurion-online` (não envie apenas este ZIP).
2. No Render, crie um serviço **Web Service** conectado ao repositório.
3. Runtime: Node. Build Command: `npm install`. Start Command: `npm start`.
4. Após publicar, abra a URL do serviço.
5. No lobby, um jogador toca em **CRIAR SALA** e compartilha o código; o outro digita o código e toca em **ENTRAR**.

## Estado desta versão
Esta é uma primeira etapa técnica: salas, conexão WebSocket e sincronização de posição/rotação para dois jogadores. Ainda não sincroniza golpes, poderes, dano, vida ou resultados de PvP. Esses sistemas precisam ser integrados e testados separadamente.

O jogo carrega modelos e módulos Three.js por import map/CDN, portanto a primeira abertura exige internet.
