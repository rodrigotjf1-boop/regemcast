/**
 * Os números da conversão como a tela os escreve. O servidor faz a conta
 * (`conversao.regras.ts`); aqui só o texto.
 */

/** As janelas em botão; "Personalizar" aceita de 1 a `JANELA_MAXIMA`. Mesmos números do servidor. */
export const JANELAS_SUGERIDAS = [1, 3, 5, 10] as const;
export const JANELA_PADRAO = 3;
export const JANELA_MAXIMA = 30;

export function rotuloDaJanela(dias: number): string {
  return dias === 1 ? '1º dia' : `Até ${dias} dias`;
}

/** A janela digitada no "Personalizar": inteiro de 1 a 30, ou nulo. */
export function janelaDigitada(texto: string): number | null {
  const limpo = texto.trim();
  if (!/^\d{1,2}$/.test(limpo)) return null;
  const n = Number(limpo);
  return n >= 1 && n <= JANELA_MAXIMA ? n : null;
}

const decimal = (n: number, casas: number) =>
  n.toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas });

/** 0.0532 → "5,3%". */
export function porcentagem(fracao: number | null): string {
  if (fracao === null || !Number.isFinite(fracao)) return '—';
  return `${decimal(fracao * 100, fracao * 100 < 10 ? 1 : 0)}%`;
}

/** ROAS 8.4 → "R$ 8,40 por R$ 1". */
export function textoDoRoas(roas: number | null): string {
  if (roas === null || !Number.isFinite(roas)) return '—';
  return `R$ ${decimal(roas, 2)} por R$ 1`;
}

/** ROI 7.4 → "+740%"; −0.5 → "−50%". */
export function textoDoRoi(roi: number | null): string {
  if (roi === null || !Number.isFinite(roi)) return '—';
  const valor = decimal(Math.abs(roi) * 100, 0);
  return roi < 0 ? `−${valor}%` : `+${valor}%`;
}

/** 5.5 → "5 h 30 min"; 30 → "1 dia e 6 h". */
export function textoDasHoras(horas: number | null): string {
  if (horas === null || !Number.isFinite(horas)) return '—';
  const minutos = Math.round(horas * 60);
  if (minutos < 60) return `${minutos} min`;
  const h = Math.floor(minutos / 60);
  if (h < 24) return minutos % 60 ? `${h} h ${minutos % 60} min` : `${h} h`;
  const dias = Math.floor(h / 24);
  const resto = h % 24;
  return `${dias} ${dias === 1 ? 'dia' : 'dias'}${resto ? ` e ${resto} h` : ''}`;
}

/** As fontes das vendas, como o selo escreve. */
export function seloDasVendas(fontes: readonly string[], cardapioWeb: boolean): string {
  const nomes: string[] = [];
  if (cardapioWeb || fontes.includes('cardapioweb')) nomes.push('Cardápio Web');
  if (fontes.includes('regem')) nomes.push('Regem');
  return nomes.length ? `Vendas do ${nomes.join(' e do ')}` : 'Sem integração de vendas';
}
