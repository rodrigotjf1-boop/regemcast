/**
 * Campanhas: criar, disparar e contar o que realmente aconteceu.
 *
 * Este módulo nasce corrigindo o defeito mais caro que a auditoria do Regem
 * encontrou: **lá uma campanha marca "100% enviada" com 100% das mensagens em
 * `failed`**. A causa é simples e vale repetir, porque é fácil de reintroduzir:
 * o envio guarda "a Meta aceitou o POST" e nunca reconcilia com o que ela
 * responde depois, por webhook, sobre cada mensagem.
 *
 * Aqui o caminho fecha: guardamos o `wamid` de cada destinatário, e o webhook
 * encontra a linha por ele. "Enviada" e "entregue" são estados diferentes, e a
 * tela mostra os dois.
 *
 * ## Por que criar e disparar são dois passos
 *
 * A campanha e os destinatários são gravados e **commitados** antes de qualquer
 * mensagem sair. Se o disparo falhar no meio, o registro do que ia ser enviado
 * já existe — dá para ver, retomar e explicar. Criar e enviar no mesmo request
 * significa que um erro no fim apaga o registro de mensagens que já saíram e
 * já foram cobradas.
 *
 * ## O que ainda não é
 *
 * O disparo é **síncrono**, dentro do request, com teto de destinatários. Não é
 * a versão final: a fila (BullMQ/Redis) entra na Fase 4 e resolve retomada,
 * vazão e paralelismo. O teto existe justamente para que a limitação seja
 * recusa explícita em vez de timeout no meio.
 */
import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, count, desc, eq, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm';

import { ligadaAoRegem } from '../../common/gratuidade-regem';
import { paraCloudApi } from '../../common/telefone';
import { formasDosContatos, gemeoEmSql } from '../../common/telefone-sql';
import { env } from '../../config/env';
import { ContextoDb } from '../../db/contexto';
import { acaoPedido, assinatura, campanha, campanhaControle, campanhaDestinatario, conta, contatoLista, modelo as modeloLocal, usuario as usuarioDaConta, waNumero } from '../../db/schema';
import { anotarTetoNoPedido, cancelarPedidosAbertos, pedidoAbertoDaCampanha, pedidoEmVigor, travarCampanha } from '../aprovacao/aprovacao.consulta';
import { paradaNoTeto, pausaNoTeto, saiPeloPedido, temPedidoAberto } from '../aprovacao/aprovacao.regras';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { autorDaIntegracao } from '../auditoria/autor-integracao';
import { AvisoService } from '../aviso/aviso.service';
import { cashbackValido, hojeDaConta, hojeNoFuso } from '../contato/cashback';
import { PERIODOS, sugerirHorario, type Periodo, type SugestaoDeHorario } from '../contato/habitos';
import { origemDoPublico, type PedidoDeOrigem } from '../contato/origem-do-publico';
import type { RegrasDaCampanha } from '../contato/regras-do-publico';
import { ERRO_SEM_WHATSAPP, marcarSemWhatsappNaFila, registrarFalhaSemWhatsapp } from '../contato/sem-whatsapp';
import {
  CabecalhoSemValor,
  componentesDoEnvio,
  HORAS_DA_OFERTA_PADRAO,
  lerPlano,
  midiasDoPlano,
  soPedeOCorpo,
  type MidiaNaMeta,
  type PlanoDeEnvio,
  type TipoDeMidia,
} from '../meta/envio.regras';
import {
  erroParaTela,
  frasesDoErro,
  limparMensagemDaMeta,
  mensagemDoErroMeta,
  pausaPorErro,
  traduzirErroMeta,
  type ErroParaTela,
  type PausaPorErro,
} from '../meta/erros-meta';
import { ErroGraph, GraphService } from '../meta/graph.service';
import { MetaService, MODELO_APROVADO, type ModeloDeMensagem } from '../meta/meta.service';
import { ROTULO_DO_PAGAMENTO_NA_META } from '../meta/pagamento';
import { SaudeService } from '../meta/saude.service';
import { MidiaIndisponivel, MidiaService, PREFIXO_MIDIA } from '../midia/midia.service';
import { custoDaCampanha, custoDoPublico, custosDasCampanhas } from '../orcamento/custo.consulta';
import type { CustoParaTela } from '../orcamento/custo.regras';
import { estadoDoOrcamento, folgaDoTeto, folgaParaACampanha, registrarAvisos } from '../orcamento/orcamento.consulta';
import {
  avisoDoOrcamento,
  frasePausaPeloOrcamento,
  fraseSemFolga,
  microsEmCentavos,
  niveisAtingidos,
  periodosCheios,
  voltaEm,
  type NivelAtingido,
} from '../orcamento/orcamento.regras';
import { TelemetriaService } from '../telemetria/telemetria.service';
import type { CriarCampanhaDto } from './dto/criar-campanha.dto';
import type { EditarCampanhaDto } from './dto/editar-campanha.dto';
import { chaveDaOrigem, normalizarCupom, normalizarOrigem } from '../../common/rastreio';
import { limiteDaMeta, publicoAntesDeDisparar, qualidadeDoNumero } from './antes-de-disparar.consulta';
import {
  DIAS_DO_RECEBEU,
  dicasAntesDeDisparar,
  LIMITE_PERIODO_DIAS,
  montarRitmo,
  recebeuAte,
  RITMO_JANELA_DIAS,
  RITMO_PERIODO_DIAS,
  type Dica,
  type QualidadeDoNumero,
  type RitmoDaLoja,
} from './antes-de-disparar.regras';
import { conferirCashbackDaFila } from './cashback-da-fila';
import {
  compararComControle,
  CONTROLE_PERCENTUAL,
  exigirTamanhoDoControle,
  sorteioDoControle,
  type ComparacaoComControle,
} from './controle.regras';
import {
  curvaDaConversao,
  origensDoLink,
  pelaCampanha,
  PELA_CAMPANHA_ZERADA,
  ritmoDaConversao,
  situacaoDasVendas,
  totaisDaConversao,
  TOTAIS_ZERADOS,
  vendasDoControle,
  type PelaCampanha,
  type SituacaoDasVendas,
} from './conversao.consulta';
import {
  lerJanela,
  montarCurva,
  rastreioDaCampanha,
  resumoDaConversao,
  type DiaDaCurva,
  type RastreioDaCampanha,
  type ResumoDaConversao,
} from './conversao.regras';
import { decidir, momentoNoFuso, type RegraDeEnvio } from './janela';
import {
  CAMPANHAS_MAXIMAS,
  lerPeriodo,
  totaisDoPeriodo,
  type CampanhaDoPeriodo,
  type TotaisDoPeriodo,
} from './resultados.regras';
import { rotuloDoPublico, type OrigemDaCampanha } from './rotulo-do-publico';
import {
  ehDeCashback,
  lerVariaveis,
  normalizarVariaveis,
  usaCashback,
  valorDaVariavel,
  variaveisEmSql,
  type VariavelDaLista,
} from './variaveis';

type Executor = { execute: (q: SQL) => Promise<unknown> };

export const TITULO_DESCADASTRADO = 'Pediu para sair';

/**
 * Tira da fila quem pediu para não receber mais mensagens.
 *
 * Vira `falhou` com o motivo, e não some da campanha: sumir faria o total não
 * bater com o que a pessoa montou, e ela não saberia por que alguém ficou de
 * fora. Nada é enviado, nada conta no consumo do plano.
 *
 * Uma única consulta para a campanha inteira — conferir contato a contato seria
 * uma ida ao banco por destinatário.
 *
 * Confere as DUAS formas do celular brasileiro (com e sem o 9º dígito): a
 * pessoa pode ter pedido para sair numa forma e estar na campanha na outra. É a
 * regra de `gemeoDoCelular` (common/telefone.ts), em SQL — e o cruzamento é por
 * igualdade (`formasDosContatos`), que usa índice: roda a cada rodada do envio,
 * sobre a fila inteira da campanha (ERR-018).
 */
export async function marcarDescadastrados(db: Executor, contaId: string, filtro: SQL): Promise<void> {
  await db.execute(sql`
    with m as materialized ${formasDosContatos(contaId, sql`c.opt_out = true`)}
    update campanha_destinatario d
       set status = 'falhou',
           erro_titulo = ${TITULO_DESCADASTRADO},
           erro_detalhe = 'Esta pessoa pediu para não receber mais mensagens da sua empresa. Nada foi enviado.',
           falhou_em = now()
      from m
     where d.conta_id = ${contaId}
       and ${filtro}
       and d.status = 'pendente'
       and d.telefone_e164 = m.telefone
  `);
}

/**
 * Recebeu campanha de MARKETING nos últimos `dias` — está em descanso.
 *
 * Conta a mensagem que saiu de verdade (enviada, entregue, lida) e a que está
 * saindo agora (`enviando`, de outra campanha na mesma rodada); falha não
 * conta, porque não chegou. As duas formas do celular valem juntas. Campanha
 * sem categoria gravada (antigas) conta como marketing: na dúvida, descansa.
 */
export function recebeuMarketingRecente(conta: SQL, telefone: SQL, dias: number, excetoCampanha?: SQL): SQL {
  return sql`exists (
    select 1
      from campanha_destinatario o
      join campanha oc on oc.id = o.campanha_id
     where o.conta_id = ${conta}
       ${excetoCampanha ? sql`and o.campanha_id <> ${excetoCampanha}` : sql``}
       and upper(coalesce(oc.modelo_categoria, 'MARKETING')) = 'MARKETING'
       and o.telefone_e164 in (${telefone}, ${gemeoEmSql(telefone)})
       and (o.status = 'enviando'
            or (o.status in ('enviada', 'entregue', 'lida')
                and o.enviada_em >= now() - make_interval(days => ${dias})))
  )`;
}

export const TITULO_DESCANSO = 'Em descanso';

export const MENSAGEM_SEM_SALDO =
  'Os disparos do seu plano acabaram neste ciclo. A campanha pode sair quando o ciclo virar ou com um plano maior.';

/**
 * Quantos disparos ainda cabem no plano da conta neste ciclo.
 *
 * `null` = sem teto: não limita. É o caso da conta sem plano e da conta ligada
 * ao Regem (`common/gratuidade-regem.ts`) — para ela vale só o limite da Meta.
 * O que conta como gasto:
 *
 * - `uso_ciclo.disparos` — o que a Meta já aceitou neste ciclo;
 * - destinatários em `enviando` — o que está saindo AGORA e ainda não entrou no
 *   contador. Sem eles, uma rodada leria o saldo antes de a anterior terminar
 *   de contar, e o plano seria ultrapassado exatamente em quem manda muito.
 */
export async function saldoDoPlano(db: Executor, contaId: string): Promise<number | null> {
  const r = (await db.execute(sql`
    select case when ${ligadaAoRegem(sql`c.id`)} then null else p.disparos_mes end as teto,
           coalesce(u.disparos, 0) as usados,
           (select count(*) from campanha_destinatario d
             where d.conta_id = c.id and d.status = 'enviando') as em_voo
      from conta c
      left join assinatura a on a.conta_id = c.id
      left join plano p on p.id = coalesce(a.plano_id, c.plano_id)
      left join uso_ciclo u on u.conta_id = c.id and u.ciclo_inicio = a.ciclo_inicio
     where c.id = ${contaId}
  `)) as { rows: { teto: number | null; usados: string | number; em_voo: string | number }[] };

  const linha = r.rows[0];
  if (!linha || linha.teto === null || linha.teto === undefined) return null;
  return Number(linha.teto) - Number(linha.usados) - Number(linha.em_voo);
}

export const MENSAGEM_INADIMPLENTE =
  'Os disparos estão parados por falta de pagamento do plano. Regularize em Conta e usuários → Plano e pagamento.';

/**
 * A conta pode enviar? `inadimplencia` quando não pode; `null` quando pode.
 *
 * Só os DISPAROS param — painel, contatos e modelos continuam, para o cliente
 * conseguir pagar e voltar. A carência (CARENCIA_DIAS) conta:
 *
 * - do fim do grátis, para quem nunca pagou (mesmo que o job ainda não tenha
 *   marcado a conta como inadimplente — a regra não depende do job ter rodado);
 * - de `inadimplente_desde`, para quem teve a cobrança recusada.
 *
 * Assinatura cancelada não envia. Conta sem assinatura nenhuma não é bloqueada
 * aqui (é conta interna ou legado; o teto do plano continua valendo).
 *
 * Conta ligada ao Regem nunca é bloqueada por cobrança: quem usa o Regem não
 * paga (`common/gratuidade-regem.ts`).
 */
export async function motivoDeBloqueio(db: Executor, contaId: string): Promise<'inadimplencia' | null> {
  const r = (await db.execute(sql`
    select a.status,
           ${ligadaAoRegem(sql`a.conta_id`)} as gratis_regem,
           (a.status = 'cortesia' and a.gratis_ate is not null
              and a.gratis_ate + make_interval(days => ${env.mercadoPago.carenciaDias}) <= now()) as gratis_vencido,
           (a.status = 'inadimplente'
              and coalesce(a.inadimplente_desde, now()) + make_interval(days => ${env.mercadoPago.carenciaDias}) <= now()) as carencia_vencida
      from assinatura a
     where a.conta_id = ${contaId}
  `)) as { rows: { status: string; gratis_regem: boolean; gratis_vencido: boolean; carencia_vencida: boolean }[] };

  const a = r.rows[0];
  if (!a || a.gratis_regem) return null;
  if (a.status === 'cancelada' || a.gratis_vencido || a.carencia_vencida) return 'inadimplencia';
  return null;
}

/**
 * O limite de envio da META, como a rodada precisa: quanto cabe agora.
 *
 * É outro teto, separado do plano: pessoas DIFERENTES alcançadas com modelo
 * numa janela MÓVEL de 24 horas, do portfólio inteiro (250 → 2.000 → 10.000 →
 * 100.000 → sem teto; ver `limite.regras.ts`). Conta todas as campanhas da
 * conta.
 *
 * `null` quando não há o que obedecer: sem teto, ou limite nunca lido — não
 * sabemos, e travar por falta de leitura pararia quem não precisa (o job de
 * limite relê de 6 em 6 horas).
 *
 * Conservador de propósito: conta também quem estava com a conversa aberta (a
 * Meta não conta) e quem está saindo agora. Errar para menos só atrasa a
 * campanha; errar para mais faz a Meta recusar.
 */
export interface CapacidadeDaMeta {
  limite: number;
  /** Alcançados nas últimas 24 h + os que estão saindo agora. */
  usados: number;
  /** Quando o envio mais antigo da janela completa 24 h — a próxima vaga. */
  liberaEm: Date | null;
}

export async function capacidadeDaMeta(db: Executor, contaId: string): Promise<CapacidadeDaMeta | null> {
  const r = (await db.execute(sql`
    select n.tier_limite as limite,
           (select count(distinct d.telefone_e164) from campanha_destinatario d
             where d.conta_id = ${contaId} and d.enviada_em > now() - interval '24 hours') as alcancados,
           (select count(*) from campanha_destinatario d
             where d.conta_id = ${contaId} and d.status = 'enviando') as em_voo,
           (select min(d.enviada_em) + interval '24 hours' from campanha_destinatario d
             where d.conta_id = ${contaId} and d.enviada_em > now() - interval '24 hours') as libera_em
      from wa_numero n
     where n.conta_id = ${contaId} and n.status = 'registrado'
     order by n.tier_em desc nulls last
     limit 1
  `)) as {
    rows: { limite: number | null; alcancados: string | number; em_voo: string | number; libera_em: unknown }[];
  };

  const linha = r.rows[0];
  if (!linha || linha.limite === null || linha.limite === undefined) return null;
  return {
    limite: Number(linha.limite),
    usados: Number(linha.alcancados ?? 0) + Number(linha.em_voo ?? 0),
    liberaEm: linha.libera_em ? new Date(String(linha.libera_em)) : null,
  };
}

/**
 * Recusas da Meta que pedem para DESACELERAR a campanha inteira (ritmo e teto
 * de chamadas), e não só adiar um destinatário.
 */
const DESACELERA = new Set([130429, 80007]);

/** Quantas vezes, no máximo, tentamos de novo um destinatário que a Meta recusou por ritmo ou instabilidade. */
export const MAX_TENTATIVAS_ENVIO = 3;

/**
 * Espera até a próxima tentativa: a que a Meta pede, dobrando a cada nova
 * recusa, até 1 hora. O que ela manda esperar um dia (131049), espera um dia —
 * insistir antes disso ela pune.
 */
export function esperaDaNovaTentativa(baseSegundos: number | undefined, tentativasFeitas: number): number {
  const base = baseSegundos && baseSegundos > 0 ? baseSegundos : 60;
  if (base >= 86_400) return base;
  return Math.min(base * 2 ** tentativasFeitas, 3_600);
}

/**
 * O que a tela diz de uma falha definitiva de envio.
 *
 * Duas falhas precisam de texto próprio, porque a explicação padrão do erro
 * promete o que não vai acontecer ("tentamos de novo automaticamente"):
 * a rede que caiu no meio do envio (não reenviamos — pode ter chegado) e a
 * recusa que continuou depois de todas as novas tentativas.
 */
export function detalheDaFalha(g: ErroGraph | null, tentativasFeitas: number): string {
  if (!g) return 'Não conseguimos enviar esta mensagem.';
  if (g.status === 0) {
    return 'A conexão com a Meta caiu durante o envio e não dá para saber se a mensagem chegou. Para não correr o risco de enviar duas vezes, ela não foi reenviada.';
  }
  if (g.retentavel) {
    return `A Meta recusou ${tentativasFeitas + 1} vezes seguidas (${g.traduzido.titulo.toLowerCase()}).`;
  }
  return g.traduzido.explicacao;
}

/** A frase de `detalheDaFalha` para a recusa que continuou depois de todas as tentativas. */
const DESISTENCIA = /^A Meta recusou \d+ vezes seguidas/;

/** Falha gravada antes do catálogo conhecer o código: a frase da Meta ia dentro do detalhe. */
const DETALHE_DE_CODIGO_SEM_CATALOGO = /^A Meta respondeu: "([\s\S]*)"\. Este código ainda não está mapeado/;

/** O que cada falha de destinatário tem gravado. */
interface FalhaGravada {
  status: string;
  erroCodigo: number | null;
  erroTitulo: string | null;
  erroDetalhe: string | null;
  erroMeta: string | null;
}

/**
 * A falha de um destinatário como a tela mostra: o que houve, o que fazer, quem
 * resolve e onde.
 *
 * Com código da Meta, a explicação sai do CATÁLOGO na hora da leitura — não da
 * frase gravada no dia da falha. Assim a falha antiga ganha o texto de hoje
 * (inclusive a que foi gravada como "código não mapeado", com a frase da Meta
 * em inglês). A exceção é a recusa passageira que desistiu: aí a frase gravada
 * diz quantas vezes tentamos, e ela fica.
 *
 * Sem código, a falha é nossa (sem valor para o título, pediu para sair, rede
 * que caiu no meio): a frase gravada já é a explicação.
 *
 * `pagamentoUrl`: a página de pagamento da conta na Meta. A Meta nem sempre
 * manda o endereço na frase do 131042; quando não manda, o botão usa este.
 */
export function erroDoDestinatario(l: FalhaGravada, pagamentoUrl: string | null = null): ErroParaTela | null {
  if (l.status !== 'falhou') return null;
  if (l.erroCodigo == null) {
    if (!l.erroTitulo && !l.erroDetalhe) return null;
    return {
      codigo: null,
      titulo: l.erroTitulo ?? 'Falha no envio',
      explicacao: l.erroDetalhe ?? 'Não conseguimos enviar esta mensagem.',
      acao: null,
      quem: null,
      tela: null,
      link: null,
      daMeta: null,
    };
  }
  const daMeta = l.erroMeta ?? DETALHE_DE_CODIGO_SEM_CATALOGO.exec(l.erroDetalhe ?? '')?.[1] ?? null;
  const desistiu = DESISTENCIA.test(l.erroDetalhe ?? '');
  return comLinkDoPagamento(
    erroParaTela(traduzirErroMeta(l.erroCodigo, daMeta), {
      definitivo: true,
      explicacao: desistiu ? l.erroDetalhe!.replace(' Para não insistir, esta mensagem não foi reenviada.', '') : null,
    }),
    pagamentoUrl,
  );
}

/** O código da Meta para "o pagamento da conta do WhatsApp não está em ordem". */
const ERRO_DE_PAGAMENTO = 131042;

/** O erro de pagamento sempre tem o botão: o endereço que a Meta mandou, ou o da conta. */
function comLinkDoPagamento(erro: ErroParaTela, pagamentoUrl: string | null): ErroParaTela {
  if (erro.codigo !== ERRO_DE_PAGAMENTO || erro.link || !pagamentoUrl) return erro;
  return { ...erro, link: { rotulo: ROTULO_DO_PAGAMENTO_NA_META, url: pagamentoUrl } };
}

/** O que acontece com um destinatário depois da tentativa de envio. */
type ResultadoEnvio =
  | { tipo: 'enviada' }
  | { tipo: 'falhou' }
  | { tipo: 'nova_tentativa' }
  | { tipo: 'desacelerar'; esperaSegundos: number }
  /**
   * A Meta recusou por algo que não é desta pessoa — o MODELO, ou a CONTA
   * (pagamento, restrição, credencial): a rodada para e a campanha pausa.
   */
  | { tipo: 'pausar'; motivo: PausaPorErro; codigo: number; daMeta: string };

/** O título de um modelo aceita até 60 caracteres — o valor da variável também não passa disso. */
const LIMITE_VARIAVEL_DO_TITULO = 60;

/** De onde a variável do título pode sair. Cashback fica de fora: o valor muda entre a montagem e o envio. */
const ORIGENS_DO_TITULO: readonly string[] = ['fixo', 'nome', 'primeiro_nome'];

/** A campanha ativa que está esperando, e até quando. */
export interface EsperaDaCampanha {
  /** `limite_meta`: a conta já alcançou o limite de 24 h; `ritmo`: a Meta pediu calma. */
  motivo: 'limite_meta' | 'ritmo';
  ate: Date | null;
  /** O limite de pessoas por 24 h, quando o motivo é ele. */
  limite: number | null;
}

/**
 * Devolve à fila as campanhas pausadas por falta de disparos.
 *
 * Chamado quando o saldo pode ter voltado: ciclo virou, plano mudou. Não confere
 * o saldo de cada conta — o worker confere na rodada seguinte e, se ainda não
 * houver, pausa de novo. Uma consulta só em vez de uma conta por vez.
 */
export async function retomarPausadasPorTeto(
  db: Executor,
  contaIds?: string[],
  motivos: ('teto_plano' | 'inadimplencia')[] = ['teto_plano'],
): Promise<number> {
  const filtro =
    contaIds && contaIds.length
      ? sql`and conta_id in (${sql.join(contaIds.map((id) => sql`${id}`), sql`, `)})`
      : sql``;
  const r = (await db.execute(sql`
    update campanha set status = 'agendada', pausa_motivo = null
     where status = 'pausada'
       and pausa_motivo in (${sql.join(motivos.map((m) => sql`${m}`), sql`, `)})
       ${filtro}
    returning id
  `)) as { rows: unknown[] };
  return r.rows.length;
}

/** Estados em que a campanha ainda tem trabalho para o worker. */
export const ESTADOS_ATIVOS = ['agendada', 'enviando'] as const;

/** As pausas que nascem de um erro da Meta, e por isso guardam o código dele. */
const PAUSAS_POR_ERRO: readonly string[] = ['modelo', 'conta_meta', 'conexao'];

/** Quantos motivos de falha o detalhe da campanha lista. */
const LIMITE_MOTIVOS_DE_FALHA = 12;

/**
 * Quantas mensagens por rodada, no máximo.
 *
 * Pequeno de propósito: a rodada fala com a Meta uma vez por destinatário, e
 * uma rodada longa atrasa as campanhas de todas as outras contas que esperam
 * a vez. Vinte por rodada, a cada poucos segundos, mantém a fila andando para
 * todo mundo.
 */
const LOTE_POR_RODADA = 20;

/** Quantos destinatários a tela da campanha recebe, no máximo. */
const LIMITE_DESTINATARIOS_TELA = 500;

/** Depois de quanto tempo um destinatário em "enviando" é considerado preso. */
const MINUTOS_PRESO = 10;

/** O público montado: quantos entraram, a lista (se foi lista) e o nome que o cartão mostra. */
interface PublicoMontado {
  total: number;
  listaId: string | null;
  origem: OrigemDaCampanha;
  rotulo: string | null;
  /** De onde sai cada variável (lista e "Da base"); nulo para números digitados. */
  variaveis: VariavelDaLista[] | null;
  /** O público montado com regras: as regras e a parte que valeram (a foto) e o público salvo. Nulo nas outras origens. */
  regras: (RegrasDaCampanha & { publicoSalvoId: string | null }) | null;
  /** Quantos foram para o grupo de controle (F5); 0 sem grupo. */
  controle: number;
}

/** As colunas das regras (migration 053): preenchidas na origem `regras`, limpas nas outras (a edição pode trocar a origem). */
function regrasParaGravar(publico: PublicoMontado): { publicoRegras: RegrasDaCampanha | null; publicoSalvoId: string | null } {
  return {
    publicoRegras: publico.regras ? { regras: publico.regras.regras, parte: publico.regras.parte } : null,
    publicoSalvoId: publico.regras?.publicoSalvoId ?? null,
  };
}

/** O que o modelo exige no envio, resolvido para esta campanha. */
interface EnvioDaCampanha {
  /** O que vai para `campanha.envio`; nulo = só as variáveis do corpo. */
  plano: PlanoDeEnvio | null;
  /** De onde sai a variável do título, quando o modelo tem uma. */
  variavelCabecalho: VariavelDaLista | null;
}

/** A prévia de "Quem recebe": quantos podem receber, quantos estão em descanso e em que período pedem. */
export interface PreviaDoPublico {
  total: number;
  descanso: { dias: number; emDescanso: number };
  horario: SugestaoDeHorario;
  /**
   * Com variável de cashback, `total` é só quem tem cashback válido; aqui, de
   * quantos do público (quem pode receber). Nulo sem variável de cashback.
   */
  cashback: { doPublico: number } | null;
  /**
   * O custo estimado na Meta para este público, pela categoria do modelo que a
   * tela escolheu. Nulo enquanto não há modelo escolhido.
   */
  custo: CustoParaTela | null;
  /**
   * Com "mandar só para uma parte" (origem `regras`), `total` é o da parte; aqui,
   * quantos podem receber no público inteiro. Nulo sem parte.
   */
  publicoInteiro: number | null;
}

/** O teto do disparo aprovado pelo pedido e quanto a campanha já gastou dele, pela mesma conta do worker. */
export interface TetoDoDisparo {
  tetoCentavos: number;
  gastoCentavos: number;
  moeda: string | null;
  pedidoId: string;
  aplicativo: string;
  aprovadoPor: string | null;
  aprovadoEm: Date | null;
  /** O teto não consegue contar agora (a moeda da conta mudou, ou falta tarifa): o envio está parado. */
  semComoContar: 'moeda' | 'tarifa' | null;
}

export interface ResumoCampanha {
  id: string;
  nome: string;
  modeloNome: string;
  modeloIdioma: string;
  status: string;
  /** conexao | teto_plano | inadimplencia | manual | modelo | conta_meta | orcamento — só quando pausada. */
  pausaMotivo: string | null;
  /**
   * Só na pausa pelo orçamento de disparos: qual teto encheu, em uma frase
   * pronta, e quando a campanha volta sozinha (a virada do período).
   */
  pausaTexto: string | null;
  pausaAte: Date | null;
  /**
   * O erro da Meta que pausou a campanha (modelo, conta_meta ou conexao): o que
   * houve, o que fazer e onde. Nulo nas outras pausas.
   */
  pausaErro: ErroParaTela | null;
  /**
   * Por que as mensagens falharam, do motivo mais comum para o menos — só no
   * detalhe da campanha. É o que guia quem tem 300 falhas: lê três motivos, não
   * trezentas linhas.
   */
  falhasPorMotivo?: Array<{ total: number; erro: ErroParaTela }>;
  /**
   * Quanto a campanha custa na Meta — a estimativa antes de disparar, o gasto e
   * o que ainda pode sair depois. Só no detalhe: é uma contagem da campanha
   * inteira, e a lista de campanhas não paga por ela.
   */
  custo?: CustoParaTela;
  /** O teto do disparo aprovado e o gasto dele (Hub DMS, F5 parte B). Só no detalhe, e só na campanha disparada por pedido. */
  tetoDoDisparo?: TetoDoDisparo | null;
  /** De onde sai a variável do título do modelo; nulo quando o modelo não tem. */
  variavelCabecalho: { origem: string; valor: string } | null;
  /** O arquivo do topo escolhido NESTA campanha (`midia:<id>`); nulo = o do modelo. */
  midiaCabecalho: string | null;
  /** O código do cupom digitado NESTA campanha; nulo = o do modelo. */
  cupomCodigo: string | null;
  criadoEm: Date;
  iniciadaEm: Date | null;
  concluidaEm: Date | null;
  /** Contagem por status, derivada dos destinatários — nunca de contador guardado. */
  porStatus: Record<string, number>;
  total: number;
  /** A lista de contatos de onde saiu o público; nulo quando os números foram digitados. */
  listaNome: string | null;
  /** A categoria do modelo, traduzida: marketing, utilidade, autenticação. */
  modeloCategoria: string | null;
  /** De onde saiu o público (lista, números, base, importação, perfil, público, regras) e o nome dele no cartão. */
  publicoOrigem: string | null;
  publicoRotulo: string | null;
  /** Na origem `regras`: as regras e a parte usadas na montagem, para reabrir o rascunho como está. */
  publicoRegras: RegrasDaCampanha | null;
  /** O público salvo de onde vieram as regras. */
  publicoSalvoId: string | null;
  /** O que a tela de edição precisa para reabrir a campanha como ela está. */
  modeloId: string | null;
  listaId: string | null;
  janelaDias: number[];
  janelaInicio: string | null;
  janelaFim: string | null;
  pausaSegundos: number;
  maxPorDia: number | null;
  maxPorSemana: number | null;
  maxPorMes: number | null;
  /**
   * Por que uma campanha ativa não está saindo agora, e até quando. Nulo
   * quando nada a segura. Não é pausa: ela continua sozinha.
   */
  espera: EsperaDaCampanha | null;
  /** Quantas pessoas responderam à mensagem (só o fato; o texto não é guardado). */
  respondidas: number;
  /** O grupo de controle (F5): quanto do público e quantas pessoas NÃO recebem; nulo = sem grupo. Fora de `total`. */
  grupoDeControle: { percentual: number; pessoas: number } | null;
  /** O descanso desta campanha, em dias; nulo = sem descanso. */
  descansoDias: number | null;
  /** O produto que montou a campanha pela porta MCP (ex.: `liame`); nulo = uma pessoa, na tela. */
  integracaoProduto: string | null;
}

/** A variável do título gravada no plano, para a tela reabrir o rascunho preenchido. */
function variavelDoTitulo(plano: PlanoDeEnvio | null): { origem: string; valor: string } | null {
  const cab = plano?.cabecalho;
  return cab?.tipo === 'texto' && cab.origem ? { origem: cab.origem, valor: cab.valor ?? '' } : null;
}

/** O que a pessoa escolheu para uma campanha, no lugar do que o modelo traz. Nulo = o do modelo. */
interface EscolhasDoEnvio {
  midiaCabecalho: string | null;
  cupomCodigo: string | null;
}

function escolhasDoPlano(plano: PlanoDeEnvio | null): EscolhasDoEnvio {
  const cab = plano?.cabecalho;
  return {
    midiaCabecalho: cab && cab.tipo !== 'texto' && cab.escolhida ? cab.midia : null,
    cupomCodigo: plano?.cupom?.escolhido ? plano.cupom.codigo : null,
  };
}

/** Na edição: campo ausente mantém o que a campanha tem; `null` volta para o do modelo. */
function escolhasDaEdicao(dto: Partial<EscolhasDoEnvio>, antes: PlanoDeEnvio | null): EscolhasDoEnvio {
  const tinha = escolhasDoPlano(antes);
  return {
    midiaCabecalho: dto.midiaCabecalho === undefined ? tinha.midiaCabecalho : dto.midiaCabecalho,
    cupomCodigo: dto.cupomCodigo === undefined ? tinha.cupomCodigo : dto.cupomCodigo,
  };
}

const NOME_DO_ARQUIVO: Record<TipoDeMidia, string> = { image: 'a imagem', video: 'o vídeo', document: 'o documento' };

/** A conversão de uma campanha (o detalhe): o resumo, a curva dia a dia e de onde vêm as vendas. */
export interface ConversaoDaCampanha extends ResumoDaConversao {
  vendas: SituacaoDasVendas;
  curva: DiaDaCurva[];
  /** O cupom e a origem do link desta campanha e os pedidos que os usaram na janela (F4). */
  rastreio: RastreioDaCampanha & PelaCampanha;
  /** Quem recebeu × o grupo de controle (F5), na mesma janela; nulo sem grupo de controle. */
  controle: ComparacaoComControle | null;
}

/** As origens de link que já apareceram nos pedidos (para escolher a da campanha). */
export const DIAS_DAS_ORIGENS = 90;

/** O quadro "Antes de disparar" (plano de conversão, F3): os números e as dicas, por regra fixa. */
export interface AntesDeDisparar {
  /** Quem ainda vai receber: os pendentes da campanha. */
  publico: number;
  /** Modelo de marketing (ou sem categoria gravada): o descanso e o limite por pessoa da Meta valem. */
  marketing: boolean;
  /** Quantos do público receberam marketing de outra campanha nas últimas 24 h, em 3 e em 7 dias. */
  recebeuMarketing: Array<{ dias: number; pessoas: number }>;
  /** O descanso desta campanha (nulo = sem descanso) e quantos ele tira hoje. */
  descanso: { dias: number | null; tira: number };
  /** Nulo: a conta não tem de onde ler vendas. */
  ritmo: RitmoDaLoja | null;
  vendas: SituacaoDasVendas;
  /** O marketing que a Meta aceitou nos últimos 30 dias e quanto ela segurou (131049). */
  limiteDaMeta: { periodoDias: number; enviadas: number; seguradas: number; seguradasDoPublico24h: number };
  /** A qualidade do número que envia; nulo sem número pronto. */
  qualidade: { numero: QualidadeDoNumero; lidaEm: Date | null } | null;
  dicas: Dica[];
}

/** A conversão das campanhas da lista, na mesma janela. */
export interface ConversaoDasCampanhas {
  janelaDias: number;
  vendas: SituacaoDasVendas;
  campanhas: Record<string, ResumoDaConversao>;
}

/** Os resultados do período (F6): as campanhas disparadas nele, com as vendas de cada uma, e os totais. */
export interface ResultadosDoPeriodo {
  de: string;
  ate: string;
  janelaDias: number;
  vendas: SituacaoDasVendas;
  totais: TotaisDoPeriodo;
  campanhas: CampanhaDoPeriodo[];
  /** Passou de 500 campanhas: a lista e os totais são das 500 mais recentes. */
  limitado: boolean;
}

@Injectable()
export class CampanhaService {
  private readonly log = new Logger('Campanha');

  constructor(
    private readonly ctx: ContextoDb,
    private readonly meta: MetaService,
    private readonly graph: GraphService,
    private readonly auditoria: AuditoriaService,
    private readonly telemetria: TelemetriaService,
    private readonly avisos: AvisoService,
    private readonly midias: MidiaService,
    private readonly saude: SaudeService,
  ) {}

  /** Cria a campanha com os destinatários em `pendente`. Nada é enviado aqui. */
  async criar(
    contaId: string,
    // Nulo quando quem monta é um aplicativo conectado (porta MCP), e não uma pessoa.
    usuarioId: string | null,
    dto: CriarCampanhaDto,
    papel: 'dono' | 'operador' = 'operador',
  ): Promise<{ id: string }> {
    // Recusa cedo: sem WhatsApp conectado a campanha não teria como sair, e
    // deixar criar para falhar no disparo só adianta a frustração.
    const credencial = await this.meta.tokenDaConta(contaId);
    if (!credencial) {
      throw new BadRequestException(
        'Conecte sua conta do WhatsApp antes de criar uma campanha.',
      );
    }

    // Normaliza ANTES de qualquer outra coisa, por dois motivos.
    //
    // É este valor que vai para a Meta: quando a validação e a gravação usam
    // funções diferentes, o número que passou no formulário não é o número que
    // sai — foi assim que "21989751705", sem o 55, virou um destinatário
    // internacional inexistente e um erro da Meta que não explicava nada.
    //
    // E é por ele que a duplicidade tem de ser medida: "21989751705" e
    // "5521989751705" são a MESMA pessoa. Comparar o texto cru deixaria os dois
    // passarem aqui para estourar depois no índice único, com uma mensagem do
    // banco que ninguém entende.
    // Antes de gravar qualquer coisa: número inválido ou repetido recusa aqui.
    if (dto.destinatarios?.length) this.conferirNumeros(dto.destinatarios);
    this.conferirTetos(dto.maxPorDia, dto.maxPorSemana, dto.maxPorMes);

    // O modelo é lido da Meta, não do que a tela mandou: nome, idioma, id e
    // categoria que entram na campanha são os dela.
    const modelo = await this.conferirModelo(contaId, dto);
    this.conferirVariaveis(
      modelo,
      dto.destinatarios?.length
        ? dto.destinatarios.map((d) => d.variaveis?.length ?? 0)
        : [dto.variaveisLista?.length ?? 0],
    );
    // E o que o modelo pede além do texto: a mídia, o cupom, a oferta, a
    // variável do título. Faltando a origem de um deles, recusa aqui.
    const envio = await this.envioDoModelo(contaId, modelo, dto.variavelCabecalho, Boolean(dto.destinatarios?.length), {
      midiaCabecalho: dto.midiaCabecalho ?? null,
      cupomCodigo: dto.cupomCodigo ?? null,
    });

    // Descanso entre campanhas: o número da conta é COPIADO para a campanha
    // agora — mudar o da conta depois não mexe em campanha já criada. Só para
    // modelo de marketing; liberar (mandar mesmo para quem está em descanso) é
    // decisão do dono.
    if (dto.ignorarDescanso && papel !== 'dono') {
      throw new ForbiddenException('Só o dono da conta pode enviar para quem está em descanso.');
    }
    const [config] = await this.ctx.db
      .select({ dias: conta.descansoMarketingDias })
      .from(conta)
      .where(eq(conta.id, contaId))
      .limit(1);
    // A categoria decide o descanso — por isso é a da Meta, não a que a tela mandou.
    const ehMarketing = modelo.categoria.toUpperCase() === 'MARKETING';
    const descansoDias = ehMarketing && !dto.ignorarDescanso && (config?.dias ?? 0) > 0 ? config!.dias : null;

    const [criada] = await this.ctx.db
      .insert(campanha)
      .values({
        contaId,
        nome: dto.nome.trim(),
        modeloId: modelo.id,
        modeloNome: modelo.nome,
        modeloIdioma: modelo.idioma,
        modeloCategoria: modelo.categoria,
        envio: envio.plano,
        status: 'rascunho',
        criadaPor: usuarioId,
        integracaoProduto: autorDaIntegracao()?.produto ?? null,
        janelaDias: dto.janelaDias ?? [],
        // Só grava a janela quando vier COMPLETA. Início sem fim não é uma
        // regra: é um formulário pela metade, e tratá-lo como janela deixaria
        // a campanha parada por uma decisão que ninguém tomou.
        janelaInicio: dto.janelaInicio && dto.janelaFim ? dto.janelaInicio : null,
        janelaFim: dto.janelaInicio && dto.janelaFim ? dto.janelaFim : null,
        pausaSegundos: dto.pausaSegundos ?? 0,
        maxPorDia: dto.maxPorDia ?? null,
        maxPorSemana: dto.maxPorSemana ?? null,
        maxPorMes: dto.maxPorMes ?? null,
        descansoDias,
      })
      .returning({ id: campanha.id });

    const publico = await this.montarPublico(contaId, criada!.id, {
      ...dto,
      variavelCabecalho: envio.variavelCabecalho,
      // O grupo de controle (F5) só quando pedido; a porta MCP e o app não pedem.
      controlePercentual: dto.grupoDeControle === true ? CONTROLE_PERCENTUAL : null,
    });
    const totalDestinatarios = publico.total;

    await this.ctx.db
      .update(campanha)
      .set({
        listaId: publico.listaId,
        publicoOrigem: publico.origem,
        publicoRotulo: publico.rotulo,
        variaveisLista: publico.variaveis,
        controlePercentual: publico.controle > 0 ? CONTROLE_PERCENTUAL : null,
        ...regrasParaGravar(publico),
      })
      .where(eq(campanha.id, criada!.id));

    // Já na montagem: a pessoa vê, antes de disparar, quem não vai receber e
    // por quê — em vez de descobrir no relatório depois.
    await marcarDescadastrados(this.ctx.db, contaId, sql`d.campanha_id = ${criada!.id}`);
    await marcarSemWhatsappNaFila(this.ctx.db, contaId, sql`d.campanha_id = ${criada!.id}`);

    await this.auditoria.registrar({
      contaId,
      atorTipo: 'usuario',
      atorUsuarioId: usuarioId,
      acao: 'campanha.criada',
      entidade: 'campanha',
      entidadeId: criada!.id,
      detalhe: {
        nome: dto.nome,
        modelo: modelo.nome,
        destinatarios: totalDestinatarios,
        lista: publico.listaId,
        publico: publico.origem,
        publicoRotulo: publico.rotulo,
        descansoDias,
        descansoLiberadoPeloDono: Boolean(dto.ignorarDescanso && ehMarketing),
        grupoDeControle: publico.controle,
      },
    });

    return { id: criada!.id };
  }

  /**
   * O modelo escolhido, como a Meta o tem agora.
   *
   * A campanha guardava nome, idioma, id e categoria do jeito que a tela
   * mandava. A tela só oferece modelo aprovado, mas a tela não é a trava: um
   * pedido montado à mão criava campanha com modelo que não existe, que a Meta
   * recusou, ou com a categoria trocada — e é a categoria que decide o descanso
   * entre promoções. Aqui o servidor lê a lista da Meta (a mesma que alimenta
   * a tela) e passa a valer o que ELA diz.
   *
   * Pelo id quando ele vem; senão por nome e idioma. Sem a Meta no ar não há
   * como conferir, e a campanha não é criada: a tela também não teria lista
   * de modelos para mostrar.
   */
  private async conferirModelo(
    contaId: string,
    escolha: { modeloId?: string | null; modeloNome: string; modeloIdioma: string },
  ): Promise<ModeloDeMensagem> {
    const modelos = await this.meta.modelos(contaId);
    const modelo =
      (escolha.modeloId ? modelos.find((m) => m.id === escolha.modeloId) : undefined) ??
      modelos.find((m) => m.nome === escolha.modeloNome && m.idioma === escolha.modeloIdioma);

    if (!modelo) {
      throw new BadRequestException(
        `O modelo "${escolha.modeloNome}" não está mais na sua conta da Meta. Escolha outro modelo.`,
      );
    }
    if (modelo.status !== MODELO_APROVADO) {
      throw new BadRequestException(
        `O modelo "${modelo.nome}" está ${modelo.status} na Meta e não pode ser disparado. Escolha um modelo aprovado.`,
      );
    }
    return modelo;
  }

  /**
   * A campanha traz um valor para cada variável do texto — nem a mais, nem a
   * menos. Com a conta errada a Meta recusa TODAS as mensagens (132000), e a
   * pessoa só descobriria depois de disparar.
   *
   * `quantas` = quantos valores vieram: um número para o público que sai da
   * base, um por destinatário quando os números são digitados.
   */
  private conferirVariaveis(modelo: ModeloDeMensagem, quantas: number[]): void {
    const errada = quantas.find((n) => n !== modelo.variaveis);
    if (errada === undefined) return;
    const usa =
      modelo.variaveis === 0
        ? 'não usa variável'
        : modelo.variaveis === 1
          ? 'usa 1 variável'
          : `usa ${modelo.variaveis} variáveis`;
    throw new BadRequestException(
      `O modelo "${modelo.nome}" ${usa} e a campanha trouxe ${errada}. Escolha o modelo de novo e preencha as variáveis.`,
    );
  }

  /** Quantos valores de variável a campanha já tem gravados (um número por tamanho diferente). */
  private async variaveisGravadas(
    contaId: string,
    alvo: { id: string; variaveisLista: unknown },
  ): Promise<number[]> {
    const daLista = lerVariaveis(alvo.variaveisLista);
    if (daLista) return [daLista.length];
    const r = await this.ctx.db.execute(sql`
      select distinct jsonb_array_length(variaveis) as n
        from campanha_destinatario
       where conta_id = ${contaId} and campanha_id = ${alvo.id}
    `);
    return (r.rows as Array<{ n: number | string }>).map((l) => Number(l.n));
  }

  /**
   * O que o modelo pede no envio além das variáveis do corpo, com a origem de
   * cada coisa já resolvida — é o que fica em `campanha.envio`.
   *
   * A FORMA vem da Meta (`modelo.exige`): tem imagem no cabeçalho, em que
   * posição está o botão do cupom, quantos cartões. Os VALORES, nesta ordem:
   *
   * 1. o que a pessoa escolheu para ESTA campanha (arquivo do topo, cupom);
   * 2. o modelo como foi criado no Regemcast: a mídia que o dono subiu, o
   *    código do cupom, as horas da oferta (decisões do dono, 01/10/2026);
   * 3. o arquivo de exemplo que a Meta guarda (`modelo.amostra`), puxado agora.
   *    É o que faz o modelo que JÁ EXISTIA na conta do cliente, aprovado, servir
   *    para disparo (pedido do dono, 28/11/2026; ERR-061).
   *
   * O cupom não usa o passo 3: o código de exemplo pode não ser o da promoção, e
   * mandar o código errado para a base inteira não tem volta. Faltando a origem
   * de um valor, a recusa diz qual e o que fazer, em vez de a campanha sair e a
   * Meta recusar todas as mensagens.
   */
  private async envioDoModelo(
    contaId: string,
    modelo: ModeloDeMensagem,
    variavelCabecalho: VariavelDaLista | undefined,
    numerosDigitados: boolean,
    escolhas: EscolhasDoEnvio,
  ): Promise<EnvioDaCampanha> {
    const pede = modelo.exige;
    if (pede.semSuporte.length) {
      throw new BadRequestException(
        `O modelo "${modelo.nome}" ainda não pode ser disparado por aqui: ${pede.semSuporte.join('; ')}.`,
      );
    }
    if (soPedeOCorpo(pede)) return { plano: null, variavelCabecalho: null };

    const plano: PlanoDeEnvio = {};
    let variavel: VariavelDaLista | null = null;

    const pedeMidiaOuCupom =
      (pede.cabecalho !== null && pede.cabecalho !== 'texto') || pede.cupomNoBotao !== null || pede.cartoes.length > 0;
    const local = pedeMidiaOuCupom || pede.oferta ? await this.modeloDoRegemcast(contaId, modelo) : null;

    if (pede.cabecalho === 'texto') {
      variavel = this.variavelDoTituloConferida(modelo, variavelCabecalho, numerosDigitados);
      plano.cabecalho = { tipo: 'texto', origem: variavel.origem, valor: variavel.valor };
    } else if (pede.cabecalho !== null) {
      plano.cabecalho = await this.arquivoDoTopo(contaId, modelo, pede.cabecalho, local?.cabecalhoMidia ?? null, escolhas);
    }

    if (pede.oferta) plano.oferta = { horas: local?.ltoHoras ?? HORAS_DA_OFERTA_PADRAO };

    if (pede.cupomNoBotao !== null) {
      const botoes = Array.isArray(local?.botoes) ? (local.botoes as Array<{ tipo?: string; texto?: string }>) : [];
      const digitado = (escolhas.cupomCodigo ?? '').trim();
      const codigo = digitado || (botoes.find((b) => b?.tipo === 'COPY_CODE')?.texto ?? '').trim();
      if (!codigo) {
        throw new BadRequestException(
          local
            ? `O modelo "${modelo.nome}" tem botão de copiar código, mas o código não está no modelo. Edite o modelo e preencha o código.`
            : `O modelo "${modelo.nome}" tem botão de copiar código e veio da sua conta da Meta. Informe o código do cupom desta campanha.`,
        );
      }
      plano.cupom = { indice: pede.cupomNoBotao, codigo, ...(digitado ? { escolhido: true as const } : {}) };
    }

    if (pede.cartoes.length) {
      const cartoes = Array.isArray(local?.cartoes) ? (local.cartoes as Array<{ imagem?: string }>) : [];
      if (local && cartoes.length !== pede.cartoes.length) {
        throw new BadRequestException(
          `O carrossel "${modelo.nome}" tem ${pede.cartoes.length} cartões na Meta e ${cartoes.length} aqui. Abra o modelo e salve de novo antes de disparar.`,
        );
      }
      plano.cartoes = [];
      // Um de cada vez: cada arquivo puxado abre a sua transação, e dez juntos tomariam o pool.
      for (let i = 0; i < pede.cartoes.length; i++) {
        const { tipo, respostas } = pede.cartoes[i]!;
        const guardada = (cartoes[i]?.imagem ?? '').trim();
        const midia =
          guardada && (await this.midias.disponivelParaEnvio(contaId, guardada))
            ? guardada
            : await this.puxarAmostra(contaId, modelo.amostra?.cartoes[i], tipo, `${modelo.nome}-cartao-${i + 1}`);
        if (!midia) {
          throw new BadRequestException(
            local
              ? `A imagem do cartão ${i + 1} do carrossel "${modelo.nome}" não está mais disponível. Edite o modelo e envie a imagem de novo.`
              : `A Meta não entregou o arquivo do cartão ${i + 1} do carrossel "${modelo.nome}". Crie o carrossel em Modelos para disparar por aqui.`,
          );
        }
        plano.cartoes.push({ tipo, midia, respostas });
      }
    }

    return { plano, variavelCabecalho: variavel };
  }

  /** O arquivo do topo: o escolhido na campanha, o do modelo no Regemcast, ou o exemplo que a Meta guarda. */
  private async arquivoDoTopo(
    contaId: string,
    modelo: ModeloDeMensagem,
    tipo: TipoDeMidia,
    doRegemcast: string | null,
    escolhas: EscolhasDoEnvio,
  ): Promise<NonNullable<PlanoDeEnvio['cabecalho']>> {
    const escolhida = (escolhas.midiaCabecalho ?? '').trim();
    if (escolhida) {
      if (!(await this.midias.disponivelParaEnvio(contaId, escolhida))) {
        throw new BadRequestException('O arquivo escolhido para o topo da mensagem não está mais disponível. Escolha de novo.');
      }
      const id = escolhida.slice(PREFIXO_MIDIA.length);
      const formato = (await this.midias.formatosDe(contaId, [id])).get(id);
      if (formato !== tipo.toUpperCase()) {
        throw new BadRequestException(
          `O modelo "${modelo.nome}" leva ${NOME_DO_ARQUIVO[tipo]} no topo, e o arquivo escolhido é de outro tipo. Escolha de novo.`,
        );
      }
      return { tipo, midia: escolhida, escolhida: true };
    }

    const guardada = (doRegemcast ?? '').trim();
    if (guardada && (await this.midias.disponivelParaEnvio(contaId, guardada))) return { tipo, midia: guardada };

    const puxada = await this.puxarAmostra(contaId, modelo.amostra?.cabecalho, tipo, modelo.nome);
    if (puxada) return { tipo, midia: puxada };

    throw new BadRequestException(
      `Não temos ${NOME_DO_ARQUIVO[tipo]} que vai no topo do modelo "${modelo.nome}", e a Meta não entregou o arquivo de exemplo. Escolha o arquivo nesta campanha para disparar.`,
    );
  }

  private async puxarAmostra(
    contaId: string,
    endereco: string | null | undefined,
    tipo: TipoDeMidia,
    nome: string,
  ): Promise<string | null> {
    return endereco ? this.midias.puxarDaMeta(contaId, endereco, tipo, nome) : null;
  }

  /**
   * A variável do título, conferida: o mesmo texto para todos, ou o nome do
   * contato com um texto reserva. Números digitados não têm contato, então só
   * aceitam texto fixo. O valor não pode ser vazio (a Meta recusa variável
   * vazia) nem passar do tamanho do título.
   */
  private variavelDoTituloConferida(
    modelo: ModeloDeMensagem,
    variavel: VariavelDaLista | undefined,
    numerosDigitados: boolean,
  ): VariavelDaLista {
    if (!variavel) {
      throw new BadRequestException(
        `O modelo "${modelo.nome}" tem uma variável no título. Preencha o valor dela para montar a campanha.`,
      );
    }
    if (ehDeCashback(variavel) || !ORIGENS_DO_TITULO.includes(variavel.origem)) {
      throw new BadRequestException('A variável do título aceita um texto fixo ou o nome do contato.');
    }
    if (numerosDigitados && variavel.origem !== 'fixo') {
      throw new BadRequestException(
        'Com números digitados, a variável do título é um texto fixo: não há cadastro de onde tirar o nome.',
      );
    }
    const valor = (variavel.valor ?? '').trim();
    if (!valor) {
      throw new BadRequestException(
        variavel.origem === 'fixo'
          ? 'Preencha o texto da variável do título.'
          : 'Preencha o que usar na variável do título quando o contato não tiver nome.',
      );
    }
    if (valor.length > LIMITE_VARIAVEL_DO_TITULO) {
      throw new BadRequestException(
        `A variável do título aceita até ${LIMITE_VARIAVEL_DO_TITULO} caracteres.`,
      );
    }
    return { origem: variavel.origem, valor };
  }

  /**
   * O modelo como foi criado no Regemcast: é dele que saem a mídia, o cupom e
   * as horas da oferta. Pelo id da Meta quando casa; senão por nome e idioma.
   */
  private async modeloDoRegemcast(contaId: string, modelo: ModeloDeMensagem) {
    const linhas = await this.ctx.db
      .select({
        metaTemplateId: modeloLocal.metaTemplateId,
        cabecalhoMidia: modeloLocal.cabecalhoMidia,
        botoes: modeloLocal.botoes,
        cartoes: modeloLocal.cartoes,
        ltoHoras: modeloLocal.ltoHoras,
      })
      .from(modeloLocal)
      .where(
        and(
          eq(modeloLocal.contaId, contaId),
          sql`(${modeloLocal.metaTemplateId} = ${modelo.id} or (${modeloLocal.nome} = ${modelo.nome} and ${modeloLocal.idioma} = ${modelo.idioma}))`,
        ),
      )
      .limit(5);
    return linhas.find((l) => l.metaTemplateId === modelo.id) ?? linhas[0] ?? null;
  }

  /**
   * Normaliza os números digitados e recusa repetição.
   *
   * Separado da gravação porque a recusa precisa acontecer ANTES de a campanha
   * existir: mesmo com a transação desfazendo tudo, validar depois de gravar
   * significa que o erro chega junto com um rollback — e qualquer passo futuro
   * fora da transação (fila, telemetria) passaria a depender disso.
   */
  private conferirNumeros(
    destinatarios: { telefone: string; variaveis?: string[] }[],
  ): { telefoneE164: string; variaveis: string[] }[] {
    const normalizados = destinatarios.map((d) => {
      const { e164 } = paraCloudApi(d.telefone);
      if (!e164) {
        throw new BadRequestException(
          `O telefone ${d.telefone} não é válido. Informe DDD + número, por exemplo 21 99999-8888.`,
        );
      }
      return { telefoneE164: e164, variaveis: d.variaveis ?? [] };
    });

    const repetido = normalizados.find(
      (d, i) => normalizados.findIndex((o) => o.telefoneE164 === d.telefoneE164) !== i,
    );
    if (repetido) {
      // O banco também barra (índice único), mas a mensagem dele não diz qual
      // número está repetido — e é isso que a pessoa precisa saber.
      throw new BadRequestException(
        `O telefone ${repetido.telefoneE164} aparece mais de uma vez. Cada pessoa recebe uma vez só.`,
      );
    }

    return normalizados;
  }

  /**
   * Grava quem vai receber — da lista de contatos ou dos números digitados.
   *
   * Um lugar só, usado pela criação e pela edição: quando as duas montavam o
   * público por caminhos diferentes, bastava corrigir um para o outro continuar
   * errado (foi assim que o opt-out ficou de fora de um dos dois no Regem).
   */
  private async montarPublico(
    contaId: string,
    campanhaId: string,
    dto: {
      listaId?: string;
      daBase?: PedidoDeOrigem;
      destinatarios?: { telefone: string; variaveis?: string[] }[];
      variaveisLista?: VariavelDaLista[];
      /** De onde sai a variável do título, quando o modelo tem uma. */
      variavelCabecalho?: VariavelDaLista | null;
      /** Quanto do público vai para o grupo de controle (F5); nulo = sem grupo de controle. */
      controlePercentual?: number | null;
    },
  ): Promise<PublicoMontado> {
    // Uma lista escolhida pelo caminho "da base" é uma lista como outra qualquer.
    const listaId = dto.listaId ?? (dto.daBase?.origem === 'lista' ? (dto.daBase.origemId ?? undefined) : undefined);
    const daBase = dto.daBase && dto.daBase.origem !== 'lista' ? dto.daBase : undefined;
    if ([Boolean(listaId), Boolean(daBase), Boolean(dto.destinatarios?.length)].filter(Boolean).length !== 1) {
      throw new BadRequestException('Escolha quem recebe: uma lista, um público da base ou os números digitados — um só.');
    }

    // As variáveis que saem do contato (nome, cashback…) valem para todo público
    // que sai da base (`variaveis.ts`). Com variável de cashback, só entra quem
    // tem cashback válido hoje, no fuso da conta — a mesma regra dos públicos.
    const lista = normalizarVariaveis(dto.variaveisLista);
    const hoje = hojeDaConta(contaId);
    const comCashback = usaCashback(lista);
    const soComCashback = (apelido: 'c' | 'contato') => (comCashback ? sql`and ${cashbackValido(apelido, hoje)}` : sql``);
    // A variável do título de cada pessoa, resolvida agora como as do corpo.
    const titulo = (apelido: 'c' | 'contato') =>
      dto.variavelCabecalho ? valorDaVariavel(dto.variavelCabecalho, apelido, hoje) : sql`null::text`;
    // Grupo de controle (F5): o sorteio é do contato NESTA campanha, fixo (refazer dá o mesmo) e em SQL, de uma vez.
    const pct = dto.controlePercentual ?? null;
    const sorteado = (contato: SQL) => sorteioDoControle(campanhaId, contato, pct ?? 0);

    if (listaId) {
      const [escolhida] = await this.ctx.db
        .select({ id: contatoLista.id, nome: contatoLista.nome })
        .from(contatoLista)
        .where(and(eq(contatoLista.id, listaId), eq(contatoLista.contaId, contaId)))
        .limit(1);
      if (!escolhida) throw new NotFoundException('Lista de contatos não encontrada.');

      const daLista = sql`from contato_lista_item i
          join contato c on c.id = i.contato_id and c.conta_id = i.conta_id
         where i.conta_id = ${contaId}
           and i.lista_id = ${escolhida.id}
           and c.opt_out = false
           ${soComCashback('c')}`;
      const controle = pct ? await this.gravarControle(contaId, campanhaId, sql`select c.id, c.telefone_e164 ${daLista} and c.sem_whatsapp_em is null and ${sorteado(sql`c.id`)}`) : 0;
      // Uma query só, dentro do banco: a lista pode ter dezenas de milhares de
      // contatos, e trazê-los para cá para devolver um por um seria o N+1 que
      // derruba a request. Quem pediu para sair já fica de fora aqui.
      // `count(*)` sobre o CTE, e não `returning id`: devolver 50 mil ids ao
      // Node só para contá-los custa segundos de rede e memória.
      const r = await this.ctx.db.execute(sql`
        with inseridos as (
        insert into campanha_destinatario (conta_id, campanha_id, telefone_e164, variaveis, variavel_cabecalho)
        select ${contaId}, ${campanhaId}, c.telefone_e164, ${variaveisEmSql(lista, 'c', hoje)}, ${titulo('c')}
          ${daLista}
           ${pct ? sql`and not ${sorteado(sql`c.id`)}` : sql``}
        on conflict (campanha_id, telefone_e164) do nothing
        returning 1
        )
        select count(*)::int as total from inseridos
      `);
      const total = Number((r.rows[0] as { total: number } | undefined)?.total ?? 0);
      if (pct) exigirTamanhoDoControle(total, controle);
      if (total === 0) {
        // Desfaz a campanha junto (a request é uma transação): uma campanha
        // vazia só confundiria a lista.
        throw new BadRequestException(
          comCashback
            ? `A lista "${escolhida.nome}" não tem ninguém com cashback válido que possa receber.`
            : `A lista "${escolhida.nome}" não tem ninguém que possa receber: está vazia ou todos pediram para sair.`,
        );
      }
      return { total, listaId: escolhida.id, origem: 'lista', rotulo: null, variaveis: lista, regras: null, controle };
    }

    if (daBase) {
      // Um público da base (toda a base, importação, perfil, estado, público
      // pronto): a MESMA regra dos blocos e da prévia, copiada agora — a foto
      // que a campanha manda, como a da lista.
      const o = await origemDoPublico(this.ctx.db, contaId, daBase);
      const rotulo = rotuloDoPublico(daBase.origem, o.nome);
      const daBaseSql = sql`from contato
         where contato.conta_id = ${contaId}
           and contato.opt_out = false
           and ${o.filtro}
           ${soComCashback('contato')}`;
      const controle = pct
        ? await this.gravarControle(
            contaId,
            campanhaId,
            sql`select contato.id, contato.telefone_e164 ${daBaseSql} and contato.sem_whatsapp_em is null and ${sorteado(sql`contato.id`)}`,
          )
        : 0;
      const r = await this.ctx.db.execute(sql`
        with inseridos as (
        insert into campanha_destinatario (conta_id, campanha_id, telefone_e164, variaveis, variavel_cabecalho)
        select ${contaId}, ${campanhaId}, contato.telefone_e164, ${variaveisEmSql(lista, 'contato', hoje)}, ${titulo('contato')}
          ${daBaseSql}
           ${pct ? sql`and not ${sorteado(sql`contato.id`)}` : sql``}
        on conflict (campanha_id, telefone_e164) do nothing
        returning 1
        )
        select count(*)::int as total from inseridos
      `);
      const total = Number((r.rows[0] as { total: number } | undefined)?.total ?? 0);
      if (pct) exigirTamanhoDoControle(total, controle);
      if (total === 0) {
        throw new BadRequestException(
          comCashback
            ? `"${rotulo}" não tem ninguém com cashback válido que possa receber agora.`
            : `"${rotulo}" não tem ninguém que possa receber agora.`,
        );
      }
      return { total, listaId: null, origem: daBase.origem, rotulo, variaveis: lista, regras: o.regras ?? null, controle };
    }

    // Números digitados não são contatos: não há de quem comparar as compras.
    if (pct) throw new BadRequestException('O grupo de controle vale para uma lista ou um público da base, não para números digitados.');
    const normalizados = this.conferirNumeros(dto.destinatarios ?? []);

    await this.ctx.db.insert(campanhaDestinatario).values(
      normalizados.map((d) => ({
        contaId,
        campanhaId,
        telefoneE164: d.telefoneE164,
        variaveis: d.variaveis,
        // Números digitados só aceitam texto fixo no título: o mesmo para todos.
        variavelCabecalho: dto.variavelCabecalho?.valor ?? null,
      })),
    );

    return { total: normalizados.length, listaId: null, origem: 'numeros', rotulo: null, variaveis: null, regras: null, controle: 0 };
  }

  /** Grava o grupo de controle (F5) a partir de um `select id, telefone`; devolve quantos entraram. */
  private async gravarControle(contaId: string, campanhaId: string, quem: SQL): Promise<number> {
    const r = await this.ctx.db.execute(sql`
      with inseridos as (
        insert into campanha_controle (conta_id, campanha_id, contato_id, telefone_e164)
        select ${contaId}, ${campanhaId}, q.id, q.telefone_e164 from (${quem}) q
        on conflict (campanha_id, contato_id) do nothing
        returning 1
      )
      select count(*)::int as total from inseridos
    `);
    return Number((r.rows[0] as { total: number } | undefined)?.total ?? 0);
  }

  /**
   * Pausa por decisão do cliente.
   *
   * Diferente das pausas automáticas (conexão, teto do plano, inadimplência):
   * aquelas voltam sozinhas quando a causa some, esta só volta quando a pessoa
   * mandar. É por isso que o motivo fica gravado — o worker resume as
   * automáticas e nunca toca nesta.
   *
   * Quem já estava saindo naquele instante (status `enviando`) segue: a Meta já
   * recebeu, e fingir que não recebeu duplicaria a mensagem na retomada.
   */
  async pausar(contaId: string, usuarioId: string | null, campanhaId: string): Promise<ResumoCampanha> {
    const alvo = await this.buscar(contaId, campanhaId);

    if (alvo.status !== 'agendada' && alvo.status !== 'enviando') {
      throw new BadRequestException(
        `Só dá para pausar campanha que está saindo ou agendada — esta está "${alvo.status}".`,
      );
    }

    await this.ctx.db
      .update(campanha)
      .set({ status: 'pausada', pausaMotivo: 'manual' })
      .where(
        and(
          eq(campanha.id, campanhaId),
          eq(campanha.contaId, contaId),
          inArray(campanha.status, ['agendada', 'enviando']),
        ),
      );

    await this.auditoria.registrar({
      contaId,
      atorTipo: 'usuario',
      atorUsuarioId: usuarioId,
      acao: 'campanha.pausada',
      entidade: 'campanha',
      entidadeId: campanhaId,
      detalhe: { motivo: 'manual' },
    });

    return this.detalhe(contaId, campanhaId);
  }

  /**
   * Edita a campanha.
   *
   * O que dá para mudar depende da situação:
   *
   * - **rascunho** — tudo, inclusive modelo e público: nada saiu ainda;
   * - **agendada ou pausada** — nome, janela, ritmo e limites. Modelo e público
   *   de campanha que já começou são HISTÓRIA: trocá-los faria a tela mentir
   *   sobre o que foi enviado, e a métrica deixaria de bater com a realidade.
   */
  async editar(
    contaId: string,
    usuarioId: string,
    campanhaId: string,
    dto: EditarCampanhaDto,
  ): Promise<ResumoCampanha> {
    // A campanha travada: a execução de um pedido aprovado não cruza com esta edição (Hub DMS, F5 parte B).
    await travarCampanha(this.ctx.db, contaId, campanhaId);
    const alvo = await this.buscar(contaId, campanhaId);
    // O rascunho (ou a campanha parada no teto, com o pedido do "continuar") mudou: o pedido aberto valia para o plano
    // de antes. Se a edição for recusada abaixo, a transação desfaz o cancelamento junto.
    if (alvo.status === 'rascunho' || paradaNoTeto(alvo)) await cancelarPedidosAbertos(this.ctx.db, contaId, campanhaId, 'plano-mudou');

    if (!['rascunho', 'agendada', 'pausada'].includes(alvo.status)) {
      throw new BadRequestException(
        `Campanha "${alvo.status}" não é mais editável. Monte outra para enviar de novo.`,
      );
    }

    const mexeNoConteudo = Boolean(
      dto.modeloNome ||
        dto.modeloId ||
        dto.listaId ||
        dto.daBase ||
        dto.destinatarios?.length ||
        dto.variaveisLista ||
        dto.variavelCabecalho ||
        dto.midiaCabecalho !== undefined ||
        dto.cupomCodigo !== undefined,
    );
    if (mexeNoConteudo && alvo.status !== 'rascunho') {
      throw new BadRequestException(
        'Depois de disparada, dá para ajustar só o nome, a janela, o ritmo e os limites. Modelo e público ficam como foram enviados.',
      );
    }

    this.conferirTetos(
      dto.maxPorDia ?? alvo.maxPorDia ?? undefined,
      dto.maxPorSemana ?? alvo.maxPorSemana ?? undefined,
      dto.maxPorMes ?? alvo.maxPorMes ?? undefined,
    );

    const mudancas: Record<string, unknown> = {};
    if (dto.nome !== undefined) mudancas.nome = dto.nome.trim();
    let variavelCabecalho: VariavelDaLista | null = null;

    // Mexeu no modelo ou no público (só em rascunho): o modelo é conferido na
    // Meta como na criação, e as variáveis têm de fechar com ele — as que vêm
    // no pedido, ou as que a campanha já tem quando o pedido troca só o modelo.
    if (mexeNoConteudo) {
      const trocaModelo = Boolean(dto.modeloNome || dto.modeloId);
      const modelo = await this.conferirModelo(contaId, {
        modeloId: trocaModelo ? dto.modeloId : alvo.modeloId,
        modeloNome: dto.modeloNome ?? alvo.modeloNome,
        modeloIdioma: dto.modeloIdioma ?? alvo.modeloIdioma,
      });
      const trocaPublico = Boolean(dto.listaId || dto.daBase || dto.destinatarios?.length);
      this.conferirVariaveis(
        modelo,
        !trocaPublico
          ? await this.variaveisGravadas(contaId, alvo)
          : dto.destinatarios?.length
            ? dto.destinatarios.map((d) => d.variaveis?.length ?? 0)
            : [dto.variaveisLista?.length ?? 0],
      );
      mudancas.modeloId = modelo.id;
      mudancas.modeloNome = modelo.nome;
      mudancas.modeloIdioma = modelo.idioma;
      mudancas.modeloCategoria = modelo.categoria;

      // O plano de envio é refeito com o modelo de agora. A variável do título
      // mora em cada destinatário: se ela muda (ou o modelo passa a ter uma) e
      // o público não vem junto, a fila ficaria com o valor antigo — ou sem
      // nenhum. Aí o pedido tem de trazer o público de novo.
      const antes = variavelDoTitulo(lerPlano(alvo.envio));
      const envio = await this.envioDoModelo(
        contaId,
        modelo,
        dto.variavelCabecalho ?? (antes as VariavelDaLista | null) ?? undefined,
        trocaPublico ? Boolean(dto.destinatarios?.length) : alvo.publicoOrigem === 'numeros',
        // O que a pessoa escolheu para ESTA campanha fica, se o pedido não falar dele (o app não manda estes
        // campos) e o modelo for o mesmo. Trocou o modelo, o arquivo e o cupom do outro não valem.
        escolhasDaEdicao(dto, modelo.id === alvo.modeloId ? lerPlano(alvo.envio) : null),
      );
      const depois = envio.variavelCabecalho;
      const tituloMudou = (antes?.origem ?? null) !== (depois?.origem ?? null) || (antes?.valor ?? null) !== (depois?.valor ?? null);
      if (tituloMudou && !trocaPublico) {
        throw new BadRequestException(
          'A variável do título mudou. Escolha de novo quem recebe para a campanha ser montada com ela.',
        );
      }
      mudancas.envio = envio.plano;
      variavelCabecalho = depois;
    }
    if (dto.pausaSegundos !== undefined) mudancas.pausaSegundos = dto.pausaSegundos;
    if (dto.maxPorDia !== undefined) mudancas.maxPorDia = dto.maxPorDia;
    if (dto.maxPorSemana !== undefined) mudancas.maxPorSemana = dto.maxPorSemana;
    if (dto.maxPorMes !== undefined) mudancas.maxPorMes = dto.maxPorMes;
    if (dto.janelaDias !== undefined) mudancas.janelaDias = dto.janelaDias;

    // Janela só vale COMPLETA, como na criação: início sem fim não é regra, é
    // formulário pela metade — e deixaria a campanha parada sem ninguém ter
    // decidido isso.
    if (dto.janelaInicio !== undefined || dto.janelaFim !== undefined) {
      // `null` vindo da tela quer dizer "tirar o horário" — por isso a
      // comparação é com `undefined` (campo não enviado), e não um `??`,
      // que trataria o null como "manter o antigo" e a janela nunca sairia.
      const inicio = dto.janelaInicio !== undefined ? dto.janelaInicio : alvo.janelaInicio;
      const fim = dto.janelaFim !== undefined ? dto.janelaFim : alvo.janelaFim;
      mudancas.janelaInicio = inicio && fim ? inicio : null;
      mudancas.janelaFim = inicio && fim ? fim : null;
    }

    if (Object.keys(mudancas).length) {
      await this.ctx.db
        .update(campanha)
        .set(mudancas)
        .where(and(eq(campanha.id, campanhaId), eq(campanha.contaId, contaId)));
    }

    const trocaOPublico = Boolean(mexeNoConteudo && (dto.listaId || dto.daBase || dto.destinatarios?.length));
    // Grupo de controle (F5): ausente mantém; ligar ou desligar só com o público de novo (o sorteio é da montagem).
    const controleAntes = alvo.controlePercentual ?? null;
    const controleDepois = dto.grupoDeControle === undefined ? controleAntes : dto.grupoDeControle ? CONTROLE_PERCENTUAL : null;
    if (Boolean(controleDepois) !== Boolean(controleAntes) && !trocaOPublico) {
      throw new BadRequestException(
        alvo.status === 'rascunho'
          ? 'Para ligar ou desligar o grupo de controle, escolha o público de novo: o sorteio é feito ao montar.'
          : 'A campanha já foi disparada: o grupo de controle não muda mais.',
      );
    }

    if (trocaOPublico) {
      // Troca de público em rascunho: os antigos saem inteiros (e o grupo de
      // controle, que é sorteado do público). Nada foi enviado, então não há
      // histórico a preservar.
      await this.ctx.db
        .delete(campanhaDestinatario)
        .where(
          and(eq(campanhaDestinatario.campanhaId, campanhaId), eq(campanhaDestinatario.contaId, contaId)),
        );
      await this.ctx.db
        .delete(campanhaControle)
        .where(and(eq(campanhaControle.campanhaId, campanhaId), eq(campanhaControle.contaId, contaId)));

      const publico = await this.montarPublico(contaId, campanhaId, {
        listaId: dto.listaId,
        daBase: dto.daBase,
        destinatarios: dto.destinatarios,
        variaveisLista: dto.variaveisLista,
        variavelCabecalho,
        controlePercentual: controleDepois,
      });
      await this.ctx.db
        .update(campanha)
        .set({
          controlePercentual: publico.controle > 0 ? controleDepois : null,
          listaId: publico.listaId,
          publicoOrigem: publico.origem,
          publicoRotulo: publico.rotulo,
          variaveisLista: publico.variaveis,
          ...regrasParaGravar(publico),
        })
        .where(and(eq(campanha.id, campanhaId), eq(campanha.contaId, contaId)));
      await marcarDescadastrados(this.ctx.db, contaId, sql`d.campanha_id = ${campanhaId}`);
      await marcarSemWhatsappNaFila(this.ctx.db, contaId, sql`d.campanha_id = ${campanhaId}`);
    }

    await this.auditoria.registrar({
      contaId,
      atorTipo: 'usuario',
      atorUsuarioId: usuarioId,
      acao: 'campanha.editada',
      entidade: 'campanha',
      entidadeId: campanhaId,
      detalhe: { campos: Object.keys(mudancas), publicoTrocado: mexeNoConteudo },
    });

    return this.detalhe(contaId, campanhaId);
  }

  /**
   * Excluir, e o que isso significa em cada situação.
   *
   * - **rascunho** — some de vez: nada saiu, não há história a guardar.
   * - **agendada ou pausada** — vira `cancelada`. Quem não recebeu passa a
   *   `cancelado`, e não a `falhou`: falha é problema de entrega, e misturar as
   *   duas esconderia justamente o sinal que denuncia número com problema.
   * - **concluída ou cancelada** — sai da lista (`arquivada_em`), mas continua
   *   no banco: o consumo do ciclo e a cobrança da Meta se apoiam nela.
   *
   * Campanha **enviando** não é cancelada direto: pausar primeiro é o que
   * garante que ninguém receba mensagem de uma campanha "cancelada".
   */
  async excluir(
    contaId: string,
    usuarioId: string,
    campanhaId: string,
  ): Promise<{ resultado: 'apagada' | 'cancelada' | 'arquivada' }> {
    await travarCampanha(this.ctx.db, contaId, campanhaId);
    const alvo = await this.buscar(contaId, campanhaId);

    if (alvo.status === 'enviando') {
      throw new BadRequestException(
        'Esta campanha está enviando agora. Pause primeiro e depois cancele — assim ninguém recebe uma campanha cancelada.',
      );
    }

    if (alvo.status === 'rascunho') {
      // O pedido de aprovação aberto para este rascunho se encerra antes (Hub DMS, F5 parte B): a linha fica como prova.
      await cancelarPedidosAbertos(this.ctx.db, contaId, campanhaId, 'pedido-cancelado');
      await this.ctx.db
        .delete(campanha)
        .where(and(eq(campanha.id, campanhaId), eq(campanha.contaId, contaId)));
      await this.auditar(contaId, usuarioId, campanhaId, 'campanha.excluida', { nome: alvo.nome });
      return { resultado: 'apagada' };
    }

    if (alvo.status === 'agendada' || alvo.status === 'pausada') {
      // Parada no teto, ela pode ter o pedido do "continuar" aberto: ele se encerra junto (a linha fica como prova).
      await cancelarPedidosAbertos(this.ctx.db, contaId, campanhaId, 'pedido-cancelado');
      const cancelados = await this.ctx.db.execute(sql`
        with parados as (
          update campanha_destinatario
             set status = 'cancelado', atualizado_em = now()
           where campanha_id = ${campanhaId} and conta_id = ${contaId} and status = 'pendente'
          returning 1
        )
        select count(*)::int as total from parados
      `);

      await this.ctx.db
        .update(campanha)
        .set({ status: 'cancelada', pausaMotivo: null, concluidaEm: sql`now()` })
        .where(and(eq(campanha.id, campanhaId), eq(campanha.contaId, contaId)));

      await this.auditar(contaId, usuarioId, campanhaId, 'campanha.cancelada', {
        nome: alvo.nome,
        naoEnviados: Number((cancelados.rows[0] as { total: number } | undefined)?.total ?? 0),
      });
      return { resultado: 'cancelada' };
    }

    await this.ctx.db
      .update(campanha)
      .set({ arquivadaEm: sql`now()` })
      .where(and(eq(campanha.id, campanhaId), eq(campanha.contaId, contaId)));
    await this.auditar(contaId, usuarioId, campanhaId, 'campanha.arquivada', { nome: alvo.nome });
    return { resultado: 'arquivada' };
  }

  private async auditar(
    contaId: string,
    usuarioId: string,
    campanhaId: string,
    acao: string,
    detalhe: Record<string, unknown>,
  ): Promise<void> {
    await this.auditoria.registrar({
      contaId,
      atorTipo: 'usuario',
      atorUsuarioId: usuarioId,
      acao,
      entidade: 'campanha',
      entidadeId: campanhaId,
      detalhe,
    });
  }

  /** Os limites precisam ser crescentes. O banco também barra, mas com erro de banco. */
  private conferirTetos(dia?: number | null, semana?: number | null, mes?: number | null): void {
    if (
      (dia && semana && dia > semana) ||
      (semana && mes && semana > mes) ||
      (dia && mes && dia > mes)
    ) {
      throw new BadRequestException(
        'Os limites precisam ser crescentes: o do dia não pode passar o da semana, nem o da semana o do mês.',
      );
    }
  }

  /**
   * Dispara a campanha — isto é, AGENDA.
   *
   * Nenhuma mensagem sai dentro deste request. A campanha vira `agendada` e o
   * worker a envia, rodada a rodada, respeitando janela, pausa e tetos.
   *
   * Duas razões para não enviar aqui, e as duas são defeitos que o envio
   * síncrono tinha:
   *
   * 1. Respeitar "só das 9 às 20" é impossível dentro do request: se a janela
   *    está fechada, alguém precisa enviar depois.
   * 2. O request segurava uma conexão de banco durante TODAS as chamadas à
   *    Meta. Com dez destinatários era tolerável; numa campanha de verdade, é
   *    o que esgota o pool e derruba o painel de todas as contas.
   *
   * Tudo que pode falhar de forma previsível é conferido AGORA, para o cliente
   * receber o erro na tela e não descobrir uma campanha parada horas depois.
   */
  async disparar(
    contaId: string,
    // Nulo quando quem dispara é um aplicativo conectado (porta MCP), e não uma pessoa.
    usuarioId: string | null,
    campanhaId: string,
    /** `pedidoId`: o disparo é a execução de um pedido aprovado (Hub DMS, F5 parte B). */
    opcoes: { pedidoId?: string } = {},
  ): Promise<ResumoCampanha> {
    // A campanha travada: a execução de um pedido, a edição e a exclusão não cruzam com este disparo.
    await travarCampanha(this.ctx.db, contaId, campanhaId);
    const alvo = await this.buscar(contaId, campanhaId);
    if (!opcoes.pedidoId) {
      // Com a aprovação obrigatória ligada, o rascunho que outro produto montou só sai pelo pedido aprovado — pela
      // porta e pelo botão da tela. A trava fica aqui, no serviço, para valer em todo caminho.
      if (alvo.integracaoProduto && env.aprovacao?.soComAprovacao) throw new BadRequestException(saiPeloPedido(alvo.integracaoProduto));
      // Com pedido aberto, a campanha sai por ele (também com a chave desligada): ninguém contorna quem aprova.
      if (await pedidoAbertoDaCampanha(this.ctx.db, contaId, campanhaId)) throw new BadRequestException(temPedidoAberto(alvo.integracaoProduto));
      // Parada no teto aprovado, ela só segue por um pedido novo (o "continuar"), e a frase diz isso.
      if (paradaNoTeto(alvo)) throw new BadRequestException(pausaNoTeto(alvo.integracaoProduto));
    }
    await this.conferirAntesDeDisparar(contaId, alvo);

    await this.ctx.db
      .update(campanha)
      .set({ status: 'agendada', iniciadaEm: new Date() })
      .where(and(eq(campanha.id, campanhaId), eq(campanha.status, 'rascunho')));

    const [{ total }] = await this.ctx.db
      .select({ total: count(campanhaDestinatario.id) })
      .from(campanhaDestinatario)
      .where(eq(campanhaDestinatario.campanhaId, campanhaId));

    await this.auditoria.registrar({
      contaId,
      atorTipo: 'usuario',
      atorUsuarioId: usuarioId,
      acao: 'campanha.disparada',
      entidade: 'campanha',
      entidadeId: campanhaId,
      detalhe: { destinatarios: Number(total), modelo: alvo.modeloNome },
    });

    return this.detalhe(contaId, campanhaId);
  }

  /**
   * O que o disparo recusaria agora, em uma frase — ou nulo, se nada impede.
   * Não muda a campanha. É o que o plano de disparo da porta MCP mostra antes
   * de alguém aprovar: as MESMAS conferências do `disparar`, sem disparar. A
   * campanha disparada por pedido e parada no teto aprovado passa pelas do
   * `continuarNoTeto` (o "continuar": um pedido novo a faz seguir).
   */
  async oQueImpedeODisparo(contaId: string, campanhaId: string): Promise<string | null> {
    const alvo = await this.buscar(contaId, campanhaId);
    try {
      await this.conferirAntesDeDisparar(contaId, alvo, paradaNoTeto(alvo) && Boolean(alvo.acaoPedidoId));
      return null;
    } catch (erro) {
      if (erro instanceof BadRequestException) return erro.message;
      throw erro;
    }
  }

  /**
   * As conferências do disparo: recusa com a frase, antes de mudar qualquer coisa. `continuar`: a campanha parada no
   * teto aprovado volta a andar (as mesmas conferências da conexão, do número e do plano; o status é o da pausa).
   */
  private async conferirAntesDeDisparar(contaId: string, alvo: { status: string; pausaMotivo?: string | null }, continuar = false): Promise<void> {
    if (continuar) {
      if (!paradaNoTeto(alvo)) {
        throw new BadRequestException(`Esta campanha não está parada no teto de gasto aprovado (está "${alvo.status}"): não há o que continuar.`);
      }
    } else if (alvo.status !== 'rascunho') {
      // Disparar de novo reenviaria para quem já recebeu. Mensagem duplicada
      // queima o destinatário e cobra outra vez.
      throw new BadRequestException(
        `Esta campanha já foi disparada (está "${alvo.status}"). Crie outra para enviar de novo.`,
      );
    }

    const credencial = await this.meta.tokenDaConta(contaId);
    if (!credencial) {
      throw new BadRequestException('Conecte sua conta do WhatsApp antes de disparar.');
    }

    // Falha cedo: sem número registrado a campanha ficaria agendada para sempre.
    await this.numeroDeEnvio(contaId);

    // E se a Meta diz agora que a conta ou o número está bloqueado, a primeira
    // mensagem já seria recusada — e as seguintes também. Melhor dizer antes.
    await this.saude.conferirAntesDeEnviar(contaId);

    // E sem disparos no plano, ela pausaria na primeira rodada. Melhor dizer já.
    if (await motivoDeBloqueio(this.ctx.db, contaId)) {
      throw new BadRequestException(MENSAGEM_INADIMPLENTE);
    }
    const saldo = await saldoDoPlano(this.ctx.db, contaId);
    if (saldo !== null && saldo <= 0) {
      throw new BadRequestException(MENSAGEM_SEM_SALDO);
    }
  }

  /**
   * Retoma uma campanha pausada.
   *
   * A campanha pausa quando a conexão com o WhatsApp cai no meio do envio. Os
   * destinatários que faltavam voltaram para a fila, intactos — e é isto que
   * os coloca de volta para andar.
   *
   * Confere a conexão ANTES de reagendar. Retomar sem ela só pausaria de novo
   * na rodada seguinte, e o cliente veria o botão "funcionar" e nada sair.
   */
  async retomar(contaId: string, usuarioId: string, campanhaId: string): Promise<ResumoCampanha> {
    const alvo = await this.buscar(contaId, campanhaId);

    if (alvo.status !== 'pausada') {
      throw new BadRequestException(`Só dá para retomar uma campanha pausada — esta está "${alvo.status}".`);
    }
    // Parou no teto de gasto que quem aprovou fixou: seguir pede um pedido novo, com outro teto (decisão F5-6).
    if (alvo.pausaMotivo === 'teto_aprovado') {
      throw new BadRequestException(pausaNoTeto(alvo.integracaoProduto));
    }

    const credencial = await this.meta.tokenDaConta(contaId);
    if (!credencial) {
      throw new BadRequestException('Reconecte o WhatsApp antes de retomar: a conexão ainda está fora.');
    }
    await this.numeroDeEnvio(contaId);
    // Retomar com a conta ainda bloqueada na Meta só pausaria de novo.
    await this.saude.conferirAntesDeEnviar(contaId);

    if (await motivoDeBloqueio(this.ctx.db, contaId)) {
      throw new BadRequestException(MENSAGEM_INADIMPLENTE);
    }
    const saldo = await saldoDoPlano(this.ctx.db, contaId);
    if (saldo !== null && saldo <= 0) {
      throw new BadRequestException(MENSAGEM_SEM_SALDO);
    }
    // Pausada pelo orçamento: retomar sem folga só pausaria de novo na rodada seguinte.
    if (alvo.pausaMotivo === 'orcamento') {
      const folga = await folgaParaACampanha(this.ctx.db, contaId, alvo, LOTE_POR_RODADA);
      if (folga.cabem !== null && folga.cabem < 1) {
        throw new BadRequestException(fraseSemFolga(folga.estado.usos, folga.precoMicros!, folga.estado.moeda));
      }
    }

    await this.ctx.db
      .update(campanha)
      // `retomarEm` guardava a virada do orçamento: retomada à mão, não espera mais por ela.
      .set({ status: 'agendada', pausaMotivo: null, pausaErroCodigo: null, pausaErroMeta: null, retomarEm: null })
      .where(and(eq(campanha.id, campanhaId), eq(campanha.status, 'pausada')));

    await this.auditoria.registrar({
      contaId,
      atorTipo: 'usuario',
      atorUsuarioId: usuarioId,
      acao: 'campanha.retomada',
      entidade: 'campanha',
      entidadeId: campanhaId,
      detalhe: { modelo: alvo.modeloNome },
    });

    return this.detalhe(contaId, campanhaId);
  }

  /**
   * O "continuar" (Hub DMS, F5 parte B; decisão F5-6): a campanha parada no teto aprovado volta a andar para quem falta,
   * pela execução de um pedido NOVO aprovado — o único caminho; o Retomar recusa. Só a `AprovacaoService.executar` chama,
   * com a campanha já travada. A campanha continua guardando o pedido que a disparou; o teto que vale passa a ser o do
   * pedido em vigor (`pedidoEmVigor`), e o gasto de antes conta nele.
   */
  async continuarNoTeto(contaId: string, usuarioId: string | null, campanhaId: string, opcoes: { pedidoId: string }): Promise<ResumoCampanha> {
    await travarCampanha(this.ctx.db, contaId, campanhaId);
    const alvo = await this.buscar(contaId, campanhaId);
    await this.conferirAntesDeDisparar(contaId, alvo, true);

    const voltou = await this.ctx.db
      .update(campanha)
      .set({ status: 'agendada', pausaMotivo: null, pausaErroCodigo: null, pausaErroMeta: null, retomarEm: null })
      .where(and(eq(campanha.id, campanhaId), eq(campanha.contaId, contaId), eq(campanha.status, 'pausada'), eq(campanha.pausaMotivo, 'teto_aprovado')))
      .returning({ id: campanha.id });
    if (!voltou.length) throw new BadRequestException('Esta campanha não está mais parada no teto de gasto aprovado.');

    await this.auditoria.registrar({
      contaId,
      atorTipo: 'usuario',
      atorUsuarioId: usuarioId,
      acao: 'campanha.continuada',
      entidade: 'campanha',
      entidadeId: campanhaId,
      detalhe: { modelo: alvo.modeloNome, pedido: opcoes.pedidoId },
    });

    return this.detalhe(contaId, campanhaId);
  }

  // ----------------------------------------------------------------- worker
  //
  // Tudo daqui para baixo roda FORA de request, chamado pelo worker. Não há
  // contexto de banco pronto: cada acesso abre o próprio, curto. E nenhuma
  // transação fica aberta durante uma chamada à Meta.

  /** Campanhas com trabalho pendente. Escopo de sistema: o worker não é conta nenhuma. */
  async campanhasAtivas(): Promise<string[]> {
    return this.ctx.comEscopoSistema('campanha.worker.listar', async (db) => {
      const linhas = await db
        .select({ id: campanha.id })
        .from(campanha)
        .where(inArray(campanha.status, [...ESTADOS_ATIVOS]))
        .limit(200);
      return linhas.map((l) => l.id);
    });
  }

  /**
   * Uma rodada de uma campanha.
   *
   * O passo que mais importa é a reivindicação com `FOR UPDATE SKIP LOCKED`.
   * Duas réplicas da API — ou duas rodadas sobrepostas — podem olhar a mesma
   * campanha ao mesmo tempo; sem o lock, as duas pegariam os mesmos
   * destinatários e cada pessoa receberia a mensagem duas vezes, cobrada duas
   * vezes. Com ele, a segunda pula o que a primeira já pegou. É o lock do
   * próprio Postgres: não precisa de Redis para isto.
   */
  async processarRodada(campanhaId: string, agora = new Date()): Promise<void> {
    const estado = await this.ctx.comEscopoSistema('campanha.worker.ler', async (db) => {
      const [linha] = await db
        .select({
          id: campanha.id,
          contaId: campanha.contaId,
          nome: campanha.nome,
          status: campanha.status,
          modeloNome: campanha.modeloNome,
          modeloIdioma: campanha.modeloIdioma,
          modeloCategoria: campanha.modeloCategoria,
          janelaDias: campanha.janelaDias,
          janelaInicio: campanha.janelaInicio,
          janelaFim: campanha.janelaFim,
          pausaSegundos: campanha.pausaSegundos,
          maxPorDia: campanha.maxPorDia,
          maxPorSemana: campanha.maxPorSemana,
          maxPorMes: campanha.maxPorMes,
          retomarEm: campanha.retomarEm,
          descansoDias: campanha.descansoDias,
          variaveisLista: campanha.variaveisLista,
          envio: campanha.envio,
          // O pedido que disparou (Hub DMS, F5 parte B): a campanha confere o teto do pedido em vigor antes de cada lote.
          acaoPedidoId: campanha.acaoPedidoId,
          integracaoProduto: campanha.integracaoProduto,
          fuso: conta.timezone,
          // O ciclo em que o disparo conta. É o MESMO campo que a tela de Conta
          // usa para ler o consumo — duas definições de ciclo divergiriam.
          cicloInicio: assinatura.cicloInicio,
        })
        .from(campanha)
        .innerJoin(conta, eq(conta.id, campanha.contaId))
        .leftJoin(assinatura, eq(assinatura.contaId, campanha.contaId))
        .where(eq(campanha.id, campanhaId))
        .limit(1);

      if (!linha) return null;

      // Os períodos são contados no FUSO DA CONTA. "Hoje" em UTC começa às 21h
      // de São Paulo — o teto diário zeraria no meio da noite do cliente.
      const contagem = await db.execute(sql`
        select
          count(*) filter (where enviada_em >= date_trunc('day',   now() at time zone ${linha.fuso}) at time zone ${linha.fuso}) as dia,
          count(*) filter (where enviada_em >= date_trunc('week',  now() at time zone ${linha.fuso}) at time zone ${linha.fuso}) as semana,
          count(*) filter (where enviada_em >= date_trunc('month', now() at time zone ${linha.fuso}) at time zone ${linha.fuso}) as mes,
          max(enviada_em) as ultimo
        from campanha_destinatario
        where campanha_id = ${campanhaId} and enviada_em is not null
      `);

      return { campanha: linha, contagem: contagem.rows[0] as Record<string, unknown> };
    });

    if (!estado || !ESTADOS_ATIVOS.includes(estado.campanha.status as (typeof ESTADOS_ATIVOS)[number])) {
      return;
    }

    const c = estado.campanha;

    // A Meta pediu calma (130429, 80007): a campanha espera até lá, sem pausar.
    if (c.retomarEm && c.retomarEm > agora) return;

    const regra: RegraDeEnvio = {
      janelaDias: (c.janelaDias as number[] | null) ?? [],
      janelaInicio: c.janelaInicio,
      janelaFim: c.janelaFim,
      pausaSegundos: c.pausaSegundos,
      maxPorDia: c.maxPorDia,
      maxPorSemana: c.maxPorSemana,
      maxPorMes: c.maxPorMes,
    };

    const ultimo = estado.contagem.ultimo ? new Date(String(estado.contagem.ultimo)) : null;
    const decisao = decidir(
      regra,
      momentoNoFuso(agora, c.fuso),
      {
        dia: Number(estado.contagem.dia ?? 0),
        semana: Number(estado.contagem.semana ?? 0),
        mes: Number(estado.contagem.mes ?? 0),
      },
      ultimo,
      agora,
      LOTE_POR_RODADA,
    );

    if (!decisao.pode) return;

    // Reivindicação atômica. `SKIP LOCKED` é o que impede envio duplicado.
    let pausadaPor: 'inadimplencia' | 'teto_plano' | 'orcamento' | 'teto_aprovado' | null = null;
    // O pedido em vigor cujo teto a rodada conferiu (para o registro da pausa no teto).
    let pedidoDoTeto: string | null = null;
    // Os avisos do orçamento (80% e 100%) que esta rodada fez nascer; saem depois do commit.
    let avisosDoOrcamento: { moeda: string; niveis: NivelAtingido[] } | null = null;
    const reivindicados = await this.ctx.comEscopoSistema('campanha.worker.reivindicar', async (db) => {
      // Quem pediu para sair DEPOIS de a campanha ser montada não recebe. A
      // conferência é feita aqui, na hora do envio, e não só na montagem: entre
      // montar e a janela abrir podem passar dias. Mandar para quem já pediu
      // para sair viola a política da Meta e derruba a qualidade do número.
      await marcarDescadastrados(db, c.contaId, sql`d.campanha_id = ${campanhaId}`);
      await marcarSemWhatsappNaFila(db, c.contaId, sql`d.campanha_id = ${campanhaId}`);
      // Campanha que fala do cashback: quem usou ou perdeu o saldo depois da
      // montagem não recebe, e quem ainda tem recebe o valor de hoje.
      const variaveis = lerVariaveis(c.variaveisLista);
      if (variaveis && usaCashback(variaveis)) {
        await conferirCashbackDaFila(db, c.contaId, campanhaId, variaveis, hojeNoFuso(c.fuso));
      }

      // Teto do PLANO (disparos por ciclo), somado de todas as campanhas da
      // conta. A trava por conta serializa as rodadas de campanhas diferentes da
      // mesma conta: sem ela, duas campanhas leriam o mesmo saldo e as duas
      // gastariam — e o cliente passaria do que pagou.
      await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`regemcast.teto.${c.contaId}`}))`);
      // Conta inadimplente depois da carência: nada sai, a campanha pausa e
      // volta sozinha quando o pagamento for confirmado.
      if (await motivoDeBloqueio(db, c.contaId)) {
        const r = await db.execute(sql`
          update campanha set status = 'pausada', pausa_motivo = 'inadimplencia'
           where id = ${campanhaId} and status in ('agendada', 'enviando')
          returning id
        `);
        if (r.rows?.length) pausadaPor = 'inadimplencia';
        return null;
      }

      const saldo = await saldoDoPlano(db, c.contaId);

      if (saldo !== null && saldo <= 0) {
        // Os destinatários ficam na fila, intactos. A campanha volta sozinha
        // quando o ciclo virar ou o plano mudar.
        const r = await db.execute(sql`
          update campanha set status = 'pausada', pausa_motivo = 'teto_plano'
           where id = ${campanhaId} and status in ('agendada', 'enviando')
          returning id
        `);
        if (r.rows?.length) pausadaPor = 'teto_plano';
        return null;
      }

      // Limite da META (pessoas diferentes por 24 h). Cheio, a rodada não pega
      // ninguém — e a campanha NÃO pausa: quando a janela de 24 h abre vaga,
      // ela continua sozinha. A tela mostra até quando (`espera` no resumo).
      // Dentro da mesma trava por conta: duas campanhas não gastam a mesma vaga.
      const meta = await capacidadeDaMeta(db, c.contaId);
      const cabeNaMeta = meta === null ? null : Math.max(0, meta.limite - meta.usados);
      if (cabeNaMeta === 0) return [];

      let limite = decisao.quantas;
      if (saldo !== null) limite = Math.min(limite, saldo);
      if (cabeNaMeta !== null) limite = Math.min(limite, cabeNaMeta);

      // Orçamento de disparos (os tetos em dinheiro que o dono definiu), também
      // dentro da trava por conta: duas campanhas não gastam a mesma folga. Sem
      // folga para uma mensagem, a campanha pausa e volta sozinha na virada do
      // período — os destinatários ficam na fila, intactos.
      const folga = await folgaParaACampanha(db, c.contaId, { id: campanhaId, modeloCategoria: c.modeloCategoria }, limite);
      const moedaDoOrcamento = folga.estado.moeda ?? 'BRL';
      if (folga.cabem !== null && folga.cabem < 1) {
        const cheios = periodosCheios(folga.estado.usos, folga.precoMicros!);
        const r = await db.execute(sql`
          update campanha set status = 'pausada', pausa_motivo = 'orcamento', retomar_em = ${voltaEm(cheios)!.toISOString()}::timestamptz
           where id = ${campanhaId} and status in ('agendada', 'enviando')
          returning id
        `);
        if (r.rows?.length) pausadaPor = 'orcamento';
        // O teto pode ter sido baixado para menos do que já saiu: o aviso de 100% ainda não existia.
        avisosDoOrcamento = {
          moeda: moedaDoOrcamento,
          niveis: await registrarAvisos(db, c.contaId, niveisAtingidos(folga.estado.usos, folga.precoMicros!, 0)),
        };
        return null;
      }
      if (folga.cabem !== null) limite = Math.min(limite, folga.cabem);

      // O teto do disparo que quem aprovou o pedido fixou (Hub DMS, F5 parte B; decisão F5-6), na mesma trava por
      // conta: o que a campanha já gastou mais o lote não passa dele. Não cabe uma mensagem (ou ela não tem preço, e o
      // teto não a seguraria): a campanha pausa com `teto_aprovado`, que não volta sozinha — seguir pede um pedido
      // novo, com outro teto (o "continuar"). O teto é o do pedido EM VIGOR: o último executado. Sem ele (não deveria
      // acontecer), fecha: teto zero, nada sai.
      if (c.acaoPedidoId) {
        const vigor = (await pedidoEmVigor(db, c.contaId, campanhaId)) ?? { id: c.acaoPedidoId, tetoCentavos: 0, moeda: null };
        pedidoDoTeto = vigor.id;
        const teto = await folgaDoTeto(
          db,
          c.contaId,
          { id: campanhaId, modeloCategoria: c.modeloCategoria, tetoCentavos: Number(vigor.tetoCentavos ?? 0), moeda: vigor.moeda },
          limite,
        );
        if (teto.cabem < 1) {
          const r = await db.execute(sql`
            update campanha set status = 'pausada', pausa_motivo = 'teto_aprovado'
             where id = ${campanhaId} and status in ('agendada', 'enviando')
            returning id
          `);
          if (r.rows?.length) {
            pausadaPor = 'teto_aprovado';
            await anotarTetoNoPedido(db, c.contaId, vigor.id);
          }
          return null;
        }
        limite = Math.min(limite, teto.cabem);
      }

      /*
       * A reserva em DUAS etapas, com a primeira MATERIALIZADA. A forma antiga
       * — `update … where id in (select … for update skip locked limit N)` —
       * reservava MAIS que N: com a RLS ligada, o planejador escolhe um nested
       * loop e reexecuta o `select` para cada linha da tabela, e cada
       * reexecução pula a linha que o próprio comando acabou de mudar e pega a
       * seguinte. Pedia 1, marcava a fila inteira — e o lote da rodada, o teto
       * do plano, o ritmo e o limite da Meta viravam enfeite. Medido no banco,
       * com o papel da aplicação.
       *
       * Quem a Meta recusou por ritmo ou instabilidade volta só na hora marcada.
       */
      //
      // Descanso: dos reservados, quem recebeu marketing de OUTRA campanha nos
      // últimos N dias vira `descanso` — não sai, não é falha, não conta no
      // plano. Dentro da mesma trava por conta, então duas campanhas da conta
      // não mandam para a mesma pessoa na mesma rodada. Só é conferido para os
      // reservados (no máximo o lote), nunca para a fila inteira.
      const dias = c.descansoDias ?? 0;
      const descanso =
        dias > 0
          ? sql`, descanso as (
              update campanha_destinatario d
                 set status = 'descanso',
                     erro_titulo = ${TITULO_DESCANSO},
                     erro_detalhe = ${`Recebeu outra campanha de marketing há menos de ${dias} ${dias === 1 ? 'dia' : 'dias'}. Nada foi enviado, e não contou no plano.`},
                     atualizado_em = now()
                from alvo
               where d.id = alvo.id
                 and ${recebeuMarketingRecente(sql`d.conta_id`, sql`d.telefone_e164`, dias, sql`d.campanha_id`)}
              returning d.id
            )`
          : sql``;
      const r = await db.execute(sql`
        with alvo as materialized (
          select id from campanha_destinatario
           where campanha_id = ${campanhaId} and status = 'pendente'
             and (proxima_tentativa_em is null or proxima_tentativa_em <= now())
           order by criado_em
           for update skip locked
           limit ${limite}
        )${descanso}
        update campanha_destinatario d
           set status = 'enviando', atualizado_em = now()
          from alvo
         where d.id = alvo.id
           ${dias > 0 ? sql`and d.id not in (select id from descanso)` : sql``}
        returning d.id, d.telefone_e164, d.variaveis, d.tentativas, d.variavel_cabecalho
      `);
      // Com o que esta rodada reservou, o orçamento passou de 80% ou encheu?
      if (folga.cabem !== null && r.rows.length) {
        avisosDoOrcamento = {
          moeda: moedaDoOrcamento,
          niveis: await registrarAvisos(
            db,
            c.contaId,
            niveisAtingidos(folga.estado.usos, folga.precoMicros!, r.rows.length),
          ),
        };
      }
      return r.rows as {
        id: string;
        telefone_e164: string;
        variaveis: unknown;
        tentativas: number | null;
        variavel_cabecalho: string | null;
      }[];
    });

    // Só depois do commit: aviso de uma reserva desfeita seria mentira.
    const avisados = avisosDoOrcamento as { moeda: string; niveis: NivelAtingido[] } | null;
    for (const nivel of avisados?.niveis ?? []) {
      void this.avisos.avisar(c.contaId, 'campanhas', { ...avisoDoOrcamento(nivel, avisados!.moeda), dados: { tela: 'orcamento' } });
    }

    if (reivindicados === null) {
      this.log.log(
        pausadaPor === 'orcamento'
          ? `Campanha ${campanhaId} pausada: o orçamento de disparos da conta ${c.contaId} não tem folga.`
          : pausadaPor === 'teto_aprovado'
            ? `Campanha ${campanhaId} pausada: chegou ao teto de gasto aprovado no pedido ${pedidoDoTeto ?? c.acaoPedidoId ?? '—'}.`
            : `Campanha ${campanhaId} pausada: a conta ${c.contaId} está sem disparos no plano ou com o pagamento atrasado.`,
      );
      if (pausadaPor === 'teto_aprovado') {
        void this.avisos.avisar(c.contaId, 'campanhas', {
          titulo: `Campanha pausada no teto: ${c.nome}`,
          corpo: pausaNoTeto(c.integracaoProduto),
          dados: { campanhaId },
        });
      } else if (pausadaPor === 'teto_plano') {
        void this.avisos.avisar(c.contaId, 'campanhas', {
          titulo: `Campanha pausada: ${c.nome}`,
          corpo: 'Os disparos do seu plano acabaram neste ciclo. Quem faltava continua na fila e sai quando o ciclo virar ou com um plano maior.',
          dados: { campanhaId },
        });
      } else if (pausadaPor === 'inadimplencia') {
        void this.avisos.avisar(c.contaId, 'campanhas', {
          titulo: `Campanha pausada: ${c.nome}`,
          corpo: 'O pagamento do plano está pendente. A campanha volta sozinha quando o pagamento for confirmado.',
          dados: { campanhaId },
        });
      }
      return;
    }

    if (!reivindicados.length) {
      await this.concluirSeTerminou(campanhaId);
      return;
    }

    await this.ctx.comEscopoSistema('campanha.worker.iniciar', (db) =>
      db
        .update(campanha)
        .set({ status: 'enviando' })
        .where(and(eq(campanha.id, campanhaId), eq(campanha.status, 'agendada'))),
    );

    // Credencial lida agora, e não guardada do disparo: o token pode ter vencido
    // entre o agendamento e esta rodada.
    const acesso = await this.ctx.comConta(c.contaId, async () => {
      const credencial = await this.meta.tokenDaConta(c.contaId);
      const [numero] = await this.ctx.db
        .select({ phoneNumberId: waNumero.phoneNumberId })
        .from(waNumero)
        .where(and(eq(waNumero.contaId, c.contaId), eq(waNumero.status, 'registrado')))
        .limit(1);
      return { credencial, phoneNumberId: numero?.phoneNumberId ?? null };
    });

    if (!acesso.credencial || !acesso.phoneNumberId) {
      // A conexão caiu entre o disparo e agora. Os destinatários VOLTAM para a
      // fila — não é culpa deles, e queimá-los como "falhou" seria perder a
      // campanha por um token vencido. A campanha pausa, para não girar em
      // falso a cada rodada.
      const pausou = await this.ctx.comEscopoSistema('campanha.worker.pausar', async (db) => {
        await db
          .update(campanhaDestinatario)
          .set({ status: 'pendente' })
          .where(inArray(campanhaDestinatario.id, reivindicados.map((d) => d.id)));
        const r = await db
          .update(campanha)
          .set({ status: 'pausada', pausaMotivo: 'conexao' })
          .where(and(eq(campanha.id, campanhaId), inArray(campanha.status, [...ESTADOS_ATIVOS])))
          .returning({ id: campanha.id });
        return r.length > 0;
      });

      this.log.warn(
        `Campanha ${campanhaId} pausada: a conta ${c.contaId} perdeu a conexão com a Meta antes do envio.`,
      );
      if (pausou) {
        void this.avisos.avisar(c.contaId, 'campanhas', {
          titulo: `Campanha pausada: ${c.nome}`,
          corpo: 'A conexão com o WhatsApp caiu antes de terminar. Reconecte pelo site e retome a campanha.',
          dados: { campanhaId },
        });
      }
      return;
    }

    // O que o modelo pede além do texto (`campanha.envio`). As mídias sobem à
    // Meta UMA vez, antes da rodada — não uma por destinatário — e o id fica
    // guardado para as próximas rodadas.
    const plano = lerPlano(c.envio);
    const midias = new Map<string, MidiaNaMeta>();
    try {
      for (const referencia of midiasDoPlano(plano)) {
        midias.set(
          referencia,
          await this.midias.paraEnvio(c.contaId, acesso.phoneNumberId, acesso.credencial.token, referencia),
        );
      }
    } catch (erro) {
      // Ninguém recebeu nada ainda: a rodada inteira volta para a fila, intacta.
      const todos = reivindicados.map((d) => d.id);
      if (erro instanceof MidiaIndisponivel) {
        await this.pausarDevolvendo(c, todos, 'modelo', erro.message, 'O arquivo do modelo desta campanha não está mais disponível. Edite o modelo, envie o arquivo de novo e retome a campanha.');
        return;
      }
      if (erro instanceof ErroGraph) {
        this.log.warn(`Campanha ${campanhaId}: o arquivo do modelo não subiu à Meta: ${erro.detalheParaLog}`);
        if (erro.status === 0 || erro.retentavel) {
          // Rede ou instabilidade da Meta: a campanha espera e tenta de novo sozinha.
          await this.adiarRodada(campanhaId, todos, Math.max(60, erro.traduzido.esperaSegundos ?? 60));
          return;
        }
        const daMeta = limparMensagemDaMeta(mensagemDoErroMeta(erro.corpo));
        const guardar = erro.codigo === null ? undefined : { codigo: erro.codigo, daMeta };
        const pausa = pausaPorErro(erro.traduzido);
        if (pausa === 'conexao') {
          await this.pausarDevolvendo(c, todos, 'conexao', 'a autorização do WhatsApp venceu', 'A conexão com o WhatsApp caiu antes de terminar. Reconecte pelo site e retome a campanha.', guardar);
          return;
        }
        if (pausa === 'conta_meta') {
          await this.pausarDevolvendo(c, todos, 'conta_meta', `a Meta recusou pela conta (erro ${erro.codigo})`, `${erro.traduzido.titulo}. ${erro.traduzido.acao}`, guardar);
          return;
        }
        await this.pausarDevolvendo(c, todos, 'modelo', `a Meta recusou o arquivo do modelo (erro ${erro.codigo ?? '—'})`, `A Meta recusou o arquivo do modelo desta campanha: ${erro.traduzido.titulo}. O restante da fila ficou guardado.`, guardar);
        return;
      }
      await this.adiarRodada(campanhaId, todos, 60);
      throw erro;
    }

    for (let i = 0; i < reivindicados.length; i++) {
      const d = reivindicados[i]!;
      const resultado = await this.enviarUm(
        c.contaId,
        {
          id: d.id,
          telefone: d.telefone_e164,
          variaveis: d.variaveis,
          tentativas: Number(d.tentativas ?? 0),
          cabecalho: d.variavel_cabecalho,
        },
        c,
        acesso.phoneNumberId,
        acesso.credencial.token,
        c.cicloInicio,
        campanhaId,
        { plano, midias },
      );
      // A Meta recusou o MODELO ou a CONTA: a mensagem seguinte teria a mesma
      // resposta. A campanha para aqui, com o resto da fila intacto, em vez de
      // marcar um por um como falha.
      if (resultado.tipo === 'pausar') {
        const erro = traduzirErroMeta(resultado.codigo, resultado.daMeta);
        const restantes = reivindicados.slice(i + 1).map((r) => r.id);
        const guardar = { codigo: resultado.codigo, daMeta: resultado.daMeta };
        if (resultado.motivo === 'modelo') {
          await this.pausarDevolvendo(
            c,
            restantes,
            'modelo',
            `a Meta recusou o modelo (erro ${resultado.codigo})`,
            'A Meta recusou o modelo desta campanha. O restante da fila ficou guardado: confira o modelo e retome.',
            guardar,
          );
        } else if (resultado.motivo === 'conexao') {
          await this.pausarDevolvendo(
            c,
            restantes,
            'conexao',
            `a Meta recusou a credencial (erro ${resultado.codigo})`,
            'A conexão com o WhatsApp caiu antes de terminar. Reconecte pelo site e retome a campanha.',
            guardar,
          );
        } else {
          await this.pausarDevolvendo(
            c,
            restantes,
            'conta_meta',
            `a Meta recusou pela conta (erro ${resultado.codigo}: ${erro.titulo})`,
            `${erro.titulo}. ${erro.acao}`,
            guardar,
          );
        }
        return;
      }
      // A Meta pediu calma: continuar a rodada seria bater no mesmo muro com
      // os próximos. Eles voltam para a fila e a campanha espera.
      if (resultado.tipo === 'desacelerar') {
        await this.desacelerar(campanhaId, reivindicados.slice(i + 1).map((r) => r.id), resultado.esperaSegundos);
        return;
      }
    }

    await this.concluirSeTerminou(campanhaId);
  }

  /**
   * Pausa a campanha e devolve à fila quem a rodada tinha pego e ainda não
   * recebeu — pelo modelo (a Meta o recusou, ou o arquivo dele sumiu), pela
   * conta na Meta (pagamento, restrição, registro) ou pela conexão. Ninguém é
   * marcado como falha por um problema que não é dele. `erro` guarda o código e
   * a frase da Meta, para a tela dizer o motivo e o que fazer.
   */
  private async pausarDevolvendo(
    c: { id: string; contaId: string; nome: string },
    restantes: string[],
    motivo: PausaPorErro,
    porQue: string,
    aviso: string,
    erro?: { codigo: number; daMeta: string },
  ): Promise<void> {
    const pausou = await this.ctx.comEscopoSistema('campanha.worker.pausar', async (db) => {
      if (restantes.length) {
        await db
          .update(campanhaDestinatario)
          .set({ status: 'pendente' })
          .where(and(inArray(campanhaDestinatario.id, restantes), eq(campanhaDestinatario.status, 'enviando')));
      }
      const r = await db
        .update(campanha)
        .set({
          status: 'pausada',
          pausaMotivo: motivo,
          pausaErroCodigo: erro?.codigo ?? null,
          pausaErroMeta: erro?.daMeta || null,
        })
        .where(and(eq(campanha.id, c.id), inArray(campanha.status, [...ESTADOS_ATIVOS])))
        .returning({ id: campanha.id });
      return r.length > 0;
    });

    this.log.warn(`Campanha ${c.id} pausada (${motivo}): ${porQue}.`);
    if (pausou) {
      void this.avisos.avisar(c.contaId, 'campanhas', {
        titulo: `Campanha pausada: ${c.nome}`,
        corpo: aviso,
        dados: { campanhaId: c.id },
      });
    }
  }

  /** Devolve a rodada à fila e faz a campanha esperar um pouco, sem pausar: volta sozinha. */
  private async adiarRodada(campanhaId: string, restantes: string[], esperaSegundos: number): Promise<void> {
    await this.ctx.comEscopoSistema('campanha.worker.desacelerar', async (db) => {
      await db
        .update(campanha)
        .set({ retomarEm: sql`now() + make_interval(secs => ${esperaSegundos})` })
        .where(eq(campanha.id, campanhaId));
      if (restantes.length) {
        await db
          .update(campanhaDestinatario)
          .set({ status: 'pendente' })
          .where(and(inArray(campanhaDestinatario.id, restantes), eq(campanhaDestinatario.status, 'enviando')));
      }
    });
  }

  /**
   * A Meta recusou por ritmo (130429) ou teto de chamadas (80007): a campanha
   * espera o tempo pedido. Não é pausa — ninguém precisa retomar, e nenhum
   * destinatário é queimado: os que a rodada já tinha pego voltam para a fila
   * como estavam.
   */
  private async desacelerar(campanhaId: string, restantes: string[], esperaSegundos: number): Promise<void> {
    await this.ctx.comEscopoSistema('campanha.worker.desacelerar', async (db) => {
      await db
        .update(campanha)
        .set({ retomarEm: sql`now() + make_interval(secs => ${esperaSegundos})` })
        .where(eq(campanha.id, campanhaId));
      if (restantes.length) {
        await db
          .update(campanhaDestinatario)
          .set({ status: 'pendente' })
          .where(and(inArray(campanhaDestinatario.id, restantes), eq(campanhaDestinatario.status, 'enviando')));
      }
    });
    this.log.warn(`Campanha ${campanhaId}: a Meta pediu para desacelerar. Continua em ${esperaSegundos} s.`);
  }

  /**
   * Destinatários presos em `enviando`.
   *
   * Acontece quando o processo cai DEPOIS de reivindicar e ANTES de gravar o
   * resultado. A pergunta é o que fazer com eles, e a resposta é deliberada:
   * **viram `falhou`, e nunca voltam para `pendente` sozinhos.**
   *
   * Porque não dá para saber se a Meta recebeu. Se o processo caiu depois de a
   * Meta aceitar e antes de gravarmos o `wamid`, reenviar entregaria a mesma
   * mensagem duas vezes — cobrada duas vezes, na pessoa que talvez já tenha
   * lido a primeira. Entre perder uma mensagem e duplicá-la, numa campanha de
   * marketing, perder é o erro mais barato. E fica registrado, com motivo.
   */
  async recuperarPresos(): Promise<number> {
    return this.ctx.comEscopoSistema('campanha.worker.presos', async (db) => {
      const r = await db.execute(sql`
        update campanha_destinatario
           set status = 'falhou',
               falhou_em = now(),
               erro_titulo = 'Envio interrompido',
               erro_detalhe = 'O envio foi interrompido e não dá para saber se a mensagem chegou. Para não correr o risco de enviar duas vezes, ela não foi reenviada.'
         where status = 'enviando'
           and atualizado_em < now() - make_interval(mins => ${MINUTOS_PRESO})
        returning id
      `);
      return r.rows.length;
    });
  }

  /** Conclui a campanha quando não sobra ninguém para enviar — e avisa, uma vez só. */
  private async concluirSeTerminou(campanhaId: string): Promise<void> {
    const concluida = await this.ctx.comEscopoSistema('campanha.worker.concluir', async (db) => {
      const [{ restam }] = await db
        .select({ restam: count(campanhaDestinatario.id) })
        .from(campanhaDestinatario)
        .where(
          and(
            eq(campanhaDestinatario.campanhaId, campanhaId),
            inArray(campanhaDestinatario.status, ['pendente', 'enviando']),
          ),
        );

      if (Number(restam) !== 0) return null;
      // `returning` só devolve linha na rodada que de fato concluiu: duas
      // rodadas terminando juntas não mandam o aviso duas vezes.
      const [linha] = await db
        .update(campanha)
        .set({ status: 'concluida', concluidaEm: new Date() })
        .where(and(eq(campanha.id, campanhaId), inArray(campanha.status, [...ESTADOS_ATIVOS])))
        .returning({ contaId: campanha.contaId, nome: campanha.nome });
      if (!linha) return null;

      const r = await db.execute(sql`
        select count(*) filter (where status in ('enviada', 'entregue', 'lida')) as saiu,
               count(*) filter (where status = 'falhou') as falhou
          from campanha_destinatario where campanha_id = ${campanhaId}
      `);
      const t = (r.rows?.[0] ?? {}) as { saiu?: unknown; falhou?: unknown };
      return { ...linha, saiu: Number(t.saiu ?? 0), falhou: Number(t.falhou ?? 0) };
    });

    if (concluida) {
      const falhas = concluida.falhou > 0 ? ` ${concluida.falhou} não ${concluida.falhou === 1 ? 'chegou' : 'chegaram'}.` : '';
      void this.avisos.avisar(concluida.contaId, 'campanhas', {
        titulo: `Campanha concluída: ${concluida.nome}`,
        corpo: `${concluida.saiu.toLocaleString('pt-BR')} ${concluida.saiu === 1 ? 'mensagem saiu' : 'mensagens saíram'}.${falhas} Toque para ver o resultado.`,
        dados: { campanhaId },
      });
    }
  }

  /**
   * Envia para um destinatário e grava o resultado, seja qual for.
   *
   * Cada destinatário é tratado isoladamente: uma falha não interrompe os
   * outros, e o motivo real fica gravado na linha dele. A gravação abre uma
   * transação curta DEPOIS da chamada à Meta — nunca uma que fique aberta
   * durante ela.
   */
  private async enviarUm(
    contaId: string,
    destinatario: { id: string; telefone: string; variaveis: unknown; tentativas?: number; cabecalho?: string | null },
    alvo: { modeloNome: string; modeloIdioma: string },
    phoneNumberId: string,
    token: string,
    cicloInicio: Date | null,
    campanhaId: string,
    envio: { plano: PlanoDeEnvio | null; midias: ReadonlyMap<string, MidiaNaMeta> } = { plano: null, midias: new Map() },
  ): Promise<ResultadoEnvio> {
    const variaveis = Array.isArray(destinatario.variaveis)
      ? destinatario.variaveis.map((v) => String(v))
      : [];

    // Sem plano, o envio é o de sempre (só o corpo). Com plano, o `components`
    // sai inteiro de `envio.regras.ts`.
    let componentes: Record<string, unknown>[] | undefined;
    if (envio.plano) {
      try {
        componentes =
          componentesDoEnvio(envio.plano, {
            variaveis,
            cabecalhoTexto: destinatario.cabecalho,
            midias: envio.midias,
            agora: new Date(),
          }) ?? [];
      } catch (erro) {
        if (!(erro instanceof CabecalhoSemValor)) throw erro;
        // Só esta pessoa ficou sem valor para o título: a Meta recusaria a
        // mensagem dela. Ela falha com o motivo dito; a rodada segue.
        await this.ctx.comConta(contaId, (db) =>
          db
            .update(campanhaDestinatario)
            .set({
              status: 'falhou',
              falhouEm: new Date(),
              erroCodigo: null,
              erroTitulo: 'Sem valor para o título',
              erroDetalhe: 'O modelo tem uma variável no título e este destinatário ficou sem valor para ela. Nada foi enviado.',
            })
            .where(eq(campanhaDestinatario.id, destinatario.id)),
        );
        return { tipo: 'falhou' };
      }
    }

    try {
      const wamid = await this.graph.enviarModelo(
        phoneNumberId,
        {
          para: destinatario.telefone,
          modelo: alvo.modeloNome,
          idioma: alvo.modeloIdioma,
          variaveis,
          ...(componentes ? { componentes } : {}),
        },
        token,
      );

      /*
       * "enviada", não "entregue". A Meta aceitou e devolveu um identificador;
       * se chegou ao aparelho, quem diz é o webhook. Chamar isto de entregue é
       * a mentira que faz a campanha do Regem marcar 100% de sucesso.
       */
      /*
       * O status e o contador na MESMA transação. Separados, uma queda entre os
       * dois deixaria mensagem enviada sem contar (a cobrança perde) ou contada
       * sem enviar (o cliente paga pelo que não saiu).
       *
       * Até esta mudança, `uso_ciclo.disparos` NUNCA era incrementado: a tela
       * de Conta mostrava consumo zero para sempre, e a cobrança por faixa de
       * disparos não tinha contador.
       *
       * O upsert com `disparos + 1` é atômico no Postgres: dez envios
       * simultâneos somam dez, e não um — que é o que um "ler, somar, gravar"
       * em código faria.
       */
      await this.ctx.comConta(contaId, async (db) => {
        await db
          .update(campanhaDestinatario)
          .set({ status: 'enviada', waMessageId: wamid, enviadaEm: new Date() })
          .where(eq(campanhaDestinatario.id, destinatario.id));

        if (cicloInicio) {
          await db.execute(sql`
            insert into uso_ciclo (conta_id, ciclo_inicio, disparos)
            values (${contaId}, ${cicloInicio}, 1)
            on conflict (conta_id, ciclo_inicio)
            do update set disparos = uso_ciclo.disparos + 1, atualizado_em = now()
          `);
        }
      });
      return { tipo: 'enviada' };
    } catch (erro) {
      const g = erro instanceof ErroGraph ? erro : null;
      const detalhe = g ? g.detalheParaLog : String(erro);

      this.log.warn(`Falha ao enviar para ${this.mascarar(destinatario.telefone)}: ${detalhe}`);

      // Sem o telefone: a telemetria agrupa por conta e código, e não precisa
      // saber para quem era a mensagem.
      void this.telemetria.registrar({
        contaId,
        origem: 'meta',
        classe: g?.classe ?? null,
        codigo: g?.codigo ?? null,
        status: g?.status ?? null,
        mensagem: detalhe,
        detalhe: { campanhaId, traceId: g?.traceId ?? null },
      });

      /*
       * A Meta RESPONDEU recusando (status > 0) por ritmo ou instabilidade:
       * ela não aceitou a mensagem, então tentar de novo não duplica nada.
       * Rede caída ou tempo esgotado (status 0) é outra história — não dá para
       * saber se a mensagem chegou, e reenviar poderia entregar duas vezes.
       */
      const feitas = destinatario.tentativas ?? 0;
      if (g && g.status > 0 && g.retentavel && feitas < MAX_TENTATIVAS_ENVIO) {
        const espera = esperaDaNovaTentativa(g.traduzido.esperaSegundos, feitas);
        await this.ctx.comConta(contaId, (db) =>
          db
            .update(campanhaDestinatario)
            .set({
              status: 'pendente',
              tentativas: feitas + 1,
              proximaTentativaEm: new Date(Date.now() + espera * 1_000),
            })
            .where(eq(campanhaDestinatario.id, destinatario.id)),
        );
        return g.codigo !== null && DESACELERA.has(g.codigo)
          ? { tipo: 'desacelerar', esperaSegundos: espera }
          : { tipo: 'nova_tentativa' };
      }

      const pausa = g && g.codigo !== null ? pausaPorErro(g.traduzido) : null;
      const daMeta = g ? limparMensagemDaMeta(mensagemDoErroMeta(g.corpo)) : '';

      // A Meta recusou pela CONTA (pagamento, restrição, credencial): não é
      // desta pessoa, e ela receberia se a conta estivesse em ordem. Volta para
      // a fila; quem chama para a rodada e pausa a campanha com o motivo.
      if (pausa && pausa !== 'modelo') {
        await this.ctx.comConta(contaId, (db) =>
          db
            .update(campanhaDestinatario)
            .set({ status: 'pendente' })
            .where(eq(campanhaDestinatario.id, destinatario.id)),
        );
        return { tipo: 'pausar', motivo: pausa, codigo: g!.codigo!, daMeta };
      }

      await this.ctx.comConta(contaId, async (db) => {
        await db
          .update(campanhaDestinatario)
          .set({
            status: 'falhou',
            falhouEm: new Date(),
            erroCodigo: g?.codigo ?? null,
            erroTitulo: g?.traduzido.titulo ?? 'Falha no envio',
            // O que houve, na frase do dia; o que fazer sai do catálogo, na
            // leitura. O detalhe técnico fica no log.
            erroDetalhe: detalheDaFalha(g, feitas),
            erroMeta: daMeta || null,
          })
          .where(eq(campanhaDestinatario.id, destinatario.id));
        // Número sem WhatsApp em duas campanhas: sai sozinho dos próximos envios.
        if (g?.codigo === ERRO_SEM_WHATSAPP) await registrarFalhaSemWhatsapp(db, contaId, destinatario.telefone);
      });
      // Recusa do MODELO: o erro fica gravado neste destinatário (pode ser um
      // valor dele que não fecha com o modelo), e quem chama para a rodada.
      return pausa === 'modelo' ? { tipo: 'pausar', motivo: 'modelo', codigo: g!.codigo!, daMeta } : { tipo: 'falhou' };
    }
  }

  /** Número registrado da conta. Sem ele não há de onde enviar. */
  private async numeroDeEnvio(contaId: string): Promise<string> {
    const [numero] = await this.ctx.db
      .select({ phoneNumberId: waNumero.phoneNumberId, status: waNumero.status })
      .from(waNumero)
      .where(and(eq(waNumero.contaId, contaId), eq(waNumero.status, 'registrado')))
      .limit(1);

    if (!numero) {
      throw new BadRequestException(
        'Nenhum número pronto para enviar. Conclua a conexão do WhatsApp antes de disparar.',
      );
    }
    return numero.phoneNumberId;
  }

  /**
   * Antes de montar: quantos do público podem receber, quantos estão em
   * descanso hoje e em que período do dia costumam pedir — uma consulta, com a
   * MESMA regra que a montagem usa (`origem-do-publico.ts`), para lista ou
   * público da base. O descanso só vale para modelo de marketing: a tela só o
   * mostra nesse caso, e o envio confere de novo na hora de mandar.
   */
  async previaDoPublico(
    contaId: string,
    pedido: PedidoDeOrigem & { soComCashback?: boolean; categoria?: string },
  ): Promise<PreviaDoPublico> {
    return this.ctx.comConta(contaId, async (db) => {
      const o = await origemDoPublico(db, contaId, pedido);
      // Mensagem com variável de cashback só vai para quem tem cashback válido:
      // a prévia conta como a montagem vai montar, e diz de quantos do público.
      const comCashback = Boolean(pedido.soComCashback);
      const quemPode = sql`contato.conta_id = ${contaId}
           and contato.opt_out = false
           and contato.sem_whatsapp_em is null
           and ${o.filtro}`;
      const [config] = await db
        .select({ dias: conta.descansoMarketingDias })
        .from(conta)
        .where(eq(conta.id, contaId))
        .limit(1);
      const dias = config?.dias ?? 0;
      const emDescanso =
        dias > 0
          ? sql`count(*) filter (where ${recebeuMarketingRecente(sql`contato.conta_id`, sql`contato.telefone_e164`, dias)})::int`
          : sql`0`;
      const periodos = PERIODOS.map(
        (p) => sql`count(*) filter (where contato.periodo_preferido = ${p})::int as ${sql.identifier(p)}`,
      );
      // Quem entra de verdade: o público e, com variável de cashback, só quem tem.
      const quemEntra = comCashback
        ? sql`${quemPode} and ${cashbackValido('contato', hojeDaConta(contaId))}`
        : quemPode;
      // Com "mandar só para uma parte": o público inteiro, para a tela dizer "X de N".
      const inteiro = o.filtroSemParte
        ? sql`, (select count(*)::int from contato
                   where contato.conta_id = ${contaId}
                     and contato.opt_out = false
                     and contato.sem_whatsapp_em is null
                     and ${o.filtroSemParte}) as publico_inteiro`
        : sql``;
      const r = await db.execute(sql`
        select count(*)::int as total, ${emDescanso} as em_descanso, ${sql.join(periodos, sql`, `)}
               ${comCashback ? sql`, (select count(*)::int from contato where ${quemPode}) as do_publico` : sql``}
               ${inteiro}
          from contato
         where ${quemEntra}
      `);
      const linha = (r.rows[0] ?? {}) as Record<string, number | string | null>;
      const total = Number(linha.total ?? 0);
      const contagem = Object.fromEntries(PERIODOS.map((p) => [p, Number(linha[p] ?? 0)])) as Record<Periodo, number>;
      return {
        total,
        descanso: { dias, emDescanso: Number(linha.em_descanso ?? 0) },
        horario: sugerirHorario(total, contagem),
        cashback: comCashback ? { doPublico: Number(linha.do_publico ?? 0) } : null,
        // Os mesmos contatos do total acima, pela tarifa de hoje.
        custo: await custoDoPublico(db, contaId, quemEntra, pedido.categoria),
        publicoInteiro: o.filtroSemParte ? Number(linha.publico_inteiro ?? 0) : null,
      };
    });
  }

  async listar(contaId: string): Promise<ResumoCampanha[]> {
    const linhas = await this.ctx.db
      .select()
      .from(campanha)
      .where(and(eq(campanha.contaId, contaId), isNull(campanha.arquivadaEm)))
      .orderBy(desc(campanha.criadoEm))
      .limit(100);

    return this.comContagens(linhas);
  }

  /**
   * O quadro "Antes de disparar" (plano de conversão, F3) da campanha que ainda
   * não saiu ou está pausada: o que já aconteceu com quem vai receber e com a
   * conta, e as dicas por regra fixa (`antes-de-disparar.regras.ts`). Só lê.
   */
  async antesDeDisparar(contaId: string, campanhaId: string): Promise<AntesDeDisparar> {
    const c = await this.buscar(contaId, campanhaId);
    if (c.status !== 'rascunho' && c.status !== 'pausada') {
      throw new BadRequestException('O quadro "Antes de disparar" vale para a campanha que ainda não saiu ou que está pausada.');
    }
    const status = c.status;
    // Sem categoria gravada (campanhas antigas) conta como marketing, como no descanso do envio.
    const marketing = (c.modeloCategoria ?? 'MARKETING').toUpperCase() === 'MARKETING';
    // A transação do pedido (o interceptador já abriu a da conta), em sequência: uma conexão só.
    const db = this.ctx.db;
    const [config] = await db.select({ dias: conta.descansoMarketingDias }).from(conta).where(eq(conta.id, contaId)).limit(1);
    const publico = await publicoAntesDeDisparar(db, contaId, c.id);
    const vendas = await situacaoDasVendas(db, contaId);
    const semVendas = !vendas.cardapioWeb && vendas.fontes.length === 0;
    const ritmo = semVendas ? null : montarRitmo(await ritmoDaConversao(db, contaId, RITMO_PERIODO_DIAS, RITMO_JANELA_DIAS));
    const limite = await limiteDaMeta(db, contaId);
    const numero = await qualidadeDoNumero(db, contaId);
    const descansoDias = c.descansoDias && c.descansoDias > 0 ? c.descansoDias : null;
    return {
      publico: publico.publico,
      marketing,
      recebeuMarketing: DIAS_DO_RECEBEU.map((dias) => ({ dias, pessoas: recebeuAte(publico.recebeu, dias) })),
      descanso: { dias: descansoDias, tira: descansoDias && marketing ? recebeuAte(publico.recebeu, descansoDias) : 0 },
      ritmo,
      vendas,
      limiteDaMeta: { periodoDias: LIMITE_PERIODO_DIAS, ...limite, seguradasDoPublico24h: publico.seguradas24h },
      qualidade: numero ? { numero: numero.qualidade, lidaEm: numero.em } : null,
      dicas: dicasAntesDeDisparar({
        publico: publico.publico,
        status,
        marketing,
        recebeu: publico.recebeu,
        descansoDias,
        descansoDaConta: config?.dias ?? 0,
        ritmo,
        limite: { ...limite, seguradasDoPublico24h: publico.seguradas24h },
        qualidade: numero?.qualidade ?? null,
      }),
    };
  }

  /**
   * As vendas depois de UMA campanha (plano de conversão, F1): os totais na janela,
   * a curva dia a dia e o retorno sobre o que a Meta cobrou. Rascunho não tem.
   */
  async conversao(contaId: string, campanhaId: string, janelaPedida: unknown): Promise<ConversaoDaCampanha> {
    const janela = lerJanela(janelaPedida);
    const c = await this.buscar(contaId, campanhaId);
    if (c.status === 'rascunho') {
      throw new BadRequestException('A campanha ainda não foi disparada: as vendas começam a contar depois da entrega.');
    }
    const custo = await custoDaCampanha(this.ctx.db, contaId, c);
    const totais = (await totaisDaConversao(this.ctx.db, contaId, [c.id], janela)).get(c.id) ?? TOTAIS_ZERADOS;
    const resumo = resumoDaConversao(janela, totais, custo);
    const rastreio = rastreioDaCampanha(c);
    return {
      ...resumo,
      vendas: await situacaoDasVendas(this.ctx.db, contaId),
      curva: montarCurva(janela, await curvaDaConversao(this.ctx.db, contaId, c.id, janela), resumo.investido.centavos),
      rastreio: { ...rastreio, ...(totais.entregues ? await pelaCampanha(this.ctx.db, contaId, c.id, janela, rastreio) : PELA_CAMPANHA_ZERADA) },
      controle: c.controlePercentual
        ? compararComControle(c.controlePercentual, totais, await vendasDoControle(this.ctx.db, contaId, c.id, janela))
        : null,
    };
  }

  /**
   * O cupom e a origem do link que a campanha divulga (F4) — para separar quem
   * comprou PELA campanha. Em qualquer situação: não muda o envio, só a conta das
   * vendas. Ausente mantém; vazio ou nulo limpa. A origem digitada vira a grafia
   * de uma origem que já apareceu nos pedidos, se for a mesma sem ligar para
   * maiúsculas — o banco compara por igualdade (V52).
   */
  async definirRastreio(
    contaId: string,
    usuarioId: string,
    campanhaId: string,
    dto: { cupom?: string | null; origem?: string | null },
  ): Promise<RastreioDaCampanha> {
    const c = await this.buscar(contaId, campanhaId);
    const db = this.ctx.db;
    const cupom = dto.cupom === undefined ? c.rastreioCupom : normalizarCupom(dto.cupom);
    let origem = dto.origem === undefined ? c.rastreioOrigem : normalizarOrigem(dto.origem);
    if (origem && dto.origem !== undefined) {
      const chave = chaveDaOrigem(origem);
      const r = await db.execute(sql`
        select origem from compra
         where conta_id = ${contaId} and origem is not null
         group by origem
         limit 500
      `);
      const conhecida = (r.rows as Array<{ origem: string }>).find((l) => chaveDaOrigem(l.origem) === chave);
      if (conhecida) origem = conhecida.origem;
    }
    await db
      .update(campanha)
      .set({ rastreioCupom: cupom, rastreioOrigem: origem })
      .where(and(eq(campanha.id, c.id), eq(campanha.contaId, contaId)));
    await this.auditoria.registrar({
      contaId,
      atorTipo: 'usuario',
      atorUsuarioId: usuarioId,
      acao: 'campanha.rastreio',
      entidade: 'campanha',
      entidadeId: c.id,
      detalhe: { de: { cupom: c.rastreioCupom, origem: c.rastreioOrigem }, para: { cupom, origem } },
    });
    return rastreioDaCampanha({ ...c, rastreioCupom: cupom, rastreioOrigem: origem });
  }

  /** As origens de link que já apareceram nos pedidos da conta (últimos 90 dias), para escolher a da campanha. */
  async origensDoLink(contaId: string): Promise<Array<{ origem: string; pedidos: number; ultimoEm: Date }>> {
    return origensDoLink(this.ctx.db, contaId, DIAS_DAS_ORIGENS);
  }

  /**
   * A conversão das campanhas da lista (as mesmas 100 mais recentes, sem
   * rascunho), numa ida: os totais e o custo de todas em uma consulta cada.
   */
  async conversaoDaLista(contaId: string, janelaPedida: unknown): Promise<ConversaoDasCampanhas> {
    const janela = lerJanela(janelaPedida);
    const linhas = await this.ctx.db
      .select({ id: campanha.id, status: campanha.status, modeloCategoria: campanha.modeloCategoria })
      .from(campanha)
      .where(and(eq(campanha.contaId, contaId), isNull(campanha.arquivadaEm), ne(campanha.status, 'rascunho')))
      .orderBy(desc(campanha.criadoEm))
      .limit(100);
    const ids = linhas.map((l) => l.id);
    const [totais, custos] = [
      await totaisDaConversao(this.ctx.db, contaId, ids, janela),
      await custosDasCampanhas(this.ctx.db, contaId, linhas),
    ];
    const campanhas: Record<string, ResumoDaConversao> = {};
    for (const id of ids) campanhas[id] = resumoDaConversao(janela, totais.get(id) ?? TOTAIS_ZERADOS, custos.get(id) ?? null);
    return { janelaDias: janela, vendas: await situacaoDasVendas(this.ctx.db, contaId), campanhas };
  }

  /**
   * Os resultados do período (plano de conversão, F6): as campanhas DISPARADAS
   * entre `de` e `ate` (a data do disparo no fuso da conta, os dois dias
   * inclusive), cada uma com a conta de "Vendas depois da campanha" na janela
   * pedida, e os totais. Duas consultas para todas (`totaisDaConversao` e
   * `custosDasCampanhas`), nunca uma por campanha. Até 500 campanhas.
   */
  async resultadosDoPeriodo(contaId: string, de: unknown, ate: unknown, janelaPedida: unknown): Promise<ResultadosDoPeriodo> {
    const janela = lerJanela(janelaPedida);
    const db = this.ctx.db;
    const r = await db.execute(sql`
      select coalesce(timezone, 'America/Sao_Paulo') as fuso,
             to_char((now() at time zone coalesce(timezone, 'America/Sao_Paulo'))::date, 'YYYY-MM-DD') as hoje
        from conta where id = ${contaId}
    `);
    const { fuso, hoje } = (r.rows[0] ?? { fuso: 'America/Sao_Paulo', hoje: new Date().toISOString().slice(0, 10) }) as { fuso: string; hoje: string };
    const periodo = lerPeriodo(de, ate, hoje);
    const linhas = await db
      .select({ id: campanha.id, nome: campanha.nome, status: campanha.status, modeloCategoria: campanha.modeloCategoria, iniciadaEm: campanha.iniciadaEm })
      .from(campanha)
      .where(
        and(
          eq(campanha.contaId, contaId),
          ne(campanha.status, 'rascunho'),
          sql`(${campanha.iniciadaEm} at time zone ${fuso})::date between ${periodo.de}::date and ${periodo.ate}::date`,
        ),
      )
      .orderBy(desc(campanha.iniciadaEm), desc(campanha.id))
      .limit(CAMPANHAS_MAXIMAS + 1);
    const limitado = linhas.length > CAMPANHAS_MAXIMAS;
    const escolhidas = linhas.slice(0, CAMPANHAS_MAXIMAS);
    const ids = escolhidas.map((l) => l.id);
    const totais = await totaisDaConversao(db, contaId, ids, janela);
    const custos = await custosDasCampanhas(db, contaId, escolhidas);
    const campanhas: CampanhaDoPeriodo[] = escolhidas.map((l) => ({
      id: l.id,
      nome: l.nome,
      status: l.status,
      iniciadaEm: l.iniciadaEm,
      ...resumoDaConversao(janela, totais.get(l.id) ?? TOTAIS_ZERADOS, custos.get(l.id) ?? null),
    }));
    return {
      ...periodo,
      janelaDias: janela,
      vendas: await situacaoDasVendas(db, contaId),
      totais: totaisDoPeriodo(campanhas),
      campanhas,
      limitado,
    };
  }

  async detalhe(contaId: string, campanhaId: string): Promise<ResumoCampanha> {
    const achada = await this.buscar(contaId, campanhaId);
    const [resumo] = await this.comContagens([achada]);
    return {
      ...resumo!,
      falhasPorMotivo: await this.falhasPorMotivo(contaId, campanhaId),
      custo: await custoDaCampanha(this.ctx.db, contaId, achada),
      tetoDoDisparo: achada.acaoPedidoId ? await this.tetoDoDisparo(contaId, achada) : null,
    };
  }

  /**
   * O teto do disparo aprovado e o que a campanha já gastou dele (Hub DMS, F5 parte B), pela MESMA conta que o worker
   * confere antes de cada lote (`folgaDoTeto`): o número da tela é o que segura o envio. O teto é o do pedido EM VIGOR
   * (o último executado: depois de um "continuar", o do pedido novo).
   */
  private async tetoDoDisparo(contaId: string, c: typeof campanha.$inferSelect): Promise<TetoDoDisparo | null> {
    const vigor = await pedidoEmVigor(this.ctx.db, contaId, c.id);
    if (!vigor) return null;
    const [p] = await this.ctx.db
      .select({
        teto: acaoPedido.tetoGastoCentavos,
        moeda: sql<string | null>`${acaoPedido.plano} -> 'custo' ->> 'moeda'`,
        aplicativo: acaoPedido.aplicativo,
        decididoEm: acaoPedido.decididoEm,
        quem: usuarioDaConta.nome,
      })
      .from(acaoPedido)
      .leftJoin(usuarioDaConta, and(eq(usuarioDaConta.id, acaoPedido.decididoPorUsuario), eq(usuarioDaConta.contaId, acaoPedido.contaId)))
      .where(and(eq(acaoPedido.id, vigor.id), eq(acaoPedido.contaId, contaId)))
      .limit(1);
    if (!p || p.teto === null) return null;
    const folga = await folgaDoTeto(this.ctx.db, contaId, { id: c.id, modeloCategoria: c.modeloCategoria, tetoCentavos: Number(p.teto), moeda: p.moeda }, 1);
    return {
      tetoCentavos: Number(p.teto),
      gastoCentavos: microsEmCentavos(folga.gastoMicros),
      moeda: p.moeda,
      pedidoId: vigor.id,
      aplicativo: p.aplicativo,
      aprovadoPor: p.quem ?? null,
      aprovadoEm: p.decididoEm,
      semComoContar: folga.semComoContar,
    };
  }

  /**
   * As falhas da campanha agrupadas pelo motivo, do mais comum para o menos.
   *
   * Pelo CÓDIGO da Meta quando há um (o título gravado pode ter mudado entre
   * versões do catálogo); pelo título quando a falha é nossa. Uma consulta,
   * sobre o índice da campanha.
   */
  private async falhasPorMotivo(contaId: string, campanhaId: string): Promise<Array<{ total: number; erro: ErroParaTela }>> {
    const r = (await this.ctx.db.execute(sql`
      select erro_codigo as "erroCodigo",
             case when erro_codigo is null then erro_titulo end as "erroTitulo",
             max(erro_detalhe) as "erroDetalhe",
             max(erro_meta) as "erroMeta",
             count(*)::int as total
        from campanha_destinatario
       where campanha_id = ${campanhaId} and status = 'falhou'
       group by 1, 2
       order by total desc, 1
       limit ${LIMITE_MOTIVOS_DE_FALHA}
    `)) as {
      rows: Array<{ erroCodigo: number | null; erroTitulo: string | null; erroDetalhe: string | null; erroMeta: string | null; total: number }>;
    };

    const pagamentoUrl = r.rows.some((l) => l.erroCodigo === ERRO_DE_PAGAMENTO)
      ? await this.meta.pagamentoUrl(contaId)
      : null;
    return r.rows.flatMap((l) => {
      const erro = erroDoDestinatario({ status: 'falhou', ...l }, pagamentoUrl);
      return erro ? [{ total: Number(l.total), erro }] : [];
    });
  }

  /**
   * Destinatários de uma campanha, com o que aconteceu com cada um.
   *
   * No máximo os 500 primeiros, com as FALHAS na frente — são elas que pedem
   * ação. Uma campanha de 50 mil pessoas não cabe numa resposta; os totais por
   * situação vêm do resumo, que conta tudo.
   */
  async destinatarios(contaId: string, campanhaId: string) {
    await this.buscar(contaId, campanhaId);

    const linhas = await this.ctx.db
      .select({
        id: campanhaDestinatario.id,
        telefone: campanhaDestinatario.telefoneE164,
        status: campanhaDestinatario.status,
        erroCodigo: campanhaDestinatario.erroCodigo,
        erroTitulo: campanhaDestinatario.erroTitulo,
        erroDetalhe: campanhaDestinatario.erroDetalhe,
        erroMeta: campanhaDestinatario.erroMeta,
        enviadaEm: campanhaDestinatario.enviadaEm,
        entregueEm: campanhaDestinatario.entregueEm,
        lidaEm: campanhaDestinatario.lidaEm,
        falhouEm: campanhaDestinatario.falhouEm,
      })
      .from(campanhaDestinatario)
      .where(eq(campanhaDestinatario.campanhaId, campanhaId))
      .orderBy(sql`(${campanhaDestinatario.status} = 'falhou') desc`, campanhaDestinatario.criadoEm)
      .limit(LIMITE_DESTINATARIOS_TELA);

    const pagamentoUrl = linhas.some((l) => l.status === 'falhou' && l.erroCodigo === ERRO_DE_PAGAMENTO)
      ? await this.meta.pagamentoUrl(contaId)
      : null;
    return linhas.map(({ erroCodigo, erroMeta, ...l }) => {
      const erro = erroDoDestinatario({ ...l, erroCodigo, erroMeta }, pagamentoUrl);
      return {
        ...l,
        // `erroTitulo` e `erroDetalhe` seguem para o app que ainda não lê
        // `erro`: já com o texto do catálogo, e o que fazer junto.
        erroTitulo: erro?.titulo ?? l.erroTitulo,
        erroDetalhe: erro ? frasesDoErro(erro) : l.erroDetalhe,
        erro,
      };
    });
  }

  private async buscar(contaId: string, campanhaId: string) {
    const [achada] = await this.ctx.db
      .select()
      .from(campanha)
      .where(and(eq(campanha.id, campanhaId), eq(campanha.contaId, contaId)))
      .limit(1);

    // 404 e não 403: dizer "existe, mas não é sua" confirma a existência do id
    // para quem está sondando. A RLS já filtraria, mas o `where` explícito
    // deixa a intenção visível para quem lê.
    if (!achada) throw new NotFoundException('Campanha não encontrada.');
    return achada;
  }

  /**
   * Junta a campanha à contagem por status.
   *
   * Contado na hora, do banco. Contador guardado precisa ser mantido no envio e
   * no webhook, e o dia em que um dos dois falha o número na tela mente sem
   * ninguém perceber.
   */
  private async comContagens(campanhas: (typeof campanha.$inferSelect)[]): Promise<ResumoCampanha[]> {
    if (!campanhas.length) return [];
    const ids = campanhas.map((c) => c.id);

    // Duas queries para a lista inteira, e não duas por campanha.
    const linhas = await this.ctx.db
      .select({ campanhaId: campanhaDestinatario.campanhaId, status: campanhaDestinatario.status, quantos: count() })
      .from(campanhaDestinatario)
      .where(inArray(campanhaDestinatario.campanhaId, ids))
      .groupBy(campanhaDestinatario.campanhaId, campanhaDestinatario.status);

    const respostas = await this.ctx.db
      .select({ campanhaId: campanhaDestinatario.campanhaId, quantas: count() })
      .from(campanhaDestinatario)
      .where(and(inArray(campanhaDestinatario.campanhaId, ids), sql`${campanhaDestinatario.respondidaEm} is not null`))
      .groupBy(campanhaDestinatario.campanhaId);
    const respondidas = new Map(respostas.map((r) => [r.campanhaId, Number(r.quantas)]));

    // O grupo de controle (F5), só das campanhas que têm: uma consulta para a lista inteira.
    const comControle = campanhas.filter((c) => c.controlePercentual).map((c) => c.id);
    const controles = comControle.length
      ? await this.ctx.db
          .select({ campanhaId: campanhaControle.campanhaId, quantos: count() })
          .from(campanhaControle)
          .where(inArray(campanhaControle.campanhaId, comControle))
          .groupBy(campanhaControle.campanhaId)
      : [];
    const noControle = new Map(controles.map((r) => [r.campanhaId, Number(r.quantos)]));

    const idsListas = [...new Set(campanhas.map((c) => c.listaId).filter((v): v is string => Boolean(v)))];
    const listas = idsListas.length
      ? await this.ctx.db
          .select({ id: contatoLista.id, nome: contatoLista.nome })
          .from(contatoLista)
          .where(inArray(contatoLista.id, idsListas))
      : [];
    const nomeDaLista = new Map(listas.map((l) => [l.id, l.nome]));

    // O limite da Meta é da CONTA: uma leitura serve a todas as campanhas
    // ativas da lista. Sem campanha ativa, nem pergunta.
    const ativas = campanhas.some((c) => ESTADOS_ATIVOS.includes(c.status as (typeof ESTADOS_ATIVOS)[number]));
    const meta = ativas ? await capacidadeDaMeta(this.ctx.db, campanhas[0]!.contaId) : null;
    const metaCheia = meta && meta.usados >= meta.limite ? meta : null;
    const agora = new Date();

    // A página de pagamento da conta na Meta só é lida quando alguma campanha
    // pausou por ele: é o botão do aviso, quando a Meta não mandou o endereço.
    const pausouPeloPagamento = campanhas.some((c) => c.status === 'pausada' && c.pausaErroCodigo === ERRO_DE_PAGAMENTO);
    const pagamentoUrl = pausouPeloPagamento ? await this.meta.pagamentoUrl(campanhas[0]!.contaId) : null;

    // O orçamento é da CONTA: uma leitura serve a todas as campanhas que ele pausou.
    const pausouPeloOrcamento = campanhas.some((c) => c.status === 'pausada' && c.pausaMotivo === 'orcamento');
    const orcamento = pausouPeloOrcamento ? await estadoDoOrcamento(this.ctx.db, campanhas[0]!.contaId) : null;
    const fraseDoOrcamento = orcamento ? frasePausaPeloOrcamento(orcamento.usos, orcamento.moeda) : null;

    return campanhas.map((c) => {
      const porStatus: Record<string, number> = {};
      let total = 0;
      for (const l of linhas) {
        if (l.campanhaId !== c.id) continue;
        porStatus[l.status] = Number(l.quantos);
        total += Number(l.quantos);
      }

      let espera: EsperaDaCampanha | null = null;
      if (ESTADOS_ATIVOS.includes(c.status as (typeof ESTADOS_ATIVOS)[number])) {
        if (c.retomarEm && c.retomarEm > agora) espera = { motivo: 'ritmo', ate: c.retomarEm, limite: null };
        else if (metaCheia) espera = { motivo: 'limite_meta', ate: metaCheia.liberaEm, limite: metaCheia.limite };
      }

      return this.montarResumo(
        c,
        porStatus,
        total,
        c.listaId ? (nomeDaLista.get(c.listaId) ?? null) : null,
        espera,
        respondidas.get(c.id) ?? 0,
        pagamentoUrl,
        fraseDoOrcamento,
        c.controlePercentual ? { percentual: c.controlePercentual, pessoas: noControle.get(c.id) ?? 0 } : null,
      );
    });
  }

  private montarResumo(
    c: typeof campanha.$inferSelect,
    porStatus: Record<string, number>,
    total: number,
    listaNome: string | null,
    espera: EsperaDaCampanha | null = null,
    respondidas = 0,
    pagamentoUrl: string | null = null,
    fraseDoOrcamento: string | null = null,
    grupoDeControle: ResumoCampanha['grupoDeControle'] = null,
  ): ResumoCampanha {
    const peloOrcamento = c.status === 'pausada' && c.pausaMotivo === 'orcamento';
    return {
      id: c.id,
      nome: c.nome,
      modeloNome: c.modeloNome,
      modeloIdioma: c.modeloIdioma,
      status: c.status,
      pausaMotivo: c.status === 'pausada' ? c.pausaMotivo : null,
      // A pausa no teto do disparo aprovado (Hub DMS, F5 parte B) não volta sozinha nem pela tela: a frase diz o caminho.
      pausaTexto: peloOrcamento ? fraseDoOrcamento : c.status === 'pausada' && c.pausaMotivo === 'teto_aprovado' ? pausaNoTeto(c.integracaoProduto) : null,
      pausaAte: peloOrcamento ? c.retomarEm : null,
      pausaErro:
        c.status === 'pausada' && c.pausaErroCodigo != null && PAUSAS_POR_ERRO.includes(c.pausaMotivo ?? '')
          ? comLinkDoPagamento(erroParaTela(traduzirErroMeta(c.pausaErroCodigo, c.pausaErroMeta)), pagamentoUrl)
          : null,
      variavelCabecalho: variavelDoTitulo(lerPlano(c.envio)),
      ...escolhasDoPlano(lerPlano(c.envio)),
      criadoEm: c.criadoEm,
      iniciadaEm: c.iniciadaEm,
      concluidaEm: c.concluidaEm,
      porStatus,
      total,
      listaNome,
      modeloCategoria: c.modeloCategoria ?? null,
      publicoOrigem: c.publicoOrigem ?? null,
      publicoRotulo: c.publicoRotulo ?? null,
      publicoRegras: (c.publicoRegras as RegrasDaCampanha | null) ?? null,
      publicoSalvoId: c.publicoSalvoId ?? null,
      modeloId: c.modeloId,
      listaId: c.listaId,
      janelaDias: (c.janelaDias as number[] | null) ?? [],
      janelaInicio: c.janelaInicio,
      janelaFim: c.janelaFim,
      pausaSegundos: c.pausaSegundos,
      maxPorDia: c.maxPorDia,
      maxPorSemana: c.maxPorSemana,
      maxPorMes: c.maxPorMes,
      espera,
      respondidas,
      grupoDeControle,
      descansoDias: c.descansoDias ?? null,
      integracaoProduto: c.integracaoProduto ?? null,
    };
  }

  /** Telefone nunca vai inteiro para o log. */
  private mascarar(valor: string): string {
    return valor.length <= 4 ? '••••' : `••••${valor.slice(-4)}`;
  }
}
