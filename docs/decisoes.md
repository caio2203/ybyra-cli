# Registro de decisões

Formato: contexto · decisão · alternativas · motivo.

## D-001 — Nome e comando
- **Contexto:** a especificação usava `rt`.
- **Decisão:** pacote `ybyra-cli`, comando `ybyra` com alias `yy`. Dados em `ybyra/` nos diretórios do sistema. Branches continuam `rt/<id>-<slug>` (prefixo configurável em `git.prefixo_branch`).
- **Alternativas:** manter `rt`.
- **Motivo:** escolha do usuário (2026-12-09).

## D-002 — SQLite via `node:sqlite`
- **Contexto:** precisamos de SQLite sem dor de binário nativo no Windows.
- **Decisão:** `node:sqlite` (Node ≥ 22.13) atrás do adaptador `Db` (`src/infra/db/db.ts`). O ExperimentalWarning do Node 22 é suprimido apenas para o SQLite.
- **Alternativas:** `better-sqlite3` (binários pré-compilados, mais maduro), `@libsql/client`.
- **Motivo:** zero dependência nativa; troca para `better-sqlite3` exige mexer só no adaptador. WAL, `busy_timeout` e FKs ligados.

## D-003 — Arquitetura em portas e adaptadores
- **Contexto:** o usuário pediu tecnologias escaláveis para novas features.
- **Decisão:** portas (`ModelProvider`, `AgentExecutor`, `Notifier`, `Shell`), registros por nome em `src/app/contexto.ts`, casos de uso em `src/app/` independentes da CLI e barramento de eventos tipado (`src/app/eventos.ts`).
- **Alternativas:** módulos acoplados à CLI; framework de DI.
- **Motivo:** daemon (fase 2), TUI/MCP (fase 4) e provedores novos plugam sem mudar o núcleo, e sem dependência de framework.

## D-004 — Três executores, Claude Code CLI como padrão
- **Contexto:** o usuário quer usar o Claude Code e também ter SDK e IA local.
- **Decisão:**
  - `claude-cli` (padrão): `claude -p --output-format stream-json --json-schema`, com a política aplicada por hook `PreToolUse` (`ybyra hook pre-tool`). Confirmações voltam ao processo ybyra por IPC local.
  - `sdk`: Claude Agent SDK com chave de API e a mesma política num hook em processo.
  - `nativo`: endpoint compatível com OpenAI (Ollama, llama.cpp…) com ferramentas próprias (ler, listar, buscar, escrever, editar, executar, concluir).
- **Alternativas:** só o SDK (plano original).
- **Motivo:** aproveita a instalação e o login existentes; a política fica num único módulo (`src/app/politica.ts`) para os três.

## D-005 — O agente não faz commit; o sistema faz
- **Contexto:** a regra de commits sem rastro precisa valer para tudo que os agentes produzem.
- **Decisão:** o git de escrita é negado aos agentes (só leitura: status, diff, log, show…). Ao concluir, o agente devolve `mensagem_commit`; o sistema a valida (`commitPolicy.ts`), troca por uma neutra se violar e faz o commit com a identidade git do usuário. Depois audita todos os commits da branch.
- **Alternativas:** deixar o agente commitar e validar depois.
- **Motivo:** ponto único de controle; impede push, rebase, checkout e mudança de config por construção.

## D-006 — Política de comandos (aprovada)
- **Decisão:** comandos perigosos dos dois shells pedem confirmação; o git de escrita é negado; sair do worktree com `cd` é negado; arquivos fora do worktree ou em `.git` são negados; o resto é livre dentro do worktree. Sem stack detectada, build/instalação pedem confirmação (exceto `permitidos` do `.ybyra.toml`). Fora de um TTY, toda confirmação é negada.
- **Motivo:** equilíbrio entre autonomia e segurança, aprovado pelo usuário.

## D-007 — Arquivo de projeto `.ybyra.toml`
- **Decisão:** aceita `.ybyra.toml` e `.rt.toml` (nome da especificação), com `[comandos]`, `[comandos.windows|linux|macos]`, `ignorar`, `permitidos` e `stack`.

## D-008 — Stack da CLI
- **Decisão:** commander (CLI), @clack/prompts (prompts), zod 4 (validação e JSON Schema), smol-toml, pino (logs com redação), vitest, TypeScript 7 (compilador nativo), sem bundler.
- **Alternativas:** oclif, yargs, Ink (fica para o painel da fase 4), tsup.
- **Motivo:** leves, mantidos e multiplataforma.

## D-009 — JSON Schema em draft-07 sem `$schema`
- **Contexto:** o `--json-schema` do Claude Code rejeitou o draft 2020-12 que o zod gera por padrão (achado no teste real).
- **Decisão:** gerar com `target: 'draft-07'` e remover `$schema`.

## D-010 — Worktrees fora do repositório
- **Decisão:** `<dados>/wt/<hash8 do repo>/<id>`.
- **Motivo:** não suja o projeto do usuário e mantém caminhos curtos (MAX_PATH no Windows).

## D-011 — Tarefas órfãs
- **Decisão:** cada execução grava `state/run/tarefa-N/pid`. Na inicialização, uma tarefa `ativa` sem processo vivo vira `falhou`, com o worktree preservado.
- **Motivo:** a especificação pede retomar ou falhar; retomar automaticamente fica para o daemon (fase 2).

## D-012 — Preços padrão
- **Decisão:** a tabela vem no `config.toml` e no schema (USD/MTok): Haiku 5.5 0,10/0,50; Sonnet 5.5 2/10; Opus 5.5 4/20. Os executores Claude informam o custo real, que tem prioridade sobre a tabela.

## D-013 — Daemon como único executor (fase 2)
- **Decisão:** só o `ybyra daemon` roda agentes. A CLI é cliente: escritas (mensagem, complementar, cancelar, confirmar) passam pelo daemon, que sobe sozinho em segundo plano; leituras (`ls`, `show`, `diff`, `custos`, `logs`) vão direto ao SQLite (WAL) e funcionam com o daemon parado.
- **Alternativas:** a CLI executar de forma síncrona (fase 1); vários processos executores com lock.
- **Motivo:** um ponto único de agendamento, cancelamento e confirmação. O controle por pid da fase 1 foi removido.

## D-014 — RPC local com token
- **Decisão:** JSON em linhas sobre socket Unix (`state/ybyra.sock`, 600) ou named pipe (`\\.\pipe\ybyra-<hash do diretório de estado>`). Fallback: `127.0.0.1` em porta aleatória, nunca `0.0.0.0`. Toda requisição leva o token de `state/daemon.json` (600). O protocolo é versionado (`VERSAO_PROTOCOLO`), e os eventos são transmitidos pelo método `assinar`.
- **Alternativas:** HTTP local, gRPC.
- **Motivo:** nativo do Node, sem dependências. O token cobre o fallback TCP, que qualquer usuário local alcançaria.

## D-015 — Fila e complementos
- **Decisão:** coluna `na_fila` (migração 002). `pendente` com `na_fila = 1` espera vaga; `pendente` com `na_fila = 0` espera o desenvolvedor (pergunta do agente). Um complemento para tarefa `ativa` é entregue quando a etapa atual termina, retomando a mesma sessão do agente; para tarefa pronta ou que falhou, ela volta à fila.
- **Alternativas:** injetar mensagens no processo do agente em execução (`--input-format stream-json`).
- **Motivo:** funciona igual nos três executores e não depende de recursos de streaming de entrada.

## D-016 — Recuperação e desligamento
- **Decisão:** ao iniciar, uma tarefa `ativa` com sessão do agente volta para a fila com uma instrução para verificar o worktree e continuar; sem sessão, vira `falhou`. Ao desligar, o daemon interrompe os agentes e devolve as tarefas para a fila.

## D-017 — Confirmações no daemon
- **Decisão:** as confirmações ficam pendentes no daemon (prazo de 15 min, depois nega) e geram notificação. Qualquer cliente responde: `yy confirmar`, `yy ... -w` / `yy logs -f` no terminal, ou a sessão do Claude Code via MCP (fase 2.5).

## D-018 — Plugin do Claude Code (fase 2.5, antecipada a pedido do usuário)
- **Contexto:** o usuário quer que toda sessão do Claude Code delegue tarefas ao ybyra por padrão, e quer distribuir isso.
- **Decisão:** o próprio repositório é plugin e marketplace (`.claude-plugin/plugin.json` + `marketplace.json` com `"source": "./"`). O plugin traz:
  - servidor MCP `ybyra mcp`, com as ferramentas criar_tarefa, complementar, status, cancelar, diff, logs, confirmar e integrar;
  - a skill `ybyra`, com as regras de roteamento;
  - um hook `SessionStart` que injeta a instrução de delegar e as tarefas abertas do repositório;
  - o comando `/ybyra:status`.
- **Alternativas:** só uma instrução em `CLAUDE.md` (não distribuível); hooks `UserPromptSubmit` (intrusivo).
- **Motivo:** distribuição em dois comandos (`/plugin marketplace add`, `/plugin install`). Na sessão, o roteamento é feito pelo Claude, e o roteador barato fica para a CLI.

## D-019 — Confirmações via elicitação MCP
- **Decisão:** a ferramenta `confirmar` pergunta diretamente ao desenvolvedor (elicitação); o modelo não pode decidir. Sem suporte a elicitação, ela não decide e orienta usar `yy confirmar`.
- **Motivo:** a especificação exige confirmação do desenvolvedor para comandos destrutivos.

## D-020 — Lançador do plugin e instalação pelo GitHub
- **Decisão:** `.mcp.json` e o hook chamam `node plugin/ybyra.mjs`, um lançador sem dependências. Ele procura, nesta ordem: `YBYRA_BIN`, `dist/` no plugin e a instalação global do npm (no Windows, resolve o shim `.cmd` para o `.js`). Até a publicação no npm, a instalação é `npm install -g github:caio2203/ybyra-cli`; o script `prepare` compila o projeto.
- **Alternativas:** `npx -y ybyra-cli` (exige o npm publicado e `cmd /c` no Windows); versionar o `dist/`.
- **Motivo:** funciona hoje, nos dois sistemas, sem artefatos compilados no git.

## D-021 — Integração em duas etapas (fase 3)
- **Decisão:**
  - `prepararIntegracao` analisa sem tocar em nenhum diretório de trabalho. Faz o diff de cada branch contra a base, uma simulação *acumulada* com `git merge-tree --write-tree` (commits sintéticos via `commit-tree`, sem refs), as heurísticas de conflito lógico e a detecção de base avançada. Depois cria `rt/integracao-<data>` em worktree próprio.
  - `executarIntegracao` faz os merges `--no-ff`, a resolução, os ajustes, a verificação e a localização do culpado.
- **Motivo:** a análise prévia é barata e determinística. A IA entra apenas onde há conflito real.

## D-022 — Conflitos lógicos por heurística + revisão
- **Decisão:** heurísticas determinísticas sobre os diffs:
  - mesma função/símbolo alterado; mesmo nome definido em dois arquivos do mesmo diretório;
  - mesma rota; migrações com a mesma numeração;
  - mesma chave de configuração; dependência em versões diferentes;
  - mesmo arquivo alterado (aviso).

  Só os achados de severidade "conflito" acionam a sessão de integração para revisão e ajuste.
- **Alternativas:** pedir à IA que procure conflitos lógicos em todo o diff (caro e não reprodutível).
- **Motivo:** custo previsível e testável; a IA corrige o que foi apontado.

## D-023 — Ordem de integração
- **Decisão:** primeiro as tarefas que mexem em dependências e migrações (fundação); depois as que têm menos conflitos; empate pela ordem de criação.

## D-024 — Verificação feita pelo sistema e localização do culpado
- **Decisão:** build, lint e testes são rodados pelo próprio ybyra (não pelo relato do agente). Em caso de falha, ele reexecuta build e testes em cada commit de merge até achar o primeiro que quebra, e testa a branch daquela tarefa isolada:
  - falha isolada → a tarefa é devolvida ao agente original, com a saída do teste;
  - falha só na combinação → uma tentativa de correção na integração; se não resolver, a integração falha apontando a tarefa.

  A base nunca é alterada nesses casos.

## D-025 — Aprovação segura
- **Decisão:** só fast-forward, e só se a base ainda estiver no commit em que a integração começou. Se a base estiver em checkout (por exemplo, no diretório do desenvolvedor), usa `merge --ff-only` lá e recusa se houver alterações locais em arquivos rastreados; senão, `update-ref` com o valor antigo esperado. Na sessão do Claude Code, a aprovação é pedida por elicitação. `merge.auto` aprova sozinho só quando não houve conflito textual, achado de conflito lógico nem commit de ajuste.
- **Alternativas:** merge commit na base quando ela avançou.
- **Motivo:** a especificação prefere fast-forward; se a base avançou, uma nova integração parte da base atual (barato, porque a análise é determinística).

## D-026 — Uma integração aberta por repositório
- **Decisão:** enquanto houver integração `em_andamento` ou `aguardando_aprovacao` no repositório, outra não começa. Na inicialização do daemon, uma integração `em_andamento` interrompida vira `falhou`, e as tarefas voltam a `aguardando_merge`.

## D-027: Modo interativo com readline, sem Ink (fase 4)
- **Decisão:** `yy` sem argumentos abre um prompt (`yy›`).
  - Aceita pedidos em linguagem natural e comandos `/ls`, `/show`, `/logs`, `/diff`, `/cancelar`, `/integrar`, `/aprovar`, `/integracao`, `/custos` e `/detalhes`.
  - Os eventos do daemon (status de tarefas e de integrações) aparecem acima do prompt.
  - Confirmações de comandos perigosos viram a pergunta do próprio prompt (`[s/N]`, padrão negar). Se forem respondidas em outro lugar (outro terminal, sessão do Claude Code), saem da fila.
- **Alternativas:** um painel com Ink/React.
- **Motivo:** zero dependências novas. Funciona igual em terminais do Windows, por SSH e com stdin redirecionado (scripts e testes). O painel continua possível depois, como outro cliente do mesmo RPC.

## D-028: Notificações no WSL
- **Decisão:** no WSL (`WSL_DISTRO_NAME`/`WSL_INTEROP` ou "microsoft" em `/proc/version`), o toast do Windows é enviado via `powershell.exe`. Se ele não existir, cai para `notify-send`. O texto vai escapado como literal do PowerShell, sem XML.
- **Motivo:** no WSL, o `notify-send` costuma não ter um servidor de notificações escutando.

## D-029: Início automático opcional
- **Decisão:** `yy daemon autostart [--status|--remover]`.
  - Linux: unidade `systemd --user` (`~/.config/systemd/user/ybyra.service`, `Restart=on-failure`), que leva `PATH` e `YBYRA_HOME`.
  - Windows: tarefa agendada no logon (`schtasks /SC ONLOGON /RL LIMITED`).
  - Chaves de API não vão para a unidade: os executores por API leem `secrets.toml` (0600) ou o ambiente.
- **Motivo:** o daemon já sobe sozinho sob demanda; o autostart só serve para quem quer as notificações e a fila ativas desde o login. Por isso não é ligado por padrão.

## D-030: Rede de segurança contra tarefas duplicadas (fase 5)
- **Decisão:** quando o roteador classifica um pedido como `nova_tarefa`, uma checagem determinística compara título e pedido com as tarefas abertas **do mesmo repositório**.
  - A comparação usa termos normalizados: sem acentos, sem palavras vazias nem verbos genéricos de tarefa, com o plural simples removido. A medida é o coeficiente de sobreposição.
  - Acima de `roteador.limiar_duplicata` (padrão 0.6; 0 desliga), o pedido vira pergunta, com a sugestão de complementar a tarefa existente.
  - `yy --nova` (ou `/nova` no modo interativo) força a criação.
- **Alternativas:** embeddings (exigiriam um modelo extra); só confiar no roteador.
- **Motivo:** o roteador normalmente acerta (no teste real, ele tratou a repetição como complemento), mas criar tarefa duplicada custa um agente inteiro. A checagem é barata, reproduzível e testável.

## D-031: Provedor local mais robusto
- **Decisão:**
  - `openai_compat.saida_estruturada` aceita `json_schema` (padrão, para Ollama ≥ 0.5, vLLM e LM Studio), `json_object` ou `nenhuma`. Se o servidor recusar `json_schema` (400/422), o provedor cai para `json_object` e lembra disso.
  - Timeout configurável (`timeout_s`) e novas tentativas (`tentativas`) com espera exponencial em erro de rede, 408, 429 e 5xx.
  - O custo de modelos locais sai da tabela `[precos]`, sem ficar fixo em 0. Isso serve para endpoints compatíveis pagos.

## D-032: Relatório de custos e `yy doctor`
- **Decisão:**
  - `yy custos --por dia|modelo|tarefa|integracao|papel [--desde AAAA-MM-DD|Nd]`.
  - `yy doctor` verifica:
    - Node ≥ 22.13 e git ≥ 2.38 (exigido por `merge-tree --write-tree`);
    - o Claude Code CLI, se algum papel usa `claude-cli`;
    - `ANTHROPIC_API_KEY`, se usa `anthropic`/`sdk`;
    - se o endpoint local responde e tem o modelo configurado;
    - a permissão do `secrets.toml` e o estado do daemon.

    Sai com código 1 se houver erro.

## D-033 — Memória persistente compartilhada entre agentes e orquestrador
- **Problema:** cada agente trabalhava isolado. O orquestrador (roteador) só via as tarefas *abertas*, com título e brief cortados. Resumo, decisões e riscos de uma tarefa encerrada nunca voltavam ao contexto, e cada agente redescobria as convenções do projeto.
- **Decisão:** tabela `memoria` (migração v4), por repositório, com tipos `tarefa`, `decisao`, `convencao`, `aprendizado` e `nota`.
  - **Gravação automática:**
    - quando um agente conclui: o que a tarefa fez (resumo + arquivos), as decisões e os `aprendizados`. `aprendizados` é um campo novo e opcional no resumo do agente, para as convenções não óbvias que ele descobriu;
    - quando uma integração termina: conflitos e como foram resolvidos, ajustes, conflitos lógicos e falhas com a causa.
  - **Gravação manual:** `yy memoria -a`, `/lembrar` e a ferramenta MCP `memoria`. Itens podem ser fixados.
  - **Leitura pelo orquestrador:** o roteador (prompt v2) recebe `memoria_projeto` e os `arquivos` que cada tarefa aberta está alterando. Com isso ele resolve referências vagas, prefere complementar quando o pedido mexe nos mesmos arquivos e objetivo, e marca `relacionadas` em tarefas novas.
  - **Leitura pelos agentes:** o brief (v2) traz a memória relevante, o resumo das tarefas relacionadas e os arquivos que as tarefas paralelas estão alterando, para reduzir conflitos na integração.
  - **Sessão do Claude Code:** recebe fixadas, convenções e as últimas tarefas no início.
- **Recuperação:** fixadas e convenções sempre entram; o resto vem por termos em comum com o pedido, mais um bônus de recência. O limite é configurável (`[memoria]`), para manter o custo do roteador previsível. Cada item mostra a situação da tarefa de origem ("já integrada na base", "pronta, ainda não integrada"…). Itens quase iguais não são regravados.
- **Alternativas:** embeddings ou busca vetorial (exigiriam um modelo extra e mais dependências); despejar todo o histórico no prompt (custo crescente).
- **Teste real:** o pedido "faz a raiz cúbica do mesmo jeito daquela que acabou de ficar pronta" virou uma tarefa nova relacionada à #4, com um brief que herdou as convenções e apontou que a raiz cúbica não deve rejeitar negativos.

## D-034 — Rede de duplicatas não contesta tarefas citadas em `relacionadas`
- **Decisão:** se o orquestrador cita uma tarefa aberta em `relacionadas`, ele já a considerou e a julgou distinta, então a checagem determinística (D-030) a ignora. Além disso, "teste/função/arquivo" deixam de contar como termos distintivos.
- **Motivo:** falso positivo no teste real ("raiz cúbica" × "raiz quadrada", ambos "em math.js com teste").

## D-035: Autostart no Windows pela chave Run do usuário
- **Decisão:** `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` com `node cli daemon start`, que sobe o daemon escondido e sai. Substitui `schtasks /SC ONLOGON`.
- **Motivo:** tarefas agendadas com gatilho de logon exigem administrador num Windows comum, e para o usuário normal `yy daemon autostart` falharia com "Acesso negado". A chave Run do usuário não exige administrador. O custo é uma janela de console que pisca no login.
- **Verificação:** `test/autostart.real.test.ts` (ligado com `YBYRA_TESTE_AUTOSTART=1`) instala com nome e `YBYRA_HOME` descartáveis, sobe o daemon pelo mecanismo do sistema, confere que ele responde e remove tudo. Roda no Windows do CI; no Linux foi rodado contra o `systemd --user` real. `YBYRA_SERVICO` dá outro nome ao serviço, para rodar mais de uma instância.

## D-036: Correções da auditoria
- O git de escrita escondido em `bash -c`, `eval` e subshells é negado: a busca é feita no texto inteiro do comando.
- Uma falha na preparação de uma integração não deixa mais o repositório bloqueado. Dois pedidos simultâneos de integração são serializados.
- O socket de confirmações por tarefa (`ipc.ts`) **continua separado** do RPC do daemon. O hook herda o ambiente do agente, e o token do daemon permitiria ao agente aprovar a si mesmo.

## D-037: Instalação pelo clone enquanto o npm não sai
- **Decisão:** até o pacote ser publicado no npm, a instalação documentada é clonar o repositório, rodar `npm install && npm pack` e instalar o `.tgz` gerado com `npm install -g`. Isso substitui a instalação pelo GitHub de D-020, que falhava porque, em modo global, o npm não compila uma dependência git (`tsc` não encontrado). O lançador do plugin e o README indicam esse caminho.
- **Pendente:** publicar no npm (`npm install -g ybyra-cli`). A conta foi criada, mas está suspensa temporariamente depois da ativação do 2FA.

## D-038: Dependências no worktree e culpa na integração
- **Problema:** worktrees nascem sem `node_modules`. A verificação da integração falhava (`tsc: command not found`) em qualquer projeto Node, a busca pela causa culpava a tarefa e o relatório não mostrava a saída.
- **Decisão:** os detectores ganham o comando `preparar` (por lockfile: `npm ci`, `pnpm install --frozen-lockfile`, `yarn install --frozen-lockfile`, `bun install --frozen-lockfile`; sem lockfile, `npm install --no-package-lock`), configurável em `.ybyra.toml`. A verificação roda `preparar` antes de build, lint e testes; o brief e o prompt de integração o informam ao agente. Antes de culpar uma tarefa, a integração verifica a base sozinha; se a base falha, a falha é do ambiente ou da base e nenhuma tarefa é devolvida. O relatório inclui o final da saída de cada etapa que falhou.
- **Alternativa descartada:** ligar o `node_modules` do repositório principal ao worktree (link simbólico ou junction). É instantâneo, mas um `npm install` no worktree alteraria as dependências do diretório do desenvolvedor, e não acompanha tarefas que mudam dependências.
- **Custo:** cada verificação instala as dependências (com o cache do npm, segundos). Na busca pela causa, uma instalação por commit verificado.
