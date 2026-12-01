/**
 * Os resultados do período (plano de conversão, F6) contra o Postgres de
 * verdade, como `regemcast_app` (RLS valendo): as campanhas pela data do
 * DISPARO no fuso da conta (o disparo às 23h30 de São Paulo é do dia, não do
 * seguinte em UTC), rascunho e outra conta fora, cada campanha com a MESMA conta
 * de "Vendas depois da campanha" da lista (V74), os totais e o custo.
 *
 * Precisa de um banco DESCARTÁVEL com as migrations; sem as duas variáveis,
 * pula (o CI não tem banco). Telefones visivelmente fictícios (V34).
 */
jest.mock('../../config/env', () => ({ env: {} }));

import { BadRequestException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

import { ContextoDb } from '../../db/contexto';
import * as schema from '../../db/schema';
import { CampanhaService } from './campanha.service';

const URL_APP = process.env.REGEMCAST_TESTE_PG_URL;
const URL_SUPER = process.env.REGEMCAST_TESTE_PG_SUPER;
const descrever = URL_APP && URL_SUPER ? describe : describe.skip;

const H = 3_600_000;

descrever('resultados do período (F6) contra o Postgres', () => {
  let poolApp: Pool;
  let poolSuper: Pool;
  let ctx: ContextoDb;
  let servico: CampanhaService;
  let conta: string;
  let outraConta: string;
  let hoje: string;
  const ids: Record<string, string> = {};

  const q = (texto: string, valores: unknown[] = []) => poolSuper.query(texto, valores);
  const naConta = <T>(fn: () => Promise<T>) => ctx.comConta(conta, fn);
  /** Uma data (AAAA-MM-DD) de `dias` atrás, no fuso de São Paulo. */
  const diaSP = (dias: number) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(Date.now() - dias * 24 * H));

  async function novaConta(): Promise<string> {
    const id = randomUUID();
    await q(`insert into conta (id, nome, status, timezone) values ($1, 'Lanches Exemplo', 'ativa', 'America/Sao_Paulo')`, [id]);
    return id;
  }
  async function campanha(c: string, nome: string, status: string, iniciadaEm: Date | null): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into campanha (id, conta_id, nome, modelo_nome, modelo_idioma, modelo_categoria, status, iniciada_em)
       values ($1, $2, $3, 'promo', 'pt_BR', 'marketing', $4, $5)`,
      [id, c, nome, status, iniciadaEm],
    );
    return id;
  }
  async function entregar(c: string, campanhaId: string, tel: string, quando: Date) {
    await q(
      `insert into campanha_destinatario (conta_id, campanha_id, telefone_e164, status, enviada_em, entregue_em, tarifa_tipo, tarifa_categoria)
       values ($1, $2, $3, 'entregue', $4, $4, 'regular', 'marketing')`,
      [c, campanhaId, tel, quando],
    );
  }
  async function comprar(c: string, tel: string, quando: Date, centavos: number) {
    const contato = (await q(`select id from contato where conta_id = $1 and telefone_e164 = $2`, [c, tel])).rows[0]?.id
      ?? (await q(`insert into contato (conta_id, telefone_e164, consentimento_origem, consentimento_em) values ($1, $2, 'declarado', now()) returning id`, [c, tel])).rows[0].id;
    await q(`insert into compra (conta_id, contato_id, fonte, id_externo, feita_em, valor_centavos) values ($1, $2, 'cardapioweb', $3, $4, $5)`, [
      c,
      contato,
      randomUUID(),
      quando,
      centavos,
    ]);
  }

  beforeAll(async () => {
    poolApp = new Pool({ connectionString: URL_APP, max: 4 });
    poolSuper = new Pool({ connectionString: URL_SUPER, max: 3 });
    ctx = new ContextoDb(drizzle(poolApp, { schema }) as never);
    servico = new CampanhaService(ctx, null as never, null as never, null as never, null as never, null as never, null as never, null as never);
    conta = await novaConta();
    outraConta = await novaConta();
    hoje = diaSP(0);
    await q(`insert into wa_conta (conta_id, waba_id, moeda) values ($1, $2, 'BRL')`, [conta, `waba-000-${conta.slice(0, 8)}`]);
    await q(`insert into tarifa_meta (moeda, ddi, categoria, valor, vigente_de) values ('BRL', '55', 'marketing', 0.5, '2026-01-01') on conflict do nothing`);

    // A: disparada há 5 dias — no período padrão. Duas entregas; uma compra de R$ 40 no 1º dia.
    const t5 = new Date(Date.now() - 5 * 24 * H);
    ids.a = await campanha(conta, 'Promo A', 'concluida', t5);
    await entregar(conta, ids.a, '5521970000801', t5);
    await entregar(conta, ids.a, '5521970000802', t5);
    await comprar(conta, '5521970000801', new Date(t5.getTime() + 2 * H), 4000);
    // B: disparada há 40 dias — fora dos 30 padrão.
    const t40 = new Date(Date.now() - 40 * 24 * H);
    ids.b = await campanha(conta, 'Promo B', 'concluida', t40);
    await entregar(conta, ids.b, '5521970000803', t40);
    await comprar(conta, '5521970000803', new Date(t40.getTime() + H), 9000);
    // C: disparada às 23:30 de São Paulo de 10 dias atrás (02:30 UTC do dia seguinte).
    const dia10 = diaSP(10);
    ids.c = await campanha(conta, 'Promo C', 'concluida', new Date(`${dia10}T23:30:00-03:00`));
    // Rascunho e campanha de outra conta: nunca. O rascunho leva data de propósito: hoje nenhum caminho volta uma
    // campanha disparada a rascunho, e se um dia voltar, ela continua fora (não foi disparada).
    ids.rascunho = await campanha(conta, 'Rascunho', 'rascunho', t5);
    ids.deFora = await campanha(outraConta, 'De fora', 'concluida', t5);
  });

  afterAll(async () => {
    await poolApp.end();
    await poolSuper.end();
  });

  it('o período padrão: os últimos 30 dias, só as disparadas da conta, a mais recente primeiro', async () => {
    const r = await naConta(() => servico.resultadosDoPeriodo(conta, undefined, undefined, undefined));
    expect(r.ate).toBe(hoje);
    expect(r.janelaDias).toBe(3);
    expect(r.campanhas.map((c) => c.nome)).toEqual(['Promo A', 'Promo C']);
    expect(r.limitado).toBe(false);
  });

  it('o disparo às 23h30 de São Paulo é daquele dia (no fuso da conta), não do seguinte em UTC', async () => {
    const dia10 = diaSP(10);
    const r = await naConta(() => servico.resultadosDoPeriodo(conta, dia10, dia10, '3'));
    expect(r.campanhas.map((c) => c.nome)).toEqual(['Promo C']);
    const seguinte = diaSP(9);
    const s = await naConta(() => servico.resultadosDoPeriodo(conta, seguinte, seguinte, '3'));
    expect(s.campanhas.map((c) => c.nome)).toEqual([]);
  });

  it('cada campanha tem a MESMA conta da lista (V74), e os totais somam', async () => {
    const de = diaSP(60);
    const r = await naConta(() => servico.resultadosDoPeriodo(conta, de, hoje, '3'));
    expect(r.campanhas.map((c) => c.nome)).toEqual(['Promo A', 'Promo C', 'Promo B']);
    const lista = await naConta(() => servico.conversaoDaLista(conta, '3'));
    for (const c of r.campanhas) {
      // A linha do período sem o que é só dela (id, nome, situação, data) = o resumo da lista.
      const resumo = Object.fromEntries(Object.entries(c).filter(([k]) => !['id', 'nome', 'status', 'iniciadaEm'].includes(k)));
      expect(resumo).toEqual(lista.campanhas[c.id]);
    }
    expect(r.totais).toMatchObject({ campanhas: 3, entregues: 3, compradores: 2, pedidos: 2, faturamentoCentavos: 13_000 });
    // 3 mensagens cobradas a R$ 0,50 = R$ 1,50.
    expect(r.totais.investidoCentavos).toBe(150);
    expect(r.totais.roas).toBeCloseTo(13_000 / 150, 6);
  });

  it('período torto: 400 com a frase', async () => {
    await expect(naConta(() => servico.resultadosDoPeriodo(conta, hoje, diaSP(5), '3'))).rejects.toBeInstanceOf(BadRequestException);
    await expect(naConta(() => servico.resultadosDoPeriodo(conta, '2026-02-30', hoje, '3'))).rejects.toThrow(/duas datas/);
  });

  it('mais de 500 no período: as 500 mais recentes e o aviso de que há mais', async () => {
    const cheia = await novaConta();
    await q(
      `insert into campanha (id, conta_id, nome, modelo_nome, modelo_idioma, modelo_categoria, status, iniciada_em)
       select gen_random_uuid(), $1, 'Lote ' || g, 'promo', 'pt_BR', 'marketing', 'concluida', now() - interval '1 day' - g * interval '1 minute'
         from generate_series(1, 501) g`,
      [cheia],
    );
    const r = await ctx.comConta(cheia, () => servico.resultadosDoPeriodo(cheia, undefined, undefined, '3'));
    expect(r.limitado).toBe(true);
    expect(r.campanhas).toHaveLength(500);
    expect(r.totais.campanhas).toBe(500);
    expect(r.campanhas[0]!.nome).toBe('Lote 1');
    expect(r.campanhas.map((c) => c.nome)).not.toContain('Lote 501');
  });

  it('a outra conta só vê a dela', async () => {
    const r = await ctx.comConta(outraConta, () => servico.resultadosDoPeriodo(outraConta, undefined, undefined, '3'));
    expect(r.campanhas.map((c) => c.nome)).toEqual(['De fora']);
  });
});
