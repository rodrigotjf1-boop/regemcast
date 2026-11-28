/**
 * O que a importação, a busca de pedidos e a leitura diária gravam do cliente
 * do Cardápio Web — funções da transação, um lugar só para os três caminhos.
 *
 * - `gravarSaldos`: o saldo de cashback e o vencimento, nas duas formas do
 *   celular, por igualdade de telefone (índice único da conta).
 * - `bloquearClientes`: quem desligou o WhatsApp no Cardápio Web entra (ou
 *   passa a estar) descadastrado — nunca desfaz um descadastro.
 * - `acrescentarClientes`: cliente da loja que ainda não está na base entra,
 *   pelas regras da importação (a busca de pedidos e a leitura das 4h).
 * - `proximaLeituraSql`: 4h da manhã no fuso da conta.
 */
import { sql, type SQL } from 'drizzle-orm';

import { emPartes } from '../../common/em-partes';
import { gemeoDoCelular } from '../../common/telefone';
import type { Db } from '../../db/contexto';
import { acharContato, bloquearContatos, contatosPorTelefone } from '../contato/compras';
import { gravarExtras } from '../contato/extras';
import type { Decisao, SaldoDeCashback } from './cardapioweb.regras';

/** Cliente do Cardápio Web com o WhatsApp liberado lá (`decidir` → `contato`). */
type Liberado = Extract<Decisao, { tipo: 'contato' }>;

/** O que a integração da loja diz de onde o contato novo entra. */
interface DaLoja {
  lojaNome: string | null;
  importacaoId: string | null;
  listaId: string | null;
}

/** A leitura diária sai às 4h, no fuso da conta: a loja fechada, a campanha do dia com o saldo da madrugada. */
const HORA_DA_LEITURA = '04:00';
/** Leitura que acabou perto das 4h não emenda outra: a próxima fica a pelo menos 6 h. */
const HORAS_ATE_A_PROXIMA = 6;

/**
 * Grava o saldo de cashback dos contatos da conta com estes telefones.
 *
 * Só de quem pode receber (sem descadastro): o saldo serve à campanha, e quem
 * pediu para sair — ou pediu para apagar os dados — não volta a ter o dado
 * gravado. Quem tem saldo tem a leitura renovada sempre (`cashback_em`: é por
 * ela que a leitura diária descobre quem sumiu do Cardápio Web); sem saldo, a
 * linha só é escrita quando o valor muda.
 */
export async function gravarSaldos(
  db: Db,
  contaId: string,
  saldos: Map<string, SaldoDeCashback>,
  lidoEm: Date,
): Promise<number> {
  let gravados = 0;
  for (const parte of emPartes([...saldos.entries()], 500)) {
    const r = await db.execute(sql`
      update contato c
         set cashback_centavos = v.centavos,
             cashback_vence_em = v.vence,
             cashback_em = ${lidoEm}
        from (values ${sql.join(
          parte.map(([telefone, s]) => sql`(${telefone}::text, ${s.centavos}::int, ${s.venceEm}::date)`),
          sql`, `,
        )}) as v(telefone, centavos, vence)
       where c.conta_id = ${contaId}
         and c.telefone_e164 = v.telefone
         and c.opt_out = false
         and (v.centavos > 0
              or c.cashback_centavos is distinct from v.centavos
              or c.cashback_vence_em is distinct from v.vence)
    `);
    gravados += r.rowCount ?? 0;
  }
  return gravados;
}

/**
 * Grava quando cada contato se cadastrou na loja (`cadastro_origem_em`,
 * migration 053), nas duas formas do celular. Como o saldo: só de quem pode
 * receber, e a linha só é escrita quando a data muda. Os três caminhos que
 * leem clientes (importação, leitura diária e busca de pedidos) chamam — a
 * leitura das 4h preenche quem já estava na base.
 */
export async function gravarCadastros(db: Db, contaId: string, datas: Map<string, string>): Promise<number> {
  let gravados = 0;
  for (const parte of emPartes([...datas.entries()], 500)) {
    const r = await db.execute(sql`
      update contato c
         set cadastro_origem_em = v.desde
        from (values ${sql.join(
          parte.map(([telefone, desde]) => sql`(${telefone}::text, ${desde}::timestamptz)`),
          sql`, `,
        )}) as v(telefone, desde)
       where c.conta_id = ${contaId}
         and c.telefone_e164 = v.telefone
         and c.opt_out = false
         and c.cadastro_origem_em is distinct from v.desde
    `);
    gravados += r.rowCount ?? 0;
  }
  return gravados;
}

/**
 * Quem desligou o WhatsApp no Cardápio Web (`notifications_enabled = false`):
 * entra descadastrado ou passa a estar. Um descadastro que já existia não é
 * tocado, e nenhum é desfeito. A linha criada para quem não estava na base
 * impede que o número volte por uma importação de arquivo.
 */
export function bloquearClientes(
  db: Db,
  contaId: string,
  bloqueados: readonly { telefone: string; nome: string | null }[],
  importacaoId: string | null,
  agora: Date,
): Promise<void> {
  return bloquearContatos(db, contaId, bloqueados, importacaoId, agora, 'cardapioweb');
}

/**
 * Cliente da loja que ainda não está na base entra pelas MESMAS regras da
 * importação: contato com a evidência (a declaração do dono vem antes — quem
 * chama confere), o e-mail e o aniversário, e a lista "Clientes Cardápio Web".
 * Dois caminhos usam: a busca de pedidos (o cliente do pedido) e a leitura das
 * 4h (quem se cadastrou na loja depois da importação, ERR-062).
 *
 * Quem já está na base não é tocado — na mesma forma do celular OU na outra
 * (com e sem o 9): a mesma pessoa não ganha uma segunda linha (V5). Isso vale
 * também para quem pediu para sair ou para apagar os dados: o número continua
 * na base, bloqueado, e não volta. Devolve quantos entraram.
 */
export async function acrescentarClientes(
  db: Db,
  contaId: string,
  loja: DaLoja,
  liberados: readonly Liberado[],
  comoChegou: string,
  agora: Date,
): Promise<number> {
  if (!liberados.length) return 0;
  const naBase = await contatosPorTelefone(db, contaId, liberados.map((c) => c.telefone));
  const novos = liberados.filter((c) => !acharContato(naBase, c.telefone));
  const dia = (d: Date) => d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const nome = loja.lojaNome ?? 'loja';

  let entraram = 0;
  for (const parte of emPartes(novos, 500)) {
    const r = await db.execute(sql`
      insert into contato (conta_id, telefone_e164, nome, email, consentimento_origem, consentimento_em, consentimento_evidencia, importacao_id)
      values ${sql.join(
        parte.map((c) => {
          const desde = c.desde && !Number.isNaN(new Date(c.desde).getTime()) ? ` desde ${dia(new Date(c.desde))}` : '';
          const evidencia =
            `Cliente da loja "${nome}" no Cardápio Web${desde}, com WhatsApp liberado lá. ${comoChegou} em ${dia(agora)}, ` +
            'com a declaração de consentimento do dono da conta.';
          return sql`(${contaId}, ${c.telefone}, ${c.nome}, ${c.email}, 'api', ${agora}, ${evidencia}, ${loja.importacaoId})`;
        }),
        sql`, `,
      )}
      on conflict (conta_id, telefone_e164) do nothing
      returning id
    `);
    entraram += r.rowCount ?? 0;
  }
  // O aniversário (o e-mail já foi no insert): só preenche o que está vazio.
  await gravarExtras(db, contaId, novos.map((c) => ({ telefone: c.telefone, dataNascimento: c.dataNascimento })), 'cardapioweb');

  // Na lista entram os liberados que podem receber — inclusive quem já estava na base, em qualquer forma do celular.
  if (loja.listaId) {
    const formas = [...new Set(liberados.flatMap((c) => [c.telefone, gemeoDoCelular(c.telefone)]).filter((t): t is string => Boolean(t)))];
    for (const parte of emPartes(formas, 500)) {
      await db.execute(sql`
        insert into contato_lista_item (conta_id, lista_id, contato_id)
        select conta_id, ${loja.listaId}, id from contato
         where conta_id = ${contaId} and opt_out = false
           and telefone_e164 in (${sql.join(parte.map((t) => sql`${t}`), sql`, `)})
        on conflict do nothing
      `);
    }
  }
  return entraram;
}

/** A próxima leitura diária: 4h no fuso da conta, a pelo menos 6 h de agora. */
export function proximaLeituraSql(contaId: string): SQL {
  const depois = sql`(now() + make_interval(hours => ${sql.raw(String(HORAS_ATE_A_PROXIMA))}))`;
  const hora = sql.raw(`time '${HORA_DA_LEITURA}'`);
  return sql`(
    select (((${depois} at time zone c.timezone)::date
             + case when (${depois} at time zone c.timezone)::time <= ${hora} then 0 else 1 end)
            + ${hora}) at time zone c.timezone
      from conta c
     where c.id = ${contaId}
  )`;
}
