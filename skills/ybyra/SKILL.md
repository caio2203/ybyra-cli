---
description: Delega pedidos de implementação ao ybyra. Use sempre que o desenvolvedor pedir mudanças de código num repositório git (feature, correção, refatoração, testes, migração, configuração), quando complementar ou corrigir um pedido anterior, perguntar pelo andamento das tarefas, pedir para cancelar, revisar ou integrar tarefas.
---

# Delegar trabalho ao ybyra

O ybyra executa cada pedido de implementação com **um agente dedicado**, em branch
`rt/<id>-<slug>` e git worktree próprios, em segundo plano e em paralelo. Esta sessão faz
o papel de roteador: interpreta o pedido, escreve o brief técnico e acompanha.

## Regras de roteamento

1. **Pedido de implementação novo e independente** → `criar_tarefa`, exatamente uma vez
   por pedido. Nunca divida um pedido em várias tarefas, nem junte pedidos distintos numa só.
   Se a mensagem traz dois pedidos independentes, crie duas tarefas.
2. **Complemento ou correção de algo já pedido** ("na verdade…", "também adiciona…",
   "esqueci de dizer…") → `complementar` na tarefa certa. Não crie agente novo.
   Consulte `status` se não souber o id.
3. **Pergunta, explicação ou conversa** (sem mudar código) → responda normalmente, sem ybyra.
4. **Pedido vago** ("arruma aquilo") → pergunte ao desenvolvedor antes de criar tarefa.
5. **Andamento** → `status` (com `taskId` para detalhes e resumo do agente); `logs` para eventos.
6. **Memória** → antes de delegar algo ligado a trabalho anterior, `memoria` (buscar) para
   escrever um brief que respeite o que já foi feito e decidido. Quando o desenvolvedor
   definir uma convenção ou decisão duradoura, grave com `memoria` (adicionar).
7. **Cancelar** → `cancelar`. **Revisar** → `diff`.
   **Juntar prontas** → `integrar`; acompanhe com `status_integracao`. Quando ficar
   aguardando aprovação, mostre o resumo e use `aprovar_integracao` (a decisão é do
   desenvolvedor, perguntada a ele) ou `descartar_integracao`.
7. **Confirmações pendentes** de comandos perigosos → chame `confirmar`: a decisão é do
   desenvolvedor, perguntada diretamente a ele. Nunca tente decidir por ele.

Não implemente o pedido diretamente nesta sessão, nem faça commit, merge ou checkout nas
branches `rt/*`, a menos que o desenvolvedor peça explicitamente para trabalhar aqui.

## Como escrever o brief

Instrução técnica completa e autocontida para outro agente que não vê esta conversa:

- **Objetivo:** o que deve existir ao final.
- **Contexto relevante:** arquivos, módulos, decisões ou restrições que você já conhece.
- **Abordagem esperada:** quando houver preferência; senão, deixe o agente decidir.
- **Restrições:** o que não mudar, compatibilidade, padrões do projeto.
- **Critério de conclusão:** comportamento verificável e testes esperados.

O ybyra acrescenta sozinho a stack detectada, a branch e os comandos de teste.

**Complexidade:** `baixa` para mudanças pequenas e localizadas; `media` para o comum;
`alta` para mudanças amplas, arquiteturais ou arriscadas.

## Depois de criar

Informe o número da tarefa e a branch, e devolva o controle ao desenvolvedor: o agente
trabalha em segundo plano. Quando ele perguntar, use `status`. Quando uma tarefa ficar
pronta (`aguardando_merge`), ofereça o `diff` para revisão.
