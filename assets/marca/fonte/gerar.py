"""Identidade do ybyra, v2 ("Tinturaria"). Textos convertidos em contorno: SVG sem dependência de fonte.
uso: venv/bin/python gerar.py <pasta-de-fontes> <saida>"""
import os, sys
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

FONTES, SAIDA = sys.argv[1], sys.argv[2]
os.makedirs(SAIDA, exist_ok=True)

BRASILINA = '#A3173B'  # corante do pau-brasil com alúmen: o carmim
FERRO = '#2C1922'      # o mesmo corante com ferro: violeta-escuro, faz as vezes de preto
FLOR = '#EDB321'       # flor do pau-brasil
LINHO = '#FBF8F6'      # linho cru
TOM = '#8E1233'        # brasilina um tom abaixo, para o símbolo sobre o campo
CLARO = '#F0587A'      # brasilina clareada, para nós sobre fundo escuro

def texto(arquivo, s, tamanho, x=0, y=0, track=0):
    """Contorno de `s` com a linha de base em y. Retorna (d, largura)."""
    f = TTFont(os.path.join(FONTES, arquivo))
    gs, cmap, upm = f.getGlyphSet(), f.getBestCmap(), f['head'].unitsPerEm
    k = tamanho / upm
    pen = SVGPathPen(gs)
    cx = 0.0
    for ch in s:
        g = cmap[ord(ch)]
        gs[g].draw(TransformPen(pen, (k, 0, 0, -k, x + cx, y)))
        cx += gs[g].width * k + track
    return pen.getCommands(), cx - track

# ---------- símbolo: três galhos (tarefas em paralelo) que se fundem no tronco, como um merge ----------
def simbolo(traco, no, w=12.5):
    """viewBox 0 0 128 128."""
    return (f'<g fill="none" stroke="{traco}" stroke-width="{w}" stroke-linecap="round">'
            f'<path d="M24 30 V44 C24 66 64 62 64 86"/><path d="M104 30 V44 C104 66 64 62 64 86"/>'
            f'<path d="M64 24 V118" stroke-linecap="butt"/></g>'
            f'<g fill="{no}"><circle cx="24" cy="24" r="11"/><circle cx="104" cy="24" r="11"/><circle cx="64" cy="18" r="11"/></g>')

def svg(nome, w, h, corpo, titulo='ybyra'):
    with open(os.path.join(SAIDA, nome), 'w') as f:
        f.write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w:g} {h:g}" width="{w:g}" height="{h:g}" '
                f'role="img" aria-label="{titulo}"><title>{titulo}</title>{corpo}</svg>\n')

FAM = 'BricolageGrotesque-Bold.ttf'

# símbolo solto
svg('ybyra-simbolo.svg', 128, 128, simbolo(FERRO, BRASILINA))
svg('ybyra-simbolo-escuro.svg', 128, 128, simbolo(LINHO, CLARO))

# ícone: o campo de brasilina, símbolo em linho, nós em flor
svg('ybyra-icone.svg', 128, 128,
    f'<rect width="128" height="128" rx="28" fill="{BRASILINA}"/>'
    f'<g transform="translate(64 66) scale(.66) translate(-64 -64)">{simbolo(LINHO, FLOR, w=13.5)}</g>')

# nome
d, nw = texto(FAM, 'ybyra', 120, y=96, track=-3)
svg('ybyra-nome.svg', nw + 4, 130, f'<path fill="{FERRO}" d="{d}"/>')

# logotipo horizontal: símbolo na altura do x + ascendentes
def logo(nome, traco, no, letra):
    d, nw = texto(FAM, 'ybyra', 120, x=150, y=104, track=-3)
    corpo = f'<g transform="translate(0 6) scale(1.02)">{simbolo(traco, no)}</g><path fill="{letra}" d="{d}"/>'
    svg(nome, 150 + nw + 4, 140, corpo)
logo('ybyra-logo.svg', FERRO, BRASILINA, FERRO)
logo('ybyra-logo-escuro.svg', LINHO, CLARO, LINHO)

# banner 1280x640: campo de brasilina; o símbolo gigante, tom sobre tom, sai pela borda
d1, _ = texto(FAM, 'ybyra', 196, x=94, y=292, track=-5)
d2, _ = texto('BricolageGrotesque-Regular.ttf', 'Cada pedido, um galho. Um tronco só.', 40, x=100, y=392)
d3, _ = texto('BricolageGrotesque-Regular.ttf', 'Roteador local de tarefas para agentes de código.', 25, x=100, y=556)
gigante = (f'<g transform="translate(772 40) scale(6)">'
           f'<g fill="none" stroke="{TOM}" stroke-width="12.5" stroke-linecap="round">'
           f'<path d="M24 30 V44 C24 66 64 62 64 86"/><path d="M104 30 V44 C104 66 64 62 64 86"/>'
           f'<path d="M64 24 V200" stroke-linecap="butt"/></g>'
           f'<g fill="{FLOR}"><circle cx="24" cy="24" r="11"/><circle cx="104" cy="24" r="11"/><circle cx="64" cy="18" r="11"/></g></g>')
svg('ybyra-banner.svg', 1280, 640,
    f'<rect width="1280" height="640" fill="{BRASILINA}"/>{gigante}'
    f'<path fill="{LINHO}" d="{d1}"/><path fill="{LINHO}" d="{d2}"/><path fill="{LINHO}" fill-opacity=".72" d="{d3}"/>',
    titulo='ybyra: cada pedido, um galho. Um tronco só.')
print('ok', round(nw))
