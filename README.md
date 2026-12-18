# mcp-voice (fork pt-BR do mcp-voice-hooks)

Conversa por voz com o Claude Code. Você fala no Chrome, o texto chega ao
terminal do Claude como se você tivesse digitado, e o Claude responde em voz alta.

Este é um fork local do projeto
[johnmatthewtennant/mcp-voice-hooks](https://github.com/johnmatthewtennant/mcp-voice-hooks).
O README original (em inglês) está em [docs/README.upstream.md](docs/README.upstream.md).

Este README descreve o que o código faz hoje, lido diretamente de `src/`,
`public/`, `bin/` e `plugin/`. Onde algo não está claro no código, isso é dito.

## Sumário

- [O que é](#o-que-é)
- [O que este fork adiciona](#o-que-este-fork-adiciona)
- [Arquitetura](#arquitetura)
- [O caminho de uma fala](#o-caminho-de-uma-fala)
- [Componentes](#componentes)
- [Instalação e uso local](#instalação-e-uso-local)
- [Variáveis de ambiente](#variáveis-de-ambiente)
- [HTTPS e outros dispositivos](#https-e-outros-dispositivos)
- [Desenvolvimento](#desenvolvimento)
- [Limitações conhecidas](#limitações-conhecidas)
- [Problemas conhecidos e próximos passos](#problemas-conhecidos-e-próximos-passos)
- [Segurança e arquivos que não devem ir ao repositório](#segurança-e-arquivos-que-não-devem-ir-ao-repositório)
- [Créditos e licença](#créditos-e-licença)

## O que é

Quatro peças trabalham juntas:

1. Uma página web (Chrome) que captura o microfone e mostra a conversa.
2. Um servidor Node (Express) que guarda a fila de falas e o estado das sessões.
3. Um servidor MCP (via stdio) que expõe ao Claude uma única ferramenta, `speak`.
4. Hooks do Claude Code que consultam o servidor com `curl` e injetam as falas
   no contexto do Claude.

A fala do usuário não é enviada ao Claude por uma ferramenta. Ela entra pela
resposta de um hook (o Claude é "bloqueado" com a fala como motivo) ou pela
saída de um processo em segundo plano (o waiter, veja abaixo).

## O que este fork adiciona

Resumo dos commits `local: ...` em `local/pt-br` sobre o upstream (`master`).
São 31 commits. Agrupados por tema:

**Idioma e visual**
- Reconhecimento de voz em pt-BR e página toda em português (Pendente, Entregue, Respondida).
- Visual modernizado, tema claro/escuro, contraste AA nos dois temas.
- Página ocupa 100% da janela, barra compacta com ícones, pílula de estado flutuante.
- Markdown renderizado nas mensagens, com botões de copiar e marcação do que não é lido.

**Sessões e sidebar**
- Barra lateral recolhível (Cmd+B) com sessões por nome de projeto, ponto de status
  em 3 níveis (waiter, só servidor, inativa), prévia da última mensagem, hora relativa,
  filtro (Cmd+K) e identificação do servidor no rodapé.
- A sessão "default" vazia deixa de aparecer; a fila dela migra para a sessão real.

**Waiter em segundo plano**
- `bin/wait-voice.sh`: processo em segundo plano que acorda o Claude ocioso quando você fala.
- Aviso quando há chamada sem waiter, com ação "Chamar o Claude".
- Em chamada sem waiter, o Stop bloqueia só uma vez por turno.

**Chamada contínua**
- Mutar e chamada bilateral no lugar do botão de microfone (`/api/call`).
- Estado "ouvindo" inequívoco: barras de nível, cores por estado, título e favicon da aba.
- Cronômetro do turno na pílula (Pensando 00:12) e botão Interromper só em Falando.

**Consumo e custo**
- Histórico de consumo de tokens por turno e painel "Consumo" (`/api/usage`).
- Anel do limite de 5h no botão Consumo, com alertas em 80% e 95%.
- Limite de 5h obtido pela barra de status do Claude Code (`bin/statusline.sh`).
- Custo da voz por turno.

**Mensagens e anexos**
- Mensagem única com `text` (Markdown completo) e `spokenText` (só a prosa, que é lida).
- Anexos do chat (colar/arrastar), enviados ao servidor e citados na fala como `[anexo: caminho]`.
- Botão "Texto do terminal" com modal em Markdown.
- Atalhos de teclado.

**Robustez e diagnóstico**
- `GET /api/health` com versão, pid, portas, início e uptime.
- O estado "pensando" fantasma expira após 90 s sem hooks da sessão.
- Iniciar o waiter ou ler a saída dele não conta como uso de ferramenta.
- O plugin local aponta para esta cópia.

Fora o que é dos commits `local:`, o servidor herda do upstream a proteção por
origem (`src/origin-guard.ts`), o HTTPS automático e o reconhecimento de voz
no servidor via Swift.

## Arquitetura

```mermaid
flowchart LR
  subgraph NAV["Navegador (Chrome)"]
    UI["Página public/index.html + app.js"]
    SR["Web Speech API (pt-BR)"]
    CAP["Captura de áudio (AudioWorklet)"]
    TTSB["speechSynthesis (reler mensagem)"]
  end

  subgraph SRV["Servidor Node (unified-server.ts)"]
    HTTP["HTTP 5111 / HTTPS 5112"]
    SSE["SSE /api/tts-events"]
    WS["WebSocket /ws/audio"]
    Q["Fila de falas por sessão"]
    WAIT["/api/wait-utterance"]
    SAY["Fila TTS: say -o WAV"]
    SWIFT["speech-recognizer (Swift, opcional)"]
  end

  subgraph CC["Claude Code"]
    MCP["Servidor MCP voice-hooks (stdio)<br/>ferramenta speak"]
    HOOKS["Hooks Stop / PreToolUse / PostToolUse<br/>(curl)"]
    WV["bin/wait-voice.sh (background)"]
    TERM["Terminal do Claude"]
  end

  SR -->|"texto final: POST /api/potential-utterances"| HTTP
  CAP -->|"PCM binário"| WS
  WS --> SWIFT
  SWIFT -->|"transcrição"| Q
  HTTP --> Q
  UI <-->|"eventos"| SSE
  WS -->|"áudio TTS (PCM)"| UI
  UI --> TTSB

  HOOKS -->|"POST /api/hooks/*"| HTTP
  Q -->|"entrega como motivo do bloqueio"| HOOKS
  HOOKS --> TERM
  WV -->|"long-poll"| WAIT
  WAIT --> Q
  WV -->|"ao sair, acorda"| TERM

  TERM -->|"chama speak"| MCP
  MCP -->|"POST /api/speak"| HTTP
  HTTP --> SAY
  SAY --> WS
  HTTP --> SSE
```

Pontos importantes:

- Só o servidor Node guarda estado. Hooks e waiter são clientes `curl`.
- O servidor MCP é o mesmo processo Node, iniciado com `--mcp-managed`. Se a porta
  5111 já estiver ocupada por outra instância, este processo vira só uma "casca"
  MCP que repassa o `speak` para a instância que já está rodando.
- Há dois caminhos de reconhecimento de voz: o do navegador (Web Speech API,
  `lang = 'pt-BR'`) e o do servidor (binário Swift). Veja [Reconhecimento no servidor](#reconhecimento-de-voz-no-servidor-swift).

## O caminho de uma fala

Ida (você fala) e volta (Claude responde):

```mermaid
sequenceDiagram
  autonumber
  actor U as Usuário
  participant B as Chrome (app.js)
  participant S as Servidor Node
  participant H as Hooks (curl)
  participant W as wait-voice.sh
  participant C as Claude Code
  participant M as MCP speak

  U->>B: fala no microfone
  B->>S: POST /api/potential-utterances (texto final)
  S->>S: fila da sessão: utterance "pending"

  alt Claude está trabalhando
    C->>H: termina uma ferramenta (PostToolUse)
    H->>S: POST /api/hooks/post-tool
    S-->>H: decision block, reason = fala formatada
    H-->>C: fala entra no contexto, utterance "delivered"
  else Claude vai encerrar o turno
    C->>H: Stop
    H->>S: POST /api/hooks/stop
    S-->>H: block com a fala, ou approve
  else Claude está ocioso
    W->>S: GET /api/wait-utterance (long-poll 50 s)
    S-->>W: 200 com a fala formatada
    W-->>C: o comando termina; Claude acorda com a fala como saída
  end

  C->>M: speak(texto)
  M->>S: POST /api/speak
  S->>S: marca utterances "delivered" como "responded"
  S-->>B: SSE: mensagem (texto na tela)
  S->>S: say -o WAV (fila TTS)
  S-->>B: WebSocket: áudio PCM (tts-start ... tts-end)
  B-->>S: tts-ack quando termina de tocar
  B-->>U: voz do Claude
```

Passo a passo:

1. **Captura.** A página usa `webkitSpeechRecognition` (modo "browser") ou envia
   áudio PCM por WebSocket para o servidor (modo "server").
2. **Fila.** O texto final vira uma "utterance" com status `pending` na sessão selecionada.
   Digitar no campo de texto da página usa o mesmo endpoint.
3. **Entrega.** Existem três caminhos:
   - `PostToolUse` (`/api/hooks/post-tool`): se há fala pendente, o servidor responde
     `block` com a fala como `reason`. O Claude a lê como entrada do usuário.
   - `Stop` (`/api/hooks/stop`): igual, na hora de encerrar o turno. Sem fala, aprova.
   - Waiter: veja [Voice waiter](#voice-waiter-binwait-voicesh).
4. **Estados da fala.** `pending` (na fila), `delivered` (entregue ao Claude),
   `responded` (o Claude chamou `speak`). A página mostra "Pendente", "Entregue", "Respondida".
5. **Resposta.** O Claude chama `speak`. O hook `PreToolUse` (`/api/hooks/pre-speak`)
   registra o texto numa lista de permissão; o MCP faz `POST /api/speak`.
6. **Voz.** O servidor extrai só a prosa (`spokenText`, em `src/speakable.ts`),
   renderiza com `say` num WAV e transmite pelo WebSocket. A página toca e
   devolve `tts-ack`.

## Componentes

### Servidor Node

Arquivo principal: `src/unified-server.ts` (compilado para `dist/unified-server.js`).

- Escuta em HTTP `5111` e HTTPS `5112`, por padrão só em `127.0.0.1`.
- Serve a página estática de `public/` (`/` e `/messenger`).
- Guarda sessões, filas, preferências de voz e a máquina de estados de áudio.
- Registra uma linha de partida em `/tmp/mcp-voice-hooks.log`, com o hash do git.

Módulos auxiliares em `src/`:

| Arquivo | Papel |
|---|---|
| `waiters.ts` | Registro de waiters, decisão do Stop, `GET /api/wait-utterance` |
| `call-state.ts` | Estado de chamada por sessão, `/api/call` |
| `hook-activity.ts` | Expira o estado "pensando" após 90 s sem hooks |
| `session-view.ts` | Lista de sessões para a sidebar, rótulos únicos, prévia |
| `usage.ts` | Lê o transcript a cada Stop e calcula consumo e texto do terminal |
| `statusline.ts` | Guarda o limite de 5h/7d enviado pela barra de status |
| `attachments.ts` | Upload de anexos, `/api/attachments` |
| `speakable.ts` | Decide o que é lido em voz (tira tabela, código, imagem) |
| `speech-recognition.ts` | Processo filho do reconhecedor Swift |
| `origin-guard.ts` | Lista de origens permitidas (HTTP, CORS e WebSocket) |
| `health.ts` | `GET /api/health` |
| `hook-merger.ts` | Mescla/remove hooks nos settings do Claude (modo sem plugin) |

### Endpoints

Conferidos em `src/*.ts`. Os que o usuário final mais usa:

| Endpoint | Para que serve |
|---|---|
| `POST /api/potential-utterances` | Entra uma fala (texto e, opcionalmente, ids de anexos) |
| `GET /api/utterances`, `GET /api/utterances/status` | Lista falas recentes e contagens |
| `DELETE /api/utterances`, `DELETE /api/utterances/:id` | Limpa falas |
| `GET /api/conversation` | Histórico de mensagens (`text`, `spokenText`, `terminalText`, `usage`, `voiceCost`) |
| `POST /api/hooks/stop` | Hook Stop |
| `POST /api/hooks/pre-speak` | Hook PreToolUse da ferramenta speak |
| `POST /api/hooks/post-tool` | Hook PostToolUse das demais ferramentas |
| `GET /api/wait-utterance?session=...&timeout=...` | Long-poll do waiter (200 com fala, 204 sem fala) |
| `POST /api/speak` | Chamado pelo MCP; registra a resposta e dispara o TTS |
| `GET /api/tts-events` | SSE com eventos para a página |
| `GET /ws/audio` (WebSocket) | Áudio do microfone para o servidor e áudio TTS de volta |
| `GET /api/sessions`, `POST /api/active-session` | Sessões e seleção |
| `DELETE /api/sessions/:key` | Exclui a sessão (descarta falas pendentes e encerra o waiter com 410) |
| `GET /api/system-voices` | Vozes do macOS (`say -v '?'`) para o seletor da página |
| `POST /api/hooks/session-start`, `POST /api/hooks/session-end` | Hooks SessionStart (`clear`) e SessionEnd |
| `POST /api/call`, `GET /api/call` | Chamada contínua (heartbeat) |
| `POST /api/voice-active` | Liga/desliga a voz |
| `POST /api/selected-voice` | Voz, velocidade e modo de som de feedback |
| `GET/POST /api/background-voice-enforcement` | Exigir `speak` também em sessões em segundo plano |
| `GET /api/speech-recognition-available` | Se o binário Swift existe |
| `GET /api/usage` | Histórico e agregados de consumo |
| `GET/POST /api/statusline` | Limite de 5h/7d da barra de status |
| `POST /api/attachments`, `GET /api/attachments/:id` | Anexos |
| `GET /api/health` | Versão, pid, portas, início, uptime, modo, nº de sessões |
| `DELETE /api/tts-queue` | Limpa a fila de TTS e interrompe a fala |
| `POST /api/test-voice` | Testa a voz sem efeitos colaterais |

Também existem `/api/dequeue-utterances`, `/api/wait-for-utterances`,
`/api/has-pending-utterances` e `/api/validate-action`, de uso interno/legado.
Para quem for ler o código: vários só existem por compatibilidade com o
upstream; este README não afirma que todos ainda são chamados.

Eventos SSE vistos em `public/app.js`: `connected`, `voice-state`, `speak`,
`tts-clear`, `waitStatus`, `call-status`, `sessions-changed`, `waiter-status`,
`usage-update`, `statusline-update`, `terminal-text`, `session-reset`.

### Navegador (a página)

Arquivos: `public/index.html`, `app.js` (principal), `voice-state.js`,
`session-select.js`, `usage-panel.js`, `attachments.js`, `shortcuts.js`,
`markdown.js`, `icons.js`, `audio-capture-worklet.js`.

- Reconhecimento: `SpeechRecognition`/`webkitSpeechRecognition` com `lang = 'pt-BR'`,
  contínuo e com resultados parciais. Erros fatais (`not-allowed`, `audio-capture`
  etc.) param; os passageiros são retomados.
- Captura para o servidor: `getUserMedia` e um `AudioWorklet` enviam frames PCM
  pelo WebSocket `/ws/audio`.
- Conexão com o servidor: `EventSource` em `/api/tts-events` e WebSocket em `/ws/audio`.
- O servidor aceita um cliente de áudio por vez: uma nova aba substitui a anterior.
- Se não há mais nenhum cliente (SSE ou WS), o servidor desliga a voz.
- Reler uma mensagem usa `speechSynthesis` do navegador (pt-BR). A voz "ao vivo"
  do Claude vem do `say` do servidor, via WebSocket.
- Atalhos (`public/shortcuts.js`): Cmd/Ctrl+Shift+M (microfone), Cmd/Ctrl+K (campo de texto),
  Cmd/Ctrl+B (sidebar), Cmd/Ctrl+. (consumo), Cmd/Ctrl+[ e ] (sessão anterior/próxima),
  Esc (parar a fala, só quando há fala em curso).

Estados mostrados na interface (`public/voice-state.js`):

| Estado | Quando |
|---|---|
| Falando | O servidor está em `speaking` |
| Pensando | O servidor está em `processing` (hook ativo) |
| Chamada mm:ss | Microfone aberto e chamada ativa |
| Ouvindo | Microfone aberto, sem chamada |
| Mutado | Microfone fechado ou silenciado |
| Turno encerrado | O servidor está em `stopped` |

A pílula flutuante só aparece em Falando e Pensando, com o tempo do turno.
O botão "Interromper" só aparece em Falando.

Sidebar: sessões sem servidor/waiter vivo (e fora de chamada) vão para a seção recolhida
"Inativas", com botão "limpar". Cada sessão tem um menu ⋮ com "Excluir sessão" (confirmação
explica o efeito; o terminal do Claude não é fechado). Rótulos repetidos na mesma pasta ganham
os 4 primeiros caracteres do id (`akson · 950f`). Lista as sessões do Claude Code, com nome do projeto (basename do `cwd`;
sem `cwd`, os 8 primeiros caracteres do id), ponto de status, prévia da última
mensagem e selo de chamada. Quando duas sessões têm o mesmo nome o rótulo é
desambiguado (`uniqueLabels`). Trocar de sessão durante uma chamada pede confirmação.

### Hooks do Claude Code

Definidos em `plugin/hooks/hooks.json`. Todos fazem `curl` para o servidor, na porta de
`MCP_VOICE_HOOKS_PORT` (padrão 5111), e imprimem `{}` se o servidor estiver fora.

| Hook | Matcher | Endpoint |
|---|---|---|
| `Stop` | (qualquer) | `/api/hooks/stop` |
| `PreToolUse` | `_voice-hooks__speak$` | `/api/hooks/pre-speak` |
| `PostToolUse` | `^(?!.*_voice-hooks__)` (tudo menos as ferramentas deste MCP) | `/api/hooks/post-tool` |
| `SessionStart` | `clear` | `/api/hooks/session-start` |
| `SessionEnd` | (qualquer) | `/api/hooks/session-end` |

Depois de um `/clear` o Claude Code troca o `session_id`. O hook `SessionStart` (`clear`)
move a seleção, a chamada e a fila da sessão antiga (mesma pasta, a que estava selecionada)
para a nova e remove a antiga; sem isso o `speak` da sessão nova ficava sem áudio.
O `SessionEnd` tira da lista a sessão fechada (exceto `reason: clear`, tratado pelo SessionStart).

Regras principais do servidor (em `handleHookRequest`):

- Fala `pending` na sessão: bloqueia e devolve a fala como motivo (vira `delivered`).
- Com voz ativa e falas `delivered` sem resposta: só deixa o `speak` passar.
- Stop depois de usar ferramentas sem ter chamado `speak`: bloqueia e pede o `speak`.
- Stop com voz ativa e sem waiter: espera por falas (`waitForUtteranceCore`) antes de aprovar.
- Só a sessão selecionada no navegador gera estados e áudio. Sessões em segundo plano
  só guardam texto, e só são obrigadas a falar se a "imposição em segundo plano" estiver ligada.
- Falhas internas liberam (`approve`), para não travar o Claude.

### Servidor MCP e a ferramenta `speak`

- Nome do servidor: `voice-hooks`. Expõe só a ferramenta `speak` (parâmetro `text`).
- Transporte stdio. Só é iniciado com `--mcp-managed`.
- O `speak` faz `POST http://localhost:<porta>/api/speak`. Sucesso devolve texto vazio.
- O servidor também envia `instructions` ao Claude (delegar a agentes, manter turnos
  curtos, como usar o waiter).
- Em `plugin/.mcp.json`, o MCP é iniciado por `node .../bin/cli.js --skip-hooks`.

### Voice waiter (`bin/wait-voice.sh`)

Problema: com o Claude ocioso, nenhum hook roda, então ele não ouviria você.

Solução: no fim do turno, o hook Stop (modo `background`, o padrão) pede ao Claude
que rode `bin/wait-voice.sh <session_id>` com `run_in_background: true`. O script:

1. Faz `GET /api/wait-utterance?session=<id>&timeout=50` em loop (curl com limite de 60 s).
2. `204` (sem fala): repete.
3. `200`: imprime o campo `formatted` e termina. Como era uma tarefa em segundo plano,
   o Claude Code acorda o Claude com essa saída.
4. Servidor fora do ar por mais de 30 s (`WAIT_VOICE_FAIL_SECONDS`): imprime um aviso e sai com código 1.

O servidor conta o waiter como "vivo" enquanto há poll em andamento ou até 8 s
depois do último poll. Sem waiter, o Stop bloqueia uma vez para pedir a
inicialização; se mesmo assim ele não subir, aprova (evita laço infinito).
Num modo `hold` (`MCP_VOICE_HOOKS_WAKE_MODE=hold`) o Stop segura o turno
esperando falas em vez de usar o waiter.

Durante uma chamada ativa, o poll no servidor fica mais rápido (20 ms em vez de 100 ms).

### TTS (voz do Claude)

- Caminho principal: `say -r <velocidade> -o /tmp/mcp-voice-hooks-tts-<id>.wav`
  (WAV PCM 16 bits, 22050 Hz). O servidor usa uma fila serial para não sobrecarregar a CPU.
- O WAV é transmitido em pedaços pelo WebSocket (`tts-start`, áudio, `tts-end`) e o
  navegador devolve `tts-ack`. Se o ack não vem em 30 s, o servidor segue em frente.
- Se não há cliente WebSocket, o texto aparece pela SSE mas não há áudio.
- Velocidade: 50 a 500 palavras por minuto (padrão 200).
- O `say` só existe no macOS. Em outros sistemas este caminho não funciona.
- A voz é escolhida no seletor "Voz do Claude" da página (lista de `say -v '?'`, pt-BR primeiro).
  O servidor guarda `selectedVoice` (`system` ou `system:<nome>`) e passa `-v <nome>` ao `say`,
  só se o nome existir na lista. Sem escolha, vale a voz padrão do sistema.

### Reconhecimento de voz no servidor (Swift)

- `swift/speech-recognizer/` é um executável Swift que usa a API `SpeechTranscriber`
  (exige macOS 26 ou superior, segundo `main.swift`).
- O servidor só o usa se o binário existir em
  `swift/speech-recognizer/.build/release/speech-recognizer`.
  Sem ele, a página usa só o reconhecimento do navegador.
- Entrada: PCM16 little-endian, 16 kHz, mono, pelo stdin. Saída: linhas JSON
  `interim`/`final`.
- O `main.swift` usa o locale `en-US`. Não há suporte a pt-BR neste caminho.
  Para pt-BR, o modo "browser" é o que vale.
- Desative com `--no-transcribe` ou `MCP_VOICE_HOOKS_NO_TRANSCRIBE=true`.
- Não há script de build do Swift em `package.json`. A compilação é manual,
  com o Swift Package Manager dentro de `swift/speech-recognizer`.

### Consumo, limite de 5h e texto do terminal

- A cada hook Stop, o servidor lê o `transcript_path` e calcula tokens do turno
  (entrada, saída, cache). Os registros ficam em `~/.mcp-voice-hooks/usage.jsonl`.
- O painel "Consumo" mostra totais e divisão entre voz e resto.
- `bin/statusline.sh` é um comando de barra de status do Claude Code: envia o JSON
  recebido para `POST /api/statusline` (em segundo plano, 1 s de limite) e imprime
  uma linha com o uso do limite de 5 horas.
- Para usá-lo, configure `statusLine` nas configurações do Claude Code apontando
  para o caminho absoluto de `bin/statusline.sh` da sua cópia.

### Anexos

- `POST /api/attachments` salva o arquivo (máximo 25 MB) em `~/.mcp-voice-hooks/attachments/`.
- A fala citada ao Claude inclui `[anexo: caminho]`.
- Limpeza automática por data de modificação: padrão 24 h (`VOICE_HOOKS_ATTACHMENT_TTL_HOURS`; 0 não apaga).

### Segurança de acesso (`src/origin-guard.ts`)

Os endpoints não têm autenticação e entregam texto ao Claude como se fosse você.
Por isso:

- O servidor escuta só em loopback por padrão.
- Requisições de navegador com `Origin` fora da lista são recusadas com 403
  (HTTP e WebSocket). Requisições sem `Origin` (curl dos hooks) passam.
- Lista padrão: `localhost` e `127.0.0.1` nas portas HTTP e HTTPS. Fora do loopback,
  entram também o hostname da máquina e `hostname.local`.

## Instalação e uso local

Pré-requisitos: macOS, Node.js, Chrome e Claude Code.

1. Compile o projeto:

   ```bash
   cd ~/Documents/mcp-voice-hooks
   npm install
   npm run build
   ```

2. Confira que `plugin/.mcp.json` aponta para o `bin/cli.js` da sua cópia.
   O caminho é `${HOME}/Documents/mcp-voice-hooks/bin/cli.js` (o Claude Code expande
   `${HOME}`), então funciona em qualquer usuário que clone em `~/Documents/mcp-voice-hooks`.
   Se clonou em outro lugar, edite esse caminho. O plugin é copiado para o cache do
   Claude Code, por isso não dá para usar um caminho relativo ao plugin (`../bin/cli.js`).

3. No Claude Code, adicione o marketplace local e instale o plugin:

   ```text
   /plugin marketplace add ~/Documents/mcp-voice-hooks
   /plugin install mcp-voice-hooks-plugin@mcp-voice-hooks-marketplace
   ```

4. Reinicie o Claude Code.

5. Na primeira vez, o servidor abre `http://localhost:5111` no navegador (se nenhum
   cliente se conectar em 3 s). Permita o microfone, ative a voz na página e fale.

### Como verificar

```bash
# Hash do git e porta da última partida do servidor
tail -n 5 /tmp/mcp-voice-hooks.log

# Identidade do servidor que atende a página
curl -s http://localhost:5111/api/health
```

`/api/health` devolve `ok`, `version`, `pid`, `port`, `httpsPort`, `startedAt`,
`uptimeSec`, `mode` (`mcp` ou `standalone`) e `sessions`.

Se o hash do log não for o da sua cópia, o Claude está usando outra instalação
do plugin. O arquivo `/tmp/mcp-voice-hooks.log` só recebe linhas de partida e do
gerador de sons; os logs de depuração dependem de `--debug`.

### Modo sem plugin (herdado do upstream)

`bin/cli.js` sem `--skip-hooks` grava os hooks em `.claude/settings.local.json`
do diretório atual. Os comandos `install-hooks` e `uninstall` fazem a instalação
e a remoção. O caminho principal deste fork é o do plugin. Não testei o modo sem plugin.

## Variáveis de ambiente

Todas conferidas no código.

| Variável | Padrão | Efeito |
|---|---|---|
| `MCP_VOICE_HOOKS_PORT` | `5111` | Porta HTTP. Os hooks e o waiter usam a mesma |
| `MCP_VOICE_HOOKS_HTTPS_PORT` | porta HTTP + 1 | Porta HTTPS |
| `MCP_VOICE_HOOKS_BIND` | `127.0.0.1` | Interface de escuta. Outro valor expõe o servidor à rede |
| `MCP_VOICE_HOOKS_EXTRA_ORIGINS` | vazio | Origens extras permitidas, separadas por vírgula |
| `MCP_VOICE_HOOKS_WAKE_MODE` | `background` | `hold` faz o Stop segurar o turno em vez de usar o waiter |
| `MCP_VOICE_HOOKS_AUTO_OPEN_BROWSER` | `true` | `false` impede de abrir o navegador |
| `MCP_VOICE_HOOKS_NO_TRANSCRIBE` | vazio | `true` desliga o reconhecimento Swift (também `--no-transcribe`) |
| `MCP_VOICE_HOOKS_USAGE_FILE` | `~/.mcp-voice-hooks/usage.jsonl` | Arquivo do histórico de consumo |
| `MCP_VOICE_HOOKS_ATTACHMENTS_DIR` | `~/.mcp-voice-hooks/attachments` | Pasta dos anexos |
| `VOICE_HOOKS_ATTACHMENT_TTL_HOURS` | `24` | Validade dos anexos em horas (0 = nunca apaga) |
| `WAIT_VOICE_FAIL_SECONDS` | `30` | Tempo sem servidor antes de o waiter desistir |

Se mudar a porta, defina a variável no ambiente em que o Claude Code roda, para
que os hooks e o waiter usem a mesma porta. Flags de linha de comando: `--debug`
(`-d`), `--mcp-managed`, `--no-transcribe`, `--skip-hooks`.

## HTTPS e outros dispositivos

O navegador só libera o microfone em contexto seguro. Em `localhost`, o HTTP basta.
Para usar de outro aparelho (celular, por exemplo):

1. Inicie o servidor com a interface aberta, por exemplo
   `MCP_VOICE_HOOKS_BIND=0.0.0.0`. O servidor avisa que agora está exposto na rede.
2. Acesse `https://<hostname-da-maquina>:5112` no outro aparelho.
3. O certificado é autoassinado: o navegador vai pedir confirmação.

Os certificados ficam em `certs/` (`cert.pem` e `key.pem`) e são gerados
automaticamente na primeira subida, com `openssl`, válidos por 365 dias, para o
hostname, `hostname.local`, `localhost` e `127.0.0.1`. Também dá para gerar na mão
com `scripts/generate-certs.sh`.

> A pasta `certs/` está no `.gitignore`. A chave privada **nunca** deve ir para
> o repositório.

Exponha à rede só se você confia nela: quem alcança o servidor consegue injetar
texto numa sessão do Claude que pode editar arquivos e rodar comandos.

## Desenvolvimento

```bash
npm run build        # tsup: gera dist/unified-server.js e dist/hook-merger.js
npm test             # jest
npm run test:watch
npm run dev          # servidor com ts-node (standalone)
npm run dev-debug    # idem, com --debug
npm start            # node dist/unified-server.js
```

- Os testes ficam em `src/__tests__/` (jest + ts-jest + supertest) e cobrem
  servidor, hooks, waiter, chamada, sessões, consumo, anexos, markdown, atalhos e
  comportamento da página.
- A página em `public/` não passa por build: é servida como está.
- Depois de mudar `src/`, rode `npm run build` e reinicie o Claude Code, pois
  `bin/cli.js` e o plugin usam `dist/`.
- O `package.json` tem o hook `prepare` do husky e o script `version`, que
  sincroniza a versão nos arquivos do plugin.
- O `plugin/` e o `dev-marketplace/` (versão de desenvolvimento do upstream, que usa `npm link`)
  existem no repositório; este fork usa o marketplace em `.claude-plugin/`.

## Limitações conhecidas

- Voz do Claude depende do `say` do macOS. Fora do macOS não há áudio do servidor.
- O reconhecimento de voz do navegador exige Chrome (ou compatível) e acesso à rede
  (depende do serviço do navegador). O reconhecimento Swift do servidor está em `en-US`
  e exige macOS 26+.
- Só um cliente de áudio (WebSocket) por vez no servidor.
- Várias sessões do Claude: só a primeira sobe o servidor (porta 5111); as outras são pontes (shims).
  Se a dona cair, um shim assume a porta em até ~5 s (failover), mas as filas em memória se perdem.
  Ainda não há como escolher/ver qual sessão é a dona.
- As filas e sessões ficam em memória: reiniciar o servidor apaga a conversa.
  Só o consumo e os anexos são gravados em disco.
- Muitas peças dependem de o Claude obedecer a instruções (rodar o waiter em
  segundo plano, chamar `speak`). Se ele não obedecer, a voz falha em silêncio.
- O caminho em `plugin/.mcp.json` assume o clone em `~/Documents/mcp-voice-hooks`, e o exemplo
  da barra de status é específico desta máquina.

## Problemas conhecidos e próximos passos

- Escolher/ver qual sessão é a dona do servidor de voz e transferir a porta (issue #5) ainda não existe;
  só há o failover automático. O menu ⋮ também não avisa quando a sessão excluída é a dona.
- Não há arquivo `LICENSE` (veja [Créditos e licença](#créditos-e-licença)).
- Reconhecimento Swift fixo em `en-US` (`swift/speech-recognizer/Sources/SpeechRecognizer/main.swift`).
- Os endpoints legados (`dequeue-utterances`, `wait-for-utterances`,
  `validate-action`, `has-pending-utterances`) podem ser candidatos a remoção. Não verifiquei se algo ainda os usa.
- `plans/` e `docs/plans/` guardam notas de design do upstream, não documentação do que está implementado.

## Segurança e arquivos que não devem ir ao repositório

- `certs/` (chave privada e certificado): já ignorado pelo `.gitignore`. Não remover da lista.
- `.claude/settings.local.json`: ignorado.
- Evite versionar caminhos absolutos da sua máquina (como `/Users/<você>/...`).
- Evite versionar arquivos pessoais ou de teste local (`output.aiff`, `.maestri/`, `.DS_Store`).

## Créditos e licença

Projeto original: [johnmatthewtennant/mcp-voice-hooks](https://github.com/johnmatthewtennant/mcp-voice-hooks).
Quase toda a arquitetura (servidor, hooks, MCP, reconhecimento por Swift, HTTPS)
vem dele. Este fork só adiciona a camada local descrita acima.

O `package.json` declara a licença como `"UNLICENSED"` e **não há arquivo `LICENSE`**
neste repositório. Enquanto o upstream não definir uma licença explícita,
não redistribua este fork sem confirmar com o autor original.
