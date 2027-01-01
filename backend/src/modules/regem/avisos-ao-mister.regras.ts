/**
 * OS AVISOS AO MISTER — as peças sem rede nem banco (Padrão DMS §15.6). O Regemcast conta ao Regem, só em
 * fatos, que uma campanha espera a aprovação de uma pessoa; quem escreve a frase, escolhe a hora e avisa o
 * dono é o Mister, do Regem. Ninguém aprova por lá: a aprovação continua só na tela do Regemcast, com o
 * segundo fator. Nasce desligado (`AVISOS_AO_MISTER=1` na API) e só vale para a empresa cujo presidente
 * deixou ligada a permissão `mister.propostas.enviar`, opcional, no "Conectar pelo Regem".
 */
import { cabecalhosAviso, semEscondidos, type CabecalhosAviso, type Proposta } from '../../dms/integracao-dms';
import type { PedidoParaOMister } from '../aprovacao/aprovacao.consulta';

/** A permissão opcional do clique. Sem ela na resposta, nada sai. */
export const PERMISSAO_DO_MISTER = 'mister.propostas.enviar';

/** A chave do produto, lida só aqui. Desligada, o clique é o de sempre e a rotina não lê nada. */
export function avisosAoMisterLigados(env: Record<string, string | undefined> = process.env): boolean {
  return ['1', 'true', 'sim'].includes((env.AVISOS_AO_MISTER ?? '').trim().toLowerCase());
}

const MIN = 60_000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;

/** Enquanto o pedido espera, o mesmo aviso vai de novo a cada hora: só diz que ainda é assim. */
const REPETIR_MS = HORA;
/** O teto do Regem: situações abertas de uma vez. */
const ABERTAS_POR_EMPRESA = 20;

// ───────────────────────────── o que fica guardado ─────────────────────────────

export type MotivoDaParada = 'permissao-retirada' | 'ligacao-invalida' | 'ligacao-suspensa';

export interface EmpresaDoMister {
  /** De qual conexão é esta linha: a parada e a espera de antes do clique novo não valem mais. */
  ligadaEm: string;
  /** O envio parou até um clique novo. */
  parado?: { motivo: MotivoDaParada; em: string };
  /** O Regem pediu para esperar, ou ainda não abriu a porta. */
  esperarAte?: string;
}

export interface Aberta {
  /** A empresa do Regem em que o aviso foi aberto: a ligação daqui vale para ela inteira. */
  loja: string;
  desde: string;
  /** `null` = gravado ANTES de mandar: a resposta que se perde não esconde o que falta encerrar. */
  enviadaEm: string | null;
  /** O Regem recusou este aviso: o mesmo não vai de novo. */
  recusada?: true;
}

/** A coluna `integracao_regem_mister.estado`. Só a rotina escreve nela. */
export interface EstadoDoMister {
  lojas: Record<string, EmpresaDoMister>;
  abertas: Record<string, Aberta>;
}

const objeto = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const instante = (v: unknown): string | undefined => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : undefined);

/** O estado guardado, conferido. Torto ou ausente = vazio. */
export function lerEstadoDoMister(coluna: unknown): EstadoDoMister {
  const m = objeto(coluna);
  const estado: EstadoDoMister = { lojas: {}, abertas: {} };
  for (const [id, bruto] of Object.entries(objeto(m.lojas))) {
    const l = objeto(bruto);
    const p = objeto(l.parado);
    const ligadaEm = instante(l.ligadaEm);
    const esperarAte = instante(l.esperarAte);
    if (!ligadaEm) continue;
    const empresa: EmpresaDoMister = { ligadaEm };
    if (typeof p.motivo === 'string') empresa.parado = { motivo: p.motivo as MotivoDaParada, em: instante(p.em) ?? '' };
    if (esperarAte) empresa.esperarAte = esperarAte;
    estado.lojas[id] = empresa;
  }
  for (const [chave, bruto] of Object.entries(objeto(m.abertas))) {
    const a = objeto(bruto);
    const desde = instante(a.desde);
    if (typeof a.loja !== 'string' || !desde) continue;
    estado.abertas[chave] = {
      loja: a.loja,
      desde,
      enviadaEm: instante(a.enviadaEm) ?? null,
      ...(a.recusada === true ? { recusada: true as const } : {}),
    };
  }
  return estado;
}

// ───────────────────────────── a conexão com o Regem ─────────────────────────────

/** O que esta rotina lê de `integracao_regem`. */
export interface ConexaoDoMister {
  origem: string;
  credencialCifrada: string | null;
  empresaId: string | null;
  escopos: readonly string[];
  ligadaEm: Date | null;
}

/** O presidente deixou o Regemcast mandar avisos ao Mister? Só pelo clique: o token do console não assina. */
export const podeAvisarOMister = (c: ConexaoDoMister | null | undefined): boolean =>
  !!c && c.origem === 'clique' && !!c.credencialCifrada && !!c.empresaId && c.escopos.includes(PERMISSAO_DO_MISTER);

/** O que está guardado DESTA conexão. O clique novo tira a parada e a espera. */
export function guardadoDaConexao(c: ConexaoDoMister, estado: EstadoDoMister): EmpresaDoMister | undefined {
  const guardado = estado.lojas[c.empresaId ?? ''];
  return guardado?.ligadaEm === c.ligadaEm?.toISOString() ? guardado : undefined;
}

/** Dá para falar com o Regem por esta conexão agora? `nunca` = sem a ligação ou sem a permissão. */
export type ComoFalar = 'sim' | 'espere' | 'nunca';

export function comoFalar(c: ConexaoDoMister | null | undefined, estado: EstadoDoMister, agora: Date): ComoFalar {
  if (!c || !podeAvisarOMister(c)) return 'nunca';
  const guardado = guardadoDaConexao(c, estado);
  if (guardado?.parado) return 'nunca';
  return guardado?.esperarAte && Date.parse(guardado.esperarAte) > agora.getTime() ? 'espere' : 'sim';
}

export type SituacaoDosAvisosAoMister = 'ligados' | 'sem_permissao' | 'parados';

/** A linha da tela: o presidente deu a permissão, e o envio está andando? */
export function situacaoDosAvisosAoMister(c: ConexaoDoMister, estado: EstadoDoMister): SituacaoDosAvisosAoMister {
  if (!podeAvisarOMister(c)) return 'sem_permissao';
  const motivo = guardadoDaConexao(c, estado)?.parado?.motivo;
  if (!motivo) return 'ligados';
  return motivo === 'permissao-retirada' ? 'sem_permissao' : 'parados';
}

// ───────────────────────────── o que fazer nesta volta ─────────────────────────────

const PREFIXO_DA_CHAVE = 'regemcast/campanha/';
export const chaveDoPedido = (pedidoId: string): string => `${PREFIXO_DA_CHAVE}${pedidoId}`;
export const pedidoDaChave = (chave: string): string => (chave.startsWith(PREFIXO_DA_CHAVE) ? chave.slice(PREFIXO_DA_CHAVE.length) : '');

export type Passo =
  | { faz: 'mandar'; chave: string; loja: string; desde: string; pedido: PedidoParaOMister }
  | { faz: 'encerrar'; chave: string; loja: string; motivo: 'resolvido' | 'cancelado' }
  | { faz: 'esquecer'; chave: string; loja: string };

/**
 * O pedido agora: `espera` uma pessoa, foi `aprovado` (também o que já saiu, ou que falhou ao sair: a decisão
 * foi tomada) ou `acabou` sem aprovação (recusado, vencido, cancelado, ou que não existe mais).
 */
export function situacaoDoPedido(p: PedidoParaOMister | undefined, agora: Date): 'espera' | 'aprovado' | 'acabou' {
  if (!p) return 'acabou';
  if (p.situacao === 'aguardando') return p.venceEm.getTime() > agora.getTime() ? 'espera' : 'acabou';
  return ['aprovado', 'executando', 'executado', 'falhou'].includes(p.situacao) ? 'aprovado' : 'acabou';
}

/**
 * Os passos da volta: primeiro encerra o que foi decidido (o que o Regem aceitou na frente), depois manda o que
 * acabou de nascer e o que completou uma hora, do mais antigo ao mais novo, até o teto de abertas.
 */
export function passosDaVolta(d: {
  conexao: ConexaoDoMister | null | undefined;
  estado: EstadoDoMister;
  pedidos: readonly PedidoParaOMister[];
  agora: Date;
}): Passo[] {
  const { estado, agora } = d;
  const empresa = d.conexao?.empresaId ?? '';
  const falar = comoFalar(d.conexao, estado, agora);
  const pedidos = new Map(d.pedidos.map((p) => [chaveDoPedido(p.id), p]));

  const passos: Passo[] = [];
  const abertas = Object.entries(estado.abertas).sort(([, a], [, b]) => Number(!!a.recusada) - Number(!!b.recusada));
  for (const [chave, a] of abertas) {
    // A conta passou a outra empresa, ou a ligação não serve mais: não há por onde encerrar.
    if (falar === 'nunca' || a.loja !== empresa) {
      passos.push({ faz: 'esquecer', chave, loja: a.loja });
      continue;
    }
    if (falar === 'espere') continue;
    const situacao = situacaoDoPedido(pedidos.get(chave), agora);
    if (situacao !== 'espera') passos.push({ faz: 'encerrar', chave, loja: a.loja, motivo: situacao === 'aprovado' ? 'resolvido' : 'cancelado' });
  }
  if (falar !== 'sim') return passos;

  let quantas = abertas.filter(([, a]) => !a.recusada && a.loja === empresa).length;
  const esperando = [...pedidos]
    .filter(([, p]) => situacaoDoPedido(p, agora) === 'espera')
    .sort(([, a], [, b]) => a.criadoEm.getTime() - b.criadoEm.getTime() || (a.id < b.id ? -1 : 1));
  for (const [chave, pedido] of esperando) {
    const guardada = estado.abertas[chave];
    const a = guardada?.loja === empresa ? guardada : undefined;
    if (a) {
      const passou = a.enviadaEm ? agora.getTime() - Date.parse(a.enviadaEm) : Infinity;
      if (a.recusada || passou < REPETIR_MS) continue;
    } else {
      if (quantas >= ABERTAS_POR_EMPRESA) continue;
      quantas += 1;
    }
    passos.push({ faz: 'mandar', chave, loja: empresa, desde: pedido.criadoEm.toISOString(), pedido });
  }
  return passos;
}

// ───────────────────────────── o corpo e a assinatura ─────────────────────────────

const LINK = /(?:https?:\/\/|www\.)\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|br|co|io|app|me|ly|link|site|shop|online|xyz|info)(?:\/\S*)?\b/giu;
const EMAIL = /\S+@\S+/gu;
/** Oito algarismos ou mais, mesmo separados: telefone ou documento, nunca nome de campanha. */
const NUMERO_COMPRIDO = /[+(]{0,2}\d(?:[\s().-]{0,2}\d){7,}/gu;
const LETRAS_DO_NOME = 60;

/** O nome que a empresa deu à campanha, sem o que o Regem não recebe (link, telefone, e-mail, aspas). */
export function nomeDaCampanha(nome: string): string {
  const limpo = semEscondidos(nome)
    .replace(EMAIL, ' ')
    .replace(LINK, ' ')
    .replace(NUMERO_COMPRIDO, ' ')
    .replace(/["“”«»<>{}[\]|\\*_~`]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return [...limpo].slice(0, LETRAS_DO_NOME).join('').trim() || 'Campanha';
}

/** Até onde o Regem aceita o custo. Fora disso ele fica de fora, e o resto do aviso vale. */
const MAX_CUSTO_CENTAVOS = 100_000_000_00;

/**
 * A campanha que espera aprovação, só em fatos. Nada do texto da mensagem, de quem pediu nem de quem recebe. O
 * custo só vai em real. Quem manda confere com `problemaDaProposta` antes.
 */
export function propostaDaCampanha(d: { numero: string; chave: string; empresa: string; pedido: PedidoParaOMister; agora: Date }): Proposta {
  const { pedido } = d;
  const lido_em = d.agora.toISOString();
  const fonte = 'campanhas';
  const vence = pedido.venceEm.toISOString();
  const centavos = pedido.custoCentavos;
  const comCusto = pedido.moeda === 'BRL' && centavos !== null && Number.isSafeInteger(centavos) && centavos >= 0 && centavos <= MAX_CUSTO_CENTAVOS;
  return {
    numero: d.numero,
    chave: d.chave,
    tipo: 'campanha.espera_aprovacao',
    versao_do_tipo: 1,
    origem: { produto: 'regemcast', regra: 'campanha_pronta_sem_aprovacao' },
    empresa: d.empresa,
    fatos: [
      { fato: 'campanha_nome', valor: nomeDaCampanha(pedido.nome), lido_em, fonte },
      { fato: 'pessoas', valor: pedido.pessoas, lido_em, fonte },
      ...(comCusto ? [{ fato: 'custo_estimado_centavos', valor: centavos, lido_em, fonte }] : []),
      { fato: 'desde', valor: pedido.criadoEm.toISOString(), lido_em, fonte },
      { fato: 'vence_em', valor: vence, lido_em, fonte },
    ],
    opcoes: [
      { id: 'abrir', recomendada: true, efeito: 'aprovar_no_regemcast', nivel: 'so_na_tela' },
      { id: 'deixar', efeito: 'nenhum', nivel: 'propor' },
    ],
    se_ninguem_decidir: 'nao_sai',
    urgencia_sugerida: 'hoje',
    vence_em: vence,
  };
}

const FORMA_DA_LIGACAO = /^dms_lg_regem_([A-Za-z0-9_-]{43})_[A-Za-z0-9_-]{6}$/;

/** Os cabeçalhos da assinatura (§9), com o segredo da própria ligação, sobre o texto que vai. */
export function assinarEnvio(ligacao: string, numero: string, corpo: string, agora: Date): CabecalhosAviso {
  const m = FORMA_DA_LIGACAO.exec(ligacao);
  if (!m?.[1]) throw new TypeError('A ligação não tem a forma da do Regem.');
  return cabecalhosAviso(`whsec_${Buffer.from(m[1], 'base64url').toString('base64')}`, numero, corpo, agora);
}

// ───────────────────────────── a resposta do Regem ─────────────────────────────

export type Desfecho =
  | { tipo: 'ok' }
  /** O token não serviu: outro token e outra assinatura, uma vez. */
  | { tipo: 'token'; detalhe: string }
  /** Para até um clique novo. */
  | { tipo: 'parar'; motivo: MotivoDaParada; detalhe: string }
  | { tipo: 'esperar'; ate: string; detalhe: string }
  /** O mesmo corpo não vai de novo. */
  | { tipo: 'nao_repetir'; detalhe: string }
  /** Não se sabe se entrou: a próxima volta repete, com a mesma chave. */
  | { tipo: 'sem_resposta'; detalhe: string };

const PARADAS: Readonly<Record<string, MotivoDaParada>> = {
  '401 ligacao-invalida': 'ligacao-invalida',
  '403 permissao-retirada': 'permissao-retirada',
  '403 ligacao-suspensa': 'ligacao-suspensa',
};

/** O `Retry-After` (segundos ou data), entre 1 segundo e 1 dia; sem ele, 1 minuto. */
function esperaPedida(retryAfter: string | null, agora: Date): number {
  const v = (retryAfter ?? '').trim();
  const ms = /^\d+$/.test(v) ? Number(v) * 1000 : Date.parse(v) - agora.getTime();
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 1000), DIA) : MIN;
}

/** O que fazer com cada resposta da porta. Só o `detail` do problema segue para o log. */
export function lerResposta(r: { status: number; corpo: unknown; retryAfter: string | null }, agora: Date): Desfecho {
  if (r.status >= 200 && r.status < 300) return { tipo: 'ok' };
  const c = objeto(r.corpo);
  const nome = typeof c.type === 'string' ? (c.type.split('/').pop() ?? '') : '';
  const frase = typeof c.detail === 'string' ? c.detail.slice(0, 300) : '';
  const detalhe = [`${r.status} ${nome}`.trim(), frase].filter(Boolean).join(': ');
  const esperar = (ms: number): Desfecho => ({ tipo: 'esperar', ate: new Date(agora.getTime() + ms).toISOString(), detalhe });

  const motivo = PARADAS[`${r.status} ${nome}`];
  if (motivo) return { tipo: 'parar', motivo, detalhe };
  if (r.status === 401) return { tipo: 'token', detalhe };
  // Sem o nome do problema, a porta ainda não abriu; com ele, a empresa guardada não é a de lá.
  if (r.status === 404) return esperar(DIA);
  if (r.status === 429 || r.status === 503) return esperar(esperaPedida(r.retryAfter, agora));
  // 403 sem o nome do problema foi barrado no caminho, e não pelo Regem: mais tarde.
  if (r.status === 403 && !nome) return esperar(HORA);
  if (r.status >= 400 && r.status < 500) return { tipo: 'nao_repetir', detalhe };
  return { tipo: 'sem_resposta', detalhe };
}
