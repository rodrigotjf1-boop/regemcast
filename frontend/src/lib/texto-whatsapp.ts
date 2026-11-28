/**
 * O texto como o WhatsApp o mostra: `*negrito*`, `_itálico_`, `~riscado~` e
 * ```monoespaçado```.
 *
 * A prévia promete "como vai chegar", e mostrava os asteriscos crus: quem lia
 * achava que a mensagem sairia com eles.
 *
 * Sem HTML em lugar nenhum: devolve pedaços de texto, e a tela os desenha.
 */
export interface ParteDoTexto {
  texto: string;
  negrito?: true;
  italico?: true;
  riscado?: true;
  mono?: true;
}

type Estilo = Omit<ParteDoTexto, 'texto'>;

const ESTILO_DO_SINAL: Record<string, Estilo> = {
  '*': { negrito: true },
  _: { italico: true },
  '~': { riscado: true },
};

/**
 * O sinal só vale colado ao texto por dentro (`*assim*`, não `* assim *`), na
 * mesma linha, e sem letra nem número grudado por fora. É o que deixa em paz o
 * `_` de um link e a conta `2*3*4`.
 *
 * O "sem letra ANTES" é conferido no código, e não com `(?<!…)`: o Safari só
 * entende esse trecho desde o 16.4, e num iPhone mais velho a expressão
 * derrubaria a página inteira ao carregar.
 */
const MARCA = '```([\\s\\S]+?)```|([*_~])(?=\\S)([^\\n]*?\\S)\\2(?![\\p{L}\\p{N}])';
const LETRA_OU_NUMERO = new RegExp('[\\p{L}\\p{N}]$', 'u');

export function partesDoTexto(texto: string, estilo: Estilo = {}): ParteDoTexto[] {
  const partes: ParteDoTexto[] = [];
  const marca = new RegExp(MARCA, 'gu');
  let fim = 0;
  for (let achado = marca.exec(texto); achado; achado = marca.exec(texto)) {
    const inicio = achado.index;
    // Grudado numa letra (o `_` de um link): não é sinal. Segue a busca logo depois dele.
    if (achado[1] === undefined && LETRA_OU_NUMERO.test(texto.slice(0, inicio))) {
      marca.lastIndex = inicio + 1;
      continue;
    }
    if (inicio > fim) partes.push({ texto: texto.slice(fim, inicio), ...estilo });
    if (achado[1] !== undefined) partes.push({ texto: achado[1], ...estilo, mono: true });
    // Um estilo dentro do outro: `*_assim_*`.
    else partes.push(...partesDoTexto(achado[3] ?? '', { ...estilo, ...ESTILO_DO_SINAL[achado[2] ?? ''] }));
    fim = inicio + achado[0].length;
  }
  if (fim < texto.length) partes.push({ texto: texto.slice(fim), ...estilo });
  return partes;
}
