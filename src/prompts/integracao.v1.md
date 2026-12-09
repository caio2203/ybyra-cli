# Integração #{{id}}: {{etapa}}

Você é a sessão principal de integração. Está no worktree da branch `{{branch}}`, criada a
partir de `{{base}}`, onde o sistema está mesclando branches de tarefas feitas por agentes
diferentes, em paralelo. O sistema faz todos os commits e merges: você só edita arquivos e
roda comandos de verificação.

## Tarefas na integração (na ordem de merge)
{{tarefas}}

## Análise prévia (simulação de merges e conflitos lógicos)
{{analise}}

## O que fazer agora
{{instrucoes}}

## Regras
- Preserve a intenção de TODAS as tarefas. Não descarte o trabalho de nenhuma delas.
- Ajustes pequenos e mecânicos (nomes duplicados, imports, ordem de migrations, testes que
  precisam refletir as duas mudanças juntas, rotas duplicadas) você resolve aqui.
- Se o ajuste for grande ou mudar a intenção de uma tarefa, NÃO reescreva o trabalho dela:
  devolva a tarefa ao agente original, preenchendo "devolver" com o taskId e instruções claras.
- Rode os comandos do projeto para verificar (build: {{cmd_build}} · testes: {{cmd_test}} · lint: {{cmd_lint}}).
- Em "criterios", avalie se cada tarefa ainda cumpre seu critério de conclusão.
- "mensagem_commit": Conventional Commits em português descrevendo o ajuste
  (ex.: "fix(integracao): renomeia handler duplicado entre #1 e #2"). Sem menções a
  ferramentas de IA, coautoria ou trailers.
- "concluida": true quando terminou (mesmo que devolva tarefas); false só se não conseguiu.
