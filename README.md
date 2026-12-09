<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/caio2203/ybyra-cli/main/assets/marca/ybyra-logo-escuro.svg">
    <img alt="ybyra" src="https://raw.githubusercontent.com/caio2203/ybyra-cli/main/assets/marca/ybyra-logo.svg" width="360">
  </picture>
</p>

<p align="center"><em>Cada pedido, um galho. Um tronco só.</em></p>

<p align="center"><a href="https://caio2203.github.io/ybyra-cli/">Documentação</a></p>

<p align="center">
  <a href="https://github.com/caio2203/ybyra-cli/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/caio2203/ybyra-cli/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Linux e Windows" src="https://img.shields.io/badge/Linux%20e%20Windows-2C1922">
  <img alt="Node 22+" src="https://img.shields.io/badge/node-%E2%89%A5%2022.13-A3173B">
</p>

# ybyra

> *ybyrá*: em tupi, árvore, madeira. O pau-brasil era *ybyrá-pitanga*, a madeira vermelha.
> O ybyra é uma árvore de branches: cada pedido vira um galho, trabalhado por um agente
> próprio, e os galhos se juntam no tronco só quando você aprova. Identidade visual em
> [docs/identidade.md](docs/identidade.md).

Roteador local de tarefas para o dia a dia de desenvolvimento. Você escreve em linguagem
natural; o roteador interpreta, reescreve como instrução técnica e cria **um agente por
tarefa**, cada um em sua própria branch (`rt/<id>-<slug>`) e `git worktree`.

```sh
yy "cria um endpoint de health check"     # nova tarefa → rt/1-cria-endpoint-de-health-check
yy "na verdade, verifica também o banco"  # complemento da tarefa aberta (sem novo agente)
yy ls                                     # tarefas abertas (rodam em paralelo no daemon)
yy logs 1 -f                              # acompanha o agente e responde confirmações
yy show 1 · yy diff 1 · yy brief 1        # detalhes, diff contra a base, brief técnico
yy continuar 1 "texto" · yy cancel 1      # complemento / cancelamento
yy confirmar                              # confirmações pendentes de comandos perigosos
yy integrar --prontas -w                  # integra as prontas: analisa, mescla, resolve, testa
yy aprovar                                # só então a branch base avança (fast-forward)
yy descartar <id> · yy integracoes        # descarta uma integração / lista
yy                                        # modo interativo: pedidos + eventos ao vivo + confirmações
yy custos [--por tarefa|integracao|papel|modelo] [--desde 7d]
yy memoria [busca] · -a "<convenção>" -t convencao · --fixar <id>   # memória do repositório
yy notificacoes on|off                    # liga/desliga as notificações do sistema
yy doctor                                 # verifica node, git, claude, chaves, endpoint local, daemon
yy --nova "<pedido>"                      # cria mesmo que pareça repetir uma tarefa aberta
yy daemon status|stop
yy daemon autostart [--status|--remover]  # inicia o daemon no login (systemd --user / chave Run do usuário)
```

Os agentes rodam num daemon local (`ybyra daemon`), que sobe sozinho na primeira chamada.
O limite de tarefas simultâneas vem de `execucao.max_paralelo` (padrão 3); o excedente espera na fila.

## Uso dentro do Claude Code (plugin)

Com o plugin instalado, toda sessão do Claude Code num repositório git passa a delegar
pedidos de implementação ao ybyra: o próprio Claude interpreta o pedido, escreve o brief e
cria a tarefa, que roda em segundo plano enquanto você continua conversando.

```sh
git clone https://github.com/caio2203/ybyra-cli   # 1. a ferramenta (Node.js ≥ 22.13 e git)
cd ybyra-cli
npm install && npm pack                          # compila e gera ybyra-cli-0.6.2.tgz
npm install -g ./ybyra-cli-0.6.2.tgz
```
Se o npm reclamar de permissão (`EACCES` em `/usr/local/lib/node_modules`), instale na sua
pasta de usuário em vez de usar `sudo`: `npm config set prefix ~/.local` uma vez (com
`~/.local/bin` no `PATH`) e repita o último comando.
```
/plugin marketplace add caio2203/ybyra-cli # 2. no Claude Code
/plugin install ybyra@ybyra
```

Na sessão: "cria um endpoint de health check" vira uma tarefa; "na verdade, valida o banco
também" complementa a mesma tarefa; "como estão as tarefas?" mostra o status. Confirmações de
comandos perigosos são perguntadas diretamente a você. Para desligar a delegação automática,
use `delegar_por_padrao = false` em `[claude_code]` no `config.toml`.

## Requisitos
- Node.js ≥ 22.13 e git ≥ 2.38
- Um executor:
  - `claude-cli` (padrão): Claude Code instalado e logado;
  - `sdk`: `ANTHROPIC_API_KEY` no ambiente ou em `secrets.toml` (permissão 600);
  - `nativo`: endpoint compatível com OpenAI (Ollama, llama.cpp…) em `openai_compat.base_url`.

## Instalação (desenvolvimento)
```sh
npm install && npm run build && npm link   # disponibiliza ybyra e yy
```

## Configuração
`ybyra caminhos` mostra onde ficam os arquivos. `config.toml` é criado na primeira execução
(modelos por complexidade, executor, preços, `merge.auto`…). `detectors.toml` no mesmo
diretório substitui a lista de detectores de stack. Na raiz de um projeto, `.ybyra.toml`
sobrepõe a detecção:

```toml
stack = "go"
ignorar = ["tmp"]
permitidos = ["make gen"]
[comandos]
test = "make test"
[comandos.windows]
test = "go test ./..."
```

## Segurança
- Agentes só leem e escrevem dentro do worktree da tarefa; `.git` é intocável.
- O git de escrita (commit, push, rebase, checkout…) é exclusivo do ybyra.
- Comandos destrutivos (bash e PowerShell) pedem confirmação no terminal.
- Commits usam a sua identidade git e passam pela política em `src/infra/git/commitPolicy.ts`
  (mesma regra do hook `.githooks/commit-msg`).

## Desenvolvimento
```sh
npm test            # vitest
npm run typecheck
npm run audit:commits
```
Decisões de arquitetura: [docs/decisoes.md](docs/decisoes.md).
