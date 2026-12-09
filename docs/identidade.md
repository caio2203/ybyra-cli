# Identidade visual do ybyra

<p align="center"><img src="../assets/marca/ybyra-banner.png" alt="ybyra: cada pedido, um galho. Um tronco só." width="720"></p>

## Filosofia: Tinturaria

O pau-brasil não foi cobiçado pela madeira, mas pelo que havia dentro dela. Cortado e
fervido, o cerne soltava a brasilina, um corante que dava ao tecido europeu do século XVI
um vermelho que ninguém mais tinha. A mesma tora, conforme o mordente, rendia tons
diferentes: com alúmen, um carmim aceso; com ferro, um violeta quase negro. Uma matéria
só, muitos resultados, todos reconhecíveis como da mesma árvore.

É assim que o ybyra trabalha. Um pedido vira um galho, cada galho tem um agente, e todos
voltam ao mesmo tronco. A marca não ilustra essa ideia com engrenagens ou robôs. Ela usa a
cor do corante como superfície e deixa o desenho da árvore fazer o resto.

A cor é o gesto principal. O campo carmim é pleno, sem degradê nem textura, como um pano
que acabou de sair da tina. Sobre ele, a árvore aparece no mesmo carmim, um tom abaixo, e
só se percebe de perto. A única cor que foge da família é o amarelo da flor do pau-brasil,
reservado para os nós, o trabalho vivo de cada galho.

A forma é a de um grafo de merge desenhado como planta: três linhas sobem paralelas, se
curvam e se fundem num tronco reto. Traço de espessura constante, terminações redondas
nos galhos e corte seco no tronco, que é a base e não termina em enfeite. Em tamanho grande,
o símbolo sai pela borda da peça: a árvore é maior que o quadro.

A tipografia é uma voz só, a Bricolage Grotesque. É uma grotesca com algum calor e
irregularidade, longe do neutro de interface. O nome vai em minúsculas, como se digita no
terminal. O texto de apoio é curto e em caixa normal, sem rótulos, sem versais espaçadas e
sem enfeite.

## Peças

Todas ficam em `assets/marca/`. Os SVGs têm os textos convertidos em contorno, então não
dependem de fonte instalada e renderizam igual no GitHub, no npm e em qualquer sistema. O
gerador está em `assets/marca/fonte/gerar.py`.

| Arquivo | Uso |
|---|---|
| `ybyra-logo.svg`, `ybyra-logo-escuro.svg` | logotipo principal, para fundo claro e fundo escuro |
| `ybyra-simbolo.svg`, `ybyra-simbolo-escuro.svg` | símbolo sem o nome |
| `ybyra-nome.svg` | só o nome |
| `ybyra-icone.svg`, `ybyra-icone.png` (512 px) | avatar, ícone de aplicativo, favicon |
| `ybyra-banner.svg`, `ybyra-banner.png` (1280 × 640) | prévia social do repositório |

## Cores

| Nome | Hex | Papel |
|---|---|---|
| Brasilina | `#A3173B` | o corante com alúmen. Campo do banner e do ícone, nós sobre fundo claro |
| Brasilina funda | `#8E1233` | o símbolo tom sobre tom em cima do campo |
| Ferro | `#2C1922` | o corante com ferro. Faz o papel do preto: traço e texto |
| Flor | `#EDB321` | a flor do pau-brasil. Só nos nós, sobre o carmim |
| Linho | `#FBF8F6` | o pano cru. Texto e traço sobre o campo |
| Brasilina clara | `#F0587A` | nós sobre fundo escuro, onde o carmim fica apagado |

## Tipografia

**Bricolage Grotesque** (licença SIL Open Font), em Bold para o nome e em Regular para o
resto. O nome é sempre minúsculo e com o espaçamento um pouco apertado. O texto de apoio
fica em caixa normal.

## Uso

- Ao redor da marca, deixe livre pelo menos a altura de um nó.
- O amarelo só aparece sobre o carmim. Em fundo claro, os nós são carmim; em fundo escuro,
  carmim claro.
- Não gire o símbolo, não aplique contorno, sombra ou degradê, não troque a fonte do nome.
- Abaixo de 32 px, use o ícone: o símbolo solto fica fino demais.
- Lema: *Cada pedido, um galho. Um tronco só.*
