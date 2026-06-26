# Contribuição

O AraTalk mantém `main` como linha pública revisada. Mudanças novas devem chegar por branch temática, com histórico revisado antes do merge.

## Fluxo recomendado

1. Crie uma branch específica a partir de `main`.
2. Trabalhe em um assunto coeso por branch.
3. Escreva commits claros, em português brasileiro, com inicial maiúscula e acentuação preservada.
4. Reorganize localmente a branch antes de abrir o PR, se o percurso tiver ficado ruidoso.
5. Execute `npm run typecheck`, `npm run verify:reconstruction` e `npm run build`.
6. Atualize `README.md` e `docs/` quando a mudança alterar comportamento, fluxo ou documentação pública.
7. Abra um PR com descrição objetiva, impacto visível e validações executadas.

## Regras do histórico público

- `main` deve permanecer linear, legível e intencional.
- Prefira rebase ou squash quando isso produzir histórico mais claro do que merges de percurso.
- Não publique commits de depuração, reversões acidentais, mensagens automáticas ou descrições operacionais internas.
- Se uma branch intermediária ficou desorganizada, reorganize-a antes do merge.

## Linguagem e documentação

- Preserve acentuação, caracteres especiais e codificação UTF-8.
- Prefira vocabulário técnico claro, sem jargão desnecessário.
- Em documentação pública, descreva o produto, o comportamento do app e seus objetivos.
- Evite comentários sobre processo editorial ou ferramentas de apoio à escrita.
