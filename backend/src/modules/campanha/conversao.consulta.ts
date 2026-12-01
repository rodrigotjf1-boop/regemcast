/**
 * A conversão das campanhas em vendas, lida do banco. As regras estão em
 * `conversao.regras.ts`; aqui, as consultas.
 *
 * Uma pessoa = uma ENTREGA da campanha. O contato dela é achado pelo telefone
 * nas duas formas do celular (com e sem o 9, V5), por IGUALDADE (`lateral` com
 * as duas formas, nunca `in` entre tabelas — ERR-018). Os pedidos são as
 * `compra` desse contato no intervalo (entrega, entrega + janela].
 *
 * Último toque: o pedido que teve OUTRA campanha entregue à mesma pessoa entre
 * esta entrega e ele vai para a mais nova (`de_outra`). A conferência usa o
 * índice `(conta_id, telefone_e164)` de `campanha_destinatario` com igualdade em
 * cada forma — `= any(lista)` na 2ª coluna do índice só o Postgres 17+ usa (V85).
 */
import { sql, type SQL } from 'drizzle-orm';

import { gemeoEmSql } from '../../common/telefone-sql';
import type { LinhaDoRitmo } from './antes-de-disparar.regras';
import type { LinhaDaCurva } from './conversao.regras';

type Executor = { execute: (q: SQL) => Promise<unknown> };

export interface TotaisDaConversao {
  entregues: number;
  compradores: number;
  pedidos: number;
  faturamentoCentavos: number;
  /** Pedidos da janela que foram para uma campanha entregue depois desta. */
  sobrepostos: number;
  /** A mediana das horas entre a entrega e o primeiro pedido de quem comprou. */
  horasAtePrimeiroPedido: number | null;
  ultimaEntrega: Date | null;
}

export const TOTAIS_ZERADOS: TotaisDaConversao = {
  entregues: 0,
  compradores: 0,
  pedidos: 0,
  faturamentoCentavos: 0,
  sobrepostos: 0,
  horasAtePrimeiroPedido: null,
  ultimaEntrega: null,
};

/**
 * A atribuição inteira até `na_janela` (cada pedido de quem recebeu, com o dia e se foi de outra campanha).
 * `soAsEntregas` restringe as entregas que contam (sobre `d`, a linha de `campanha_destinatario`) — o ritmo
 * de compra (F3) usa só as que já tiveram a janela inteira; o último toque continua olhando todas.
 */
function atribuicao(contaId: string, campanhas: readonly string[], janela: number, soAsEntregas?: SQL): SQL {
  const ids = sql.join(
    campanhas.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const tocou = (forma: SQL) => sql`exists (
    select 1 from campanha_destinatario o
     where o.conta_id = ${contaId}
       and o.telefone_e164 = ${forma}
       and o.campanha_id <> p.campanha_id
       and o.status in ('entregue', 'lida')
       and coalesce(o.entregue_em, o.lida_em) > p.em
       and coalesce(o.entregue_em, o.lida_em) < x.feita_em
  )`;
  return sql`
    with entregas as materialized (
      select d.id, d.campanha_id, d.telefone_e164 as tel, ${gemeoEmSql(sql`d.telefone_e164`)} as tel2,
             coalesce(d.entregue_em, d.lida_em) as em
        from campanha_destinatario d
       where d.conta_id = ${contaId}
         and d.campanha_id in (${ids})
         and d.status in ('entregue', 'lida')
         and coalesce(d.entregue_em, d.lida_em) is not null
         ${soAsEntregas ? sql`and ${soAsEntregas}` : sql``}
    ),
    pessoas as materialized (
      -- Cada contato vale por UMA entrega da campanha (a mais antiga): o mesmo celular nas duas formas não conta duas vezes.
      select distinct on (e.campanha_id, c.id) e.campanha_id, e.id as entrega_id, e.em, e.tel, e.tel2, c.id as contato_id
        from entregas e
        cross join lateral (values (e.tel), (e.tel2)) as f(telefone)
        join contato c on c.conta_id = ${contaId} and c.telefone_e164 = f.telefone
       where f.telefone is not null
       order by e.campanha_id, c.id, e.em
    ),
    na_janela as (
      select p.campanha_id, p.entrega_id, p.em, x.id as compra_id, x.feita_em, x.valor_centavos,
             x.fonte, x.cupons, x.origem,
             greatest(1, ceil(extract(epoch from (x.feita_em - p.em)) / 86400))::int as dia,
             (${tocou(sql`p.tel`)} or (p.tel2 is not null and ${tocou(sql`p.tel2`)})) as de_outra
        from pessoas p
        join compra x on x.conta_id = ${contaId} and x.contato_id = p.contato_id
         and x.feita_em > p.em and x.feita_em <= p.em + make_interval(days => ${janela})
    )`;
}

/** Os totais de cada campanha na janela. Campanha sem entrega fica de fora do mapa (= tudo zero). */
export async function totaisDaConversao(
  db: Executor,
  contaId: string,
  campanhas: readonly string[],
  janela: number,
): Promise<Map<string, TotaisDaConversao>> {
  const mapa = new Map<string, TotaisDaConversao>();
  if (!campanhas.length) return mapa;
  const r = (await db.execute(sql`
    ${atribuicao(contaId, campanhas, janela)}
    select g.campanha_id::text as campanha,
           g.entregues::int as entregues,
           to_char(g.ultima at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as ultima,
           coalesce(t.compradores, 0)::int as compradores,
           coalesce(t.pedidos, 0)::int as pedidos,
           coalesce(t.faturamento, 0)::bigint::text as faturamento,
           coalesce(t.sobrepostos, 0)::int as sobrepostos,
           h.mediana::float8 as mediana
      from (select campanha_id, count(*) as entregues, max(em) as ultima from entregas group by campanha_id) g
      left join (
        select campanha_id,
               count(distinct entrega_id) filter (where not de_outra) as compradores,
               count(*) filter (where not de_outra) as pedidos,
               sum(valor_centavos) filter (where not de_outra) as faturamento,
               count(*) filter (where de_outra) as sobrepostos
          from na_janela
         group by campanha_id
      ) t on t.campanha_id = g.campanha_id
      left join (
        select campanha_id, percentile_cont(0.5) within group (order by horas) as mediana
          from (select campanha_id, entrega_id, extract(epoch from min(feita_em - em)) / 3600 as horas
                  from na_janela where not de_outra group by campanha_id, entrega_id) s
         group by campanha_id
      ) h on h.campanha_id = g.campanha_id
  `)) as {
    rows: Array<{ campanha: string; entregues: number; ultima: string | null; compradores: number; pedidos: number; faturamento: string; sobrepostos: number; mediana: number | null }>;
  };
  for (const l of r.rows) {
    mapa.set(l.campanha, {
      entregues: Number(l.entregues),
      compradores: Number(l.compradores),
      pedidos: Number(l.pedidos),
      faturamentoCentavos: Number(l.faturamento),
      sobrepostos: Number(l.sobrepostos),
      horasAtePrimeiroPedido: l.mediana === null ? null : Number(l.mediana),
      ultimaEntrega: l.ultima ? new Date(l.ultima) : null,
    });
  }
  return mapa;
}

/** Os dias da janela que tiveram pedido, de UMA campanha. */
export async function curvaDaConversao(db: Executor, contaId: string, campanhaId: string, janela: number): Promise<LinhaDaCurva[]> {
  const r = (await db.execute(sql`
    ${atribuicao(contaId, [campanhaId], janela)}
    select dia,
           count(*)::int as pedidos,
           coalesce(sum(valor_centavos), 0)::bigint::text as faturamento,
           count(*) filter (where primeira)::int as novos
      from (select n.dia, n.valor_centavos,
                   row_number() over (partition by n.entrega_id order by n.feita_em, n.compra_id) = 1 as primeira
              from na_janela n
             where not n.de_outra) s
     group by dia
     order by dia
  `)) as { rows: Array<{ dia: number; pedidos: number; faturamento: string; novos: number }> };
  return r.rows.map((l) => ({
    dia: Number(l.dia),
    pedidos: Number(l.pedidos),
    faturamentoCentavos: Number(l.faturamento),
    novosCompradores: Number(l.novos),
  }));
}

/**
 * O ritmo de compra da loja (F3): os pedidos depois das campanhas, por dia desde a entrega, com a MESMA
 * atribuição da F1 (último toque, blocos de 24 h). Só as mensagens que saíram nos últimos `periodo` dias e
 * cuja janela já fechou (entregues há `janela` dias ou mais): a campanha de ontem ainda não teve o 5º dia,
 * e puxaria o ritmo para o começo. O `enviada_em` limita pelo índice `(conta_id, enviada_em)`.
 */
export async function ritmoDaConversao(db: Executor, contaId: string, periodo: number, janela: number): Promise<LinhaDoRitmo[]> {
  const naAmostra = sql`d.enviada_em > now() - make_interval(days => ${periodo})
         and coalesce(d.entregue_em, d.lida_em) <= now() - make_interval(days => ${janela})`;
  const ids = (await db.execute(sql`
    select distinct d.campanha_id::text as id
      from campanha_destinatario d
     where d.conta_id = ${contaId}
       and d.status in ('entregue', 'lida')
       and ${naAmostra}
  `)) as { rows: Array<{ id: string }> };
  if (!ids.rows.length) return [];
  const r = (await db.execute(sql`
    ${atribuicao(
      contaId,
      ids.rows.map((l) => l.id),
      janela,
      naAmostra,
    )}
    select dia, count(*)::int as pedidos
      from na_janela
     where not de_outra
     group by dia
     order by dia
  `)) as { rows: Array<{ dia: number; pedidos: number }> };
  return r.rows.map((l) => ({ dia: Number(l.dia), pedidos: Number(l.pedidos) }));
}

/** Os pedidos da janela que provam a campanha: o cupom dela ou a origem do link dela (F4). */
export interface PelaCampanha {
  pedidos: number;
  compradores: number;
  faturamentoCentavos: number;
  /** Quantos desses pedidos usaram o cupom (e quantos vieram pela origem — um pedido pode ter os dois). */
  porCupom: number;
  porOrigem: number;
  /** Desses pedidos, os que também caem numa campanha entregue depois desta (o último toque daria a ela). */
  tambemEmOutra: number;
  /** Pedidos do Cardápio Web na janela lidos antes da migration 054: não se sabe o cupom nem a origem. */
  semInformacao: number;
}

export const PELA_CAMPANHA_ZERADA: PelaCampanha = {
  pedidos: 0,
  compradores: 0,
  faturamentoCentavos: 0,
  porCupom: 0,
  porOrigem: 0,
  tambemEmOutra: 0,
  semInformacao: 0,
};

/**
 * Os pedidos de quem recebeu, na janela, com o cupom ou a origem da campanha —
 * a MESMA atribuição da F1 (primeira entrega, duas formas do celular, janela em
 * 24 h), sem o último toque: o cupom e o link provam de onde veio o pedido. O
 * cupom e a origem chegam JÁ normalizados (`common/rastreio.ts`); o banco só
 * compara por igualdade.
 */
export async function pelaCampanha(
  db: Executor,
  contaId: string,
  campanhaId: string,
  janela: number,
  rastreio: { cupom: string | null; origem: string | null },
): Promise<PelaCampanha> {
  const r = (await db.execute(sql`
    ${atribuicao(contaId, [campanhaId], janela)},
    marcados as (
      select n.*,
             (${rastreio.cupom}::text is not null and ${rastreio.cupom}::text = any(coalesce(n.cupons, '{}'::text[]))) as por_cupom,
             (${rastreio.origem}::text is not null and n.origem = ${rastreio.origem}::text) as por_origem
        from na_janela n
    )
    select count(*) filter (where por_cupom or por_origem)::int as pedidos,
           count(distinct entrega_id) filter (where por_cupom or por_origem)::int as compradores,
           coalesce(sum(valor_centavos) filter (where por_cupom or por_origem), 0)::bigint::text as faturamento,
           count(*) filter (where por_cupom)::int as por_cupom,
           count(*) filter (where por_origem)::int as por_origem,
           count(*) filter (where (por_cupom or por_origem) and de_outra)::int as tambem_em_outra,
           count(*) filter (where fonte = 'cardapioweb' and cupons is null)::int as sem_informacao
      from marcados
  `)) as {
    rows: Array<{ pedidos: number; compradores: number; faturamento: string; por_cupom: number; por_origem: number; tambem_em_outra: number; sem_informacao: number }>;
  };
  const l = r.rows[0];
  if (!l) return PELA_CAMPANHA_ZERADA;
  return {
    pedidos: Number(l.pedidos),
    compradores: Number(l.compradores),
    faturamentoCentavos: Number(l.faturamento),
    porCupom: Number(l.por_cupom),
    porOrigem: Number(l.por_origem),
    tambemEmOutra: Number(l.tambem_em_outra),
    semInformacao: Number(l.sem_informacao),
  };
}

/**
 * As compras do grupo de controle (F5) na janela: quem foi sorteado para NÃO
 * receber, contado a partir da PRIMEIRA entrega da campanha (é quando quem
 * recebeu começou a poder comprar por causa dela), em blocos de 24 h, com o
 * mesmo último toque de "Compraram": o pedido que teve outra campanha entregue
 * à pessoa no meio não conta. O contato é o do sorteio; o telefone nas duas
 * formas, por igualdade (V85). Sem entrega ainda: o grupo, sem compras.
 */
export async function vendasDoControle(
  db: Executor,
  contaId: string,
  campanhaId: string,
  janela: number,
): Promise<{ pessoas: number; compradores: number; pedidos: number; faturamentoCentavos: number }> {
  const tocou = (forma: SQL) => sql`exists (
    select 1 from campanha_destinatario o
     where o.conta_id = ${contaId}
       and o.telefone_e164 = ${forma}
       and o.campanha_id <> ${campanhaId}
       and o.status in ('entregue', 'lida')
       and coalesce(o.entregue_em, o.lida_em) > i.em
       and coalesce(o.entregue_em, o.lida_em) < x.feita_em
  )`;
  const r = (await db.execute(sql`
    with inicio as materialized (
      select min(coalesce(d.entregue_em, d.lida_em)) as em
        from campanha_destinatario d
       where d.conta_id = ${contaId} and d.campanha_id = ${campanhaId} and d.status in ('entregue', 'lida')
    ),
    grupo as materialized (
      select g.contato_id, g.telefone_e164 as tel, ${gemeoEmSql(sql`g.telefone_e164`)} as tel2
        from campanha_controle g
       where g.conta_id = ${contaId} and g.campanha_id = ${campanhaId}
    ),
    pedidos as (
      select g.contato_id, x.valor_centavos
        from grupo g
        cross join inicio i
        join compra x on x.conta_id = ${contaId} and x.contato_id = g.contato_id
         and x.feita_em > i.em and x.feita_em <= i.em + make_interval(days => ${janela})
       where not ${tocou(sql`g.tel`)}
         and not (g.tel2 is not null and ${tocou(sql`g.tel2`)})
    )
    select (select count(*)::int from grupo) as pessoas,
           count(distinct contato_id)::int as compradores,
           count(*)::int as pedidos,
           coalesce(sum(valor_centavos), 0)::bigint::text as faturamento
      from pedidos
  `)) as { rows: Array<{ pessoas: number; compradores: number; pedidos: number; faturamento: string }> };
  const l = r.rows[0];
  return {
    pessoas: Number(l?.pessoas ?? 0),
    compradores: Number(l?.compradores ?? 0),
    pedidos: Number(l?.pedidos ?? 0),
    faturamentoCentavos: Number(l?.faturamento ?? 0),
  };
}

/** As origens de link que já apareceram nos pedidos da conta nos últimos `dias`, da mais usada para a menos (F4). */
export async function origensDoLink(db: Executor, contaId: string, dias: number): Promise<Array<{ origem: string; pedidos: number; ultimoEm: Date }>> {
  const r = (await db.execute(sql`
    select origem, count(*)::int as pedidos,
           to_char(max(feita_em) at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as ultimo
      from compra
     where conta_id = ${contaId}
       and origem is not null
       and feita_em > now() - make_interval(days => ${dias})
     group by origem
     order by count(*) desc, origem
     limit 50
  `)) as { rows: Array<{ origem: string; pedidos: number; ultimo: string }> };
  return r.rows.map((l) => ({ origem: l.origem, pedidos: Number(l.pedidos), ultimoEm: new Date(l.ultimo) }));
}

/** De onde vêm as vendas desta conta, e até quando o Cardápio Web foi lido. */
export interface SituacaoDasVendas {
  cardapioWeb: boolean;
  /** As fontes que já trouxeram alguma venda. */
  fontes: Array<'cardapioweb' | 'regem'>;
  /** A última leitura dos pedidos do Cardápio Web (a cada 30 min). */
  atualizadasAte: Date | null;
}

export async function situacaoDasVendas(db: Executor, contaId: string): Promise<SituacaoDasVendas> {
  const r = (await db.execute(sql`
    select exists (select 1 from integracao_cardapioweb where conta_id = ${contaId} and credencial_cifrada is not null) as cw,
           (select to_char(pedidos_ultima_consulta at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
              from integracao_cardapioweb where conta_id = ${contaId} and credencial_cifrada is not null) as ate,
           exists (select 1 from compra where conta_id = ${contaId} and fonte = 'cardapioweb') as de_cw,
           exists (select 1 from compra where conta_id = ${contaId} and fonte = 'regem') as de_regem
  `)) as { rows: Array<{ cw: boolean; ate: string | null; de_cw: boolean; de_regem: boolean }> };
  const l = r.rows[0];
  const fontes: SituacaoDasVendas['fontes'] = [];
  if (l?.de_cw) fontes.push('cardapioweb');
  if (l?.de_regem) fontes.push('regem');
  return { cardapioWeb: Boolean(l?.cw), fontes, atualizadasAte: l?.ate ? new Date(l.ate) : null };
}
