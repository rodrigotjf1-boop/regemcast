/**
 * De onde sai um público: uma lista, uma importação, a base inteira, um
 * perfil, um estado (pelo DDD) ou um público pronto — como condição sobre a
 * tabela `contato` (sem alias: é o que `expressaoSegmento` e
 * `expressaoPublico` esperam).
 *
 * Um lugar só para os blocos (dividir em blocos) e para a campanha ("Quem
 * recebe → Da base"): o número que uma tela conta é o que a outra entrega.
 * A campanha também aceita o público montado com regras (`regras`,
 * migration 053, `regras-do-publico.ts`), que os blocos e a porta MCP não usam.
 */
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { and, eq, inArray, ne, sql, type SQL } from 'drizzle-orm';

import { ESTADOS, dddsDaUf } from '../../common/ddd';
import type { Db } from '../../db/contexto';
import { campanha, conta, contatoLista, importacao, publicoSalvo } from '../../db/schema';
import { rastreioDaCampanha } from '../campanha/conversao.regras';
import { descreverPublico, expressaoPublico } from './publicos';
import { limitesDosPublicos, publicoValido } from './publicos.service';
import {
  expressaoDaParte,
  expressaoDasRegras,
  resumoDasRegras,
  validarParte,
  validarRegras,
  type ContextoDasRegras,
  type RegraDoPublico,
  type RegrasDaCampanha,
} from './regras-do-publico';
import { SEGMENTOS, descreverSegmentos, expressaoSegmento, type Segmento } from './segmentacao';
import { parametrosDaConta } from './segmentacao.service';

/**
 * As origens que os blocos, a porta MCP e a campanha aceitam. A porta MCP usa
 * esta lista no esquema das ferramentas: mudar aqui muda o contrato com os
 * parceiros (Padrão DMS §12).
 */
export const ORIGENS_DO_PUBLICO = ['lista', 'importacao', 'base', 'perfil', 'regiao', 'publico'] as const;
export type OrigemDoPublico = (typeof ORIGENS_DO_PUBLICO)[number];

/**
 * As origens da TELA da campanha: as de cima mais o público montado com regras
 * (migration 053). Fica fora da porta MCP nesta versão.
 */
export const ORIGENS_DA_TELA = [...ORIGENS_DO_PUBLICO, 'regras'] as const;
export type OrigemDaTela = (typeof ORIGENS_DA_TELA)[number];

/** O que a tela pede. `origemId` é a lista ou a importação. */
export interface PedidoDeOrigem {
  origem: OrigemDaTela;
  origemId?: string | null;
  segmento?: string | null;
  uf?: string | null;
  publico?: string | null;
  publicoValor?: string | null;
  /** As regras, quando a origem é `regras` sem público salvo. */
  regras?: unknown;
  /** O público salvo: com ele, valem as regras GRAVADAS, não as do pedido. */
  publicoSalvoId?: string | null;
  /** Só uma parte do público: do contato `parteDe` ao `parteAte`. Só na origem `regras`. */
  parteDe?: number | null;
  parteAte?: number | null;
}

export interface Origem {
  /** Condição sobre a tabela `contato`, sem alias. */
  filtro: SQL;
  /** O nome como a tela mostra: "Base inteira", o arquivo, o perfil, o público. */
  nome: string;
  /** O que identifica a escolha (o perfil, o estado, `publico:valor`). */
  rotulo: string | null;
  origemId: string | null;
  /** Na origem `regras`: as regras e a parte que valeram, e o público salvo de onde vieram. */
  regras?: RegrasDaCampanha & { publicoSalvoId: string | null };
  /** Na origem `regras` com parte: o público inteiro, sem a parte (a prévia mostra "de N"). */
  filtroSemParte?: SQL;
}

/**
 * O fuso da conta e os números dos perfis: o que as regras precisam para virar
 * SQL. Com a regra "Comprou com o cupom ou o link" (F4b), também o cupom e a
 * origem de cada campanha já disparada que tem algum, normalizados aqui pela
 * MESMA regra de "Pela campanha" (`rastreioDaCampanha`).
 */
export async function contextoDasRegras(db: Db, contaId: string, regras: readonly RegraDoPublico[] = []): Promise<ContextoDasRegras> {
  const [c] = await db.select({ fuso: conta.timezone }).from(conta).where(eq(conta.id, contaId)).limit(1);
  const ctx: ContextoDasRegras = { fuso: c?.fuso || 'America/Sao_Paulo', parametros: await parametrosDaConta(db, contaId) };
  if (regras.some((r) => r.campo === 'conv_rastreio')) {
    const linhas = await db
      .select({ id: campanha.id, rastreioCupom: campanha.rastreioCupom, rastreioOrigem: campanha.rastreioOrigem, envio: campanha.envio })
      .from(campanha)
      .where(
        and(
          eq(campanha.contaId, contaId),
          ne(campanha.status, 'rascunho'),
          sql`(${campanha.rastreioCupom} is not null or ${campanha.rastreioOrigem} is not null or ${campanha.envio} ? 'cupom')`,
        ),
      );
    ctx.rastreios = linhas
      .map((l) => ({ campanha: l.id, ...rastreioDaCampanha(l) }))
      .filter((x) => x.cupom || x.origem)
      .map(({ campanha: id, cupom, origem }) => ({ campanha: id, cupom, origem }));
  }
  return ctx;
}

/**
 * As campanhas que as regras da conversão citam (`campanha`): o nome de cada
 * uma e as regras (pelo número, a partir de 1) cuja campanha não é desta conta
 * ou ainda é rascunho — rascunho não tem entrega, e é o único que se apaga.
 */
export async function campanhasDasRegras(
  db: Db,
  contaId: string,
  regras: readonly RegraDoPublico[],
): Promise<{ nomes: Map<string, string>; faltando: number[] }> {
  const ids = [...new Set(regras.flatMap((r) => (r.campanha ? [r.campanha] : [])))];
  const nomes = new Map<string, string>();
  if (ids.length) {
    const linhas = await db
      .select({ id: campanha.id, nome: campanha.nome })
      .from(campanha)
      .where(and(eq(campanha.contaId, contaId), inArray(campanha.id, ids), ne(campanha.status, 'rascunho')));
    for (const l of linhas) nomes.set(l.id.toLowerCase(), l.nome);
  }
  const faltando = regras.flatMap((r, i) => (r.campanha && !nomes.has(r.campanha) ? [i + 1] : []));
  return { nomes, faltando };
}

/** Como `campanhasDasRegras`, mas recusa a regra com campanha que não vale. */
export async function exigirCampanhasDasRegras(
  db: Db,
  contaId: string,
  regras: readonly RegraDoPublico[],
): Promise<Map<string, string>> {
  const { nomes, faltando } = await campanhasDasRegras(db, contaId, regras);
  if (faltando.length) {
    throw new BadRequestException(
      `Regra ${faltando[0]}: a campanha escolhida não está entre as campanhas já disparadas desta conta. Escolha outra.`,
    );
  }
  return nomes;
}

/** As regras de um público salvo da conta, conferidas de novo (um campo pode ter saído da lista). */
export async function regrasDoPublicoSalvo(
  db: Db,
  contaId: string,
  id: string,
): Promise<{ nome: string; regras: RegrasDaCampanha['regras'] }> {
  const [s] = await db
    .select({ nome: publicoSalvo.nome, regras: publicoSalvo.regras })
    .from(publicoSalvo)
    .where(and(eq(publicoSalvo.id, id), eq(publicoSalvo.contaId, contaId)))
    .limit(1);
  if (!s) throw new NotFoundException('Público salvo não encontrado. Ele pode ter sido excluído.');
  const v = validarRegras(s.regras);
  if ('erro' in v) {
    throw new BadRequestException(
      `O público salvo "${s.nome}" tem uma regra que não vale mais (${v.erro}). Edite as regras em Contatos › Públicos salvos.`,
    );
  }
  return { nome: s.nome, regras: v.regras };
}

/** O nome da importação: o arquivo, ou o jeito como os números entraram. */
export function nomeDaImportacao(i: { arquivoNome: string | null; formato: string }): string {
  return i.arquivoNome || (i.formato === 'texto' ? 'Números colados' : 'Importação');
}

/** A condição de "quem veio desta importação", sobre `contato` — a mesma da contagem e da escolha. */
export function filtroDaImportacao(importacaoId: string, listaId: string | null): SQL {
  // Quem o arquivo trouxe de novo e, se a importação foi para uma lista,
  // também quem já estava na base e entrou nela.
  const naLista = listaId
    ? sql` or exists (select 1 from contato_lista_item li where li.lista_id = ${listaId} and li.contato_id = contato.id)`
    : sql``;
  return sql`(contato.importacao_id = ${importacaoId}${naLista})`;
}

export async function origemDoPublico(db: Db, contaId: string, pedido: PedidoDeOrigem): Promise<Origem> {
  switch (pedido.origem) {
    case 'lista': {
      if (!pedido.origemId) throw new BadRequestException('Escolha a lista.');
      const [l] = await db
        .select({ id: contatoLista.id, nome: contatoLista.nome })
        .from(contatoLista)
        .where(and(eq(contatoLista.id, pedido.origemId), eq(contatoLista.contaId, contaId)))
        .limit(1);
      if (!l) throw new NotFoundException('Lista não encontrada.');
      return {
        filtro: sql`exists (select 1 from contato_lista_item i where i.lista_id = ${l.id} and i.contato_id = contato.id)`,
        nome: l.nome,
        rotulo: l.nome,
        origemId: l.id,
      };
    }
    case 'importacao': {
      if (!pedido.origemId) throw new BadRequestException('Escolha a importação.');
      const [i] = await db
        .select({ id: importacao.id, arquivoNome: importacao.arquivoNome, formato: importacao.formato, listaId: importacao.listaId })
        .from(importacao)
        .where(and(eq(importacao.id, pedido.origemId), eq(importacao.contaId, contaId)))
        .limit(1);
      if (!i) throw new NotFoundException('Importação não encontrada.');
      const nome = nomeDaImportacao(i);
      return { filtro: filtroDaImportacao(i.id, i.listaId), nome, rotulo: nome, origemId: i.id };
    }
    case 'base':
      return { filtro: sql`true`, nome: 'Base inteira', rotulo: null, origemId: null };
    case 'perfil': {
      const segmento = pedido.segmento as Segmento;
      if (!SEGMENTOS.includes(segmento)) throw new BadRequestException('Perfil desconhecido.');
      const p = await parametrosDaConta(db, contaId);
      const nome = descreverSegmentos(p)[segmento].nome;
      return { filtro: sql`${expressaoSegmento(p)} = ${segmento}`, nome, rotulo: segmento, origemId: null };
    }
    case 'regiao': {
      const uf = (pedido.uf ?? '').toUpperCase();
      const ddds = dddsDaUf(uf);
      if (!ddds.length) throw new BadRequestException('Estado desconhecido.');
      return {
        // Entre parênteses: quem combinar com outra condição não mistura o `and` daqui.
        filtro: sql`(contato.telefone_e164 like '55%' and substr(contato.telefone_e164, 3, 2) in (${sql.join(
          ddds.map((d) => sql`${d}`),
          sql`, `,
        )}))`,
        nome: ESTADOS[uf] ?? uf,
        rotulo: uf,
        origemId: null,
      };
    }
    case 'publico': {
      const { publico, valor } = publicoValido(pedido.publico ?? undefined, pedido.publicoValor);
      const l = await limitesDosPublicos(db, contaId);
      return {
        filtro: expressaoPublico(publico, valor, l),
        nome: descreverPublico(publico, valor, l).nome,
        rotulo: valor ? `${publico}:${valor}` : publico,
        origemId: null,
      };
    }
    case 'regras': {
      // Com o público salvo, valem as regras gravadas — a fonte, não o que a tela mandou.
      let nomeSalvo: string | null = null;
      let regras: RegrasDaCampanha['regras'];
      if (pedido.publicoSalvoId) {
        const s = await regrasDoPublicoSalvo(db, contaId, pedido.publicoSalvoId);
        nomeSalvo = s.nome;
        regras = s.regras;
      } else {
        const v = validarRegras(pedido.regras);
        if ('erro' in v) throw new BadRequestException(v.erro);
        regras = v.regras;
      }
      const p = validarParte(pedido.parteDe, pedido.parteAte);
      if ('erro' in p) throw new BadRequestException(p.erro);
      // A campanha de uma regra da conversão é desta conta e já foi disparada (vale também para o público salvo).
      const nomesDasCampanhas = await exigirCampanhasDasRegras(db, contaId, regras);
      const ctx = await contextoDasRegras(db, contaId, regras);
      const filtroDasRegras = expressaoDasRegras(regras, ctx);
      const nomeBase = nomeSalvo ? `Público salvo: ${nomeSalvo}` : resumoDasRegras(regras, undefined, nomesDasCampanhas);
      const nome = p.parte ? `${nomeBase} · do ${p.parte.de} ao ${p.parte.ate}` : nomeBase;
      return {
        filtro: p.parte ? expressaoDaParte(contaId, filtroDasRegras, p.parte) : filtroDasRegras,
        filtroSemParte: p.parte ? filtroDasRegras : undefined,
        nome,
        rotulo: nome,
        origemId: null,
        regras: { regras, parte: p.parte, publicoSalvoId: pedido.publicoSalvoId ?? null },
      };
    }
  }
}
