# Identidade visual do ybyra

<p align="center"><img src="../assets/marca/ybyra-banner.png" alt="ybyra: cada pedido, um galho. Um tronco só." width="720"></p>

## Conceito

*Ybyrá* é "árvore, madeira" em tupi. O pau-brasil, a madeira que deu nome ao país, era
*ybyrá-pitanga*, a madeira vermelha.

A ferramenta é, literalmente, uma árvore. Cada pedido vira um **galho** (uma branch, com um
agente próprio). Os galhos crescem em paralelo e se juntam no **tronco** (a branch base),
mas só depois da integração e da sua aprovação. A memória do projeto é a **raiz**: o que
sustenta o crescimento seguinte.

## Símbolo

Uma árvore de três galhos que é, ao mesmo tempo, o desenho de um *merge* no grafo do git.
Os galhos sobem retos, como as linhas de branch num `git log --graph`, e curvam até se
unirem no tronco. As raízes, curtas, são o mesmo gesto invertido.

- **Nós em pau-brasil** nas pontas: os commits de cada tarefa, o trabalho vivo.
- **Três galhos:** agentes em paralelo (o padrão é `max_paralelo = 3`).
- A silhueta lembra o tridente e a letra psi (Ψ). É o lado clássico da marca, na mesma
  família de nomes míticos como Hermes e Odisseu, mas com raiz brasileira.

| Arquivo | Uso |
|---|---|
| `ybyra-simbolo.svg` / `-escuro.svg` | símbolo solto, fundos claros / escuros |
| `ybyra-medalhao.svg` | selo: símbolo em anel de contas, como uma moeda antiga. Capas, banner, adesivos |
| `ybyra-icone.svg` / `.png` (512 px) | avatar, ícone de app, favicon |
| `ybyra-logo.svg` / `-escuro.svg` | logotipo principal: símbolo + nome em versais |
| `ybyra-nome.svg` | só o nome, em versais |
| `ybyra-nome-minusculo.svg` | nome em minúsculas, para contextos de terminal e CLI |
| `ybyra-banner.png` (1280×640) | prévia social do repositório |

Todos os arquivos estão em `assets/marca/`. Os SVGs não usam fontes, só traço, e por isso
renderizam igual em qualquer sistema, no GitHub e no npm.

## Logotipo

**YBYRA** em versais geométricas finas e espaçadas: traço reto, terminações secas. O **Y**
repete o gesto do símbolo (dois galhos que se juntam e descem), então o nome carrega a marca
duas vezes. Na CLI, o comando é sempre minúsculo (`ybyra`, `yy`).

## Cores

| Nome | Hex | Papel |
|---|---|---|
| Tinta | `#1B1A17` | traço, texto |
| Marfim | `#F3EEE4` | papel, fundo claro |
| Pau-brasil | `#B8321F` | acento: nós, destaques, um fio por peça. Nunca em blocos grandes |
| Verde-mata | `#22382B` | fundo do ícone, texto de apoio |
| Cerne | `#E9DCC4` | superfícies secundárias |

## Tipografia de apoio

Para textos que acompanham a marca: **Noto Sans** (livre, cobre acentos do português e do
tupi). Use itálico leve para o lema e versais espaçadas (tracking ~0.3em) para subtítulos.

## Uso

- Deixe em volta da marca uma área livre igual à altura de um nó vermelho.
- Não troque as cores dos nós, não gire o símbolo, não aplique contorno nem sombra.
- Em tamanho mínimo (16 px), use `ybyra-icone`: o símbolo solto perde as raízes.
- Lema: *Cada pedido, um galho. Um tronco só.*
