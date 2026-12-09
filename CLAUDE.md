# Convenções do projeto

- Commits pequenos, em português, Conventional Commits. Sem trailers de coautoria, sem
  "Generated with", sem menção a ferramentas de IA (o hook `.githooks/commit-msg` rejeita).
  Ative o hook com `git config core.hooksPath .githooks` (o `npm install` já faz).
- Antes de concluir uma fase: `npm run typecheck && npm test && npm run audit:commits`.
- Decisões relevantes vão em `docs/decisoes.md`.
- Caminhos sempre com `path.join/resolve`; nada de `/` ou `\` fixos. Código deve rodar igual em Linux e Windows.
