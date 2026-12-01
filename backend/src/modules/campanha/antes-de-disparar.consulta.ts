/**
 * "Antes de disparar" (F3), lido do banco. As regras e as frases estão em
 * `antes-de-disparar.regras.ts`; o ritmo de compra, em `conversao.consulta.ts`
 * (a mesma atribuição de "Vendas depois da campanha").
 */
import { sql, type SQL } from 'drizzle-orm';

import { gemeoEmSql } from '../../common/telefone-sql';
import { LIMITE_PERIODO_DIAS, type LinhaDoRecebeu, type QualidadeDoNumero } from './antes-de-disparar.regras';

type Executor = { execute: (q: SQL) => Promise<unknown> };

export interface PublicoAntesDeDisparar {
  /** Quem ainda vai receber: os pendentes desta campanha. */
  publico: number;
  /** A distância (em blocos de 24 h) da última mensagem de marketing de OUTRA campanha, contada por pessoa. */
  recebeu: LinhaDoRecebeu[];
  /** Quantos tiveram uma mensagem segurada pela Meta (131049) nas últimas 24 h. */
  seguradas24h: number;
}

/**
 * O que aconteceu com quem ainda vai receber — a MESMA regra do descanso no
 * envio (`recebeuMarketingRecente`): outra campanha de marketing (ou sem
 * categoria gravada: na dúvida, conta), enviada, entregue ou lida, pelo
 * `enviada_em`; a que está saindo agora (`enviando`) conta como agora; falha
 * não conta.
 *
 * Uma consulta para o público inteiro: cada pendente olha as DUAS formas do
 * celular, cada uma por IGUALDADE no índice `(conta_id, telefone_e164)` —
 * nunca `in (x, gêmeo)` entre tabelas (ERR-018, V18). Devolve quantas pessoas
 * estão a cada distância da última mensagem, e a tela soma até 1, 3, 7 dias,
 * o descanso e o intervalo do ritmo.
 */
export async function publicoAntesDeDisparar(db: Executor, contaId: string, campanhaId: string): Promise<PublicoAntesDeDisparar> {
  const r = (await db.execute(consultaDoPublico(contaId, campanhaId))) as {
    rows: Array<{ publico: number; seguradas: number; recebeu: Array<{ dias: number; pessoas: number }> | string }>;
  };
  const l = r.rows[0];
  const recebeu = typeof l?.recebeu === 'string' ? (JSON.parse(l.recebeu) as LinhaDoRecebeu[]) : (l?.recebeu ?? []);
  return {
    publico: Number(l?.publico ?? 0),
    recebeu: recebeu.map((x) => ({ dias: Number(x.dias), pessoas: Number(x.pessoas) })),
    seguradas24h: Number(l?.seguradas ?? 0),
  };
}

/** A consulta de `publicoAntesDeDisparar`, à parte para o teste ler o PLANO dela (o tempo não denuncia o plano ruim). */
export function consultaDoPublico(contaId: string, campanhaId: string): SQL {
  const daForma = (tel: SQL) => sql`
    select max(case when o.status = 'enviando' then now() else o.enviada_em end)
             filter (where upper(coalesce(oc.modelo_categoria, 'MARKETING')) = 'MARKETING'
                       and (o.status = 'enviando' or (o.status in ('enviada', 'entregue', 'lida') and o.enviada_em is not null))) as em,
           max(o.falhou_em) filter (where o.status = 'falhou' and o.erro_codigo = 131049) as segurada
      from campanha_destinatario o
      -- LEFT: a pessoa primeiro (índice da conta + telefone), a campanha depois, pela chave — sempre.
      -- Com "join" a ordem fica com o planejador: antes de as estatísticas de "campanha" serem
      -- atualizadas, ele varreu as campanhas e leu o índice da campanha UMA VEZ POR CAMPANHA para cada
      -- pessoa (2.000 pessoas × 11 campanhas = 22 mil leituras, 0,8 s, contra 0,1 s assim; medido com
      -- EXPLAIN ANALYZE como regemcast_app). O teste com Postgres confere o plano.
      left join campanha oc on oc.id = o.campanha_id
     where o.conta_id = ${contaId}
       and o.telefone_e164 = ${tel}
       and o.campanha_id <> ${campanhaId}`;
  return sql`
    with pend as materialized (
      select d.id, d.telefone_e164 as tel, ${gemeoEmSql(sql`d.telefone_e164`)} as tel2
        from campanha_destinatario d
       where d.conta_id = ${contaId}
         and d.campanha_id = ${campanhaId}
         and d.status = 'pendente'
    ),
    ultima as materialized (
      select p.id, greatest(a.em, b.em) as em, greatest(a.segurada, b.segurada) as segurada
        from pend p
        cross join lateral (${daForma(sql`p.tel`)}) a
        cross join lateral (${daForma(sql`p.tel2`)}) b
    )
    select (select count(*)::int from pend) as publico,
           (select count(*)::int from ultima where segurada > now() - interval '24 hours') as seguradas,
           coalesce((
             select json_agg(json_build_object('dias', h.dias, 'pessoas', h.pessoas) order by h.dias)
               from (select greatest(0, ceil(extract(epoch from (now() - em)) / 86400))::int as dias, count(*)::int as pessoas
                       from ultima
                      where em is not null
                      group by 1) h
           ), '[]'::json) as recebeu
  `;
}

/**
 * O marketing que a Meta ACEITOU nos últimos 30 dias (tem `enviada_em`) e
 * quanto dele ela segurou depois, pelo aviso de entrega (131049 — a falha
 * mantém o `enviada_em`). Pelo índice `(conta_id, enviada_em)`.
 */
export async function limiteDaMeta(db: Executor, contaId: string): Promise<{ enviadas: number; seguradas: number }> {
  const r = (await db.execute(sql`
    select count(*)::int as enviadas,
           count(*) filter (where d.status = 'falhou' and d.erro_codigo = 131049)::int as seguradas
      from campanha_destinatario d
      join campanha c on c.id = d.campanha_id
     where d.conta_id = ${contaId}
       and d.enviada_em > now() - make_interval(days => ${LIMITE_PERIODO_DIAS})
       and upper(coalesce(c.modelo_categoria, 'MARKETING')) = 'MARKETING'
  `)) as { rows: Array<{ enviadas: number; seguradas: number }> };
  return { enviadas: Number(r.rows[0]?.enviadas ?? 0), seguradas: Number(r.rows[0]?.seguradas ?? 0) };
}

/**
 * A qualidade do número que envia. Com mais de um número pronto, a PIOR: o
 * envio pega qualquer um deles (`numeroDoEnvio`), e a dica não pode dizer
 * "Boa" quando o que sai pode ser o ruim. Nulo sem número pronto.
 */
export async function qualidadeDoNumero(db: Executor, contaId: string): Promise<{ qualidade: QualidadeDoNumero; em: Date | null } | null> {
  const r = (await db.execute(sql`
    select qualidade,
           to_char(qualidade_em at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as em
      from wa_numero
     where conta_id = ${contaId}
       and status = 'registrado'
     order by case qualidade when 'vermelha' then 0 when 'amarela' then 1 when 'desconhecida' then 2 else 3 end, id
     limit 1
  `)) as { rows: Array<{ qualidade: string; em: string | null }> };
  const l = r.rows[0];
  if (!l) return null;
  const qualidade: QualidadeDoNumero = ['verde', 'amarela', 'vermelha'].includes(l.qualidade) ? (l.qualidade as QualidadeDoNumero) : 'desconhecida';
  return { qualidade, em: l.em ? new Date(l.em) : null };
}
