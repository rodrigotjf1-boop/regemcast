/**
 * A planilha que a tela baixa (CSV para o Excel em português). Um escritor
 * só, para todo CSV do site.
 *
 * - Separador `;` e vírgula nos decimais: é o que o Excel brasileiro abre em
 *   colunas sem perguntar nada. BOM UTF-8 no começo, para os acentos.
 * - Toda célula vai entre aspas, com a aspa interna dobrada.
 * - **Fórmula nunca**: célula de TEXTO que começa com `=`, `+`, `-`, `@`, tab
 *   ou retorno ganha um apóstrofo na frente. O nome de uma campanha é texto de
 *   quem a criou, e "=HYPERLINK(...)" viraria fórmula ao abrir a planilha.
 *   Números não passam por isso (o "-" de um número negativo é número).
 */

export type Celula = string | number | null | undefined;

const COMECO_DE_FORMULA = /^[=+\-@\t\r]/;

function celula(valor: Celula): string {
  if (valor === null || valor === undefined) return '""';
  const texto = typeof valor === 'number' ? String(valor).replace('.', ',') : COMECO_DE_FORMULA.test(valor) ? `'${valor}` : valor;
  return `"${texto.replace(/"/g, '""')}"`;
}

/** O conteúdo do arquivo: o BOM, o cabeçalho e as linhas, com `\r\n` entre elas. */
export function csv(cabecalho: readonly string[], linhas: readonly (readonly Celula[])[]): string {
  return `﻿${[cabecalho, ...linhas].map((l) => l.map(celula).join(';')).join('\r\n')}\r\n`;
}

/** Centavos como número em reais (duas casas), para a célula. */
export function reaisNaCelula(centavos: number | null): number | null {
  return centavos === null ? null : Math.round(centavos) / 100;
}

/** Baixa o texto como arquivo, no navegador. */
export function baixarArquivo(nome: string, conteudo: string, tipo = 'text/csv;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  const a = document.createElement('a');
  a.href = url;
  a.download = nome;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
