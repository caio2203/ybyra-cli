# Tarefa #{{id}}: {{titulo}}

## Objetivo
{{objetivo}}

## Contexto relevante
- Repositório: {{repo}}
- Worktree da tarefa (diretório de trabalho): {{worktree}}
- Branch de trabalho: `{{branch}}` (criada a partir de `{{branch_base}}`)
- Stack detectada: {{stack}}
{{contexto_extra}}

{{memoria}}

## Abordagem esperada
- Leia o código existente antes de alterar; siga os padrões e convenções do projeto.
- Faça a menor mudança que cumpra o objetivo, com testes para o comportamento novo.
- Complexidade estimada: {{complexidade}}.

## Restrições
- Trabalhe somente neste worktree e nesta branch; não faça commit, merge, push nem rebase.
- Não altere a branch base nem branches de outras tarefas.
{{restricoes_extra}}

## Comandos do projeto
- Dependências (o worktree nasce sem elas): {{cmd_preparar}}
- Build: {{cmd_build}}
- Testes: {{cmd_test}}
- Lint: {{cmd_lint}}

## Formato de saída
JSON com: concluida, resumo, arquivos, decisoes, riscos, testes
{executados, passaram, comando, saida_resumida}, mensagem_commit (Conventional Commits,
em português), aprendizados (convenções e fatos do projeto que você descobriu e que valem
para as próximas tarefas: como rodar testes, padrões de código, armadilhas; só o que não é
óbvio) e, se precisar de esclarecimento, pergunta.

## Critério de conclusão
- O objetivo está implementado e coberto por testes.
- `{{cmd_test}}` passa no worktree.
- O resumo descreve o que mudou, arquivos tocados, decisões e riscos.
