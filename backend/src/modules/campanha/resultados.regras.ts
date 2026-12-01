/**
 * Os resultados do período (plano de conversão, F6) — as regras puras.
 *
 * As campanhas DISPARADAS no período (pela data do disparo, no fuso da conta),
 * cada uma com a conta de "Vendas depois da campanha" (F1, a mesma janela), e
 * os totais. O faturamento soma sem contar duas vezes: o último toque já dá
 * cada pedido a uma campanha só. O ROAS do período só usa as campanhas com
 * custo conhecido — misturar as sem custo faria o retorno parecer maior.
 */
import { BadRequestException } from '@nestjs/common';

import type { ResumoDaConversao } from './conversao.regras';

export const PERIODO_PADRAO_DIAS = 30;
export const PERIODO_MAXIMO_DIAS = 366;
export const CAMPANHAS_MAXIMAS = 500;

const DATA = /^\d{4}-\d{2}-\d{2}$/;

function dataValida(texto: string): boolean {
  if (!DATA.test(texto)) return false;
  const d = new Date(`${texto}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === texto;
}

function somarDias(data: string, dias: number): string {
  const d = new Date(`${data}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

function diasEntre(de: string, ate: string): number {
  return Math.round((new Date(`${ate}T00:00:00Z`).getTime() - new Date(`${de}T00:00:00Z`).getTime()) / 86_400_000);
}

/**
 * O período pedido (`de` e `ate`, AAAA-MM-DD, os dois inclusive), conferido.
 * Ausente: os últimos 30 dias até `hoje` (o dia de hoje no fuso da conta).
 */
export function lerPeriodo(de: unknown, ate: unknown, hoje: string): { de: string; ate: string } {
  const vazio = (x: unknown) => x === undefined || x === null || x === '';
  if (vazio(de) && vazio(ate)) return { de: somarDias(hoje, -(PERIODO_PADRAO_DIAS - 1)), ate: hoje };
  const d = String(de ?? '').trim();
  const a = String(ate ?? '').trim();
  if (!dataValida(d) || !dataValida(a)) throw new BadRequestException('Informe o período com as duas datas (de e até).');
  if (d > a) throw new BadRequestException('A data de início vem depois da data de fim.');
  if (diasEntre(d, a) + 1 > PERIODO_MAXIMO_DIAS) {
    throw new BadRequestException(`O período vai até ${PERIODO_MAXIMO_DIAS} dias.`);
  }
  return { de: d, ate: a };
}

/** Uma campanha do período, como a tela e a planilha a mostram. */
export interface CampanhaDoPeriodo extends ResumoDaConversao {
  id: string;
  nome: string;
  status: string;
  iniciadaEm: Date | null;
}

export interface TotaisDoPeriodo {
  campanhas: number;
  entregues: number;
  /** A soma de "Compraram" de cada campanha (a mesma pessoa pode ter comprado por duas campanhas). */
  compradores: number;
  pedidos: number;
  faturamentoCentavos: number;
  /** O que a Meta cobrou, das campanhas com custo conhecido. Nulo quando nenhuma tem. */
  investidoCentavos: number | null;
  /** Quantas campanhas ficaram fora do investido e do ROAS (sem custo conhecido). */
  semCusto: number;
  /** Faturamento das campanhas COM custo ÷ investido. */
  roas: number | null;
  roi: number | null;
}

export function totaisDoPeriodo(campanhas: readonly CampanhaDoPeriodo[]): TotaisDoPeriodo {
  let entregues = 0;
  let compradores = 0;
  let pedidos = 0;
  let faturamento = 0;
  let investido = 0;
  let faturamentoComCusto = 0;
  let comCusto = 0;
  for (const c of campanhas) {
    entregues += c.entregues;
    compradores += c.compradores;
    pedidos += c.pedidos;
    faturamento += c.faturamentoCentavos;
    if (c.investido.centavos !== null && c.investido.moeda === 'BRL') {
      investido += c.investido.centavos;
      faturamentoComCusto += c.faturamentoCentavos;
      comCusto++;
    }
  }
  const temInvestido = comCusto > 0 && investido > 0;
  return {
    campanhas: campanhas.length,
    entregues,
    compradores,
    pedidos,
    faturamentoCentavos: faturamento,
    investidoCentavos: comCusto > 0 ? investido : null,
    semCusto: campanhas.length - comCusto,
    roas: temInvestido ? faturamentoComCusto / investido : null,
    roi: temInvestido ? (faturamentoComCusto - investido) / investido : null,
  };
}
