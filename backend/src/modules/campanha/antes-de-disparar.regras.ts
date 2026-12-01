/**
 * "Antes de disparar" (plano de conversão, F3) — as regras puras, sem banco.
 *
 * Plano aprovado pelo dono em 29/11/2026: um quadro na campanha que ainda não
 * saiu (ou pausada) com o que já aconteceu com este público e com a conta, e
 * as dicas que saem disso — por REGRA FIXA, sem IA e sem custo (decisão D6).
 * As leituras estão em `antes-de-disparar.consulta.ts`.
 *
 * - **Recebeu marketing** é a MESMA regra do descanso no envio
 *   (`recebeuMarketingRecente`): outra campanha de marketing, enviada,
 *   entregue ou lida, pelo `enviada_em`, em blocos de 24 h; a que está saindo
 *   agora conta como agora; falha não conta.
 * - **O ritmo de compra** é a conta de "Vendas depois da campanha" (F1: último
 *   toque, blocos de 24 h desde a entrega), só com as entregas cuja janela de
 *   10 dias JÁ FECHOU — campanha recente ainda não teve os dias de depois, e
 *   puxaria o ritmo para o começo.
 * - **131049**: a Meta limita o marketing que cada pessoa recebe e pede esperar
 *   ao menos 24 h antes de mandar de novo a quem chegou no limite (página
 *   "Per-user marketing template limits", conferida em 30/11/2026).
 * - **Qualidade do número**: as palavras da tela do WhatsApp e da página Regras.
 */

/** Os prazos do "recebeu marketing" que o quadro mostra, em blocos de 24 h. */
export const DIAS_DO_RECEBEU = [1, 3, 7] as const;
/** O ritmo de compra olha as mensagens que saíram nestes dias… */
export const RITMO_PERIODO_DIAS = 60;
/** …cujos pedidos de até tantos dias depois da entrega já podem ter acontecido. */
export const RITMO_JANELA_DIAS = 10;
/** Com menos pedidos que isto, o ritmo não se afirma (regra nossa, não da Meta). */
export const RITMO_AMOSTRA_MINIMA = 20;
/** A parte dos pedidos que marca o dia do ritmo: 8 em cada 10 (conta em inteiros). */
export const RITMO_EM_CADA_10 = 8;
/** A taxa do 131049 olha o marketing que a Meta aceitou nestes dias. */
export const LIMITE_PERIODO_DIAS = 30;
/** O prazo usado quando a campanha está sem descanso e a conta também (o padrão da conta nova). */
const DESCANSO_DE_REFERENCIA = 3;

export type QualidadeDoNumero = 'verde' | 'amarela' | 'vermelha' | 'desconhecida';

/** Quantas pessoas do público tiveram a última mensagem de marketing há `dias` blocos de 24 h (0 = saindo agora). */
export interface LinhaDoRecebeu {
  dias: number;
  pessoas: number;
}

/** Quantos receberam marketing nos últimos `n` dias (blocos de 24 h) — `enviada_em >= now() - n dias`, como o descanso. */
export function recebeuAte(linhas: readonly LinhaDoRecebeu[], n: number): number {
  return linhas.reduce((soma, l) => (l.dias <= n ? soma + l.pessoas : soma), 0);
}

/** Uma linha do ritmo como a consulta devolve: só os dias que tiveram pedido. */
export interface LinhaDoRitmo {
  dia: number;
  pedidos: number;
}

export interface RitmoDaLoja {
  periodoDias: number;
  janelaDias: number;
  /** Os pedidos depois das campanhas, até a janela, na amostra. */
  pedidos: number;
  /** Do 1º ao último dia da janela: os pedidos do dia e a parte acumulada (0 a 1). */
  porDia: Array<{ dia: number; pedidos: number; acumulado: number }>;
  /** O dia em que os pedidos acumulados chegam a 8 em cada 10. Nulo com poucos pedidos. */
  diaDosOitenta: number | null;
  /** O intervalo sugerido entre duas campanhas para a mesma pessoa: o dia dos 8 em 10, mais um. Nulo com poucos pedidos. */
  intervaloDias: number | null;
}

export function montarRitmo(linhas: readonly LinhaDoRitmo[]): RitmoDaLoja {
  const porDiaLido = new Map(linhas.map((l) => [l.dia, l.pedidos]));
  const pedidos = linhas.reduce((s, l) => (l.dia >= 1 && l.dia <= RITMO_JANELA_DIAS ? s + l.pedidos : s), 0);
  const porDia: RitmoDaLoja['porDia'] = [];
  let acumulados = 0;
  let diaDosOitenta: number | null = null;
  for (let dia = 1; dia <= RITMO_JANELA_DIAS; dia++) {
    const doDia = porDiaLido.get(dia) ?? 0;
    acumulados += doDia;
    const acumulado = pedidos > 0 ? acumulados / pedidos : 0;
    // Em inteiros: o empate (exatamente 8 em 10) vale para o dia, sem depender de arredondamento.
    if (diaDosOitenta === null && pedidos > 0 && acumulados * 10 >= pedidos * RITMO_EM_CADA_10) diaDosOitenta = dia;
    porDia.push({ dia, pedidos: doDia, acumulado });
  }
  const comAmostra = pedidos >= RITMO_AMOSTRA_MINIMA;
  return {
    periodoDias: RITMO_PERIODO_DIAS,
    janelaDias: RITMO_JANELA_DIAS,
    pedidos,
    porDia,
    diaDosOitenta: comAmostra ? diaDosOitenta : null,
    intervaloDias: comAmostra && diaDosOitenta !== null ? diaDosOitenta + 1 : null,
  };
}

export type TomDaDica = 'atencao' | 'informacao' | 'ok';

/** A dica, pronta para a tela; `tela` é o lugar aonde ela manda (a tela escreve o link). */
export interface Dica {
  chave: string;
  tom: TomDaDica;
  texto: string;
  tela: 'conta' | 'integracoes' | null;
}

export interface DadosDasDicas {
  /** Quem ainda vai receber (os pendentes). */
  publico: number;
  /** Rascunho troca o público na edição; a pausada, não. */
  status: 'rascunho' | 'pausada';
  marketing: boolean;
  recebeu: readonly LinhaDoRecebeu[];
  /** O descanso desta campanha (copiado da conta ao montar); nulo = sem descanso. */
  descansoDias: number | null;
  /** O descanso da conta hoje (o das próximas campanhas). */
  descansoDaConta: number;
  /** Nulo: a conta não tem de onde ler vendas (sem Cardápio Web e sem compra de outra fonte). */
  ritmo: RitmoDaLoja | null;
  limite: { enviadas: number; seguradas: number; seguradasDoPublico24h: number };
  /** Nulo: nenhum número pronto para enviar (o aviso da saúde da conta cuida disso). */
  qualidade: QualidadeDoNumero | null;
}

const ORDEM: Record<TomDaDica, number> = { atencao: 0, informacao: 1, ok: 2 };

const n = (x: number) => x.toLocaleString('pt-BR');
const pessoas = (x: number) => `${n(x)} ${x === 1 ? 'pessoa' : 'pessoas'}`;
const dias = (x: number) => `${n(x)} ${x === 1 ? 'dia' : 'dias'}`;
const parte = (x: number, de: number) => `${Math.round((x / Math.max(de, 1)) * 100)}%`;

/** As dicas, da que pede atenção para a que diz que está tudo certo. Cada frase sai de um número do quadro. */
export function dicasAntesDeDisparar(d: DadosDasDicas): Dica[] {
  const dicas: Dica[] = [];
  const add = (chave: string, tom: TomDaDica, texto: string, tela: Dica['tela'] = null) => dicas.push({ chave, tom, texto, tela });

  if (d.publico === 0) {
    add('vazio', 'informacao', 'Ninguém deste público está esperando para receber: não há para quem mandar.');
    return dicas;
  }

  if (!d.marketing) {
    add(
      'nao_marketing',
      'informacao',
      'Este modelo não é de marketing: o descanso entre campanhas e o limite de marketing por pessoa da Meta não valem para ele.',
    );
  }

  // ------------------------------------------------------------ descanso
  const descanso = d.descansoDias ?? 0;
  if (d.marketing) {
    if (descanso > 0) {
      const tira = recebeuAte(d.recebeu, descanso);
      if (tira > 0) {
        add(
          'descanso',
          'informacao',
          `O descanso de ${dias(descanso)} tira ${pessoas(tira)} (${parte(tira, d.publico)} do público) na hora do envio: ${tira === 1 ? 'ela recebeu' : 'elas receberam'} outra campanha de marketing nesse prazo. Não ${tira === 1 ? 'conta' : 'contam'} no plano.`,
        );
      } else {
        add('descanso', 'ok', `O descanso de ${dias(descanso)} não tira ninguém: ninguém deste público recebeu campanha de marketing nesse prazo.`);
      }
    } else {
      const referencia = d.descansoDaConta > 0 ? d.descansoDaConta : DESCANSO_DE_REFERENCIA;
      const recentes = recebeuAte(d.recebeu, referencia);
      if (recentes > 0) {
        add(
          'sem_descanso',
          'atencao',
          `Esta campanha está sem descanso (liberado ao montar, ou a conta estava sem descanso): ${pessoas(recentes)} deste público ${recentes === 1 ? 'recebeu' : 'receberam'} marketing nos últimos ${dias(referencia)} e ${recentes === 1 ? 'recebe' : 'recebem'} de novo. Mensagem demais faz a Meta segurar o marketing dessa pessoa. O descanso das próximas campanhas se ajusta em Conta e usuários.`,
          'conta',
        );
      }
    }
  }

  // ------------------------------------------------------------ ritmo de compra
  if (d.ritmo === null) {
    add(
      'ritmo_sem_vendas',
      'informacao',
      'Ligue o Cardápio Web em Integrações para ver o ritmo de compra da loja depois das campanhas e o intervalo sugerido entre elas.',
      'integracoes',
    );
  } else if (d.ritmo.intervaloDias === null || d.ritmo.diaDosOitenta === null) {
    add(
      'ritmo_pouco',
      'informacao',
      `Ainda há poucos pedidos depois das campanhas para medir o ritmo de compra da loja: ${n(d.ritmo.pedidos)} nas mensagens que saíram nos últimos ${d.ritmo.periodoDias} dias e foram entregues há ${d.ritmo.janelaDias} dias ou mais (o ritmo aparece a partir de ${RITMO_AMOSTRA_MINIMA}).`,
    );
  } else {
    const intervalo = d.ritmo.intervaloDias;
    add(
      'ritmo',
      'informacao',
      `${RITMO_EM_CADA_10} em cada 10 pedidos depois das suas campanhas saem até o ${d.ritmo.diaDosOitenta}º dia (${n(d.ritmo.pedidos)} pedidos das mensagens que saíram nos últimos ${d.ritmo.periodoDias} dias, só as entregues há ${d.ritmo.janelaDias} dias ou mais). Intervalo sugerido entre duas campanhas para a mesma pessoa: ${dias(intervalo)}.`,
    );
    if (d.marketing && descanso < intervalo) {
      // Quem recebeu dentro do intervalo e que o descanso desta campanha não tira.
      const emCima = recebeuAte(d.recebeu, intervalo) - recebeuAte(d.recebeu, descanso);
      if (emCima > 0) {
        const comoTirar =
          d.status === 'rascunho'
            ? ` Para deixá-${emCima === 1 ? 'la' : 'las'} de fora, edite o público: Da base › Montar com regras › "Recebeu campanha" — não, nos últimos ${dias(intervalo)}.`
            : ' Esperar alguns dias para retomar evita mandar em cima.';
        add(
          'ritmo_em_cima',
          'atencao',
          `${pessoas(emCima)} deste público ${emCima === 1 ? 'recebeu' : 'receberam'} campanha de marketing há menos de ${dias(intervalo)} e ${descanso > 0 ? `o descanso de ${dias(descanso)} não ${emCima === 1 ? 'a' : 'as'} tira` : `${emCima === 1 ? 'não está' : 'não estão'} em descanso`}: a campanha anterior ainda está vendendo para ${emCima === 1 ? 'ela' : 'elas'}.${comoTirar}`,
        );
      }
    }
  }

  // ------------------------------------------------------------ limite de marketing por pessoa (131049)
  if (d.marketing) {
    const agora = d.limite.seguradasDoPublico24h;
    if (agora > 0) {
      add(
        'segurada_24h',
        'atencao',
        `${pessoas(agora)} deste público ${agora === 1 ? 'teve' : 'tiveram'} uma mensagem de marketing segurada pela Meta (131049) nas últimas 24 horas. A Meta pede esperar pelo menos 24 horas antes de mandar marketing de novo para quem chegou no limite: antes disso, a tendência é o mesmo erro.`,
      );
    }
    const { enviadas, seguradas } = d.limite;
    if (enviadas > 0 && seguradas > 0) {
      add(
        'seguradas_30d',
        'informacao',
        `A Meta segurou ${parte(seguradas, enviadas)} das mensagens de marketing dos últimos ${LIMITE_PERIODO_DIAS} dias (${n(seguradas)} de ${n(enviadas)}, erro 131049). Ela limita o marketing que cada pessoa recebe, de todas as empresas, pelo quanto a pessoa lê: quem lê pouco recebe menos. Não é bloqueio do seu número.`,
      );
    } else if (enviadas > 0) {
      add('seguradas_30d', 'ok', `A Meta não segurou nenhuma mensagem de marketing dos últimos ${LIMITE_PERIODO_DIAS} dias (erro 131049).`);
    }
  }

  // ------------------------------------------------------------ qualidade do número
  if (d.qualidade === 'verde') {
    add('qualidade', 'ok', 'Qualidade do número: Boa.');
  } else if (d.qualidade === 'amarela' || d.qualidade === 'vermelha') {
    add(
      'qualidade',
      'atencao',
      `Qualidade do número: ${d.qualidade === 'amarela' ? 'Em atenção' : 'Ruim'}. A nota vem principalmente de bloqueios e denúncias recentes, e com ela baixa o limite de envio não sobe. Vale reduzir o volume e revisar para quem está mandando.`,
    );
  } else if (d.qualidade === 'desconhecida') {
    add('qualidade', 'informacao', 'A Meta ainda não deu nota de qualidade ao número.');
  }

  return dicas.map((x, i) => ({ x, i })).sort((a, b) => ORDEM[a.x.tom] - ORDEM[b.x.tom] || a.i - b.i).map((o) => o.x);
}
