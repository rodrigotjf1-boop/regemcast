/**
 * A conversão de uma campanha em vendas — as regras puras, sem banco.
 *
 * Plano aprovado pelo dono em 29/11/2026 (F1). As vendas são as compras que as
 * integrações trazem (Cardápio Web e Regem; os marketplaces ficam de fora na
 * própria integração). A conta:
 *
 * - **A janela conta da ENTREGA**, em blocos de 24 h: o "1º dia" são as 24 h
 *   depois de a mensagem chegar, e não o dia do calendário — a mensagem entregue
 *   às 23h não pode ter uma hora só de "1º dia" (decisão D1).
 * - **Último toque:** o pedido vai para a campanha entregue mais recente antes
 *   dele. O que caiu na janela desta e foi para uma mais nova é contado à parte
 *   (`sobrepostos`), para a tela avisar (D3).
 * - **Investido** é o que a Meta já cobrou pela estimativa da tarifa
 *   (`custoDaCampanha`); a fatura da Meta é a palavra final (D4).
 * - **ROAS** = retorno ÷ investido; **ROI** = (retorno − investido) ÷ investido.
 *   Os dois sobre o FATURAMENTO, não sobre o lucro: a margem da loja não está aqui.
 * - **Pela campanha** (F4): o pedido de quem recebeu, na janela, que usou o
 *   cupom da campanha ou veio pela origem do link dela. O cupom e o link são
 *   prova — aqui não vale o último toque; o que também cai numa campanha mais
 *   nova é contado à parte, para a tela dizer.
 */
import { BadRequestException } from '@nestjs/common';

import { normalizarCupom, normalizarOrigem } from '../../common/rastreio';
import { lerPlano } from '../meta/envio.regras';

/** O cupom e a origem que provam que o pedido veio desta campanha. */
export interface RastreioDaCampanha {
  /** O cupom que conta: o informado na tela ou, sem ele, o do botão "copiar código" da mensagem. */
  cupom: string | null;
  /** O cupom é o do botão da mensagem (ninguém informou outro). */
  cupomDoBotao: boolean;
  /** A origem do link (o "Identificador de Origem" do Cardápio Web). */
  origem: string | null;
}

export function rastreioDaCampanha(c: { rastreioCupom: string | null; rastreioOrigem: string | null; envio: unknown }): RastreioDaCampanha {
  const informado = normalizarCupom(c.rastreioCupom);
  const doBotao = informado ? null : normalizarCupom(lerPlano(c.envio)?.cupom?.codigo);
  return { cupom: informado ?? doBotao, cupomDoBotao: Boolean(doBotao), origem: normalizarOrigem(c.rastreioOrigem) };
}

/** As janelas que a tela oferece em botão; "Personalizar" aceita qualquer número de 1 a `JANELA_MAXIMA`. */
export const JANELAS_SUGERIDAS = [1, 3, 5, 10] as const;
export const JANELA_PADRAO = 3;
export const JANELA_MAXIMA = 30;

/** A janela pedida (em dias), conferida. Ausente vale o padrão. */
export function lerJanela(bruto: unknown): number {
  if (bruto === undefined || bruto === null || bruto === '') return JANELA_PADRAO;
  const n = typeof bruto === 'number' ? bruto : /^\d{1,3}$/.test(String(bruto).trim()) ? Number(String(bruto).trim()) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > JANELA_MAXIMA) {
    throw new BadRequestException(`A janela vai de 1 a ${JANELA_MAXIMA} dias.`);
  }
  return n;
}

/** O que a Meta cobrou, como o custo da campanha diz (`CustoParaTela`). */
export interface CustoParaRetorno {
  moeda: string | null;
  gastoCentavos: number | null;
}

export interface RetornoDoInvestido {
  /** O que a Meta já cobrou, em centavos de real. Nulo quando não dá para comparar com as vendas. */
  investidoCentavos: number | null;
  moeda: string | null;
  /** Por que o retorno não aparece, em uma frase. Nulo quando aparece. */
  motivo: string | null;
  /** Retorno ÷ investido: "cada R$ 1 voltou R$ X". */
  roas: number | null;
  /** (Retorno − investido) ÷ investido. */
  roi: number | null;
}

/** As vendas são em reais: o retorno só se compara com o custo cobrado em reais. */
const MOEDA_DAS_VENDAS = 'BRL';

export function retornoDoInvestido(faturamentoCentavos: number, custo: CustoParaRetorno | null): RetornoDoInvestido {
  const moeda = custo?.moeda ?? null;
  const vazio = (motivo: string): RetornoDoInvestido => ({ investidoCentavos: null, moeda, motivo, roas: null, roi: null });
  if (!moeda) return vazio('A Meta ainda não informou a moeda em que cobra a sua conta: sem ela, não dá para calcular o custo.');
  if (moeda !== MOEDA_DAS_VENDAS) {
    return vazio(`A Meta cobra a sua conta em ${moeda} e as vendas são em reais: o retorno por real investido precisaria da cotação.`);
  }
  const gasto = custo?.gastoCentavos ?? null;
  if (gasto === null) return vazio('O custo na Meta desta campanha não pôde ser calculado (falta a tarifa da Meta para esta conta).');
  if (gasto <= 0) {
    return { ...vazio('A Meta ainda não cobrou nada desta campanha (mensagens grátis, ou o aviso da cobrança ainda não chegou).'), investidoCentavos: 0 };
  }
  return {
    investidoCentavos: gasto,
    moeda,
    motivo: null,
    roas: faturamentoCentavos / gasto,
    roi: (faturamentoCentavos - gasto) / gasto,
  };
}

/** Uma linha da curva como a consulta devolve: só os dias que tiveram pedido. */
export interface LinhaDaCurva {
  dia: number;
  pedidos: number;
  faturamentoCentavos: number;
  /** Quem fez o PRIMEIRO pedido da janela neste dia. */
  novosCompradores: number;
}

export interface DiaDaCurva extends LinhaDaCurva {
  compradoresAcumulados: number;
  pedidosAcumulados: number;
  acumuladoCentavos: number;
  /** Retorno acumulado até este dia ÷ investido. Nulo sem o investido. */
  roasAcumulado: number | null;
  roiAcumulado: number | null;
}

/** A curva do 1º ao último dia da janela, com os dias sem pedido em zero e os acumulados. */
export function montarCurva(janela: number, linhas: readonly LinhaDaCurva[], investidoCentavos: number | null): DiaDaCurva[] {
  const porDia = new Map(linhas.map((l) => [l.dia, l]));
  const curva: DiaDaCurva[] = [];
  let compradores = 0;
  let pedidos = 0;
  let acumulado = 0;
  for (let dia = 1; dia <= janela; dia++) {
    const l = porDia.get(dia) ?? { dia, pedidos: 0, faturamentoCentavos: 0, novosCompradores: 0 };
    compradores += l.novosCompradores;
    pedidos += l.pedidos;
    acumulado += l.faturamentoCentavos;
    const comInvestido = investidoCentavos !== null && investidoCentavos > 0;
    curva.push({
      ...l,
      compradoresAcumulados: compradores,
      pedidosAcumulados: pedidos,
      acumuladoCentavos: acumulado,
      roasAcumulado: comInvestido ? acumulado / investidoCentavos : null,
      roiAcumulado: comInvestido ? (acumulado - investidoCentavos) / investidoCentavos : null,
    });
  }
  return curva;
}

/** O que a consulta soma de uma campanha (`totaisDaConversao`). */
export interface TotaisParaResumo {
  entregues: number;
  compradores: number;
  pedidos: number;
  faturamentoCentavos: number;
  sobrepostos: number;
  horasAtePrimeiroPedido: number | null;
  ultimaEntrega: Date | null;
}

/** A conversão de uma campanha, como a tela (e a lista) a mostra. */
export interface ResumoDaConversao {
  janelaDias: number;
  entregues: number;
  compradores: number;
  /** Compradores ÷ entregues (0 a 1). Nulo sem entrega. */
  conversao: number | null;
  pedidos: number;
  faturamentoCentavos: number;
  ticketMedioCentavos: number | null;
  horasAtePrimeiroPedido: number | null;
  sobrepostos: number;
  investido: { centavos: number | null; moeda: string | null; motivo: string | null };
  roas: number | null;
  roi: number | null;
  /** A janela ainda está aberta até este instante (a última entrega + a janela). */
  contandoAte: Date | null;
}

export function resumoDaConversao(
  janela: number,
  t: TotaisParaResumo,
  custo: CustoParaRetorno | null,
  agora: Date = new Date(),
): ResumoDaConversao {
  const retorno = retornoDoInvestido(t.faturamentoCentavos, custo);
  return {
    janelaDias: janela,
    entregues: t.entregues,
    compradores: t.compradores,
    conversao: t.entregues > 0 ? t.compradores / t.entregues : null,
    pedidos: t.pedidos,
    faturamentoCentavos: t.faturamentoCentavos,
    ticketMedioCentavos: t.pedidos > 0 ? Math.round(t.faturamentoCentavos / t.pedidos) : null,
    horasAtePrimeiroPedido: t.horasAtePrimeiroPedido,
    sobrepostos: t.sobrepostos,
    investido: { centavos: retorno.investidoCentavos, moeda: retorno.moeda, motivo: retorno.motivo },
    roas: retorno.roas,
    roi: retorno.roi,
    contandoAte: contandoAte(t.ultimaEntrega, janela, agora),
  };
}

/** Até quando a janela ainda está contando: a última entrega + a janela. Nulo quando já fechou (ou sem entrega). */
export function contandoAte(ultimaEntrega: Date | null, janela: number, agora: Date = new Date()): Date | null {
  if (!ultimaEntrega) return null;
  const fim = new Date(ultimaEntrega.getTime() + janela * 86_400_000);
  return fim.getTime() > agora.getTime() ? fim : null;
}
